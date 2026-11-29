// 작업 29(다음 작업 판단의 기록)의 완료 조건을 확인한다. S47.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Ledger, LedgerErrorCode, RecordPlanInput } from "./index.ts";
import {
  coordination,
  jiwon,
  lastWriteSeq,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  stored,
  triage,
  user,
  verifier,
} from "./test-support.ts";

/** 요청 전체를 맡긴 요청과 작업 하나, 사용자가 답한 질문 하나. */
function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구", promise: { work: "중복 청구를 바로잡는다" } },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  ledger.setDelegation(user, { requestId, content: "결제 내역 수정", whole: true });
  const { id: answered } = ledger.raiseOpenItem(coordination, {
    requestId,
    kind: "question",
    content: "환불까지 할까요?",
  });
  ledger.resolveOpenItem(user, { openItemId: answered, answer: "환불은 하지 마세요" });
  return { ledger, clock, requestId, taskId, answered };
}

const basis = (ledger: Ledger, requestId: string) => ledger.getRequest(requestId).planBasisSeq;

/** 요청의 작업, 확인할 사항, 알릴 일, 기록, 변경 이력의 수. */
function counts(ledger: Ledger, requestId: string) {
  const view = ledger.getRequest(requestId);
  return {
    tasks: view.tasks.length,
    openItems: view.openItems.length,
    notices: ledger.listNotices({ requestId }).length,
    plans: view.plans.length,
    changes: ledger.changesSince(0).length,
  };
}

test("S47: 다음 작업 판단의 기록을 작업 둘과 질문 하나와 그 알릴 일과 함께 남기면 한 쓰기로 저장되고, 기준과 넘긴 답들과 결과가 요청 조회에 나온다", (t) => {
  const { ledger, clock, requestId, taskId, answered } = setup(t);
  const basisSeq = basis(ledger, requestId);
  clock.set("10:00");
  const result = ledger.recordPlan(coordination, {
    requestId,
    basisSeq,
    answers: [answered],
    cause: "answer:1",
    tasks: [
      { work: "환불 없이 정정 안내문 작성", delegated: true },
      { work: "정산팀에 정정 내역 공유", dependsOn: [taskId] },
    ],
    question: { taskId, content: "안내문을 누구에게 보낼까요?", options: ["고객", "정산팀"] },
    notice: { kind: "open_item", content: "물어볼 것이 생겼어요" },
  });
  const seq = lastWriteSeq(ledger);
  const view = ledger.getRequest(requestId);
  const [first, second] = view.tasks.slice(1).map((task) => task.id);
  const question = view.openItems.find((item) => item.kind === "question" && item.id !== answered);
  const [notice] = ledger.listNotices({ requestId });
  assert.deepEqual(result, {
    id: result.id,
    created: true,
    bundle: {
      writeSeq: seq,
      instructions: [],
      openItems: [question?.id],
      notices: [notice?.id],
      tasks: [first, second],
      plans: [result.id],
    },
  });
  assert.deepEqual(view.plans, [
    {
      id: result.id,
      requestId,
      basisSeq,
      answers: [answered],
      outcome: { tasks: [first, second], openItemId: question?.id },
      cause: "answer:1",
      createdAt: stored("10:00"),
      createdSeq: seq,
    },
  ]);
  assert.deepEqual(
    [question?.cause, question?.raisedSeq, question?.taskId, notice?.openItemId],
    ["answer:1", seq, taskId, question?.id],
  );
  // 더한 작업의 선행 작업이 저장되고, 선행 작업이 끝나지 않았으면 선행 작업 대기로 표시된다.
  assert.deepEqual(
    view.tasks
      .slice(1)
      .map((task) => [task.work, task.delegationId !== null, task.dependsOn, task.display]),
    [
      ["환불 없이 정정 안내문 작성", true, [], "actionable"],
      ["정산팀에 정정 내역 공유", false, [taskId], "predecessor_pending"],
    ],
  );
  assert.deepEqual(
    view.changes.filter((change) => change.writeSeq === seq).map((change) => change.target.kind),
    ["task", "task", "open_item", "notice", "plan"],
  );
  const entry = view.changes.find((change) => change.target.kind === "plan");
  assert.deepEqual(entry?.after, {
    basisSeq,
    answers: [answered],
    outcome: { tasks: [first, second], openItemId: question?.id },
    cause: "answer:1",
  });
  // 작업을 더했으므로 기준 순번이 이 쓰기가 된다.
  assert.equal(view.planBasisSeq, seq);
  // 선행 작업이 끝나면 더한 작업은 할 수 있는 작업으로 표시된다.
  ledger.completeTask(user, { taskId });
  assert.equal(
    ledger.getRequest(requestId).tasks.find((task) => task.id === second)?.display,
    "actionable",
  );
});

test("S47: 아무것도 더하지 않는 기록도 남는다", (t) => {
  const { ledger, requestId } = setup(t);
  const basisSeq = basis(ledger, requestId);
  const { id } = ledger.recordPlan(coordination, { requestId, basisSeq, answers: [] });
  const seq = lastWriteSeq(ledger);
  assert.deepEqual(ledger.getRequest(requestId).plans, [
    {
      id,
      requestId,
      basisSeq,
      answers: [],
      outcome: { tasks: [], openItemId: null },
      cause: null,
      createdAt: stored("09:00"),
      createdSeq: seq,
    },
  ]);
  // 작업도 맡긴 범위도 바뀌지 않았으므로 기준 순번은 그대로다.
  assert.equal(basis(ledger, requestId), basisSeq);
  assert.doesNotThrow(() => ledger.recordPlan(coordination, { requestId, basisSeq, answers: [] }));
});

test("S47: 더할 작업, 질문, 알릴 일 가운데 하나라도 규칙에 어긋나면 전체가 거부되어 작업도 질문도 기록도 남지 않는다", (t) => {
  const { ledger, requestId, taskId } = setup(t);
  const { id: picked } = ledger.createRequest(triage, {
    decided: { title: "고른 작업만 맡긴 요청" },
  });
  const { id: chosen } = ledger.addTask(triage, { requestId: picked, work: "조사" });
  ledger.setDelegation(user, {
    requestId: picked,
    content: "조사까지",
    whole: false,
    taskIds: [chosen],
  });
  const good = { work: "안내문 작성" };
  const cases: [string, string, Partial<RecordPlanInput>, LedgerErrorCode][] = [
    [
      "고른 작업만 맡긴 요청에 맡긴 범위 안이라고 밝힌 작업",
      picked,
      { tasks: [good, { work: "회신", delegated: true }], question: { content: "물음" } },
      "delegation_not_whole",
    ],
    ["할 일이 빈 작업", requestId, { tasks: [good, { work: " " }] }, "invalid_argument"],
    [
      "다른 요청의 작업을 기다림",
      requestId,
      { tasks: [{ work: "x", dependsOn: [chosen] }] },
      "invalid_dependency",
    ],
    [
      "작업에 항목이 더 있음",
      requestId,
      { tasks: [{ ...good, requestId } as never] },
      "invalid_argument",
    ],
    ["질문이 어긋남", requestId, { tasks: [good], question: { content: " " } }, "invalid_argument"],
    [
      "질문이 다른 요청의 작업에 닮",
      requestId,
      { tasks: [good], question: { content: "물음", taskId: chosen } },
      "task_not_in_request",
    ],
    [
      "질문에 종류를 적음",
      requestId,
      { tasks: [good], question: { content: "물음", kind: "approval" } as never },
      "invalid_argument",
    ],
    [
      "알릴 일이 어긋남",
      requestId,
      {
        tasks: [good],
        question: { content: "물음", taskId },
        notice: { kind: "x" as never, content: "y" },
      },
      "invalid_argument",
    ],
    [
      "질문 없이 알릴 일",
      requestId,
      { tasks: [good], notice: { kind: "my_turn", content: "y" } },
      "invalid_argument",
    ],
  ];
  for (const [label, target, extra, code] of cases) {
    const before = [counts(ledger, requestId), counts(ledger, picked)];
    assert.throws(
      () =>
        ledger.recordPlan(coordination, {
          requestId: target,
          basisSeq: basis(ledger, target),
          answers: [],
          cause: `case:${label}`,
          ...extra,
        }),
      rejectsWith(code),
      label,
    );
    assert.deepEqual([counts(ledger, requestId), counts(ledger, picked)], before, label);
  }
  // 거부된 원인은 남지 않아, 고쳐서 같은 원인으로 다시 부르면 새로 만든다.
  const fixed = ledger.recordPlan(coordination, {
    requestId: picked,
    basisSeq: basis(ledger, picked),
    answers: [],
    cause: "case:고른 작업만 맡긴 요청에 맡긴 범위 안이라고 밝힌 작업",
    tasks: [good],
  });
  assert.equal(fixed.created, true);
});

test("S47: 같은 원인으로 다시 부르면 작업과 질문과 기록이 늘지 않고, 그 질문을 거둔 뒤에도, 요청이 닫힌 뒤에도 있던 묶음이 돌아온다", (t) => {
  const { ledger, clock, requestId, answered } = setup(t);
  const input = (basisSeq: number): RecordPlanInput => ({
    requestId,
    basisSeq,
    answers: [answered],
    cause: "answer:1",
    tasks: [{ work: "안내문 작성" }],
    question: { content: "누구에게 보낼까요?" },
    notice: { kind: "open_item", content: "물어볼 것이 생겼어요" },
  });
  const made = ledger.recordPlan(coordination, input(basis(ledger, requestId)));
  const check = (label: string) => {
    const before = counts(ledger, requestId);
    // 기준이 달라도 새로 쓸 때의 검사를 하지 않는다.
    assert.deepEqual(ledger.recordPlan(coordination, input(0)), { ...made, created: false }, label);
    assert.deepEqual(counts(ledger, requestId), before, label);
  };
  check("다시 부름");
  ledger.voidOpenItem(coordination, {
    openItemId: made.bundle.openItems[0] ?? "",
    reason: "필요 없어짐",
  });
  clock.set("08:00");
  check("질문을 거둔 뒤");
  // 같은 원인으로 다른 함수를 불러도 그 기록이 대표로 돌아온다.
  assert.deepEqual(
    ledger.raiseOpenItem(coordination, {
      requestId,
      kind: "question",
      content: "x",
      cause: "answer:1",
    }),
    { ...made, created: false },
  );
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  check("요청이 닫힌 뒤");
});

test("S47: 넘긴 기준이 지금의 기준 순번과 다르면 거부되어 아무것도 남지 않는다. 요청 전체를 맡긴 채 맡긴 범위의 내용만 바꾼 뒤 예전 기준으로 부르면 거부된다", (t) => {
  const { ledger, requestId } = setup(t);
  const old = basis(ledger, requestId);
  const delegationId = ledger.getRequest(requestId).delegation?.id ?? "";
  ledger.setDelegation(user, { delegationId, content: "결제 내역 수정과 안내" });
  const changed = basis(ledger, requestId);
  assert.equal(changed, lastWriteSeq(ledger));
  const before = counts(ledger, requestId);
  for (const basisSeq of [old, changed + 1, changed - 1]) {
    assert.throws(
      () =>
        ledger.recordPlan(coordination, {
          requestId,
          basisSeq,
          answers: [],
          tasks: [{ work: "x" }],
        }),
      rejectsWith("plan_basis_stale"),
      String(basisSeq),
    );
  }
  assert.throws(
    () => ledger.recordPlan(coordination, { requestId, basisSeq: 1.5, answers: [] }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () => ledger.recordPlan(coordination, { requestId, basisSeq: changed } as never),
    rejectsWith("invalid_argument"),
  );
  assert.deepEqual(counts(ledger, requestId), before);
  assert.doesNotThrow(() =>
    ledger.recordPlan(coordination, { requestId, basisSeq: changed, answers: [] }),
  );
});

test("S46, S47: 풀리지 않았거나, 거둔 것이거나, 다른 요청의 확인할 사항을 넘긴 답으로 적으면 거부된다", (t) => {
  const { ledger, requestId, answered } = setup(t);
  const { id: open } = ledger.raiseOpenItem(coordination, {
    requestId,
    kind: "question",
    content: "물음",
  });
  const { id: voided } = ledger.raiseOpenItem(coordination, {
    requestId,
    kind: "question",
    content: "거둘 물음",
  });
  ledger.voidOpenItem(coordination, { openItemId: voided, reason: "필요 없어짐" });
  const { id: other } = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  const { id: elsewhere } = ledger.raiseOpenItem(coordination, {
    requestId: other,
    kind: "question",
    content: "물음",
  });
  ledger.resolveOpenItem(user, { openItemId: elsewhere, answer: "네" });
  const cases: [string, string[], LedgerErrorCode][] = [
    ["풀리지 않은 것", [answered, open], "plan_answer_invalid"],
    ["거둔 것", [voided], "plan_answer_invalid"],
    ["다른 요청의 것", [elsewhere], "plan_answer_invalid"],
    ["없는 것", ["item-none"], "open_item_not_found"],
    ["같은 답을 두 번", [answered, answered], "invalid_argument"],
  ];
  const before = counts(ledger, requestId);
  for (const [label, answers, code] of cases) {
    assert.throws(
      () =>
        ledger.recordPlan(coordination, { requestId, basisSeq: basis(ledger, requestId), answers }),
      rejectsWith(code),
      label,
    );
  }
  assert.deepEqual(counts(ledger, requestId), before);
});

test("S47: 닫힌 요청, 끝내기로 정한 요청, 요청 전체를 보류한 요청, 합쳐진 요청에는 남길 수 없고 사용자가 쓰려 해도 거부된다. 작업 하나만 보류한 요청에는 남길 수 있다", (t) => {
  type Case = [
    string,
    (ledger: Ledger, requestId: string, taskId: string) => void,
    LedgerErrorCode | null,
    boolean,
  ];
  const cases: Case[] = [
    [
      "닫힌 요청",
      (ledger, requestId) => ledger.closeRequest(user, { requestId, closedReason: "completed" }),
      "request_closed",
      false,
    ],
    [
      "끝내기로 정한 요청",
      (ledger, requestId) => void ledger.setEnding(user, { requestId, endingReason: "withdrawn" }),
      "ending_in_effect",
      false,
    ],
    [
      "요청 전체를 보류한 요청",
      (ledger, requestId) => void ledger.placeHold(user, { requestId }),
      "request_on_hold",
      false,
    ],
    [
      "합쳐진 요청",
      (ledger, requestId) => {
        const { id: into } = ledger.createRequest(triage, { decided: { title: "합쳐 받는 요청" } });
        ledger.mergeRequests(user, { fromRequestId: requestId, intoRequestId: into });
      },
      "request_merged",
      false,
    ],
    ["사용자의 쓰기", () => {}, "requires_assistant", true],
    [
      "작업 하나만 보류한 요청",
      (ledger, requestId, taskId) => void ledger.placeHold(user, { requestId, taskId }),
      null,
      false,
    ],
    ["열린 요청", () => {}, null, false],
  ];
  for (const [label, act, code, byUser] of cases) {
    const { ledger, requestId, taskId } = setup(t);
    act(ledger, requestId, taskId);
    const basisSeq = ledger.getRequest(requestId).planBasisSeq;
    const before = ledger.changesSince(0).length;
    const attempt = () =>
      ledger.recordPlan(byUser ? user : coordination, {
        requestId,
        basisSeq,
        answers: [],
        tasks: [{ work: "안내문 작성" }],
      });
    if (code === null) {
      assert.equal(attempt().created, true, label);
    } else {
      assert.throws(attempt, rejectsWith(code), label);
      assert.equal(ledger.changesSince(0).length, before, label);
    }
  }
});

test("S47: 기준 순번은 작업을 더하거나 끝내거나, 맡긴 범위나 약속한 결과가 바뀌거나, 약속한 일을 새로 판정하면 그 쓰기의 순번이 된다. 작업에 대한 판정이나 질문으로는 바뀌지 않는다", (t) => {
  const { ledger, clock, requestId, taskId } = setup(t);
  const make = revisionMaker(ledger);
  // 시계를 뒤로 돌려 가며 쓴다. 기준 순번은 시각이 아니라 쓰기 순번으로 정해진다.
  const steps: [string, () => unknown, boolean][] = [
    ["작업을 더함", () => ledger.addTask(triage, { requestId, work: "안내문 작성" }), true],
    [
      "질문을 남김",
      () => ledger.raiseOpenItem(coordination, { requestId, kind: "question", content: "물음" }),
      false,
    ],
    [
      "작업을 판정함",
      () => ledger.recordCheck(verifier, { taskId, verdict: "unmet", evidence: [make("08:10")] }),
      false,
    ],
    ["작업을 끝냄", () => ledger.completeTask(user, { taskId }), true],
    [
      "결과를 알릴 사람만 바꿈",
      () =>
        ledger.updateRequest(triage, {
          requestId,
          promise: { work: "중복 청구를 바로잡는다", notify: [jiwon] },
        }),
      true,
    ],
    [
      "약속한 일을 판정함",
      () => ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [make("08:20")] }),
      true,
    ],
    [
      "맡긴 범위의 내용을 바꿈",
      () =>
        ledger.setDelegation(user, {
          delegationId: ledger.getRequest(requestId).delegation?.id ?? "",
          content: "안내까지",
        }),
      true,
    ],
    [
      "다음 작업 판단을 남김",
      () =>
        ledger.recordPlan(coordination, {
          requestId,
          basisSeq: basis(ledger, requestId),
          answers: [],
        }),
      false,
    ],
  ];
  const times = ["08:50", "08:40", "08:30", "08:25", "08:20", "08:15", "08:10", "08:05"];
  steps.forEach(([label, act, changes], index) => {
    const before = basis(ledger, requestId);
    clock.set(times[index] ?? "08:00");
    act();
    assert.equal(basis(ledger, requestId), changes ? lastWriteSeq(ledger) : before, label);
  });
});
test("S47: 기준 순번은 그 요청의 약속한 일에 대한 확인 내용만 센다. 다른 요청에 뒤에 남긴 판정이나, 합쳐 온 요청의 판정으로는 바뀌지 않고 그 기준으로 남길 수 있다", (t) => {
  for (const merged of [false, true]) {
    const label = merged ? "합쳐 온 요청" : "다른 요청";
    const { ledger, requestId } = setup(t);
    const make = revisionMaker(ledger);
    ledger.recordCheck(verifier, { requestId, verdict: "unmet", evidence: [make("08:10")] });
    const before = basis(ledger, requestId);
    const fixed = () => {
      const row = ledger.getRequest(requestId);
      return [row.tasksSeq, row.delegationSeq, row.promiseSeq];
    };
    const seqs = fixed();
    // 작업이 없는 요청. 합쳐도 받는 요청의 작업, 맡긴 범위, 약속한 결과가 바뀐 순번은 그대로다.
    const { id: other } = ledger.createRequest(triage, {
      decided: { title: "같은 건의 다른 접수", promise: { work: "중복 청구를 바로잡는다" } },
    });
    ledger.recordCheck(verifier, { requestId: other, verdict: "met", evidence: [make("08:20")] });
    const otherCheckSeq = lastWriteSeq(ledger);
    assert.ok(otherCheckSeq > before, label);
    if (merged) {
      ledger.mergeRequests(user, { fromRequestId: other, intoRequestId: requestId });
      assert.deepEqual(fixed(), seqs, label);
    }
    assert.equal(basis(ledger, requestId), before, label);
    const { created } = ledger.recordPlan(coordination, {
      requestId,
      basisSeq: before,
      answers: [],
    });
    assert.equal(created, true, label);
  }
});

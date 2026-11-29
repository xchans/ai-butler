// 작업 26(확인할 사항의 대상과 거두기)의 완료 조건을 확인한다. S46.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type LedgerErrorCode, openLedger, type RaiseOpenItemInput } from "./index.ts";
import {
  assignmentFor,
  builder,
  coordination,
  copyToOldSchema,
  lastWriteSeq,
  makeTempDir,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  stored,
  tester,
  triage,
  user,
  verifier,
} from "./test-support.ts";

/** 요청 전체를 맡긴 요청에 작업 둘과 배정 둘(작업 A는 구현 담당, 작업 B는 시험 담당), A의 배정에 온 질문 보고. */
function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구" },
  });
  const { id: taskA } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  const { id: taskB } = ledger.addTask(triage, { requestId, work: "수정 결과 시험" });
  ledger.setDelegation(user, { requestId, content: "결제 내역 수정과 시험", whole: true });
  const { id: assignmentA } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskA),
  );
  const { id: assignmentB } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskB, { teammate: tester }),
  );
  const { id: reportA } = ledger.addReport(coordination, {
    id: "report-a-question",
    assignmentId: assignmentA,
    kind: "question",
    content: "환불 테이블에 쓸 권한이 필요합니다",
  });
  return { ledger, clock, requestId, taskA, taskB, assignmentA, assignmentB, reportA };
}

const refundPermit = { permitId: "permit-refund-write", version: 2 } as const;

test("S46: 대상 팀원과 허용 항목을 적은 승인은 작업에 달고 가리킨 보고의 배정의 팀원과 같아야 하며, 둘 가운데 하나만 적거나 허용 항목을 비우면 거부된다", (t) => {
  const { ledger, requestId, taskA, reportA } = setup(t);
  const base = { requestId, kind: "approval", content: "환불 테이블에 쓰게 해도 될까요?" } as const;
  const cases: [string, Partial<RaiseOpenItemInput>, LedgerErrorCode | null][] = [
    ["작업에 달지 않음", { teammate: builder, permits: [refundPermit] }, "approval_target_invalid"],
    [
      "보고의 배정과 팀원이 다름",
      { taskId: taskA, reportId: reportA, teammate: tester, permits: [refundPermit] },
      "approval_target_invalid",
    ],
    ["팀원만 적음", { taskId: taskA, teammate: builder }, "invalid_argument"],
    ["허용 항목만 적음", { taskId: taskA, permits: [refundPermit] }, "invalid_argument"],
    ["허용 항목을 비움", { taskId: taskA, teammate: builder, permits: [] }, "invalid_argument"],
    [
      "판본이 정수가 아님",
      { taskId: taskA, teammate: builder, permits: [{ permitId: "p", version: 1.5 }] },
      "invalid_argument",
    ],
    [
      "팀원이 명부의 주체가 아님",
      {
        taskId: taskA,
        teammate: { kind: "person", name: "김지원" },
        permits: [refundPermit],
      },
      "invalid_party",
    ],
    [
      "보고를 가리키고 같은 팀원",
      { taskId: taskA, reportId: reportA, teammate: builder, permits: [refundPermit] },
      null,
    ],
    ["보고 없이 작업에 닮", { taskId: taskA, teammate: tester, permits: [refundPermit] }, null],
    ["대상을 적지 않은 승인은 지금까지와 같다", {}, null],
  ];
  for (const [label, extra, code] of cases) {
    const count = ledger.changesSince(0).length;
    const attempt = () => ledger.raiseOpenItem(coordination, { ...base, ...extra });
    if (code === null) {
      const { id } = attempt();
      const view = ledger.getRequest(requestId).openItems.find((item) => item.id === id);
      assert.deepEqual(
        [view?.teammate, view?.permits, view?.reportId],
        [extra.teammate ?? null, extra.permits ?? null, extra.reportId ?? null],
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
      assert.equal(ledger.changesSince(0).length, count, label);
    }
  }
});

test("S46: 대상을 적은 승인의 답은 승인이나 거절로만 받고, 글 없이 거절해도 요청 조회와 그 답을 근거로 단 변경 이력에 거절로 나온다", (t) => {
  const { ledger, clock, requestId, taskA, reportA } = setup(t);
  const target = { teammate: builder, permits: [refundPermit] };
  const denied = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    reportId: reportA,
    kind: "approval",
    content: "환불 테이블에 쓰게 해도 될까요?",
    ...target,
  });
  const plain = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    kind: "approval",
    content: "운영 DB를 조회해도 될까요?",
  });
  const count = ledger.changesSince(0).length;
  const rejected: [string, Record<string, unknown>, LedgerErrorCode][] = [
    [
      "대상을 적은 승인에 승인이나 거절 없이 글만 냄",
      { openItemId: denied.id, answer: "네" },
      "invalid_argument",
    ],
    ["정해진 값이 아닌 답", { openItemId: denied.id, answerKind: "maybe" }, "invalid_argument"],
    [
      "대상을 적지 않은 승인에 승인이나 거절을 냄",
      { openItemId: plain.id, answerKind: "approve", answer: "네" },
      "invalid_argument",
    ],
    ["대상을 적지 않은 승인에 글 없이 답함", { openItemId: plain.id }, "invalid_argument"],
  ];
  for (const [label, input, code] of rejected) {
    assert.throws(() => ledger.resolveOpenItem(user, input as never), rejectsWith(code), label);
  }
  assert.equal(ledger.changesSince(0).length, count);

  clock.set("10:00");
  ledger.resolveOpenItem(user, {
    openItemId: denied.id,
    answerKind: "deny",
    changes: [{ action: "setPriority", input: { requestId, urgency: "low" } }],
  });
  const resolvedSeq = lastWriteSeq(ledger);
  ledger.resolveOpenItem(user, { openItemId: plain.id, answer: "조회만 해 주세요" });
  const request = ledger.getRequest(requestId);
  const deniedView = request.openItems.find((item) => item.id === denied.id);
  assert.deepEqual(
    [deniedView?.state, deniedView?.answerKind, deniedView?.answer, deniedView?.resolvedSeq],
    ["answered", "deny", null, resolvedSeq],
  );
  const plainView = request.openItems.find((item) => item.id === plain.id);
  assert.deepEqual(
    [plainView?.answerKind, plainView?.answer, plainView?.teammate, plainView?.permits],
    [null, "조회만 해 주세요", null, null],
  );
  const priority = request.changes.find(
    (change) => change.writeSeq === resolvedSeq && change.action === "setPriority",
  );
  assert.deepEqual(priority?.evidence, [
    { kind: "answer", openItemId: denied.id, answerKind: "deny" },
  ]);
  const answered = request.changes.find(
    (change) => change.writeSeq === resolvedSeq && change.action === "resolveOpenItem",
  );
  assert.deepEqual(answered?.after, {
    answer: null,
    answerKind: "deny",
    resolvedAt: stored("10:00"),
  });
  // changesSince도 같은 근거를 돌려준다.
  assert.deepEqual(
    ledger.changesSince(0).find((change) => change.seq === priority?.seq)?.evidence,
    priority?.evidence,
  );
});

test("S46: 대상을 적은 승인에 글 없이 승인하거나 거절하고 그 답을 근거로 쓰기를 하면, 요청 조회와 changesSince의 근거에 넘긴 답이 그대로 나온다", (t) => {
  const { ledger, requestId, taskA } = setup(t);
  const given = [
    ["approve", "high"],
    ["deny", "low"],
  ] as const;
  const written = given.map(([answerKind, urgency]) => {
    const { id } = ledger.raiseOpenItem(coordination, {
      requestId,
      taskId: taskA,
      kind: "approval",
      content: `환불 권한을 줄까요? (${answerKind})`,
      teammate: builder,
      permits: [refundPermit],
    });
    ledger.resolveOpenItem(user, {
      openItemId: id,
      answerKind,
      changes: [{ action: "setPriority", input: { requestId, urgency } }],
    });
    return { id, answerKind, seq: lastWriteSeq(ledger) };
  });
  const request = ledger.getRequest(requestId);
  const since = ledger.changesSince(0);
  for (const { id, answerKind, seq } of written) {
    const expected = [{ kind: "answer", openItemId: id, answerKind }];
    const fromRequest = request.changes.find(
      (change) => change.writeSeq === seq && change.action === "setPriority",
    );
    assert.deepEqual(fromRequest?.evidence, expected, answerKind);
    assert.deepEqual(
      since.find((change) => change.seq === fromRequest?.seq)?.evidence,
      expected,
      answerKind,
    );
    const view = request.openItems.find((item) => item.id === id);
    assert.deepEqual([view?.answerKind, view?.answer], [answerKind, null], answerKind);
  }
});

test("S46: 질문에는 허용 항목 없이 팀원만, 또는 팀원과 허용 항목을 적을 수 있고 그대로 조회된다. 배정과 확인 내용을 가리킬 수 있다", (t) => {
  const { ledger, requestId, taskA, taskB, assignmentA, reportA } = setup(t);
  const make = revisionMaker(ledger);
  const { id: checkA } = ledger.recordCheck(verifier, {
    taskId: taskA,
    verdict: "unmet",
    shortfall: "시험 결과가 없다",
    evidence: [make("09:30")],
  });
  const { id: checkB } = ledger.recordCheck(verifier, {
    taskId: taskB,
    verdict: "unmet",
    evidence: [make("09:31")],
  });
  const onlyTeammate = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    kind: "question",
    content: "다른 팀원에게 맡길까요?",
    teammate: tester,
  });
  const withPermits = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    reportId: reportA,
    kind: "question",
    content: "어떤 권한을 줄까요?",
    teammate: builder,
    permits: [refundPermit],
  });
  const pointing = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    assignmentId: assignmentA,
    checkId: checkA,
    kind: "question",
    content: "보완을 몇 번까지 요청할까요?",
  });
  const views = ledger.getRequest(requestId).openItems;
  const view = (id: string) => views.find((item) => item.id === id);
  assert.deepEqual(
    [view(onlyTeammate.id)?.teammate, view(onlyTeammate.id)?.permits],
    [tester, null],
  );
  assert.deepEqual(
    [view(withPermits.id)?.teammate, view(withPermits.id)?.permits, view(withPermits.id)?.reportId],
    [builder, [refundPermit], reportA],
  );
  assert.deepEqual(
    [view(pointing.id)?.assignmentId, view(pointing.id)?.checkId, view(pointing.id)?.reportId],
    [assignmentA, checkA, null],
  );

  const base = { requestId, taskId: taskA, content: "물어볼 것" } as const;
  const cases: [string, Partial<RaiseOpenItemInput>, LedgerErrorCode][] = [
    [
      "보고와 배정을 함께 적음",
      { kind: "question", reportId: reportA, assignmentId: assignmentA },
      "invalid_argument",
    ],
    ["배정 없이 확인 내용만 적음", { kind: "question", checkId: checkA }, "invalid_argument"],
    [
      "다른 작업에 대한 확인 내용",
      { kind: "question", assignmentId: assignmentA, checkId: checkB },
      "invalid_argument",
    ],
    ["승인이 배정을 가리킴", { kind: "approval", assignmentId: assignmentA }, "invalid_argument"],
    ["미확인에 팀원", { kind: "unverified", teammate: builder }, "invalid_argument"],
    ["어긋남에 허용 항목", { kind: "mismatch", permits: [refundPermit] }, "invalid_argument"],
    ["질문에 빈 허용 항목", { kind: "question", permits: [] }, "invalid_argument"],
    ["없는 보고", { kind: "question", reportId: "report-none" }, "report_not_found"],
    ["없는 배정", { kind: "question", assignmentId: "assignment-none" }, "assignment_not_found"],
    [
      "없는 확인 내용",
      { kind: "question", assignmentId: assignmentA, checkId: "check-none" },
      "check_not_found",
    ],
    [
      "출발 배정의 작업이 아닌 작업에 닮",
      { kind: "question", taskId: taskB, reportId: reportA },
      "origin_task_mismatch",
    ],
    [
      "출발 배정이 있는데 요청에 닮",
      { kind: "unverified", taskId: null, reportId: reportA },
      "origin_task_mismatch",
    ],
    [
      "가리킨 배정의 작업이 아닌 작업에 닮",
      { kind: "question", taskId: taskB, assignmentId: assignmentA },
      "origin_task_mismatch",
    ],
  ];
  const count = ledger.changesSince(0).length;
  for (const [label, extra, code] of cases) {
    assert.throws(
      () => ledger.raiseOpenItem(coordination, { ...base, ...extra } as RaiseOpenItemInput),
      rejectsWith(code),
      label,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  // 보고는 네 종류 모두 가리킬 수 있다.
  for (const kind of ["question", "approval", "unverified", "mismatch"] as const) {
    assert.doesNotThrow(
      () => ledger.raiseOpenItem(coordination, { ...base, kind, reportId: reportA }),
      kind,
    );
  }
});

test("S46: 비서는 자기 모듈이 남긴 풀리지 않은 질문과 승인만 사유를 적어 거둘 수 있다", (t) => {
  type Case = [string, () => string, LedgerErrorCode | null, typeof coordination | typeof user];
  const { ledger, requestId, taskA } = setup(t);
  const raise = (kind: "question" | "approval" | "unverified" | "mismatch", by = coordination) =>
    ledger.raiseOpenItem(by, { requestId, taskId: taskA, kind, content: `${kind} 확인` }).id;
  const cases: Case[] = [
    ["자기가 남긴 질문", () => raise("question"), null, coordination],
    ["자기가 남긴 승인", () => raise("approval"), null, coordination],
    ["다른 모듈이 남긴 질문", () => raise("question", verifier), "open_item_not_own", coordination],
    [
      "이미 답한 질문",
      () => {
        const id = raise("question");
        ledger.resolveOpenItem(user, { openItemId: id, answer: "됐어요" });
        return id;
      },
      "open_item_already_resolved",
      coordination,
    ],
    [
      "이미 거둔 질문",
      () => {
        const id = raise("question");
        ledger.voidOpenItem(coordination, { openItemId: id, reason: "필요 없어짐" });
        return id;
      },
      "open_item_voided",
      coordination,
    ],
    ["자기가 남긴 미확인", () => raise("unverified"), "open_item_not_voidable", coordination],
    ["자기가 남긴 어긋남", () => raise("mismatch"), "open_item_not_voidable", coordination],
    ["사용자가 거둠", () => raise("question"), "requires_assistant", user],
  ];
  for (const [label, prepare, code, actor] of cases) {
    const openItemId = prepare();
    const count = ledger.changesSince(0).length;
    const attempt = () =>
      ledger.voidOpenItem(actor as never, { openItemId, reason: "대상이 사라졌다" });
    if (code === null) {
      attempt();
      assert.equal(
        ledger.getRequest(requestId).openItems.find((item) => item.id === openItemId)?.state,
        "voided",
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
      assert.equal(ledger.changesSince(0).length, count, label);
    }
  }
  // 사유 없이 거두면 거부된다.
  const unreasoned = raise("question");
  assert.throws(
    () => ledger.voidOpenItem(coordination, { openItemId: unreasoned }),
    rejectsWith("reason_required"),
  );
  assert.throws(
    () => ledger.voidOpenItem(coordination, { openItemId: unreasoned, reason: "  " }),
    rejectsWith("reason_required"),
  );
  assert.throws(
    () => ledger.voidOpenItem(coordination, { openItemId: "item-none", reason: "x" }),
    rejectsWith("open_item_not_found"),
  );
});

test("S46: 거둔 것은 차례와 목록의 풀리지 않은 확인할 사항에서 빠지고, 답하거나 근거나 판단에 넘긴 답으로 쓸 수 없으며, 거둔 시각과 사유와 함께 조회된다", (t) => {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, { decided: { title: "환불 정책 문의" } });
  ledger.addTask(triage, {
    requestId,
    work: "정책 확인",
    assignee: { kind: "person", name: "박민수" },
  });
  const only = ledger.raiseOpenItem(coordination, {
    requestId,
    kind: "question",
    content: "환불 기한을 어떻게 안내할까요?",
  });
  assert.equal(ledger.getRequest(requestId).myTurn, true);
  clock.set("10:00");
  ledger.voidOpenItem(coordination, { openItemId: only.id, reason: "요청자가 질문을 거뒀다" });
  const voidedSeq = lastWriteSeq(ledger);
  const request = ledger.getRequest(requestId);
  assert.equal(request.myTurn, false);
  assert.deepEqual(ledger.listRequests()[0]?.unresolvedOpenItems, []);
  assert.equal(ledger.listRequests({ myTurn: true }).length, 0);
  const view = request.openItems[0];
  assert.deepEqual(
    [view?.state, view?.resolved, view?.voidedAt, view?.voidedSeq, view?.voidedReason],
    ["voided", false, stored("10:00"), voidedSeq, "요청자가 질문을 거뒀다"],
  );
  const entry = request.changes.find((change) => change.writeSeq === voidedSeq);
  assert.deepEqual(
    [entry?.action, entry?.target, entry?.before, entry?.after, entry?.reason],
    [
      "voidOpenItem",
      { kind: "open_item", id: only.id },
      { voidedAt: null },
      { voidedAt: stored("10:00") },
      "요청자가 질문을 거뒀다",
    ],
  );

  const count = ledger.changesSince(0).length;
  assert.throws(
    () => ledger.resolveOpenItem(user, { openItemId: only.id, answer: "30일" }),
    rejectsWith("open_item_voided"),
  );
  assert.throws(
    () =>
      ledger.setPriority(user, {
        requestId,
        urgency: "high",
        evidence: [{ kind: "answer", openItemId: only.id }],
      }),
    rejectsWith("evidence_not_allowed"),
  );
  assert.equal(ledger.changesSince(0).length, count);
});

test("S46: 풀리지 않은 것, 답한 것, 거둔 것이 하나씩 있는 요청에서 풀리지 않은 것만 차례와 목록에 센다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, { decided: { title: "환불 정책 문의" } });
  const raise = (content: string) =>
    ledger.raiseOpenItem(coordination, { requestId, kind: "question", content }).id;
  const open = raise("풀리지 않은 질문");
  const answered = raise("답한 질문");
  const voided = raise("거둔 질문");
  ledger.resolveOpenItem(user, { openItemId: answered, answer: "됐어요" });
  ledger.voidOpenItem(coordination, { openItemId: voided, reason: "필요 없어짐" });
  assert.deepEqual(
    ledger.listRequests()[0]?.unresolvedOpenItems.map((item) => item.id),
    [open],
  );
  assert.equal(ledger.getRequest(requestId).myTurn, true);
  assert.deepEqual(
    ledger.getRequest(requestId).openItems.map((item) => [item.id, item.state]),
    [
      [open, "unresolved"],
      [answered, "answered"],
      [voided, "voided"],
    ],
  );
  // 풀리지 않은 것을 거두면 내 차례에서 빠진다. 거두는 검사가 없었다면 남는다.
  ledger.voidOpenItem(coordination, { openItemId: open, reason: "필요 없어짐" });
  assert.equal(ledger.getRequest(requestId).myTurn, false);
});

test("S46: 거둔 확인할 사항이 달린 작업을 다른 요청으로 옮기면 함께 간다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: from } = ledger.createRequest(triage, { decided: { title: "옮기기 전 요청" } });
  const { id: to } = ledger.createRequest(triage, { decided: { title: "옮겨 받는 요청" } });
  const { id: taskId } = ledger.addTask(triage, { requestId: from, work: "확인" });
  const { id } = ledger.raiseOpenItem(coordination, {
    requestId: from,
    taskId,
    kind: "question",
    content: "누구에게 물을까요?",
  });
  ledger.voidOpenItem(coordination, { openItemId: id, reason: "필요 없어짐" });
  ledger.moveTask(user, { taskId, toRequestId: to });
  assert.deepEqual(ledger.getRequest(from).openItems, []);
  assert.deepEqual(
    ledger.getRequest(to).openItems.map((item) => [item.id, item.state]),
    [[id, "voided"]],
  );
});

test("S46: 스키마 버전 15의 파일을 올리면 있던 확인할 사항의 남긴 모듈과 남긴 순번, 답한 순번이 변경 이력에서 채워진다", (t) => {
  const dir = makeTempDir(t);
  const current = join(dir, "current.sqlite");
  const path = join(dir, "ledger.sqlite");
  let count = 0;
  const options = {
    clock: () => new Date("2026-03-02T09:00:00Z"),
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  };
  const source = openLedger({ path: current, ...options });
  const { id: requestId } = source.createRequest(triage, { decided: { title: "올리기 전 요청" } });
  const asked = source.raiseOpenItem(triage, { requestId, kind: "question", content: "물음" });
  const askedSeq = lastWriteSeq(source);
  const later = source.raiseOpenItem(verifier, { requestId, kind: "mismatch", content: "어긋남" });
  const laterSeq = lastWriteSeq(source);
  source.resolveOpenItem(user, { openItemId: asked.id, answer: "답" });
  const resolvedSeq = lastWriteSeq(source);
  source.close();

  copyToOldSchema(current, path, 15);
  const ledger = openLedger({ path, ...options });
  t.after(() => ledger.close());
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .openItems.map((item) => [
        item.id,
        item.raisedBy,
        item.raisedSeq,
        item.resolvedSeq,
        item.state,
      ]),
    [
      [asked.id, "intake-triage", askedSeq, resolvedSeq, "answered"],
      [later.id, "progress-verification", laterSeq, null, "unresolved"],
    ],
  );
  // 올린 뒤에는 남긴 모듈로 거두기를 가린다.
  assert.throws(
    () => ledger.voidOpenItem(coordination, { openItemId: later.id, reason: "x" }),
    rejectsWith("open_item_not_voidable"),
  );
  const raised = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "새 물음" });
  assert.throws(
    () => ledger.voidOpenItem(verifier, { openItemId: raised.id, reason: "x" }),
    rejectsWith("open_item_not_own"),
  );
  ledger.voidOpenItem(triage, { openItemId: raised.id, reason: "필요 없어짐" });
});

test("S46: 거둔 확인할 사항을 가리키는 알릴 일은 전하지 않은 것과 보지 않은 것의 조회에 나오지 않고, 이미 본 것의 조회와 상태를 가리지 않은 조회에는 나온다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, { decided: { title: "환불 정책 문의" } });
  const raise = (content: string) =>
    ledger.raiseOpenItem(coordination, {
      requestId,
      kind: "question",
      content,
      notice: { kind: "open_item", content: `${content}을 물어요` },
    }).bundle.notices[0] as string;
  // 상태마다 거둔 것과 거두지 않은 것을 하나씩 둔다.
  const undelivered = { kept: raise("전하지 않은 질문"), voided: raise("전하지 않고 거둔 질문") };
  const unseen = { kept: raise("보지 않은 질문"), voided: raise("보지 않고 거둔 질문") };
  // 사용자가 본 뒤에 비서가 그 질문을 거둔 것. 7단계 리뷰 1차에서 더했다.
  const seen = { kept: raise("본 질문"), voided: raise("본 뒤에 거둔 질문") };
  for (const noticeId of [unseen.kept, unseen.voided, seen.kept, seen.voided]) {
    ledger.markNoticeDelivered(coordination, { noticeId });
  }
  for (const noticeId of [seen.kept, seen.voided]) {
    ledger.markNoticeSeen(user, { noticeId });
  }
  const openItemOf = (noticeId: string) =>
    ledger.listNotices().find((notice) => notice.id === noticeId)?.openItemId ?? "";
  for (const noticeId of [undelivered.voided, unseen.voided, seen.voided]) {
    ledger.voidOpenItem(coordination, { openItemId: openItemOf(noticeId), reason: "필요 없어짐" });
  }
  const ids = (state?: "undelivered" | "unseen" | "seen") =>
    ledger
      .listNotices(state === undefined ? { requestId } : { state, requestId })
      .map((notice) => notice.id);
  assert.deepEqual(ids("undelivered"), [undelivered.kept]);
  assert.deepEqual(ids("unseen"), [unseen.kept]);
  assert.deepEqual(ids("seen"), [seen.kept, seen.voided]);
  assert.deepEqual(ids(), [
    undelivered.kept,
    undelivered.voided,
    unseen.kept,
    unseen.voided,
    seen.kept,
    seen.voided,
  ]);
  assert.deepEqual(
    ledger.listNotices({ state: "seen" }).map((notice) => notice.id),
    [seen.kept, seen.voided],
  );
  // 요청을 가리지 않아도 같다.
  assert.deepEqual(
    ledger.listNotices({ state: "undelivered" }).map((notice) => notice.id),
    [undelivered.kept],
  );
});

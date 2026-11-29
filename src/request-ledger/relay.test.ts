// 작업 27(방향 변경과 전달할 대상)의 완료 조건을 확인한다. S40, S42, S44, S46, S47.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { InstructionRef, Ledger, LedgerErrorCode, Party } from "./index.ts";
import {
  assignmentDetail,
  assignmentFor,
  builder,
  coordination,
  lastWriteSeq,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  stored,
  tester,
  triage,
  user,
  userViaSkill,
  verifier,
} from "./test-support.ts";

const billingScope = { paths: ["/srv/billing"], tools: ["sql"] };
const widerScope = { paths: ["/srv/billing", "/srv/refund"], tools: ["sql"] };

/** 요청 전체를 맡긴 요청에 작업 둘과 배정 둘. 작업 A는 구현 담당, 작업 B는 시험 담당이다. */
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
  let reports = 0;
  /** 배정에 온 질문 보고에서 나온 질문을 남기고 사용자가 답한다. 답한 확인할 사항의 식별자를 돌려준다. */
  const answered = (assignmentId: string, taskId: string, answer = "환불은 하지 마세요") => {
    reports += 1;
    const { id: reportId } = ledger.addReport(coordination, {
      id: `report-question-${reports}`,
      assignmentId,
      kind: "question",
      content: "중복 건을 환불까지 처리할까요?",
    });
    const { id } = ledger.raiseOpenItem(coordination, {
      requestId,
      taskId,
      reportId,
      kind: "question",
      content: "중복 건을 환불까지 처리할까요?",
    });
    ledger.resolveOpenItem(user, { openItemId: id, answer });
    return id;
  };
  return { ledger, clock, requestId, taskA, taskB, assignmentA, assignmentB, answered };
}

/** 멈추는 사유를 적고 중단한다. 전하지 못한 지시를 적을 수 있다. */
function stop(ledger: Ledger, assignmentId: string, undelivered: string[] = []) {
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["scope_change"] });
  ledger.stopAssignment(coordination, { assignmentId, undelivered });
}

/** 같은 작업에 이어받는 배정을 만든다. */
function succeed(
  ledger: Ledger,
  requestId: string,
  taskId: string,
  succeeds: string,
  overrides: { teammate?: Party; scope?: typeof billingScope } = {},
) {
  return ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId, { succeeds, ...overrides }),
  ).id;
}

function deliverablesOf(ledger: Ledger, assignmentId: string) {
  const [summary] = ledger.listAssignments({ assignmentId });
  const detail = assignmentDetail(ledger, assignmentId);
  // 배정 조회와 요청 조회가 같은 값을 돌려준다.
  assert.deepEqual(summary?.deliverables, detail.deliverables);
  return detail.deliverables;
}

const answerRef = (openItemId: string): InstructionRef => ({ kind: "answer", openItemId });
const directionRef = (directionId: string): InstructionRef => ({ kind: "direction", directionId });

function relay(ledger: Ledger, assignmentId: string, delivers: InstructionRef) {
  return ledger.addInstruction(coordination, {
    assignmentId,
    kind: "relay",
    content: "사용자가 정했습니다",
    delivers,
  }).id;
}

test("S40: 방향 변경은 사용자만 주고, 대상, 창구, 시각, 적용 범위, 대상 배정과 함께 요청 조회에 나온다. 변경 이력에 내용을 옮겨 적지 않는다", (t) => {
  const { ledger, clock, requestId, taskA, assignmentA, assignmentB } = setup(t);
  clock.set("10:00");
  const { id: toRequest } = ledger.addDirection(user, {
    requestId,
    content: "환불은 다음 달로 미룬다",
  });
  const requestSeq = lastWriteSeq(ledger);
  // 시계가 뒤로 간 뒤에 준 방향 변경도 준 순서로 나온다.
  clock.set("08:00");
  const { id: toTask } = ledger.addDirection(userViaSkill, {
    requestId,
    taskId: taskA,
    content: "고객 이름은 가린다",
    appliesTo: "similar_future",
  });
  const taskSeq = lastWriteSeq(ledger);
  const view = ledger.getRequest(requestId);
  assert.deepEqual(view.directions, [
    {
      id: toRequest,
      requestId,
      taskId: null,
      content: "환불은 다음 달로 미룬다",
      via: "web",
      appliesTo: { scope: "this_request", stated: false },
      createdAt: stored("10:00"),
      createdSeq: requestSeq,
      targets: [assignmentA, assignmentB],
    },
    {
      id: toTask,
      requestId,
      taskId: taskA,
      content: "고객 이름은 가린다",
      via: "skill",
      appliesTo: { scope: "similar_future", stated: true },
      createdAt: stored("08:00"),
      createdSeq: taskSeq,
      targets: [assignmentA],
    },
  ]);
  const entries = view.changes.filter((change) => change.action === "addDirection");
  assert.deepEqual(
    entries.map((change) => [change.writeSeq, change.target, change.before, change.after]),
    [
      [
        requestSeq,
        { kind: "direction", id: toRequest },
        null,
        { taskId: null, via: "web", targets: [assignmentA, assignmentB] },
      ],
      [
        taskSeq,
        { kind: "direction", id: toTask },
        null,
        { taskId: taskA, via: "skill", targets: [assignmentA] },
      ],
    ],
  );
  assert.equal(JSON.stringify(ledger.changesSince(0)).includes("환불은 다음 달로"), false);
  assert.deepEqual(
    entries.map((change) => change.appliesTo),
    [
      { scope: "this_request", stated: false },
      { scope: "similar_future", stated: true },
    ],
  );

  const { id: otherRequest } = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  ledger.mergeRequests(user, { fromRequestId: otherRequest, intoRequestId: requestId });
  const { id: third } = ledger.createRequest(triage, { decided: { title: "세 번째" } });
  const { id: thirdTask } = ledger.addTask(triage, { requestId: third, work: "다른 작업" });
  const count = ledger.changesSince(0).length;
  const rejected: [string, () => unknown, LedgerErrorCode][] = [
    [
      "비서가 줌",
      () => ledger.addDirection(coordination, { requestId, content: "x" }),
      "requires_user",
    ],
    [
      "내용이 없음",
      () => ledger.addDirection(user, { requestId, content: " " }),
      "invalid_argument",
    ],
    [
      "없는 요청",
      () => ledger.addDirection(user, { requestId: "request-none", content: "x" }),
      "request_not_found",
    ],
    [
      "합쳐진 요청",
      () => ledger.addDirection(user, { requestId: otherRequest, content: "x" }),
      "request_merged",
    ],
    [
      "없는 작업",
      () => ledger.addDirection(user, { requestId, taskId: "task-none", content: "x" }),
      "task_not_found",
    ],
    [
      "다른 요청의 작업",
      () => ledger.addDirection(user, { requestId, taskId: thirdTask, content: "x" }),
      "task_not_in_request",
    ],
  ];
  for (const [label, attempt, code] of rejected) {
    assert.throws(attempt, rejectsWith(code), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
});

test("S40: 요청에 준 방향 변경은 그때 진행 중이던 배정마다 전달할 것으로 나오고 배정마다 따로 세며, 작업에 준 것은 다른 작업의 배정에 나오지 않는다. 방향 변경 뒤에 만든 배정에는 나오지 않는다", (t) => {
  const { ledger, requestId, taskA, assignmentA, assignmentB } = setup(t);
  const { id: toRequest } = ledger.addDirection(user, { requestId, content: "환불은 미룬다" });
  const { id: toTask } = ledger.addDirection(user, {
    requestId,
    taskId: taskA,
    content: "이름을 가린다",
  });
  assert.deepEqual(deliverablesOf(ledger, assignmentA).directions, [
    { directionId: toRequest },
    { directionId: toTask },
  ]);
  assert.deepEqual(deliverablesOf(ledger, assignmentB).directions, [{ directionId: toRequest }]);

  // 대상 배정이 아닌 배정에 전달하면 거부된다.
  const count = ledger.changesSince(0).length;
  assert.throws(
    () => relay(ledger, assignmentB, directionRef(toTask)),
    rejectsWith("relay_not_deliverable"),
  );
  assert.equal(ledger.changesSince(0).length, count);

  const relayed = relay(ledger, assignmentA, directionRef(toRequest));
  assert.deepEqual(deliverablesOf(ledger, assignmentA).directions, [{ directionId: toTask }]);
  // 한 배정에 전달해도 다른 배정에는 남는다.
  assert.deepEqual(deliverablesOf(ledger, assignmentB).directions, [{ directionId: toRequest }]);
  // 이미 전달한 것을 새 지시로 다시 전달하면 거부된다.
  assert.throws(
    () => relay(ledger, assignmentA, directionRef(toRequest)),
    rejectsWith("relay_not_deliverable"),
  );
  // 지시는 가리킨 것과 함께 조회되고, 변경 이력에는 가리킨 것의 식별자만 적힌다.
  const instruction = assignmentDetail(ledger, assignmentA).instructions.find(
    (one) => one.id === relayed,
  );
  assert.deepEqual(instruction?.refs, [directionRef(toRequest)]);
  const entry = ledger.getRequest(requestId).changes.find((change) => change.target.id === relayed);
  assert.deepEqual(entry?.after, {
    assignmentId: assignmentA,
    kind: "relay",
    reportId: null,
    cited: [],
    refs: [directionRef(toRequest)],
  });

  // 방향 변경 뒤에 만든 배정에는 나오지 않는다.
  const { id: taskC } = ledger.addTask(coordination, {
    requestId,
    work: "안내문 작성",
    delegated: true,
  });
  const { id: assignmentC } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskC),
  );
  assert.deepEqual(deliverablesOf(ledger, assignmentC).directions, []);
  assert.throws(
    () => relay(ledger, assignmentC, directionRef(toRequest)),
    rejectsWith("relay_not_deliverable"),
  );
  // 방향 변경은 요청 조회에서 읽을 수 있다.
  assert.deepEqual(
    ledger.getRequest(requestId).directions.map((direction) => direction.id),
    [toRequest, toTask],
  );
});

test("S40, S44: 방향 변경은 이어받은 배정으로 넘어가지 않는다. 전하지 못했다고 표시한 지시가 가리키던 것도 그렇고, 이어받은 배정의 처음 지시가 가리킬 수 있다", (t) => {
  const { ledger, requestId, taskA, taskB, assignmentA, assignmentB } = setup(t);
  const { id: toRequest } = ledger.addDirection(user, { requestId, content: "환불은 미룬다" });
  const { id: toTaskB } = ledger.addDirection(user, {
    requestId,
    taskId: taskB,
    content: "시험만 한다",
  });
  // A는 전하지 못한 채 중단하고, B는 전달 지시를 전하지 못했다고 표시하고 중단한다.
  stop(ledger, assignmentA);
  const relayedB = relay(ledger, assignmentB, directionRef(toRequest));
  stop(ledger, assignmentB, [relayedB]);
  const nextA = succeed(ledger, requestId, taskA, assignmentA);
  assert.deepEqual(deliverablesOf(ledger, nextA).directions, []);
  assert.throws(
    () => relay(ledger, nextA, directionRef(toRequest)),
    rejectsWith("relay_not_deliverable"),
  );
  // 끝났거나 중단된 대상 배정에는 전달할 것이 없다.
  assert.deepEqual(deliverablesOf(ledger, assignmentA), { answers: [], directions: [] });
  // 그 뒤에 준 방향 변경의 대상 배정은 그때 진행 중인 배정뿐이다.
  const { id: later } = ledger.addDirection(user, {
    requestId,
    taskId: taskA,
    content: "나중에 준 것",
  });
  assert.deepEqual(
    ledger.getRequest(requestId).directions.find((one) => one.id === later)?.targets,
    [nextA],
  );

  // 이어받은 배정의 처음 지시가 그 요청이나 그 작업에 준 방향 변경을 가리킬 수 있다.
  const { id: otherRequest } = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  const { id: elsewhere } = ledger.addDirection(user, {
    requestId: otherRequest,
    content: "다른 요청에 준 것",
  });
  const { id: toTaskA } = ledger.addDirection(user, {
    requestId,
    taskId: taskA,
    content: "A에 준 것",
  });
  const count = ledger.changesSince(0).length;
  const rejected: [string, string[], LedgerErrorCode][] = [
    ["다른 요청에 준 방향 변경", [toRequest, elsewhere], "first_instruction_ref_invalid"],
    ["다른 작업에 준 방향 변경", [toTaskA], "first_instruction_ref_invalid"],
    ["없는 방향 변경", ["direction-none"], "direction_not_found"],
    ["같은 방향 변경을 두 번", [toRequest, toRequest], "invalid_argument"],
  ];
  for (const [label, directions, code] of rejected) {
    assert.throws(
      () =>
        ledger.assignTask(
          coordination,
          assignmentFor(ledger, requestId, taskB, {
            teammate: tester,
            succeeds: assignmentB,
            instruction: { content: "이어서 시험해 주세요", directions },
          }),
        ),
      rejectsWith(code),
      label,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  const { id: nextB, instructionId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskB, {
      teammate: tester,
      succeeds: assignmentB,
      instruction: { content: "이어서 시험해 주세요", directions: [toRequest, toTaskB] },
    }),
  );
  const first = assignmentDetail(ledger, nextB).instructions.find(
    (one) => one.id === instructionId,
  );
  assert.deepEqual(first?.refs, [directionRef(toRequest), directionRef(toTaskB)]);
  assert.deepEqual(deliverablesOf(ledger, nextB).directions, []);
});

test("S40: 요청에 방향 변경을 준 뒤 대상 배정의 작업을 다른 요청으로 옮겨도 그 배정에는 전달할 것으로 남고 전달 지시를 더할 수 있다", (t) => {
  const { ledger, requestId, taskA, assignmentA, assignmentB } = setup(t);
  const { id: toRequest } = ledger.addDirection(user, { requestId, content: "환불은 미룬다" });
  const { id: target } = ledger.createRequest(triage, { decided: { title: "옮겨 받는 요청" } });
  ledger.moveTask(user, { taskId: taskA, toRequestId: target });
  assert.deepEqual(deliverablesOf(ledger, assignmentA).directions, [{ directionId: toRequest }]);
  // 요청에 준 방향 변경은 옮겨 간 요청의 것이 되지 않는다.
  assert.deepEqual(ledger.getRequest(target).directions, []);
  assert.doesNotThrow(() => relay(ledger, assignmentA, directionRef(toRequest)));
  assert.deepEqual(deliverablesOf(ledger, assignmentA).directions, []);
  assert.deepEqual(deliverablesOf(ledger, assignmentB).directions, [{ directionId: toRequest }]);
});

test("S40, S44: 출발 배정이 있는 답이 어느 배정에 전달할 것으로 나오는지(출발 배정의 상태, 이어받았는지, 같은 팀원과 범위인지, 이미 전했는지, 전하지 못했다고 표시했는지)", (t) => {
  type Step = "relay" | "stop" | "stopMarked" | "end" | "same" | "otherTeammate" | "otherScope";
  type Expect = "current" | "undelivered" | "delivered";
  const cases: [string, Step[], Expect][] = [
    ["출발 배정이 진행 중이고 전하지 않음", [], "current"],
    ["출발 배정이 진행 중이고 이미 전함", ["relay"], "delivered"],
    ["출발 배정이 중단되고 이어받은 배정이 없음", ["stop"], "undelivered"],
    ["같은 팀원과 같은 범위로 이어받음", ["stop", "same"], "current"],
    // 끝내기로 끝난 출발 배정도 중단된 것과 같이 이어받은 배정으로 넘어간다. 7단계 리뷰 1차에서 더했다.
    ["출발 배정이 끝나고 이어받은 배정이 없음", ["end"], "undelivered"],
    ["출발 배정이 끝난 뒤 같은 팀원과 같은 범위로 이어받음", ["end", "same"], "current"],
    ["출발 배정이 끝난 뒤 다른 팀원으로 이어받음", ["end", "otherTeammate"], "undelivered"],
    ["출발 배정이 끝난 뒤 다른 범위로 이어받음", ["end", "otherScope"], "undelivered"],
    [
      "전한 뒤 출발 배정이 끝나고 같은 팀원과 범위로 이어받음",
      ["relay", "end", "same"],
      "delivered",
    ],
    ["이어받은 배정이 끝난 뒤 다시 이어받음", ["stop", "same", "end", "same"], "current"],
    ["다른 팀원으로 이어받음", ["stop", "otherTeammate"], "undelivered"],
    ["다른 범위로 이어받음", ["stop", "otherScope"], "undelivered"],
    ["전한 뒤 같은 팀원과 범위로 이어받음", ["relay", "stop", "same"], "delivered"],
    ["전한 지시를 전하지 못했다고 표시하고 이어받음", ["relay", "stopMarked", "same"], "current"],
    ["전한 지시를 전하지 못했다고 표시하고 이어받지 않음", ["relay", "stopMarked"], "undelivered"],
    [
      "전한 지시를 전하지 못했다고 표시하고 다른 범위로 이어받음",
      ["relay", "stopMarked", "otherScope"],
      "undelivered",
    ],
    ["두 번 이어받음", ["stop", "same", "stop", "same"], "current"],
    ["두 번째에 다른 팀원으로 이어받음", ["stop", "same", "stop", "otherTeammate"], "undelivered"],
    [
      "첫째에 다른 팀원으로, 둘째에 처음 팀원으로 이어받음",
      ["stop", "otherTeammate", "stop", "same"],
      "current",
    ],
    ["이어받은 배정에서 전함", ["stop", "same", "relay"], "delivered"],
    [
      "이어받은 배정에서 전한 뒤 다시 이어받음",
      ["stop", "same", "relay", "stop", "same"],
      "delivered",
    ],
  ];
  for (const [label, steps, expected] of cases) {
    const { ledger, requestId, taskA, assignmentA, assignmentB, answered } = setup(t);
    const openItemId = answered(assignmentA, taskA);
    const line = [assignmentA];
    let lastRelay = "";
    for (const step of steps) {
      const current = line.at(-1) as string;
      if (step === "relay") {
        lastRelay = relay(ledger, current, answerRef(openItemId));
      } else if (step === "stop") {
        stop(ledger, current);
      } else if (step === "stopMarked") {
        stop(ledger, current, [lastRelay]);
      } else if (step === "end") {
        ledger.requestStop(coordination, {
          assignmentId: current,
          kind: "end",
          reasons: ["session_failed"],
        });
        ledger.endAssignment(coordination, { assignmentId: current });
      } else {
        const overrides =
          step === "otherTeammate"
            ? { teammate: tester }
            : step === "otherScope"
              ? { scope: widerScope }
              : {};
        line.push(succeed(ledger, requestId, taskA, current, overrides));
      }
    }
    const last = line.at(-1) as string;
    for (const assignmentId of [...line, assignmentB]) {
      const shown = deliverablesOf(ledger, assignmentId).answers;
      assert.deepEqual(
        shown,
        expected === "current" && assignmentId === last
          ? [{ openItemId, originAssignmentId: assignmentA }]
          : [],
        `${label}: ${assignmentId}`,
      );
    }
    assert.deepEqual(
      ledger.getRequest(requestId).undeliveredAnswers,
      expected === "undelivered" ? [openItemId] : [],
      label,
    );
    // 전달 지시는 그때 그 배정에 전달할 것으로 나오는 답만 가리킬 수 있다.
    const count = ledger.changesSince(0).length;
    assert.throws(
      () => relay(ledger, assignmentB, answerRef(openItemId)),
      rejectsWith("relay_not_deliverable"),
      label,
    );
    const lastActive = ledger.listAssignments({ assignmentId: last })[0]?.status === "active";
    if (expected === "current") {
      relay(ledger, last, answerRef(openItemId));
      assert.deepEqual(deliverablesOf(ledger, last).answers, [], label);
      assert.deepEqual(ledger.getRequest(requestId).undeliveredAnswers, [], label);
    } else if (lastActive) {
      assert.throws(
        () => relay(ledger, last, answerRef(openItemId)),
        rejectsWith("relay_not_deliverable"),
        label,
      );
      assert.equal(ledger.changesSince(0).length, count, label);
    }
  }
});

test("S40, S46: 답의 종류와 가리킨 것에 따라 전달할 것인지 정해진다. 대상을 적은 승인에 대한 승인이라는 답은 어디에도 나오지 않는다", (t) => {
  type Raise = (
    kit: ReturnType<typeof setup>,
    reportId: string,
    checkId: string,
  ) => {
    fields: Record<string, unknown>;
    answer: Record<string, unknown> | null;
  };
  const target = { teammate: builder, permits: [{ permitId: "permit-refund", version: 1 }] };
  const cases: [string, Raise, boolean][] = [
    [
      "보고를 가리킨 질문",
      (_, reportId) => ({ fields: { kind: "question", reportId }, answer: { answer: "네" } }),
      true,
    ],
    [
      "보고 대신 배정과 확인 내용을 가리킨 질문",
      (kit, _, checkId) => ({
        fields: { kind: "question", assignmentId: kit.assignmentA, checkId },
        answer: { answer: "네" },
      }),
      true,
    ],
    [
      "배정만 가리킨 질문",
      (kit) => ({
        fields: { kind: "question", assignmentId: kit.assignmentA },
        answer: { answer: "네" },
      }),
      true,
    ],
    [
      "대상을 적지 않은 승인",
      (_, reportId) => ({ fields: { kind: "approval", reportId }, answer: { answer: "승인" } }),
      true,
    ],
    [
      "대상을 적은 승인에 거절",
      (_, reportId) => ({
        fields: { kind: "approval", reportId, ...target },
        answer: { answerKind: "deny" },
      }),
      true,
    ],
    [
      "대상을 적은 승인에 승인",
      (_, reportId) => ({
        fields: { kind: "approval", reportId, ...target },
        answer: { answerKind: "approve" },
      }),
      false,
    ],
    [
      "보고를 가리킨 미확인",
      (_, reportId) => ({ fields: { kind: "unverified", reportId }, answer: { answer: "확인함" } }),
      true,
    ],
    [
      "보고를 가리킨 어긋남",
      (_, reportId) => ({ fields: { kind: "mismatch", reportId }, answer: { answer: "맞음" } }),
      true,
    ],
    [
      "보고도 배정도 가리키지 않은 질문",
      () => ({ fields: { kind: "question" }, answer: { answer: "네" } }),
      false,
    ],
    [
      "보고도 배정도 가리키지 않은 승인",
      () => ({ fields: { kind: "approval" }, answer: { answer: "네" } }),
      false,
    ],
    [
      "답하지 않은 질문",
      (_, reportId) => ({ fields: { kind: "question", reportId }, answer: null }),
      false,
    ],
  ];
  for (const [label, raise, deliverable] of cases) {
    const kit = setup(t);
    const { ledger, requestId, taskA, assignmentA, assignmentB } = kit;
    const { id: reportId } = ledger.addReport(coordination, {
      id: "report-q",
      assignmentId: assignmentA,
      kind: "question",
      content: "물어볼 것",
    });
    const { id: checkId } = ledger.recordCheck(verifier, {
      taskId: taskA,
      verdict: "unmet",
      evidence: [revisionMaker(ledger)("09:30")],
    });
    const { fields, answer } = raise(kit, reportId, checkId);
    const { id: openItemId } = ledger.raiseOpenItem(coordination, {
      requestId,
      taskId: taskA,
      content: "확인할 것",
      ...fields,
    } as never);
    if (answer !== null) {
      ledger.resolveOpenItem(user, { openItemId, ...answer } as never);
    }
    const expected = deliverable ? [{ openItemId, originAssignmentId: assignmentA }] : [];
    assert.deepEqual(deliverablesOf(ledger, assignmentA).answers, expected, label);
    assert.deepEqual(deliverablesOf(ledger, assignmentB).answers, [], label);
    assert.deepEqual(ledger.getRequest(requestId).undeliveredAnswers, [], label);
    if (!deliverable) {
      const count = ledger.changesSince(0).length;
      assert.throws(
        () => relay(ledger, assignmentA, answerRef(openItemId)),
        rejectsWith("relay_not_deliverable"),
        label,
      );
      assert.equal(ledger.changesSince(0).length, count, label);
    }
    // 출발 배정을 중단하고 이어받지 않으면, 전달할 것이던 답만 전달하지 않은 답으로 남는다.
    stop(ledger, assignmentA);
    assert.deepEqual(
      ledger.getRequest(requestId).undeliveredAnswers,
      deliverable ? [openItemId] : [],
      label,
    );
  }
});

test("S42: 이어 갈 수 없는 배정과 닫힌 요청의 배정에는 전달할 답이나 방향 변경이 있어도 전달 지시를 더할 수 없고, 닫힌 요청에도 방향 변경은 줄 수 있다", (t) => {
  const { ledger, requestId, taskA, assignmentA, answered } = setup(t);
  const openItemId = answered(assignmentA, taskA);
  const { id: directionId } = ledger.addDirection(user, { requestId, content: "환불은 미룬다" });
  const { id: holdId } = ledger.placeHold(user, { requestId, taskId: taskA });
  const count = ledger.changesSince(0).length;
  for (const delivers of [answerRef(openItemId), directionRef(directionId)]) {
    assert.throws(
      () => relay(ledger, assignmentA, delivers),
      rejectsWith("assignment_unresumable", ["on_hold"]),
      delivers.kind,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  // 전달할 것으로는 여전히 나온다.
  assert.deepEqual(deliverablesOf(ledger, assignmentA), {
    answers: [{ openItemId, originAssignmentId: assignmentA }],
    directions: [{ directionId }],
  });
  ledger.releaseHold(user, { holdId });

  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  const { id: afterClose } = ledger.addDirection(user, { requestId, content: "닫힌 뒤에 준 것" });
  assert.deepEqual(
    ledger.getRequest(requestId).directions.find((one) => one.id === afterClose)?.targets,
    [assignmentA, ledger.getRequest(requestId).assignments[1]?.id],
  );
  assert.throws(
    () => relay(ledger, assignmentA, directionRef(afterClose)),
    rejectsWith("assignment_unresumable"),
  );
});

test("S40, S42: 전달 지시의 인자 규칙. 무엇을 전달하는지 꼭 적고, 다른 지시에는 적지 않으며, 없는 것이나 답하지 않은 것을 가리키면 거부된다", (t) => {
  const { ledger, requestId, taskA, assignmentA } = setup(t);
  const { id: unanswered } = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    assignmentId: assignmentA,
    kind: "question",
    content: "아직 답하지 않은 질문",
  });
  const { id: directionId } = ledger.addDirection(user, { requestId, content: "환불은 미룬다" });
  const cases: [string, Record<string, unknown>, LedgerErrorCode][] = [
    ["전달하는 것 없이 전달", { kind: "relay" }, "invalid_argument"],
    [
      "보완 요청에 전달하는 것",
      { kind: "supplement", delivers: directionRef(directionId) },
      "invalid_argument",
    ],
    [
      "상황 확인에 전달하는 것",
      { kind: "status_check", delivers: directionRef(directionId) },
      "invalid_argument",
    ],
    [
      "정해진 종류가 아님",
      { kind: "relay", delivers: { kind: "report", reportId: "x" } },
      "invalid_argument",
    ],
    [
      "항목이 더 있음",
      { kind: "relay", delivers: { ...directionRef(directionId), extra: 1 } },
      "invalid_argument",
    ],
    [
      "없는 확인할 사항",
      { kind: "relay", delivers: answerRef("item-none") },
      "open_item_not_found",
    ],
    [
      "없는 방향 변경",
      { kind: "relay", delivers: directionRef("direction-none") },
      "direction_not_found",
    ],
    [
      "답하지 않은 질문",
      { kind: "relay", delivers: answerRef(unanswered) },
      "relay_not_deliverable",
    ],
  ];
  const count = ledger.changesSince(0).length;
  for (const [label, input, code] of cases) {
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId: assignmentA,
          content: "전합니다",
          ...input,
        } as never),
      rejectsWith(code),
      label,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
});

test("S33, S46: 처음 지시는 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답만 가리킬 수 있고, 새 배정에서 그 답이 조회된다", (t) => {
  const { ledger, requestId, taskA, taskB, assignmentA } = setup(t);
  const permit = { permitId: "permit-refund", version: 1 };
  const approval = (fields: Record<string, unknown>, answer: Record<string, unknown> | null) => {
    const { id } = ledger.raiseOpenItem(coordination, {
      requestId,
      taskId: taskA,
      kind: "approval",
      content: "환불 권한을 줄까요?",
      ...fields,
    } as never);
    if (answer !== null) {
      ledger.resolveOpenItem(user, { openItemId: id, ...answer } as never);
    }
    return id;
  };
  const approved = approval({ teammate: builder, permits: [permit] }, { answerKind: "approve" });
  const cases: [string, string, LedgerErrorCode][] = [
    [
      "거절이라는 답",
      approval({ teammate: builder, permits: [permit] }, { answerKind: "deny" }),
      "first_instruction_ref_invalid",
    ],
    [
      "다른 팀원을 대상으로 한 승인",
      approval({ teammate: tester, permits: [permit] }, { answerKind: "approve" }),
      "first_instruction_ref_invalid",
    ],
    ["대상을 적지 않은 승인", approval({}, { answer: "네" }), "first_instruction_ref_invalid"],
    [
      "답하지 않은 승인",
      approval({ teammate: builder, permits: [permit] }, null),
      "first_instruction_ref_invalid",
    ],
    [
      "질문의 답",
      (() => {
        const { id } = ledger.raiseOpenItem(coordination, {
          requestId,
          taskId: taskA,
          kind: "question",
          content: "물음",
          teammate: builder,
        });
        ledger.resolveOpenItem(user, { openItemId: id, answer: "네" });
        return id;
      })(),
      "first_instruction_ref_invalid",
    ],
    [
      "다른 작업을 대상으로 한 승인",
      (() => {
        const { id } = ledger.raiseOpenItem(coordination, {
          requestId,
          taskId: taskB,
          kind: "approval",
          content: "다른 작업",
          teammate: builder,
          permits: [permit],
        });
        ledger.resolveOpenItem(user, { openItemId: id, answerKind: "approve" });
        return id;
      })(),
      "first_instruction_ref_invalid",
    ],
    ["없는 확인할 사항", "item-none", "open_item_not_found"],
  ];
  stop(ledger, assignmentA);
  const next = (approvals: string[]) =>
    ledger.assignTask(
      coordination,
      assignmentFor(ledger, requestId, taskA, {
        succeeds: assignmentA,
        permits: [{ ...permit, basis: { kind: "approval", id: approved } }],
        instruction: { content: "환불까지 해 주세요", approvals },
      }),
    );
  const count = ledger.changesSince(0).length;
  for (const [label, openItemId, code] of cases) {
    assert.throws(() => next([approved, openItemId]), rejectsWith(code), label);
  }
  assert.throws(() => next([approved, approved]), rejectsWith("invalid_argument"));
  assert.equal(ledger.changesSince(0).length, count);
  const { id, instructionId } = next([approved]);
  const created = assignmentDetail(ledger, id);
  assert.deepEqual(created.instructions.find((one) => one.id === instructionId)?.refs, [
    answerRef(approved),
  ]);
  assert.deepEqual(created.permits[0]?.basis, { kind: "approval", id: approved });
  // 승인이라는 답은 새 배정에도 전달할 것으로 나오지 않는다.
  assert.deepEqual(created.deliverables, { answers: [], directions: [] });
});

test("S33, S46: 처음 지시가 가리키는 승인은 허용 항목에 근거로 적은 승인과 같아야 하고, 근거로 적는 승인은 그 작업과 그 팀원을 대상으로 한 승인이며 그 대상 허용 항목 가운데 식별자와 판본이 같은 것이 있어야 한다", (t) => {
  const { ledger, requestId, taskA, taskB, assignmentA } = setup(t);
  stop(ledger, assignmentA);
  const refund = { permitId: "permit-refund", version: 1 };
  const db = { permitId: "permit-db-write", version: 3 };
  const approval = (
    fields: Record<string, unknown>,
    answer: Record<string, unknown> | null,
    taskId = taskA,
  ) => {
    const { id } = ledger.raiseOpenItem(coordination, {
      requestId,
      taskId,
      kind: "approval",
      content: "환불 권한을 줄까요?",
      ...fields,
    } as never);
    if (answer !== null) {
      ledger.resolveOpenItem(user, { openItemId: id, ...answer } as never);
    }
    return id;
  };
  const approve = { answerKind: "approve" };
  const both = approval({ teammate: builder, permits: [refund, db] }, approve);
  const other = approval({ teammate: builder, permits: [refund] }, approve);
  const assign = (permits: unknown[], approvals: string[], assignmentId?: string) =>
    ledger.assignTask(
      coordination,
      assignmentFor(ledger, requestId, taskA, {
        succeeds: assignmentA,
        ...(assignmentId === undefined ? {} : { assignmentId }),
        permits: permits as never,
        instruction: { content: "환불까지 해 주세요", approvals },
      }),
    );
  const basedOn = (permit: typeof refund, id: string) => ({
    ...permit,
    basis: { kind: "approval", id },
  });
  const grant = { ...db, basis: { kind: "grant", id: "grant-1" } };
  const cases: [string, () => unknown, LedgerErrorCode][] = [
    // 7단계 리뷰 1차의 재현: 근거로 적은 승인이 없는데 처음 지시가 승인을 가리켰다.
    ["허용 항목이 없는데 승인을 가리킴", () => assign([], [both]), "first_instruction_ref_invalid"],
    [
      "근거가 승인이 아닌 허용 항목만 있는데 승인을 가리킴",
      () => assign([grant], [both]),
      "first_instruction_ref_invalid",
    ],
    [
      "근거로 적은 승인을 가리키지 않음",
      () => assign([basedOn(refund, both)], []),
      "first_instruction_ref_invalid",
    ],
    [
      "근거로 적은 승인과 다른 승인을 가리킴",
      () => assign([basedOn(refund, both)], [other]),
      "first_instruction_ref_invalid",
    ],
    [
      "근거로 적은 승인 가운데 하나만 가리킴",
      () => assign([basedOn(refund, both), basedOn(refund, other)], [both]),
      "first_instruction_ref_invalid",
    ],
    [
      "대상을 적지 않은 승인을 근거로 적음",
      () => {
        const id = approval({}, { answer: "네" });
        return assign([basedOn(refund, id)], [id]);
      },
      "permit_basis_invalid",
    ],
    [
      "거절이라는 답을 근거로 적음",
      () => {
        const id = approval({ teammate: builder, permits: [refund] }, { answerKind: "deny" });
        return assign([basedOn(refund, id)], [id]);
      },
      "permit_basis_invalid",
    ],
    [
      "답하지 않은 승인을 근거로 적음",
      () => {
        const id = approval({ teammate: builder, permits: [refund] }, null);
        return assign([basedOn(refund, id)], [id]);
      },
      "permit_basis_invalid",
    ],
    [
      "다른 작업을 대상으로 한 승인을 근거로 적음",
      () => {
        const id = approval({ teammate: builder, permits: [refund] }, approve, taskB);
        return assign([basedOn(refund, id)], [id]);
      },
      "permit_basis_invalid",
    ],
    [
      "다른 팀원을 대상으로 한 승인을 근거로 적음",
      () => {
        const id = approval({ teammate: tester, permits: [refund] }, approve);
        return assign([basedOn(refund, id)], [id]);
      },
      "permit_basis_invalid",
    ],
    [
      "판본이 다른 허용 항목",
      () => assign([basedOn({ ...refund, version: 2 }, both)], [both]),
      "permit_basis_invalid",
    ],
    [
      "승인의 대상에 없는 허용 항목",
      () => assign([basedOn({ permitId: "permit-mail", version: 1 }, both)], [both]),
      "permit_basis_invalid",
    ],
  ];
  const assignmentChanges = () =>
    ledger.changesSince(0).filter((change) => change.target.kind === "assignment").length;
  const before = assignmentChanges();
  for (const [label, attempt, code] of cases) {
    assert.throws(attempt, rejectsWith(code), label);
    // 시도 앞에 남긴 승인만 더해지고, 배정은 생기지 않는다.
    assert.equal(assignmentChanges(), before, label);
  }
  assert.deepEqual(ledger.listAssignments({ taskId: taskA }), []);

  // 승인받은 항목 가운데 일부만 넘길 수 있다. 같은 승인을 근거로 한 허용 항목이 여럿이어도 처음 지시는 그 승인을 한 번 가리킨다.
  const partial = assign([basedOn(refund, both), grant], [both], "assignment-partial");
  assert.equal(partial.created, true);
  const detail = assignmentDetail(ledger, partial.id);
  assert.deepEqual(
    detail.permits.map((one) => one.basis),
    [
      { kind: "approval", id: both },
      { kind: "grant", id: "grant-1" },
    ],
  );
  assert.deepEqual(detail.instructions[0]?.refs, [answerRef(both)]);

  // 같은 배정의 식별자로 다시 부르면 이 검사 없이 그 배정을 돌려준다.
  const recalled = assign([], [other], "assignment-partial");
  assert.deepEqual(recalled, { ...partial, created: false });

  stop(ledger, partial.id);
  const twice = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskA, {
      succeeds: partial.id,
      permits: [basedOn(refund, both), basedOn(db, both), basedOn(refund, other)] as never,
      instruction: { content: "둘 다 써 주세요", approvals: [other, both] },
    }),
  );
  assert.deepEqual(
    assignmentDetail(ledger, twice.id).instructions.find((one) => one.id === twice.instructionId)
      ?.refs,
    [answerRef(other), answerRef(both)],
  );
});

test("S47: 이어받을 배정과 팀원과 범위를 주고 물으면 그 이어받은 관계의 답마다 전할 수 있는지와 이미 전했는지가 따로 나온다", (t) => {
  const { ledger, requestId, taskA, taskB, assignmentA, assignmentB, answered } = setup(t);
  const delivered = answered(assignmentA, taskA, "첫 답");
  const pending = answered(assignmentA, taskA, "둘째 답");
  const marked = answered(assignmentA, taskA, "셋째 답");
  answered(assignmentB, taskB, "다른 작업의 답");
  const permit = { permitId: "permit-refund", version: 1 };
  const scoped = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    kind: "approval",
    content: "환불 권한을 줄까요?",
    reportId: "report-question-1",
    teammate: builder,
    permits: [permit],
  }).id;
  ledger.resolveOpenItem(user, { openItemId: scoped, answerKind: "approve" });
  const denied = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId: taskA,
    kind: "approval",
    content: "DB 권한을 줄까요?",
    reportId: "report-question-1",
    teammate: builder,
    permits: [permit],
  }).id;
  ledger.resolveOpenItem(user, { openItemId: denied, answerKind: "deny" });
  relay(ledger, assignmentA, answerRef(delivered));
  const markedRelay = relay(ledger, assignmentA, answerRef(marked));
  stop(ledger, assignmentA, [markedRelay]);
  // 같은 팀원과 같은 범위로 한 번 이어받고, 그 배정에서 나온 답도 있다.
  const second = succeed(ledger, requestId, taskA, assignmentA);
  const fromSecond = answered(second, taskA, "이어받은 배정에서 나온 답");
  stop(ledger, second);

  const ask = (teammate: Party, scope: unknown) =>
    ledger
      .listDeliverables({ succeeds: second, teammate, scope: scope as never })
      .map((one) => [one.openItemId, one.originAssignmentId, one.deliverable, one.delivered]);
  // 키의 순서가 달라도 같은 범위다.
  assert.deepEqual(ask(builder, { tools: ["sql"], paths: ["/srv/billing"] }), [
    [delivered, assignmentA, true, true],
    [pending, assignmentA, true, false],
    [marked, assignmentA, true, false],
    [denied, assignmentA, true, false],
    [fromSecond, second, true, false],
  ]);
  assert.deepEqual(ask(builder, widerScope), [
    [delivered, assignmentA, false, true],
    [pending, assignmentA, false, false],
    [marked, assignmentA, false, false],
    [denied, assignmentA, false, false],
    [fromSecond, second, false, false],
  ]);
  assert.deepEqual(
    ask(tester, billingScope).map(([, , deliverable]) => deliverable),
    [false, false, false, false, false],
  );
  // 앞선 배정만 주고 물으면 그 배정까지의 답만 나온다.
  assert.deepEqual(
    ledger
      .listDeliverables({ succeeds: assignmentA, teammate: builder, scope: billingScope })
      .map((one) => one.openItemId),
    [delivered, pending, marked, denied],
  );
  const count = ledger.changesSince(0).length;
  const rejected: [string, Record<string, unknown>, LedgerErrorCode][] = [
    [
      "없는 배정",
      { succeeds: "assignment-none", teammate: builder, scope: billingScope },
      "assignment_not_found",
    ],
    [
      "팀원이 명부의 주체가 아님",
      { succeeds: second, teammate: { kind: "person", name: "박민수" }, scope: billingScope },
      "invalid_party",
    ],
    ["범위가 없음", { succeeds: second, teammate: builder }, "invalid_argument"],
  ];
  for (const [label, input, code] of rejected) {
    assert.throws(() => ledger.listDeliverables(input as never), rejectsWith(code), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
});
test("S40, S47: 전할 답은 사용자가 답한 순서로 나온다. 먼저 물은 질문에 나중에 답하면 나중에 나온다", (t) => {
  const { ledger, requestId, taskA, assignmentA } = setup(t);
  const ask = (index: number) => {
    const { id: reportId } = ledger.addReport(coordination, {
      id: `report-order-${index}`,
      assignmentId: assignmentA,
      kind: "question",
      content: `물음 ${index}`,
    });
    return ledger.raiseOpenItem(coordination, {
      requestId,
      taskId: taskA,
      reportId,
      kind: "question",
      content: `물음 ${index}`,
    }).id;
  };
  const first = ask(1);
  const second = ask(2);
  ledger.resolveOpenItem(user, { openItemId: second, answer: "둘째 답" });
  ledger.resolveOpenItem(user, { openItemId: first, answer: "첫째 답" });
  const answered = [second, first];
  assert.deepEqual(
    deliverablesOf(ledger, assignmentA).answers.map((one) => one.openItemId),
    answered,
  );
  stop(ledger, assignmentA);
  assert.deepEqual(ledger.getRequest(requestId).undeliveredAnswers, answered);
  assert.deepEqual(
    ledger
      .listDeliverables({ succeeds: assignmentA, teammate: builder, scope: billingScope })
      .map((one) => one.openItemId),
    answered,
  );
  const next = succeed(ledger, requestId, taskA, assignmentA);
  assert.deepEqual(
    deliverablesOf(ledger, next).answers.map((one) => one.openItemId),
    answered,
  );
});

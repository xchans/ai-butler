// 작업 24(멈추는 사유와 끝내기, 중단)의 완료 조건을 확인한다.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Ledger, LedgerErrorCode, RequestStopInput } from "./index.ts";
import {
  assignmentDetail,
  assignmentFor,
  builder,
  coordination,
  givenDirection,
  lastWriteSeq,
  minsu,
  openTestLedger,
  rejectsWith,
  stored,
  tester,
  triage,
  user,
} from "./test-support.ts";

/** 요청 전체를 맡긴 요청에 작업 둘과, 각 작업의 배정. */
function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구" },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  const { id: otherTaskId } = ledger.addTask(triage, { requestId, work: "환불 안내문 작성" });
  ledger.setDelegation(user, { requestId, content: "결제 내역 수정까지", whole: true });
  const { id: assignmentId, instructionId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId),
  );
  const { id: otherAssignmentId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, otherTaskId),
  );
  return {
    ledger,
    clock,
    requestId,
    taskId,
    otherTaskId,
    assignmentId,
    instructionId,
    otherAssignmentId,
  };
}

/** 요청 조회의 배정. 지시와 보고, 보고 근거의 내용까지 본다. */
function assignmentOf(ledger: Ledger, assignmentId: string) {
  return assignmentDetail(ledger, assignmentId);
}

const permit = {
  permitId: "permit-refund",
  version: 1,
  basis: { kind: "grant", id: "grant-2" },
} as const;

test("S44: 멈추는 사유는 종류, 사유들, 덧붙인 글, 다음 배정에 더할 허용 항목과 함께 적히고, 적은 뒤에도 배정은 진행 중이며 지시를 더할 수 없다", (t) => {
  const { ledger, clock, requestId, taskId, assignmentId } = setup(t);
  // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
  const delivers = givenDirection(ledger, requestId, taskId);
  clock.set("09:30");
  const result = ledger.requestStop(coordination, {
    assignmentId,
    kind: "stop",
    reasons: ["roster_changed", "scope_change"],
    note: "환불 권한을 더해 다시 맡긴다",
    addPermits: [permit],
  });
  const seq = lastWriteSeq(ledger);
  const expected = {
    kind: "stop",
    reasons: ["roster_changed", "scope_change"],
    note: "환불 권한을 더해 다시 맡긴다",
    addPermits: [permit],
  };
  assert.deepEqual(result, { created: true, ...expected });
  const assignment = assignmentOf(ledger, assignmentId);
  assert.deepEqual(assignment.stopRequest, {
    ...expected,
    requestedAt: stored("09:30"),
    requestedSeq: seq,
  });
  assert.equal(assignment.status, "active");
  assert.deepEqual(
    ledger
      .listAssignments({ requestId })
      .map((one) => one.id)
      .includes(assignmentId),
    true,
  );
  const entry = ledger.getRequest(requestId).changes.find((change) => change.writeSeq === seq);
  assert.deepEqual(
    [entry?.action, entry?.target, entry?.before, entry?.after],
    [
      "requestStop",
      { kind: "assignment", id: assignmentId },
      { stopRequest: null },
      { stopRequest: expected },
    ],
  );
  for (const kind of ["relay", "supplement", "status_check"] as const) {
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind,
          content: "계속해 주세요",
          ...(kind === "relay" ? { delivers } : {}),
        }),
      rejectsWith("stop_requested"),
      kind,
    );
  }
});

test("S44: 멈추는 사유를 다시 적으면 바꾸지 않고 처음 적힌 것이 돌아온다", (t) => {
  const { ledger, assignmentId } = setup(t);
  const first: RequestStopInput = { assignmentId, kind: "end", reasons: ["task_finished"] };
  ledger.requestStop(coordination, first);
  const count = ledger.changesSince(0).length;
  const again = ledger.requestStop(coordination, {
    assignmentId,
    kind: "stop",
    reasons: ["session_failed"],
    note: "다른 사유",
    addPermits: [permit],
  });
  assert.deepEqual(again, {
    created: false,
    kind: "end",
    reasons: ["task_finished"],
    note: null,
    addPermits: [],
  });
  assert.equal(ledger.changesSince(0).length, count);
  // 끝낸 뒤에 다시 적어도 처음 적힌 것이 돌아온다.
  ledger.endAssignment(coordination, { assignmentId });
  assert.equal(ledger.requestStop(coordination, first).created, false);
});

test("S44: 정해진 값이 아닌 사유, 빈 사유, 정해진 값이 아닌 종류, 근거가 없는 허용 항목은 거부된다", (t) => {
  const { ledger, assignmentId } = setup(t);
  const valid = [
    "out_of_scope",
    "task_finished",
    "on_hold",
    "must_stop",
    "request_closed",
    "delegation_changed",
    "roster_changed",
    "scope_change",
    "session_failed",
    "interrupted",
    "start_refused",
  ];
  const cases: [string, Partial<RequestStopInput>, LedgerErrorCode][] = [
    ["정해진 값이 아닌 사유", { reasons: ["user_asked" as never] }, "invalid_argument"],
    ["빈 사유", { reasons: [] }, "invalid_argument"],
    ["같은 사유를 두 번", { reasons: ["on_hold", "on_hold"] }, "invalid_argument"],
    ["정해진 값이 아닌 종류", { kind: "pause" as never }, "invalid_argument"],
    [
      "없는 승인을 근거로 든 허용 항목",
      { addPermits: [{ permitId: "p", version: 1, basis: { kind: "approval", id: "item-none" } }] },
      "open_item_not_found",
    ],
    ["없는 배정", { assignmentId: "assignment-none" }, "assignment_not_found"],
  ];
  for (const [label, change, code] of cases) {
    assert.throws(
      () =>
        ledger.requestStop(coordination, {
          assignmentId,
          kind: "stop",
          reasons: ["session_failed"],
          ...change,
        }),
      rejectsWith(code),
      label,
    );
  }
  assert.equal(assignmentOf(ledger, assignmentId).stopRequest, null);
  // 정해진 사유는 모두 받는다. 원장은 사유가 사실인지 확인하지 않는다.
  assert.deepEqual(
    ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: valid as never })
      .reasons,
    valid,
  );
});

test("S44: 멈추는 사유가 없거나 적힌 종류와 다른 끝내기·중단은 거부되고, 이미 끝났거나 중단된 배정은 다시 바꿀 수 없다", (t) => {
  const { ledger, assignmentId, otherAssignmentId } = setup(t);
  const count = ledger.changesSince(0).length;
  assert.throws(
    () => ledger.endAssignment(coordination, { assignmentId }),
    rejectsWith("stop_not_requested"),
  );
  assert.throws(
    () => ledger.stopAssignment(coordination, { assignmentId }),
    rejectsWith("stop_not_requested"),
  );
  assert.equal(ledger.changesSince(0).length, count);

  ledger.requestStop(coordination, { assignmentId, kind: "end", reasons: ["task_finished"] });
  ledger.requestStop(coordination, {
    assignmentId: otherAssignmentId,
    kind: "stop",
    reasons: ["session_failed"],
  });
  const cases: [string, () => void, LedgerErrorCode][] = [
    [
      "끝남으로 적힌 배정을 중단",
      () => ledger.stopAssignment(coordination, { assignmentId }),
      "stop_kind_mismatch",
    ],
    [
      "중단으로 적힌 배정을 끝냄",
      () => ledger.endAssignment(coordination, { assignmentId: otherAssignmentId }),
      "stop_kind_mismatch",
    ],
    [
      "없는 배정",
      () => ledger.endAssignment(coordination, { assignmentId: "assignment-none" }),
      "assignment_not_found",
    ],
  ];
  for (const [label, attempt, code] of cases) {
    assert.throws(attempt, rejectsWith(code), label);
  }
  ledger.endAssignment(coordination, { assignmentId });
  ledger.stopAssignment(coordination, { assignmentId: otherAssignmentId });
  assert.throws(
    () => ledger.endAssignment(coordination, { assignmentId }),
    rejectsWith("assignment_not_active"),
  );
  assert.throws(
    () => ledger.stopAssignment(coordination, { assignmentId: otherAssignmentId }),
    rejectsWith("assignment_not_active"),
  );
});

test("S44: 끝내거나 중단하면 상태와 그 시각이 조회되고, 그사이 작업의 상태가 바뀌어도 적힌 종류대로 받아들여진다", (t) => {
  type Case = [string, "end" | "stop", (ledger: Ledger, requestId: string, taskId: string) => void];
  const cases: Case[] = [
    ["바뀐 것 없이 끝냄", "end", () => {}],
    [
      "중단으로 적은 뒤 작업이 완료됨",
      "stop",
      (ledger, _r, taskId) => ledger.completeTask(user, { taskId }),
    ],
    [
      "끝남으로 적은 뒤 사용자가 담당을 바로잡음",
      "end",
      (ledger, _r, taskId) => ledger.updateTask(user, { taskId, assignee: minsu }),
    ],
    [
      "끝남으로 적은 뒤 작업이 보류됨",
      "end",
      (ledger, requestId, taskId) => void ledger.placeHold(user, { requestId, taskId }),
    ],
    [
      "중단으로 적은 뒤 요청이 닫힘",
      "stop",
      (ledger, requestId) => ledger.closeRequest(user, { requestId, closedReason: "completed" }),
    ],
  ];
  for (const [label, kind, act] of cases) {
    const { ledger, clock, requestId, taskId, assignmentId } = setup(t);
    ledger.requestStop(coordination, { assignmentId, kind, reasons: ["session_failed"] });
    act(ledger, requestId, taskId);
    clock.set("10:00");
    if (kind === "end") {
      ledger.endAssignment(coordination, { assignmentId });
    } else {
      ledger.stopAssignment(coordination, { assignmentId });
    }
    const seq = lastWriteSeq(ledger);
    const found = assignmentOf(ledger, assignmentId);
    assert.deepEqual(
      [found.status, found.closedAt, found.closedSeq, found.unresumable],
      [kind === "end" ? "ended" : "stopped", stored("10:00"), seq, []],
      label,
    );
    // 진행 중인 배정 목록에서는 빠지고, 요청 조회와 배정 하나의 조회에는 남는다.
    assert.equal(ledger.listAssignments({ taskId }).length, 0, label);
    assert.deepEqual(
      ledger.getRequest(requestId).assignments.find((one) => one.id === assignmentId)?.status,
      found.status,
      label,
    );
    const entry = ledger.getRequest(requestId).changes.find((change) => change.writeSeq === seq);
    assert.deepEqual(
      [entry?.action, entry?.before, entry?.after],
      [
        kind === "end" ? "endAssignment" : "stopAssignment",
        { status: "active" },
        { status: found.status, undelivered: [] },
      ],
      label,
    );
  }
});

test("S44: 끝내거나 중단하면서 적은 전하지 못한 지시가 그렇게 조회되고, 다른 배정의 지시나 없는 지시를 적으면 거부된다", (t) => {
  const { ledger, requestId, taskId, assignmentId, instructionId, otherAssignmentId } = setup(t);
  const { id: relayId } = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "relay",
    content: "환불은 하지 않기로 했어요",
    // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
    delivers: givenDirection(ledger, requestId, taskId),
  });
  const otherFirst = assignmentOf(ledger, otherAssignmentId).instructions[0]?.id ?? "";
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["session_failed"] });
  const count = ledger.changesSince(0).length;
  const cases: [string, string[], LedgerErrorCode][] = [
    ["다른 배정의 지시", [relayId, otherFirst], "instruction_not_in_assignment"],
    ["없는 지시", ["instruction-none"], "instruction_not_in_assignment"],
    ["같은 지시를 두 번", [relayId, relayId], "invalid_argument"],
  ];
  for (const [label, undelivered, code] of cases) {
    assert.throws(
      () => ledger.stopAssignment(coordination, { assignmentId, undelivered }),
      rejectsWith(code),
      label,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  assert.equal(assignmentOf(ledger, assignmentId).status, "active");

  ledger.stopAssignment(coordination, { assignmentId, undelivered: [relayId] });
  const seq = lastWriteSeq(ledger);
  assert.deepEqual(
    assignmentOf(ledger, assignmentId).instructions.map((one) => [one.id, one.undelivered]),
    [
      [instructionId, false],
      [relayId, true],
    ],
  );
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .changes.filter((change) => change.writeSeq === seq)
      .map((change) => [change.target, change.before, change.after]),
    [
      [
        { kind: "assignment", id: assignmentId },
        { status: "active" },
        { status: "stopped", undelivered: [relayId] },
      ],
      [{ kind: "instruction", id: relayId }, { undelivered: false }, { undelivered: true }],
    ],
  );
});

test("S36, S44: 끝났거나 중단된 배정에 지시는 거부되고, 뒤늦게 온 보고는 남는다", (t) => {
  for (const kind of ["end", "stop"] as const) {
    const { ledger, clock, requestId, taskId, assignmentId, otherAssignmentId } = setup(t);
    // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
    const delivers = givenDirection(ledger, requestId, taskId);
    const asked = ledger.addReport(coordination, {
      id: "report-q1",
      assignmentId,
      kind: "question",
      content: "환불까지 할까요?",
    });
    ledger.requestStop(coordination, { assignmentId, kind, reasons: ["scope_change"] });
    if (kind === "end") {
      ledger.endAssignment(coordination, { assignmentId });
    } else {
      ledger.stopAssignment(coordination, { assignmentId });
    }
    const instructions: [string, Record<string, unknown>][] = [
      ["relay", { kind: "relay", delivers }],
      ["supplement", { kind: "supplement" }],
      ["status_check", { kind: "status_check" }],
      ["answer", { kind: "answer", reportId: asked.id }],
    ];
    for (const [label, input] of instructions) {
      assert.throws(
        () =>
          ledger.addInstruction(coordination, {
            assignmentId,
            content: "계속해 주세요",
            ...input,
          } as never),
        rejectsWith("assignment_not_active"),
        `${kind}: ${label}`,
      );
    }
    clock.set("11:00");
    const late = ledger.addReport(coordination, {
      id: "report-late",
      assignmentId,
      kind: "result",
      content: "끝나기 직전까지 한 결과",
      artifacts: [{ title: "수정 내역", content: "건 1~5 취소" }],
    });
    assert.equal(late.created, true, kind);
    const reports = assignmentOf(ledger, assignmentId).reports;
    assert.deepEqual(
      reports.map((one) => [one.id, one.receivedAt]),
      [
        ["report-q1", stored("09:00")],
        ["report-late", stored("11:00")],
      ],
      kind,
    );
    // 다른 배정에는 영향이 없다.
    assert.equal(assignmentOf(ledger, otherAssignmentId).status, "active", kind);
  }
});

test("S35, S36: 끝내거나 중단한 배정을 이어받는 배정이 만들어지고, 그 배정의 답은 이어받은 배정들의 보고를 가리킬 수 있다", (t) => {
  const { ledger, requestId, taskId, assignmentId, otherAssignmentId } = setup(t);
  const firstQuestion = ledger.addReport(coordination, {
    id: "report-q1",
    assignmentId,
    kind: "question",
    content: "환불까지 할까요?",
  });
  const unrelated = ledger.addReport(coordination, {
    id: "report-q2",
    assignmentId: otherAssignmentId,
    kind: "question",
    content: "안내문 말투는?",
  });
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["session_failed"] });
  ledger.stopAssignment(coordination, { assignmentId });
  // 중단한 배정 자체도 식별자로 다시 조회하면 그 팀원과 받은 범위가 그대로 나온다.
  const stopped = assignmentOf(ledger, assignmentId);
  assert.deepEqual(
    [stopped.status, stopped.teammate, stopped.scope],
    ["stopped", builder, { paths: ["/srv/billing"], tools: ["sql"] }],
  );

  const second = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId, {
      succeeds: assignmentId,
      teammate: tester,
      scope: { paths: ["/srv/billing/2026-03"], tools: ["sql", "read-only"] },
    }),
  );
  const secondView = assignmentOf(ledger, second.id);
  // 이어받은 배정의 범위와 앞 배정에 그때 넘긴 범위를 서로 다르게 주어, 어느 쪽에서 읽었는지 가른다.
  assert.deepEqual(secondView.scope, {
    paths: ["/srv/billing/2026-03"],
    tools: ["sql", "read-only"],
  });
  assert.deepEqual(
    [secondView.succeeds, secondView.succeeded],
    [
      assignmentId,
      {
        id: assignmentId,
        teammate: builder,
        scope: { paths: ["/srv/billing"], tools: ["sql"] },
      },
    ],
  );
  const secondQuestion = ledger.addReport(coordination, {
    id: "report-q3",
    assignmentId: second.id,
    kind: "question",
    content: "어느 달까지 볼까요?",
  });
  ledger.requestStop(coordination, {
    assignmentId: second.id,
    kind: "end",
    reasons: ["scope_change"],
  });
  ledger.endAssignment(coordination, { assignmentId: second.id });
  // 한 배정은 한 번만 이어받는다.
  assert.throws(
    () =>
      ledger.assignTask(
        coordination,
        assignmentFor(ledger, requestId, taskId, { succeeds: assignmentId }),
      ),
    rejectsWith("succession_invalid"),
  );
  const third = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId, {
      succeeds: second.id,
      scope: { tools: ["read-only"] },
    }),
  );
  // 끝낸 배정을 이어받아도 중단한 배정을 이어받을 때처럼 이전 배정과 그 팀원, 그때 넘긴 권한 범위가 나온다.
  // 셋째 배정의 범위는 셋째가 받은 것이고, 앞선 배정의 범위는 둘째가 받은 것이다.
  // 끝낸 배정 자체도 식별자로 다시 조회하면 그 팀원과 받은 범위가 그대로 나온다.
  const ended = assignmentOf(ledger, second.id);
  assert.deepEqual(
    [ended.status, ended.teammate, ended.scope],
    ["ended", tester, { paths: ["/srv/billing/2026-03"], tools: ["sql", "read-only"] }],
  );
  const thirdView = assignmentOf(ledger, third.id);
  assert.deepEqual(thirdView.scope, { tools: ["read-only"] });
  assert.deepEqual(
    [thirdView.succeeds, thirdView.succeeded],
    [
      second.id,
      {
        id: second.id,
        teammate: tester,
        scope: { paths: ["/srv/billing/2026-03"], tools: ["sql", "read-only"] },
      },
    ],
  );

  const answers: [string, string, LedgerErrorCode | null][] = [
    ["바로 앞 배정의 보고", secondQuestion.id, null],
    ["앞 배정이 이어받은 배정의 보고", firstQuestion.id, null],
    ["다른 작업의 배정의 보고", unrelated.id, "report_unrelated"],
  ];
  for (const [label, reportId, code] of answers) {
    const attempt = () =>
      ledger.addInstruction(coordination, {
        assignmentId: third.id,
        kind: "answer",
        content: "3월까지만 보고 환불은 하지 마세요",
        reportId,
      });
    if (code === null) {
      const { id } = attempt();
      assert.equal(
        assignmentOf(ledger, third.id).instructions.find((one) => one.id === id)?.reportId,
        reportId,
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
    }
  }
  // 이어받은 배정은 앞 배정의 보고를 가리킬 수 있지만, 앞 배정이 뒤 배정의 보고를 가리킬 일은 없다.
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .assignments.filter((one) => one.taskId === taskId)
      .map((one) => [one.id, one.status]),
    [
      [assignmentId, "stopped"],
      [second.id, "ended"],
      [third.id, "active"],
    ],
  );
});

// 작업 31에서 대응표를 만들며 더했다. S44의 두 문장을 그 상황 그대로 확인하는 테스트가 없었다.
test("S44: 보류와 범위 밖이 함께인 배정의 이어 갈 수 없는 사유 둘을 모두 멈추는 사유로 적고 중단할 수 있다", (t) => {
  const { ledger, requestId, taskId, assignmentId } = setup(t);
  ledger.placeHold(user, { requestId, taskId });
  // 사용자가 담당을 바로잡아 그 작업이 맡긴 작업에서 빠진다.
  ledger.updateTask(user, { taskId, assignee: minsu });
  assert.deepEqual(assignmentOf(ledger, assignmentId).unresumable, ["out_of_scope", "on_hold"]);

  const stopped = ledger.requestStop(coordination, {
    assignmentId,
    kind: "stop",
    reasons: ["on_hold", "out_of_scope"],
  });
  assert.deepEqual(stopped.reasons, ["on_hold", "out_of_scope"]);
  ledger.stopAssignment(coordination, { assignmentId });
  const view = assignmentOf(ledger, assignmentId);
  assert.deepEqual(
    [view.status, view.stopRequest?.kind, view.stopRequest?.reasons],
    ["stopped", "stop", ["on_hold", "out_of_scope"]],
  );
});

test("S44: 이미 중단한 배정에 stopAssignment를 다시 부르면 거부되고 전하지 못한 지시의 표시는 그대로다", (t) => {
  const { ledger, assignmentId, instructionId } = setup(t);
  const { id: checkId } = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "status_check",
    content: "어디까지 됐나요?",
  });
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["session_failed"] });
  ledger.stopAssignment(coordination, { assignmentId, undelivered: [checkId] });
  const flags = () =>
    assignmentOf(ledger, assignmentId).instructions.map((one) => [one.id, one.undelivered]);
  assert.deepEqual(flags(), [
    [instructionId, false],
    [checkId, true],
  ]);
  const count = ledger.changesSince(0).length;

  // 다른 지시를 전하지 못했다고 적어도, 아무것도 적지 않아도 거부된다.
  for (const undelivered of [[instructionId], [], undefined]) {
    assert.throws(
      () =>
        ledger.stopAssignment(coordination, {
          assignmentId,
          ...(undelivered === undefined ? {} : { undelivered }),
        }),
      rejectsWith("assignment_not_active"),
      JSON.stringify(undelivered),
    );
  }
  assert.deepEqual(flags(), [
    [instructionId, false],
    [checkId, true],
  ]);
  assert.equal(assignmentOf(ledger, assignmentId).status, "stopped");
  assert.equal(ledger.changesSince(0).length, count);
});

// 작업 23(지시와 보고)의 완료 조건을 확인한다.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { AddReportInput, Ledger, LedgerErrorCode } from "./index.ts";
import {
  assignmentDetail,
  assignmentFor,
  conversationRevision,
  coordination,
  givenDirection,
  lastWriteSeq,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  stored,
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
  return { ledger, clock, requestId, taskId, assignmentId, instructionId, otherAssignmentId };
}

/** 요청 조회의 배정. 지시와 보고, 보고 근거의 내용까지 본다. */
function assignmentOf(ledger: Ledger, assignmentId: string) {
  return assignmentDetail(ledger, assignmentId);
}

const question = (assignmentId: string, id = "report-q1"): AddReportInput => ({
  id,
  assignmentId,
  kind: "question",
  content: "중복 건을 환불까지 처리할까요?",
});

test("S36: 지시와 보고, 보고 근거는 더하기만 되고 순서대로 조회되며 변경 이력에 남는다", (t) => {
  const { ledger, clock, requestId, assignmentId, instructionId } = setup(t);
  clock.set("09:10");
  const progress = ledger.addReport(coordination, {
    id: "report-p1",
    assignmentId,
    kind: "progress",
    content: "중복 건 12개를 찾았다",
    artifacts: [
      { title: "중복 건 목록", content: "건 1~12", source: "billing.sql" },
      { title: "조회 쿼리", content: "SELECT ..." },
    ],
  });
  const progressSeq = lastWriteSeq(ledger);
  clock.set("09:20");
  const asked = ledger.addReport(coordination, question(assignmentId));
  clock.set("09:30");
  const answer = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "answer",
    content: "환불은 하지 말고 내역만 고쳐 주세요",
    reportId: asked.id,
  });
  const answerSeq = lastWriteSeq(ledger);
  clock.set("09:40");
  const check = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "status_check",
    content: "어디까지 됐나요?",
  });

  const [listId = "", queryId = ""] = progress.artifactIds;
  assert.deepEqual([progress.created, progress.artifactIds.length], [true, 2]);
  const assignment = assignmentOf(ledger, assignmentId);
  assert.deepEqual(
    assignment.instructions.map((one) => [one.id, one.kind, one.reportId, one.createdAt]),
    [
      [instructionId, "first", null, stored("09:00")],
      [answer.id, "answer", asked.id, stored("09:30")],
      [check.id, "status_check", null, stored("09:40")],
    ],
  );
  assert.deepEqual(assignment.reports, [
    {
      id: "report-p1",
      kind: "progress",
      content: "중복 건 12개를 찾았다",
      receivedAt: stored("09:10"),
      receivedSeq: progressSeq,
      artifacts: [
        {
          id: listId,
          reportId: "report-p1",
          title: "중복 건 목록",
          content: "건 1~12",
          source: "billing.sql",
          receivedAt: stored("09:10"),
        },
        {
          id: queryId,
          reportId: "report-p1",
          title: "조회 쿼리",
          content: "SELECT ...",
          source: null,
          receivedAt: stored("09:10"),
        },
      ],
    },
    {
      id: "report-q1",
      kind: "question",
      content: "중복 건을 환불까지 처리할까요?",
      receivedAt: stored("09:20"),
      receivedSeq: progressSeq + 1,
      artifacts: [],
    },
  ]);
  assert.deepEqual(assignment.lastInstruction, { kind: "status_check", at: stored("09:40") });
  assert.deepEqual(assignment.lastReport, { kind: "question", at: stored("09:20") });

  // 변경 이력의 건에는 종류와 가리키는 것만 적는다. 내용은 위의 조회에서 본다.
  const changes = ledger.getRequest(requestId).changes;
  const entry = (seq: number) => changes.find((change) => change.writeSeq === seq);
  assert.deepEqual(
    [entry(progressSeq)?.action, entry(progressSeq)?.target, entry(progressSeq)?.after],
    [
      "addReport",
      { kind: "report", id: "report-p1" },
      { assignmentId, kind: "progress", artifactIds: [listId, queryId] },
    ],
  );
  assert.deepEqual(
    [entry(answerSeq)?.action, entry(answerSeq)?.target, entry(answerSeq)?.after],
    [
      "addInstruction",
      { kind: "instruction", id: answer.id },
      { assignmentId, kind: "answer", reportId: asked.id, cited: [] },
    ],
  );
  // 지시와 보고는 고치거나 지우는 쓰기가 없다.
  for (const name of ["updateInstruction", "removeInstruction", "updateReport", "removeReport"]) {
    assert.equal(name in ledger, false, name);
  }
});

test("S36: 지시와 보고, 보고 근거의 내용은 변경 이력의 어느 건에도 옮겨 적지 않는다", (t) => {
  const { ledger, requestId, taskId, assignmentId, otherAssignmentId } = setup(t);
  const revision = revisionMaker(ledger)("08:50");
  const words = {
    first: "3월 결제 내역에서 중복 청구를 찾아 바로잡아 주세요",
    supplement: "보완할 내용-고유문구-가",
    report: "보고 내용-고유문구-나",
    title: "보고 근거 제목-고유문구-다",
    artifact: "보고 근거 내용-고유문구-라",
    source: "보고 근거 출처-고유문구-마",
  };
  const { artifactIds } = ledger.addReport(coordination, {
    id: "report-r1",
    assignmentId,
    kind: "result",
    content: words.report,
    artifacts: [{ title: words.title, content: words.artifact, source: words.source }],
  });
  ledger.addInstruction(coordination, {
    assignmentId,
    kind: "supplement",
    content: words.supplement,
    cited: [revision, { kind: "artifact", artifactId: artifactIds[0] ?? "" }],
  });
  // 작업을 옮겨도 이력의 건은 그대로다.
  ledger.moveTask(user, {
    taskId,
    toRequestId: ledger.createRequest(triage, { decided: { title: "옮겨 갈 요청" } }).id,
  });
  const written = JSON.stringify(ledger.changesSince(0));
  for (const [label, text] of Object.entries(words)) {
    assert.equal(written.includes(text), false, label);
  }
  // 내용은 원래 줄에서 조회된다.
  const assignment = assignmentOf(ledger, assignmentId);
  assert.deepEqual(
    [assignment.instructions.map((one) => one.content), assignment.reports[0]?.artifacts[0]?.title],
    [[words.first, words.supplement], words.title],
  );
  assert.ok(ledger.getRequest(requestId).assignments.some((one) => one.id === otherAssignmentId));
});

test("S36: 같은 id의 보고를 다시 받으면 하나만 남고 처음 받은 시각이며, 배정이나 종류, 내용, 보고 근거가 다르면 거부되고 처음 보고가 남는다", (t) => {
  const { ledger, clock, assignmentId, otherAssignmentId } = setup(t);
  const report: AddReportInput = {
    id: "report-r1",
    assignmentId,
    kind: "result",
    content: "중복 청구 12건을 바로잡았다",
    artifacts: [
      { title: "수정 내역", content: "건 1~12 취소", source: "billing.sql" },
      { title: "시험 결과", content: "12/12 통과" },
    ],
  };
  const first = ledger.addReport(coordination, report);
  clock.set("10:00");
  const count = ledger.changesSince(0).length;
  assert.deepEqual(ledger.addReport(coordination, report), { ...first, created: false });
  // 출처를 null로 넘긴 것은 비워 둔 것과 같다.
  const withNullSource = {
    ...report,
    artifacts: [report.artifacts?.[0], { title: "시험 결과", content: "12/12 통과", source: null }],
  } as AddReportInput;
  assert.equal(ledger.addReport(coordination, withNullSource).created, false);
  assert.equal(ledger.changesSince(0).length, count);

  const [first0, first1] = report.artifacts ?? [];
  const cases: [string, Partial<AddReportInput>][] = [
    ["다른 배정", { assignmentId: otherAssignmentId }],
    ["다른 종류", { kind: "progress" }],
    ["다른 내용", { content: "중복 청구 11건을 바로잡았다" }],
    ["보고 근거가 빠짐", { artifacts: [first0 as never] }],
    [
      "보고 근거가 더해짐",
      { artifacts: [first0, first1, { title: "더한 것", content: "..." }] as never },
    ],
    ["보고 근거의 순서가 다름", { artifacts: [first1, first0] as never }],
    [
      "보고 근거의 제목이 다름",
      { artifacts: [{ ...first0, title: "수정 목록" }, first1] as never },
    ],
    [
      "보고 근거의 내용이 다름",
      { artifacts: [{ ...first0, content: "건 1~11 취소" }, first1] as never },
    ],
    [
      "보고 근거의 출처가 다름",
      { artifacts: [{ ...first0, source: "other.sql" }, first1] as never },
    ],
  ];
  for (const [label, change] of cases) {
    assert.throws(
      () => ledger.addReport(coordination, { ...report, ...change }),
      rejectsWith("report_conflict"),
      label,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  const [stored1] = assignmentOf(ledger, assignmentId).reports;
  assert.deepEqual(
    [stored1?.receivedAt, stored1?.content, stored1?.artifacts.map((one) => one.title)],
    [stored("09:00"), "중복 청구 12건을 바로잡았다", ["수정 내역", "시험 결과"]],
  );
  assert.deepEqual(assignmentOf(ledger, otherAssignmentId).reports, []);
});

test("S36: 사용자는 지시도 보고도 남길 수 없고, 배정을 다루는 쓰기는 모두 비서만 쓴다", (t) => {
  const { ledger, requestId, taskId, assignmentId } = setup(t);
  const report = ledger.addReport(coordination, question(assignmentId));
  const writes: [string, () => unknown][] = [
    ["assignTask", () => ledger.assignTask(user, assignmentFor(ledger, requestId, taskId))],
    [
      "addInstruction",
      () =>
        ledger.addInstruction(user, { assignmentId, kind: "supplement", content: "더 봐 주세요" }),
    ],
    [
      "addInstruction(answer)",
      () =>
        ledger.addInstruction(user, {
          assignmentId,
          kind: "answer",
          content: "환불은 하지 마세요",
          reportId: report.id,
        }),
    ],
    ["addReport", () => ledger.addReport(user, question(assignmentId, "report-user"))],
    [
      "requestStop",
      () => ledger.requestStop(user, { assignmentId, kind: "stop", reasons: ["session_failed"] }),
    ],
    ["endAssignment", () => ledger.endAssignment(user, { assignmentId })],
    ["stopAssignment", () => ledger.stopAssignment(user, { assignmentId })],
  ];
  const count = ledger.changesSince(0).length;
  for (const [label, attempt] of writes) {
    assert.throws(attempt, rejectsWith("requires_assistant"), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
});

test("S36: 지시의 종류에 중단 요청은 없고, 처음 지시는 배정과 함께만 만들며, 정해진 종류는 그대로 조회된다", (t) => {
  const { ledger, requestId, taskId, assignmentId } = setup(t);
  for (const kind of ["stop", "first", "cancel"]) {
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind: kind as never,
          content: "그만해 주세요",
        }),
      rejectsWith("invalid_argument"),
      kind,
    );
  }
  for (const kind of ["relay", "supplement", "status_check"] as const) {
    // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
    const delivers =
      kind === "relay" ? { delivers: givenDirection(ledger, requestId, taskId) } : {};
    const { id } = ledger.addInstruction(coordination, {
      assignmentId,
      kind,
      content: `${kind} 지시`,
      ...delivers,
    });
    assert.equal(assignmentOf(ledger, assignmentId).instructions.at(-1)?.id, id, kind);
    assert.equal(assignmentOf(ledger, assignmentId).instructions.at(-1)?.kind, kind, kind);
  }
});

test("S36: 답은 그 배정의 보고를 가리켜야 받아들여지고, 관련 없는 배정의 보고나 없는 보고를 가리키면 거부된다. 답이 아닌 지시는 보고를 가리키지 않는다", (t) => {
  const { ledger, assignmentId, otherAssignmentId } = setup(t);
  const own = ledger.addReport(coordination, question(assignmentId));
  const unrelated = ledger.addReport(coordination, question(otherAssignmentId, "report-other"));
  const cases: [string, Record<string, unknown>, LedgerErrorCode | null][] = [
    ["그 배정의 보고에 답함", { kind: "answer", reportId: own.id }, null],
    [
      "관련 없는 배정의 보고에 답함",
      { kind: "answer", reportId: unrelated.id },
      "report_unrelated",
    ],
    ["없는 보고에 답함", { kind: "answer", reportId: "report-none" }, "report_not_found"],
    ["보고를 가리키지 않은 답", { kind: "answer" }, "invalid_argument"],
    ["보고를 가리킨 보완 요청", { kind: "supplement", reportId: own.id }, "invalid_argument"],
    ["보고를 가리킨 상황 확인", { kind: "status_check", reportId: own.id }, "invalid_argument"],
  ];
  for (const [label, input, code] of cases) {
    const attempt = () =>
      ledger.addInstruction(coordination, {
        assignmentId,
        content: "환불은 하지 말고 내역만 고쳐 주세요",
        ...input,
      } as never);
    if (code === null) {
      const { id } = attempt();
      assert.equal(assignmentOf(ledger, assignmentId).instructions.at(-1)?.id, id, label);
      assert.equal(assignmentOf(ledger, assignmentId).instructions.at(-1)?.reportId, own.id, label);
    } else {
      assert.throws(attempt, rejectsWith(code), label);
    }
  }
});

test("S36: 지시에 인용한 판본과 보고 근거가 조회되고, 없는 것을 인용하면 거부된다", (t) => {
  const { ledger, assignmentId, otherAssignmentId } = setup(t);
  const revision = revisionMaker(ledger)("08:50");
  const conversation = conversationRevision(ledger, "08:55");
  const {
    artifactIds: [artifactId = ""],
  } = ledger.addReport(coordination, {
    id: "report-p1",
    assignmentId: otherAssignmentId,
    kind: "progress",
    content: "안내문 초안",
    artifacts: [{ title: "초안", content: "고객님께 ..." }],
  });
  // 인용은 쓰기를 허용하는 근거가 아니어서, 사용자 채널의 판본이나 다른 배정의 보고 근거도 인용할 수 있다.
  const cited = [revision, conversation, { kind: "artifact", artifactId }] as const;
  const { id } = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "supplement",
    content: "안내문 초안과 맞춰 주세요",
    cited,
  });
  const found = assignmentOf(ledger, assignmentId).instructions.find((one) => one.id === id);
  assert.deepEqual(found?.cited, cited);

  const missing: [string, unknown][] = [
    ["없는 판본", { kind: "revision", revisionId: "revision-none" }],
    ["없는 보고 근거", { kind: "artifact", artifactId: "artifact-none" }],
  ];
  for (const [label, ref] of missing) {
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind: "supplement",
          content: "이것도 봐 주세요",
          cited: [ref as never],
        }),
      rejectsWith("evidence_not_found"),
      label,
    );
  }
  assert.throws(
    () =>
      ledger.addInstruction(coordination, {
        assignmentId,
        kind: "supplement",
        content: "이것도 봐 주세요",
        cited: [{ kind: "open_item", openItemId: "x" } as never],
      }),
    rejectsWith("invalid_argument"),
  );
});

test("S36, S42: 이어 갈 수 없는 사유가 있는 배정에는 지시를 더할 수 없고 사유가 함께 밝혀지며, 사유가 없어지면 다시 더할 수 있다", (t) => {
  const { ledger, requestId, taskId, assignmentId } = setup(t);
  // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
  const delivers = givenDirection(ledger, requestId, taskId);
  const { id: holdId } = ledger.placeHold(user, { requestId, taskId });
  const count = ledger.changesSince(0).length;
  for (const kind of ["relay", "supplement", "status_check"] as const) {
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind,
          content: "계속해 주세요",
          ...(kind === "relay" ? { delivers } : {}),
        }),
      rejectsWith("assignment_unresumable", ["on_hold"]),
      kind,
    );
  }
  assert.equal(ledger.changesSince(0).length, count);
  // 보고는 이어 갈 수 없는 배정에도 남는다.
  assert.equal(ledger.addReport(coordination, question(assignmentId)).created, true);
  ledger.releaseHold(user, { holdId });
  assert.doesNotThrow(() =>
    ledger.addInstruction(coordination, {
      assignmentId,
      kind: "relay",
      content: "계속해 주세요",
      delivers,
    }),
  );
});

test("S36: 지시와 보고는 시각이 아니라 쓴 순서대로 조회되고, 마지막 지시와 보고도 쓴 순서로 가린다", (t) => {
  const { ledger, clock, requestId, taskId, assignmentId, instructionId } = setup(t);
  // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
  const delivers = givenDirection(ledger, requestId, taskId);
  clock.set("10:00");
  ledger.addReport(coordination, question(assignmentId, "report-late-clock"));
  // 시계가 뒤로 간 뒤에 쓴 지시와 보고다.
  clock.set("08:00");
  const { id: relayId } = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "relay",
    content: "환불은 하지 않기로 했어요",
    delivers,
  });
  ledger.addReport(coordination, {
    id: "report-early-clock",
    assignmentId,
    kind: "progress",
    content: "절반쯤 했다",
  });
  const detail = assignmentOf(ledger, assignmentId);
  assert.deepEqual(
    detail.instructions.map((one) => [one.id, one.createdAt]),
    [
      [instructionId, stored("09:00")],
      [relayId, stored("08:00")],
    ],
  );
  assert.deepEqual(
    detail.reports.map((one) => [one.id, one.receivedAt]),
    [
      ["report-late-clock", stored("10:00")],
      ["report-early-clock", stored("08:00")],
    ],
  );
  const [summary] = ledger.listAssignments({ assignmentId });
  assert.deepEqual(
    summary?.instructions.map((one) => one.id),
    [instructionId, relayId],
  );
  assert.deepEqual(
    [summary?.lastInstruction, summary?.lastReport, detail.lastReport],
    [
      { kind: "relay", at: stored("08:00") },
      { kind: "progress", at: stored("08:00") },
      { kind: "progress", at: stored("08:00") },
    ],
  );
});

test("S36, S42: 범위에서 빠졌거나 멈추는 사유를 적은 진행 중인 배정에는 지시가 거부되고, 그 배정에 온 보고는 남는다", (t) => {
  type Kit = ReturnType<typeof setup>;
  const cases: [string, (kit: Kit) => void, LedgerErrorCode, string[] | undefined][] = [
    [
      "맡긴 범위를 거둠",
      ({ ledger, requestId }) => {
        const delegation = ledger.getRequest(requestId).delegation;
        ledger.clearDelegation(user, { delegationId: delegation?.id ?? "" });
      },
      "assignment_unresumable",
      ["out_of_scope"],
    ],
    [
      "멈추는 사유를 적음",
      ({ ledger, assignmentId }) =>
        void ledger.requestStop(coordination, {
          assignmentId,
          kind: "stop",
          reasons: ["session_failed"],
        }),
      "stop_requested",
      undefined,
    ],
  ];
  for (const [label, act, code, fields] of cases) {
    const kit = setup(t);
    const { ledger, assignmentId } = kit;
    // 7단계: 전달 지시는 그 배정에 전달할 것을 가리킨다.
    const delivers = givenDirection(ledger, kit.requestId, kit.taskId);
    act(kit);
    assert.equal(assignmentOf(ledger, assignmentId).status, "active", label);
    assert.throws(
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind: "relay",
          content: "계속",
          delivers,
        }),
      rejectsWith(code, fields),
      label,
    );
    const late = ledger.addReport(coordination, {
      id: "report-after",
      assignmentId,
      kind: "result",
      content: "그사이 끝낸 결과",
      artifacts: [{ title: "수정 내역", content: "건 1~3" }],
    });
    assert.equal(late.created, true, label);
    assert.deepEqual(
      assignmentOf(ledger, assignmentId).reports.map((one) => one.id),
      ["report-after"],
      label,
    );
  }
});

test("addInstruction과 addReport의 인자 규칙", (t) => {
  const { ledger, assignmentId } = setup(t);
  const cases: [string, () => unknown, LedgerErrorCode][] = [
    [
      "없는 배정에 지시",
      () =>
        ledger.addInstruction(coordination, {
          assignmentId: "assignment-none",
          kind: "relay",
          content: "x",
        }),
      "assignment_not_found",
    ],
    [
      "빈 지시",
      () => ledger.addInstruction(coordination, { assignmentId, kind: "relay", content: " " }),
      "invalid_argument",
    ],
    [
      "없는 배정에 보고",
      () => ledger.addReport(coordination, question("assignment-none")),
      "assignment_not_found",
    ],
    [
      "id가 없는 보고",
      () => ledger.addReport(coordination, question(assignmentId, "")),
      "invalid_argument",
    ],
    [
      "정해진 종류가 아닌 보고",
      () => ledger.addReport(coordination, { ...question(assignmentId), kind: "done" as never }),
      "invalid_argument",
    ],
    [
      "빈 보고",
      () => ledger.addReport(coordination, { ...question(assignmentId), content: "" }),
      "invalid_argument",
    ],
    [
      "제목이 없는 보고 근거",
      () =>
        ledger.addReport(coordination, {
          ...question(assignmentId),
          artifacts: [{ content: "내용" } as never],
        }),
      "invalid_argument",
    ],
    [
      "정해지지 않은 필드",
      () => ledger.addReport(coordination, { ...question(assignmentId), receivedAt: "x" } as never),
      "invalid_argument",
    ],
  ];
  for (const [label, attempt, code] of cases) {
    assert.throws(attempt, rejectsWith(code), label);
  }
  assert.deepEqual(assignmentOf(ledger, assignmentId).reports, []);
});

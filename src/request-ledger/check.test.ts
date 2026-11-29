// 작업 25(확인 내용과 보고 근거)의 완료 조건을 확인한다.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type Ledger, type LedgerErrorCode, openLedger, type RecordCheckInput } from "./index.ts";
import {
  assignmentDetail,
  assignmentFor,
  at,
  connector,
  coordination,
  jiwon,
  lastWriteSeq,
  minsu,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  stored,
  testClock,
  triage,
  user,
  verifier,
} from "./test-support.ts";

type ArtifactRef = { readonly kind: "artifact"; readonly artifactId: string };

/** 약속한 일이 있는 요청 전체를 맡기고, 작업 둘에 각각 배정을 만든다. */
function setup(t: TestContext, options: { notify?: boolean } = {}) {
  const { ledger, clock } = openTestLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "3월 결제 중복 청구",
      promise: { work: "중복 청구를 바로잡는다", ...(options.notify ? { notify: [jiwon] } : {}) },
    },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  const { id: otherTaskId } = ledger.addTask(triage, { requestId, work: "환불 안내문 작성" });
  ledger.setDelegation(user, { requestId, content: "결제 내역 수정까지", whole: true });
  const { id: assignmentId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId),
  );
  const { id: otherAssignmentId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, otherTaskId),
  );
  let count = 0;
  /** 보고 근거 하나가 붙은 보고를 받는다. 시각을 주면 그 시각에 받는다. */
  const report = (
    options: { kind?: "progress" | "question" | "result"; at?: string; assignment?: string } = {},
  ) => {
    if (options.at !== undefined) {
      clock.set(options.at);
    }
    count += 1;
    const { id, artifactIds } = ledger.addReport(coordination, {
      id: `report-${count}`,
      assignmentId: options.assignment ?? assignmentId,
      kind: options.kind ?? "result",
      content: `${count}번째 보고`,
      artifacts: [{ title: "수정 내역", content: `${count}번째 보고의 수정 내역` }],
    });
    const artifact: ArtifactRef = { kind: "artifact", artifactId: artifactIds[0] ?? "" };
    return { reportId: id, artifact };
  };
  return {
    ledger,
    clock,
    revisionAt,
    requestId,
    taskId,
    otherTaskId,
    assignmentId,
    otherAssignmentId,
    report,
  };
}

function taskOf(ledger: Ledger, requestId: string, taskId: string) {
  const task = ledger.getRequest(requestId).tasks.find((candidate) => candidate.id === taskId);
  assert.ok(task, `작업 ${taskId}가 조회되지 않는다`);
  return task;
}

test("S38: 확인 내용은 대상, 판정, 부족한 점, 본 근거와 함께 보고와 구분되어 조회되고, 변경 이력에 남는다", (t) => {
  const { ledger, clock, revisionAt, requestId, taskId, assignmentId, report } = setup(t);
  const ticket = revisionAt("09:05");
  const { reportId, artifact } = report({ at: "09:10" });
  clock.set("09:20");
  const taskCheck = ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [ticket, artifact],
    resultReportId: reportId,
  });
  const taskSeq = lastWriteSeq(ledger);
  clock.set("09:30");
  // 팀원의 보고 없이 판본만 본 확인 내용도 남길 수 있다.
  const promiseCheck = ledger.recordCheck(verifier, {
    requestId,
    verdict: "unmet",
    shortfall: "환불 안내가 아직 나가지 않았다",
    evidence: [ticket],
  });
  const promiseSeq = lastWriteSeq(ledger);

  const view = ledger.getRequest(requestId);
  const ticketView = view.checks[0]?.evidence[0];
  assert.ok(ticketView?.kind === "revision" && ticketView.revision.id === ticket.revisionId);
  assert.deepEqual(view.checks, [
    {
      id: taskCheck.id,
      requestId,
      taskId,
      verdict: "met",
      shortfall: null,
      evidence: [
        ticketView,
        {
          kind: "artifact",
          artifact: {
            id: artifact.artifactId,
            reportId,
            title: "수정 내역",
            content: "1번째 보고의 수정 내역",
            source: null,
            receivedAt: stored("09:10"),
          },
        },
      ],
      resultReportId: reportId,
      createdAt: stored("09:20"),
      createdSeq: taskSeq,
      counted: true,
    },
    {
      id: promiseCheck.id,
      requestId,
      taskId: null,
      verdict: "unmet",
      shortfall: "환불 안내가 아직 나가지 않았다",
      evidence: [ticketView],
      resultReportId: null,
      createdAt: stored("09:30"),
      createdSeq: promiseSeq,
      counted: true,
    },
  ]);
  // 보고는 배정에, 확인 내용은 요청에 따로 나온다.
  assert.deepEqual(
    assignmentDetail(ledger, assignmentId).reports.map((one) => one.id),
    [reportId],
  );
  const entry = view.changes.find((change) => change.writeSeq === taskSeq);
  assert.deepEqual(
    [entry?.action, entry?.target, entry?.after],
    [
      "recordCheck",
      { kind: "check", id: taskCheck.id },
      { requestId, taskId, verdict: "met", shortfall: null, resultReportId: reportId },
    ],
  );
  assert.deepEqual(entry?.evidence, [ticket, artifact]);
});

test("S38: recordCheck의 인자 규칙: 비서만 남기고, 대상은 작업이나 약속한 일 하나이며, 본 근거가 하나는 있어야 한다", (t) => {
  const { ledger, revisionAt, requestId, taskId } = setup(t);
  const ticket = revisionAt("09:05");
  const base: RecordCheckInput = { taskId, verdict: "met", evidence: [ticket] };
  const cases: [string, () => unknown, LedgerErrorCode][] = [
    ["사용자의 쓰기", () => ledger.recordCheck(user, base), "requires_assistant"],
    [
      "본 근거 없음",
      () => ledger.recordCheck(verifier, { ...base, evidence: [] }),
      "evidence_required",
    ],
    ["대상이 둘", () => ledger.recordCheck(verifier, { ...base, requestId }), "invalid_argument"],
    [
      "대상이 없음",
      () => ledger.recordCheck(verifier, { verdict: "met", evidence: [ticket] }),
      "invalid_argument",
    ],
    [
      "정해진 값이 아닌 판정",
      () => ledger.recordCheck(verifier, { ...base, verdict: "partial" as never }),
      "invalid_argument",
    ],
    [
      "없는 작업",
      () => ledger.recordCheck(verifier, { ...base, taskId: "task-none" }),
      "task_not_found",
    ],
    [
      "없는 요청",
      () =>
        ledger.recordCheck(verifier, {
          requestId: "request-none",
          verdict: "met",
          evidence: [ticket],
        }),
      "request_not_found",
    ],
    [
      "없는 보고 근거",
      () =>
        ledger.recordCheck(verifier, {
          ...base,
          evidence: [{ kind: "artifact", artifactId: "artifact-none" }],
        }),
      "evidence_not_found",
    ],
  ];
  const count = ledger.changesSince(0).length;
  for (const [label, attempt, code] of cases) {
    assert.throws(attempt, rejectsWith(code), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
  assert.deepEqual(ledger.getRequest(requestId).checks, []);
});

test("S47: 작업에 대한 확인 내용에는 그 작업의 끝났거나 중단된 배정에 온 결과 보고도 대상으로 적을 수 있고, 다른 작업의 보고나 진행 보고, 약속한 일에 대한 확인 내용에 적으면 거부된다", (t) => {
  const { ledger, requestId, taskId, assignmentId, otherAssignmentId, report } = setup(t);
  const own = report();
  const progress = report({ kind: "progress" });
  const other = report({ assignment: otherAssignmentId });
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["session_failed"] });
  ledger.stopAssignment(coordination, { assignmentId });

  const cases: [string, Partial<RecordCheckInput>, LedgerErrorCode | null][] = [
    ["중단된 배정에 온 그 작업의 결과 보고", { taskId, resultReportId: own.reportId }, null],
    ["다른 작업의 결과 보고", { taskId, resultReportId: other.reportId }, "result_report_invalid"],
    ["진행 보고", { taskId, resultReportId: progress.reportId }, "result_report_invalid"],
    [
      "약속한 일에 대한 확인 내용",
      { requestId, resultReportId: own.reportId },
      "result_report_invalid",
    ],
    ["없는 보고", { taskId, resultReportId: "report-none" }, "report_not_found"],
  ];
  for (const [label, input, code] of cases) {
    const attempt = () =>
      ledger.recordCheck(verifier, { verdict: "met", evidence: [own.artifact], ...input });
    if (code === null) {
      const { id } = attempt();
      assert.equal(
        ledger.getRequest(requestId).checks.find((one) => one.id === id)?.resultReportId,
        own.reportId,
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
    }
  }
});

test("S47: 끝났거나 중단된 배정에 뒤늦게 온 결과 보고는 대상으로 적을 수 있고, 질문이나 진행 보고는 배정이 어떤 상태든 적을 수 없다", (t) => {
  const { ledger, requestId, taskId, assignmentId, report } = setup(t);
  const question = report({ kind: "question" });
  ledger.requestStop(coordination, { assignmentId, kind: "end", reasons: ["task_finished"] });
  ledger.endAssignment(coordination, { assignmentId });
  const lateResult = report();
  const lateProgress = report({ kind: "progress" });
  const lateQuestion = report({ kind: "question" });
  const { id: next } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId, { succeeds: assignmentId }),
  );
  ledger.requestStop(coordination, { assignmentId: next, kind: "stop", reasons: ["interrupted"] });
  ledger.stopAssignment(coordination, { assignmentId: next });
  const stoppedResult = report({ assignment: next });

  const cases: [string, string, LedgerErrorCode | null][] = [
    ["끝난 배정에 뒤늦게 온 결과 보고", lateResult.reportId, null],
    ["중단된 배정에 뒤늦게 온 결과 보고", stoppedResult.reportId, null],
    ["진행 중일 때 온 질문 보고", question.reportId, "result_report_invalid"],
    ["끝난 배정에 뒤늦게 온 진행 보고", lateProgress.reportId, "result_report_invalid"],
    ["끝난 배정에 뒤늦게 온 질문 보고", lateQuestion.reportId, "result_report_invalid"],
  ];
  for (const [label, resultReportId, code] of cases) {
    const attempt = () =>
      ledger.recordCheck(verifier, {
        taskId,
        verdict: "met",
        evidence: [lateResult.artifact],
        resultReportId,
      });
    if (code === null) {
      const { id } = attempt();
      assert.equal(
        ledger.getRequest(requestId).checks.find((one) => one.id === id)?.resultReportId,
        resultReportId,
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
    }
  }
});

test("S38: 확인 내용이 본 보고 근거와 보지 않은 보고 근거를 함께 달면 완료로도 약속한 일의 확인으로도 쓸 수 없다", (t) => {
  const { ledger, requestId, taskId, report } = setup(t);
  const seen = report();
  const unseen = report();
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [seen.artifact] });
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [seen.artifact] });
  for (const evidence of [
    [seen.artifact, unseen.artifact],
    [unseen.artifact, seen.artifact],
  ]) {
    assert.throws(
      () => ledger.completeTask(verifier, { taskId, evidence }),
      rejectsWith("artifact_unchecked"),
    );
    assert.throws(
      () =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved", evidence }],
        }),
      rejectsWith("artifact_unchecked"),
    );
  }
  ledger.completeTask(verifier, { taskId, evidence: [seen.artifact] });
  assert.equal(taskOf(ledger, requestId, taskId).status, "done");
});

test("S38: 확인 내용이 없거나, 가장 나중 판정이 부족이거나, 확인 내용이 본 근거에 들지 않은 보고 근거로는 비서가 작업을 완료로 쓸 수 없다", (t) => {
  type Kit = ReturnType<typeof setup>;
  type Case = [string, (kit: Kit, artifact: ArtifactRef) => void, LedgerErrorCode | null];
  const cases: Case[] = [
    ["확인 내용이 없음", () => {}, "artifact_unchecked"],
    [
      "부족으로 판정함",
      ({ ledger, taskId }, artifact) =>
        void ledger.recordCheck(verifier, { taskId, verdict: "unmet", evidence: [artifact] }),
      "artifact_unchecked",
    ],
    [
      "다른 보고 근거를 보고 확인됨으로 판정함",
      ({ ledger, taskId, report }) =>
        void ledger.recordCheck(verifier, {
          taskId,
          verdict: "met",
          evidence: [report().artifact],
        }),
      "artifact_unchecked",
    ],
    [
      "확인됨으로 판정한 뒤 다시 부족으로 판정함",
      ({ ledger, taskId }, artifact) => {
        ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
        ledger.recordCheck(verifier, { taskId, verdict: "unmet", evidence: [artifact] });
      },
      "artifact_unchecked",
    ],
    [
      "다른 작업을 확인됨으로 판정함",
      ({ ledger, otherTaskId }, artifact) =>
        void ledger.recordCheck(verifier, {
          taskId: otherTaskId,
          verdict: "met",
          evidence: [artifact],
        }),
      "artifact_unchecked",
    ],
    [
      "약속한 일만 확인됨으로 판정함",
      ({ ledger, requestId }, artifact) =>
        void ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] }),
      "artifact_unchecked",
    ],
    [
      "부족으로 판정한 뒤 다시 확인됨으로 판정함",
      ({ ledger, taskId }, artifact) => {
        ledger.recordCheck(verifier, { taskId, verdict: "unmet", evidence: [artifact] });
        ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
      },
      null,
    ],
  ];
  for (const [label, act, code] of cases) {
    const kit = setup(t);
    const { ledger, requestId, taskId, report } = kit;
    const { artifact } = report();
    act(kit, artifact);
    const attempt = () => ledger.completeTask(verifier, { taskId, evidence: [artifact] });
    if (code === null) {
      attempt();
      const task = taskOf(ledger, requestId, taskId);
      assert.deepEqual([task.status, task.completion?.confirmed], ["done", "from_record"], label);
      // 판단할 때 본 보고 근거의 내용이 그대로 나온다.
      assert.deepEqual(
        task.completion?.evidence.map((one) =>
          one.kind === "artifact" ? one.artifact.content : one.kind,
        ),
        ["1번째 보고의 수정 내역"],
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
      assert.equal(taskOf(ledger, requestId, taskId).status, "todo", label);
    }
  }
});

test("S38: 판본 하나를 보고 작업을 부족으로 판정한 뒤 그 판본만 달아 완료로 쓰면 거부되고, 보지 않은 새 판본을 함께 달면 완료로 쓸 수 있다", (t) => {
  const { ledger, revisionAt, requestId, taskId } = setup(t);
  const seen = revisionAt("09:05");
  ledger.recordCheck(verifier, {
    taskId,
    verdict: "unmet",
    shortfall: "누락 3건",
    evidence: [seen],
  });
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [seen] }),
    rejectsWith("check_unmet"),
  );
  ledger.completeTask(verifier, { taskId, evidence: [seen, revisionAt("09:20")] });
  assert.equal(taskOf(ledger, requestId, taskId).status, "done");
});

test("S38, S47: 작업의 할 일이 바뀌면 그 전의 판정은 세지 않아 다시 판정하기 전에는 그 보고 근거로 완료로 쓸 수 없다", (t) => {
  const { ledger, requestId, taskId, report } = setup(t);
  const { artifact } = report();
  const { id: before } = ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [artifact],
  });
  ledger.updateTask(user, { taskId, work: "결제 내역 수정과 영수증 재발행" });
  const counted = () => ledger.getRequest(requestId).checks.map((one) => [one.id, one.counted]);
  assert.deepEqual(counted(), [[before, false]]);
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [artifact] }),
    rejectsWith("artifact_unchecked"),
  );
  // 앞선 판정이 부족이었어도 할 일이 바뀐 뒤에는 그 판정으로 막지 않는다.
  const { id: after } = ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [artifact],
  });
  assert.deepEqual(counted(), [
    [before, false],
    [after, true],
  ]);
  ledger.completeTask(verifier, { taskId, evidence: [artifact] });
  assert.equal(taskOf(ledger, requestId, taskId).status, "done");
});

test("S17, S38: 약속한 일의 확인은 약속한 일에 대한 가장 나중 판정이 확인됨이고 그 확인 내용이 본 보고 근거로만 채운다", (t) => {
  type Kit = ReturnType<typeof setup>;
  type Case = [string, (kit: Kit, artifact: ArtifactRef) => void, LedgerErrorCode | null];
  const cases: Case[] = [
    ["확인 내용이 없음", () => {}, "artifact_unchecked"],
    [
      "작업만 확인됨으로 판정함",
      ({ ledger, taskId }, artifact) =>
        void ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] }),
      "artifact_unchecked",
    ],
    [
      "약속한 일을 부족으로 판정함",
      ({ ledger, requestId }, artifact) =>
        void ledger.recordCheck(verifier, { requestId, verdict: "unmet", evidence: [artifact] }),
      "artifact_unchecked",
    ],
    [
      "확인됨으로 판정한 뒤 해 주기로 한 일이 바뀜",
      ({ ledger, requestId }, artifact) => {
        ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
        ledger.updateRequest(user, {
          requestId,
          promise: { work: "중복 청구를 바로잡고 환불한다" },
        });
      },
      "artifact_unchecked",
    ],
    [
      "확인됨으로 판정함",
      ({ ledger, requestId }, artifact) =>
        void ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] }),
      null,
    ],
    [
      "확인됨으로 판정한 뒤 결과를 알릴 사람만 바뀜",
      ({ ledger, requestId }, artifact) => {
        ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
        ledger.updateRequest(user, {
          requestId,
          promise: { work: "중복 청구를 바로잡는다", notify: [] },
        });
      },
      null,
    ],
  ];
  for (const [label, act, code] of cases) {
    const kit = setup(t);
    const { ledger, requestId, report } = kit;
    const { artifact } = report();
    act(kit, artifact);
    const attempt = () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
      });
    if (code === null) {
      attempt();
      const closure = ledger.getRequest(requestId).closure;
      assert.deepEqual(
        closure?.confirmations.map((one) => [one.confirmation, one.filledBy]),
        [["outcome_achieved", "evidence"]],
        label,
      );
    } else {
      assert.throws(attempt, rejectsWith(code), label);
      assert.equal(ledger.getRequest(requestId).closure, null, label);
    }
  }
});

test("S38, S47: 약속한 일을 확인됨으로 판정한 뒤 결과를 알릴 사람을 실제로 더하고 빼도 판정이 계속 세어진다", (t) => {
  const { ledger, requestId, report } = setup(t, { notify: true });
  const { artifact } = report();
  const { id: checkId } = ledger.recordCheck(verifier, {
    requestId,
    verdict: "met",
    evidence: [artifact],
  });
  const seqs = () => {
    const view = ledger.getRequest(requestId);
    return [view.promiseSeq, view.promiseWorkSeq];
  };
  const [promiseSeq, workSeq] = seqs();
  const counted = () =>
    ledger.getRequest(requestId).checks.find((one) => one.id === checkId)?.counted;

  ledger.updateRequest(user, {
    requestId,
    promise: { work: "중복 청구를 바로잡는다", notify: [jiwon, minsu] },
  });
  const added = lastWriteSeq(ledger);
  assert.deepEqual(seqs(), [added, workSeq]);
  assert.notEqual(added, promiseSeq);
  assert.equal(counted(), true);

  ledger.updateRequest(user, {
    requestId,
    promise: { work: "중복 청구를 바로잡는다", notify: [] },
  });
  const removed = lastWriteSeq(ledger);
  assert.deepEqual(seqs(), [removed, workSeq]);
  assert.equal(counted(), true);
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
  });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S38: 약속한 일을 판본 하나로 부족이라 판정한 뒤 그 판본만으로는 닫을 수 없고, 보지 않은 판본을 함께 내면 닫힌다", (t) => {
  const { ledger, revisionAt, requestId } = setup(t);
  const seen = revisionAt("09:05");
  ledger.recordCheck(verifier, { requestId, verdict: "unmet", evidence: [seen] });
  const close = (evidence: readonly { kind: "revision"; revisionId: string }[]) =>
    ledger.closeRequest(verifier, {
      requestId,
      closedReason: "completed",
      confirmations: [{ confirmation: "outcome_achieved", evidence }],
    });
  assert.throws(() => close([seen]), rejectsWith("check_unmet"));
  close([seen, revisionAt("09:20")]);
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S17, S37: 보고 근거는 작업의 완료와 약속한 일의 확인에만 달고, 전달·인수·철회의 확인, 보류 풀기, 사유 거두기, 다시 열기, 닫을 때 함께 낸 근거에 달면 누가 써도 거부된다", (t) => {
  const kit = setup(t, { notify: true });
  const { ledger, revisionAt, requestId, taskId, report } = kit;
  const { artifact } = report();
  const { id: holdId } = ledger.placeHold(user, { requestId, taskId });
  const outcome = { confirmation: "outcome_achieved" as const, evidence: [revisionAt("09:05")] };
  const delivered = (evidence: readonly unknown[]) => ({
    confirmation: "result_delivered" as const,
    party: jiwon,
    evidence: evidence as never,
  });
  const writes: [string, (actor: typeof user) => unknown][] = [
    [
      "결과가 전달됐다는 확인",
      (actor) =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "completed",
          confirmations: [outcome, delivered([artifact])],
        }),
    ],
    [
      "닫을 때 함께 낸 근거",
      (actor) =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "completed",
          evidence: [artifact],
          confirmations: [outcome, delivered([revisionAt("09:06")])],
        }),
    ],
    [
      "넘겨받았다는 확인",
      (actor) =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "transferred",
          transferee: jiwon,
          confirmations: [{ confirmation: "handover_accepted", evidence: [artifact] }],
        }),
    ],
    [
      "철회 확인",
      (actor) =>
        ledger.setEnding(actor, {
          requestId,
          endingReason: "withdrawn",
          evidence: [revisionAt("09:07"), artifact],
        }),
    ],
    ["보류 풀기", (actor) => ledger.releaseHold(actor, { holdId, evidence: [artifact] })],
  ];
  for (const actor of [user, verifier]) {
    for (const [label, attempt] of writes) {
      assert.throws(
        () => attempt(actor),
        rejectsWith("evidence_not_allowed"),
        `${actor.kind}: ${label}`,
      );
    }
  }
  assert.equal(ledger.getRequest(requestId).closure, null);
  assert.equal(ledger.getRequest(requestId).holds.length, 1);

  // 사유 거두기와 다시 열기.
  ledger.releaseHold(user, { holdId });
  const { id: endingId } = ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
  for (const actor of [user, verifier]) {
    assert.throws(
      () => ledger.clearEnding(actor, { requestId, endingId, evidence: [artifact] }),
      rejectsWith("evidence_not_allowed"),
      `${actor.kind}: 사유 거두기`,
    );
  }
  ledger.clearEnding(user, { requestId, endingId });
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  for (const actor of [user, verifier]) {
    assert.throws(
      () => ledger.reopenRequest(actor, { requestId, evidence: [artifact] }),
      rejectsWith("evidence_not_allowed"),
      `${actor.kind}: 다시 열기`,
    );
  }
});

test("사용자는 확인 내용 없이도 보고 근거를 달아 작업을 완료하거나 약속한 일의 확인을 채울 수 있다", (t) => {
  const { ledger, requestId, taskId, report } = setup(t);
  const { artifact } = report();
  ledger.completeTask(user, { taskId, evidence: [artifact] });
  assert.equal(taskOf(ledger, requestId, taskId).completion?.by, "user");
  ledger.closeRequest(user, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
  });
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .closure?.confirmations.map((one) => [one.confirmation, one.filledBy]),
    [["outcome_achieved", "evidence"]],
  );
});

test("S37: 사용자가 작업의 상태를 바로잡은 뒤에는 그 전에 받은 보고의 근거로 완료로 쓸 수 없고, 같은 id로 다시 받아도 그 전에 받은 보고로 보며, 그 뒤에 받은 보고의 근거로는 쓸 수 있다", (t) => {
  const { ledger, clock, assignmentId, requestId, taskId, report } = setup(t);
  const early = report({ at: "09:30" });
  clock.set("09:40");
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [early.artifact] });
  clock.set("10:00");
  ledger.updateTask(user, { taskId, status: "in_progress" });

  clock.set("10:30");
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [early.artifact] });
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [early.artifact] }),
    rejectsWith("evidence_too_early"),
  );
  // 같은 보고를 정정 뒤에 다시 받아도 처음 받은 시각(9시 30분)으로 본다.
  const again = ledger.addReport(coordination, {
    id: early.reportId,
    assignmentId,
    kind: "result",
    content: "1번째 보고",
    artifacts: [{ title: "수정 내역", content: "1번째 보고의 수정 내역" }],
  });
  assert.equal(again.created, false);
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [early.artifact] }),
    rejectsWith("evidence_too_early"),
  );
  assert.equal(taskOf(ledger, requestId, taskId).status, "in_progress");

  const late = report({ at: "11:00" });
  clock.set("11:10");
  ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [early.artifact, late.artifact],
  });
  ledger.completeTask(verifier, { taskId, evidence: [early.artifact, late.artifact] });
  assert.equal(taskOf(ledger, requestId, taskId).status, "done");
});

test("S37: 비서가 보고 근거로 완료한 작업은 그 보고를 받은 시각보다 원본 시각이 뒤인 판본으로 되돌릴 수 있다", (t) => {
  const { ledger, clock, revisionAt, requestId, taskId, report } = setup(t);
  const { artifact } = report({ at: "09:30" });
  clock.set("09:40");
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
  clock.set("09:50");
  ledger.completeTask(verifier, { taskId, evidence: [artifact] });

  clock.set("12:00");
  for (const hhmm of ["09:20", "09:30"]) {
    assert.throws(
      () => ledger.updateTask(verifier, { taskId, status: "todo", evidence: [revisionAt(hhmm)] }),
      rejectsWith("evidence_too_early"),
      hhmm,
    );
  }
  // 완료한 시각(9시 50분)이 아니라 보고를 받은 시각(9시 30분)보다 뒤인지로 가린다.
  ledger.updateTask(verifier, { taskId, status: "todo", evidence: [revisionAt("09:40")] });
  assert.deepEqual(
    [taskOf(ledger, requestId, taskId).status, taskOf(ledger, requestId, taskId).completion],
    ["todo", null],
  );
});

test("S20, S37: 사용자가 다시 연 요청은 다시 연 뒤에 받은 보고의 근거로 닫을 수 있고, 그 전에 받은 보고의 근거만으로는 닫을 수 없다", (t) => {
  const { ledger, clock, revisionAt, requestId, report } = setup(t);
  const early = report({ at: "09:30" });
  clock.set("10:00");
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [revisionAt("09:40")] }],
  });
  clock.set("11:00");
  ledger.reopenRequest(user, { requestId, reason: "환불 안내가 빠졌다" });

  const close = (artifact: ArtifactRef) =>
    ledger.closeRequest(verifier, {
      requestId,
      closedReason: "completed",
      confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
    });
  clock.set("11:10");
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [early.artifact] });
  assert.throws(() => close(early.artifact), rejectsWith("evidence_too_early"));

  const late = report({ at: "11:30" });
  clock.set("11:40");
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [late.artifact] });
  close(late.artifact);
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("작업을 다른 요청으로 옮기면 그 작업에 대한 확인 내용이 따라가, 옮겨 간 요청에서 조회되고 그 판정으로 완료로 쓸 수 있다", (t) => {
  const { ledger, requestId, taskId, report } = setup(t);
  const { artifact } = report();
  const { id: checkId } = ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [artifact],
  });
  const { id: promiseCheckId } = ledger.recordCheck(verifier, {
    requestId,
    verdict: "met",
    evidence: [artifact],
  });
  const { id: elsewhere } = ledger.createRequest(triage, { decided: { title: "영수증 재발행" } });
  ledger.moveTask(user, { taskId, toRequestId: elsewhere });
  assert.deepEqual(
    ledger.getRequest(requestId).checks.map((one) => one.id),
    [promiseCheckId],
  );
  assert.deepEqual(
    ledger.getRequest(elsewhere).checks.map((one) => [one.id, one.requestId, one.counted]),
    [[checkId, elsewhere, true]],
  );
  ledger.completeTask(verifier, { taskId, evidence: [artifact] });
  assert.equal(taskOf(ledger, elsewhere, taskId).status, "done");
});

test("S37: 사용자가 뒤집은 완료에 달았던 보고 근거는 받은 시각이 정정보다 뒤로 적혀 있어도 다시 완료하는 새 근거로 세지 않는다", (t) => {
  const { ledger, clock, revisionAt, requestId, taskId, report } = setup(t);
  // 보고를 11시에 받아 완료하고, 시계가 뒤로 가 10시에 사용자가 완료를 되돌린다.
  const { artifact } = report({ at: "11:00" });
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
  ledger.completeTask(verifier, { taskId, evidence: [artifact] });
  clock.set("10:00");
  ledger.updateTask(user, { taskId, status: "in_progress" });

  clock.set("12:00");
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [artifact] }),
    rejectsWith("evidence_overruled"),
  );
  assert.equal(taskOf(ledger, requestId, taskId).status, "in_progress");
  // 뒤집힌 근거와 함께 정정 뒤의 새 판본을 내면 쓸 수 있다.
  ledger.completeTask(verifier, { taskId, evidence: [artifact, revisionAt("10:30")] });
  assert.equal(taskOf(ledger, requestId, taskId).status, "done");
});

test("S37: 뒤집힌 보고 근거와 식별자 철자가 겹치는 다른 종류의 새 판본은 새 근거로 센다. 뒤집힌 보고 근거 자체는 계속 세지 않는다", (t) => {
  // 식별자를 정해 주는 원장. 보고 근거의 식별자는 x, 판본의 식별자는 artifact:x다.
  const clock = testClock("09:00");
  const forced: string[] = [];
  let count = 0;
  const ledger = openLedger({
    path: ":memory:",
    clock: clock.now,
    newId: () => {
      count += 1;
      return forced.shift() ?? `id-${count}`;
    },
  });
  t.after(() => ledger.close());
  const revision = (id: string, hhmm: string, sourceId: string) => {
    forced.push(`record-${sourceId}`, id);
    const { revisionId } = ledger.addRevision(connector, {
      source: "jira",
      sourceId,
      originalAt: at(hhmm),
      body: `${hhmm}의 티켓 내용`,
    });
    assert.equal(revisionId, id);
    return { kind: "revision" as const, revisionId };
  };
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "식별자가 겹치는 근거", promise: { work: "중복 청구를 바로잡는다" } },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  ledger.setDelegation(user, { requestId, content: "전체", whole: true });
  const { id: assignmentId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId),
  );
  clock.set("11:00");
  forced.push("x");
  const { artifactIds } = ledger.addReport(coordination, {
    id: "report-x",
    assignmentId,
    kind: "result",
    content: "결과",
    artifacts: [{ title: "수정 내역", content: "건 1~3" }],
  });
  assert.deepEqual(artifactIds, ["x"]);
  const artifact = { kind: "artifact" as const, artifactId: "x" };

  // 작업: 보고 근거 x로 완료하고, 사용자가 10시에 되돌린다.
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
  ledger.completeTask(verifier, { taskId, evidence: [artifact] });
  clock.set("10:00");
  ledger.updateTask(user, { taskId, status: "in_progress" });
  clock.set("12:00");
  ledger.recordCheck(verifier, { taskId, verdict: "met", evidence: [artifact] });
  assert.throws(
    () => ledger.completeTask(verifier, { taskId, evidence: [artifact] }),
    rejectsWith("evidence_overruled"),
  );
  ledger.completeTask(verifier, { taskId, evidence: [revision("artifact:x", "11:30", "VOC-1")] });
  assert.equal(ledger.getRequest(requestId).tasks.find((one) => one.id === taskId)?.status, "done");

  // 요청: 보고 근거 x로 닫고, 사용자가 다시 연다. 철자가 겹치는 판본 ["artifact","x"] 꼴도 다른 근거다.
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
  });
  clock.set("10:30");
  ledger.reopenRequest(user, { requestId, reason: "아직 끝나지 않았다" });
  clock.set("13:00");
  const close = (evidence: readonly { kind: string }[]) =>
    ledger.closeRequest(verifier, {
      requestId,
      closedReason: "completed",
      confirmations: [{ confirmation: "outcome_achieved", evidence: evidence as never }],
    });
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
  assert.throws(() => close([artifact]), rejectsWith("evidence_overruled"));
  close([artifact, revision('["artifact","x"]', "12:30", "VOC-2")]);
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("작업과 함께 옮긴 확인 내용의 식별자는 연결이나 확인할 사항처럼 두 요청의 건에 옮긴 것으로 적힌다", (t) => {
  const { ledger, requestId, taskId, otherTaskId, report } = setup(t);
  const { artifact } = report();
  const { id: first } = ledger.recordCheck(verifier, {
    taskId,
    verdict: "unmet",
    evidence: [artifact],
  });
  const { id: second } = ledger.recordCheck(verifier, {
    taskId,
    verdict: "met",
    evidence: [artifact],
  });
  ledger.recordCheck(verifier, { taskId: otherTaskId, verdict: "met", evidence: [artifact] });
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
  const { id: elsewhere } = ledger.createRequest(triage, { decided: { title: "영수증 재발행" } });
  ledger.moveTask(user, { taskId, toRequestId: elsewhere });
  const seq = lastWriteSeq(ledger);
  const movedOf = (id: string) =>
    ledger
      .changesSince(0)
      .find(
        (change) =>
          change.writeSeq === seq && change.target.kind === "request" && change.target.id === id,
      )?.after as { moved?: { tasks?: string[]; checks?: string[] } } | undefined;
  for (const id of [requestId, elsewhere]) {
    assert.deepEqual(movedOf(id)?.moved?.tasks, [taskId], id);
    assert.deepEqual(movedOf(id)?.moved?.checks, [first, second], id);
  }
  // 확인 내용마다 따로 남긴 건은 없다.
  assert.deepEqual(
    ledger
      .changesSince(0)
      .filter((change) => change.writeSeq === seq && change.target.kind === "check"),
    [],
  );
});

// 작업 31에서 대응표를 만들며 더했다. S37의 마지막 문장을 사용자가 사유를 거둔 뒤의 흐름으로 확인하는 테스트가 없었다.
test("S37: 사용자가 철회의 사유를 거둔 뒤 예전 철회 판본에 그 뒤에 받은 보고의 근거를 함께 달아 다시 철회로 정하려 하면 거부된다", (t) => {
  const { ledger, clock, revisionAt, requestId, report } = setup(t);
  clock.set("10:00");
  const withdrawal = revisionAt("09:30");
  const first = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });
  clock.set("10:30");
  ledger.clearEnding(user, { requestId, endingId: first.id, reason: "철회한 것이 아니다" });
  // 거둔 뒤에 받은 결과 보고다. 받은 시각은 거둔 시각보다 뒤다.
  const { reportId, artifact } = report({ at: "11:00" });
  ledger.recordCheck(verifier, { requestId, verdict: "met", evidence: [artifact] });
  assert.equal(
    ledger
      .getRequest(requestId)
      .assignments.flatMap((assignment) => assignment.reports)
      .find((one) => one.id === reportId)?.receivedAt,
    stored("11:00"),
  );
  const count = ledger.changesSince(0).length;

  assert.throws(
    () =>
      ledger.setEnding(verifier, {
        requestId,
        endingReason: "withdrawn",
        evidence: [withdrawal, artifact],
      }),
    rejectsWith("evidence_not_allowed"),
  );
  const view = ledger.getRequest(requestId);
  assert.deepEqual([view.ending, view.state], [null, "open"]);
  assert.equal(ledger.changesSince(0).length, count);

  // 거둔 시각보다 원본 시각이 뒤인 철회 판본이면 다시 정할 수 있다.
  clock.set("11:30");
  const second = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("11:20")],
  });
  assert.deepEqual(
    [ledger.getRequest(requestId).ending?.id, ledger.getRequest(requestId).ending?.reason],
    [second.id, "withdrawn"],
  );
});

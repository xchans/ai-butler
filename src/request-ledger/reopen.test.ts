// 작업 16(다시 열기와 사용자가 되돌린 뒤)의 완료 조건을 확인한다.
// S20(합친 요청과 보고 근거를 뺀 부분), S19의 사용자가 거둔 뒤와 닫힌 목록, S24와 S31의 다시 열기.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import type { Ledger, LedgerErrorCode } from "./index.ts";
import {
  conversationRevision,
  csTeam,
  jiwon,
  me,
  minsu,
  openFileLedger,
  openTestLedger,
  type RevisionRef,
  rejectsWith,
  revisionMaker,
  stored,
  type TestClock,
  triage,
  user,
  userViaSkill,
  verifier,
} from "./test-support.ts";
import type { Actor, EvidenceInput, Party } from "./types.ts";

type Kit = {
  ledger: Ledger;
  clock: TestClock;
  requestId: string;
  /** 그 원본 시각의 판본을 새 기록으로 더하고 근거로 달 수 있는 참조를 돌려준다. */
  revisionAt(hhmm: string): RevisionRef;
};

type SetupOptions = { notify?: readonly Party[]; undecided?: boolean };

/** 요청자가 있는 요청 하나를 준비한다. 시계는 9시다. */
function setup(t: TestContext, options: SetupOptions = {}): Kit {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "환불 지연 대응",
      requester: jiwon,
      promise: { work: "원인을 찾아 회신한다", notify: options.notify ?? [] },
    },
    ...(options.undecided ? { undecided: true } : {}),
  });
  return { ledger, clock, requestId, revisionAt: revisionMaker(ledger) };
}

/** 비서가 그 판본만으로 완료로 닫는다. 알릴 사람이 없는 요청이다. */
function closeByRevision(
  { ledger, requestId }: Kit,
  revision: RevisionRef,
  actor = verifier,
): void {
  ledger.closeRequest(actor, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [revision] }],
  });
}

/** 요청의 닫기에 관한 모습. 거부된 쓰기가 아무것도 바꾸지 않았는지 보는 데 쓴다. */
function closingState(ledger: Ledger, requestId: string): unknown {
  const request = ledger.getRequest(requestId);
  return {
    state: request.state,
    ending: request.ending,
    closure: request.closure,
    changes: request.changes.length,
  };
}

test("S20: 닫기 표의 reopenRequest: 대상과 주체마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    options?: SetupOptions;
    /** 대상을 만든다. 시계는 10시이고, 닫는 쓰기는 이 시각에 한다. */
    arrange: (kit: Kit) => void;
    actor: Actor;
    /** 다시 열면서 다는 판본의 원본 시각. */
    evidenceAt?: string;
    expected: "reopened" | LedgerErrorCode;
  };
  /** 비서가 판본만으로 완료로 닫는다. */
  const completedByRevision = (kit: Kit) => closeByRevision(kit, kit.revisionAt("09:30"));
  /** 비서가 판본으로 철회로 정하고 닫는다. */
  const withdrawnByRevision = ({ ledger, requestId, revisionAt }: Kit) => {
    const { id: endingId } = ledger.setEnding(verifier, {
      requestId,
      endingReason: "withdrawn",
      evidence: [revisionAt("09:30")],
    });
    ledger.closeRequest(verifier, { requestId, endingId });
  };
  /** 사용자가 정하고, 나머지 확인은 모두 비서가 판본으로 채워 닫는다. */
  const decidedThenByRevision =
    (endingReason: "declined" | "transferred") =>
    ({ ledger, requestId, revisionAt }: Kit) => {
      const { id: endingId } = ledger.setEnding(user, {
        requestId,
        endingReason,
        ...(endingReason === "transferred" ? { transferee: csTeam } : {}),
      });
      ledger.closeRequest(verifier, {
        requestId,
        endingId,
        confirmations: [
          { confirmation: "decision_delivered", evidence: [revisionAt("09:30")] },
          ...(endingReason === "transferred"
            ? [{ confirmation: "handover_accepted", evidence: [revisionAt("09:40")] } as const]
            : []),
        ],
      });
    };
  const markedDone = ({ ledger, requestId }: Kit) =>
    ledger.closeRequest(user, { requestId, closedReason: "completed" });
  const cases: Case[] = [
    // 닫힌 요청, 사용자: 어느 닫힘이든 언제든 다시 연다.
    {
      name: "사용자가 직접 표시한 완료를 다시 연다",
      arrange: markedDone,
      actor: user,
      expected: "reopened",
    },
    {
      name: "사용자가 비서가 판본으로 닫은 완료를 다시 연다",
      arrange: completedByRevision,
      actor: userViaSkill,
      expected: "reopened",
    },
    {
      name: "사용자가 철회로 닫힌 요청을 다시 연다",
      arrange: withdrawnByRevision,
      actor: user,
      expected: "reopened",
    },
    {
      name: "사용자가 이관으로 닫힌 요청을 다시 연다",
      arrange: decidedThenByRevision("transferred"),
      actor: user,
      expected: "reopened",
    },
    {
      name: "사용자가 맡지 않음으로 닫힌 요청을 다시 연다",
      arrange: decidedThenByRevision("declined"),
      actor: user,
      expected: "reopened",
    },
    {
      name: "사용자가 요청 아님으로 닫힌 요청을 다시 연다",
      options: { undecided: true },
      arrange: ({ ledger, requestId }) =>
        ledger.closeRequest(user, { requestId, closedReason: "not_a_request" }),
      actor: user,
      expected: "reopened",
    },
    // 닫힌 요청, 비서: 사용자의 결정이나 직접 확인이 들어 있지 않은 닫힘만, 닫힌 시각보다 뒤의 판본으로 다시 연다.
    {
      name: "비서가 판본만으로 닫은 완료를 닫힌 시각보다 뒤의 판본으로 다시 연다 (S20)",
      arrange: completedByRevision,
      actor: verifier,
      evidenceAt: "10:30",
      expected: "reopened",
    },
    {
      name: "비서가 판본만으로 닫은 철회를 닫힌 시각보다 뒤의 판본으로 다시 연다 (S20)",
      arrange: withdrawnByRevision,
      actor: verifier,
      evidenceAt: "10:30",
      expected: "reopened",
    },
    {
      name: "사용자가 판본만 내어 닫은 완료도 직접 확인이 들어 있지 않아 비서가 다시 연다",
      arrange: (kit) => closeByRevision(kit, kit.revisionAt("09:30"), user),
      actor: verifier,
      evidenceAt: "10:30",
      expected: "reopened",
    },
    {
      name: "비서가 닫힌 시각과 원본 시각이 같은 판본으로 다시 열려 한다 (S20)",
      arrange: completedByRevision,
      actor: verifier,
      evidenceAt: "10:00",
      expected: "evidence_too_early",
    },
    {
      name: "비서가 닫힌 시각보다 앞선 판본으로 다시 열려 한다 (S20)",
      arrange: completedByRevision,
      actor: verifier,
      // 닫을 때 단 판본보다는 뒤지만 닫힌 시각보다 앞이다.
      evidenceAt: "09:45",
      expected: "evidence_too_early",
    },
    {
      name: "비서가 근거 없이 다시 열려 한다",
      arrange: completedByRevision,
      actor: verifier,
      expected: "evidence_required",
    },
    {
      name: "이관은 나머지 확인이 모두 판본이어도 비서가 다시 열 수 없다 (S20)",
      arrange: decidedThenByRevision("transferred"),
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    {
      name: "맡지 않음은 나머지 확인이 모두 판본이어도 비서가 다시 열 수 없다 (S20)",
      arrange: decidedThenByRevision("declined"),
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    {
      name: "요청 아님은 비서가 다시 열 수 없다 (S20)",
      options: { undecided: true },
      arrange: ({ ledger, requestId }) =>
        ledger.closeRequest(user, { requestId, closedReason: "not_a_request" }),
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    {
      name: "사용자가 직접 표시한 완료는 비서가 다시 열 수 없다 (S20)",
      arrange: markedDone,
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    {
      name: "확인 가운데 하나라도 사용자가 직접 확인한 완료는 비서가 다시 열 수 없다 (S20)",
      options: { notify: [jiwon] },
      arrange: ({ ledger, requestId, revisionAt }) =>
        ledger.closeRequest(user, {
          requestId,
          closedReason: "completed",
          confirmations: [
            { confirmation: "outcome_achieved", evidence: [revisionAt("09:30")] },
            { confirmation: "result_delivered", party: jiwon },
          ],
        }),
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    {
      name: "사용자가 직접 확인해 정한 철회로 닫힌 요청은 비서가 다시 열 수 없다 (S20)",
      arrange: ({ ledger, requestId }) => {
        const { id: endingId } = ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
        // 닫은 것은 비서지만, 닫는 데 든 확인이 사용자가 직접 확인한 것이다.
        ledger.closeRequest(verifier, { requestId, endingId });
      },
      actor: verifier,
      evidenceAt: "10:30",
      expected: "user_decision_protected",
    },
    // 열린 요청: 표에 없는 대상이다.
    {
      name: "사용자가 끝내기로 정하지 않은 열린 요청을 다시 열려 한다",
      arrange: () => {},
      actor: user,
      expected: "request_not_closed",
    },
    {
      name: "비서가 끝내기로 정하지 않은 열린 요청을 다시 열려 한다",
      arrange: () => {},
      actor: verifier,
      evidenceAt: "10:30",
      expected: "request_not_closed",
    },
    {
      name: "사용자가 끝내기로 정한 요청을 다시 열려 한다",
      arrange: ({ ledger, requestId }) => {
        ledger.setEnding(user, { requestId, endingReason: "declined" });
      },
      actor: user,
      expected: "request_not_closed",
    },
    {
      name: "비서가 끝내기로 정한 요청을 다시 열려 한다",
      arrange: ({ ledger, requestId, revisionAt }) => {
        ledger.setEnding(verifier, {
          requestId,
          endingReason: "withdrawn",
          evidence: [revisionAt("09:30")],
        });
      },
      actor: verifier,
      evidenceAt: "10:30",
      expected: "request_not_closed",
    },
  ];

  for (const { name, options, arrange, actor, evidenceAt, expected } of cases) {
    const kit = setup(t, options);
    const { ledger, clock, requestId } = kit;
    clock.set("10:00");
    arrange(kit);
    // 시계는 12시다. 읽어 온 시각이 아니라 원본 시각을 닫힌 시각과 비교한다.
    clock.set("12:00");
    const evidence = evidenceAt === undefined ? undefined : [kit.revisionAt(evidenceAt)];
    const before = closingState(ledger, requestId);
    const attempt = () =>
      ledger.reopenRequest(actor, { requestId, ...(evidence ? { evidence } : {}) });
    if (expected !== "reopened") {
      assert.throws(attempt, rejectsWith(expected), name);
      assert.deepEqual(closingState(ledger, requestId), before, name);
      continue;
    }
    attempt();
    // 끝내기로 한 사유가 없는 열린 요청이 된다.
    const request = ledger.getRequest(requestId);
    assert.deepEqual([request.state, request.closure, request.ending], ["open", null, null], name);
    assert.deepEqual(
      ledger.listRequests().map((listed) => listed.id),
      [requestId],
      name,
    );
    assert.deepEqual(ledger.listRequests({ state: "done" }), [], name);
  }
});

test("S20: 다시 열어도 작업은 바뀌지 않고 끝내기로 한 사유가 없으며, 닫힌 이유와 채워진 확인은 변경 이력에서 조회된다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, clock, requestId, revisionAt } = kit;
  const investigate = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  ledger.completeTask(user, { taskId: investigate.id });
  const reply = ledger.addTask(triage, {
    requestId,
    work: "요청자에게 회신",
    assignee: me,
    status: "in_progress",
  });
  const hold = ledger.placeHold(user, { requestId, taskId: reply.id });
  clock.set("10:00");
  const achieved = revisionAt("09:30");
  const delivered = revisionAt("09:40");
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
    ],
  });
  const closedTasks = ledger.getRequest(requestId).tasks;
  assert.deepEqual(
    closedTasks.map((task) => [task.status, task.display]),
    [
      ["done", null],
      ["in_progress", "closed_remaining"],
    ],
  );

  clock.set("11:00");
  ledger.reopenRequest(verifier, {
    requestId,
    evidence: [revisionAt("10:30")],
    reason: "요청자가 아직 안 됐다고 다시 알려 왔다",
  });

  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.state, request.closure, request.ending], ["in_progress", null, null]);
  // 작업의 값은 그대로다. 표시만 닫힌 요청의 남은 작업에서 원래 표시로 돌아간다.
  assert.deepEqual(
    request.tasks.map((task) => ({ ...task, display: null, turn: null })),
    closedTasks.map((task) => ({ ...task, display: null, turn: null })),
  );
  assert.deepEqual(
    request.tasks.map((task) => [task.status, task.display, task.onHold]),
    [
      ["done", null, false],
      ["in_progress", "on_hold", true],
    ],
  );
  assert.deepEqual(
    request.holds.map((one) => one.id),
    [hold.id],
  );
  // 다시 여는 쓰기는 작업을 대상으로 한 변경 이력을 남기지 않는다.
  const reopened = request.changes.filter((change) => change.action === "reopenRequest");
  assert.equal(reopened.length, 1);
  const jiwonKey = '["person","id","slack","U0000001"]';
  assert.deepEqual(
    {
      target: reopened[0]?.target,
      actor: reopened[0]?.actor,
      before: reopened[0]?.before,
      after: reopened[0]?.after,
      reason: reopened[0]?.reason,
    },
    {
      target: { kind: "request", id: requestId },
      actor: verifier,
      // 닫힌 이유와 채워진 확인은 이전 값에 모두 남는다.
      before: {
        closed: { reason: "completed", at: stored("10:00"), transferee: null },
        confirmations: {
          outcome_achieved: {
            confirmation: "outcome_achieved",
            party: null,
            filledBy: "evidence",
            evidence: [achieved],
            evidenceAt: stored("09:30"),
            filledAt: stored("10:00"),
          },
          [`result_delivered:${jiwonKey}`]: {
            confirmation: "result_delivered",
            party: jiwon,
            filledBy: "evidence",
            evidence: [delivered],
            evidenceAt: stored("09:40"),
            filledAt: stored("10:00"),
          },
        },
      },
      after: {
        closed: null,
        confirmations: { outcome_achieved: null, [`result_delivered:${jiwonKey}`]: null },
      },
      reason: "요청자가 아직 안 됐다고 다시 알려 왔다",
    },
  );
  // 다시 여는 근거로 단 판본도 요청 조회에 내용과 함께 나온다.
  assert.equal(request.evidenceRevisions.at(-1)?.body, "10:30의 메시지");
});

test("S20: 닫혀 있는 동안 사용자가 완료로 표시한 작업은 비서가 요청을 다시 열어도 완료로 조회된다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  const reply = ledger.addTask(triage, { requestId, work: "요청자에게 회신", assignee: minsu });
  const check = ledger.addTask(triage, { requestId, work: "재발 방지 확인", assignee: minsu });
  clock.set("10:00");
  closeByRevision(kit, revisionAt("09:30"));

  // 닫혀 있는 동안에도 작업의 상태는 바로잡을 수 있다.
  clock.set("10:30");
  ledger.completeTask(user, { taskId: reply.id });
  ledger.updateTask(user, { taskId: check.id, status: "in_progress" });
  assert.deepEqual(
    ledger.getRequest(requestId).tasks.map((task) => [task.status, task.display]),
    [
      ["done", null],
      ["in_progress", "closed_remaining"],
    ],
  );

  clock.set("11:00");
  ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("10:45")] });

  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    request.tasks.map((task) => [task.status, task.display, task.completion?.confirmed ?? null]),
    [
      // 사용자가 표시한 완료로 그대로 조회된다.
      ["done", null, "user_marked"],
      ["in_progress", "actionable", null],
    ],
  );
  assert.equal(request.state, "in_progress");
  // 사용자가 표시한 완료는 다시 연 뒤에도 비서가 되돌릴 수 없다.
  assert.throws(
    () =>
      ledger.updateTask(verifier, {
        taskId: reply.id,
        status: "todo",
        evidence: [revisionAt("11:30")],
      }),
    rejectsWith("user_finished_protected"),
  );
});

test("S20: 사용자가 다시 연 요청을 비서가 닫을 때와 같은 판본만으로 또 닫으려 하면 거부되고, 다시 연 시각보다 원본 시각이 뒤인 판본을 함께 내면 닫힌다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  const achieved = revisionAt("09:30");
  const delivered = revisionAt("09:40");
  const close = (extra: RevisionRef[] = []) =>
    ledger.closeRequest(verifier, {
      requestId,
      closedReason: "completed",
      confirmations: [
        { confirmation: "outcome_achieved", evidence: [achieved, ...extra] },
        { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
      ],
    });
  close();

  clock.set("11:00");
  ledger.reopenRequest(user, { requestId, reason: "아직 끝나지 않았다" });
  const before = closingState(ledger, requestId);

  // 닫을 때와 같은 판본만으로는 또 닫을 수 없다.
  assert.throws(() => close(), rejectsWith("evidence_too_early"));
  // 다시 연 시각과 원본 시각이 같거나 앞선 판본을 더해도 같다. 닫을 때 쓰지 않았던 예전 판본이어도 그렇다.
  assert.throws(() => close([revisionAt("11:00")]), rejectsWith("evidence_too_early"));
  assert.throws(() => close([revisionAt("10:30")]), rejectsWith("evidence_too_early"));
  assert.deepEqual(closingState(ledger, requestId), before);

  // 전달처럼 여전히 유효한 예전 판본은 새 판본과 함께 낼 수 있다.
  clock.set("12:00");
  close([revisionAt("11:30")]);
  const request = ledger.getRequest(requestId);
  assert.equal(request.state, "done");
  assert.deepEqual(
    request.closure?.confirmations.map((filled) => [filled.confirmation, filled.filledBy]),
    [
      ["outcome_achieved", "evidence"],
      ["result_delivered", "evidence"],
    ],
  );
});

test("S20: 새 판본은 어느 확인에 달아도 된다. 쓰기에 단 근거 가운데 적어도 하나가 사용자가 다시 연 시각보다 뒤면 된다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  const achieved = revisionAt("09:30");
  const delivered = revisionAt("09:40");
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
    ],
  });
  clock.set("11:00");
  ledger.reopenRequest(user, { requestId });

  // 약속한 일의 확인은 예전 판본 그대로이고, 다시 연 뒤에 다시 전달한 판본을 전달 확인에 단다.
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [revisionAt("11:30")] },
    ],
  });
  assert.equal(ledger.getRequest(requestId).state, "done");

  // 쓰기 전체에 단 근거로 내도 된다.
  clock.set("12:00");
  ledger.reopenRequest(user, { requestId });
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
    ],
    evidence: [revisionAt("12:30")],
  });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S20: 사용자가 다시 연 닫힘에 달았던 근거는 원본 시각이 다시 연 시각보다 뒤로 적혀 있어도 그 뒤의 근거로 세지 않는다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  // 원본의 시계가 앞서 있어, 원본 시각이 원장의 시각보다 뒤로 적힌 판본이다.
  const ahead = revisionAt("15:00");
  closeByRevision(kit, ahead);
  clock.set("11:00");
  ledger.reopenRequest(user, { requestId });
  const before = closingState(ledger, requestId);

  // 시각만 보면 다시 연 시각(11시)보다 뒤지만, 사용자가 다시 연 닫힘에 달았던 근거다.
  assert.throws(() => closeByRevision(kit, ahead), rejectsWith("evidence_overruled"));
  assert.deepEqual(closingState(ledger, requestId), before);

  // 그 닫힘에 달지 않았던, 다시 연 시각보다 뒤의 판본을 함께 내면 닫힌다.
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [ahead, revisionAt("11:30")] }],
  });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S19: 사용자가 철회의 사유를 거둔 뒤 비서가 같은 철회 판본으로 다시 정하려 하면 거부되고, 거둔 시각보다 원본 시각이 뒤인 철회 판본으로는 정할 수 있다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  clock.set("10:30");
  const withdrawal = revisionAt("10:00");
  const first = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });
  clock.set("11:00");
  ledger.clearEnding(user, { requestId, endingId: first.id, reason: "철회한 것이 아니다" });
  const before = closingState(ledger, requestId);

  const again = (evidence: RevisionRef[]) =>
    ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence });
  // 같은 철회 판본으로는 다시 정할 수 없다.
  assert.throws(() => again([withdrawal]), rejectsWith("evidence_too_early"));
  // 거둔 시각과 원본 시각이 같거나 앞선 다른 판본으로도 정할 수 없다.
  assert.throws(() => again([revisionAt("11:00")]), rejectsWith("evidence_too_early"));
  assert.throws(() => again([withdrawal, revisionAt("10:45")]), rejectsWith("evidence_too_early"));
  assert.deepEqual(closingState(ledger, requestId), before);

  // 거둔 시각보다 원본 시각이 뒤인 철회 판본으로는 정할 수 있다.
  clock.set("12:00");
  const second = again([revisionAt("11:30")]);
  assert.notEqual(second.id, first.id);
  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    [request.ending?.id, request.ending?.reason, request.ending?.remaining],
    [second.id, "withdrawn", []],
  );

  // 그렇게 다시 정한 철회는 비서가 판본을 더 달지 않고 closeRequest로 닫을 수 있다.
  ledger.closeRequest(verifier, { requestId, endingId: second.id });
  assert.deepEqual(
    [ledger.getRequest(requestId).state, ledger.getRequest(requestId).closure?.reason],
    ["done", "withdrawn"],
  );
});

test("S19: 사용자가 거둔 사유에 달았던 근거는 원본 시각이 거둔 시각보다 뒤로 적혀 있어도 그 뒤의 근거로 세지 않는다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  clock.set("10:00");
  const ahead = revisionAt("15:00");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [ahead],
  });
  clock.set("11:00");
  ledger.clearEnding(user, { requestId, endingId });

  assert.throws(
    () => ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence: [ahead] }),
    rejectsWith("evidence_overruled"),
  );
  // 사용자가 거둔 철회에 달았던 근거만으로는 완료로 닫을 수도 없다. 되돌린 뒤의 검사는 결정의 종류를 가리지 않는다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [ahead] }],
      }),
    rejectsWith("evidence_overruled"),
  );
  assert.equal(ledger.getRequest(requestId).ending, null);

  ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [ahead, revisionAt("11:30")],
  });
  assert.equal(ledger.getRequest(requestId).ending?.reason, "withdrawn");
});

test("S20: 사용자가 되돌린 뒤의 검사는 비서가 결정을 세우는 쓰기에만 한다. 사용자가 정한 결정을 마무리할 때와 사용자의 쓰기에는 하지 않는다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  const old = revisionAt("09:30");
  closeByRevision(kit, old);
  clock.set("11:00");
  ledger.reopenRequest(user, { requestId });
  // 비서는 예전 판본만으로 결정을 세울 수 없다.
  assert.throws(() => closeByRevision(kit, old), rejectsWith("evidence_too_early"));
  assert.throws(
    () => ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence: [old] }),
    rejectsWith("evidence_too_early"),
  );

  // 사용자가 정한 결정을 비서가 마무리할 때는 다시 검사하지 않는다. 예전 판본으로 확인을 채울 수 있다.
  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  assert.deepEqual(
    ledger.confirmClosure(verifier, {
      requestId,
      endingId,
      confirmation: "decision_delivered",
      evidence: [old],
    }),
    { closed: false },
  );
  ledger.closeRequest(verifier, {
    requestId,
    endingId,
    confirmations: [{ confirmation: "handover_accepted", evidence: [revisionAt("09:40")] }],
  });
  assert.deepEqual(
    [ledger.getRequest(requestId).state, ledger.getRequest(requestId).closure?.reason],
    ["done", "transferred"],
  );

  // 사용자의 쓰기에는 검사하지 않는다. 사용자는 예전 판본을 내어서도, 근거 없이도 다시 닫는다.
  clock.set("12:00");
  ledger.reopenRequest(user, { requestId });
  closeByRevision(kit, old, user);
  ledger.reopenRequest(user, { requestId });
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("비서가 다시 연 것은 사용자가 되돌린 것이 아니다. 되돌린 시각과 근거는 사용자가 다시 열 때만 요청에 적고, 되돌릴 때마다 더한다", (t) => {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const kit: Kit = { ledger, clock, requestId, revisionAt };
  const task = ledger.addTask(triage, { requestId, work: "원인 조사" });
  const reverted = () =>
    row("SELECT user_reverted_at, overruled_evidence FROM requests WHERE id = ?", requestId);
  const closed = () =>
    row("SELECT closed_reason, closed_at, closed_transferee FROM requests WHERE id = ?", requestId);
  clock.set("10:00");
  const first = revisionAt("09:30");
  closeByRevision(kit, first);
  assert.deepEqual(closed(), {
    closed_reason: "completed",
    closed_at: stored("10:00"),
    closed_transferee: null,
  });

  // 비서가 다시 열면 닫힘 컬럼을 비우고 확인의 줄을 지운다. 되돌린 시각과 근거는 적지 않는다.
  clock.set("11:00");
  ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("10:30")] });
  assert.deepEqual(closed(), { closed_reason: null, closed_at: null, closed_transferee: null });
  assert.deepEqual(row("SELECT count(*) AS count FROM confirmations"), { count: 0 });
  assert.deepEqual(reverted(), { user_reverted_at: null, overruled_evidence: "[]" });
  // 그래서 비서는 처음 닫을 때의 판본만으로 다시 닫을 수 있다.
  closeByRevision(kit, first);

  // 사용자가 다시 열면 다시 연 시각과 그 닫힘에 달았던 근거 참조를 적는다.
  clock.set("12:00");
  ledger.reopenRequest(user, { requestId });
  assert.deepEqual(reverted(), {
    user_reverted_at: stored("12:00"),
    overruled_evidence: JSON.stringify([first]),
  });
  const change = ledger.changesSince(0).at(-1);
  assert.deepEqual(
    [change?.action, change?.appliesTo],
    ["reopenRequest", { scope: "this_request", stated: false }],
  );
  // 되돌린 시각과 근거가 바뀐 것도 변경 이력에 남는다.
  const patch = (value: unknown) => {
    const { userRevertedAt, overruledEvidence } = value as Record<string, unknown>;
    return { userRevertedAt, overruledEvidence };
  };
  assert.deepEqual(
    [patch(change?.before), patch(change?.after)],
    [
      { userRevertedAt: null, overruledEvidence: [] },
      { userRevertedAt: stored("12:00"), overruledEvidence: [first] },
    ],
  );

  // 되돌릴 때마다 더한다. 이미 적힌 근거는 다시 적지 않는다.
  const second = revisionAt("12:30");
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [first, second] }],
  });
  clock.set("13:00");
  ledger.reopenRequest(user, { requestId });
  assert.deepEqual(reverted(), {
    user_reverted_at: stored("13:00"),
    overruled_evidence: JSON.stringify([first, second]),
  });
  // 사용자가 직접 표시한 완료를 다시 열면 그 사용자 확인이 근거로 남는다.
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  clock.set("14:00");
  ledger.reopenRequest(user, { requestId });
  assert.deepEqual(reverted(), {
    user_reverted_at: stored("14:00"),
    overruled_evidence: JSON.stringify([
      first,
      second,
      { kind: "user_confirmation", confirmation: "outcome_achieved" },
    ]),
  });
  // 다시 여는 쓰기는 작업을 바꾸지 않는다.
  assert.deepEqual(row("SELECT status, keep_going FROM tasks WHERE id = ?", task.id), {
    status: "todo",
    keep_going: 0,
  });
});

test("S24: 확인할 사항의 답으로 닫힌 요청은 비서가 다시 열 수 없다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, clock, requestId, revisionAt } = kit;
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "지원에게 전달했나요?",
  });
  clock.set("10:00");
  // 약속한 일의 확인은 판본으로, 전달의 확인은 답으로 채운다. 확인 하나라도 답으로 채운 닫힘이다.
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "지원에게 전달했다",
    changes: [
      {
        action: "closeRequest",
        input: {
          requestId,
          closedReason: "completed",
          confirmations: [
            { confirmation: "outcome_achieved", evidence: [revisionAt("09:30")] },
            { confirmation: "result_delivered", party: jiwon },
          ],
        },
      },
    ],
  });
  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    request.closure?.confirmations.map((filled) => [filled.confirmation, filled.filledBy]),
    [
      ["outcome_achieved", "evidence"],
      ["result_delivered", "user"],
    ],
  );

  clock.set("12:00");
  assert.throws(
    () => ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("11:00")] }),
    rejectsWith("user_decision_protected"),
  );
  assert.equal(ledger.getRequest(requestId).state, "done");

  // 답으로 철회의 확인을 채워 닫힌 철회도 같다. 사용자의 답이 든 닫힘이다.
  const withdrawn = setup(t);
  const question = withdrawn.ledger.raiseOpenItem(triage, {
    requestId: withdrawn.requestId,
    kind: "question",
    content: "요청자가 철회했나요?",
  });
  withdrawn.ledger.resolveOpenItem(user, {
    openItemId: question.id,
    answer: "철회했다",
    changes: [
      {
        action: "setEnding",
        input: { requestId: withdrawn.requestId, endingReason: "withdrawn" },
      },
    ],
  });
  const endingId = withdrawn.ledger.getRequest(withdrawn.requestId).ending?.id as string;
  assert.deepEqual(
    withdrawn.ledger
      .getRequest(withdrawn.requestId)
      .ending?.filled.map((filled) => [filled.confirmation, filled.filledBy]),
    [["withdrawn_by_requester", "user"]],
  );
  // 비서는 그 사유를 거둘 수도 없다.
  assert.throws(
    () =>
      withdrawn.ledger.clearEnding(verifier, {
        requestId: withdrawn.requestId,
        endingId,
        evidence: [withdrawn.revisionAt("12:00")],
      }),
    rejectsWith("user_decision_protected"),
  );
  withdrawn.ledger.closeRequest(verifier, { requestId: withdrawn.requestId, endingId });
  assert.throws(
    () =>
      withdrawn.ledger.reopenRequest(verifier, {
        requestId: withdrawn.requestId,
        evidence: [withdrawn.revisionAt("23:00")],
      }),
    rejectsWith("user_decision_protected"),
  );
  // 사용자는 다시 열 수 있다.
  withdrawn.ledger.reopenRequest(user, { requestId: withdrawn.requestId });
  assert.equal(withdrawn.ledger.getRequest(withdrawn.requestId).state, "open");

  // 답하면서 정했어도 철회 판본을 달았으면 그 판본으로 확인한 철회다. 비서가 그 뒤의 판본으로 거둘 수 있다.
  const byRecord = setup(t);
  const asked = byRecord.ledger.raiseOpenItem(triage, {
    requestId: byRecord.requestId,
    kind: "question",
    content: "이 메시지가 철회인가요?",
  });
  byRecord.ledger.resolveOpenItem(user, {
    openItemId: asked.id,
    answer: "철회로 본다",
    changes: [
      {
        action: "setEnding",
        input: {
          requestId: byRecord.requestId,
          endingReason: "withdrawn",
          evidence: [byRecord.revisionAt("08:00")],
        },
      },
    ],
  });
  const recorded = byRecord.ledger.getRequest(byRecord.requestId).ending;
  assert.deepEqual(
    recorded?.filled.map((filled) => [filled.confirmation, filled.filledBy]),
    [["withdrawn_by_requester", "evidence"]],
  );
  byRecord.ledger.clearEnding(verifier, {
    requestId: byRecord.requestId,
    endingId: recorded?.id as string,
    evidence: [byRecord.revisionAt("08:30")],
  });
  assert.equal(byRecord.ledger.getRequest(byRecord.requestId).ending, null);
});

test("S24: 비서는 사용자 확인이나 답을 근거로 달아 다시 열 수 없다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "다시 열까요?",
  });
  ledger.resolveOpenItem(user, { openItemId: item.id, answer: "다시 연다" });
  clock.set("10:00");
  closeByRevision(kit, revisionAt("09:30"));

  const words: EvidenceInput[] = [
    { kind: "user_confirmation" },
    { kind: "answer", openItemId: item.id },
  ];
  for (const word of words) {
    assert.throws(
      () => ledger.reopenRequest(verifier, { requestId, evidence: [word] }),
      rejectsWith("evidence_not_allowed"),
    );
    assert.throws(
      () => ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("10:30"), word] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.equal(ledger.getRequest(requestId).state, "done");
  // 사용자는 답을 근거로 달아 다시 열 수 있고, 변경 이력에 종류와 함께 남는다.
  ledger.reopenRequest(user, { requestId, evidence: [{ kind: "answer", openItemId: item.id }] });
  assert.deepEqual(ledger.changesSince(0).at(-1)?.evidence, [
    { kind: "answer", openItemId: item.id },
  ]);
});

test("S31: 직접 맡긴 말은 다시 여는 근거로 달 수 없다. 원본 시각이 아무리 늦어도 거부된다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  closeByRevision(kit, revisionAt("09:30"));
  const said = conversationRevision(ledger, "23:00");

  for (const actor of [verifier, user]) {
    assert.throws(
      () => ledger.reopenRequest(actor, { requestId, evidence: [said] }),
      rejectsWith("evidence_not_allowed"),
    );
    // 닫힌 뒤의 다른 판본과 함께 달아도 거부된다.
    assert.throws(
      () => ledger.reopenRequest(actor, { requestId, evidence: [revisionAt("10:30"), said] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.equal(ledger.getRequest(requestId).state, "done");
  // 사용자가 말로 다시 열라고 한 것은 근거가 아니라 사용자의 쓰기로 반영한다.
  ledger.reopenRequest(user, { requestId });
  assert.equal(ledger.getRequest(requestId).state, "open");
});

test("S19: 닫힌 목록에서 완료, 철회, 이관, 맡지 않음, 요청 아님이 구분되고, 사용자가 직접 확인한 것이 어느 확인인지 조회된다", (t) => {
  const { ledger, clock } = openTestLedger(t);
  const revisionAt = revisionMaker(ledger);
  const create = (title: string, undecided = false) =>
    ledger.createRequest(triage, {
      decided: { title, requester: jiwon, promise: { work: "회신한다", notify: [jiwon] } },
      ...(undecided ? { undecided: true } : {}),
    }).id;
  const stillOpen = create("아직 열린 요청");
  const completed = create("완료로 닫힌 요청");
  const withdrawn = create("철회로 닫힌 요청");
  const transferred = create("이관으로 닫힌 요청");
  const declined = create("맡지 않음으로 닫힌 요청");
  const notRequest = create("요청 아님으로 닫힌 요청", true);
  const ending = create("끝내기로 정한 요청");

  clock.set("10:00");
  // 완료: 약속한 일은 판본으로, 전달은 사용자가 직접 확인했다.
  ledger.closeRequest(user, {
    requestId: completed,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [revisionAt("09:30")] },
      { confirmation: "result_delivered", party: jiwon },
    ],
  });
  // 철회: 비서가 판본으로 정하고 닫았다.
  const withdrawal = ledger.setEnding(verifier, {
    requestId: withdrawn,
    endingReason: "withdrawn",
    evidence: [revisionAt("09:40")],
  });
  ledger.closeRequest(verifier, { requestId: withdrawn, endingId: withdrawal.id });
  // 이관: 전달은 판본으로, 인수는 사용자가 직접 확인했다.
  ledger.closeRequest(user, {
    requestId: transferred,
    closedReason: "transferred",
    transferee: csTeam,
    confirmations: [
      { confirmation: "decision_delivered", evidence: [revisionAt("09:50")] },
      { confirmation: "handover_accepted" },
    ],
  });
  // 맡지 않음: 전달을 비서가 판본으로 채웠다.
  const decline = ledger.setEnding(user, { requestId: declined, endingReason: "declined" });
  ledger.confirmClosure(verifier, {
    requestId: declined,
    endingId: decline.id,
    confirmation: "decision_delivered",
    evidence: [revisionAt("09:55")],
  });
  ledger.closeRequest(user, { requestId: notRequest, closedReason: "not_a_request" });
  ledger.setEnding(user, { requestId: ending, endingReason: "declined" });

  // 열린 요청의 목록과 닫힌 요청의 목록을 따로 조회한다. 끝내기로 정한 요청은 아직 열린 요청이다.
  assert.deepEqual(
    ledger.listRequests().map((request) => [request.id, request.state]),
    [
      [stillOpen, "open"],
      [ending, "in_progress"],
    ],
  );
  const closed = ledger.listRequests({ state: "done" });
  assert.deepEqual(
    closed.map((request) => [request.id, request.state, request.closure?.reason]),
    [
      [completed, "done", "completed"],
      [withdrawn, "done", "withdrawn"],
      [transferred, "done", "transferred"],
      [declined, "done", "declined"],
      [notRequest, "done", "not_a_request"],
    ],
  );
  // 확인마다 근거로 채웠는지 사용자가 확인했는지 구분된다. 사용자가 직접 확인한 것이 어느 확인인지 나온다.
  const userConfirmed = (requestId: string) =>
    closed
      .find((request) => request.id === requestId)
      ?.closure?.confirmations.filter((filled) => filled.filledBy === "user")
      .map((filled) =>
        filled.party === null ? filled.confirmation : [filled.confirmation, filled.party],
      );
  assert.deepEqual(userConfirmed(completed), [["result_delivered", jiwon]]);
  assert.deepEqual(userConfirmed(withdrawn), []);
  assert.deepEqual(userConfirmed(transferred), ["user_decided", "handover_accepted"]);
  assert.deepEqual(userConfirmed(declined), ["user_decided"]);
  assert.deepEqual(userConfirmed(notRequest), ["user_decided"]);
  const transferredView = closed.find((request) => request.id === transferred);
  assert.deepEqual(
    [
      transferredView?.closure?.transferee,
      transferredView?.closure?.closedAt,
      transferredView?.ending,
    ],
    [csTeam, stored("10:00"), null],
  );
  // 목록과 요청 조회에 같은 닫힘이 나온다.
  for (const request of closed) {
    assert.deepEqual(request.closure, ledger.getRequest(request.id).closure);
  }

  // 닫힌 이유별로 거를 수 있다.
  for (const [closedReason, requestId] of [
    ["completed", completed],
    ["withdrawn", withdrawn],
    ["transferred", transferred],
    ["declined", declined],
    ["not_a_request", notRequest],
  ] as const) {
    assert.deepEqual(
      ledger.listRequests({ closedReason }).map((request) => request.id),
      [requestId],
      closedReason,
    );
    assert.deepEqual(
      ledger.listRequests({ state: "done", closedReason }).map((request) => request.id),
      [requestId],
      closedReason,
    );
  }

  // 다시 열면 닫힌 목록에서 빠지고 열린 목록에 나온다.
  ledger.reopenRequest(user, { requestId: declined });
  assert.deepEqual(ledger.listRequests({ closedReason: "declined" }), []);
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [stillOpen, declined, ending],
  );
});

test("없는 요청과 틀린 인자로는 다시 열 수 없다", (t) => {
  const kit = setup(t);
  const { ledger, requestId } = kit;
  ledger.closeRequest(user, { requestId, closedReason: "completed" });

  assert.throws(
    () => ledger.reopenRequest(user, { requestId: "request-none" }),
    rejectsWith("request_not_found"),
  );
  for (const input of [
    {},
    { requestId: "" },
    { requestId, endingId: "ending-1" },
    { requestId, evidence: "판본" },
  ]) {
    assert.throws(
      () => ledger.reopenRequest(user, input as never),
      rejectsWith("invalid_argument"),
      JSON.stringify(input),
    );
  }
  assert.throws(
    () =>
      ledger.reopenRequest(verifier, {
        requestId,
        evidence: [{ kind: "revision", revisionId: "rev-none" }],
      }),
    rejectsWith("evidence_not_found"),
  );
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S19, S20: 사용자가 되돌린 결정을 닫은 쓰기에만 달았던 판본도 되돌린 근거다. 그 판본만으로는 다시 정할 수 없고, 새 판본을 함께 내면 정할 수 있다", (t) => {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const overruled = () =>
    JSON.parse(
      String(
        row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
      ),
    );
  clock.set("10:00");
  const a = revisionAt("09:30");
  // 원본의 시계가 앞서 있어, 원본 시각이 원장의 시각보다 뒤로 적힌 판본이다.
  const b = revisionAt("15:00");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [a],
  });
  // 철회는 남은 확인이 없다. B는 확인을 채우지 않고 닫는 쓰기에만 달린다.
  ledger.closeRequest(verifier, { requestId, endingId, evidence: [b] });
  assert.deepEqual(
    ledger.getRequest(requestId).closure?.confirmations.map((filled) => filled.evidence.length),
    [1],
  );
  assert.deepEqual(ledger.changesSince(0).at(-1)?.evidence, [b]);

  clock.set("11:00");
  ledger.reopenRequest(user, { requestId });
  // 확인을 채운 근거와, 그 결정을 닫은 쓰기에 단 근거가 모두 든다.
  assert.deepEqual(overruled(), [a, b]);
  const before = closingState(ledger, requestId);

  // B는 시각만 보면 다시 연 시각(11시)보다 뒤지만, 사용자가 다시 연 닫힘에 달았던 근거다.
  const again = (evidence: RevisionRef[]) =>
    ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence });
  assert.throws(() => again([b]), rejectsWith("evidence_overruled"));
  assert.throws(() => again([a, b]), rejectsWith("evidence_overruled"));
  // 완료로 닫을 때도 같다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [b] }],
      }),
    rejectsWith("evidence_overruled"),
  );
  assert.deepEqual(closingState(ledger, requestId), before);

  // 다시 연 뒤의 새 판본 C를 함께 내면 정할 수 있다.
  clock.set("12:00");
  const c = revisionAt("11:30");
  const second = again([b, c]);
  assert.equal(ledger.getRequest(requestId).ending?.id, second.id);
});

test("S20: 되돌린 근거에는 그 결정에 달았던 것만 든다. 그 전의 다른 결정에 달았던 근거와 다시 여는 쓰기 자체에 단 근거는 들지 않는다", (t) => {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const kit: Kit = { ledger, clock, requestId, revisionAt };
  const overruled = () =>
    JSON.parse(
      String(
        row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
      ),
    );
  clock.set("10:00");
  // 첫째 결정: 비서가 X로 닫고, 비서가 다시 열었다. 사용자가 되돌린 것이 아니다.
  const x = revisionAt("15:00");
  closeByRevision(kit, x);
  ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("10:30")] });
  // 둘째 결정: 비서가 철회로 정했다가 스스로 거뒀다.
  const w = revisionAt("15:10");
  const { id: withdrawnId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [w],
  });
  ledger.clearEnding(verifier, {
    requestId,
    endingId: withdrawnId,
    evidence: [revisionAt("15:20")],
  });
  // 셋째 결정: 사용자가 넘기기로 정하고, 비서가 확인 하나를 채운 뒤 나머지를 내어 닫았다.
  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  const delivered = revisionAt("09:00");
  const accepted = revisionAt("09:10");
  const sharedOnClose = revisionAt("09:20");
  ledger.confirmClosure(verifier, {
    requestId,
    endingId,
    confirmation: "decision_delivered",
    evidence: [delivered],
  });
  ledger.closeRequest(verifier, {
    requestId,
    endingId,
    confirmations: [{ confirmation: "handover_accepted", evidence: [accepted] }],
    evidence: [sharedOnClose],
  });

  // 사용자가 다시 열면서 판본 R을 근거로 단다.
  clock.set("11:00");
  const r = revisionAt("16:00");
  ledger.reopenRequest(user, { requestId, evidence: [r] });

  // 셋째 결정의 확인을 채운 근거와 그 결정을 세우고 닫은 쓰기에 단 근거만 든다.
  assert.deepEqual(overruled(), [
    { kind: "user_confirmation", confirmation: "user_decided" },
    delivered,
    sharedOnClose,
    accepted,
  ]);
  // 앞선 결정에 달았던 X와 W, 다시 여는 쓰기에 단 R은 되돌린 근거가 아니다.
  // 원본 시각이 다시 연 시각보다 뒤이므로 비서가 이 판본으로 결정을 세울 수 있다.
  for (const usable of [x, w, r]) {
    const { id } = ledger.setEnding(verifier, {
      requestId,
      endingReason: "withdrawn",
      evidence: [usable],
    });
    ledger.clearEnding(verifier, { requestId, endingId: id, evidence: [revisionAt("17:00")] });
  }
  // 셋째 결정에 달았던 판본은 원본 시각이 앞서므로 그것만으로는 세울 수 없다.
  assert.throws(
    () =>
      ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence: [accepted] }),
    rejectsWith("evidence_too_early"),
  );
});

test("한 요청의 사유를 거두거나 요청을 다시 열어도 이웃 요청의 확인, 계속하라는 지시, 비서의 다시 열기 제한은 그대로다", (t) => {
  const { ledger, clock } = openTestLedger(t);
  const revisionAt = revisionMaker(ledger);
  const create = (title: string) =>
    ledger.createRequest(triage, { decided: { title, requester: jiwon } }).id;

  // 사용자가 끝났다고 직접 표시해 닫은 두 요청이다. 둘 다 비서가 다시 열 수 없다.
  const first = create("첫째 요청");
  const second = create("둘째 요청");
  clock.set("10:00");
  ledger.closeRequest(user, { requestId: first, closedReason: "completed" });
  ledger.closeRequest(user, { requestId: second, closedReason: "completed" });
  const neighbor = closingState(ledger, second);

  clock.set("11:00");
  ledger.reopenRequest(user, { requestId: first });

  // 이웃 요청의 닫힘과 채워진 확인은 그대로이고, 비서는 여전히 다시 열 수 없다.
  assert.equal(ledger.getRequest(first).state, "open");
  assert.deepEqual(closingState(ledger, second), neighbor);
  assert.deepEqual(
    ledger
      .getRequest(second)
      .closure?.confirmations.map((filled) => [filled.confirmation, filled.filledBy]),
    [["outcome_achieved", "user"]],
  );
  assert.throws(
    () => ledger.reopenRequest(verifier, { requestId: second, evidence: [revisionAt("12:00")] }),
    rejectsWith("user_decision_protected"),
  );
  assert.equal(ledger.getRequest(second).state, "done");
  assert.deepEqual(
    ledger.listRequests({ state: "done" }).map((request) => request.id),
    [second],
  );

  // 끝내기로 정한 두 요청이다. 하나를 거둬도 이웃의 결정, 채운 확인, 계속하라는 지시는 그대로다.
  const third = create("셋째 요청");
  const fourth = create("넷째 요청");
  const thirdTask = ledger.addTask(triage, { requestId: third, work: "셋째의 조사" }).id;
  const fourthTask = ledger.addTask(triage, { requestId: fourth, work: "넷째의 조사" }).id;
  const thirdEnding = ledger.setEnding(user, { requestId: third, endingReason: "withdrawn" }).id;
  const fourthEnding = ledger.setEnding(user, { requestId: fourth, endingReason: "withdrawn" }).id;
  ledger.setContinue(user, { taskId: thirdTask, keepGoing: true });
  ledger.setContinue(user, { taskId: fourthTask, keepGoing: true });
  const kept = closingState(ledger, fourth);

  ledger.clearEnding(user, { requestId: third, endingId: thirdEnding });

  assert.equal(ledger.getRequest(third).ending, null);
  assert.deepEqual(closingState(ledger, fourth), kept);
  const after = ledger.getRequest(fourth);
  assert.deepEqual(
    [after.ending?.id, after.ending?.filled.map((filled) => filled.filledBy)],
    [fourthEnding, ["user"]],
  );
  // 이웃의 작업은 계속하라는 지시가 남아 있어 멈춰야 함이 아니다. 지시를 풀면 멈춰야 함이 된다.
  assert.deepEqual(
    after.tasks.map((task) => task.display),
    ["actionable"],
  );
  ledger.setContinue(user, { taskId: fourthTask, keepGoing: false });
  assert.deepEqual(
    ledger.getRequest(fourth).tasks.map((task) => task.display),
    ["must_stop"],
  );
  // 사용자가 직접 확인해 정한 이웃의 철회는 비서가 여전히 거둘 수 없다.
  assert.throws(
    () =>
      ledger.clearEnding(verifier, {
        requestId: fourth,
        endingId: fourthEnding,
        evidence: [revisionAt("13:00")],
      }),
    rejectsWith("user_decision_protected"),
  );

  // 닫는 것도 같다. 한 요청을 닫으며 지워지는 계속하라는 지시는 그 요청의 작업 것뿐이다.
  const fifth = create("다섯째 요청");
  const fifthTask = ledger.addTask(triage, { requestId: fifth, work: "다섯째의 조사" }).id;
  const fifthEnding = ledger.setEnding(user, { requestId: fifth, endingReason: "withdrawn" }).id;
  ledger.setContinue(user, { taskId: fifthTask, keepGoing: true });
  ledger.setContinue(user, { taskId: fourthTask, keepGoing: true });
  ledger.closeRequest(user, { requestId: fifth, endingId: fifthEnding });
  assert.deepEqual(
    ledger.getRequest(fourth).tasks.map((task) => task.display),
    ["actionable"],
  );
  assert.equal(ledger.getRequest(fourth).ending?.id, fourthEnding);
});

test("S20: 닫지 않은 중간 확인의 변경 이력에만 있는 답은 되돌린 근거가 아니다. 그 확인을 채운 근거와 결정을 세운 쓰기의 근거만 든다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const overruled = () =>
    JSON.parse(
      String(
        row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
      ),
    );
  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  // 답하면서 전달 확인에 자기 판본 A를 단다. 인수 확인이 남아 닫히지 않는다.
  const item = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "알렸나요?" });
  const a = revisionAt("09:00");
  const answer = { kind: "answer", openItemId: item.id };
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "이 기록으로 전달을 확인했다",
    changes: [
      {
        action: "confirmClosure",
        input: { requestId, endingId, confirmation: "decision_delivered", evidence: [a] },
      },
    ],
  });
  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    request.ending?.remaining.map((slot) => slot.confirmation),
    ["handover_accepted"],
  );
  // 전달 확인은 판본 A로 채운 것이고, 답은 그 쓰기의 변경 이력에만 남는다.
  assert.deepEqual(
    request.ending?.filled.map((filled) => [filled.confirmation, filled.filledBy]),
    [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
    ],
  );
  assert.deepEqual(request.changes.at(-1)?.evidence, [a, answer]);

  ledger.clearEnding(user, { requestId, endingId });

  // 그 답은 전달 확인을 채운 근거도, 결정을 세우거나 닫은 쓰기의 근거도 아니다.
  const decided = { kind: "user_confirmation", confirmation: "user_decided" };
  assert.deepEqual(overruled(), [decided, a]);
  // 사용자에게 돌려주는 변경 이력의 되돌린 근거도 같다.
  const cleared = ledger.changesSince(0).at(-1);
  assert.ok(cleared);
  assert.deepEqual((cleared.after as { overruledEvidence: unknown }).overruledEvidence, [
    decided,
    a,
  ]);

  // 답으로 채운 중간 확인의 답은 그 확인을 채운 근거이므로 든다.
  const second = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  const asked = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "알렸나요?" });
  ledger.resolveOpenItem(user, {
    openItemId: asked.id,
    answer: "전화로 알렸다",
    changes: [
      {
        action: "confirmClosure",
        input: { requestId, endingId: second.id, confirmation: "decision_delivered" },
      },
    ],
  });
  ledger.clearEnding(user, { requestId, endingId: second.id });
  assert.deepEqual(overruled(), [decided, a, { kind: "answer", openItemId: asked.id }]);
});

test("S20: 마지막 확인을 채워 닫은 쓰기의 변경 이력에만 있는 답은 되돌린 근거에 든다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const overruled = () =>
    JSON.parse(
      String(
        row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
      ),
    );
  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  // 닫지 않는 중간 확인과, 닫는 마지막 확인을 모두 답하면서 자기 판본으로 채운다.
  const confirmByAnswer = (
    confirmation: "decision_delivered" | "handover_accepted",
    hhmm: string,
  ) => {
    const item = ledger.raiseOpenItem(triage, {
      requestId,
      kind: "question",
      content: "확인했나요?",
    });
    const revision = revisionAt(hhmm);
    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "이 기록을 참고했다",
      changes: [
        {
          action: "confirmClosure",
          input: { requestId, endingId, confirmation, evidence: [revision] },
        },
      ],
    });
    return { revision, answer: { kind: "answer", openItemId: item.id } };
  };
  const delivered = confirmByAnswer("decision_delivered", "09:00");
  const accepted = confirmByAnswer("handover_accepted", "09:10");
  const request = ledger.getRequest(requestId);
  assert.equal(request.state, "done");
  // 두 확인 모두 판본으로 채운 것이다.
  assert.deepEqual(
    request.closure?.confirmations.map((filled) => [filled.confirmation, filled.filledBy]),
    [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
      ["handover_accepted", "evidence"],
    ],
  );
  assert.deepEqual(request.changes.at(-1)?.evidence, [accepted.revision, accepted.answer]);

  ledger.reopenRequest(user, { requestId });

  // 닫은 쓰기의 이력에 있는 답은 들고, 닫지 않은 중간 확인의 이력에만 있는 답은 들지 않는다.
  assert.deepEqual(overruled(), [
    { kind: "user_confirmation", confirmation: "user_decided" },
    delivered.revision,
    accepted.revision,
    accepted.answer,
  ]);
});

test("S20: 어느 확인에도 쓰이지 않은 쓰기 전체의 사용자 확인은 닫는 쓰기의 변경 이력에 그대로 남고, 사용자가 다시 열 때 되돌린 근거에 든다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const create = (notify: readonly Party[] = []) =>
    ledger.createRequest(triage, {
      decided: { title: "환불 지연 대응", requester: jiwon, promise: { work: "회신", notify } },
    }).id;
  const overruled = (requestId: string) =>
    JSON.parse(
      String(
        row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
      ),
    );
  const word = { kind: "user_confirmation" } as const;

  // 확인에 자기 판본을 달고, 쓰기 전체에 사용자 확인을 단다. 그 사용자 확인은 어느 확인도 채우지 않는다.
  const requestId = create();
  const proof = revisionAt("09:00");
  ledger.closeRequest(user, {
    requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved", evidence: [proof] }],
    evidence: [word],
  });
  const closed = ledger.getRequest(requestId);
  // 확인은 지금대로 그 판본으로 채운 것이다.
  assert.deepEqual(
    closed.closure?.confirmations.map((filled) => [
      filled.confirmation,
      filled.filledBy,
      filled.evidence.map((one) => one.kind),
    ]),
    [["outcome_achieved", "evidence", ["revision"]]],
  );
  // 쓰기에 단 사용자 확인은 그 쓰기의 변경 건에 일반 사용자 확인 참조로 남는다.
  assert.deepEqual(closed.changes.at(-1)?.evidence, [proof, word]);
  ledger.reopenRequest(user, { requestId });
  assert.deepEqual(overruled(requestId), [proof, word]);

  // 근거를 따로 달지 않은 확인이 있으면, 쓰기 전체의 사용자 확인은 그 확인에 어느 확인인지와 함께 적힌다.
  // 일반 참조를 따로 남기지 않는다.
  const mixed = create([jiwon]);
  ledger.closeRequest(user, {
    requestId: mixed,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [proof] },
      { confirmation: "result_delivered", party: jiwon },
    ],
    evidence: [word],
  });
  const delivered = {
    kind: "user_confirmation",
    confirmation: "result_delivered",
    partyKey: '["person","id","slack","U0000001"]',
  };
  assert.deepEqual(
    ledger.getRequest(mixed).closure?.confirmations.map((filled) => filled.filledBy),
    ["evidence", "user"],
  );
  assert.deepEqual(ledger.getRequest(mixed).changes.at(-1)?.evidence, [proof, delivered]);
  ledger.reopenRequest(user, { requestId: mixed });
  assert.deepEqual(overruled(mixed), [proof, delivered]);

  // 끝내기로 정한 요청을 닫을 때도 같다. 남은 확인마다 자기 판본을 달면 쓰기 전체의 사용자 확인은 그대로 남는다.
  const transferred = create();
  const { id: endingId } = ledger.setEnding(user, {
    requestId: transferred,
    endingReason: "transferred",
    transferee: csTeam,
  });
  const toRequester = revisionAt("09:10");
  const handover = revisionAt("09:20");
  ledger.closeRequest(user, {
    requestId: transferred,
    endingId,
    confirmations: [
      { confirmation: "decision_delivered", evidence: [toRequester] },
      { confirmation: "handover_accepted", evidence: [handover] },
    ],
    evidence: [word],
  });
  assert.deepEqual(
    ledger.getRequest(transferred).closure?.confirmations.map((filled) => filled.filledBy),
    ["user", "evidence", "evidence"],
  );
  assert.deepEqual(ledger.getRequest(transferred).changes.at(-1)?.evidence, [
    toRequester,
    handover,
    word,
  ]);
  ledger.reopenRequest(user, { requestId: transferred });
  assert.deepEqual(overruled(transferred), [
    { kind: "user_confirmation", confirmation: "user_decided" },
    toRequester,
    handover,
    word,
  ]);
});

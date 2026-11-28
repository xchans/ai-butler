// 작업 14(끝내기로 한 사유와 계속하라는 지시)의 완료 조건을 확인한다.
// S3의 계속하라는 지시, S13과 S14의 끝내기로 정한 요청, S17의 요청자가 빈 요청, S18과 S19의 정하기와 거두기, S31.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import type { Ledger, LedgerErrorCode, SetEndingInput } from "./index.ts";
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

/** 김지원과 같은 주체를 이름 표기만 다르게 적은 것. */
const renamed: Party = {
  kind: "person",
  name: "김지원 님",
  source: "slack",
  externalId: "U0000001",
};

type Kit = {
  ledger: Ledger;
  clock: TestClock;
  requestId: string;
  /** 그 원본 시각의 판본을 새 기록으로 더하고 근거로 달 수 있는 참조를 돌려준다. */
  revisionAt(hhmm: string): RevisionRef;
};

/** 요청자가 있는 요청 하나를 준비한다. */
function setup(t: TestContext): Kit {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "환불 지연 대응",
      requester: jiwon,
      promise: { work: "원인을 찾아 회신한다" },
    },
  });
  return { ledger, clock, requestId, revisionAt: revisionMaker(ledger) };
}

/** 채운 확인마다 어느 확인인지와 채운 방식. */
function filledOf(ledger: Ledger, requestId: string): [string, string][] {
  const request = ledger.getRequest(requestId);
  const confirmations = request.ending?.filled ?? request.closure?.confirmations ?? [];
  return confirmations.map((filled) => [filled.confirmation, filled.filledBy]);
}

function remainingOf(ledger: Ledger, requestId: string): string[] {
  return (ledger.getRequest(requestId).ending?.remaining ?? []).map((slot) => slot.confirmation);
}

function displays(ledger: Ledger, requestId: string): unknown[] {
  return ledger.getRequest(requestId).tasks.map((task) => [task.display, task.turn]);
}

test("S18: 사용자가 넘겨받는 쪽을 정해 넘기기로 정하기만 하면 요청은 닫히지 않고 끝내기로 정한 요청이 되며, 사유와 넘겨받는 쪽, 남은 확인 둘이 조회된다", (t) => {
  const { ledger, clock, requestId } = setup(t);
  clock.set("10:00");

  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });

  const request = ledger.getRequest(requestId);
  assert.equal(request.closure, null);
  // 요청 조회에 지금 결정의 식별자가 나온다.
  assert.deepEqual(request.ending, {
    id: endingId,
    reason: "transferred",
    transferee: csTeam,
    decidedAt: stored("10:00"),
    // "정했다"는 확인이 이때 채워진다. 사용자가 정한 것이어서 사용자 확인이다.
    filled: [
      {
        confirmation: "user_decided",
        party: null,
        filledBy: "user",
        filledAt: stored("10:00"),
        evidence: [{ kind: "user_confirmation" }],
      },
    ],
    remaining: [
      { confirmation: "decision_delivered", party: null },
      { confirmation: "handover_accepted", party: null },
    ],
  });
  // 목록에도 같은 값이 나온다.
  assert.deepEqual(ledger.listRequests()[0]?.ending, request.ending);
});

test("닫기 표의 setEnding: 대상과 주체, 사유마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    /** 대상. 끝내기로 정하지 않은 열린 요청, 끝내기로 정한 요청, 닫힌 요청이다. */
    target: "open" | "ending" | "closed";
    actor: Actor;
    input: (kit: Kit) => Omit<SetEndingInput, "requestId">;
    /** 받아들이면 채워지는 확인과 남은 확인, 거부하면 오류의 코드. */
    expected: { filled: [string, string][]; remaining: string[] } | LedgerErrorCode;
  };
  const decided = { filled: [["user_decided", "user"]] as [string, string][] };
  const cases: Case[] = [
    // 끝내기로 정하지 않은 열린 요청, 사용자: 어느 사유든 정한다.
    {
      name: "사용자가 철회를 직접 확인해 정한다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "withdrawn" }),
      expected: { filled: [["withdrawn_by_requester", "user"]], remaining: [] },
    },
    {
      name: "사용자가 철회를 판본으로 정한다",
      target: "open",
      actor: userViaSkill,
      input: ({ revisionAt }) => ({ endingReason: "withdrawn", evidence: [revisionAt("08:00")] }),
      expected: { filled: [["withdrawn_by_requester", "evidence"]], remaining: [] },
    },
    {
      name: "사용자가 맡지 않기로 정한다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "declined" }),
      expected: { ...decided, remaining: ["decision_delivered"] },
    },
    {
      name: "사용자가 넘겨받는 쪽을 적어 넘기기로 정한다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "transferred", transferee: csTeam }),
      expected: { ...decided, remaining: ["decision_delivered", "handover_accepted"] },
    },
    // 끝내기로 정하지 않은 열린 요청, 비서: 철회만, 철회한 판본을 근거로 달아 정한다.
    {
      name: "비서가 철회한 판본을 근거로 철회로 정한다",
      target: "open",
      actor: verifier,
      input: ({ revisionAt }) => ({ endingReason: "withdrawn", evidence: [revisionAt("08:00")] }),
      expected: { filled: [["withdrawn_by_requester", "evidence"]], remaining: [] },
    },
    {
      name: "비서가 근거 없이 철회로 정하려 한다 (S19)",
      target: "open",
      actor: verifier,
      input: () => ({ endingReason: "withdrawn" }),
      expected: "evidence_required",
    },
    {
      name: "비서가 맡지 않기로 정하려 한다",
      target: "open",
      actor: verifier,
      input: ({ revisionAt }) => ({ endingReason: "declined", evidence: [revisionAt("08:00")] }),
      expected: "requires_user",
    },
    {
      name: "비서가 넘기기로 정하려 한다",
      target: "open",
      actor: verifier,
      input: ({ revisionAt }) => ({
        endingReason: "transferred",
        transferee: csTeam,
        evidence: [revisionAt("08:00")],
      }),
      expected: "requires_user",
    },
    // 사유와 넘겨받는 쪽의 형태.
    {
      name: "넘겨받는 쪽 없이 넘기기로 정하려 한다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "transferred" }),
      expected: "invalid_argument",
    },
    {
      name: "맡지 않음에 넘겨받는 쪽을 적는다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "declined", transferee: csTeam }),
      expected: "invalid_argument",
    },
    {
      name: "완료는 끝내기로 한 사유가 아니다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "completed" as never }),
      expected: "invalid_argument",
    },
    {
      name: "요청 아님은 끝내기로 한 사유가 아니다",
      target: "open",
      actor: user,
      input: () => ({ endingReason: "not_a_request" as never }),
      expected: "invalid_argument",
    },
    // 끝내기로 정한 요청: 표에 없는 대상이다. 다른 사유로 다시 정하려 하면 사용자가 해도 거부된다 (S18).
    {
      name: "끝내기로 정한 요청을 사용자가 다른 사유로 다시 정하려 한다",
      target: "ending",
      actor: user,
      input: () => ({ endingReason: "transferred", transferee: csTeam }),
      expected: "ending_in_effect",
    },
    {
      name: "끝내기로 정한 요청을 사용자가 같은 사유로 다시 정하려 한다",
      target: "ending",
      actor: user,
      input: () => ({ endingReason: "declined" }),
      expected: "ending_in_effect",
    },
    {
      name: "끝내기로 정한 요청을 비서가 철회로 정하려 한다",
      target: "ending",
      actor: verifier,
      input: ({ revisionAt }) => ({ endingReason: "withdrawn", evidence: [revisionAt("08:00")] }),
      expected: "ending_in_effect",
    },
    // 닫힌 요청: 표에 없는 대상이다.
    {
      name: "닫힌 요청을 사용자가 끝내기로 정하려 한다",
      target: "closed",
      actor: user,
      input: () => ({ endingReason: "declined" }),
      expected: "request_closed",
    },
    {
      name: "닫힌 요청을 비서가 철회로 정하려 한다",
      target: "closed",
      actor: verifier,
      input: ({ revisionAt }) => ({ endingReason: "withdrawn", evidence: [revisionAt("08:00")] }),
      expected: "request_closed",
    },
  ];

  for (const { name, target, actor, input, expected } of cases) {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    if (target === "ending") {
      ledger.setEnding(user, { requestId, endingReason: "declined" });
    } else if (target === "closed") {
      ledger.closeRequest(user, { requestId, closedReason: "completed" });
    }
    const before = ledger.getRequest(requestId);
    const attempt = () => ledger.setEnding(actor, { requestId, ...input(kit) });
    if (typeof expected === "string") {
      assert.throws(attempt, rejectsWith(expected), name);
      // 거부된 쓰기는 아무것도 바꾸지 않는다.
      const after = ledger.getRequest(requestId);
      assert.deepEqual(
        [after.ending, after.closure, after.state],
        [before.ending, before.closure, before.state],
      );
      assert.equal(after.changes.length, before.changes.length, name);
      continue;
    }
    const { id } = attempt();
    const request = ledger.getRequest(requestId);
    assert.equal(request.ending?.id, id, name);
    // 정하기만 하면 닫히지 않는다. 철회도 남은 확인은 없지만 closeRequest로 닫아야 한다.
    assert.deepEqual([request.state, request.closure], ["in_progress", null], name);
    assert.deepEqual(filledOf(ledger, requestId), expected.filled, name);
    assert.deepEqual(remainingOf(ledger, requestId), expected.remaining, name);
  }
});

test("S17: 요청자가 비어 있는 요청을 맡지 않음이나 이관으로 끝내기로 정하려 하면 거부된다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "누가 보냈는지 모르는 문의" },
  });

  assert.throws(
    () => ledger.setEnding(user, { requestId, endingReason: "declined" }),
    rejectsWith("requester_required"),
  );
  assert.throws(
    () => ledger.setEnding(user, { requestId, endingReason: "transferred", transferee: csTeam }),
    rejectsWith("requester_required"),
  );
  assert.equal(ledger.getRequest(requestId).ending, null);

  // 요청자를 정하면 정할 수 있다.
  ledger.updateRequest(user, { requestId, requester: jiwon });
  ledger.setEnding(user, { requestId, endingReason: "declined" });
  assert.equal(ledger.getRequest(requestId).ending?.reason, "declined");
});

test("S19: 비서가 원본 시각 10시인 철회 판본을 근거로 철회로 끝내기로 정하면 남은 확인 없이 끝내기로 정한 요청으로 조회된다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  clock.set("10:30");
  const withdrawal = revisionAt("10:00");

  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });

  const request = ledger.getRequest(requestId);
  assert.deepEqual(request.ending, {
    id: endingId,
    reason: "withdrawn",
    transferee: null,
    decidedAt: stored("10:30"),
    filled: [
      {
        confirmation: "withdrawn_by_requester",
        party: null,
        filledBy: "evidence",
        filledAt: stored("10:30"),
        // 판본 근거는 판단할 때 본 판본으로 나온다.
        evidence: [
          {
            kind: "revision",
            revision: {
              id: withdrawal.revisionId,
              recordId: request.evidenceRevisions[0]?.recordId,
              originalAt: stored("10:00"),
              body: "10:00의 메시지",
              url: null,
              author: null,
              fetchedAt: stored("10:30"),
            },
          },
        ],
      },
    ],
    remaining: [],
  });
  assert.deepEqual([request.state, request.closure], ["in_progress", null]);
});

test("S19: 늦게 읽어 온 원본 시각 9시의 판본으로는 비서가 철회의 사유를 거둘 수 없고, 11시의 판본으로는 거둘 수 있다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  clock.set("10:30");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("10:00")],
  });

  // 시계는 12시다. 읽어 온 시각이 아니라 원본 시각을 그 철회 판본의 원본 시각과 비교한다.
  clock.set("12:00");
  assert.throws(
    () => ledger.clearEnding(verifier, { requestId, endingId, evidence: [revisionAt("09:00")] }),
    rejectsWith("evidence_too_early"),
  );
  // 원본 시각이 같은 판본도 뒤가 아니다.
  assert.throws(
    () => ledger.clearEnding(verifier, { requestId, endingId, evidence: [revisionAt("10:00")] }),
    rejectsWith("evidence_too_early"),
  );
  assert.throws(
    () => ledger.clearEnding(verifier, { requestId, endingId }),
    rejectsWith("evidence_required"),
  );
  assert.equal(ledger.getRequest(requestId).ending?.id, endingId);

  ledger.clearEnding(verifier, { requestId, endingId, evidence: [revisionAt("11:00")] });
  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.ending, request.state], [null, "open"]);
});

test("S19: 철회 판본이 여럿이면 비서는 그 가운데 가장 늦은 것보다 뒤인 판본으로만 거둘 수 있다", (t) => {
  const { ledger, requestId, revisionAt } = setup(t);
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("10:00"), revisionAt("11:00")],
  });

  assert.throws(
    () => ledger.clearEnding(verifier, { requestId, endingId, evidence: [revisionAt("10:30")] }),
    rejectsWith("evidence_too_early"),
  );
  ledger.clearEnding(verifier, {
    requestId,
    endingId,
    // 앞선 판본을 뒤의 판본과 함께 달아도 된다.
    evidence: [revisionAt("10:30"), revisionAt("11:30")],
  });
  assert.equal(ledger.getRequest(requestId).ending, null);
});

test("닫기 표의 clearEnding: 대상과 주체마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    /** 대상을 만들고, 가리킬 결정의 식별자를 돌려준다. */
    arrange: (kit: Kit) => string;
    actor: Actor;
    /** 비서가 거두면서 다는 판본의 원본 시각. */
    evidenceAt?: string;
    expected: "cleared" | LedgerErrorCode;
  };
  const byUser =
    (input: Omit<SetEndingInput, "requestId">) =>
    ({ ledger, requestId }: Kit) =>
      ledger.setEnding(user, { requestId, ...input }).id;
  const withdrawnByRevision =
    (actor: Actor) =>
    ({ ledger, requestId, revisionAt }: Kit) =>
      ledger.setEnding(actor, {
        requestId,
        endingReason: "withdrawn",
        evidence: [revisionAt("10:00")],
      }).id;
  const cases: Case[] = [
    // 끝내기로 정한 요청, 사용자: 언제든 거둔다.
    {
      name: "사용자가 맡지 않음을 거둔다",
      arrange: byUser({ endingReason: "declined" }),
      actor: user,
      expected: "cleared",
    },
    {
      name: "사용자가 이관을 거둔다",
      arrange: byUser({ endingReason: "transferred", transferee: csTeam }),
      actor: userViaSkill,
      expected: "cleared",
    },
    {
      name: "사용자가 직접 확인한 철회를 거둔다",
      arrange: byUser({ endingReason: "withdrawn" }),
      actor: user,
      expected: "cleared",
    },
    {
      name: "사용자가 비서가 판본으로 정한 철회를 거둔다",
      arrange: withdrawnByRevision(verifier),
      actor: user,
      expected: "cleared",
    },
    // 끝내기로 정한 요청, 비서: 판본으로 확인한 철회만, 그 철회 판본보다 뒤의 판본으로 거둔다.
    {
      name: "비서가 판본으로 정한 철회를 뒤의 판본으로 거둔다",
      arrange: withdrawnByRevision(verifier),
      actor: verifier,
      evidenceAt: "11:00",
      expected: "cleared",
    },
    {
      name: "사용자가 판본을 내어 정한 철회도 판본으로 확인한 철회여서 비서가 뒤의 판본으로 거둔다",
      arrange: withdrawnByRevision(user),
      actor: verifier,
      evidenceAt: "11:00",
      expected: "cleared",
    },
    {
      name: "비서가 철회 판본보다 앞선 판본으로 거두려 한다",
      arrange: withdrawnByRevision(verifier),
      actor: verifier,
      evidenceAt: "09:00",
      expected: "evidence_too_early",
    },
    {
      name: "비서가 근거 없이 거두려 한다",
      arrange: withdrawnByRevision(verifier),
      actor: verifier,
      expected: "evidence_required",
    },
    {
      name: "사용자가 직접 확인해 정한 철회는 비서가 거둘 수 없다 (S19)",
      arrange: byUser({ endingReason: "withdrawn" }),
      actor: verifier,
      evidenceAt: "11:00",
      expected: "user_decision_protected",
    },
    {
      name: "비서가 맡지 않음의 사유를 거두려 한다 (S18)",
      arrange: byUser({ endingReason: "declined" }),
      actor: verifier,
      evidenceAt: "11:00",
      expected: "user_decision_protected",
    },
    {
      name: "비서가 이관의 사유를 거두려 한다 (S18)",
      arrange: byUser({ endingReason: "transferred", transferee: csTeam }),
      actor: verifier,
      evidenceAt: "11:00",
      expected: "user_decision_protected",
    },
    // 끝내기로 정하지 않은 요청과 닫힌 요청: 표에 없는 대상이다.
    {
      name: "끝내기로 정하지 않은 요청에서 사용자가 거두려 한다",
      arrange: () => "ending-none",
      actor: user,
      expected: "ending_not_current",
    },
    {
      name: "끝내기로 정하지 않은 요청에서 비서가 거두려 한다",
      arrange: () => "ending-none",
      actor: verifier,
      evidenceAt: "11:00",
      expected: "ending_not_current",
    },
    {
      name: "닫힌 요청에서 사용자가 거두려 한다",
      arrange: ({ ledger, requestId }) => {
        const { id } = ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
        ledger.closeRequest(user, { requestId, endingId: id });
        return id;
      },
      actor: user,
      expected: "request_closed",
    },
    {
      // 닫히기 전이라면 비서가 거둘 수 있었던 결정이고, 그 철회 판본보다 뒤의 판본을 달았다.
      name: "닫힌 요청에서 비서가 판본으로 정했던 철회를 뒤의 판본으로 거두려 한다",
      arrange: (kit) => {
        const id = withdrawnByRevision(verifier)(kit);
        kit.ledger.closeRequest(verifier, { requestId: kit.requestId, endingId: id });
        return id;
      },
      actor: verifier,
      evidenceAt: "11:00",
      expected: "request_closed",
    },
  ];

  for (const { name, arrange, actor, evidenceAt, expected } of cases) {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    const endingId = arrange(kit);
    const evidence = evidenceAt === undefined ? undefined : [kit.revisionAt(evidenceAt)];
    const before = ledger.getRequest(requestId);
    const attempt = () =>
      ledger.clearEnding(actor, { requestId, endingId, ...(evidence ? { evidence } : {}) });
    if (expected !== "cleared") {
      assert.throws(attempt, rejectsWith(expected), name);
      const after = ledger.getRequest(requestId);
      assert.deepEqual([after.ending, after.closure], [before.ending, before.closure], name);
      assert.equal(after.changes.length, before.changes.length, name);
      continue;
    }
    attempt();
    const request = ledger.getRequest(requestId);
    assert.deepEqual([request.ending, request.closure, request.state], [null, null, "open"], name);
  }
});

test("S18: 거두는 쓰기는 지금의 결정을 식별자로 가리킬 때만 받는다. 같은 사유와 같은 넘겨받는 쪽으로 다시 정했어도 예전 식별자는 거부된다", (t) => {
  const { ledger, requestId } = setup(t);
  const input = { requestId, endingReason: "transferred", transferee: csTeam } as const;
  const first = ledger.setEnding(user, input);
  ledger.clearEnding(user, { requestId, endingId: first.id });
  const second = ledger.setEnding(user, input);
  assert.notEqual(second.id, first.id);

  assert.throws(
    () => ledger.clearEnding(user, { requestId, endingId: first.id }),
    rejectsWith("ending_not_current"),
  );
  assert.equal(ledger.getRequest(requestId).ending?.id, second.id);
  // 식별자를 적지 않으면 형태가 틀린 인자다.
  assert.throws(
    () => ledger.clearEnding(user, { requestId } as never),
    rejectsWith("invalid_argument"),
  );
  ledger.clearEnding(user, { requestId, endingId: second.id });
  assert.equal(ledger.getRequest(requestId).ending, null);
});

test("S13, S18: 끝내기로 정하기 전에 더한 끝나지 않은 작업은 멈춰야 함으로, 사용자가 계속하라고 한 작업과 그 뒤에 더한 작업은 원래 표시로 조회된다", (t) => {
  const { ledger, requestId } = setup(t);
  const investigate = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const change = ledger.addTask(triage, {
    requestId,
    work: "데이터 변경",
    status: "waiting",
    waitingFor: { party: csTeam, what: "변경 대상 목록" },
  });
  const done = ledger.addTask(triage, { requestId, work: "접수 확인" });
  ledger.completeTask(user, { taskId: done.id });
  // 사용자가 차례를 정해 둔 작업이다.
  const reply = ledger.addTask(triage, { requestId, work: "요청자에게 회신", assignee: minsu });
  ledger.setTurn(user, { taskId: reply.id, turn: me });
  assert.deepEqual(displays(ledger, requestId), [
    ["actionable", minsu],
    ["waiting", csTeam],
    [null, null],
    ["actionable", me],
  ]);

  ledger.setEnding(user, { requestId, endingReason: "transferred", transferee: csTeam });

  // 끝나지 않은 작업은 모두 멈춰야 함이고 차례가 없다. 사용자가 정한 차례가 있어도 그렇다. 끝난 작업에는 표시가 없다.
  assert.deepEqual(displays(ledger, requestId), [
    ["must_stop", null],
    ["must_stop", null],
    [null, null],
    ["must_stop", null],
  ]);
  let request = ledger.getRequest(requestId);
  assert.deepEqual([request.turn, request.myTurn], [[], false]);

  // 계속하라고 한 작업과, 끝내기로 정한 뒤에 더한 작업(요청자에게 알리기)은 원래 표시다.
  ledger.setContinue(user, { taskId: change.id, keepGoing: true });
  ledger.setContinue(user, { taskId: reply.id, keepGoing: true });
  const notify = ledger.addTask(triage, { requestId, work: "요청자에게 알리기", assignee: me });
  assert.deepEqual(displays(ledger, requestId), [
    ["must_stop", null],
    ["waiting", csTeam],
    [null, null],
    ["actionable", me],
    ["actionable", me],
  ]);
  request = ledger.getRequest(requestId);
  assert.deepEqual([request.turn, request.myTurn], [[csTeam, me], true]);
  // 목록도 같은 계산을 쓴다.
  assert.deepEqual(
    ledger.listRequests()[0]?.tasks.map((task) => [task.display, task.turn]),
    displays(ledger, requestId),
  );

  // 지시를 풀면 다시 멈춰야 함이다. 그 뒤에 더한 작업은 그대로다.
  ledger.setContinue(user, { taskId: change.id, keepGoing: false });
  assert.deepEqual(displays(ledger, requestId)[1], ["must_stop", null]);
  assert.deepEqual(displays(ledger, requestId)[4], ["actionable", me]);
  // 끝난 작업을 되돌리면, 끝내기로 정하기 전에 더한 작업이므로 멈춰야 함이다.
  ledger.updateTask(user, { taskId: done.id, status: "todo" });
  assert.deepEqual(displays(ledger, requestId)[2], ["must_stop", null]);
  assert.equal(investigate.id, request.tasks[0]?.id);
  assert.equal(notify.id, request.tasks[4]?.id);
});

test("S13: 끝내기로 정하기 전에 더했고 계속하라는 지시가 없는 작업은 보류돼 있어도 멈춰야 함으로, 계속하라는 지시가 있는 작업과 끝내기로 정한 뒤에 더한 작업은 보류돼 있으면 보류로 나온다", (t) => {
  const { ledger, requestId } = setup(t);
  const stopped = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const kept = ledger.addTask(triage, { requestId, work: "데이터 변경", assignee: minsu });
  ledger.setEnding(user, { requestId, endingReason: "declined" });
  const later = ledger.addTask(triage, { requestId, work: "요청자에게 알리기", assignee: me });
  ledger.setContinue(user, { taskId: kept.id, keepGoing: true });
  for (const taskId of [stopped.id, kept.id, later.id]) {
    ledger.placeHold(user, { requestId, taskId });
  }

  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    request.tasks.map((task) => [task.display, task.onHold, task.turn]),
    [
      // 멈춰야 함이 보류보다 위의 줄이다. 보류로 조회되는지는 그대로 나온다.
      ["must_stop", true, null],
      ["on_hold", true, null],
      ["on_hold", true, null],
    ],
  );

  // 요청에 건 보류도 같다.
  const whole = setup(t);
  const first = whole.ledger.addTask(triage, { requestId: whole.requestId, work: "원인 조사" });
  const second = whole.ledger.addTask(triage, { requestId: whole.requestId, work: "데이터 변경" });
  whole.ledger.placeHold(user, { requestId: whole.requestId });
  whole.ledger.setEnding(user, { requestId: whole.requestId, endingReason: "declined" });
  whole.ledger.setContinue(user, { taskId: second.id, keepGoing: true });
  whole.ledger.addTask(triage, { requestId: whole.requestId, work: "요청자에게 알리기" });
  assert.deepEqual(
    whole.ledger.getRequest(whole.requestId).tasks.map((task) => task.display),
    ["must_stop", "on_hold", "on_hold"],
  );
  assert.equal(first.id, whole.ledger.getRequest(whole.requestId).tasks[0]?.id);
});

test("S13: 끝내기로 정한 요청에서 멈춰야 함은 선행 작업 취소됨, 선행 작업 대기, 대기, 진행할 수 있음보다 위의 줄이다", (t) => {
  const { ledger, requestId } = setup(t);
  const cancelled = ledger.addTask(triage, { requestId, work: "하지 않기로 한 조사" });
  ledger.cancelTask(user, { taskId: cancelled.id });
  const pending = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  ledger.addTask(triage, {
    requestId,
    work: "취소된 조사를 기다리는 일",
    dependsOn: [cancelled.id],
  });
  ledger.addTask(triage, { requestId, work: "조사를 기다리는 일", dependsOn: [pending.id] });
  ledger.addTask(triage, {
    requestId,
    work: "목록을 기다리는 일",
    status: "waiting",
    waitingFor: { party: csTeam },
  });
  assert.deepEqual(
    ledger.getRequest(requestId).tasks.map((task) => task.display),
    [null, "actionable", "predecessor_cancelled", "predecessor_pending", "waiting"],
  );

  ledger.setEnding(user, { requestId, endingReason: "withdrawn" });

  assert.deepEqual(
    ledger.getRequest(requestId).tasks.map((task) => task.display),
    [null, "must_stop", "must_stop", "must_stop", "must_stop"],
  );
});

test("S3: 비서는 계속하라는 지시를 쓸 수 없다", (t) => {
  const { ledger, requestId } = setup(t);
  const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  ledger.setEnding(user, { requestId, endingReason: "declined" });
  const before = ledger.changesSince(0).length;

  for (const keepGoing of [true, false]) {
    assert.throws(
      () => ledger.setContinue(verifier, { taskId: task.id, keepGoing }),
      rejectsWith("requires_user"),
    );
  }
  assert.equal(ledger.getRequest(requestId).tasks[0]?.display, "must_stop");
  assert.equal(ledger.changesSince(0).length, before);

  // 사용자는 창구가 어디든 걸고 풀 수 있다.
  ledger.setContinue(userViaSkill, { taskId: task.id, keepGoing: true });
  assert.equal(ledger.getRequest(requestId).tasks[0]?.display, "actionable");
  // 사용자가 건 지시를 비서가 풀 수도 없다.
  assert.throws(
    () => ledger.setContinue(triage, { taskId: task.id, keepGoing: false }),
    rejectsWith("requires_user"),
  );
  assert.equal(ledger.getRequest(requestId).tasks[0]?.display, "actionable");
});

test("계속하라는 지시는 끝내기로 정한 요청의 작업에만 걸고 풀 수 있고, 같은 값을 다시 쓰면 변경 이력이 남지 않는다", (t) => {
  const { ledger, requestId } = setup(t);
  const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });

  // 끝내기로 정하지 않은 요청의 작업에는 걸 수 없다.
  assert.throws(
    () => ledger.setContinue(user, { taskId: task.id, keepGoing: true }),
    rejectsWith("ending_required"),
  );
  assert.throws(
    () => ledger.setContinue(user, { taskId: "task-none", keepGoing: true }),
    rejectsWith("task_not_found"),
  );

  const { id: endingId } = ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
  for (const keepGoing of ["yes", 1, null, undefined]) {
    assert.throws(
      () => ledger.setContinue(user, { taskId: task.id, keepGoing: keepGoing as never }),
      rejectsWith("invalid_argument"),
    );
  }
  // 걸려 있지 않은 지시를 풀어도 바뀌는 것이 없다.
  let count = ledger.changesSince(0).length;
  ledger.setContinue(user, { taskId: task.id, keepGoing: false });
  assert.equal(ledger.changesSince(0).length, count);

  ledger.setContinue(user, { taskId: task.id, keepGoing: true, reason: "조사는 마저 한다" });
  count = ledger.changesSince(0).length;
  ledger.setContinue(user, { taskId: task.id, keepGoing: true });
  assert.equal(ledger.changesSince(0).length, count);
  const change = ledger.changesSince(0).at(-1);
  assert.deepEqual(
    [change?.action, change?.target, change?.requestId, change?.before, change?.after],
    [
      "setContinue",
      { kind: "task", id: task.id },
      requestId,
      { keepGoing: false },
      { keepGoing: true },
    ],
  );
  // 그 요청에 준 지시여서, 밝히지 않으면 이 요청에만 해당하는 것으로 조회된다.
  assert.deepEqual(
    [change?.reason, change?.appliesTo],
    ["조사는 마저 한다", { scope: "this_request", stated: false }],
  );

  // 닫힌 요청의 작업에는 걸 수 없다.
  ledger.closeRequest(user, { requestId, endingId });
  assert.throws(
    () => ledger.setContinue(user, { taskId: task.id, keepGoing: true }),
    rejectsWith("request_closed"),
  );
});

test("S18: 사용자가 거두면 멈춰야 함이던 작업이 원래 표시로 돌아가고, 채운 확인은 변경 이력에서만 조회되며, 계속하라는 지시는 지워진다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  const investigate = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const change = ledger.addTask(triage, { requestId, work: "데이터 변경", assignee: minsu });
  clock.set("10:00");
  const first = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  ledger.setContinue(user, { taskId: change.id, keepGoing: true });
  const notify = ledger.addTask(triage, { requestId, work: "요청자에게 알리기", assignee: me });
  const delivered = revisionAt("10:30");
  ledger.confirmClosure(verifier, {
    requestId,
    endingId: first.id,
    confirmation: "decision_delivered",
    evidence: [delivered],
  });
  assert.deepEqual(displays(ledger, requestId), [
    ["must_stop", null],
    ["actionable", minsu],
    ["actionable", me],
  ]);

  clock.set("11:00");
  ledger.clearEnding(user, { requestId, endingId: first.id, reason: "직접 처리하기로 했다" });

  let request = ledger.getRequest(requestId);
  assert.deepEqual([request.ending, request.closure, request.state], [null, null, "open"]);
  assert.deepEqual(displays(ledger, requestId), [
    ["actionable", minsu],
    ["actionable", minsu],
    ["actionable", me],
  ]);
  // 지운 사유와 그때까지 채운 확인은 변경 이력의 이전 값에 모두 남는다.
  const cleared = request.changes.find((entry) => entry.action === "clearEnding");
  assert.deepEqual(
    [cleared?.target, cleared?.reason, cleared?.appliesTo],
    [
      { kind: "request", id: requestId },
      "직접 처리하기로 했다",
      { scope: "this_request", stated: false },
    ],
  );
  const decided = { kind: "user_confirmation", confirmation: "user_decided" };
  assert.deepEqual(cleared?.before, {
    ending: {
      id: first.id,
      reason: "transferred",
      transferee: csTeam,
      decidedAt: stored("10:00"),
      // 정한 쓰기 순번이다. 사유의 줄을 지운 뒤에도 그 결정보다 먼저 더한 작업을 가릴 수 있다.
      decidedSeq: request.changes.find((entry) => entry.action === "setEnding")?.writeSeq,
    },
    confirmations: {
      user_decided: {
        confirmation: "user_decided",
        party: null,
        filledBy: "user",
        evidence: [decided],
        evidenceAt: null,
        filledAt: stored("10:00"),
      },
      decision_delivered: {
        confirmation: "decision_delivered",
        party: null,
        filledBy: "evidence",
        evidence: [delivered],
        evidenceAt: stored("10:30"),
        filledAt: stored("10:00"),
      },
    },
    userRevertedAt: null,
    overruledEvidence: [],
  });
  assert.deepEqual(cleared?.after, {
    ending: null,
    confirmations: { user_decided: null, decision_delivered: null },
    // 사용자가 사유를 거둔 시각과 그 결정에 달았던 근거를 적어 둔다.
    userRevertedAt: stored("11:00"),
    overruledEvidence: [decided, delivered],
  });
  // 계속하라는 지시가 지워진 것도 같은 쓰기의 변경 이력에 남는다.
  const released = request.changes.filter(
    (entry) => entry.writeSeq === cleared?.writeSeq && entry.target.kind === "task",
  );
  assert.deepEqual(
    released.map((entry) => [entry.action, entry.target.id, entry.before, entry.after]),
    [["clearEnding", change.id, { keepGoing: true }, { keepGoing: false }]],
  );

  // 다시 끝내기로 정하면 앞서 계속하라고 했던 작업과 앞서 끝내기로 정한 뒤에 더했던 작업도 멈춰야 함으로 나오고,
  // 확인은 처음부터 다시 채워야 한다.
  clock.set("12:00");
  const second = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  assert.deepEqual(displays(ledger, requestId), [
    ["must_stop", null],
    ["must_stop", null],
    ["must_stop", null],
  ]);
  request = ledger.getRequest(requestId);
  assert.deepEqual(filledOf(ledger, requestId), [["user_decided", "user"]]);
  assert.deepEqual(remainingOf(ledger, requestId), ["decision_delivered", "handover_accepted"]);
  assert.deepEqual([request.ending?.id, request.ending?.decidedAt], [second.id, stored("12:00")]);
  assert.deepEqual(
    [investigate.id, change.id, notify.id],
    request.tasks.map((task) => task.id),
  );
});

test("S14: 끝내기로 정한 요청은 진행 중이고 다음 작업 미정으로 나오지 않는다. 할 일인 작업만 있어도 진행 중으로 조회된다", (t) => {
  const standing = (ledger: Ledger, requestId: string) => {
    const request = ledger.getRequest(requestId);
    const listed = ledger.listRequests().find((candidate) => candidate.id === requestId);
    // 목록과 요청 조회가 같은 계산을 쓴다.
    assert.deepEqual(
      [listed?.state, listed?.nextTaskUndecided],
      [request.state, request.nextTaskUndecided],
    );
    return [request.state, request.nextTaskUndecided];
  };

  // 작업이 없는 요청: 접수이고 다음 작업 미정이다.
  const empty = setup(t);
  assert.deepEqual(standing(empty.ledger, empty.requestId), ["open", true]);
  const emptyEnding = empty.ledger.setEnding(user, {
    requestId: empty.requestId,
    endingReason: "withdrawn",
  });
  assert.deepEqual(standing(empty.ledger, empty.requestId), ["in_progress", false]);
  // 거두면 작업의 상태에 따라 접수로 돌아가고 다시 다음 작업 미정이다.
  empty.ledger.clearEnding(user, { requestId: empty.requestId, endingId: emptyEnding.id });
  assert.deepEqual(standing(empty.ledger, empty.requestId), ["open", true]);

  // 할 일인 작업만 있는 요청: 접수다.
  const todo = setup(t);
  const task = todo.ledger.addTask(triage, { requestId: todo.requestId, work: "원인 조사" });
  assert.deepEqual(standing(todo.ledger, todo.requestId), ["open", false]);
  todo.ledger.setEnding(user, { requestId: todo.requestId, endingReason: "declined" });
  assert.deepEqual(standing(todo.ledger, todo.requestId), ["in_progress", false]);
  // 남은 작업을 취소해 끝나지 않은 작업이 없어져도 다음 작업 미정이 아니다.
  todo.ledger.cancelTask(user, { taskId: task.id });
  assert.deepEqual(standing(todo.ledger, todo.requestId), ["in_progress", false]);
  // 상태별로 거르는 목록에서도 진행 중이다.
  assert.deepEqual(
    todo.ledger.listRequests({ state: "in_progress" }).map((request) => request.id),
    [todo.requestId],
  );
  assert.deepEqual(todo.ledger.listRequests({ state: "open" }), []);
});

test("S18: 끝내기로 정한 동안 요청자나 넘겨받는 쪽을 바꾸려 하면 거부된다", (t) => {
  const { ledger, requestId } = setup(t);
  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  const before = ledger.getRequest(requestId);

  // 요청자를 바꾸거나 비우는 쓰기는 사용자가 해도 거부된다.
  for (const actor of [user, triage]) {
    assert.throws(
      () => ledger.updateRequest(actor, { requestId, requester: minsu }),
      rejectsWith("ending_in_effect", ["requester"]),
    );
    assert.throws(
      () => ledger.updateRequest(actor, { requestId, requester: null }),
      rejectsWith("ending_in_effect", ["requester"]),
    );
  }
  // 다른 값과 함께 써도 쓰기 전체가 거부된다.
  assert.throws(
    () => ledger.updateRequest(user, { requestId, title: "새 제목", requester: minsu }),
    rejectsWith("ending_in_effect", ["requester"]),
  );
  // 넘겨받는 쪽을 바꾸려면 다시 정해야 하는데, 끝내기로 정한 요청은 다시 정할 수 없다.
  assert.throws(
    () => ledger.setEnding(user, { requestId, endingReason: "transferred", transferee: minsu }),
    rejectsWith("ending_in_effect"),
  );
  // 닫으면서 넘겨받는 쪽을 바꿀 수도 없다. 다른 주체를 적어도, 비워서 적어도 거부된다.
  for (const transferee of [minsu, null]) {
    assert.throws(
      () =>
        ledger.closeRequest(user, {
          requestId,
          endingId,
          transferee,
          confirmations: [
            { confirmation: "decision_delivered" },
            { confirmation: "handover_accepted" },
          ],
        }),
      rejectsWith("ending_in_effect", ["transferee"]),
    );
  }
  const after = ledger.getRequest(requestId);
  assert.deepEqual(
    [after.requester, after.title, after.ending, after.changes.length],
    [before.requester, before.title, before.ending, before.changes.length],
  );

  // 요청자가 아닌 값은 쓸 수 있고, 같은 요청자를 이름 표기만 다르게 쓴 것은 요청자를 바꾼 것이 아니다.
  ledger.updateRequest(user, { requestId, title: "환불 지연 대응 (이관)" });
  ledger.updateRequest(user, { requestId, requester: renamed });
  assert.deepEqual(ledger.getRequest(requestId).requester.value, renamed);

  // 사유를 거두면 요청자를 바꾸고 다시 정할 수 있다.
  ledger.clearEnding(user, { requestId, endingId });
  ledger.updateRequest(user, { requestId, requester: minsu });
  ledger.setEnding(user, { requestId, endingReason: "transferred", transferee: jiwon });
  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.requester.value, request.ending?.transferee], [minsu, jiwon]);
});

test("끝내기로 한 사유와 그때 채운 확인은 데이터 모델의 테이블에 저장되고, 거두면 줄이 지워지며 사용자가 거둔 시각과 근거가 요청에 남는다", (t) => {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const task = ledger.addTask(triage, { requestId, work: "원인 조사" });
  clock.set("10:00");
  const withdrawal = revisionAt("09:30");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });
  ledger.setContinue(user, { taskId: task.id, keepGoing: true });

  const setChange = ledger.changesSince(0).find((change) => change.action === "setEnding");
  assert.deepEqual(row("SELECT * FROM endings WHERE request_id = ?", requestId), {
    id: endingId,
    request_id: requestId,
    reason: "withdrawn",
    transferee: null,
    decided_at: stored("10:00"),
    // 정한 쓰기 순번이다. 이보다 먼저 더한 끝나지 않은 작업이 멈춰야 하는 작업이다.
    decided_seq: setChange?.writeSeq,
  });
  assert.deepEqual(row("SELECT * FROM confirmations WHERE request_id = ?", requestId), {
    request_id: requestId,
    kind: "withdrawn_by_requester",
    party_key: "",
    party: null,
    filled_by: "evidence",
    evidence: JSON.stringify([withdrawal]),
    // 채운 근거 가운데 가장 늦은 시각이다. 비서가 사유를 거둘 때 이 시각과 비교한다.
    evidence_at: stored("09:30"),
    filled_at: stored("10:00"),
  });
  assert.deepEqual(row("SELECT keep_going FROM tasks WHERE id = ?", task.id), { keep_going: 1 });
  assert.deepEqual(
    row("SELECT user_reverted_at, overruled_evidence FROM requests WHERE id = ?", requestId),
    { user_reverted_at: null, overruled_evidence: "[]" },
  );

  // 비서가 거두면 사용자가 되돌린 것이 아니므로 시각과 근거를 적지 않는다.
  ledger.clearEnding(verifier, { requestId, endingId, evidence: [revisionAt("09:45")] });
  assert.deepEqual(row("SELECT count(*) AS count FROM endings"), { count: 0 });
  assert.deepEqual(row("SELECT count(*) AS count FROM confirmations"), { count: 0 });
  assert.deepEqual(row("SELECT keep_going FROM tasks WHERE id = ?", task.id), { keep_going: 0 });
  assert.deepEqual(
    row("SELECT user_reverted_at, overruled_evidence FROM requests WHERE id = ?", requestId),
    { user_reverted_at: null, overruled_evidence: "[]" },
  );

  // 사용자가 거두면 거둔 시각과 그 결정에 달았던 근거 참조를 적는다. 되돌릴 때마다 더한다.
  const second = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });
  clock.set("11:00");
  ledger.clearEnding(user, { requestId, endingId: second.id });
  assert.deepEqual(
    row("SELECT user_reverted_at, overruled_evidence FROM requests WHERE id = ?", requestId),
    { user_reverted_at: stored("11:00"), overruled_evidence: JSON.stringify([withdrawal]) },
  );
  const direct = ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
  clock.set("12:00");
  ledger.clearEnding(user, { requestId, endingId: direct.id });
  assert.deepEqual(
    row("SELECT user_reverted_at, overruled_evidence FROM requests WHERE id = ?", requestId),
    {
      user_reverted_at: stored("12:00"),
      overruled_evidence: JSON.stringify([
        withdrawal,
        { kind: "user_confirmation", confirmation: "withdrawn_by_requester" },
      ]),
    },
  );
});

test("끝내기로 정한 쓰기는 변경 이력에 사유와 채운 확인, 근거와 함께 남고, 적용 범위는 이 요청에만 해당하는 것으로 조회된다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  clock.set("10:00");
  const withdrawal = revisionAt("09:30");

  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
    reason: "요청자가 철회했다",
  });

  const change = ledger.getRequest(requestId).changes.at(-1);
  assert.deepEqual(
    {
      action: change?.action,
      actor: change?.actor,
      target: change?.target,
      before: change?.before,
      after: change?.after,
      evidence: change?.evidence,
      reason: change?.reason,
      appliesTo: change?.appliesTo,
    },
    {
      action: "setEnding",
      actor: verifier,
      // 끝내기로 한 사유와 확인의 대상은 요청이다.
      target: { kind: "request", id: requestId },
      before: { ending: null, confirmations: { withdrawn_by_requester: null } },
      after: {
        ending: {
          id: endingId,
          reason: "withdrawn",
          transferee: null,
          decidedAt: stored("10:00"),
          decidedSeq: change?.writeSeq,
        },
        confirmations: {
          withdrawn_by_requester: {
            confirmation: "withdrawn_by_requester",
            party: null,
            filledBy: "evidence",
            evidence: [withdrawal],
            evidenceAt: stored("09:30"),
            filledAt: stored("10:00"),
          },
        },
      },
      evidence: [withdrawal],
      reason: "요청자가 철회했다",
      appliesTo: null,
    },
  );
  // 근거로 단 판본은 요청에 연결하지 않았어도 요청 조회에 내용과 함께 나온다.
  assert.deepEqual(
    ledger.getRequest(requestId).evidenceRevisions.map((revision) => revision.id),
    [withdrawal.revisionId],
  );

  // 사용자의 쓰기는 밝히지 않으면 이 요청에만 해당하는 것으로, 밝히면 밝힌 값으로 조회된다.
  const other = setup(t);
  other.ledger.setEnding(user, { requestId: other.requestId, endingReason: "declined" });
  assert.deepEqual(other.ledger.changesSince(0).at(-1)?.appliesTo, {
    scope: "this_request",
    stated: false,
  });
  const stated = setup(t);
  stated.ledger.setEnding(user, {
    requestId: stated.requestId,
    endingReason: "declined",
    appliesTo: "similar_future",
  });
  assert.deepEqual(stated.ledger.changesSince(0).at(-1)?.appliesTo, {
    scope: "similar_future",
    stated: true,
  });
  // 직접 확인한 것은 어느 확인인지와 함께 사용자 확인으로 남는다.
  assert.deepEqual(stated.ledger.changesSince(0).at(-1)?.evidence, [
    { kind: "user_confirmation", confirmation: "user_decided" },
  ]);
});

test("S31: 직접 맡긴 말은 철회의 확인이나 사유를 거두는 근거로 달 수 없다", (t) => {
  const { ledger, requestId, revisionAt } = setup(t);
  // 원본 시각이 아무리 늦어도 근거가 되지 않는다.
  const said = conversationRevision(ledger, "23:00");

  for (const actor of [user, verifier]) {
    assert.throws(
      () => ledger.setEnding(actor, { requestId, endingReason: "withdrawn", evidence: [said] }),
      rejectsWith("evidence_not_allowed"),
    );
    // 다른 판본과 함께 달아도 거부된다.
    assert.throws(
      () =>
        ledger.setEnding(actor, {
          requestId,
          endingReason: "withdrawn",
          evidence: [revisionAt("10:00"), said],
        }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.equal(ledger.getRequest(requestId).ending, null);

  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("10:00")],
  });
  for (const actor of [user, verifier]) {
    assert.throws(
      () => ledger.clearEnding(actor, { requestId, endingId, evidence: [said] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.equal(ledger.getRequest(requestId).ending?.id, endingId);
});

test("S24: 비서는 사용자 확인이나 답을 근거로 달아 끝내기로 정하거나 거둘 수 없다", (t) => {
  const { ledger, requestId, revisionAt } = setup(t);
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "철회했나요?",
  });
  ledger.resolveOpenItem(user, { openItemId: item.id, answer: "철회했다" });
  const words: EvidenceInput[] = [
    { kind: "user_confirmation" },
    { kind: "answer", openItemId: item.id },
  ];

  for (const word of words) {
    assert.throws(
      () => ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence: [word] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("10:00")],
  });
  for (const word of words) {
    assert.throws(
      () => ledger.clearEnding(verifier, { requestId, endingId, evidence: [word] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  // 보고 근거는 맡긴 일을 다루는 단계에서 더한다. 지금은 받지 않는다.
  assert.throws(
    () =>
      ledger.clearEnding(verifier, {
        requestId,
        endingId,
        evidence: [{ kind: "artifact", artifactId: "artifact-1" } as never],
      }),
    rejectsWith("invalid_argument"),
  );
  assert.equal(ledger.getRequest(requestId).ending?.id, endingId);
});

test("없는 요청과 틀린 인자로는 끝내기로 정하거나 거둘 수 없다", (t) => {
  const { ledger, requestId } = setup(t);

  assert.throws(
    () => ledger.setEnding(user, { requestId: "request-none", endingReason: "withdrawn" }),
    rejectsWith("request_not_found"),
  );
  assert.throws(
    () => ledger.clearEnding(user, { requestId: "request-none", endingId: "ending-1" }),
    rejectsWith("request_not_found"),
  );
  for (const input of [
    { requestId },
    { requestId, endingReason: "expired" },
    { requestId, endingReason: "withdrawn", closedReason: "withdrawn" },
    { requestId, endingReason: "transferred", transferee: "CS팀" },
    { requestId, endingReason: "withdrawn", evidence: "판본" },
  ]) {
    assert.throws(
      () => ledger.setEnding(user, input as never),
      (error) => rejectsWith("invalid_argument")(error) || rejectsWith("invalid_party")(error),
      JSON.stringify(input),
    );
  }
  for (const input of [
    { requestId, endingId: "" },
    { requestId, endingId: 3 },
  ]) {
    assert.throws(
      () => ledger.clearEnding(user, input as never),
      rejectsWith("invalid_argument"),
      JSON.stringify(input),
    );
  }
  assert.equal(ledger.getRequest(requestId).ending, null);
});

test("S18: 거두거나 닫을 때 지운 사유의 이전 값에 정한 쓰기 순번이 남는다. 답하면서 정한 결정은 그 변경 건의 순번이 아니라 쓰기 순번이다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const create = () =>
    ledger.createRequest(triage, { decided: { title: "환불 지연 대응", requester: jiwon } }).id;
  /** 답하면서 맡지 않기로 정한다. 답이 그 쓰기의 첫 건이라, 정하기의 변경 건은 쓰기 순번보다 뒤의 순번을 받는다. */
  const decideByAnswer = (requestId: string) => {
    const item = ledger.raiseOpenItem(triage, {
      requestId,
      kind: "question",
      content: "맡을까요?",
    });
    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "맡지 않는다",
      changes: [{ action: "setEnding", input: { requestId, endingReason: "declined" } }],
    });
    const set = ledger.changesSince(0).findLast((change) => change.action === "setEnding");
    assert.ok(set);
    assert.equal(set.seq, set.writeSeq + 1);
    const endingId = ledger.getRequest(requestId).ending?.id as string;
    // 저장된 순번은 쓰기 순번이다. 정하기의 변경 건에도 그 값이 남는다.
    assert.deepEqual(row("SELECT decided_seq FROM endings WHERE id = ?", endingId), {
      decided_seq: set.writeSeq,
    });
    assert.equal((set.after as { ending: { decidedSeq: number } }).ending.decidedSeq, set.writeSeq);
    return { endingId, decidedSeq: set.writeSeq };
  };
  const removedEnding = (action: string) => {
    const change = ledger
      .changesSince(0)
      .findLast((one) => one.action === action && one.target.kind === "request");
    assert.ok(change);
    assert.deepEqual((change.after as { ending: unknown }).ending, null);
    return (change.before as { ending: { id: string; decidedSeq: number } }).ending;
  };

  // 사유를 거둔다.
  const cleared = create();
  const first = decideByAnswer(cleared);
  ledger.clearEnding(user, { requestId: cleared, endingId: first.endingId });
  assert.deepEqual(
    [removedEnding("clearEnding").id, removedEnding("clearEnding").decidedSeq],
    [first.endingId, first.decidedSeq],
  );

  // closeRequest로 닫는다.
  const closed = create();
  const second = decideByAnswer(closed);
  ledger.closeRequest(user, {
    requestId: closed,
    endingId: second.endingId,
    confirmations: [{ confirmation: "decision_delivered" }],
  });
  assert.deepEqual(
    [removedEnding("closeRequest").id, removedEnding("closeRequest").decidedSeq],
    [second.endingId, second.decidedSeq],
  );

  // 마지막 확인을 채워 닫는다.
  const confirmed = create();
  const third = decideByAnswer(confirmed);
  ledger.confirmClosure(user, {
    requestId: confirmed,
    endingId: third.endingId,
    confirmation: "decision_delivered",
  });
  assert.deepEqual(
    [removedEnding("confirmClosure").id, removedEnding("confirmClosure").decidedSeq],
    [third.endingId, third.decidedSeq],
  );
  assert.deepEqual(row("SELECT count(*) AS count FROM endings"), { count: 0 });
});

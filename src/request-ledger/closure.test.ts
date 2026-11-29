// 작업 15(닫기와 확인 채우기)의 완료 조건을 확인한다.
// S17(보고 근거를 뺀 부분), S18의 확인 채우기와 닫기, S19의 철회 닫기, S24의 닫힘의 확인, S31의 닫힘의 근거.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { NEEDED_CONFIRMATIONS } from "./confirmation.ts";
import type {
  CloseRequestInput,
  ConfirmationInput,
  ConfirmClosureInput,
  EvidenceView,
  FollowUpWrite,
  Ledger,
  LedgerErrorCode,
} from "./index.ts";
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
import type { Actor, EvidenceInput, EvidenceRef, Party } from "./types.ts";

type Kit = {
  ledger: Ledger;
  clock: TestClock;
  requestId: string;
  /** 그 원본 시각의 판본을 새 기록으로 더하고 근거로 달 수 있는 참조를 돌려준다. */
  revisionAt(hhmm: string): RevisionRef;
};

type SetupOptions = {
  /** 결과를 알릴 사람들. 없으면 알릴 사람이 없는 요청이다. */
  notify?: readonly Party[];
  /** 요청자. 없으면 김지원이고, null이면 비워 둔다. */
  requester?: Party | null;
  /** 미정으로 등록한다. */
  undecided?: boolean;
};

function setup(t: TestContext, options: SetupOptions = {}): Kit {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "환불 지연 대응",
      ...(options.requester === null ? {} : { requester: options.requester ?? jiwon }),
      promise: { work: "원인을 찾아 회신한다", notify: options.notify ?? [] },
    },
    ...(options.undecided ? { undecided: true } : {}),
  });
  return { ledger, clock, requestId, revisionAt: revisionMaker(ledger) };
}

/** 주체를 테스트에서 알아보기 쉬운 이름으로 적는다. */
function nameOf(party: Party | null): string | null {
  return party === null ? null : party.kind === "user" ? "사용자" : party.name;
}

/** 닫힘의 이유와, 채워진 확인마다 어느 확인인지(사람마다 채우는 확인이면 그 사람)와 채운 방식. */
function closureOf(ledger: Ledger, requestId: string): [string, [string, string][]] | null {
  const closure = ledger.getRequest(requestId).closure;
  return closure === null
    ? null
    : [
        closure.reason,
        closure.confirmations.map((filled) => [
          filled.party === null
            ? filled.confirmation
            : `${filled.confirmation}:${nameOf(filled.party)}`,
          filled.filledBy,
        ]),
      ];
}

function endingOf(
  ledger: Ledger,
  requestId: string,
): { id: string; reason: string; filled: [string, string][]; remaining: string[] } | null {
  const ending = ledger.getRequest(requestId).ending;
  return ending === null
    ? null
    : {
        id: ending.id,
        reason: ending.reason,
        filled: ending.filled.map((filled) => [filled.confirmation, filled.filledBy]),
        remaining: ending.remaining.map((slot) => slot.confirmation),
      };
}

/** 이관으로 끝내기로 정한다. 남은 확인은 전달과 인수 둘이다. */
function transferring({ ledger, requestId }: Kit): string {
  return ledger.setEnding(user, { requestId, endingReason: "transferred", transferee: csTeam }).id;
}

/** 거부된 쓰기가 아무것도 바꾸지 않았는지 보는 데 쓰는, 요청의 닫기에 관한 모습. */
function closingState(ledger: Ledger, requestId: string): unknown {
  const request = ledger.getRequest(requestId);
  return {
    state: request.state,
    ending: request.ending,
    closure: request.closure,
    displays: request.tasks.map((task) => task.display),
    changes: request.changes.length,
  };
}

test("닫기 표의 닫힌 이유마다 필요한 확인이 스펙의 표와 같다", () => {
  assert.deepEqual(NEEDED_CONFIRMATIONS, {
    // 약속한 일이 이루어졌다. 결과를 알릴 사람이 있으면 사람마다 결과가 전달됐다.
    completed: ["outcome_achieved", "result_delivered"],
    // 사용자가 요청이 아니라고 정했다.
    not_a_request: ["user_decided"],
    // 요청자가 철회했다.
    withdrawn: ["withdrawn_by_requester"],
    // 사용자가 맡지 않기로 정했다. 그 결정이 요청자에게 전달됐다.
    declined: ["user_decided", "decision_delivered"],
    // 사용자가 넘겨받는 쪽을 정해 넘기기로 했다. 그 결정이 요청자에게 전달됐다. 넘겨받는 쪽이 인수했다.
    transferred: ["user_decided", "decision_delivered", "handover_accepted"],
  });
});

test("S17: 닫힌 이유마다 필요한 확인을 모두 채우면 닫히고, 하나라도 빠지면 거부되어 아무것도 저장되지 않는다", (t) => {
  type Case = {
    reason: string;
    options?: SetupOptions;
    /** 닫는 쪽이 내야 하는 확인들. 사람마다 채우는 확인은 사람과 함께 적는다. */
    supplied: ConfirmationInput[];
    /** 그 확인들을 내어 닫는다. */
    close: (kit: Kit, confirmations: ConfirmationInput[]) => void;
    /** 모두 채워 닫혔을 때 조회되는 확인들. */
    closed: [string, string][];
  };
  const cases: Case[] = [
    {
      reason: "completed",
      options: { notify: [jiwon, minsu] },
      supplied: [
        { confirmation: "outcome_achieved" },
        { confirmation: "result_delivered", party: jiwon },
        { confirmation: "result_delivered", party: minsu },
      ],
      // 비서는 모든 확인을 판본으로 채워 닫는다.
      close: ({ ledger, requestId, revisionAt }, confirmations) =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: confirmations.map((one) => ({ ...one, evidence: [revisionAt("08:00")] })),
        }),
      closed: [
        ["outcome_achieved", "evidence"],
        ["result_delivered:김지원", "evidence"],
        ["result_delivered:박민수", "evidence"],
      ],
    },
    {
      // 알릴 사람이 없으면 약속한 일이 이루어졌다는 확인 하나다.
      reason: "completed",
      supplied: [{ confirmation: "outcome_achieved" }],
      close: ({ ledger, requestId, revisionAt }, confirmations) =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: confirmations.map((one) => ({ ...one, evidence: [revisionAt("08:00")] })),
        }),
      closed: [["outcome_achieved", "evidence"]],
    },
    {
      // "정했다"는 확인은 사용자의 쓰기 자체가 그 결정이므로 따로 내지 않는다.
      reason: "not_a_request",
      options: { undecided: true },
      supplied: [],
      close: ({ ledger, requestId }, confirmations) =>
        ledger.closeRequest(user, { requestId, closedReason: "not_a_request", confirmations }),
      closed: [["user_decided", "user"]],
    },
    {
      reason: "declined",
      supplied: [{ confirmation: "decision_delivered" }],
      close: ({ ledger, requestId }, confirmations) =>
        ledger.closeRequest(user, { requestId, closedReason: "declined", confirmations }),
      closed: [
        ["user_decided", "user"],
        ["decision_delivered", "user"],
      ],
    },
    {
      reason: "transferred",
      supplied: [{ confirmation: "decision_delivered" }, { confirmation: "handover_accepted" }],
      close: ({ ledger, requestId }, confirmations) =>
        ledger.closeRequest(user, {
          requestId,
          closedReason: "transferred",
          transferee: csTeam,
          confirmations,
        }),
      closed: [
        ["user_decided", "user"],
        ["decision_delivered", "user"],
        ["handover_accepted", "user"],
      ],
    },
    {
      // 철회는 끝내기로 정할 때 철회 확인이 채워지고, 남은 확인이 없어 확인 없이 닫는다.
      reason: "withdrawn",
      supplied: [],
      close: ({ ledger, requestId, revisionAt }, confirmations) => {
        const { id: endingId } = ledger.setEnding(verifier, {
          requestId,
          endingReason: "withdrawn",
          evidence: [revisionAt("08:00")],
        });
        ledger.closeRequest(verifier, { requestId, endingId, confirmations });
      },
      closed: [["withdrawn_by_requester", "evidence"]],
    },
  ];

  for (const { reason, options, supplied, close, closed } of cases) {
    // 받아들이는 경우: 필요한 확인을 모두 냈다.
    const kit = setup(t, options);
    close(kit, supplied);
    assert.deepEqual(closureOf(kit.ledger, kit.requestId), [reason, closed], reason);
    assert.equal(kit.ledger.getRequest(kit.requestId).state, "done", reason);

    // 거부하는 경우: 내야 하는 확인을 하나씩 뺐다.
    for (const omitted of supplied) {
      const label = `${reason}, ${omitted.confirmation} ${nameOf(omitted.party ?? null) ?? ""} 빠짐`;
      const lacking = setup(t, options);
      const before = closingState(lacking.ledger, lacking.requestId);
      assert.throws(
        () =>
          close(
            lacking,
            supplied.filter((one) => one !== omitted),
          ),
        rejectsWith("confirmation_missing"),
        label,
      );
      assert.deepEqual(closingState(lacking.ledger, lacking.requestId), before, label);
    }
  }
});

test("S17, S19: 닫기 표의 closeRequest, 끝내기로 정하지 않은 열린 요청: 주체와 이유마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    actor: Actor;
    options?: SetupOptions;
    input: (kit: Kit) => Omit<CloseRequestInput, "requestId">;
    /** 받아들이면 닫힌 이유와 채워진 확인, 거부하면 오류의 코드. */
    expected: [string, [string, string][]] | LedgerErrorCode;
  };
  const cases: Case[] = [
    // 사용자: 철회를 뺀 어느 이유로든 닫는다.
    {
      name: "사용자가 끝났다고 직접 표시한다",
      actor: user,
      input: () => ({ closedReason: "completed" }),
      expected: ["completed", [["outcome_achieved", "user"]]],
    },
    {
      name: "사용자가 판본을 내어 완료로 닫는다",
      actor: userViaSkill,
      input: ({ revisionAt }) => ({
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [revisionAt("08:00")] }],
      }),
      expected: ["completed", [["outcome_achieved", "evidence"]]],
    },
    {
      name: "사용자가 미정인 요청을 요청 아님으로 닫는다",
      actor: user,
      options: { undecided: true },
      input: () => ({ closedReason: "not_a_request" }),
      expected: ["not_a_request", [["user_decided", "user"]]],
    },
    {
      name: "사용자가 미정이 아닌 요청을 요청 아님으로 닫으려 한다 (S19)",
      actor: user,
      input: () => ({ closedReason: "not_a_request" }),
      expected: "not_a_request_requires_undecided",
    },
    {
      name: "사용자가 맡지 않기로 정하고 전달을 판본으로 채워 닫는다",
      actor: user,
      input: ({ revisionAt }) => ({
        closedReason: "declined",
        confirmations: [{ confirmation: "decision_delivered", evidence: [revisionAt("08:00")] }],
      }),
      expected: [
        "declined",
        [
          ["user_decided", "user"],
          ["decision_delivered", "evidence"],
        ],
      ],
    },
    {
      name: "사용자가 넘기기로 정하고 전달과 인수를 채워 닫는다",
      actor: user,
      input: ({ revisionAt }) => ({
        closedReason: "transferred",
        transferee: csTeam,
        confirmations: [
          { confirmation: "decision_delivered", evidence: [revisionAt("08:00")] },
          { confirmation: "handover_accepted" },
        ],
      }),
      expected: [
        "transferred",
        [
          ["user_decided", "user"],
          ["decision_delivered", "evidence"],
          ["handover_accepted", "user"],
        ],
      ],
    },
    {
      name: "사용자가 철회로 한 번에 닫으려 한다 (S17)",
      actor: user,
      input: () => ({ closedReason: "withdrawn" }),
      expected: "withdrawal_requires_ending",
    },
    {
      name: "사용자가 넘겨받는 쪽 없이 이관으로 닫으려 한다",
      actor: user,
      input: () => ({
        closedReason: "transferred",
        confirmations: [
          { confirmation: "decision_delivered" },
          { confirmation: "handover_accepted" },
        ],
      }),
      expected: "invalid_argument",
    },
    // 비서: 완료로만, 모든 확인을 판본으로 채워 닫는다.
    {
      name: "비서가 모든 확인을 판본으로 채워 완료로 닫는다",
      actor: verifier,
      options: { notify: [jiwon] },
      input: ({ revisionAt }) => ({
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved", evidence: [revisionAt("08:00")] },
          { confirmation: "result_delivered", party: jiwon, evidence: [revisionAt("08:30")] },
        ],
      }),
      expected: [
        "completed",
        [
          ["outcome_achieved", "evidence"],
          ["result_delivered:김지원", "evidence"],
        ],
      ],
    },
    {
      name: "비서가 확인을 내지 않고 완료로 닫으려 한다",
      actor: verifier,
      input: () => ({ closedReason: "completed" }),
      expected: "confirmation_missing",
    },
    {
      name: "비서가 근거 없이 확인을 채워 완료로 닫으려 한다 (S17)",
      actor: verifier,
      input: () => ({
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved" }],
      }),
      expected: "evidence_required",
    },
    {
      name: "비서가 한 확인만 판본으로 채우고 다른 확인은 근거 없이 낸다",
      actor: verifier,
      options: { notify: [jiwon] },
      input: ({ revisionAt }) => ({
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved", evidence: [revisionAt("08:00")] },
          { confirmation: "result_delivered", party: jiwon },
        ],
      }),
      expected: "evidence_required",
    },
    {
      name: "비서가 요청 아님으로 닫으려 한다",
      actor: verifier,
      options: { undecided: true },
      input: () => ({ closedReason: "not_a_request" }),
      expected: "requires_user",
    },
    {
      name: "비서가 맡지 않음으로 닫으려 한다",
      actor: verifier,
      input: ({ revisionAt }) => ({
        closedReason: "declined",
        confirmations: [{ confirmation: "decision_delivered", evidence: [revisionAt("08:00")] }],
      }),
      expected: "requires_user",
    },
    {
      name: "비서가 이관으로 닫으려 한다",
      actor: verifier,
      input: ({ revisionAt }) => ({
        closedReason: "transferred",
        transferee: csTeam,
        confirmations: [
          { confirmation: "decision_delivered", evidence: [revisionAt("08:00")] },
          { confirmation: "handover_accepted", evidence: [revisionAt("08:30")] },
        ],
      }),
      expected: "requires_user",
    },
    {
      name: "비서가 철회로 한 번에 닫으려 한다",
      actor: verifier,
      input: ({ revisionAt }) => ({ closedReason: "withdrawn", evidence: [revisionAt("08:00")] }),
      expected: "withdrawal_requires_ending",
    },
    // 그 이유에 필요하지 않은 확인, 같은 확인 두 번, 이유 없는 닫기.
    {
      name: "완료에 필요하지 않은 확인을 낸다",
      actor: user,
      input: () => ({
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved" },
          { confirmation: "handover_accepted" },
        ],
      }),
      expected: "confirmation_not_needed",
    },
    {
      name: "결과를 알릴 사람이 아닌 사람에게 전달됐다는 확인을 낸다",
      actor: user,
      options: { notify: [jiwon] },
      input: () => ({
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved" },
          { confirmation: "result_delivered", party: jiwon },
          { confirmation: "result_delivered", party: minsu },
        ],
      }),
      expected: "confirmation_not_needed",
    },
    {
      name: "같은 확인을 두 번 낸다",
      actor: user,
      input: () => ({
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved" }, { confirmation: "outcome_achieved" }],
      }),
      expected: "invalid_argument",
    },
    {
      name: "닫힌 이유를 적지 않는다",
      actor: user,
      input: () => ({}),
      expected: "invalid_argument",
    },
    // 식별자를 붙인 닫기는 끝내기로 정하지 않은 요청에서는 거부하고, 한 번에 닫는 쓰기로 보지 않는다.
    {
      name: "사용자가 끝내기로 정하지 않은 요청에 결정의 식별자를 붙여 닫으려 한다",
      actor: user,
      input: () => ({ closedReason: "completed", endingId: "ending-none" }),
      expected: "ending_not_current",
    },
    {
      name: "비서가 끝내기로 정하지 않은 요청에 결정의 식별자를 붙여 닫으려 한다",
      actor: verifier,
      input: ({ revisionAt }) => ({
        endingId: "ending-none",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [revisionAt("08:00")] }],
      }),
      expected: "ending_not_current",
    },
  ];

  for (const { name, actor, options, input, expected } of cases) {
    const kit = setup(t, options);
    const { ledger, requestId } = kit;
    const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
    const before = closingState(ledger, requestId);
    const attempt = () => ledger.closeRequest(actor, { requestId, ...input(kit) });
    if (typeof expected === "string") {
      assert.throws(attempt, rejectsWith(expected), name);
      assert.deepEqual(closingState(ledger, requestId), before, name);
      continue;
    }
    attempt();
    assert.deepEqual(closureOf(ledger, requestId), expected, name);
    const request = ledger.getRequest(requestId);
    assert.deepEqual([request.state, request.ending], ["done", null], name);
    // 닫아도 작업은 바뀌지 않는다. 끝나지 않은 작업은 닫힌 요청의 남은 작업으로 나온다.
    assert.deepEqual(
      request.tasks.map((one) => [one.id, one.status, one.display, one.turn]),
      [[task.id, "todo", "closed_remaining", null]],
      name,
    );
  }
});

test("S18, S19: 닫기 표의 closeRequest, 끝내기로 정한 요청: 주체마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    /** 끝내기로 정하고 그 결정의 식별자를 돌려준다. */
    arrange: (kit: Kit) => string;
    actor: Actor;
    input: (kit: Kit, endingId: string) => Omit<CloseRequestInput, "requestId">;
    expected: [string, [string, string][]] | LedgerErrorCode;
  };
  const withdrawn = ({ ledger, requestId, revisionAt }: Kit) =>
    ledger.setEnding(verifier, {
      requestId,
      endingReason: "withdrawn",
      evidence: [revisionAt("08:00")],
    }).id;
  const withdrawnDirectly = ({ ledger, requestId }: Kit) =>
    ledger.setEnding(user, { requestId, endingReason: "withdrawn" }).id;
  const declined = ({ ledger, requestId }: Kit) =>
    ledger.setEnding(user, { requestId, endingReason: "declined" }).id;
  const both: ConfirmationInput[] = [
    { confirmation: "decision_delivered" },
    { confirmation: "handover_accepted" },
  ];
  const cases: Case[] = [
    // 사용자: 남은 확인을 모두 받아 그 사유로 닫는다. 철회는 확인 없이 닫는다.
    {
      name: "사용자가 철회로 정한 요청을 확인 없이 닫는다",
      arrange: withdrawn,
      actor: user,
      input: (_kit, endingId) => ({ endingId }),
      expected: ["withdrawn", [["withdrawn_by_requester", "evidence"]]],
    },
    {
      name: "사용자가 이관의 남은 확인 둘을 직접 확인해 닫는다",
      arrange: transferring,
      actor: user,
      input: (_kit, endingId) => ({ endingId, confirmations: both }),
      expected: [
        "transferred",
        [
          ["user_decided", "user"],
          ["decision_delivered", "user"],
          ["handover_accepted", "user"],
        ],
      ],
    },
    {
      name: "사용자가 사유를 함께 적어 닫는다. 그 사유와 같아야 한다",
      arrange: declined,
      actor: user,
      input: (_kit, endingId) => ({
        endingId,
        closedReason: "declined",
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
      expected: [
        "declined",
        [
          ["user_decided", "user"],
          ["decision_delivered", "user"],
        ],
      ],
    },
    // 비서: 남은 확인을 판본으로 채워 닫는다. 철회는 확인 없이 닫는다.
    {
      name: "비서가 철회로 정한 요청을 판본을 더 달지 않고 닫는다 (S19)",
      arrange: withdrawn,
      actor: verifier,
      input: (_kit, endingId) => ({ endingId }),
      expected: ["withdrawn", [["withdrawn_by_requester", "evidence"]]],
    },
    {
      name: "사용자가 직접 확인해 정한 철회도 비서가 확인 없이 닫는다",
      arrange: withdrawnDirectly,
      actor: verifier,
      input: (_kit, endingId) => ({ endingId }),
      expected: ["withdrawn", [["withdrawn_by_requester", "user"]]],
    },
    {
      name: "비서가 이관의 남은 확인 둘을 판본으로 채워 닫는다",
      arrange: transferring,
      actor: verifier,
      input: ({ revisionAt }, endingId) => ({
        endingId,
        confirmations: [
          { confirmation: "decision_delivered", evidence: [revisionAt("08:00")] },
          { confirmation: "handover_accepted", evidence: [revisionAt("08:30")] },
        ],
      }),
      expected: [
        "transferred",
        [
          ["user_decided", "user"],
          ["decision_delivered", "evidence"],
          ["handover_accepted", "evidence"],
        ],
      ],
    },
    {
      name: "비서가 남은 확인을 근거 없이 내어 닫으려 한다",
      arrange: transferring,
      actor: verifier,
      input: (_kit, endingId) => ({ endingId, confirmations: both }),
      expected: "evidence_required",
    },
    {
      name: "비서가 맡지 않음의 남은 확인을 내지 않고 닫으려 한다",
      arrange: declined,
      actor: verifier,
      input: (_kit, endingId) => ({ endingId }),
      expected: "confirmation_missing",
    },
    // 하나라도 빠지면 거부한다.
    {
      name: "사용자가 남은 확인 둘 가운데 하나만 내어 닫으려 한다",
      arrange: transferring,
      actor: user,
      input: (_kit, endingId) => ({
        endingId,
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
      expected: "confirmation_missing",
    },
    {
      name: "철회로 정한 요청에 남지 않은 확인을 내어 닫으려 한다",
      arrange: withdrawn,
      actor: user,
      input: (_kit, endingId) => ({
        endingId,
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
      expected: "confirmation_not_needed",
    },
    {
      name: '이미 채운 "정했다"는 확인을 다시 내어 닫으려 한다',
      arrange: declined,
      actor: user,
      input: (_kit, endingId) => ({
        endingId,
        confirmations: [{ confirmation: "user_decided" }, { confirmation: "decision_delivered" }],
      }),
      expected: "confirmation_not_needed",
    },
    // 끝내기로 정한 요청은 그 사유로만, 그 결정을 가리켜 닫는다.
    {
      name: "사용자가 이관으로 정한 요청을 완료로 닫으려 한다 (S18)",
      arrange: transferring,
      actor: user,
      input: () => ({ closedReason: "completed" }),
      expected: "ending_in_effect",
    },
    {
      name: "사용자가 결정을 가리키면서 다른 이유로 닫으려 한다",
      arrange: transferring,
      actor: user,
      input: (_kit, endingId) => ({ endingId, closedReason: "completed" }),
      expected: "ending_in_effect",
    },
    {
      name: "사용자가 결정을 가리키지 않고 같은 사유로 닫으려 한다",
      arrange: declined,
      actor: user,
      input: () => ({
        closedReason: "declined",
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
      expected: "ending_in_effect",
    },
    {
      name: "비서가 끝내기로 정한 요청을 완료로 닫으려 한다",
      arrange: withdrawn,
      actor: verifier,
      input: ({ revisionAt }) => ({
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [revisionAt("08:00")] }],
      }),
      expected: "ending_in_effect",
    },
    {
      name: "지금의 결정이 아닌 식별자를 가리켜 닫으려 한다",
      arrange: withdrawn,
      actor: user,
      input: () => ({ endingId: "ending-other" }),
      expected: "ending_not_current",
    },
  ];

  for (const { name, arrange, actor, input, expected } of cases) {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    const endingId = arrange(kit);
    const before = closingState(ledger, requestId);
    const attempt = () => ledger.closeRequest(actor, { requestId, ...input(kit, endingId) });
    if (typeof expected === "string") {
      assert.throws(attempt, rejectsWith(expected), name);
      // 거부된 뒤에도 사유와 이미 채운 확인은 그대로다.
      assert.deepEqual(closingState(ledger, requestId), before, name);
      continue;
    }
    attempt();
    assert.deepEqual(closureOf(ledger, requestId), expected, name);
    const request = ledger.getRequest(requestId);
    assert.deepEqual([request.state, request.ending], ["done", null], name);
  }
});

test("S17, S24: 닫기 표의 confirmClosure: 대상과 주체마다 표대로 받아들이거나 거부한다", (t) => {
  type Case = {
    name: string;
    /** 대상을 만들고, 가리킬 결정의 식별자를 돌려준다. */
    arrange: (kit: Kit) => string;
    actor: Actor;
    input: (kit: Kit) => Omit<ConfirmClosureInput, "requestId" | "endingId">;
    /** 받아들이면 그 확인을 채운 방식, 거부하면 오류의 코드. */
    expected: "evidence" | "user" | LedgerErrorCode;
  };
  const cases: Case[] = [
    // 끝내기로 정한 요청, 사용자: 판본이나 직접 확인으로 채운다.
    {
      name: "사용자가 직접 확인해 채운다",
      arrange: transferring,
      actor: user,
      input: () => ({ confirmation: "decision_delivered" }),
      expected: "user",
    },
    {
      name: "사용자가 사용자 확인 근거를 밝혀 채운다",
      arrange: transferring,
      actor: user,
      input: () => ({
        confirmation: "handover_accepted",
        evidence: [{ kind: "user_confirmation" }],
      }),
      expected: "user",
    },
    {
      name: "사용자가 판본을 내어 채운다. 채운 방식은 근거다",
      arrange: transferring,
      actor: userViaSkill,
      input: ({ revisionAt }) => ({
        confirmation: "decision_delivered",
        evidence: [revisionAt("08:00")],
      }),
      expected: "evidence",
    },
    {
      name: "사용자가 판본과 직접 확인을 함께 내면 직접 확인한 것이 든 확인이다",
      arrange: transferring,
      actor: user,
      input: ({ revisionAt }) => ({
        confirmation: "decision_delivered",
        evidence: [revisionAt("08:00"), { kind: "user_confirmation" }],
      }),
      expected: "user",
    },
    // 끝내기로 정한 요청, 비서: 판본으로 채운다.
    {
      name: "비서가 판본으로 채운다",
      arrange: transferring,
      actor: verifier,
      input: ({ revisionAt }) => ({
        confirmation: "handover_accepted",
        evidence: [revisionAt("08:00")],
      }),
      expected: "evidence",
    },
    {
      name: "비서가 근거 없이 채우려 한다 (S17)",
      arrange: transferring,
      actor: verifier,
      input: () => ({ confirmation: "decision_delivered" }),
      expected: "evidence_required",
    },
    {
      name: "비서가 사용자 확인을 근거로 채우려 한다 (S17, S24)",
      arrange: transferring,
      actor: verifier,
      input: () => ({
        confirmation: "decision_delivered",
        evidence: [{ kind: "user_confirmation" }],
      }),
      expected: "evidence_not_allowed",
    },
    {
      name: '비서가 "정했다"는 확인을 채우려 한다 (S17)',
      arrange: transferring,
      actor: verifier,
      input: ({ revisionAt }) => ({
        confirmation: "user_decided",
        evidence: [revisionAt("08:00")],
      }),
      expected: "requires_user",
    },
    // 남은 확인이 아닌 것.
    {
      name: '사용자가 이미 채워진 "정했다"는 확인을 다시 채우려 한다',
      arrange: transferring,
      actor: user,
      input: () => ({ confirmation: "user_decided" }),
      expected: "confirmation_not_needed",
    },
    {
      name: "그 사유에 필요하지 않은 확인을 채우려 한다",
      arrange: transferring,
      actor: user,
      input: () => ({ confirmation: "outcome_achieved" }),
      expected: "confirmation_not_needed",
    },
    {
      name: "맡지 않음에 인수 확인을 채우려 한다",
      arrange: ({ ledger, requestId }) =>
        ledger.setEnding(user, { requestId, endingReason: "declined" }).id,
      actor: user,
      input: () => ({ confirmation: "handover_accepted" }),
      expected: "confirmation_not_needed",
    },
    {
      name: "철회는 남은 확인이 없어 채울 것이 없다",
      arrange: ({ ledger, requestId }) =>
        ledger.setEnding(user, { requestId, endingReason: "withdrawn" }).id,
      actor: user,
      input: () => ({ confirmation: "withdrawn_by_requester" }),
      expected: "confirmation_not_needed",
    },
    {
      name: "사람을 적을 수 없는 확인에 사람을 적는다",
      arrange: transferring,
      actor: user,
      input: () => ({ confirmation: "decision_delivered", party: jiwon }),
      expected: "invalid_argument",
    },
    // 끝내기로 정하지 않은 요청과 닫힌 요청: 표에 없는 대상이다.
    {
      name: "끝내기로 정하지 않은 요청에 사용자가 confirmClosure를 부른다 (S17)",
      arrange: () => "ending-none",
      actor: user,
      input: () => ({ confirmation: "decision_delivered" }),
      expected: "ending_not_current",
    },
    {
      name: "끝내기로 정하지 않은 요청에 비서가 confirmClosure를 부른다 (S17)",
      arrange: () => "ending-none",
      actor: verifier,
      input: ({ revisionAt }) => ({
        confirmation: "outcome_achieved",
        evidence: [revisionAt("08:00")],
      }),
      expected: "ending_not_current",
    },
    {
      name: "닫힌 요청에 confirmClosure를 부른다",
      arrange: (kit) => {
        const endingId = transferring(kit);
        kit.ledger.closeRequest(user, {
          requestId: kit.requestId,
          endingId,
          confirmations: [
            { confirmation: "decision_delivered" },
            { confirmation: "handover_accepted" },
          ],
        });
        return endingId;
      },
      actor: user,
      input: () => ({ confirmation: "decision_delivered" }),
      expected: "request_closed",
    },
    {
      // 닫히기 전이라면 비서가 판본으로 채울 수 있었던 결정이다.
      name: "닫힌 요청에 비서가 판본을 달아 confirmClosure를 부른다",
      arrange: (kit) => {
        const endingId = transferring(kit);
        kit.ledger.closeRequest(verifier, {
          requestId: kit.requestId,
          endingId,
          confirmations: [
            { confirmation: "decision_delivered", evidence: [kit.revisionAt("08:00")] },
            { confirmation: "handover_accepted", evidence: [kit.revisionAt("08:10")] },
          ],
        });
        return endingId;
      },
      actor: verifier,
      input: ({ revisionAt }) => ({
        confirmation: "handover_accepted",
        evidence: [revisionAt("08:30")],
      }),
      expected: "request_closed",
    },
  ];

  for (const { name, arrange, actor, input, expected } of cases) {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    const endingId = arrange(kit);
    const before = closingState(ledger, requestId);
    const given = input(kit);
    const attempt = () => ledger.confirmClosure(actor, { requestId, endingId, ...given });
    if (expected !== "evidence" && expected !== "user") {
      assert.throws(attempt, rejectsWith(expected), name);
      assert.deepEqual(closingState(ledger, requestId), before, name);
      continue;
    }
    // 남은 확인 둘 가운데 하나를 채웠으므로 닫히지 않는다.
    assert.deepEqual(attempt(), { closed: false }, name);
    const ending = endingOf(ledger, requestId);
    assert.deepEqual(
      ending?.filled,
      [
        ["user_decided", "user"],
        [given.confirmation, expected],
      ],
      name,
    );
    assert.equal(ending?.remaining.length, 1, name);
    assert.equal(ledger.getRequest(requestId).state, "in_progress", name);
  }
});

test("표에 없는 조합: 닫힌 요청에는 닫는 데 쓰는 쓰기 가운데 다시 열기만 할 수 있다", (t) => {
  const kit = setup(t);
  const { ledger, requestId, revisionAt } = kit;
  const task = ledger.addTask(triage, { requestId, work: "원인 조사" });
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  const before = closingState(ledger, requestId);
  const evidence = [revisionAt("08:00")];

  const attempts: [string, () => unknown][] = [
    [
      "사용자의 closeRequest",
      () => ledger.closeRequest(user, { requestId, closedReason: "completed" }),
    ],
    [
      "비서의 closeRequest",
      () =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved", evidence }],
        }),
    ],
    ["식별자를 붙인 closeRequest", () => ledger.closeRequest(user, { requestId, endingId: "e" })],
    ["사용자의 setEnding", () => ledger.setEnding(user, { requestId, endingReason: "declined" })],
    [
      "비서의 setEnding",
      () => ledger.setEnding(verifier, { requestId, endingReason: "withdrawn", evidence }),
    ],
    [
      "confirmClosure",
      () =>
        ledger.confirmClosure(user, { requestId, endingId: "e", confirmation: "outcome_achieved" }),
    ],
    [
      "비서의 confirmClosure",
      () =>
        ledger.confirmClosure(verifier, {
          requestId,
          endingId: "e",
          confirmation: "outcome_achieved",
          evidence,
        }),
    ],
    ["clearEnding", () => ledger.clearEnding(user, { requestId, endingId: "e" })],
    [
      "비서의 clearEnding",
      () => ledger.clearEnding(verifier, { requestId, endingId: "e", evidence }),
    ],
    ["setContinue", () => ledger.setContinue(user, { taskId: task.id, keepGoing: true })],
  ];
  for (const [name, attempt] of attempts) {
    assert.throws(attempt, rejectsWith("request_closed"), name);
  }
  assert.deepEqual(closingState(ledger, requestId), before);
});

test("S17: 결과를 알릴 사람이 둘이면 한 사람에게 전달된 근거만으로는 닫히지 않고, 그 근거도 저장되지 않는다", (t) => {
  for (const actor of [verifier, user]) {
    const { ledger, requestId, revisionAt } = setup(t, { notify: [jiwon, minsu] });
    const achieved = revisionAt("08:00");
    const toJiwon = revisionAt("08:30");
    const before = closingState(ledger, requestId);
    const partial: ConfirmationInput[] = [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [toJiwon] },
    ];

    assert.throws(
      () =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "completed",
          confirmations: partial,
        }),
      // 빠진 확인이 오류에 나온다. 사람마다 채우는 확인은 그 사람의 주체 키와 함께다.
      rejectsWith("confirmation_missing", ['result_delivered:["person","name","박민수"]']),
    );
    assert.deepEqual(closingState(ledger, requestId), before);
    // 낸 근거도 저장되지 않아, 요청의 근거로 조회되지 않는다.
    assert.deepEqual(ledger.getRequest(requestId).evidenceRevisions, []);

    // 두 사람 모두에게 전달된 근거를 내면 닫힌다.
    ledger.closeRequest(actor, {
      requestId,
      closedReason: "completed",
      confirmations: [
        ...partial,
        { confirmation: "result_delivered", party: minsu, evidence: [revisionAt("08:40")] },
      ],
    });
    assert.deepEqual(closureOf(ledger, requestId), [
      "completed",
      [
        ["outcome_achieved", "evidence"],
        ["result_delivered:김지원", "evidence"],
        ["result_delivered:박민수", "evidence"],
      ],
    ]);
  }
});

test("S17: 전달 근거만 달고 약속한 일이 이루어졌다는 확인을 채우지 않으면 닫히지 않는다", (t) => {
  const { ledger, requestId, revisionAt } = setup(t, { notify: [jiwon] });
  ledger.completeTask(user, {
    taskId: ledger.addTask(triage, { requestId, work: "원인 조사" }).id,
  });

  // 작업이 모두 끝나도 확인 없이는 닫히지 않는다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [
          { confirmation: "result_delivered", party: jiwon, evidence: [revisionAt("08:30")] },
        ],
      }),
    rejectsWith("confirmation_missing", ["outcome_achieved"]),
  );
  assert.equal(ledger.getRequest(requestId).state, "in_progress");
});

test('S17: 비서는 "정했다"는 확인을 채울 수 없고, 근거 없이 확인을 채울 수 없으며, 채우는 확인의 근거는 판본이어야 한다', (t) => {
  const kit = setup(t, { undecided: true });
  const { ledger, requestId, revisionAt } = kit;
  const revision = revisionAt("08:00");
  const item = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "끝났나요?" });
  ledger.resolveOpenItem(user, { openItemId: item.id, answer: "끝났다" });
  const before = closingState(ledger, requestId);

  // "정했다"는 확인이 드는 이유로는 비서가 닫거나 끝내기로 정할 수 없다.
  for (const closedReason of ["not_a_request", "declined", "transferred"] as const) {
    assert.throws(
      () =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason,
          ...(closedReason === "transferred" ? { transferee: csTeam } : {}),
          evidence: [revision],
        }),
      rejectsWith("requires_user"),
      closedReason,
    );
  }
  // 완료에 "정했다"는 확인을 끼워 넣을 수도 없다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved", evidence: [revision] },
          { confirmation: "user_decided", evidence: [revision] },
        ],
      }),
    rejectsWith("confirmation_not_needed", ["user_decided"]),
  );
  // 근거가 없거나, 판본이 아닌 근거로는 채울 수 없다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved" }],
      }),
    rejectsWith("evidence_required"),
  );
  const words: EvidenceInput[] = [
    { kind: "user_confirmation" },
    { kind: "answer", openItemId: item.id },
  ];
  for (const word of words) {
    assert.throws(
      () =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved", evidence: [word] }],
        }),
      rejectsWith("evidence_not_allowed"),
    );
    // 쓰기 전체에 단 근거로도 달 수 없다.
    assert.throws(
      () =>
        ledger.closeRequest(verifier, {
          requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved", evidence: [revision] }],
          evidence: [word],
        }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  // 약속한 일이 이루어졌다는 확인에는 보고 근거를 달 수 있지만, 없는 보고 근거는 근거가 아니다.
  // 보고 근거를 다는 조건은 check.test.ts에서 확인한다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [
          {
            confirmation: "outcome_achieved",
            evidence: [{ kind: "artifact", artifactId: "artifact-1" }],
          },
        ],
      }),
    rejectsWith("evidence_not_found"),
  );
  assert.deepEqual(closingState(ledger, requestId), before);
});

test("S17: 사용자가 맡지 않기로 정하고 요청자에게 전달됐다고 직접 확인하면 한 번에 닫히고, 그 확인이 사용자 확인으로 조회된다", (t) => {
  const { ledger, clock, requestId } = setup(t);
  clock.set("10:00");

  ledger.closeRequest(user, {
    requestId,
    closedReason: "declined",
    confirmations: [{ confirmation: "decision_delivered" }],
  });

  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.state, request.ending], ["done", null]);
  const byUser = {
    party: null,
    filledBy: "user",
    filledAt: stored("10:00"),
    evidence: [{ kind: "user_confirmation" }],
  };
  assert.deepEqual(request.closure, {
    reason: "declined",
    closedAt: stored("10:00"),
    transferee: null,
    confirmations: [
      { confirmation: "user_decided", ...byUser },
      { confirmation: "decision_delivered", ...byUser },
    ],
  });
  // 변경 이력에는 직접 확인한 것이 어느 확인인지와 함께 사용자 확인으로 남는다.
  assert.deepEqual(request.changes.at(-1)?.evidence, [
    { kind: "user_confirmation", confirmation: "user_decided" },
    { kind: "user_confirmation", confirmation: "decision_delivered" },
  ]);
});

test("S17: 결과를 알릴 사람이 있는 요청도 사용자가 끝났다고 직접 표시하면 근거 없이 닫히고, 사용자가 표시한 완료로 조회된다", (t) => {
  const { ledger, requestId } = setup(t, { notify: [jiwon, minsu] });

  ledger.closeRequest(user, { requestId, closedReason: "completed" });

  // 완료의 확인을 모두 직접 확인한 것으로 채운다.
  assert.deepEqual(closureOf(ledger, requestId), [
    "completed",
    [
      ["outcome_achieved", "user"],
      ["result_delivered:김지원", "user"],
      ["result_delivered:박민수", "user"],
    ],
  ]);
  // 사람마다 채우는 확인의 사용자 확인에는 그 사람의 주체 키가 함께 남는다.
  assert.deepEqual(ledger.getRequest(requestId).changes.at(-1)?.evidence, [
    { kind: "user_confirmation", confirmation: "outcome_achieved" },
    {
      kind: "user_confirmation",
      confirmation: "result_delivered",
      partyKey: '["person","id","slack","U0000001"]',
    },
    {
      kind: "user_confirmation",
      confirmation: "result_delivered",
      partyKey: '["person","name","박민수"]',
    },
  ]);

  // 확인을 하나라도 골라 내면 직접 표시가 아니다. 필요한 확인을 모두 내야 한다.
  const listed = setup(t, { notify: [jiwon] });
  assert.throws(
    () =>
      listed.ledger.closeRequest(user, {
        requestId: listed.requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved" }],
      }),
    rejectsWith("confirmation_missing"),
  );
  // 직접 표시는 확인과 근거를 하나도 내지 않는 것이다. 빈 목록을 내거나, 확인을 적지 않고 근거만 내면 거부된다.
  const before = closingState(listed.ledger, listed.requestId);
  const notDirect: Omit<CloseRequestInput, "requestId">[] = [
    { confirmations: [] },
    { evidence: [listed.revisionAt("08:00")] },
    { evidence: [{ kind: "user_confirmation" }] },
    { confirmations: [], evidence: [listed.revisionAt("08:10")] },
  ];
  for (const input of notDirect) {
    assert.throws(
      () =>
        listed.ledger.closeRequest(user, {
          requestId: listed.requestId,
          closedReason: "completed",
          ...input,
        }),
      rejectsWith("confirmation_missing", [
        "outcome_achieved",
        'result_delivered:["person","id","slack","U0000001"]',
      ]),
      JSON.stringify(input),
    );
  }
  assert.deepEqual(closingState(listed.ledger, listed.requestId), before);
  assert.deepEqual(listed.ledger.getRequest(listed.requestId).evidenceRevisions, []);
  // 근거의 빈 목록은 근거를 내지 않은 것이다.
  listed.ledger.closeRequest(user, {
    requestId: listed.requestId,
    closedReason: "completed",
    evidence: [],
  });
  assert.deepEqual(closureOf(listed.ledger, listed.requestId), [
    "completed",
    [
      ["outcome_achieved", "user"],
      ["result_delivered:김지원", "user"],
    ],
  ]);
});

test("S17: 사용자가 넘기기로 정했다는 확인만 내고 closeRequest를 부르면 거부되고, 요청에 끝내기로 한 사유가 남지 않으며 작업의 표시도 그대로다", (t) => {
  const { ledger, requestId } = setup(t);
  ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const before = closingState(ledger, requestId);

  for (const confirmations of [undefined, [], [{ confirmation: "user_decided" }]] as const) {
    assert.throws(
      () =>
        ledger.closeRequest(user, {
          requestId,
          closedReason: "transferred",
          transferee: csTeam,
          ...(confirmations === undefined ? {} : { confirmations }),
        }),
      rejectsWith("confirmation_missing", ["decision_delivered", "handover_accepted"]),
    );
  }

  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.ending, request.closure, request.state], [null, null, "open"]);
  assert.deepEqual(
    request.tasks.map((task) => [task.display, task.turn]),
    [["actionable", minsu]],
  );
  assert.deepEqual(closingState(ledger, requestId), before);
});

test("S17: 요청자가 비어 있는 요청을 맡지 않음이나 이관으로 닫으려 하면 거부된다", (t) => {
  const { ledger, requestId } = setup(t, { requester: null });
  const before = closingState(ledger, requestId);

  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        closedReason: "declined",
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
    rejectsWith("requester_required"),
  );
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        closedReason: "transferred",
        transferee: csTeam,
        confirmations: [
          { confirmation: "decision_delivered" },
          { confirmation: "handover_accepted" },
        ],
      }),
    rejectsWith("requester_required"),
  );
  assert.deepEqual(closingState(ledger, requestId), before);
  // 완료는 요청자가 없어도 닫힌다.
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S18: 요청자 전달 확인만 먼저 판본으로 채우면 남은 확인이 인수 하나로 조회되고, 인수를 사용자 확인으로 채우면 그 쓰기에서 닫힌다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const endingId = transferring(kit);
  ledger.setContinue(user, { taskId: task.id, keepGoing: true });

  clock.set("10:00");
  const delivered = revisionAt("09:30");
  assert.deepEqual(
    ledger.confirmClosure(verifier, {
      requestId,
      endingId,
      confirmation: "decision_delivered",
      evidence: [delivered],
    }),
    { closed: false },
  );
  assert.deepEqual(endingOf(ledger, requestId), {
    id: endingId,
    reason: "transferred",
    filled: [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
    ],
    remaining: ["handover_accepted"],
  });
  assert.equal(ledger.getRequest(requestId).state, "in_progress");

  clock.set("11:00");
  assert.deepEqual(
    ledger.confirmClosure(user, { requestId, endingId, confirmation: "handover_accepted" }),
    { closed: true },
  );
  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.state, request.ending], ["done", null]);
  // 사유와 넘겨받는 쪽은 닫힘으로 옮겨지고, 채운 확인은 남는다.
  assert.deepEqual(
    [request.closure?.reason, request.closure?.transferee, request.closure?.closedAt],
    ["transferred", csTeam, stored("11:00")],
  );
  assert.deepEqual(closureOf(ledger, requestId), [
    "transferred",
    [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
      ["handover_accepted", "user"],
    ],
  ]);
  // 마지막 확인을 채운 쓰기 하나가 확인과 닫힘을 함께 남긴다.
  const last = request.changes
    .filter((change) => change.action === "confirmClosure" && change.target.kind === "request")
    .at(-1);
  assert.deepEqual(last?.before, {
    confirmations: { handover_accepted: null },
    closed: null,
    ending: {
      id: endingId,
      reason: "transferred",
      transferee: csTeam,
      decidedAt: stored("09:00"),
      decidedSeq: request.changes.find((change) => change.action === "setEnding")?.writeSeq,
    },
  });
  assert.deepEqual(last?.after, {
    confirmations: {
      handover_accepted: {
        confirmation: "handover_accepted",
        party: null,
        filledBy: "user",
        evidence: [{ kind: "user_confirmation", confirmation: "handover_accepted" }],
        evidenceAt: null,
        filledAt: stored("11:00"),
      },
    },
    closed: { reason: "transferred", at: stored("11:00"), transferee: csTeam },
    ending: null,
  });
  // 닫으면 계속하라는 지시는 지워진다. 같은 쓰기의 변경 이력에 남는다.
  assert.deepEqual(
    request.changes
      .filter((change) => change.writeSeq === last?.writeSeq && change.target.kind === "task")
      .map((change) => [change.action, change.target.id, change.before, change.after]),
    [["confirmClosure", task.id, { keepGoing: true }, { keepGoing: false }]],
  );
});

test("S18: 확인 둘이 남았을 때 closeRequest에 둘을 모두 내면 닫히고 하나만 내면 거부된다. 거부된 뒤에도 사유와 이미 채운 확인은 그대로 조회된다", (t) => {
  const kit = setup(t);
  const { ledger, requestId, revisionAt } = kit;
  const endingId = transferring(kit);
  const before = ledger.getRequest(requestId).ending;

  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        endingId,
        confirmations: [{ confirmation: "decision_delivered", evidence: [revisionAt("09:30")] }],
      }),
    rejectsWith("confirmation_missing", ["handover_accepted"]),
  );
  // 하나만 내어 거부된 뒤에도 이관의 사유와 이미 채운 확인은 그대로이고, 낸 확인은 저장되지 않는다.
  assert.deepEqual(ledger.getRequest(requestId).ending, before);
  assert.deepEqual(endingOf(ledger, requestId)?.remaining, [
    "decision_delivered",
    "handover_accepted",
  ]);

  ledger.closeRequest(verifier, {
    requestId,
    endingId,
    confirmations: [
      { confirmation: "decision_delivered", evidence: [revisionAt("09:30")] },
      { confirmation: "handover_accepted", evidence: [revisionAt("09:40")] },
    ],
  });
  assert.deepEqual(closureOf(ledger, requestId), [
    "transferred",
    [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
      ["handover_accepted", "evidence"],
    ],
  ]);
});

test("S18: 확인이 하나만 남았을 때 그 하나를 closeRequest에 내면 닫힌다", (t) => {
  const kit = setup(t);
  const { ledger, requestId, revisionAt } = kit;
  const endingId = transferring(kit);
  ledger.confirmClosure(user, { requestId, endingId, confirmation: "decision_delivered" });

  // 이미 채운 확인을 다시 내면 거부된다.
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        endingId,
        confirmations: [
          { confirmation: "decision_delivered" },
          { confirmation: "handover_accepted" },
        ],
      }),
    rejectsWith("confirmation_not_needed", ["decision_delivered"]),
  );
  ledger.closeRequest(verifier, {
    requestId,
    endingId,
    confirmations: [{ confirmation: "handover_accepted", evidence: [revisionAt("09:40")] }],
  });

  assert.deepEqual(closureOf(ledger, requestId), [
    "transferred",
    [
      ["user_decided", "user"],
      ["decision_delivered", "user"],
      ["handover_accepted", "evidence"],
    ],
  ]);
});

test("S18: 거두기 전의 결정을 가리키는 confirmClosure와 closeRequest가 늦게 들어오면 거부되고, 같은 사유와 같은 넘겨받는 쪽으로 다시 정했어도 그렇다", (t) => {
  const kit = setup(t);
  const { ledger, requestId } = kit;
  const first = transferring(kit);
  ledger.confirmClosure(user, { requestId, endingId: first, confirmation: "decision_delivered" });
  ledger.clearEnding(user, { requestId, endingId: first });
  const both: ConfirmationInput[] = [
    { confirmation: "decision_delivered" },
    { confirmation: "handover_accepted" },
  ];

  // 사유를 거둔 채로 예전 결정의 식별자를 붙인 쓰기가 들어와도 거부된다. 한 번에 닫는 쓰기로 보지 않는다.
  assert.throws(
    () => ledger.closeRequest(user, { requestId, endingId: first, confirmations: both }),
    rejectsWith("ending_not_current"),
  );
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        endingId: first,
        closedReason: "transferred",
        transferee: csTeam,
        confirmations: both,
      }),
    rejectsWith("ending_not_current"),
  );
  assert.throws(
    () =>
      ledger.confirmClosure(user, {
        requestId,
        endingId: first,
        confirmation: "handover_accepted",
      }),
    rejectsWith("ending_not_current"),
  );
  assert.deepEqual([endingOf(ledger, requestId), closureOf(ledger, requestId)], [null, null]);

  // 같은 사유와 같은 넘겨받는 쪽으로 다시 정해도 새 결정이다. 확인은 처음부터 다시 채워야 한다.
  const second = transferring(kit);
  assert.notEqual(second, first);
  assert.throws(
    () =>
      ledger.confirmClosure(user, {
        requestId,
        endingId: first,
        confirmation: "handover_accepted",
      }),
    rejectsWith("ending_not_current"),
  );
  assert.throws(
    () => ledger.closeRequest(user, { requestId, endingId: first, confirmations: both }),
    rejectsWith("ending_not_current"),
  );
  assert.deepEqual(endingOf(ledger, requestId), {
    id: second,
    reason: "transferred",
    filled: [["user_decided", "user"]],
    remaining: ["decision_delivered", "handover_accepted"],
  });
  // 식별자를 적지 않은 confirmClosure는 형태가 틀린 인자다.
  assert.throws(
    () => ledger.confirmClosure(user, { requestId, confirmation: "handover_accepted" } as never),
    rejectsWith("invalid_argument"),
  );
});

test("S19: 비서가 철회 판본을 근거로 철회로 끝내기로 정한 요청은 closeRequest를 부르면 닫힌다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t);
  const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  clock.set("10:30");
  const withdrawal = revisionAt("10:00");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [withdrawal],
  });
  assert.equal(ledger.getRequest(requestId).tasks[0]?.display, "must_stop");

  clock.set("11:00");
  ledger.closeRequest(verifier, { requestId, endingId });

  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.state, request.ending], ["done", null]);
  assert.deepEqual(
    [request.closure?.reason, request.closure?.closedAt, request.closure?.transferee],
    ["withdrawn", stored("11:00"), null],
  );
  // 끝내기로 정할 때 채운 철회 확인이 닫힘의 확인으로 남는다.
  assert.deepEqual(
    request.closure?.confirmations.map((filled) => [
      filled.confirmation,
      filled.filledBy,
      filled.filledAt,
      filled.evidence.map((one) => (one.kind === "revision" ? one.revision.id : one.kind)),
    ]),
    [["withdrawn_by_requester", "evidence", stored("10:30"), [withdrawal.revisionId]]],
  );
  assert.deepEqual(
    request.tasks.map((one) => [one.id, one.status, one.display]),
    [[task.id, "todo", "closed_remaining"]],
  );
});

test("판본 하나로 여러 확인을 채울 수 있다. 쓰기에 단 근거는 그 쓰기가 채우는 확인 모두의 근거가 된다", (t) => {
  const { ledger, requestId, revisionAt } = setup(t, { notify: [jiwon] });
  const reply = revisionAt("08:00");
  const ticket = revisionAt("08:30");

  // 원인과 조치 결과를 적어 회신한 판본 하나로 두 확인을 모두 채운다.
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [ticket] },
      { confirmation: "result_delivered", party: jiwon },
    ],
    evidence: [reply],
  });

  const ids = (evidence: readonly EvidenceView[]) =>
    evidence.map((one) => (one.kind === "revision" ? one.revision.id : one.kind));
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .closure?.confirmations.map((filled) => [filled.confirmation, ids(filled.evidence)]),
    [
      ["outcome_achieved", [reply.revisionId, ticket.revisionId]],
      ["result_delivered", [reply.revisionId]],
    ],
  );
  // 변경 이력의 근거에는 같은 판본이 한 번만 나온다.
  assert.deepEqual(ledger.getRequest(requestId).changes.at(-1)?.evidence, [reply, ticket]);

  // 확인마다 같은 판본을 달아도 된다.
  const same = setup(t, { notify: [jiwon] });
  const one = same.revisionAt("08:00");
  same.ledger.closeRequest(verifier, {
    requestId: same.requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [one] },
      { confirmation: "result_delivered", party: jiwon, evidence: [one] },
    ],
  });
  assert.deepEqual(same.ledger.getRequest(same.requestId).changes.at(-1)?.evidence, [one]);
  // 쓰기에 단 근거만으로는 닫히지 않는다. 어느 확인을 채우는지 밝혀야 한다.
  const unnamed = setup(t, { notify: [jiwon] });
  assert.throws(
    () =>
      unnamed.ledger.closeRequest(verifier, {
        requestId: unnamed.requestId,
        closedReason: "completed",
        evidence: [unnamed.revisionAt("08:00")],
      }),
    rejectsWith("confirmation_missing"),
  );
});

test("S24: 확인할 사항의 답으로 닫힘의 확인을 채우면 답과 함께 저장되고, 그 확인은 답이 근거인 사용자 확인으로 조회된다", (t) => {
  const kit = setup(t);
  const { ledger, clock, requestId } = kit;
  const endingId = transferring(kit);
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "요청자에게 이관을 알렸나요?",
  });

  clock.set("10:00");
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "전화로 알렸다",
    changes: [
      {
        action: "confirmClosure",
        input: { requestId, endingId, confirmation: "decision_delivered" },
      },
    ],
  });

  const request = ledger.getRequest(requestId);
  assert.equal(request.openItems[0]?.resolved, true);
  const answered = { kind: "answer", openItemId: item.id, answer: "전화로 알렸다" };
  assert.deepEqual(request.ending?.filled.at(-1), {
    confirmation: "decision_delivered",
    party: null,
    filledBy: "user",
    filledAt: stored("10:00"),
    // 근거는 종류가 답으로 조회된다.
    evidence: [answered],
  });
  // 답과 값 변경은 같은 쓰기이고, 값 변경의 변경 이력에 그 답이 근거로 남는다.
  const [resolved, confirmed] = request.changes.slice(-2);
  assert.deepEqual(
    [resolved?.action, confirmed?.action, confirmed?.writeSeq],
    ["resolveOpenItem", "confirmClosure", resolved?.writeSeq],
  );
  assert.deepEqual(confirmed?.evidence, [{ kind: "answer", openItemId: item.id }]);

  // 자기 판본을 단 확인은 답하면서 채워도 그 판본으로 채운 것이다. 답은 변경 이력의 근거로 남는다.
  // 마지막 확인이면 그 쓰기에서 닫힌다.
  const second = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "인수했나요?",
  });
  const handover = kit.revisionAt("09:50");
  ledger.resolveOpenItem(user, {
    openItemId: second.id,
    answer: "이 메시지로 인수를 확인했다",
    changes: [
      {
        action: "confirmClosure",
        input: { requestId, endingId, confirmation: "handover_accepted", evidence: [handover] },
      },
    ],
  });
  assert.deepEqual(closureOf(ledger, requestId), [
    "transferred",
    [
      ["user_decided", "user"],
      ["decision_delivered", "user"],
      ["handover_accepted", "evidence"],
    ],
  ]);
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .closure?.confirmations.at(-1)
      ?.evidence.map((one) => (one.kind === "revision" ? one.revision.id : one.kind)),
    [handover.revisionId],
  );
  assert.deepEqual(ledger.getRequest(requestId).changes.at(-1)?.evidence, [
    handover,
    { kind: "answer", openItemId: second.id },
  ]);

  // 그 답을 확인에 직접 달면 판본을 함께 달아도 답이 든 확인이므로 사용자 확인이다.
  const other = setup(t);
  const otherEnding = other.ledger.setEnding(user, {
    requestId: other.requestId,
    endingReason: "declined",
  }).id;
  const third = other.ledger.raiseOpenItem(triage, {
    requestId: other.requestId,
    kind: "question",
    content: "요청자에게 알렸나요?",
  });
  const mail = other.revisionAt("09:50");
  other.ledger.resolveOpenItem(user, {
    openItemId: third.id,
    answer: "메일을 보냈고 전화로도 알렸다",
    changes: [
      {
        action: "confirmClosure",
        input: {
          requestId: other.requestId,
          endingId: otherEnding,
          confirmation: "decision_delivered",
          evidence: [mail, { kind: "answer", openItemId: third.id }],
        },
      },
    ],
  });
  assert.deepEqual(closureOf(other.ledger, other.requestId), [
    "declined",
    [
      ["user_decided", "user"],
      ["decision_delivered", "user"],
    ],
  ]);
  // 변경 이력에 답은 한 번만 남는다.
  assert.deepEqual(other.ledger.getRequest(other.requestId).changes.at(-1)?.evidence, [
    mail,
    { kind: "answer", openItemId: third.id },
  ]);
});

test("S24: 답하면서 닫을 때 자기 판본을 단 확인은 그 판본으로 채운 것이고, 근거를 따로 달지 않은 확인과 답을 직접 단 확인만 답으로 채운 사용자 확인이다", (t) => {
  const kit = setup(t, { notify: [jiwon, minsu] });
  const { ledger, clock, requestId, revisionAt } = kit;
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "지원에게 전달했나요?",
  });
  clock.set("10:00");
  const achieved = revisionAt("09:00");
  const shared = revisionAt("09:10");
  const toMinsu = revisionAt("09:20");
  const answer = { kind: "answer", openItemId: item.id } as const;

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
            // 약속한 일이 이루어졌다는 확인에는 판본을 지정했다.
            { confirmation: "outcome_achieved", evidence: [achieved] },
            // 지원에게 전달됐다는 확인에는 근거를 달지 않았다. 답이 이 확인을 채운다.
            { confirmation: "result_delivered", party: jiwon },
            // 민수에게 전달됐다는 확인에는 판본과 함께 그 답을 직접 달았다.
            { confirmation: "result_delivered", party: minsu, evidence: [toMinsu, answer] },
          ],
          // 쓰기 전체에 단 판본은 모든 확인에 든다.
          evidence: [shared],
        },
      },
    ],
  });

  const answered = { ...answer, answer: "지원에게 전달했다" };
  const request = ledger.getRequest(requestId);
  assert.deepEqual(
    request.closure?.confirmations.map((filled) => [
      filled.confirmation,
      nameOf(filled.party),
      filled.filledBy,
      filled.evidence.map((one) => (one.kind === "revision" ? one.revision.id : one)),
    ]),
    [
      // 달성 여부까지 사용자가 직접 확인한 것으로 남지 않는다.
      ["outcome_achieved", null, "evidence", [shared.revisionId, achieved.revisionId]],
      ["result_delivered", "김지원", "user", [shared.revisionId, answered]],
      ["result_delivered", "박민수", "user", [shared.revisionId, toMinsu.revisionId, answered]],
    ],
  );
  // 답은 변경 이력의 근거로 언제나 남는다.
  const closed = request.changes.at(-1);
  assert.deepEqual(
    [closed?.action, closed?.evidence],
    ["closeRequest", [shared, achieved, answer, toMinsu]],
  );
  // 확인 하나라도 답으로 채웠으므로 비서는 다시 열 수 없다.
  clock.set("12:00");
  assert.throws(
    () => ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("11:00")] }),
    rejectsWith("user_decision_protected"),
  );
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S24: 답하면서 닫아도 모든 확인에 자기 판본을 달았으면 답으로 채운 확인이 없다. 답은 변경 이력에만 남는다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, clock, requestId, revisionAt } = kit;
  const item = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "닫을까요?" });
  clock.set("10:00");
  const achieved = revisionAt("09:00");
  const delivered = revisionAt("09:20");

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "기록대로 닫는다",
    changes: [
      {
        action: "closeRequest",
        input: {
          requestId,
          closedReason: "completed",
          confirmations: [
            { confirmation: "outcome_achieved", evidence: [achieved] },
            { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
          ],
        },
      },
    ],
  });

  assert.deepEqual(closureOf(ledger, requestId), [
    "completed",
    [
      ["outcome_achieved", "evidence"],
      ["result_delivered:김지원", "evidence"],
    ],
  ]);
  assert.deepEqual(ledger.getRequest(requestId).changes.at(-1)?.evidence, [
    achieved,
    delivered,
    { kind: "answer", openItemId: item.id },
  ]);
  // 사용자가 판본만 내어 닫은 것과 같다. 직접 확인이 들어 있지 않아 비서가 닫힌 뒤의 판본으로 다시 열 수 있다.
  clock.set("12:00");
  ledger.reopenRequest(verifier, { requestId, evidence: [revisionAt("11:00")] });
  assert.equal(ledger.getRequest(requestId).state, "open");
});

test("S24: 답하면서 확인과 근거를 내지 않고 닫거나 끝내기로 정하면, 그 쓰기가 채우는 확인은 모두 답이 근거인 사용자 확인이다", (t) => {
  // 답하면서 완료로 닫는다. 확인과 근거를 내지 않았으므로 끝났다고 직접 표시한 것이고, 확인마다 답이 근거로 남는다.
  const done = setup(t, { notify: [jiwon] });
  const asked = done.ledger.raiseOpenItem(triage, {
    requestId: done.requestId,
    kind: "question",
    content: "이 요청은 끝났나요?",
  });
  done.ledger.resolveOpenItem(user, {
    openItemId: asked.id,
    answer: "끝났다",
    changes: [
      { action: "closeRequest", input: { requestId: done.requestId, closedReason: "completed" } },
    ],
  });
  assert.deepEqual(
    done.ledger
      .getRequest(done.requestId)
      .closure?.confirmations.map((filled) => [
        filled.confirmation,
        filled.filledBy,
        filled.evidence,
      ]),
    [
      ["outcome_achieved", "user", [{ kind: "answer", openItemId: asked.id, answer: "끝났다" }]],
      ["result_delivered", "user", [{ kind: "answer", openItemId: asked.id, answer: "끝났다" }]],
    ],
  );

  // 답하면서 맡지 않기로 정한다. "정했다"는 확인의 근거가 그 답이다.
  const declined = setup(t);
  const question = declined.ledger.raiseOpenItem(triage, {
    requestId: declined.requestId,
    kind: "question",
    content: "이 요청을 맡을까요?",
  });
  declined.ledger.resolveOpenItem(user, {
    openItemId: question.id,
    answer: "맡지 않는다",
    changes: [
      {
        action: "setEnding",
        input: { requestId: declined.requestId, endingReason: "declined", reason: "범위 밖이다" },
      },
    ],
  });
  const ending = declined.ledger.getRequest(declined.requestId).ending;
  assert.deepEqual(
    ending?.filled.map((filled) => [filled.confirmation, filled.filledBy, filled.evidence]),
    [
      [
        "user_decided",
        "user",
        [{ kind: "answer", openItemId: question.id, answer: "맡지 않는다" }],
      ],
    ],
  );
  const change = declined.ledger.changesSince(0).at(-1);
  assert.deepEqual(
    [change?.action, change?.reason, change?.evidence],
    ["setEnding", "범위 밖이다", [{ kind: "answer", openItemId: question.id }]],
  );
});

test("S24: 답하면서 닫는 쓰기가 거부되면 답도 저장되지 않는다", (t) => {
  const kit = setup(t);
  const { ledger, requestId } = kit;
  const endingId = transferring(kit);
  const item = ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "닫을까요?" });
  const before = closingState(ledger, requestId);

  const rejected: [string, FollowUpWrite[], LedgerErrorCode][] = [
    [
      "남은 확인이 빠진 닫기",
      [
        {
          action: "closeRequest",
          input: { requestId, endingId, confirmations: [{ confirmation: "decision_delivered" }] },
        },
      ],
      "confirmation_missing",
    ],
    [
      "지금의 결정이 아닌 확인",
      [
        {
          action: "confirmClosure",
          input: { requestId, endingId: "ending-old", confirmation: "decision_delivered" },
        },
      ],
      "ending_not_current",
    ],
    [
      "끝내기로 정한 요청을 다른 이유로 닫기",
      [{ action: "closeRequest", input: { requestId, closedReason: "completed" } }],
      "ending_in_effect",
    ],
    [
      "한 대상에 같은 쓰기 두 번",
      [
        {
          action: "confirmClosure",
          input: { requestId, endingId, confirmation: "decision_delivered" },
        },
        {
          action: "confirmClosure",
          input: { requestId, endingId, confirmation: "handover_accepted" },
        },
      ],
      "duplicate_change",
    ],
  ];
  for (const [name, changes, code] of rejected) {
    assert.throws(
      () => ledger.resolveOpenItem(user, { openItemId: item.id, answer: "닫는다", changes }),
      rejectsWith(code),
      name,
    );
    assert.equal(ledger.getRequest(requestId).openItems[0]?.resolved, false, name);
    assert.deepEqual(closingState(ledger, requestId), before, name);
  }

  // 다른 요청은 답하면서 닫을 수 없다.
  const other = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  assert.throws(
    () =>
      ledger.resolveOpenItem(user, {
        openItemId: item.id,
        answer: "닫는다",
        changes: [
          { action: "closeRequest", input: { requestId: other.id, closedReason: "completed" } },
        ],
      }),
    rejectsWith("change_outside_request"),
  );
  assert.equal(ledger.getRequest(other.id).state, "open");

  // 남은 확인 둘은 closeRequest 하나로 함께 채운다.
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "닫는다",
    changes: [
      {
        action: "closeRequest",
        input: {
          requestId,
          endingId,
          confirmations: [
            { confirmation: "decision_delivered" },
            { confirmation: "handover_accepted" },
          ],
        },
      },
    ],
  });
  assert.equal(ledger.getRequest(requestId).state, "done");
});

test("S24: 답하면서 닫는 데 쓰는 쓰기 여섯을 모두 함께 넣을 수 있다", (t) => {
  const kit = setup(t);
  const { ledger, requestId } = kit;
  const task = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const ask = (content: string) =>
    ledger.raiseOpenItem(triage, { requestId, kind: "question", content }).id;
  /**
   * 그 답과 같은 쓰기 순번의 값 변경 건 모두. 건마다 쓰기 이름, 대상의 종류, 그 답이 근거로 남았는지다.
   * 답이 남은 건만 먼저 고르지 않는다. 그 쓰기가 남긴 건을 모두 본다.
   */
  const written = (openItemId: string) => {
    const changes = ledger.getRequest(requestId).changes;
    const resolved = changes.find(
      (change) => change.action === "resolveOpenItem" && change.target.id === openItemId,
    );
    assert.ok(resolved);
    const answer = JSON.stringify({ kind: "answer", openItemId });
    return changes
      .filter((change) => change.writeSeq === resolved.writeSeq && change !== resolved)
      .map((change) => [
        change.action,
        change.target.kind,
        change.evidence.some((ref) => JSON.stringify(ref) === answer),
      ]);
  };

  // setEnding
  const first = ask("넘길까요?");
  ledger.resolveOpenItem(user, {
    openItemId: first,
    answer: "CS팀에 넘긴다",
    changes: [
      {
        action: "setEnding",
        input: { requestId, endingReason: "transferred", transferee: csTeam },
      },
    ],
  });
  const endingId = ledger.getRequest(requestId).ending?.id as string;
  assert.deepEqual(written(first), [["setEnding", "request", true]]);

  // setContinue와 confirmClosure를 한 답에 함께
  const second = ask("조사는 계속할까요?");
  ledger.resolveOpenItem(user, {
    openItemId: second,
    answer: "계속하고, 요청자에게는 알렸다",
    changes: [
      { action: "setContinue", input: { taskId: task.id, keepGoing: true } },
      {
        action: "confirmClosure",
        input: { requestId, endingId, confirmation: "decision_delivered" },
      },
    ],
  });
  assert.deepEqual(written(second), [
    ["setContinue", "task", true],
    ["confirmClosure", "request", true],
  ]);
  assert.equal(ledger.getRequest(requestId).tasks[0]?.display, "actionable");

  // clearEnding과 closeRequest를 한 답에 함께: 사유를 거두고 완료로 닫는다
  const third = ask("직접 처리해 끝냈나요?");
  ledger.resolveOpenItem(user, {
    openItemId: third,
    answer: "직접 처리해 끝냈다",
    changes: [
      { action: "clearEnding", input: { requestId, endingId } },
      { action: "closeRequest", input: { requestId, closedReason: "completed" } },
    ],
  });
  assert.deepEqual(written(third), [
    ["clearEnding", "request", true],
    // 거두면서 지워진 계속하라는 지시다. 답에 따른 쓰기가 함께 바꾼 값이므로 이 건에도 답이 근거로 남는다.
    ["clearEnding", "task", true],
    ["closeRequest", "request", true],
  ]);
  assert.deepEqual(closureOf(ledger, requestId), ["completed", [["outcome_achieved", "user"]]]);

  // reopenRequest
  const fourth = ask("다시 열까요?");
  ledger.resolveOpenItem(user, {
    openItemId: fourth,
    answer: "다시 연다",
    changes: [{ action: "reopenRequest", input: { requestId } }],
  });
  assert.deepEqual(written(fourth), [["reopenRequest", "request", true]]);
  const request = ledger.getRequest(requestId);
  assert.deepEqual([request.state, request.closure, request.ending], ["open", null, null]);
  // 답과 값 변경을 따로 본다. 닫는 데 쓰는 쓰기는 밝히지 않으면 이 요청에만 해당한다.
  assert.deepEqual(request.changes.at(-1)?.appliesTo, { scope: "this_request", stated: false });
});

test("S31: 직접 맡긴 말은 닫힘의 확인의 근거로 달 수 없다. 원본 시각이 아무리 늦어도 거부된다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, requestId, revisionAt } = kit;
  const said = conversationRevision(ledger, "23:00");
  const record = revisionAt("08:00");
  const before = closingState(ledger, requestId);

  for (const actor of [user, verifier]) {
    // 확인 하나의 근거로도, 쓰기 전체의 근거로도 달 수 없다. 다른 판본과 함께 달아도 거부된다.
    assert.throws(
      () =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "completed",
          confirmations: [
            { confirmation: "outcome_achieved", evidence: [said] },
            { confirmation: "result_delivered", party: jiwon, evidence: [record] },
          ],
        }),
      rejectsWith("evidence_not_allowed"),
    );
    assert.throws(
      () =>
        ledger.closeRequest(actor, {
          requestId,
          closedReason: "completed",
          confirmations: [
            { confirmation: "outcome_achieved", evidence: [record] },
            { confirmation: "result_delivered", party: jiwon, evidence: [record, said] },
          ],
        }),
      rejectsWith("evidence_not_allowed"),
    );
    assert.throws(
      () => ledger.closeRequest(actor, { requestId, closedReason: "completed", evidence: [said] }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.deepEqual(closingState(ledger, requestId), before);

  // 끝내기로 정한 요청의 확인도 같다.
  const ending = setup(t);
  const endingId = transferring(ending);
  const spoken = conversationRevision(ending.ledger, "23:00");
  for (const actor of [user, verifier]) {
    assert.throws(
      () =>
        ending.ledger.confirmClosure(actor, {
          requestId: ending.requestId,
          endingId,
          confirmation: "decision_delivered",
          evidence: [spoken],
        }),
      rejectsWith("evidence_not_allowed"),
    );
    assert.throws(
      () =>
        ending.ledger.closeRequest(actor, {
          requestId: ending.requestId,
          endingId,
          confirmations: [
            { confirmation: "decision_delivered", evidence: [spoken] },
            { confirmation: "handover_accepted", evidence: [spoken] },
          ],
        }),
      rejectsWith("evidence_not_allowed"),
    );
  }
  assert.deepEqual(endingOf(ending.ledger, ending.requestId)?.remaining, [
    "decision_delivered",
    "handover_accepted",
  ]);
});

test("닫으면 닫힌 이유와 닫힌 시각, 넘겨받는 쪽이 요청에 저장되고, 사유의 줄은 지워지며 확인은 남는다. 계속하라는 지시는 지워진다", (t) => {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon, promise: { work: "회신", notify: [me] } },
  });
  const task = ledger.addTask(triage, { requestId, work: "원인 조사" });
  const closedColumns = () =>
    row("SELECT closed_reason, closed_at, closed_transferee FROM requests WHERE id = ?", requestId);
  assert.deepEqual(closedColumns(), {
    closed_reason: null,
    closed_at: null,
    closed_transferee: null,
  });

  const { id: endingId } = ledger.setEnding(user, {
    requestId,
    endingReason: "transferred",
    transferee: csTeam,
  });
  ledger.setContinue(user, { taskId: task.id, keepGoing: true });
  clock.set("10:00");
  const delivered = revisionAt("09:30");
  const accepted = revisionAt("09:45");
  ledger.closeRequest(verifier, {
    requestId,
    endingId,
    confirmations: [
      { confirmation: "decision_delivered", evidence: [delivered, accepted] },
      { confirmation: "handover_accepted", evidence: [accepted] },
    ],
  });

  assert.deepEqual(closedColumns(), {
    closed_reason: "transferred",
    closed_at: stored("10:00"),
    closed_transferee: JSON.stringify(csTeam),
  });
  assert.deepEqual(row("SELECT count(*) AS count FROM endings"), { count: 0 });
  assert.deepEqual(row("SELECT count(*) AS count FROM confirmations"), { count: 3 });
  assert.deepEqual(
    row(
      "SELECT * FROM confirmations WHERE request_id = ? AND kind = 'decision_delivered'",
      requestId,
    ),
    {
      request_id: requestId,
      kind: "decision_delivered",
      party_key: "",
      party: null,
      filled_by: "evidence",
      evidence: JSON.stringify([delivered, accepted]),
      evidence_at: stored("09:45"),
      filled_at: stored("10:00"),
    },
  );
  assert.deepEqual(row("SELECT keep_going FROM tasks WHERE id = ?", task.id), { keep_going: 0 });

  // 사람마다 채우는 확인은 그 사람의 주체 키와 주체가 함께 저장된다.
  const direct = ledger.createRequest(triage, {
    decided: { title: "둘째 요청", promise: { work: "회신", notify: [jiwon] } },
  });
  ledger.closeRequest(user, { requestId: direct.id, closedReason: "completed" });
  assert.deepEqual(
    row(
      "SELECT * FROM confirmations WHERE request_id = ? AND kind = 'result_delivered'",
      direct.id,
    ),
    {
      request_id: direct.id,
      kind: "result_delivered",
      party_key: '["person","id","slack","U0000001"]',
      party: JSON.stringify(jiwon),
      filled_by: "user",
      evidence: JSON.stringify([
        {
          kind: "user_confirmation",
          confirmation: "result_delivered",
          partyKey: '["person","id","slack","U0000001"]',
        },
      ]),
      // 사용자가 확인한 것이면 비어 있다.
      evidence_at: null,
      filled_at: stored("10:00"),
    },
  );
});

test("닫는 쓰기는 변경 이력에 닫힌 이유와 채운 확인, 근거와 함께 남고, 적용 범위는 이 요청에만 해당하는 것으로 조회된다", (t) => {
  const { ledger, clock, requestId, revisionAt } = setup(t, { notify: [jiwon] });
  clock.set("10:00");
  const achieved = revisionAt("09:00");
  const delivered = revisionAt("09:30");

  ledger.closeRequest(user, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [achieved] },
      { confirmation: "result_delivered", party: jiwon, evidence: [delivered] },
    ],
    reason: "회신까지 확인했다",
  });

  const change = ledger.getRequest(requestId).changes.at(-1);
  const jiwonKey = '["person","id","slack","U0000001"]';
  assert.deepEqual(
    {
      action: change?.action,
      target: change?.target,
      before: change?.before,
      after: change?.after,
      evidence: change?.evidence,
      reason: change?.reason,
      appliesTo: change?.appliesTo,
    },
    {
      action: "closeRequest",
      target: { kind: "request", id: requestId },
      before: {
        confirmations: { outcome_achieved: null, [`result_delivered:${jiwonKey}`]: null },
        closed: null,
      },
      after: {
        confirmations: {
          outcome_achieved: {
            confirmation: "outcome_achieved",
            party: null,
            filledBy: "evidence",
            evidence: [achieved],
            evidenceAt: stored("09:00"),
            filledAt: stored("10:00"),
          },
          [`result_delivered:${jiwonKey}`]: {
            confirmation: "result_delivered",
            party: jiwon,
            filledBy: "evidence",
            evidence: [delivered],
            evidenceAt: stored("09:30"),
            filledAt: stored("10:00"),
          },
        },
        closed: { reason: "completed", at: stored("10:00"), transferee: null },
      },
      evidence: [achieved, delivered],
      reason: "회신까지 확인했다",
      appliesTo: { scope: "this_request", stated: false },
    },
  );
  // 근거로 단 판본은 요청 조회에 판단할 때 본 내용으로 나온다.
  assert.deepEqual(
    ledger.getRequest(requestId).evidenceRevisions.map((revision) => revision.body),
    ["09:00의 메시지", "09:30의 메시지"],
  );
});

test("없는 요청과 틀린 인자로는 닫거나 확인을 채울 수 없다", (t) => {
  const kit = setup(t, { notify: [jiwon] });
  const { ledger, requestId } = kit;
  const before = closingState(ledger, requestId);

  assert.throws(
    () => ledger.closeRequest(user, { requestId: "request-none", closedReason: "completed" }),
    rejectsWith("request_not_found"),
  );
  assert.throws(
    () =>
      ledger.confirmClosure(user, {
        requestId: "request-none",
        endingId: "ending-1",
        confirmation: "decision_delivered",
      }),
    rejectsWith("request_not_found"),
  );
  for (const input of [
    { requestId, closedReason: "expired" },
    { requestId, closedReason: "completed", confirmations: "outcome_achieved" },
    { requestId, closedReason: "completed", confirmations: [{ confirmation: "delivered" }] },
    { requestId, closedReason: "completed", confirmations: [{ kind: "outcome_achieved" }] },
    // 결과가 전달됐다는 확인은 전달받은 사람을 적는다.
    { requestId, closedReason: "completed", confirmations: [{ confirmation: "result_delivered" }] },
    { requestId, closedReason: "completed", endingId: 7 },
    { requestId, closedReason: "completed", endingReason: "withdrawn" },
  ]) {
    assert.throws(
      () => ledger.closeRequest(user, input as never),
      rejectsWith("invalid_argument"),
      JSON.stringify(input),
    );
  }
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "result_delivered", party: { kind: "person" } as never }],
      }),
    rejectsWith("invalid_party"),
  );
  // 저장된 근거 참조에는 원장이 적은 항목(어느 확인인지, 주체 키)이 있다. 쓰기에 그대로 달 수 없다.
  // 타입이 막고, 타입을 속여 넘겨도 거부된다.
  const storedRef: EvidenceRef = { kind: "user_confirmation", confirmation: "outcome_achieved" };
  // @ts-expect-error 원장이 저장하면서 적는 항목이 든 근거 참조는 쓰기에 다는 근거가 아니다.
  const asInput: EvidenceInput[] = [storedRef];
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved", evidence: asInput },
          { confirmation: "result_delivered", party: jiwon },
        ],
      }),
    rejectsWith("invalid_argument"),
  );
  assert.deepEqual(closingState(ledger, requestId), before);
});

test("표에 없는 조합: 닫힌 요청에서는 유효한 판본을 낸 비서의 confirmClosure와 clearEnding도 거부되고, 닫힘과 이력이 그대로다", (t) => {
  // 비서가 판본으로 철회로 정하고 닫은 요청이다. 닫히기 전이라면 비서가 거둘 수 있었던 결정이다.
  const kit = setup(t);
  const { ledger, clock, requestId, revisionAt } = kit;
  clock.set("10:00");
  const { id: endingId } = ledger.setEnding(verifier, {
    requestId,
    endingReason: "withdrawn",
    evidence: [revisionAt("09:30")],
  });
  ledger.closeRequest(verifier, { requestId, endingId });
  clock.set("12:00");
  const later = revisionAt("11:00");
  const before = closingState(ledger, requestId);

  assert.throws(
    () => ledger.clearEnding(verifier, { requestId, endingId, evidence: [later] }),
    rejectsWith("request_closed"),
  );
  assert.throws(
    () =>
      ledger.confirmClosure(verifier, {
        requestId,
        endingId,
        confirmation: "withdrawn_by_requester",
        evidence: [later],
      }),
    rejectsWith("request_closed"),
  );
  assert.deepEqual(closingState(ledger, requestId), before);
  assert.deepEqual(closureOf(ledger, requestId), [
    "withdrawn",
    [["withdrawn_by_requester", "evidence"]],
  ]);

  // 이관으로 닫힌 요청도 같다. 닫히기 전의 결정을 가리켜 비서가 판본으로 확인을 채우려 해도 거부된다.
  const transferred = setup(t);
  const transferId = transferring(transferred);
  transferred.ledger.closeRequest(verifier, {
    requestId: transferred.requestId,
    endingId: transferId,
    confirmations: [
      { confirmation: "decision_delivered", evidence: [transferred.revisionAt("08:00")] },
      { confirmation: "handover_accepted", evidence: [transferred.revisionAt("08:10")] },
    ],
  });
  const closedBefore = closingState(transferred.ledger, transferred.requestId);
  for (const confirmation of ["decision_delivered", "handover_accepted"] as const) {
    assert.throws(
      () =>
        transferred.ledger.confirmClosure(verifier, {
          requestId: transferred.requestId,
          endingId: transferId,
          confirmation,
          evidence: [transferred.revisionAt("08:30")],
        }),
      rejectsWith("request_closed"),
      confirmation,
    );
  }
  assert.throws(
    () =>
      transferred.ledger.clearEnding(verifier, {
        requestId: transferred.requestId,
        endingId: transferId,
        evidence: [transferred.revisionAt("08:40")],
      }),
    rejectsWith("request_closed"),
  );
  assert.deepEqual(closingState(transferred.ledger, transferred.requestId), closedBefore);
});

test("S18: 끝내기로 정한 요청을 닫으면서 넘겨받는 쪽을 비워서 적거나 다른 주체를 적으면 쓰기 전체가 거부되고, 사유와 채운 확인과 이력이 그대로다", (t) => {
  const kit = setup(t);
  const { ledger, requestId, revisionAt } = kit;
  const endingId = transferring(kit);
  ledger.confirmClosure(verifier, {
    requestId,
    endingId,
    confirmation: "decision_delivered",
    evidence: [revisionAt("08:00")],
  });
  const before = closingState(ledger, requestId);
  const remaining: ConfirmationInput[] = [{ confirmation: "handover_accepted" }];

  // 넘겨받는 쪽은 적지 않았을 때만 정할 때 적은 값을 쓴다.
  for (const transferee of [null, minsu]) {
    assert.throws(
      () =>
        ledger.closeRequest(user, { requestId, endingId, transferee, confirmations: remaining }),
      rejectsWith("ending_in_effect", ["transferee"]),
      JSON.stringify(transferee),
    );
  }
  // 사유를 함께 다르게 적으면 둘 다 오류에 나온다.
  assert.throws(
    () =>
      ledger.closeRequest(user, {
        requestId,
        endingId,
        closedReason: "declined",
        transferee: null,
        confirmations: remaining,
      }),
    rejectsWith("ending_in_effect", ["closedReason", "transferee"]),
  );
  // 이관은 그대로 열려 있고, 이미 채운 확인과 이력도 그대로다.
  assert.deepEqual(closingState(ledger, requestId), before);
  assert.deepEqual(endingOf(ledger, requestId), {
    id: endingId,
    reason: "transferred",
    filled: [
      ["user_decided", "user"],
      ["decision_delivered", "evidence"],
    ],
    remaining: ["handover_accepted"],
  });
  assert.deepEqual(ledger.getRequest(requestId).ending?.transferee, csTeam);

  // 같은 주체를 적으면 닫힌다. 저장되는 것은 정할 때 적은 값이다.
  ledger.closeRequest(user, {
    requestId,
    endingId,
    transferee: { kind: "team", name: "CS팀" },
    confirmations: remaining,
  });
  assert.deepEqual(ledger.getRequest(requestId).closure?.transferee, csTeam);

  // 맡지 않음에는 넘겨받는 쪽이 없다. 주체를 적으면 거부되고, 비워서 적은 것은 정한 값과 같다.
  const declined = setup(t);
  const declineId = declined.ledger.setEnding(user, {
    requestId: declined.requestId,
    endingReason: "declined",
  }).id;
  const declinedBefore = closingState(declined.ledger, declined.requestId);
  assert.throws(
    () =>
      declined.ledger.closeRequest(user, {
        requestId: declined.requestId,
        endingId: declineId,
        transferee: csTeam,
        confirmations: [{ confirmation: "decision_delivered" }],
      }),
    rejectsWith("ending_in_effect", ["transferee"]),
  );
  assert.deepEqual(closingState(declined.ledger, declined.requestId), declinedBefore);
  declined.ledger.closeRequest(user, {
    requestId: declined.requestId,
    endingId: declineId,
    transferee: null,
    confirmations: [{ confirmation: "decision_delivered" }],
  });
  assert.deepEqual(closureOf(declined.ledger, declined.requestId)?.[0], "declined");
});

test("S24: 답하면서 닫아 지워진 계속하라는 지시의 변경 건에도 그 답이 근거로 남는다", (t) => {
  /** 끝내기로 정한 요청과 계속하라는 지시가 걸린 작업 둘, 그리고 질문 하나를 준비한다. */
  const arrange = () => {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    const tasks = ["원인 조사", "데이터 변경"].map(
      (work) => ledger.addTask(triage, { requestId, work, assignee: minsu }).id,
    );
    const endingId = ledger.setEnding(user, { requestId, endingReason: "declined" }).id;
    for (const taskId of tasks) {
      ledger.setContinue(user, { taskId, keepGoing: true });
    }
    const item = ledger.raiseOpenItem(triage, {
      requestId,
      kind: "question",
      content: "알렸나요?",
    });
    return { ...kit, tasks, endingId, openItemId: item.id };
  };
  /** 그 답과 같은 쓰기 순번의 값 변경 건 모두를 대상과 근거와 함께 돌려준다. */
  const written = (ledger: Ledger, requestId: string, openItemId: string) => {
    const changes = ledger.getRequest(requestId).changes;
    const resolved = changes.find(
      (change) => change.action === "resolveOpenItem" && change.target.id === openItemId,
    );
    assert.ok(resolved);
    return changes
      .filter((change) => change.writeSeq === resolved.writeSeq && change !== resolved)
      .map((change) => [change.action, change.target, change.after, change.evidence]);
  };

  for (const action of ["confirmClosure", "closeRequest"] as const) {
    const { ledger, requestId, tasks, endingId, openItemId } = arrange();
    const answer = { kind: "answer", openItemId };
    ledger.resolveOpenItem(user, {
      openItemId,
      answer: "전화로 알렸다",
      changes: [
        action === "confirmClosure"
          ? { action, input: { requestId, endingId, confirmation: "decision_delivered" } }
          : {
              action,
              input: {
                requestId,
                endingId,
                confirmations: [{ confirmation: "decision_delivered" }],
              },
            },
      ],
    });

    const [closed, ...released] = written(ledger, requestId, openItemId);
    assert.deepEqual(
      [closed?.[0], closed?.[1], closed?.[3]],
      [action, { kind: "request", id: requestId }, [answer]],
      action,
    );
    // 작업마다 한 건씩, 그 쓰기의 이름과 그 답을 근거로 남긴다.
    assert.deepEqual(
      released,
      tasks.map((taskId) => [action, { kind: "task", id: taskId }, { keepGoing: false }, [answer]]),
      action,
    );
    assert.equal(ledger.getRequest(requestId).state, "done", action);
  }

  // 답 없이 직접 닫으면 지워진 지시의 변경 건에는 근거가 없다.
  const direct = arrange();
  direct.ledger.closeRequest(user, {
    requestId: direct.requestId,
    endingId: direct.endingId,
    confirmations: [{ confirmation: "decision_delivered" }],
  });
  assert.deepEqual(
    direct.ledger
      .getRequest(direct.requestId)
      .changes.filter((change) => change.action === "closeRequest" && change.target.kind === "task")
      .map((change) => change.evidence),
    [[], []],
  );
});

test("다른 요청의 유효한 결정 식별자를 붙인 confirmClosure, closeRequest, clearEnding은 거부되고, 두 요청의 결정과 확인과 이력이 그대로다", (t) => {
  const { ledger } = openTestLedger(t);
  const revisionAt = revisionMaker(ledger);
  const create = (title: string) =>
    ledger.createRequest(triage, { decided: { title, requester: jiwon } }).id;
  const first = create("첫째 요청");
  const second = create("둘째 요청");
  const firstTask = ledger.addTask(triage, { requestId: first, work: "첫째의 조사" }).id;
  const secondTask = ledger.addTask(triage, { requestId: second, work: "둘째의 조사" }).id;

  // 사유마다 두 요청을 같은 사유로 끝내기로 정한다. 두 결정 모두 지금 유효한 결정이다.
  const decide = (requestId: string, endingReason: "withdrawn" | "transferred") =>
    endingReason === "withdrawn"
      ? ledger.setEnding(verifier, { requestId, endingReason, evidence: [revisionAt("08:00")] }).id
      : ledger.setEnding(user, { requestId, endingReason, transferee: csTeam }).id;
  const state = () => [closingState(ledger, first), closingState(ledger, second)];

  for (const endingReason of ["withdrawn", "transferred"] as const) {
    const firstEnding = decide(first, endingReason);
    const secondEnding = decide(second, endingReason);
    ledger.setContinue(user, { taskId: firstTask, keepGoing: true });
    ledger.setContinue(user, { taskId: secondTask, keepGoing: true });
    const before = state();
    const evidence = [revisionAt("09:00")];
    const confirmations: ConfirmationInput[] =
      endingReason === "withdrawn"
        ? []
        : [
            { confirmation: "decision_delivered", evidence },
            { confirmation: "handover_accepted", evidence },
          ];

    // 한 요청에 다른 요청의 결정 식별자를 붙인다. 양쪽 방향 모두, 사용자와 비서 모두 거부된다.
    for (const [requestId, endingId] of [
      [second, firstEnding],
      [first, secondEnding],
    ] as const) {
      for (const actor of [user, verifier]) {
        const label = `${endingReason}, ${requestId}에 ${endingId}`;
        assert.throws(
          () => ledger.clearEnding(actor, { requestId, endingId, evidence }),
          rejectsWith("ending_not_current"),
          label,
        );
        assert.throws(
          () => ledger.closeRequest(actor, { requestId, endingId, confirmations }),
          rejectsWith("ending_not_current"),
          label,
        );
        assert.throws(
          () =>
            ledger.confirmClosure(actor, {
              requestId,
              endingId,
              confirmation: "decision_delivered",
              evidence,
            }),
          rejectsWith("ending_not_current"),
          label,
        );
      }
    }
    // 두 요청의 결정과 채운 확인, 작업의 표시, 이력이 그대로다.
    assert.deepEqual(state(), before, endingReason);
    assert.deepEqual(
      [ledger.getRequest(first).ending?.id, ledger.getRequest(second).ending?.id],
      [firstEnding, secondEnding],
      endingReason,
    );

    // 자기 결정을 가리켜 거두면 그 요청의 결정만 지워진다. 이웃 요청의 결정, 확인, 계속하라는 지시는 그대로다.
    const neighbor = closingState(ledger, second);
    ledger.clearEnding(user, { requestId: first, endingId: firstEnding });
    assert.equal(ledger.getRequest(first).ending, null, endingReason);
    assert.deepEqual(closingState(ledger, second), neighbor, endingReason);
    assert.deepEqual(
      ledger.getRequest(second).tasks.map((task) => task.display),
      ["actionable"],
      endingReason,
    );
    ledger.clearEnding(user, { requestId: second, endingId: secondEnding });
  }
});

/** 근거 한 건을 가리키는 기호. R과 R2는 판본, U는 사용자 확인, A는 확인할 사항의 답이다. */
type Token = "R" | "R2" | "U" | "A";
/** 남은 근거를 가리키는 기호. `U*`는 어느 확인인지 적힌 사용자 확인, `U`는 일반 사용자 확인 참조다. */
type Kept = Token | "U*";

type EvidenceCase = {
  name: string;
  /** 확인할 사항에 답하면서 쓰는지. 답하면서 쓰면 A는 그 답이고, 아니면 먼저 답해 둔 확인할 사항의 답이다. */
  answering: boolean;
  /** 확인에 따로 단 근거. */
  own?: Token[];
  /** 쓰기 전체에 단 근거. 확인 하나의 근거만 받는 쓰기(`confirmClosure`, `setEnding`)에는 없다. */
  shared?: Token[];
  /** 그 확인을 채운 방식. */
  filledBy: "evidence" | "user";
  /** 확인의 줄에 남는 근거. */
  slot: Kept[];
  /** 그 쓰기의 변경 건에 남는 근거. 사용자가 되돌리면 되돌린 근거에도 이대로 든다. */
  written: Kept[];
};

/**
 * 근거의 종류(판본, 사용자 확인, 답) × 단 자리(확인마다, 쓰기 전체) × 답하면서 쓰는지의 조합.
 * 낸 근거는 종류마다 각각 남는다. 그 확인을 채운 사용자 확인에는 어느 확인인지가 붙는다.
 */
const EVIDENCE_CASES: EvidenceCase[] = [
  // 답하지 않고 쓰는 쓰기, 확인에 따로 단 근거
  { name: "판본", answering: false, own: ["R"], filledBy: "evidence", slot: ["R"], written: ["R"] },
  {
    name: "사용자 확인",
    answering: false,
    own: ["U"],
    filledBy: "user",
    slot: ["U*"],
    written: ["U*"],
  },
  {
    name: "먼저 답해 둔 답",
    answering: false,
    own: ["A"],
    filledBy: "user",
    slot: ["A"],
    written: ["A"],
  },
  {
    name: "사용자 확인과 먼저 답해 둔 답",
    answering: false,
    own: ["U", "A"],
    filledBy: "user",
    slot: ["U*", "A"],
    written: ["U*", "A"],
  },
  {
    name: "판본과 사용자 확인",
    answering: false,
    own: ["R", "U"],
    filledBy: "user",
    slot: ["R", "U*"],
    written: ["R", "U*"],
  },
  // 근거를 하나도 달지 않은 확인은 직접 확인한 것이다.
  { name: "근거 없음", answering: false, filledBy: "user", slot: ["U*"], written: ["U*"] },
  // 답하지 않고 쓰는 쓰기, 쓰기 전체에 단 근거
  {
    name: "쓰기 전체의 판본",
    answering: false,
    shared: ["R"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R"],
  },
  {
    name: "쓰기 전체의 사용자 확인",
    answering: false,
    shared: ["U"],
    filledBy: "user",
    slot: ["U*"],
    written: ["U*"],
  },
  {
    name: "쓰기 전체의 먼저 답해 둔 답",
    answering: false,
    shared: ["A"],
    filledBy: "user",
    slot: ["A"],
    written: ["A"],
  },
  {
    // 리뷰의 재현 2. 사용자 확인과 답 참조를 둘 다 직접 냈다.
    name: "쓰기 전체의 사용자 확인과 먼저 답해 둔 답",
    answering: false,
    shared: ["U", "A"],
    filledBy: "user",
    slot: ["U*", "A"],
    written: ["U*", "A"],
  },
  // 자기 판본을 단 확인은 그 판본으로 채운 것이다. 쓰기 전체의 사용자 확인과 답은 변경 건에만 남는다.
  {
    name: "확인의 판본, 쓰기 전체의 사용자 확인",
    answering: false,
    own: ["R"],
    shared: ["U"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R", "U"],
  },
  {
    name: "확인의 판본, 쓰기 전체의 먼저 답해 둔 답",
    answering: false,
    own: ["R"],
    shared: ["A"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R", "A"],
  },
  {
    name: "확인의 판본, 쓰기 전체의 판본",
    answering: false,
    own: ["R"],
    shared: ["R2"],
    filledBy: "evidence",
    slot: ["R2", "R"],
    written: ["R2", "R"],
  },
  // 답하면서 쓰는 쓰기. 답은 변경 건에 언제나 남는다.
  {
    // 대조. 답만 냈으면 답만 남는다.
    name: "답하면서, 근거 없음",
    answering: true,
    filledBy: "user",
    slot: ["A"],
    written: ["A"],
  },
  {
    name: "답하면서, 판본",
    answering: true,
    own: ["R"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R", "A"],
  },
  {
    name: "답하면서, 사용자 확인",
    answering: true,
    own: ["U"],
    filledBy: "user",
    slot: ["U*"],
    written: ["U*", "A"],
  },
  {
    name: "답하면서, 그 답을 직접 닮",
    answering: true,
    own: ["A"],
    filledBy: "user",
    slot: ["A"],
    written: ["A"],
  },
  {
    name: "답하면서, 사용자 확인과 그 답을 직접 닮",
    answering: true,
    own: ["U", "A"],
    filledBy: "user",
    slot: ["U*", "A"],
    written: ["U*", "A"],
  },
  {
    // 리뷰의 재현 1. 근거를 따로 달지 않은 확인에 쓰기 전체의 사용자 확인과 그 답이 함께 든다.
    name: "답하면서, 쓰기 전체의 사용자 확인",
    answering: true,
    shared: ["U"],
    filledBy: "user",
    slot: ["U*", "A"],
    written: ["U*", "A"],
  },
  {
    name: "답하면서, 쓰기 전체의 판본",
    answering: true,
    shared: ["R"],
    filledBy: "user",
    slot: ["R", "A"],
    written: ["R", "A"],
  },
  {
    name: "답하면서, 확인의 판본과 쓰기 전체의 사용자 확인",
    answering: true,
    own: ["R"],
    shared: ["U"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R", "U", "A"],
  },
  {
    name: "답하면서, 확인의 판본과 쓰기 전체에 그 답을 직접 닮",
    answering: true,
    own: ["R"],
    shared: ["A"],
    filledBy: "evidence",
    slot: ["R"],
    written: ["R", "A"],
  },
];

/** 확인을 채우는 쓰기. 한 번에 닫기, 마지막 확인을 채워 닫기, 끝내기로 정하기다. */
type FillingWrite = "closeRequest" | "confirmClosure" | "setEnding";

/** 그 쓰기가 채우는 확인. */
const FILLED_BY_WRITE = {
  closeRequest: "outcome_achieved",
  confirmClosure: "decision_delivered",
  setEnding: "withdrawn_by_requester",
} as const;

/**
 * 조합 하나를 그 쓰기로 실행하고, 확인의 줄, 그 쓰기의 변경 건, 사용자가 되돌린 뒤의 저장값을 기호로 돌려준다.
 * 확인 하나의 근거만 받는 쓰기는 확인에 따로 단 근거를 그 쓰기의 근거로 낸다.
 */
function runEvidenceCase(t: TestContext, write: FillingWrite, one: EvidenceCase) {
  const { ledger, clock, row } = openFileLedger(t);
  const revisionAt = revisionMaker(ledger);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "환불 지연 대응", requester: jiwon },
  });
  const item = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "확인했나요?",
  });
  const confirmation = FILLED_BY_WRITE[write];
  const refs: Record<Token, EvidenceInput> = {
    R: revisionAt("08:00"),
    R2: revisionAt("08:10"),
    U: { kind: "user_confirmation" },
    A: { kind: "answer", openItemId: item.id },
  };
  const kept: Record<Kept, EvidenceRef> = {
    ...(refs as Record<Token, EvidenceRef>),
    "U*": { kind: "user_confirmation", confirmation },
  };
  const symbolOf = (ref: unknown): string => {
    const found = Object.entries(kept).find(
      ([, candidate]) => JSON.stringify(candidate) === JSON.stringify(ref),
    );
    return found ? found[0] : JSON.stringify(ref);
  };
  const given = (tokens: Token[] | undefined) =>
    tokens === undefined ? {} : { evidence: tokens.map((token) => refs[token]) };

  // 답하지 않고 쓰는 쓰기가 다는 답은 먼저 답해 둔 것이다.
  if (!one.answering) {
    ledger.resolveOpenItem(user, { openItemId: item.id, answer: "확인했다" });
  }
  let endingId = "";
  let change: FollowUpWrite;
  if (write === "closeRequest") {
    change = {
      action: "closeRequest",
      input: {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", ...given(one.own) }],
        ...given(one.shared),
      },
    };
  } else if (write === "confirmClosure") {
    endingId = ledger.setEnding(user, { requestId, endingReason: "declined" }).id;
    change = {
      action: "confirmClosure",
      input: { requestId, endingId, confirmation: "decision_delivered", ...given(one.own) },
    };
  } else {
    change = {
      action: "setEnding",
      input: { requestId, endingReason: "withdrawn", ...given(one.own) },
    };
  }
  clock.set("10:00");
  if (one.answering) {
    ledger.resolveOpenItem(user, { openItemId: item.id, answer: "확인했다", changes: [change] });
  } else if (change.action === "closeRequest") {
    ledger.closeRequest(user, change.input);
  } else if (change.action === "confirmClosure") {
    ledger.confirmClosure(user, change.input);
  } else if (change.action === "setEnding") {
    endingId = ledger.setEnding(user, change.input).id;
  }
  endingId ||= ledger.getRequest(requestId).ending?.id ?? "";

  const stored = row(
    "SELECT filled_by, evidence FROM confirmations WHERE request_id = ? AND kind = ?",
    requestId,
    confirmation,
  );
  const written = ledger
    .changesSince(0)
    .findLast((entry) => entry.action === write && entry.target.kind === "request");
  assert.ok(written);
  // 사용자 확인이 든 결정은 비서가 되돌릴 수 없다.
  const later = revisionAt("23:00");
  const assistantReverts = () =>
    write === "setEnding"
      ? ledger.clearEnding(verifier, { requestId, endingId, evidence: [later] })
      : ledger.reopenRequest(verifier, { requestId, evidence: [later] });
  if (stored.filled_by === "user" || write === "confirmClosure") {
    assert.throws(assistantReverts, rejectsWith("user_decision_protected"), one.name);
  }
  // 사용자가 되돌린다.
  clock.set("11:00");
  if (write === "setEnding") {
    ledger.clearEnding(user, { requestId, endingId });
  } else {
    ledger.reopenRequest(user, { requestId });
  }
  const overruled = JSON.parse(
    String(
      row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId).overruled_evidence,
    ),
  ) as unknown[];
  return {
    filledBy: stored.filled_by,
    slot: (JSON.parse(String(stored.evidence)) as unknown[]).map(symbolOf),
    written: written.evidence.map(symbolOf),
    overruled: overruled.map(symbolOf),
  };
}

test("S20, S24: closeRequest에 낸 근거는 종류와 단 자리, 답하면서 쓰는지의 조합마다 확인의 줄과 변경 건, 되돌린 근거에 각각 남는다", (t) => {
  for (const one of EVIDENCE_CASES) {
    assert.deepEqual(
      runEvidenceCase(t, "closeRequest", one),
      // 닫은 쓰기의 변경 건에 단 근거가 사용자가 다시 연 뒤의 되돌린 근거다.
      { filledBy: one.filledBy, slot: one.slot, written: one.written, overruled: one.written },
      one.name,
    );
  }
});

test("S20, S24: confirmClosure와 setEnding도 같은 조합에서 closeRequest의 확인에 따로 단 근거와 같은 결과다", (t) => {
  // 이 두 쓰기는 확인 하나의 근거만 받는다. 쓰기 전체에 따로 단 근거가 없는 조합이 해당한다.
  const cases = EVIDENCE_CASES.filter((one) => one.shared === undefined);
  assert.equal(cases.length, 11);
  for (const one of cases) {
    const expected = { filledBy: one.filledBy, slot: one.slot, written: one.written };
    // 끝내기로 정한 쓰기의 변경 건에 단 근거가 사용자가 거둔 뒤의 되돌린 근거다.
    assert.deepEqual(
      runEvidenceCase(t, "setEnding", one),
      { ...expected, overruled: one.written },
      `setEnding, ${one.name}`,
    );
    // 마지막 확인을 채워 닫은 쓰기다. 되돌린 근거에는 그 결정을 세운 쓰기의 "정했다"는 사용자 확인이 앞에 든다.
    const confirmed = runEvidenceCase(t, "confirmClosure", one);
    assert.deepEqual(
      { ...confirmed, overruled: confirmed.overruled.slice(1) },
      { ...expected, overruled: one.written },
      `confirmClosure, ${one.name}`,
    );
    assert.equal(
      confirmed.overruled[0],
      JSON.stringify({ kind: "user_confirmation", confirmation: "user_decided" }),
      `confirmClosure, ${one.name}`,
    );
  }
});

test("S20, S24: 닫을 때 명시한 사용자 확인은 답과 함께 쓰여도 사라지지 않는다. 확인의 줄, 닫는 쓰기의 변경 건, 다시 연 뒤의 되돌린 근거에 둘 다 남는다", (t) => {
  /** 알릴 사람이 없는 요청과 질문 하나를 준비하고, 닫은 뒤의 세 값을 읽는 도우미를 돌려준다. */
  const arrange = () => {
    const { ledger, row } = openFileLedger(t);
    const { id: requestId } = ledger.createRequest(triage, { decided: { title: "요청" } });
    const openItemId = ledger.raiseOpenItem(triage, {
      requestId,
      kind: "question",
      content: "결과를 확인했나요?",
    }).id;
    const observe = () => {
      const { closure, changes } = ledger.getRequest(requestId);
      const stored = row(
        "SELECT filled_by, evidence FROM confirmations WHERE request_id = ?",
        requestId,
      );
      const closed = changes.at(-1)?.evidence;
      // 확인의 채운 방식과 비서의 다시 열기 제한은 그대로다.
      assert.deepEqual(
        closure?.confirmations.map((filled) => [filled.confirmation, filled.filledBy]),
        [["outcome_achieved", "user"]],
      );
      assert.throws(
        () => ledger.reopenRequest(verifier, { requestId, evidence: [] }),
        rejectsWith("user_decision_protected"),
      );
      ledger.reopenRequest(user, { requestId });
      return {
        slot: JSON.parse(String(stored.evidence)),
        // 조회에는 종류와 함께 나온다.
        view: closure?.confirmations[0]?.evidence.map((one) => one.kind),
        closed,
        overruled: JSON.parse(
          String(
            row("SELECT overruled_evidence FROM requests WHERE id = ?", requestId)
              .overruled_evidence,
          ),
        ),
      };
    };
    return { ledger, requestId, openItemId, observe };
  };
  // 그 확인을 채운 사용자 확인에는 어느 확인인지가 붙는다.
  const confirmed = { kind: "user_confirmation", confirmation: "outcome_achieved" };
  const both = (openItemId: string) => [confirmed, { kind: "answer", openItemId }];

  // 재현 1. 답하면서 닫는 쓰기에 쓰기 전체의 사용자 확인을 명시했다.
  const sameWrite = arrange();
  sameWrite.ledger.resolveOpenItem(user, {
    openItemId: sameWrite.openItemId,
    answer: "확인했다",
    changes: [
      {
        action: "closeRequest",
        input: {
          requestId: sameWrite.requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved" }],
          evidence: [{ kind: "user_confirmation" }],
        },
      },
    ],
  });
  assert.deepEqual(sameWrite.observe(), {
    slot: both(sameWrite.openItemId),
    view: ["user_confirmation", "answer"],
    closed: both(sameWrite.openItemId),
    overruled: both(sameWrite.openItemId),
  });

  // 재현 2. 먼저 답해 둔 뒤 별도의 닫기에서 사용자 확인과 답 참조를 함께 명시했다.
  const later = arrange();
  later.ledger.resolveOpenItem(user, { openItemId: later.openItemId, answer: "기존 답" });
  later.ledger.closeRequest(user, {
    requestId: later.requestId,
    closedReason: "completed",
    confirmations: [{ confirmation: "outcome_achieved" }],
    evidence: [{ kind: "user_confirmation" }, { kind: "answer", openItemId: later.openItemId }],
  });
  assert.deepEqual(later.observe(), {
    slot: both(later.openItemId),
    view: ["user_confirmation", "answer"],
    closed: both(later.openItemId),
    overruled: both(later.openItemId),
  });

  // 대조. 답만 냈으면 지금처럼 답만 남는다. 사용자 확인을 지어내 더하지 않는다.
  const answerOnly = arrange();
  answerOnly.ledger.resolveOpenItem(user, {
    openItemId: answerOnly.openItemId,
    answer: "확인했다",
    changes: [
      {
        action: "closeRequest",
        input: {
          requestId: answerOnly.requestId,
          closedReason: "completed",
          confirmations: [{ confirmation: "outcome_achieved" }],
        },
      },
    ],
  });
  const onlyAnswer = [{ kind: "answer", openItemId: answerOnly.openItemId }];
  assert.deepEqual(answerOnly.observe(), {
    slot: onlyAnswer,
    view: ["answer"],
    closed: onlyAnswer,
    overruled: onlyAnswer,
  });
});

// 닫기, 확인 채우기, 다시 열기. 요청을 닫으려면 닫힌 이유마다 정해진 확인을 모두 채워야 한다.
// 누가 어떤 대상에 무엇으로 할 수 있는지는 스펙의 "닫기" 표를 따르고, 표에 없는 조합은 거부한다.
import type { Row, WriteScope } from "./changes.ts";
import { assertVerdictAllows, latestPromiseCheck } from "./check.ts";
import {
  CLOSED_REASONS,
  type ClosedReason,
  type ConfirmationInput,
  checkedConfirmation,
  confirmationsSnapshot,
  type Filling,
  fillConfirmations,
  neededConfirmations,
  notifiedParties,
  readConfirmations,
  remainingConfirmations,
  revertibleByAssistant,
  sameSlot,
  saveConfirmation,
  unneededConfirmations,
} from "./confirmation.ts";
import {
  assertNewSinceUserRevert,
  assertNotClosed,
  assertRequesterKnown,
  checkedTransferee,
  clearKeepGoing,
  currentEnding,
  type Ending,
  endingSnapshot,
  readEnding,
  userRevertPatch,
} from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { checkedEvidence, combinedEvidence, evidenceJson, NO_EVIDENCE } from "./evidence.ts";
import { checkedFields, everyItem, oneOf } from "./input.ts";
import { existingRequest } from "./lookup.ts";
import { anyAfter } from "./ordering.ts";
import { checkedParty, sameParty, storedParty } from "./party.ts";
import type { WriteGrounds } from "./request.ts";
import type { JsonValue, Party } from "./types.ts";

export type CloseRequestInput = WriteGrounds & {
  readonly requestId: string;
  /**
   * 닫힌 이유. 끝내기로 정하지 않은 요청을 한 번에 닫을 때는 꼭 적는다. 철회는 이 길로 닫을 수 없다.
   * 끝내기로 정한 요청을 닫을 때는 적지 않아도 되고, 적으면 그 사유와 같아야 한다.
   * 쓰기에 적는 사유(`reason`)는 왜 닫는지 남기는 글이고, 이 값과 다르다.
   */
  readonly closedReason?: ClosedReason;
  /** 이관으로 한 번에 닫을 때 넘겨받는 쪽. 끝내기로 정한 요청은 정할 때 적은 값을 쓴다. */
  readonly transferee?: Party | null;
  /**
   * 끝내기로 정한 요청을 닫을 때 가리키는 결정. 지금의 결정이 아니면 거부한다.
   * 끝내기로 정하지 않은 요청을 한 번에 닫을 때는 적지 않는다.
   */
  readonly endingId?: string;
  /**
   * 채우는 확인들. 필요한 확인(끝내기로 정한 요청이면 남은 확인)을 모두 낸다. 하나라도 빠지면 거부한다.
   * "정했다"는 확인은 사용자의 쓰기 자체가 그 결정이므로 내지 않아도 채워진다.
   *
   * 사용자가 완료로 닫으면서 이 항목과 근거(`evidence`)를 하나도 내지 않으면 끝났다고 직접 표시한 것이고,
   * 완료의 확인을 모두 직접 확인한 것으로 채운다. 빈 목록을 내거나, 확인을 적지 않고 근거만 내면 직접 표시가 아니어서
   * 빠진 확인 때문에 거부된다.
   *
   * 쓰기에 단 판본(`evidence`)은 이 쓰기가 채우는 확인 모두의 근거로 함께 쓴다. 쓰기에 단 사용자 확인과 답,
   * 답하면서 쓰는 쓰기의 그 답은 근거를 따로 달지 않은 확인만 채운다.
   */
  readonly confirmations?: readonly ConfirmationInput[];
};

export type ConfirmClosureInput = WriteGrounds &
  ConfirmationInput & {
    readonly requestId: string;
    /** 어느 결정의 확인인지. 지금의 결정이 아니면 거부한다. */
    readonly endingId: string;
  };

export type ConfirmClosureResult = {
  /** 이 쓰기로 남은 확인이 없어져 요청이 닫혔는지. */
  readonly closed: boolean;
};

export type ReopenRequestInput = WriteGrounds & { readonly requestId: string };

/** 닫힘의 내용. */
type Closure = {
  readonly reason: ClosedReason;
  readonly at: string;
  /** 이관으로 닫혔을 때 넘겨받은 쪽. */
  readonly transferee: Party | null;
};

function closureSnapshot(closure: Closure): JsonValue {
  return {
    reason: closure.reason,
    at: closure.at,
    transferee: closure.transferee === null ? null : { ...closure.transferee },
  };
}

/**
 * 채운 확인을 저장하고, 남은 확인이 없으면(`closing`) 요청을 닫는다. 값과 변경 이력을 함께 저장한다.
 * 확인의 줄에는 확인마다 그 확인을 채운 근거를, 변경 건에는 그 쓰기에 낸 근거를 `filling`이 정한 대로 적는다.
 * 닫으면 끝내기로 한 사유와 넘겨받는 쪽을 요청의 닫힘으로 옮기고 사유의 줄을 지우며, 확인은 남긴다.
 * 계속하라는 지시는 지워진다. 작업은 바꾸지 않는다.
 */
function applyConfirmations(
  scope: WriteScope,
  requestId: string,
  filling: Filling,
  closing: { readonly closure: Closure; readonly ending: Ending | null } | null,
): void {
  const { filled } = filling;
  for (const one of filled) {
    saveConfirmation(scope, requestId, one);
  }
  const before: { [key: string]: JsonValue } = {};
  const after: { [key: string]: JsonValue } = {};
  if (filled.length > 0) {
    before.confirmations = confirmationsSnapshot(filled, false);
    after.confirmations = confirmationsSnapshot(filled, true);
  }
  if (closing !== null) {
    const { closure, ending } = closing;
    scope.run(
      "UPDATE requests SET closed_reason = ?, closed_at = ?, closed_transferee = ? WHERE id = ?",
      closure.reason,
      closure.at,
      closure.transferee === null ? null : JSON.stringify(closure.transferee),
      requestId,
    );
    before.closed = null;
    after.closed = closureSnapshot(closure);
    if (ending !== null) {
      scope.run("DELETE FROM endings WHERE id = ?", ending.id);
      before.ending = endingSnapshot(ending);
      after.ending = null;
    }
  }
  scope.record({
    target: { kind: "request", id: requestId },
    requestId,
    before,
    after,
    evidence: filling.written.map((ref) => ({ ...ref })),
  });
  if (closing !== null) {
    clearKeepGoing(scope, requestId);
  }
}

/**
 * 요청을 닫는다. 대상에 따라 두 길이 있다.
 * - 끝내기로 정하지 않은 열린 요청: 닫힌 이유와 필요한 확인을 모두 받아 한 번에 닫는다. 하나라도 빠지면 거부하고
 *   아무것도 저장하지 않는다. 철회는 이 길로 닫을 수 없다. 사용자는 철회를 뺀 어느 이유로든 닫고,
 *   비서는 완료로만, 모든 확인을 근거로 채워 닫는다. 근거는 판본이고, "약속한 일이 이루어졌다"는 확인에만 그 요청의
 *   약속한 일에 대한 가장 나중 판정이 확인됨이고 그 확인 내용이 본 보고 근거도 달 수 있다. 쓰기 전체에 단 근거에는
 *   보고 근거를 달 수 없다. 사용자가 되돌린 뒤라면 비서는 그 뒤의 근거를 내야 한다.
 * - 끝내기로 정한 요청: 그 결정을 식별자로 가리키고, 남은 확인을 모두 받아 그 사유로 닫는다.
 *   철회는 남은 확인이 없으므로 확인 없이 닫는다. 다른 이유로는 사용자가 불러도 닫을 수 없다.
 */
export function closeRequest(scope: WriteScope, input: CloseRequestInput): void {
  const fields = checkedFields(input, "closeRequest의 인자", [
    "requestId",
    "closedReason",
    "transferee",
    "endingId",
    "confirmations",
    "evidence",
  ]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const givenReason =
    fields.closedReason === undefined
      ? null
      : oneOf(fields.closedReason, "닫힌 이유(closedReason)", CLOSED_REASONS);
  const shared = checkedEvidence(scope, fields.evidence);
  const given = everyItem(fields.confirmations, "확인들(confirmations)").map((item) =>
    checkedConfirmation(scope, item),
  );
  assertNotClosed(request);
  const byUser = scope.actor.kind === "user";

  if (fields.endingId !== undefined) {
    // 식별자를 붙인 닫기는 그 결정을 마무리하는 쓰기다. 끝내기로 정하지 않은 요청에서는 거부하고,
    // 한 번에 닫는 쓰기로 보지 않는다.
    const ending = currentEnding(scope, request, fields.endingId);
    const changed: string[] = [];
    if (givenReason !== null && givenReason !== ending.reason) {
      changed.push("closedReason");
    }
    // 넘겨받는 쪽은 적지 않았을 때만 정할 때 적은 값을 쓴다. 비워서 적었거나 다른 주체를 적었으면 바꾸려는 것이다.
    if (fields.transferee !== undefined) {
      const transferee =
        fields.transferee === null ? null : checkedParty(fields.transferee, "넘겨받는 쪽");
      const same =
        transferee === null || ending.transferee === null
          ? transferee === ending.transferee
          : sameParty(transferee, ending.transferee);
      if (!same) {
        changed.push("transferee");
      }
    }
    if (changed.length > 0) {
      throw new LedgerError(
        "ending_in_effect",
        `끝내기로 정한 요청은 그 사유(${ending.reason})와 그때 정한 넘겨받는 쪽으로만 닫는다. 바꾸려면 먼저 사유를 거두고 다시 정한다`,
        changed,
      );
    }
    const remaining = remainingConfirmations(
      neededConfirmations(ending.reason, []),
      readConfirmations(scope, requestId),
    );
    // 이미 세운 결정을 마무리하는 쓰기이므로 사용자가 되돌린 뒤의 검사는 다시 하지 않는다.
    const filling = fillConfirmations(scope, remaining, given, shared);
    const closure = { reason: ending.reason, at: scope.at, transferee: ending.transferee };
    applyConfirmations(scope, requestId, filling, { closure, ending });
    return;
  }

  const ending = readEnding(scope, requestId);
  if (ending !== null) {
    throw new LedgerError(
      "ending_in_effect",
      `끝내기로 정한 요청이다 (${ending.reason}). 그 결정을 식별자(endingId)로 가리켜 그 사유로만 닫는다`,
    );
  }
  if (givenReason === null) {
    throw new LedgerError("invalid_argument", "한 번에 닫을 때는 닫힌 이유(closedReason)를 적는다");
  }
  if (givenReason === "withdrawn") {
    throw new LedgerError(
      "withdrawal_requires_ending",
      "철회는 한 번에 닫을 수 없다. setEnding으로 끝내기로 정한 뒤에 닫는다",
    );
  }
  if (!byUser && givenReason !== "completed") {
    throw new LedgerError(
      "requires_user",
      "맡지 않음, 이관, 요청 아님은 사용자의 결정이다. 비서는 완료로만 닫을 수 있다",
    );
  }
  if (givenReason === "not_a_request" && request.undecided !== 1) {
    throw new LedgerError("not_a_request_requires_undecided", "요청 아님은 미정인 요청에만 쓴다");
  }
  const transferee = checkedTransferee(givenReason, fields.transferee);
  assertRequesterKnown(request, givenReason);
  // 사용자가 완료로 닫으면서 확인과 근거를 하나도 내지 않으면 끝났다고 직접 표시한 것이다.
  // 빈 목록을 냈거나 확인을 적지 않고 근거만 냈으면 직접 표시가 아니어서, 빠진 확인 때문에 거부된다.
  const direct =
    byUser &&
    givenReason === "completed" &&
    fields.confirmations === undefined &&
    shared.refs.length === 0;
  const filling = fillConfirmations(
    scope,
    neededConfirmations(givenReason, notifiedParties(request)),
    given,
    shared,
    direct,
  );
  if (!byUser) {
    // "약속한 일이 이루어졌다"는 확인을 채운 근거가 그 요청의 약속한 일의 판정에 맞는지 본다.
    const outcome = filling.filled.find((done) => done.kind === "outcome_achieved");
    if (outcome !== undefined) {
      assertVerdictAllows(latestPromiseCheck(scope, request), outcome.evidence);
    }
    assertNewSinceUserRevert(
      request,
      combinedEvidence(shared, ...given.map((one) => one.evidence)),
    );
  }
  const closure = { reason: givenReason, at: scope.at, transferee };
  applyConfirmations(scope, requestId, filling, { closure, ending: null });
}

/**
 * 끝내기로 정한 요청에 남은 확인 하나를 채운다. 남은 확인이 없어지면 그 쓰기에서 요청이 닫힌다.
 * 사용자는 판본이나 직접 확인으로, 비서는 판본으로 채운다. 어느 결정의 확인인지 식별자로 가리킨다.
 */
export function confirmClosure(
  scope: WriteScope,
  input: ConfirmClosureInput,
): ConfirmClosureResult {
  const fields = checkedFields(input, "confirmClosure의 인자", [
    "requestId",
    "endingId",
    "confirmation",
    "party",
    "evidence",
  ]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  // 확인의 근거는 이 쓰기에 단 근거다.
  const given = checkedConfirmation(scope, {
    confirmation: fields.confirmation,
    ...(fields.party === undefined ? {} : { party: fields.party }),
    ...(fields.evidence === undefined ? {} : { evidence: fields.evidence }),
  });
  const ending = currentEnding(scope, request, fields.endingId);
  if (scope.actor.kind !== "user" && given.kind === "user_decided") {
    throw new LedgerError("requires_user", '"정했다"는 확인은 사용자만 채운다');
  }
  const remaining = remainingConfirmations(
    neededConfirmations(ending.reason, []),
    readConfirmations(scope, requestId),
  );
  // 남은 확인 가운데 이 하나를 채운다. 남은 확인이 아니면 거부한다.
  const slot = remaining.find((candidate) => sameSlot(candidate, given));
  if (slot === undefined) {
    throw unneededConfirmations([given]);
  }
  // 이 쓰기에 단 근거는 모두 이 확인에 단 근거다. 답하면서 채우고 근거를 달지 않았으면 그 답이 근거다.
  const filling = fillConfirmations(scope, [slot], [given], NO_EVIDENCE);
  const closed = remaining.length === 1;
  const closure = { reason: ending.reason, at: scope.at, transferee: ending.transferee };
  applyConfirmations(scope, requestId, filling, closed ? { closure, ending } : null);
  return { closed };
}

function storedClosure(request: Row): Closure {
  return {
    reason: request.closed_reason as ClosedReason,
    at: String(request.closed_at),
    transferee: storedParty(request.closed_transferee),
  };
}

/**
 * 닫힌 요청을 다시 연다. 닫힌 이유와 채워진 확인은 변경 이력에 남고, 끝내기로 한 사유가 없는 열린 요청이 된다.
 * 작업은 바꾸지 않으므로, 닫혀 있는 동안 바로잡은 작업의 상태도 그대로 남는다.
 * - 사용자는 언제든 다시 연다. 다시 연 시각과 그 닫힘에 달았던 근거를 적어 둔다.
 * - 비서는 사용자의 결정이나 직접 확인이 들어 있지 않은 닫힘만, 닫힌 시각보다 원본 시각이 뒤인 판본을 근거로 달아 다시 연다.
 */
export function reopenRequest(scope: WriteScope, input: ReopenRequestInput): void {
  const fields = checkedFields(input, "reopenRequest의 인자", ["requestId", "evidence"]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const evidence = checkedEvidence(scope, fields.evidence);
  if (request.closed_reason === null) {
    throw new LedgerError("request_not_closed", `닫히지 않은 요청이다 (${requestId})`);
  }
  const closure = storedClosure(request);
  const filled = readConfirmations(scope, requestId);
  const byUser = scope.actor.kind === "user";
  if (!byUser) {
    if (!revertibleByAssistant(closure.reason, filled)) {
      throw new LedgerError(
        "user_decision_protected",
        "이관, 맡지 않음, 요청 아님과 사용자가 직접 확인한 것이 든 닫힘은 비서가 다시 열 수 없다",
      );
    }
    if (evidence.revisionTimes.length === 0) {
      throw new LedgerError(
        "evidence_required",
        "비서가 닫힌 요청을 다시 열려면 닫힌 뒤의 판본을 근거로 달아야 한다",
      );
    }
    if (!anyAfter(evidence.revisionTimes, closure.at)) {
      throw new LedgerError(
        "evidence_too_early",
        "다시 여는 근거는 원본 시각이 닫힌 시각보다 뒤인 판본이어야 한다",
      );
    }
  }
  const reverted = byUser ? userRevertPatch(scope, request, filled) : null;
  const columns: (readonly [string, string | null])[] = [
    ["closed_reason", null],
    ["closed_at", null],
    ["closed_transferee", null],
    ...(reverted?.columns ?? []),
  ];
  scope.run(
    `UPDATE requests SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`,
    ...columns.map(([, value]) => value),
    requestId,
  );
  scope.run("DELETE FROM confirmations WHERE request_id = ?", requestId);
  // 다시 열 때 지운 닫힘과 확인은 이전 값에 모두 적는다.
  scope.record({
    target: { kind: "request", id: requestId },
    requestId,
    before: {
      closed: closureSnapshot(closure),
      confirmations: confirmationsSnapshot(filled, true),
      ...reverted?.before,
    },
    after: {
      closed: null,
      confirmations: confirmationsSnapshot(filled, false),
      ...reverted?.after,
    },
    evidence: evidenceJson(evidence),
  });
}

// 닫는 데 채우는 확인. 닫힌 이유마다 정해진 확인을 모두 채워야 요청이 닫힌다.
// 끝내기로 정한 요청에 지금까지 채운 확인과, 닫힌 요청을 닫는 데 채운 확인을 저장한다.
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import {
  answerEvidence,
  type CheckedEvidence,
  checkedEvidence,
  combinedEvidence,
  NO_EVIDENCE,
  revisionEvidence,
} from "./evidence.ts";
import { checkedFields, oneOf } from "./input.ts";
import { checkedParty, partyKey, storedParty } from "./party.ts";
import type { EvidenceInput, EvidenceRef, JsonValue, Party } from "./types.ts";
import type { PromisedOutcome } from "./value.ts";

export const CLOSED_REASONS = [
  "completed",
  "withdrawn",
  "transferred",
  "declined",
  "not_a_request",
] as const;

/** 닫힌 이유. 완료, 철회, 이관, 맡지 않음, 요청 아님이다. */
export type ClosedReason = (typeof CLOSED_REASONS)[number];

export const ENDING_REASONS = ["withdrawn", "declined", "transferred"] as const;

/** 끝내기로 한 사유. 약속한 결과를 이루지 않고 끝내는 이유이고 철회, 맡지 않음, 이관이다. */
export type EndingReason = (typeof ENDING_REASONS)[number];

export const CONFIRMATION_KINDS = [
  "outcome_achieved",
  "result_delivered",
  "withdrawn_by_requester",
  "user_decided",
  "decision_delivered",
  "handover_accepted",
] as const;

/**
 * 확인의 코드. 약속한 일이 이루어졌다(`outcome_achieved`), 결과가 전달됐다(`result_delivered`, 알릴 사람마다),
 * 요청자가 철회했다(`withdrawn_by_requester`), 사용자가 정했다(`user_decided`),
 * 그 결정이 요청자에게 전달됐다(`decision_delivered`), 넘겨받는 쪽이 인수했다(`handover_accepted`)다.
 */
export type ConfirmationKind = (typeof CONFIRMATION_KINDS)[number];

/** 확인을 채운 방식. 쓴 주체가 아니다. 사용자가 판본을 내어 채운 확인은 `evidence`다. */
export type FilledBy = "evidence" | "user";

/**
 * 닫힌 이유마다 필요한 확인. 스펙의 "닫기" 표다.
 * `result_delivered`는 결과를 알릴 사람마다 하나씩이고, 알릴 사람이 없으면 필요하지 않다.
 */
export const NEEDED_CONFIRMATIONS: Readonly<Record<ClosedReason, readonly ConfirmationKind[]>> = {
  completed: ["outcome_achieved", "result_delivered"],
  not_a_request: ["user_decided"],
  withdrawn: ["withdrawn_by_requester"],
  declined: ["user_decided", "decision_delivered"],
  transferred: ["user_decided", "decision_delivered", "handover_accepted"],
};

/** 사람마다 채우는 확인. */
const PER_PARTY: ConfirmationKind = "result_delivered";

/** 사용자의 결정이 든 이유. 이 이유의 사유와 닫힘은 비서가 세우거나 되돌릴 수 없다. */
const USER_DECISIONS: readonly ClosedReason[] = ["declined", "transferred", "not_a_request"];

/** 채워야 하는 확인 하나. 사람마다 채우는 확인이면 그 사람이 함께 있다. */
export type ConfirmationSlot = {
  readonly kind: ConfirmationKind;
  /** 사람마다 채우는 확인이면 그 사람의 주체 키, 아니면 빈 문자열. */
  readonly partyKey: string;
  readonly party: Party | null;
};

/** 채운 확인 하나. */
export type FilledConfirmation = ConfirmationSlot & {
  readonly filledBy: FilledBy;
  /** 채운 근거 참조들. */
  readonly evidence: readonly EvidenceRef[];
  /** 채운 근거 가운데 가장 늦은 시각. 사용자가 확인한 것이면 null. */
  readonly evidenceAt: string | null;
  readonly filledAt: string;
};

/** 쓰기가 받는 확인 하나. */
export type ConfirmationInput = {
  /** 어느 확인인지. */
  readonly confirmation: ConfirmationKind;
  /** 결과가 전달됐다는 확인(`result_delivered`)이면 전달받은 사람. 약속한 결과의 알릴 사람 가운데 하나다. */
  readonly party?: Party;
  /**
   * 이 확인을 채우는 근거. 비서는 판본을 달아야 한다. 사용자가 판본 없이 내면 직접 확인한 것이고,
   * 사용자 확인으로 남는다. 답하면서 쓰는 쓰기에서는 근거를 달지 않은 확인이 그 답으로 채워진다.
   */
  readonly evidence?: readonly EvidenceInput[];
};

/** 형태를 확인한 확인 하나. */
export type GivenConfirmation = ConfirmationSlot & { readonly evidence: CheckedEvidence };

/** 약속한 결과의 결과를 알릴 사람들. 약속한 결과가 비어 있으면 없다. */
export function notifiedParties(request: Row): readonly Party[] {
  return typeof request.promise === "string"
    ? (JSON.parse(request.promise) as PromisedOutcome).notify
    : [];
}

/** 그 이유로 닫는 데 필요한 확인들. 표의 순서다. */
export function neededConfirmations(
  reason: ClosedReason,
  notify: readonly Party[],
): ConfirmationSlot[] {
  return NEEDED_CONFIRMATIONS[reason].flatMap((kind): ConfirmationSlot[] =>
    kind === PER_PARTY
      ? notify.map((party) => ({ kind, partyKey: partyKey(party), party }))
      : [{ kind, partyKey: "", party: null }],
  );
}

export function sameSlot(a: ConfirmationSlot, b: ConfirmationSlot): boolean {
  return a.kind === b.kind && a.partyKey === b.partyKey;
}

/** 필요한 확인에서 이미 채운 것을 뺀, 남은 확인. */
export function remainingConfirmations(
  needed: readonly ConfirmationSlot[],
  filled: readonly ConfirmationSlot[],
): ConfirmationSlot[] {
  return needed.filter((slot) => !filled.some((done) => sameSlot(done, slot)));
}

/**
 * 비서가 그 사유를 거두거나 그 닫힘을 다시 열 수 있는지. 맡지 않음, 이관, 요청 아님은 사용자의 결정이고,
 * 사용자가 직접 확인한 것이 하나라도 든 철회와 완료도 비서가 되돌릴 수 없다.
 */
export function revertibleByAssistant(
  reason: ClosedReason,
  filled: readonly FilledConfirmation[],
): boolean {
  return !USER_DECISIONS.includes(reason) && filled.every((done) => done.filledBy !== "user");
}

/** 오류와 변경 이력에서 확인 하나를 가리키는 이름. 사람마다 채우는 확인이면 그 사람의 주체 키가 붙는다. */
export function slotName(slot: ConfirmationSlot): string {
  return slot.partyKey === "" ? slot.kind : `${slot.kind}:${slot.partyKey}`;
}

/** 밖에서 받은 확인 하나의 형태를 확인한다. 근거로 달 수 있는 것인지도 함께 본다. */
export function checkedConfirmation(scope: WriteScope, value: unknown): GivenConfirmation {
  const fields = checkedFields(value, "확인", ["confirmation", "party", "evidence"]);
  const kind = oneOf(fields.confirmation, "확인(confirmation)", CONFIRMATION_KINDS);
  // 보고 근거는 "약속한 일이 이루어졌다"는 확인에만 직접 달 수 있다.
  const evidence = checkedEvidence(scope, fields.evidence, {
    artifacts: kind === "outcome_achieved",
  });
  if (kind !== PER_PARTY) {
    if (fields.party !== undefined) {
      throw new LedgerError(
        "invalid_argument",
        `사람(party)은 결과가 전달됐다는 확인(${PER_PARTY})에만 적는다`,
      );
    }
    return { kind, partyKey: "", party: null, evidence };
  }
  if (fields.party === undefined) {
    throw new LedgerError(
      "invalid_argument",
      `결과가 전달됐다는 확인(${PER_PARTY})은 전달받은 사람(party)을 적는다`,
    );
  }
  const party = checkedParty(fields.party, "결과를 전달받은 사람");
  return { kind, partyKey: partyKey(party), party, evidence };
}

/**
 * 확인 하나를 채운 모습을 만든다. `evidence`는 그 확인을 채우는 근거로 고른 것이다.
 * - 비서는 근거로만 채운다. 근거는 판본이고, "약속한 일이 이루어졌다"는 확인에만 보고 근거도 쓸 수 있다(그 판정의
 *   조건은 `assertVerdictAllows`가 본다). "정했다"는 확인은 사용자만 채운다.
 * - 사용자가 판본이나 보고 근거만 내어 채운 확인은 근거로 채운 확인이다. 보고 근거는 "약속한 일이 이루어졌다"는
 *   확인에만 낼 수 있다(`checkedConfirmation`).
 * - 사용자가 판본도 보고 근거도 없이 냈거나, 사용자 확인이나 확인할 사항의 답이 든 확인은 사용자 확인이다.
 * - "정했다"는 확인은 사용자의 결정이므로 판본을 함께 내도 사용자 확인이다.
 * - 사용자가 끝났다고 직접 표시해 채우는 확인(`direct`)은 모두 사용자 확인이다. 직접 표시는 사용자가 완료로 닫으면서
 *   확인과 근거를 하나도 내지 않은 경우뿐이어서, 이 확인에 드는 근거는 답하면서 닫을 때의 그 답밖에 없다.
 *
 * 사용자 확인으로 채운 확인에 남기는 근거는 이렇다. 낸 근거는 종류마다 각각 남긴다.
 * - 판본과 답은 낸 그대로 남긴다.
 * - 사용자 확인을 밝혀 냈으면, 그 자리에 어느 확인인지(사람마다 채우는 확인이면 주체 키도) 적은 사용자 확인을 남긴다.
 *   답과 함께 냈어도 둘 다 남긴다.
 * - 사용자 확인도 답도 내지 않았으면 직접 확인한 것이므로, 어느 확인인지 적은 사용자 확인을 더한다.
 * - 답만 냈으면 그 답이 근거이고, 사용자 확인은 더하지 않는다.
 */
function filledConfirmation(
  scope: WriteScope,
  slot: ConfirmationSlot,
  evidence: CheckedEvidence,
  direct: boolean,
): FilledConfirmation {
  const base = { kind: slot.kind, partyKey: slot.partyKey, party: slot.party, filledAt: scope.at };
  if (scope.actor.kind !== "user") {
    if (slot.kind === "user_decided") {
      throw new LedgerError("requires_user", '"정했다"는 확인은 사용자만 채운다');
    }
    // 판본이 있어야 한다. "약속한 일이 이루어졌다"는 확인은 조건을 채운 보고 근거로도 채운다.
    if (evidence.revisions.length + evidence.artifacts.length === 0) {
      throw new LedgerError(
        "evidence_required",
        `비서는 근거 판본 없이 확인을 채울 수 없다 (${slotName(slot)})`,
      );
    }
    return {
      ...base,
      filledBy: "evidence",
      evidence: evidence.refs,
      evidenceAt: evidence.latestAt,
    };
  }
  const stated = evidence.refs.some((ref) => ref.kind === "user_confirmation");
  const answered = evidence.refs.some((ref) => ref.kind === "answer");
  const byWord = stated || answered;
  if (
    !direct &&
    slot.kind !== "user_decided" &&
    !byWord &&
    evidence.revisions.length + evidence.artifacts.length > 0
  ) {
    return {
      ...base,
      filledBy: "evidence",
      evidence: evidence.refs,
      evidenceAt: evidence.latestAt,
    };
  }
  // 이 확인을 채운 사용자 확인은 어느 확인인지와 함께 남긴다.
  const confirmed: EvidenceRef = {
    kind: "user_confirmation",
    confirmation: slot.kind,
    ...(slot.partyKey === "" ? {} : { partyKey: slot.partyKey }),
  };
  const refs = evidence.refs.map((ref) => (ref.kind === "user_confirmation" ? confirmed : ref));
  return {
    ...base,
    filledBy: "user",
    evidence: byWord ? refs : [...refs, confirmed],
    evidenceAt: null,
  };
}

/** 쓰기 하나가 확인을 채운 결과. 확인의 줄, 그 쓰기의 변경 건, 사용자가 되돌릴 때의 근거가 모두 이 결과에서 나온다. */
export type Filling = {
  /** 채운 확인들. 채워야 하는 확인의 순서다. 확인마다 그 확인을 채운 근거가 들어 있다. */
  readonly filled: readonly FilledConfirmation[];
  /**
   * 그 쓰기의 변경 건에 남기는 근거. 확인들을 채운 근거와, 쓰기에 냈지만 어느 확인도 채우지 않은 근거다.
   * 같은 근거는 한 번만 넣는다. 답하면서 쓰는 쓰기의 그 답은 쓰기의 틀이 변경 건마다 따로 붙인다.
   */
  readonly written: readonly EvidenceRef[];
};

/**
 * 쓰기에 낸 근거 가운데 어느 것이 어느 확인을 채웠고 어느 것이 어디에도 쓰이지 않았는지를 정하고,
 * 채워야 하는 확인들(`slots`)을 채운 모습을 만든다. 저장하지는 않는다.
 * 확인을 채우는 쓰기(`setEnding`, `confirmClosure`, `closeRequest`)가 모두 이 함수 하나를 쓴다.
 *
 * `given`은 받은 확인들이고 확인마다 따로 단 근거가 있다. `shared`는 쓰기 전체에 단 근거다.
 * 확인 하나의 근거만 받는 쓰기는 그 근거를 그 확인에 따로 단 근거로 넘기고 `shared`는 비운다.
 *
 * 받은 확인을 먼저 가린다.
 * - 채울 것이 아닌 확인(그 이유에 필요하지 않거나 이미 채운 것)을 내면 거부한다.
 * - "정했다"는 확인은 사용자의 쓰기 자체가 그 결정이므로, 따로 내지 않아도 채운다.
 * - `direct`이면 사용자가 끝났다고 직접 표시한 것이다. 모두 직접 확인한 것으로 채운다.
 * - 그 밖에 빠진 확인이 하나라도 있으면 거부한다.
 *
 * 확인마다 그 확인을 채우는 근거는 이렇게 고른다. 판본 하나로 여러 확인을 채울 수 있다.
 * - 그 확인에 근거를 따로 달았으면 그 근거와 쓰기 전체에 단 판본으로 채운 것이다. 쓰기 전체에 단 사용자 확인과 답,
 *   답하면서 쓰는 쓰기의 그 답은 이 확인을 채운 근거로 세지 않는다. 그 답을 이 확인에 직접 달았을 때만 센다.
 * - 근거를 따로 달지 않았으면 쓰기 전체에 단 근거 모두와, 답하면서 쓰는 쓰기이면 그 답으로 채운 것이다.
 *
 * 쓰기 전체에 단 근거 가운데 어느 확인도 채우지 않은 것은 변경 건에 낸 그대로 남긴다.
 * - 판본과 답은 언제나 남긴다. 확인을 채웠으면 그 확인의 근거와 같은 참조라 한 번만 남는다.
 * - 사용자 확인은 근거를 따로 달지 않은 확인이 하나라도 있으면 그 확인에 어느 확인인지와 함께 적혀 있다.
 *   그런 확인이 없으면(채우는 확인마다 자기 근거가 있거나 채우는 확인이 없으면) 일반 사용자 확인 참조로 남긴다.
 */
export function fillConfirmations(
  scope: WriteScope,
  slots: readonly ConfirmationSlot[],
  given: readonly GivenConfirmation[],
  shared: CheckedEvidence,
  direct = false,
): Filling {
  for (const [index, one] of given.entries()) {
    if (given.findIndex((other) => sameSlot(other, one)) !== index) {
      throw new LedgerError("invalid_argument", `같은 확인을 두 번 냈다 (${slotName(one)})`);
    }
  }
  const unneeded = given.filter((one) => !slots.some((slot) => sameSlot(slot, one)));
  if (unneeded.length > 0) {
    throw unneededConfirmations(unneeded);
  }
  const byUser = scope.actor.kind === "user";
  const implied = (slot: ConfirmationSlot): boolean =>
    byUser && (direct || slot.kind === "user_decided");
  const missing = slots.filter(
    (slot) => !implied(slot) && !given.some((one) => sameSlot(one, slot)),
  );
  if (missing.length > 0) {
    throw new LedgerError(
      "confirmation_missing",
      `닫는 데 필요한 확인이 빠졌다 (${missing.map(slotName).join(", ")})`,
      missing.map(slotName),
    );
  }

  const sharedRevisions = revisionEvidence(shared);
  const sharedWithAnswer = combinedEvidence(shared, answerEvidence(scope));
  // 쓰기 전체에 단 사용자 확인과 답이 채운 확인이 있는지. 근거를 따로 달지 않은 확인이 그렇다.
  let sharedWordsUsed = false;
  const filled = slots.map((slot) => {
    const own = given.find((one) => sameSlot(one, slot))?.evidence ?? NO_EVIDENCE;
    const hasOwn = own.refs.length > 0;
    sharedWordsUsed ||= !hasOwn;
    return filledConfirmation(
      scope,
      slot,
      hasOwn ? combinedEvidence(sharedRevisions, own) : sharedWithAnswer,
      direct,
    );
  });
  const unused = sharedWordsUsed
    ? shared.refs.filter((ref) => ref.kind !== "user_confirmation")
    : shared.refs;
  return { filled, written: evidenceOf(filled, ...unused) };
}

/** 채울 것이 아닌 확인을 냈을 때의 오류. 그 이유에 필요하지 않거나 이미 채운 확인이다. */
export function unneededConfirmations(unneeded: readonly ConfirmationSlot[]): LedgerError {
  return new LedgerError(
    "confirmation_not_needed",
    `채울 확인이 아니다. 그 이유에 필요하지 않거나 이미 채웠다 (${unneeded.map(slotName).join(", ")})`,
    unneeded.map(slotName),
  );
}

/** 저장한 확인 한 줄을 읽는다. */
export function storedConfirmation(row: Row): FilledConfirmation {
  return {
    kind: row.kind as ConfirmationKind,
    partyKey: String(row.party_key),
    party: storedParty(row.party),
    filledBy: row.filled_by as FilledBy,
    evidence: JSON.parse(String(row.evidence)) as EvidenceRef[],
    evidenceAt: (row.evidence_at as string | null) ?? null,
    filledAt: String(row.filled_at),
  };
}

/** 요청의 확인들을 채운 순서대로 읽는 조회. */
export const CONFIRMATIONS_SQL = "SELECT * FROM confirmations WHERE request_id = ? ORDER BY rowid";

/** 그 요청에 지금까지 채운 확인들. 채운 순서다. */
export function readConfirmations(scope: WriteScope, requestId: string): FilledConfirmation[] {
  return scope.all(CONFIRMATIONS_SQL, requestId).map(storedConfirmation);
}

export function saveConfirmation(
  scope: WriteScope,
  requestId: string,
  filled: FilledConfirmation,
): void {
  scope.run(
    `INSERT INTO confirmations
       (request_id, kind, party_key, party, filled_by, evidence, evidence_at, filled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    requestId,
    filled.kind,
    filled.partyKey,
    filled.party === null ? null : JSON.stringify(filled.party),
    filled.filledBy,
    JSON.stringify(filled.evidence),
    filled.evidenceAt,
    filled.filledAt,
  );
}

/** 변경 이력에 적는 확인 하나의 모습. */
function confirmationSnapshot(filled: FilledConfirmation): JsonValue {
  return {
    confirmation: filled.kind,
    party: filled.party === null ? null : { ...filled.party },
    filledBy: filled.filledBy,
    evidence: filled.evidence.map((ref) => ({ ...ref })),
    evidenceAt: filled.evidenceAt,
    filledAt: filled.filledAt,
  };
}

/**
 * 변경 이력에 적는, 한 쓰기에서 채우거나 지운 확인들. 확인의 이름마다 그 모습을 적는다.
 * 채운 쓰기는 이전 값에 null을, 지운 쓰기는 새 값에 null을 적어 바뀐 확인만 드러낸다.
 */
export function confirmationsSnapshot(
  confirmations: readonly FilledConfirmation[],
  present: boolean,
): JsonValue {
  return Object.fromEntries(
    confirmations.map((filled) => [
      slotName(filled),
      present ? confirmationSnapshot(filled) : null,
    ]),
  );
}

/** 확인들에 단 근거 참조를 하나로 모은다. 같은 근거는 한 번만 넣는다. */
export function evidenceOf(
  confirmations: readonly FilledConfirmation[],
  ...more: readonly EvidenceRef[]
): EvidenceRef[] {
  const refs = new Map<string, EvidenceRef>();
  for (const ref of [...confirmations.flatMap((filled) => filled.evidence), ...more]) {
    refs.set(JSON.stringify(ref), ref);
  }
  return [...refs.values()];
}

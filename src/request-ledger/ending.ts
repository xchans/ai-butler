// 끝내기로 한 사유와 계속하라는 지시.
// 끝내기로 한 사유는 약속한 결과를 이루지 않고 끝내기로 한 열린 요청에 붙는 값이다. 정할 때마다 식별자를 붙이고,
// 거두면 줄과 그때까지 채운 확인을 지워 변경 이력에만 남긴다.
import type { Row, WriteScope } from "./changes.ts";
import {
  type ConfirmationSlot,
  confirmationsSnapshot,
  ENDING_REASONS,
  type EndingReason,
  evidenceOf,
  type FilledConfirmation,
  fillConfirmations,
  readConfirmations,
  revertibleByAssistant,
  saveConfirmation,
} from "./confirmation.ts";
import { LedgerError } from "./errors.ts";
import {
  type CheckedEvidence,
  checkedEvidence,
  evidenceJson,
  NO_EVIDENCE,
  overruledIds,
  timedEvidence,
} from "./evidence.ts";
import { checkedFields, oneOf, requiredText } from "./input.ts";
import { existingRequest, existingTask } from "./lookup.ts";
import { anyAfter, evidenceSinceRevert } from "./ordering.ts";
import { checkedParty, storedParty } from "./party.ts";
import type { WriteGrounds } from "./request.ts";
import type { EvidenceRef, JsonValue, Party } from "./types.ts";

export type SetEndingInput = WriteGrounds & {
  readonly requestId: string;
  /**
   * 끝내기로 한 사유. 비서는 철회만 정한다.
   * 쓰기에 적는 사유(`reason`)는 왜 그렇게 정했는지 남기는 글이고, 이 값과 다르다.
   */
  readonly endingReason: EndingReason;
  /** 이관이면 넘겨받는 쪽. 이관에만 적고, 이관이면 꼭 적는다. */
  readonly transferee?: Party | null;
};

export type SetEndingResult = {
  /** 이 결정의 식별자. `confirmClosure`, `closeRequest`, `clearEnding`이 이 값으로 결정을 가리킨다. */
  readonly id: string;
};

export type ClearEndingInput = WriteGrounds & {
  readonly requestId: string;
  /** 거둘 결정. 지금의 결정이 아니면 거부한다. */
  readonly endingId: string;
};

export type SetContinueInput = WriteGrounds & {
  readonly taskId: string;
  /** 계속하라는 지시. true면 걸고 false면 푼다. */
  readonly keepGoing: boolean;
};

/** 열린 요청에 지금 걸려 있는 끝내기로 한 사유. */
export type Ending = {
  readonly id: string;
  readonly reason: EndingReason;
  /** 이관이면 넘겨받는 쪽. */
  readonly transferee: Party | null;
  readonly decidedAt: string;
  /** 정한 쓰기 순번. 이보다 먼저 더한 끝나지 않은 작업이 멈춰야 하는 작업이다. */
  readonly decidedSeq: number;
};

export function storedEnding(row: Row): Ending {
  return {
    id: String(row.id),
    reason: row.reason as EndingReason,
    transferee: storedParty(row.transferee),
    decidedAt: String(row.decided_at),
    decidedSeq: Number(row.decided_seq),
  };
}

/** 그 요청에 지금 걸려 있는 끝내기로 한 사유. 없으면 null. */
export function readEnding(scope: WriteScope, requestId: string): Ending | null {
  const row = scope.get("SELECT * FROM endings WHERE request_id = ?", requestId);
  return row === undefined ? null : storedEnding(row);
}

/** 변경 이력에 적는 모습. */
export function endingSnapshot(ending: Ending): JsonValue {
  return {
    id: ending.id,
    reason: ending.reason,
    transferee: ending.transferee === null ? null : { ...ending.transferee },
    decidedAt: ending.decidedAt,
    // 그 결정보다 먼저 더한 작업을 가리는 값이다. 사유의 줄을 지운 뒤에도 이전 값에서 알 수 있게 적는다.
    decidedSeq: ending.decidedSeq,
  };
}

/** 닫힌 요청이면 거부한다. 닫는 데 쓰는 쓰기 가운데 닫힌 요청이 대상인 것은 다시 열기뿐이다. */
export function assertNotClosed(request: Row): void {
  if (request.closed_reason !== null) {
    throw new LedgerError(
      "request_closed",
      `닫힌 요청에는 할 수 없는 쓰기다 (${String(request.id)}). 먼저 다시 연다`,
    );
  }
}

/**
 * 쓰기가 가리킨 결정이 그 요청의 지금 결정인지 확인하고 돌려준다. 지금의 결정이 아니면 거부한다.
 * 거뒀다가 다시 정한 요청에 예전 결정의 확인이나 거두기가 늦게 들어와도 반영되지 않는다.
 */
export function currentEnding(scope: WriteScope, request: Row, endingId: unknown): Ending {
  const id = requiredText(endingId, "endingId");
  assertNotClosed(request);
  const ending = readEnding(scope, String(request.id));
  if (ending === null || ending.id !== id) {
    throw new LedgerError(
      "ending_not_current",
      ending === null
        ? `끝내기로 정하지 않은 요청이다. 가리킨 결정(${id})은 이미 거뒀거나 없는 결정이다`
        : `가리킨 결정(${id})이 그 요청의 지금 결정(${ending.id})이 아니다`,
    );
  }
  return ending;
}

/** 넘겨받는 쪽의 형태를 확인한다. 이관이면 꼭 있어야 하고, 이관이 아니면 적을 수 없다. */
export function checkedTransferee(reason: unknown, value: unknown): Party | null {
  const given = value !== undefined && value !== null;
  if (reason !== "transferred") {
    if (given) {
      throw new LedgerError("invalid_argument", "넘겨받는 쪽(transferee)은 이관에만 적는다");
    }
    return null;
  }
  if (!given) {
    throw new LedgerError("invalid_argument", "이관이면 넘겨받는 쪽(transferee)을 적는다");
  }
  return checkedParty(value, "넘겨받는 쪽");
}

/** 맡지 않음과 이관은 요청자가 정해져 있어야 끝내기로 정하거나 닫을 수 있다. */
export function assertRequesterKnown(request: Row, reason: unknown): void {
  if ((reason === "declined" || reason === "transferred") && request.requester === null) {
    throw new LedgerError(
      "requester_required",
      "맡지 않음과 이관은 요청자가 정해져 있어야 끝내기로 정하거나 닫을 수 있다",
    );
  }
}

/** 사용자가 거둔 사유나 다시 연 닫힘에 달았던 근거 참조들. */
function overruledEvidence(request: Row): EvidenceRef[] {
  return JSON.parse(String(request.overruled_evidence)) as EvidenceRef[];
}

/**
 * 사용자가 되돌린 뒤의 검사. 사용자가 요청을 다시 열었거나 사유를 거뒀으면, 그 뒤에 비서가 끝내기로 정하지 않은
 * 그 요청을 닫거나 끝내기로 정할 때 단 근거 가운데 적어도 하나는 시각이 사용자가 되돌린 시각보다 뒤여야 한다.
 * 사용자가 되돌린 결정에 달았던 근거는 시각이 어떻게 적혀 있든 이 하나로 세지 않는다.
 * 결정을 세우는 쓰기에만 한다. 세운 결정을 마무리하는 쓰기는 다시 검사하지 않는다.
 */
export function assertNewSinceUserRevert(request: Row, evidence: CheckedEvidence): void {
  if (typeof request.user_reverted_at !== "string") {
    return;
  }
  const since = evidenceSinceRevert(
    timedEvidence(evidence),
    request.user_reverted_at,
    overruledIds(overruledEvidence(request)),
  );
  if (since === "none_after") {
    throw new LedgerError(
      "evidence_too_early",
      "사용자가 요청을 다시 열었거나 사유를 거뒀으면, 비서가 다시 닫거나 끝내기로 정할 때 단 근거 가운데 적어도 하나는 시각이 그 뒤여야 한다",
    );
  }
  if (since === "only_overruled") {
    throw new LedgerError(
      "evidence_overruled",
      "사용자가 거둔 사유나 다시 연 닫힘에 달았던 근거만으로는 다시 닫거나 끝내기로 정할 수 없다",
    );
  }
}

/** 한 쓰기에서 요청의 컬럼과 변경 이력에 함께 적을 것. */
export type RequestPatch = {
  readonly columns: readonly (readonly [string, string | null])[];
  readonly before: { readonly [key: string]: JsonValue };
  readonly after: { readonly [key: string]: JsonValue };
};

/**
 * 그 요청의 지금 결정(걸려 있는 사유나 지금의 닫힘)을 세우거나 닫은 쓰기에 단 근거 참조들.
 * 그 요청을 대상으로 한 닫는 쓰기의 변경 이력을 뒤에서부터 읽어, 앞선 결정을 되돌린 건(사유를 거둔 것과 다시 연 것)을
 * 만나기 전까지에서 두 가지 건의 근거를 모은다. 그 전의 다른 결정에 단 근거는 들지 않는다.
 * - 그 결정을 세운 쓰기(`setEnding`)의 건.
 * - 실제로 닫은 쓰기의 건. 새 값에 닫힘이 생긴 건이다. 한 번에 닫거나 끝내기로 정한 요청을 닫은 `closeRequest`와,
 *   마지막 확인을 채워 닫은 `confirmClosure`다. 확인을 채우지 않고 닫는 쓰기에만 단 근거(철회로 정한 요청을
 *   닫으면서 단 판본)도 여기에 든다.
 * 닫지 않고 확인 하나만 채운 `confirmClosure`의 건은 들지 않는다. 그 확인을 채운 근거는 확인의 줄에 있고,
 * 그 건에만 있는 근거(자기 판본을 단 확인을 답하면서 채웠을 때의 그 답)는 결정을 세우거나 닫은 쓰기의 근거가 아니다.
 */
function decisionEvidence(scope: WriteScope, requestId: string): EvidenceRef[] {
  const entries = scope.all(
    `SELECT action, after_value, evidence FROM changes
      WHERE target_kind = 'request' AND target_id = ?
        AND action IN ('setEnding', 'confirmClosure', 'closeRequest', 'clearEnding', 'reopenRequest')
      ORDER BY seq DESC`,
    requestId,
  );
  const refs: EvidenceRef[] = [];
  for (const entry of entries) {
    if (entry.action === "clearEnding" || entry.action === "reopenRequest") {
      break;
    }
    const after = JSON.parse(String(entry.after_value)) as { closed?: JsonValue } | null;
    const closes = after?.closed !== undefined && after.closed !== null;
    if (entry.action === "setEnding" || closes) {
      refs.unshift(...(JSON.parse(String(entry.evidence)) as EvidenceRef[]));
    }
  }
  return refs;
}

/**
 * 사용자가 사유를 거두거나 요청을 다시 열 때 적어 두는 것. 되돌린 시각과, 그 결정에 달았던 근거 참조다.
 * 그 결정의 확인을 채운 근거(`reverted`)와, 그 결정을 세우거나 닫은 쓰기에 단 근거를 모두 넣는다.
 * 되돌리는 쓰기 자체에 단 근거는 넣지 않는다. 그 변경 이력을 남기기 전에 부른다.
 * 비서가 같은 근거만 다시 내어 닫거나 끝내기로 정하지 못하게 하려는 것이다.
 */
export function userRevertPatch(
  scope: WriteScope,
  request: Row,
  reverted: readonly FilledConfirmation[],
): RequestPatch {
  const before = overruledEvidence(request);
  const known = new Set(before.map((ref) => JSON.stringify(ref)));
  const added = evidenceOf(reverted, ...decisionEvidence(scope, String(request.id))).filter(
    (ref) => !known.has(JSON.stringify(ref)),
  );
  const after = [...before, ...added];
  const copy = (refs: readonly EvidenceRef[]): JsonValue => refs.map((ref) => ({ ...ref }));
  return {
    columns: [
      ["user_reverted_at", scope.at],
      ...(added.length > 0 ? ([["overruled_evidence", JSON.stringify(after)]] as const) : []),
    ],
    before: {
      userRevertedAt: (request.user_reverted_at as string | null) ?? null,
      ...(added.length > 0 ? { overruledEvidence: copy(before) } : {}),
    },
    after: {
      userRevertedAt: scope.at,
      ...(added.length > 0 ? { overruledEvidence: copy(after) } : {}),
    },
  };
}

/**
 * 그 요청의 작업에 걸린 계속하라는 지시를 지운다. 사유를 거두거나 요청을 닫으면 지워진다.
 * 지운 작업마다 변경 이력을 한 건 남긴다.
 */
export function clearKeepGoing(scope: WriteScope, requestId: string): void {
  const kept = scope.all(
    "SELECT id FROM tasks WHERE request_id = ? AND keep_going = 1 ORDER BY added_seq, rowid",
    requestId,
  );
  for (const task of kept) {
    const taskId = String(task.id);
    scope.run("UPDATE tasks SET keep_going = 0 WHERE id = ?", taskId);
    scope.record({
      target: { kind: "task", id: taskId },
      requestId,
      before: { keepGoing: true },
      after: { keepGoing: false },
    });
  }
}

/**
 * 끝내기로 한 사유를 적는다. 끝내기로 정하지 않은 열린 요청이 대상이다.
 * 철회는 철회 확인이, 맡지 않음과 이관은 "정했다"는 확인이 이때 채워진다.
 * - 사용자는 어느 사유든 정한다. 철회는 판본이나 직접 확인으로 채우고, 이관이면 넘겨받는 쪽을 적는다.
 * - 비서는 철회만, 철회한 판본을 근거로 달아 정한다. 사용자가 되돌린 뒤라면 그 뒤의 판본이 있어야 한다.
 * 나머지 확인이 남았으면 요청은 닫히지 않고 끝내기로 정한 요청으로 남는다.
 */
export function setEnding(scope: WriteScope, input: SetEndingInput): SetEndingResult {
  const fields = checkedFields(input, "setEnding의 인자", [
    "requestId",
    "endingReason",
    "transferee",
    "evidence",
  ]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const reason = oneOf(fields.endingReason, "끝내기로 한 사유(endingReason)", ENDING_REASONS);
  const evidence = checkedEvidence(scope, fields.evidence);
  assertNotClosed(request);
  const current = readEnding(scope, requestId);
  if (current !== null) {
    throw new LedgerError(
      "ending_in_effect",
      `이미 끝내기로 정한 요청이다 (${current.reason}). 사유나 넘겨받는 쪽을 바꾸려면 먼저 사유를 거두고 다시 정한다`,
    );
  }
  const byUser = scope.actor.kind === "user";
  if (!byUser && reason !== "withdrawn") {
    throw new LedgerError(
      "requires_user",
      "맡지 않음과 이관은 사용자의 결정이다. 비서는 철회만 끝내기로 정할 수 있다",
    );
  }
  const transferee = checkedTransferee(reason, fields.transferee);
  assertRequesterKnown(request, reason);
  // 이때 채우는 확인은 하나다. 이 쓰기에 단 근거는 모두 그 확인에 단 근거다.
  // 답하면서 정하고 근거를 달지 않았으면 그 답이 근거다.
  const slot: ConfirmationSlot = {
    kind: reason === "withdrawn" ? "withdrawn_by_requester" : "user_decided",
    partyKey: "",
    party: null,
  };
  const { filled, written } = fillConfirmations(
    scope,
    [slot],
    [{ ...slot, evidence }],
    NO_EVIDENCE,
  );
  if (!byUser) {
    assertNewSinceUserRevert(request, evidence);
  }
  const ending: Ending = {
    id: scope.newId(),
    reason,
    transferee,
    decidedAt: scope.at,
    decidedSeq: scope.seq,
  };
  scope.run(
    `INSERT INTO endings (id, request_id, reason, transferee, decided_at, decided_seq)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ending.id,
    requestId,
    reason,
    transferee === null ? null : JSON.stringify(transferee),
    ending.decidedAt,
    ending.decidedSeq,
  );
  for (const one of filled) {
    saveConfirmation(scope, requestId, one);
  }
  scope.record({
    target: { kind: "request", id: requestId },
    requestId,
    before: { ending: null, confirmations: confirmationsSnapshot(filled, false) },
    after: { ending: endingSnapshot(ending), confirmations: confirmationsSnapshot(filled, true) },
    evidence: written.map((ref) => ({ ...ref })),
  });
  return { id: ending.id };
}

/**
 * 끝내기로 한 사유를 거둔다. 채운 확인은 변경 이력에만 남고, 멈춰야 함이던 작업은 원래 표시로 돌아가며,
 * 계속하라는 지시는 지워진다.
 * - 사용자는 언제든 거둔다. 거둔 시각과 그 결정에 달았던 근거를 적어 둔다.
 * - 비서는 판본으로 확인한 철회만, 그 철회 판본보다 원본 시각이 뒤인 판본을 근거로 달아 거둔다.
 *   맡지 않음과 이관, 사용자가 직접 확인한 것이 든 철회는 거둘 수 없다.
 */
export function clearEnding(scope: WriteScope, input: ClearEndingInput): void {
  const fields = checkedFields(input, "clearEnding의 인자", ["requestId", "endingId", "evidence"]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const ending = currentEnding(scope, request, fields.endingId);
  const evidence = checkedEvidence(scope, fields.evidence);
  const filled = readConfirmations(scope, requestId);
  const byUser = scope.actor.kind === "user";
  if (!byUser) {
    if (!revertibleByAssistant(ending.reason, filled)) {
      throw new LedgerError(
        "user_decision_protected",
        "맡지 않음과 이관, 사용자가 직접 확인한 것이 든 철회는 비서가 거둘 수 없다",
      );
    }
    if (evidence.revisionTimes.length === 0) {
      throw new LedgerError(
        "evidence_required",
        "비서가 철회의 사유를 거두려면 그 철회 판본보다 뒤의 판본을 근거로 달아야 한다",
      );
    }
    // 철회의 확인을 채운 근거 가운데 가장 늦은 시각과 비교한다.
    const withdrawnAt = filled.find((done) => done.kind === "withdrawn_by_requester")?.evidenceAt;
    if (typeof withdrawnAt !== "string" || !anyAfter(evidence.revisionTimes, withdrawnAt)) {
      throw new LedgerError(
        "evidence_too_early",
        "철회의 사유를 거두는 근거는 원본 시각이 그 철회 판본보다 뒤인 판본이어야 한다",
      );
    }
  }
  scope.run("DELETE FROM endings WHERE id = ?", ending.id);
  scope.run("DELETE FROM confirmations WHERE request_id = ?", requestId);
  const reverted = byUser ? userRevertPatch(scope, request, filled) : null;
  if (reverted !== null) {
    scope.run(
      `UPDATE requests SET ${reverted.columns.map(([column]) => `${column} = ?`).join(", ")}
        WHERE id = ?`,
      ...reverted.columns.map(([, value]) => value),
      requestId,
    );
  }
  // 거둘 때 지운 사유와 확인은 이전 값에 모두 적는다.
  scope.record({
    target: { kind: "request", id: requestId },
    requestId,
    before: {
      ending: endingSnapshot(ending),
      confirmations: confirmationsSnapshot(filled, true),
      ...reverted?.before,
    },
    after: {
      ending: null,
      confirmations: confirmationsSnapshot(filled, false),
      ...reverted?.after,
    },
    evidence: evidenceJson(evidence),
  });
  clearKeepGoing(scope, requestId);
}

/**
 * 계속하라는 지시를 걸거나 푼다. 사용자만 쓴다. 끝내기로 정한 요청의 작업이 대상이다.
 * 끝내기로 정하기 전에 더한 끝나지 않은 작업은 멈춰야 하는 작업이 되는데, 이 지시가 걸린 작업은 거기서 빠진다.
 * 지금 값과 같으면 바뀌는 것이 없어 변경 이력을 남기지 않는다.
 */
export function setContinue(scope: WriteScope, input: SetContinueInput): void {
  const fields = checkedFields(input, "setContinue의 인자", ["taskId", "keepGoing", "evidence"]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "계속하라는 지시는 사용자만 걸고 풀 수 있다");
  }
  const task = existingTask(scope, fields.taskId);
  const taskId = String(task.id);
  if (typeof fields.keepGoing !== "boolean") {
    throw new LedgerError("invalid_argument", "계속하라는 지시(keepGoing)는 true나 false다");
  }
  const request = existingRequest(scope, task.request_id);
  const requestId = String(request.id);
  assertNotClosed(request);
  if (readEnding(scope, requestId) === null) {
    throw new LedgerError(
      "ending_required",
      "계속하라는 지시는 끝내기로 정한 요청의 작업에만 걸고 풀 수 있다",
    );
  }
  const evidence = checkedEvidence(scope, fields.evidence);
  const before = task.keep_going === 1;
  if (before === fields.keepGoing) {
    return;
  }
  scope.run("UPDATE tasks SET keep_going = ? WHERE id = ?", fields.keepGoing ? 1 : 0, taskId);
  scope.record({
    target: { kind: "task", id: taskId },
    requestId,
    before: { keepGoing: before },
    after: { keepGoing: fields.keepGoing },
    evidence: evidenceJson(evidence),
  });
}

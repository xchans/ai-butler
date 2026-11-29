// 멈추는 사유와 끝내기, 중단. 진행 중인 배정을 멈추려면 먼저 멈추는 사유를 적고, 적힌 대로 끝내거나 중단한다.
import { checkedPermits, type Permit, type StopKind } from "./assignment.ts";
import { UNRESUMABLE_REASONS } from "./assignment-status.ts";
import type { WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, distinctOneOf, distinctTexts, oneOf, optionalText } from "./input.ts";
import { existingAssignment, requestOfAssignment } from "./instruction.ts";
import type { JsonValue } from "./types.ts";

/**
 * 멈추는 사유. 이어 갈 수 없는 사유 여섯과, 팀원이나 허용이 바뀜(`roster_changed`), 범위를 넓혀 다시 맡김
 * (`scope_change`), 세션이 실패하거나 움직이지 않음(`session_failed`), 세션이 밖에서 끝남(`interrupted`),
 * 세션을 띄우지 못함(`start_refused`)이다. 원장은 사유가 사실인지 확인하지 않는다.
 */
export const STOP_REASONS = [
  ...UNRESUMABLE_REASONS,
  "roster_changed",
  "scope_change",
  "session_failed",
  "interrupted",
  "start_refused",
] as const;

export type StopReason = (typeof STOP_REASONS)[number];

export type RequestStopInput = {
  readonly assignmentId: string;
  /** 끝남(`end`)으로 바꿀지 중단(`stop`)으로 바꿀지. */
  readonly kind: StopKind;
  /** 사유들. 하나 이상이다. */
  readonly reasons: readonly StopReason[];
  /** 덧붙인 글. */
  readonly note?: string | null;
  /** 다음 배정에 더할 허용 항목들. */
  readonly addPermits?: readonly Permit[];
};

export type RequestStopResult = {
  /** 이 쓰기가 새로 적었는지. 이미 적힌 배정이면 false이고 처음 적힌 것이 돌아온다. */
  readonly created: boolean;
  readonly kind: StopKind;
  readonly reasons: readonly StopReason[];
  readonly note: string | null;
  readonly addPermits: readonly Permit[];
};

export type CloseAssignmentInput = {
  readonly assignmentId: string;
  /** 원장에는 적혔지만 세션에 전하지 못한 지시들. 그 배정의 지시여야 한다. */
  readonly undelivered?: readonly string[];
};

/**
 * 진행 중인 배정에 멈추는 사유를 적는다. 비서만 쓴다. 이미 적힌 배정이면 바꾸지 않고 처음 적힌 것을 돌려준다.
 * 적어도 배정은 진행 중이고, 그 뒤로는 그 배정에 지시를 더할 수 없다.
 */
export function requestStop(scope: WriteScope, input: RequestStopInput): RequestStopResult {
  const fields = checkedFields(input, "requestStop의 인자", [
    "assignmentId",
    "kind",
    "reasons",
    "note",
    "addPermits",
  ]);
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "멈추는 사유는 비서가 적는다");
  }
  const assignment = existingAssignment(scope, fields.assignmentId);
  const assignmentId = String(assignment.id);
  const kind = oneOf(fields.kind, "멈추는 종류(kind)", ["end", "stop"] as const);
  const reasons = distinctOneOf(fields.reasons, "멈추는 사유(reasons)", STOP_REASONS);
  if (reasons.length === 0) {
    throw new LedgerError("invalid_argument", "멈추는 사유(reasons)를 하나 이상 적는다");
  }
  const note = optionalText(fields.note, "덧붙인 글(note)");
  const addPermits =
    fields.addPermits === undefined
      ? []
      : checkedPermits(scope, fields.addPermits, "다음 배정에 더할 허용 항목(addPermits)");

  if (typeof assignment.stop_kind === "string") {
    return {
      created: false,
      kind: assignment.stop_kind as StopKind,
      reasons: JSON.parse(String(assignment.stop_reasons)) as StopReason[],
      note: typeof assignment.stop_note === "string" ? assignment.stop_note : null,
      addPermits: JSON.parse(String(assignment.stop_add_permits)) as Permit[],
    };
  }
  if (assignment.status !== "active") {
    throw new LedgerError(
      "assignment_not_active",
      `끝났거나 중단된 배정에는 멈추는 사유를 적을 수 없다 (${assignmentId})`,
    );
  }
  scope.run(
    `UPDATE assignments
        SET stop_kind = ?, stop_reasons = ?, stop_note = ?, stop_add_permits = ?,
            stop_requested_at = ?, stop_requested_seq = ?
      WHERE id = ?`,
    kind,
    JSON.stringify(reasons),
    note,
    JSON.stringify(addPermits),
    scope.at,
    scope.seq,
    assignmentId,
  );
  const stopRequest: JsonValue = {
    kind,
    reasons: [...reasons],
    note,
    addPermits: addPermits.map((permit) => ({ ...permit, basis: { ...permit.basis } })),
  };
  scope.record({
    target: { kind: "assignment", id: assignmentId },
    requestId: requestOfAssignment(scope, assignment),
    before: { stopRequest: null },
    after: { stopRequest },
  });
  return { created: true, kind, reasons, note, addPermits };
}

/** 끝내기와 중단에 공통인 부분. 멈추는 사유가 적혀 있고 적힌 종류와 같을 때만 받는다. */
function closeAssignment(scope: WriteScope, input: CloseAssignmentInput, kind: StopKind): void {
  const fields = checkedFields(
    input,
    `${kind === "end" ? "endAssignment" : "stopAssignment"}의 인자`,
    ["assignmentId", "undelivered"],
  );
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "배정을 끝내거나 중단하는 것은 비서의 쓰기다");
  }
  const assignment = existingAssignment(scope, fields.assignmentId);
  const assignmentId = String(assignment.id);
  const undelivered = distinctTexts(fields.undelivered, "전하지 못한 지시(undelivered)");
  if (assignment.status !== "active") {
    throw new LedgerError(
      "assignment_not_active",
      `이미 끝났거나 중단된 배정이다 (${assignmentId})`,
    );
  }
  if (typeof assignment.stop_kind !== "string") {
    throw new LedgerError(
      "stop_not_requested",
      "멈추는 사유가 적힌 배정만 끝내거나 중단할 수 있다. 먼저 requestStop으로 적는다",
    );
  }
  if (assignment.stop_kind !== kind) {
    throw new LedgerError(
      "stop_kind_mismatch",
      `멈추는 사유에 적힌 종류(${assignment.stop_kind})대로만 바꿀 수 있다`,
    );
  }
  for (const instructionId of undelivered) {
    const instruction = scope.get(
      "SELECT assignment_id FROM instructions WHERE id = ?",
      instructionId,
    );
    if (instruction?.assignment_id !== assignmentId) {
      throw new LedgerError(
        "instruction_not_in_assignment",
        `그 배정의 지시가 아니다 (${instructionId})`,
      );
    }
  }
  const status = kind === "end" ? "ended" : "stopped";
  const requestId = requestOfAssignment(scope, assignment);
  scope.run(
    "UPDATE assignments SET status = ?, closed_at = ?, closed_seq = ? WHERE id = ?",
    status,
    scope.at,
    scope.seq,
    assignmentId,
  );
  scope.record({
    target: { kind: "assignment", id: assignmentId },
    requestId,
    before: { status: "active" },
    after: { status, undelivered },
  });
  for (const instructionId of undelivered) {
    scope.run("UPDATE instructions SET undelivered = 1 WHERE id = ?", instructionId);
    scope.record({
      target: { kind: "instruction", id: instructionId },
      requestId,
      before: { undelivered: false },
      after: { undelivered: true },
    });
  }
}

/** 멈추는 사유에 끝남으로 적힌 배정을 끝남으로 바꾼다. 그사이 작업의 상태가 바뀌어도 적힌 종류를 따른다. */
export function endAssignment(scope: WriteScope, input: CloseAssignmentInput): void {
  closeAssignment(scope, input, "end");
}

/** 멈추는 사유에 중단으로 적힌 배정을 중단으로 바꾼다. */
export function stopAssignment(scope: WriteScope, input: CloseAssignmentInput): void {
  closeAssignment(scope, input, "stop");
}

// 지시. 비서가 배정에 보낸 것이다. 더하기만 하고 고치거나 지우지 않는다.

import { type Reader, unresumableReasons } from "./assignment-status.ts";
import { bundleBuilder, type CausedResult, existingResult, recalled } from "./cause.ts";
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, everyItem, oneOf, optionalText, requiredText } from "./input.ts";
import { deliverablesOf, predecessorsAndSelf } from "./relay.ts";
import type { JsonValue } from "./types.ts";

export const INSTRUCTION_KINDS = [
  "first",
  "answer",
  "relay",
  "supplement",
  "status_check",
] as const;

/**
 * 지시의 종류. 처음 지시, 질문에 대한 답, 사용자의 결정 전달, 보완 요청, 상황 확인이다.
 * 중단 요청은 지시가 아니다. 배정을 멈추려면 멈추는 사유를 적는다.
 */
export type InstructionKind = (typeof INSTRUCTION_KINDS)[number];

/** 처음 지시를 뺀, `addInstruction`으로 더하는 종류. */
const ADDED_KINDS = ["answer", "relay", "supplement", "status_check"] as const;

/** 지시에 인용한 근거. 판단할 때 참고한 판본과 보고 근거다. 쓰기를 허용하는 근거가 아니어서 다는 자리의 제한이 없다. */
export type CitedRef =
  | { readonly kind: "revision"; readonly revisionId: string }
  | { readonly kind: "artifact"; readonly artifactId: string };

/** 지시가 가리키는 답이나 방향 변경. 전달 지시는 하나, 처음 지시는 여럿을 가리킬 수 있다. */
export type InstructionRef =
  | { readonly kind: "answer"; readonly openItemId: string }
  | { readonly kind: "direction"; readonly directionId: string };

export type AddInstructionInput = {
  readonly assignmentId: string;
  readonly kind: Exclude<InstructionKind, "first">;
  readonly content: string;
  /** 질문에 대한 답(`answer`)이면 어느 보고에 대한 답인지. 그 배정이나 그 배정이 이어받은 배정의 보고다. */
  readonly reportId?: string | null;
  /** 사용자의 결정 전달(`relay`)이면 무엇을 전달하는지. 그때 그 배정에 전달할 것으로 나오는 답이나 방향 변경 하나다. */
  readonly delivers?: InstructionRef;
  readonly cited?: readonly CitedRef[];
  /**
   * 원인. 같은 원인으로 남긴 것이 이미 있으면 새로 만들지 않고 그 원인의 가장 나중 묶음을 돌려준다.
   * 이때는 새로 쓸 때의 검사를 하지 않으므로 그사이 배정이 끝났어도 거부하지 않는다.
   */
  readonly cause?: string | null;
};

/** 지시를 더한 결과. 같은 원인의 묶음을 돌려주면 `created`가 false이고 `id`는 그 묶음의 대표다. */
export type AddInstructionResult = CausedResult;

/** 처음 지시의 내용. `assignTask`가 배정과 함께 받는다. */
export type FirstInstructionInput = {
  readonly content: string;
  readonly cited?: readonly CitedRef[];
  /** 처음 지시에 담은 방향 변경들. 그 작업이 지금 속한 요청이나 그 작업에 준 것이다. */
  readonly directions?: readonly string[];
  /** 범위에 쓴 승인의 답들. 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답이다. */
  readonly approvals?: readonly string[];
};

/** 인용한 근거를 확인한다. 가리킨 판본이나 보고 근거가 있어야 한다. */
export function checkedCited(scope: WriteScope, value: unknown): CitedRef[] {
  return everyItem(value, "인용한 근거(cited)").map((item): CitedRef => {
    const kind: unknown = (item as { kind?: unknown } | null)?.kind;
    if (kind === "revision") {
      const { revisionId } = checkedFields(item, "인용한 판본", ["kind", "revisionId"]);
      const id = requiredText(revisionId, "인용한 판본의 revisionId");
      if (scope.get("SELECT 1 FROM revisions WHERE id = ?", id) === undefined) {
        throw new LedgerError("evidence_not_found", `인용한 판본이 없다 (${id})`);
      }
      return { kind, revisionId: id };
    }
    if (kind === "artifact") {
      const { artifactId } = checkedFields(item, "인용한 보고 근거", ["kind", "artifactId"]);
      const id = requiredText(artifactId, "인용한 보고 근거의 artifactId");
      if (scope.get("SELECT 1 FROM artifacts WHERE id = ?", id) === undefined) {
        throw new LedgerError("evidence_not_found", `인용한 보고 근거가 없다 (${id})`);
      }
      return { kind, artifactId: id };
    }
    throw new LedgerError("invalid_argument", "인용한 근거의 종류(kind)는 revision이나 artifact다");
  });
}

/**
 * 변경 이력에 적는 지시의 모습. 내용은 "본문은 옮겨 적지 않는다"에 따라 적지 않고 종류와 가리키는 것만 적는다.
 * 내용은 `instructions`의 줄에서 조회한다.
 */
function instructionSnapshot(row: {
  readonly kind: InstructionKind;
  readonly reportId: string | null;
  readonly cited: readonly CitedRef[];
  readonly refs: readonly InstructionRef[];
}): { [key: string]: JsonValue } {
  return {
    kind: row.kind,
    reportId: row.reportId,
    cited: row.cited.map((ref) => ({ ...ref })),
    // 가리키는 것이 없는 지시는 6단계까지의 모습 그대로 적는다.
    ...(row.refs.length > 0 ? { refs: row.refs.map((ref) => ({ ...ref })) } : {}),
  };
}

/** 저장한 줄의 종류와 식별자에서 가리키는 것의 모습을 만든다. */
export function instructionRef(kind: unknown, refId: unknown): InstructionRef {
  return kind === "answer"
    ? { kind: "answer", openItemId: String(refId) }
    : { kind: "direction", directionId: String(refId) };
}

/** 그 지시가 가리키는 답과 방향 변경. 처음 지시는 방향 변경, 답의 순서로 적은 차례다. */
export function instructionRefs(read: Reader, instructionId: string): InstructionRef[] {
  return read
    .all(
      "SELECT kind, ref_id FROM instruction_refs WHERE instruction_id = ? ORDER BY rowid",
      instructionId,
    )
    .map((row) => instructionRef(row.kind, row.ref_id));
}

/** 지시 한 건을 저장하고 변경 이력을 남긴다. 검사는 부르는 쪽이 마친 뒤에 부른다. */
export function insertInstruction(
  scope: WriteScope,
  assignment: { readonly id: string; readonly requestId: string },
  instruction: {
    readonly kind: InstructionKind;
    readonly content: string;
    readonly reportId: string | null;
    readonly cited: readonly CitedRef[];
    readonly refs: readonly InstructionRef[];
  },
  cause: string | null = null,
): string {
  const id = scope.newId();
  scope.run(
    `INSERT INTO instructions
       (id, assignment_id, kind, content, report_id, cited, created_at, created_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    assignment.id,
    instruction.kind,
    instruction.content,
    instruction.reportId,
    JSON.stringify(instruction.cited),
    scope.at,
    scope.seq,
  );
  for (const ref of instruction.refs) {
    scope.run(
      "INSERT INTO instruction_refs (instruction_id, kind, ref_id) VALUES (?, ?, ?)",
      id,
      ref.kind,
      ref.kind === "answer" ? ref.openItemId : ref.directionId,
    );
  }
  scope.record({
    target: { kind: "instruction", id },
    requestId: assignment.requestId,
    before: null,
    after: {
      assignmentId: assignment.id,
      ...instructionSnapshot(instruction),
      ...(cause === null ? {} : { cause }),
    },
  });
  return id;
}

export function existingAssignment(scope: WriteScope, assignmentId: unknown): Row {
  const id = requiredText(assignmentId, "assignmentId");
  const row = scope.get("SELECT * FROM assignments WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("assignment_not_found", `배정이 없다 (${id})`);
  }
  return row;
}

/** 그 배정의 작업이 지금 속한 요청. */
export function requestOfAssignment(scope: WriteScope, assignment: Row): string {
  const task = scope.get("SELECT request_id FROM tasks WHERE id = ?", String(assignment.task_id));
  return String(task?.request_id);
}

/**
 * 배정에 지시를 더한다. 비서만 쓴다. 진행 중이고 멈추는 사유도 이어 갈 수 없는 사유도 없는 배정에만 더한다.
 * 처음 지시는 `assignTask`로만 만든다. 답은 어느 보고에 대한 답인지 꼭 가리킨다.
 */
export function addInstruction(
  scope: WriteScope,
  input: AddInstructionInput,
): AddInstructionResult {
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "지시는 비서만 더한다");
  }
  const { cause, existing } = recalled(scope, input, "addInstruction의 인자");
  if (existing !== undefined) {
    return existingResult(existing);
  }
  const fields = checkedFields(input, "addInstruction의 인자", [
    "assignmentId",
    "kind",
    "content",
    "reportId",
    "delivers",
    "cited",
    "cause",
  ]);
  const assignment = existingAssignment(scope, fields.assignmentId);
  const assignmentId = String(assignment.id);
  if (fields.kind === "first") {
    throw new LedgerError("invalid_argument", "처음 지시는 배정과 함께 assignTask로만 만든다");
  }
  const kind = oneOf(fields.kind, "지시의 종류(kind)", ADDED_KINDS);
  const content = requiredText(fields.content, "지시의 내용(content)");
  const reportId = optionalText(fields.reportId, "답하는 보고(reportId)");
  if (kind === "answer" && reportId === null) {
    throw new LedgerError(
      "invalid_argument",
      "질문에 대한 답은 어느 보고에 대한 답인지(reportId) 적는다",
    );
  }
  if (kind !== "answer" && reportId !== null) {
    throw new LedgerError("invalid_argument", "보고(reportId)는 질문에 대한 답에만 적는다");
  }
  if (kind === "relay" && fields.delivers === undefined) {
    throw new LedgerError(
      "invalid_argument",
      "사용자의 결정 전달은 무엇을 전달하는지(delivers) 적는다",
    );
  }
  if (kind !== "relay" && fields.delivers !== undefined) {
    throw new LedgerError(
      "invalid_argument",
      "전달하는 것(delivers)은 사용자의 결정 전달에만 적는다",
    );
  }
  const delivers =
    fields.delivers === undefined ? null : checkedRef(fields.delivers, "전달하는 것(delivers)");
  const cited = checkedCited(scope, fields.cited);

  if (assignment.status !== "active") {
    throw new LedgerError(
      "assignment_not_active",
      `끝났거나 중단된 배정에는 지시를 더할 수 없다 (${assignmentId})`,
    );
  }
  if (assignment.stop_kind !== null) {
    throw new LedgerError(
      "stop_requested",
      `멈추는 사유가 적힌 배정에는 지시를 더할 수 없다 (${assignmentId})`,
    );
  }
  const reasons = unresumableReasons(scope, assignment);
  if (reasons.length > 0) {
    throw new LedgerError(
      "assignment_unresumable",
      `이어 갈 수 없는 배정에는 지시를 더할 수 없다 (${reasons.join(", ")})`,
      reasons,
    );
  }
  if (reportId !== null) {
    const report = scope.get("SELECT assignment_id FROM reports WHERE id = ?", reportId);
    if (report === undefined) {
      throw new LedgerError("report_not_found", `보고가 없다 (${reportId})`);
    }
    if (!predecessorsAndSelf(scope, assignmentId).includes(String(report.assignment_id))) {
      throw new LedgerError(
        "report_unrelated",
        "지시가 가리키는 보고는 그 배정이나 그 배정이 이어받은 배정의 보고여야 한다",
      );
    }
  }
  if (delivers !== null) {
    checkDeliverable(scope, assignment, delivers);
  }
  const id = insertInstruction(
    scope,
    { id: assignmentId, requestId: requestOfAssignment(scope, assignment) },
    { kind, content, reportId, cited, refs: delivers === null ? [] : [delivers] },
    cause,
  );
  const bundle = bundleBuilder(scope, cause);
  bundle.add("instruction", id);
  return bundle.result(id);
}

/** 가리키는 답이나 방향 변경의 형태를 확인한다. 가리킨 것이 있는지는 부르는 쪽이 확인한다. */
function checkedRef(value: unknown, what: string): InstructionRef {
  const kind: unknown = (value as { kind?: unknown } | null)?.kind;
  if (kind === "answer") {
    const { openItemId } = checkedFields(value, what, ["kind", "openItemId"]);
    return { kind, openItemId: requiredText(openItemId, `${what}의 openItemId`) };
  }
  if (kind === "direction") {
    const { directionId } = checkedFields(value, what, ["kind", "directionId"]);
    return { kind, directionId: requiredText(directionId, `${what}의 directionId`) };
  }
  throw new LedgerError("invalid_argument", `${what}의 종류(kind)는 answer나 direction이다`);
}

/**
 * 전달 지시가 가리키는 답이나 방향 변경이 지금 그 배정에 전달할 것으로 나오는 것인지 확인한다.
 * 출발 배정과 팀원이나 범위가 다른 배정에 일반 답을, 대상을 적은 승인에 대한 승인이라는 답을, 이미 전달한 것을,
 * 대상 배정이 아닌 배정에 방향 변경을 전달하면 거부한다.
 */
function checkDeliverable(scope: WriteScope, assignment: Row, ref: InstructionRef): void {
  const deliverables = deliverablesOf(scope, assignment);
  if (ref.kind === "answer") {
    if (scope.get("SELECT 1 FROM open_items WHERE id = ?", ref.openItemId) === undefined) {
      throw new LedgerError("open_item_not_found", `확인할 사항이 없다 (${ref.openItemId})`);
    }
    if (!deliverables.answers.some((answer) => answer.openItemId === ref.openItemId)) {
      throw new LedgerError(
        "relay_not_deliverable",
        `그 답은 지금 이 배정에 전달할 것이 아니다 (${ref.openItemId})`,
      );
    }
    return;
  }
  if (scope.get("SELECT 1 FROM directions WHERE id = ?", ref.directionId) === undefined) {
    throw new LedgerError("direction_not_found", `방향 변경이 없다 (${ref.directionId})`);
  }
  if (!deliverables.directions.some((direction) => direction.directionId === ref.directionId)) {
    throw new LedgerError(
      "relay_not_deliverable",
      `그 방향 변경은 지금 이 배정에 전달할 것이 아니다 (${ref.directionId})`,
    );
  }
}

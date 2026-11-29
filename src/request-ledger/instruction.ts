// 지시. 비서가 배정에 보낸 것이다. 더하기만 하고 고치거나 지우지 않는다.

import { type Reader, unresumableReasons } from "./assignment-status.ts";
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, everyItem, oneOf, optionalText, requiredText } from "./input.ts";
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

export type AddInstructionInput = {
  readonly assignmentId: string;
  readonly kind: Exclude<InstructionKind, "first">;
  readonly content: string;
  /** 질문에 대한 답(`answer`)이면 어느 보고에 대한 답인지. 그 배정이나 그 배정이 이어받은 배정의 보고다. */
  readonly reportId?: string | null;
  readonly cited?: readonly CitedRef[];
};

export type AddInstructionResult = { readonly id: string };

/** 처음 지시의 내용. `assignTask`가 배정과 함께 받는다. */
export type FirstInstructionInput = {
  readonly content: string;
  readonly cited?: readonly CitedRef[];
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

/** 그 배정과, 그 배정이 이어받은 배정들. 이어받은 관계를 끝까지 거슬러 올라간다. */
export function successionChain(read: Reader, assignmentId: string): string[] {
  const chain: string[] = [];
  let current: string | null = assignmentId;
  while (current !== null && !chain.includes(current)) {
    chain.push(current);
    const row = read.get("SELECT succeeds FROM assignments WHERE id = ?", current);
    current = typeof row?.succeeds === "string" ? row.succeeds : null;
  }
  return chain;
}

/**
 * 변경 이력에 적는 지시의 모습. 내용은 "본문은 옮겨 적지 않는다"에 따라 적지 않고 종류와 가리키는 것만 적는다.
 * 내용은 `instructions`의 줄에서 조회한다.
 */
function instructionSnapshot(row: {
  readonly kind: InstructionKind;
  readonly reportId: string | null;
  readonly cited: readonly CitedRef[];
}): { [key: string]: JsonValue } {
  return {
    kind: row.kind,
    reportId: row.reportId,
    cited: row.cited.map((ref) => ({ ...ref })),
  };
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
  },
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
  scope.record({
    target: { kind: "instruction", id },
    requestId: assignment.requestId,
    before: null,
    after: { assignmentId: assignment.id, ...instructionSnapshot(instruction) },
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
  const fields = checkedFields(input, "addInstruction의 인자", [
    "assignmentId",
    "kind",
    "content",
    "reportId",
    "cited",
  ]);
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "지시는 비서만 더한다");
  }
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
    if (!successionChain(scope, assignmentId).includes(String(report.assignment_id))) {
      throw new LedgerError(
        "report_unrelated",
        "지시가 가리키는 보고는 그 배정이나 그 배정이 이어받은 배정의 보고여야 한다",
      );
    }
  }
  const id = insertInstruction(
    scope,
    { id: assignmentId, requestId: requestOfAssignment(scope, assignment) },
    { kind, content, reportId, cited },
  );
  return { id };
}

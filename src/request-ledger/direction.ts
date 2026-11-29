// 방향 변경. 사용자가 요청이나 작업에 준 지시 가운데 값 하나로 담기지 않는 것이다. 더하기만 하고 고치거나 지우지 않는다.
import type { Reader } from "./assignment-status.ts";
import { defaultAppliesTo, type WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, requiredText } from "./input.ts";
import { existingRequest, taskOfRequest } from "./lookup.ts";
import type { AppliesTo, UserSurface } from "./types.ts";

export type AddDirectionInput = {
  readonly requestId: string;
  /** 작업 하나에 준 것이면 그 작업. 없으면 요청에 준 것이다. */
  readonly taskId?: string | null;
  readonly content: string;
};

export type AddDirectionResult = { readonly id: string };

export type DirectionView = {
  readonly id: string;
  /** 지금 속한 요청. 작업에 준 것은 작업을 따라가고, 합쳐진 요청에 준 것은 합쳐져 들어간 요청이다. */
  readonly requestId: string;
  readonly taskId: string | null;
  readonly content: string;
  /** 준 창구. */
  readonly via: UserSurface;
  /** 이 요청에만 해당하는지 다음 유사 업무에도 적용할지. 밝히지 않았으면 이 요청에만 해당하는 것으로 본다. */
  readonly appliesTo: { readonly scope: AppliesTo; readonly stated: boolean };
  readonly createdAt: string;
  readonly createdSeq: number;
  /** 준 때 대상 요청이나 작업에 있던 진행 중인 배정들. */
  readonly targets: readonly string[];
};

/**
 * 방향 변경을 준다. 사용자만 쓴다. 준 때 대상 요청(지금 그 요청에 있는 작업 모두)이나 대상 작업의 진행 중인 배정을
 * 대상 배정으로 적어 둔다. 닫힌 요청에 주는 것도 막지 않는다. 변경 이력에는 내용을 옮겨 적지 않는다.
 */
export function addDirection(scope: WriteScope, input: AddDirectionInput): AddDirectionResult {
  const fields = checkedFields(input, "addDirection의 인자", ["requestId", "taskId", "content"]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "방향 변경은 사용자만 준다");
  }
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const taskId = taskOfRequest(scope, requestId, fields.taskId);
  const content = requiredText(fields.content, "방향 변경의 내용(content)");
  const via = scope.actor.via;

  const targets = scope
    .all(
      `SELECT assignments.id FROM assignments JOIN tasks ON tasks.id = assignments.task_id
        WHERE assignments.status = 'active' AND tasks.request_id = ?
          AND (? IS NULL OR tasks.id = ?)
        ORDER BY assignments.created_seq, assignments.rowid`,
      requestId,
      taskId,
      taskId,
    )
    .map((row) => String(row.id));
  const id = scope.newId();
  scope.run(
    `INSERT INTO directions (id, request_id, task_id, content, via, applies_to, created_at, created_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    taskId,
    content,
    via,
    scope.appliesTo,
    scope.at,
    scope.seq,
  );
  for (const assignmentId of targets) {
    scope.run(
      "INSERT INTO direction_targets (direction_id, assignment_id) VALUES (?, ?)",
      id,
      assignmentId,
    );
  }
  scope.record({
    target: { kind: "direction", id },
    requestId,
    before: null,
    after: { taskId, via, targets },
  });
  return { id };
}

/** 그 요청에 지금 있는 방향 변경들. 준 순서다. */
export function directionViews(read: Reader, requestId: string): DirectionView[] {
  return read
    .all("SELECT * FROM directions WHERE request_id = ? ORDER BY created_seq, rowid", requestId)
    .map((row) => ({
      id: String(row.id),
      requestId: String(row.request_id),
      taskId: typeof row.task_id === "string" ? row.task_id : null,
      content: String(row.content),
      via: row.via as UserSurface,
      appliesTo:
        typeof row.applies_to === "string"
          ? { scope: row.applies_to as AppliesTo, stated: true }
          : { scope: defaultAppliesTo("addDirection"), stated: false },
      createdAt: String(row.created_at),
      createdSeq: Number(row.created_seq),
      targets: read
        .all(
          `SELECT direction_targets.assignment_id FROM direction_targets
             JOIN assignments ON assignments.id = direction_targets.assignment_id
            WHERE direction_targets.direction_id = ?
            ORDER BY assignments.created_seq, assignments.rowid`,
          String(row.id),
        )
        .map((target) => String(target.assignment_id)),
    }));
}

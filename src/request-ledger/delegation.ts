// 맡긴 범위와 맡긴 작업. 사용자가 요청에 실행을 맡긴 범위를 정하고, 바꾸고, 거둔다.
// 작업마다 맡긴 작업인지와 따르는 맡긴 범위를 `tasks.delegation_id`에 둔다.
import type { Row, WriteScope } from "./changes.ts";
import { isFinishedStatus } from "./display.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, distinctTexts, requiredText } from "./input.ts";
import { existingRequest } from "./lookup.ts";
import { partyKey, storedParty } from "./party.ts";
import type { TaskStatus } from "./task.ts";
import type { JsonValue } from "./types.ts";

export type SetDelegationInput = {
  /** 새로 맡길 요청. 새로 정할 때만 적고, 바꿀 때는 `delegationId`로 가리킨다. */
  readonly requestId?: string;
  /** 바꿀 맡긴 범위. 바꿀 때만 적는다. */
  readonly delegationId?: string;
  /** 무엇까지 맡겼는지 적은 내용. 새로 정할 때는 꼭 적는다. */
  readonly content?: string;
  /**
   * 요청 전체를 맡겼는지. 새로 정할 때는 꼭 적고, 바꿀 때 적으면 바뀐다. 다른 요청에 합쳐진 요청의 맡긴 범위는
   * 요청 전체로 바꿀 수 없다.
   */
  readonly whole?: boolean;
  /**
   * 고른 작업 전체의 목록. 적으면 이 목록이 고른 작업이 되고, 빠진 작업은 맡긴 작업에서 빠진다.
   * - 고른 작업만 맡긴 범위를 새로 정할 때와, 요청 전체를 맡긴 범위를 고른 작업만으로 바꿀 때는 꼭 적는다.
   * - 고른 작업만 맡긴 범위의 내용만 바꿀 때는 적지 않아도 되고, 적지 않으면 고른 작업은 그대로다.
   * - 요청 전체를 맡긴 범위(그렇게 바꾸는 쓰기 포함)에는 적지 않는다.
   * - 다른 요청에 합쳐진 요청의 맡긴 범위에는 이미 그 범위를 따르는 작업만 적을 수 있다.
   */
  readonly taskIds?: readonly string[];
};

export type SetDelegationResult = { readonly id: string };

export type ClearDelegationInput = { readonly delegationId: string };

/** 그 요청이 지금 어느 요청인지. 다른 요청에 합쳐졌으면 합쳐져 들어간 요청을 끝까지 따라간다. */
export function currentRequestId(scope: WriteScope, requestId: string): string {
  let current = requestId;
  for (;;) {
    const next = scope.get("SELECT merged_into FROM requests WHERE id = ?", current);
    if (typeof next?.merged_into !== "string") {
      return current;
    }
    current = next.merged_into;
  }
}

/** 요청의 맡긴 범위가 바뀐 순번을 이 쓰기로 바꾼다. */
export function touchDelegation(scope: WriteScope, requestIds: Iterable<string>): void {
  for (const id of new Set(requestIds)) {
    scope.run("UPDATE requests SET delegation_seq = ? WHERE id = ?", scope.seq, id);
  }
}

/** 요청이 스스로 갖는 유효한 맡긴 범위. 없으면 undefined. */
export function ownDelegation(scope: WriteScope, requestId: string): Row | undefined {
  return scope.get(
    "SELECT * FROM delegations WHERE request_id = ? AND cleared_at IS NULL",
    requestId,
  );
}

function existingDelegation(scope: WriteScope, delegationId: unknown): Row {
  const id = requiredText(delegationId, "delegationId");
  const row = scope.get("SELECT * FROM delegations WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("delegation_not_found", `맡긴 범위가 없다 (${id})`);
  }
  return row;
}

function assignedToUser(task: Row): boolean {
  const assignee = storedParty(task.assignee);
  return assignee !== null && partyKey(assignee) === partyKey({ kind: "user" });
}

/** 맡긴 범위의 변경 이력에 적는 모습. */
function delegationSnapshot(
  row: { content: string; whole: boolean },
  taskIds: readonly string[],
): { [key: string]: JsonValue } {
  return { content: row.content, whole: row.whole, taskIds: [...taskIds] };
}

function tasksFollowing(scope: WriteScope, delegationId: string): Row[] {
  return scope.all(
    "SELECT * FROM tasks WHERE delegation_id = ? ORDER BY added_seq, rowid",
    delegationId,
  );
}

/**
 * 요청 전체를 맡길 때 새로 맡긴 작업이 되는 작업. 그 요청에 지금 있는 작업 가운데 끝나지 않았고, 담당이 사용자가
 * 아니며, 어느 유효한 맡긴 범위도 따르지 않는 작업이다. 다른 맡긴 범위를 따르며 옮겨 온 작업은 원래 범위를 계속 따른다.
 */
function wholeCandidates(scope: WriteScope, requestId: string): Row[] {
  return scope
    .all(
      `SELECT * FROM tasks WHERE request_id = ? AND delegation_id IS NULL ORDER BY added_seq, rowid`,
      requestId,
    )
    .filter((task) => !isFinishedStatus(task.status as TaskStatus) && !assignedToUser(task));
}

/**
 * 고른 작업들을 확인한다. 고를 수 있는 작업은 그 맡긴 범위의 요청에 지금 있는 작업과, 이미 그 범위를 따르는
 * 작업(다른 요청으로 옮겨 간 것 포함)이다. 담당이 사용자이거나 끝난 작업도 고를 수 있다.
 * 맡긴 범위의 요청이 다른 요청에 합쳐졌으면 그 요청에 있는 작업이 없으므로, 이미 그 범위를 따르는 작업 안에서만 고른다.
 * 합친 요청의 작업을 더 맡기려면 합친 요청 자신의 맡긴 범위를 쓴다.
 */
function selectedTasks(
  scope: WriteScope,
  given: unknown,
  requestId: string,
  delegationId: string | null,
): Row[] {
  const ids = distinctTexts(given, "고른 작업(taskIds)");
  return ids.map((taskId) => {
    const task = scope.get("SELECT * FROM tasks WHERE id = ?", taskId);
    if (task === undefined) {
      throw new LedgerError("task_not_found", `작업이 없다 (${taskId})`);
    }
    if (
      task.request_id !== requestId &&
      (delegationId === null || task.delegation_id !== delegationId)
    ) {
      throw new LedgerError(
        "task_not_selectable",
        `맡긴 범위의 요청에 있지 않고 그 범위를 따르지도 않는 작업은 고를 수 없다 (${taskId})`,
      );
    }
    return task;
  });
}

/**
 * 작업이 따르는 맡긴 범위를 바꾼다. 맡긴 작업이 되면 그 쓰기의 순번이 맡긴 작업이 된 순번이고, 빠지면 비운다.
 * 작업의 변경 이력을 한 건 남기고, 맡긴 범위가 바뀐 순번을 바꿀 요청을 `touched`에 모은다.
 */
function follow(
  scope: WriteScope,
  task: Row,
  delegationId: string | null,
  touched: Set<string>,
): void {
  const before = (task.delegation_id as string | null) ?? null;
  if (before === delegationId) {
    return;
  }
  scope.run(
    "UPDATE tasks SET delegation_id = ?, delegated_seq = ? WHERE id = ?",
    delegationId,
    delegationId === null ? null : scope.seq,
    String(task.id),
  );
  touched.add(String(task.request_id));
  if (before !== null) {
    // 떠나는 맡긴 범위의 요청도 맡긴 작업이 준 것이다.
    const left = scope.get("SELECT request_id FROM delegations WHERE id = ?", before);
    if (left !== undefined) {
      touched.add(String(left.request_id));
    }
  }
  scope.record({
    target: { kind: "task", id: String(task.id) },
    requestId: String(task.request_id),
    before: { delegationId: before },
    after: { delegationId },
  });
}

/**
 * 맡긴 범위를 정하거나 바꾼다. 사용자만 쓴다.
 * - 새로 정할 때는 요청, 내용, 요청 전체를 맡겼는지를 받는다. 요청이 스스로 갖는 유효한 맡긴 범위는 하나다.
 *   요청 전체를 맡기면 그때 끝나지 않았고 담당이 사용자가 아닌 작업이 맡긴 작업이 된다. 고른 작업만 맡기면
 *   고른 작업이 맡긴 작업이 된다.
 * - 바꿀 때는 식별자로 가리킨다. 내용이 달라지면 내용이 바뀐 순번이 이 쓰기가 된다. 고른 작업이나 요청 전체를
 *   맡겼는지만 바뀐 쓰기로는 내용이 바뀐 순번이 그대로다.
 * - 이 맡긴 범위를 따르는 작업이 있는 요청, 맡긴 작업이 늘거나 준 요청, 맡긴 범위의 요청의 맡긴 범위가 바뀐 순번이
 *   이 쓰기로 바뀐다. 아무것도 바뀌지 않으면 변경 이력을 남기지 않는다.
 */
export function setDelegation(scope: WriteScope, input: SetDelegationInput): SetDelegationResult {
  const fields = checkedFields(input, "setDelegation의 인자", [
    "requestId",
    "delegationId",
    "content",
    "whole",
    "taskIds",
  ]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "맡긴 범위는 사용자만 정하고 바꾸고 거둔다");
  }
  if (fields.whole !== undefined && typeof fields.whole !== "boolean") {
    throw new LedgerError("invalid_argument", "요청 전체를 맡겼는지(whole)는 true나 false다");
  }
  if ((fields.requestId === undefined) === (fields.delegationId === undefined)) {
    throw new LedgerError(
      "invalid_argument",
      "새로 맡길 때는 요청(requestId)을, 바꿀 때는 맡긴 범위(delegationId)를 하나만 적는다",
    );
  }
  return fields.delegationId === undefined
    ? createDelegation(scope, fields)
    : updateDelegation(scope, fields);
}

function createDelegation(scope: WriteScope, fields: Record<string, unknown>): SetDelegationResult {
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const content = requiredText(fields.content, "맡긴 내용(content)");
  if (fields.whole === undefined) {
    throw new LedgerError(
      "invalid_argument",
      "새로 맡길 때는 요청 전체를 맡겼는지(whole)를 적는다",
    );
  }
  const whole = fields.whole === true;
  if (whole && fields.taskIds !== undefined) {
    throw new LedgerError(
      "invalid_argument",
      "요청 전체를 맡길 때는 작업(taskIds)을 고르지 않는다",
    );
  }
  if (!whole && fields.taskIds === undefined) {
    throw new LedgerError("invalid_argument", "고른 작업만 맡길 때는 작업(taskIds)을 적는다");
  }
  const existing = ownDelegation(scope, requestId);
  if (existing !== undefined) {
    throw new LedgerError(
      "delegation_exists",
      `이 요청에는 유효한 맡긴 범위가 이미 있다 (${String(existing.id)}). 그 식별자로 바꾼다`,
    );
  }
  const tasks = whole
    ? wholeCandidates(scope, requestId)
    : selectedTasks(scope, fields.taskIds, requestId, null);

  const id = scope.newId();
  scope.run(
    `INSERT INTO delegations (id, request_id, content, whole, created_at, created_seq, content_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    content,
    whole ? 1 : 0,
    scope.at,
    scope.seq,
    scope.seq,
  );
  scope.record({
    target: { kind: "delegation", id },
    requestId,
    before: null,
    after: {
      requestId,
      ...delegationSnapshot(
        { content, whole },
        tasks.map((task) => String(task.id)),
      ),
    },
  });
  const touched = new Set<string>([requestId]);
  for (const task of tasks) {
    follow(scope, task, id, touched);
  }
  touchDelegation(scope, touched);
  return { id };
}

function updateDelegation(scope: WriteScope, fields: Record<string, unknown>): SetDelegationResult {
  const row = existingDelegation(scope, fields.delegationId);
  const id = String(row.id);
  if (row.cleared_at !== null) {
    throw new LedgerError("delegation_cleared", `이미 거둔 맡긴 범위다 (${id})`);
  }
  const requestId = String(row.request_id);
  const wasWhole = row.whole === 1;
  const whole = fields.whole === undefined ? wasWhole : fields.whole === true;
  const content =
    fields.content === undefined
      ? String(row.content)
      : requiredText(fields.content, "맡긴 내용(content)");
  if (whole && fields.taskIds !== undefined) {
    throw new LedgerError(
      "invalid_argument",
      "요청 전체를 맡긴 범위에는 작업(taskIds)을 고르지 않는다",
    );
  }
  if (!whole && wasWhole && fields.taskIds === undefined) {
    throw new LedgerError(
      "invalid_argument",
      "요청 전체를 맡긴 범위를 고른 작업만으로 바꿀 때는 작업(taskIds)을 적는다",
    );
  }
  const mergedInto = currentRequestId(scope, requestId);
  if (mergedInto !== requestId && whole && !wasWhole) {
    throw new LedgerError(
      "request_merged",
      `다른 요청에 합쳐진 요청의 맡긴 범위는 요청 전체로 바꿀 수 없다 (${id}). 합친 요청(${mergedInto})의 맡긴 범위를 쓴다`,
      [],
      mergedInto,
    );
  }
  const following = tasksFollowing(scope, id);
  // 이 쓰기 뒤에 이 범위를 따를 작업과 빠질 작업.
  let joining: Row[] = [];
  let leaving: Row[] = [];
  if (whole && !wasWhole) {
    joining = wholeCandidates(scope, requestId);
  } else if (!whole && fields.taskIds !== undefined) {
    const selected = selectedTasks(scope, fields.taskIds, requestId, id);
    const chosen = new Set(selected.map((task) => String(task.id)));
    const followed = new Set(following.map((task) => String(task.id)));
    joining = selected.filter((task) => !followed.has(String(task.id)));
    leaving = following.filter((task) => !chosen.has(String(task.id)));
  }
  const contentChanged = content !== row.content;
  if (!contentChanged && whole === wasWhole && joining.length === 0 && leaving.length === 0) {
    return { id };
  }

  const leavingIds = new Set(leaving.map((task) => String(task.id)));
  const after = [...following.filter((task) => !leavingIds.has(String(task.id))), ...joining].map(
    (task) => String(task.id),
  );
  scope.run(
    "UPDATE delegations SET content = ?, whole = ?, content_seq = ? WHERE id = ?",
    content,
    whole ? 1 : 0,
    contentChanged ? scope.seq : Number(row.content_seq),
    id,
  );
  scope.record({
    target: { kind: "delegation", id },
    requestId,
    before: delegationSnapshot(
      { content: String(row.content), whole: wasWhole },
      following.map((task) => String(task.id)),
    ),
    after: delegationSnapshot({ content, whole }, after),
  });
  // 맡긴 범위의 요청과, 이 범위를 따르던 작업이 있는 요청(그 작업이 남든 빠지든 따르는 맡긴 범위가 바뀐 것이다),
  // 맡긴 작업이 늘거나 준 요청만 바뀐다. 합쳐 들어간 요청이라는 이유만으로 합친 요청을 바꾸지 않는다.
  const touched = new Set<string>([requestId]);
  for (const task of following) {
    touched.add(String(task.request_id));
  }
  for (const task of leaving) {
    follow(scope, task, null, touched);
  }
  for (const task of joining) {
    follow(scope, task, id, touched);
  }
  touchDelegation(scope, touched);
  return { id };
}

/**
 * 맡긴 범위를 거둔다. 사용자만 쓴다. 그 범위를 따르던 작업은 어느 요청에 있든 모두 맡긴 작업에서 빠진다.
 * 거둔 맡긴 범위는 지우지 않고 거뒀다는 표시와 함께 남긴다.
 */
export function clearDelegation(scope: WriteScope, input: ClearDelegationInput): void {
  const fields = checkedFields(input, "clearDelegation의 인자", ["delegationId"]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "맡긴 범위는 사용자만 정하고 바꾸고 거둔다");
  }
  const row = existingDelegation(scope, fields.delegationId);
  const id = String(row.id);
  if (row.cleared_at !== null) {
    throw new LedgerError("delegation_cleared", `이미 거둔 맡긴 범위다 (${id})`);
  }
  const requestId = String(row.request_id);
  const following = tasksFollowing(scope, id);
  scope.run(
    "UPDATE delegations SET cleared_at = ?, cleared_seq = ? WHERE id = ?",
    scope.at,
    scope.seq,
    id,
  );
  scope.record({
    target: { kind: "delegation", id },
    requestId,
    before: { cleared: false, taskIds: following.map((task) => String(task.id)) },
    after: { cleared: true, taskIds: [] },
  });
  const touched = new Set<string>([requestId]);
  for (const task of following) {
    follow(scope, task, null, touched);
  }
  touchDelegation(scope, touched);
}

/**
 * 비서가 맡긴 범위 안의 작업이라고 밝혀 더하는 작업이 따를 맡긴 범위. 요청 전체를 맡긴 요청에서만 받고,
 * 담당이 사용자인 작업은 받지 않는다. 요청 전체를 맡겼는지는 그 요청이 스스로 갖는 맡긴 범위의 것을 쓴다.
 */
export function delegationForNewTask(
  scope: WriteScope,
  requestId: string,
  assignee: string | null,
): string {
  if (scope.actor.kind === "user") {
    throw new LedgerError(
      "requires_assistant",
      "맡긴 범위 안의 작업이라고 밝혀 더하는 것은 비서의 쓰기다. 사용자는 setDelegation으로 맡긴다",
    );
  }
  const delegation = ownDelegation(scope, requestId);
  if (delegation === undefined || delegation.whole !== 1) {
    throw new LedgerError(
      "delegation_not_whole",
      "요청 전체를 맡긴 요청에만 맡긴 범위 안의 작업이라고 밝혀 작업을 더할 수 있다",
    );
  }
  if (assignee !== null && partyKey(JSON.parse(assignee)) === partyKey({ kind: "user" })) {
    throw new LedgerError(
      "delegated_task_user_assigned",
      "담당이 사용자인 작업은 맡긴 범위 안의 작업이라고 밝혀 더할 수 없다",
    );
  }
  return String(delegation.id);
}

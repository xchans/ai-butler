// 쓰기 안에서 대상을 찾는 도우미다. 없는 대상을 가리킨 쓰기는 오류로 거부한다.
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { requiredText } from "./input.ts";

/**
 * 쓰기가 가리킨 요청을 찾는다. 다른 요청에 합쳐진 요청이면 `request_merged`로 거부하고,
 * 오류에 지금의 요청(합쳐져 들어간 요청을 끝까지 따라간 것)을 밝힌다.
 * 합쳐진 요청의 상태를 보고 정한 쓰기가 합친 요청에 그대로 적용되지 않게 하려는 것이다. 조회는 따라가서 돌려준다.
 */
export function existingRequest(scope: WriteScope, requestId: unknown): Row {
  const id = requiredText(requestId, "requestId");
  const row = scope.get("SELECT * FROM requests WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("request_not_found", `요청이 없다 (${id})`);
  }
  if (typeof row.merged_into === "string") {
    // 합칠 때는 합쳐지지 않은 요청에만 합치므로 따라가다 자기에게 돌아오지 않는다.
    let current = row.merged_into;
    for (;;) {
      const next = scope.get("SELECT merged_into FROM requests WHERE id = ?", current);
      if (typeof next?.merged_into !== "string") {
        break;
      }
      current = next.merged_into;
    }
    throw new LedgerError(
      "request_merged",
      `다른 요청에 합쳐진 요청이다 (${id}). 지금의 요청(${current})을 조회한 뒤 그 요청에 쓴다`,
      [],
      current,
    );
  }
  return row;
}

export function existingTask(scope: WriteScope, taskId: unknown): Row {
  const id = requiredText(taskId, "taskId");
  const row = scope.get("SELECT * FROM tasks WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("task_not_found", `작업이 없다 (${id})`);
  }
  return row;
}

/**
 * 요청에 딸린 것(연결, 확인할 사항, 알릴 일, 준비 자료)이 작업 하나를 가리킬 때 그 작업을 확인한다.
 * 작업을 가리키면 그 작업은 같은 요청에 속해야 한다. 가리키지 않으면 null.
 */
export function taskOfRequest(
  scope: WriteScope,
  requestId: string,
  taskId: unknown,
): string | null {
  if (taskId === undefined || taskId === null) {
    return null;
  }
  const task = existingTask(scope, taskId);
  if (task.request_id !== requestId) {
    throw new LedgerError(
      "task_not_in_request",
      `작업(${String(task.id)})이 그 요청(${requestId})에 속하지 않는다`,
    );
  }
  return String(task.id);
}

export function existingRecord(scope: WriteScope, recordId: unknown): Row {
  const id = requiredText(recordId, "recordId");
  const row = scope.get("SELECT * FROM records WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("record_not_found", `기록이 없다 (${id})`);
  }
  return row;
}

/** 걸려 있는 연결을 찾는다. 끊은 연결은 줄을 지우므로 없는 연결이다. */
export function existingLink(scope: WriteScope, linkId: unknown): Row {
  const id = requiredText(linkId, "linkId");
  const row = scope.get("SELECT * FROM links WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("link_not_found", `연결이 없다 (${id}). 이미 끊은 연결일 수 있다`);
  }
  return row;
}

export function existingOpenItem(scope: WriteScope, openItemId: unknown): Row {
  const id = requiredText(openItemId, "openItemId");
  const row = scope.get("SELECT * FROM open_items WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("open_item_not_found", `확인할 사항이 없다 (${id})`);
  }
  return row;
}

/** 걸려 있는 보류를 찾는다. 푼 보류는 줄을 지우므로 없는 보류다. */
export function existingHold(scope: WriteScope, holdId: unknown): Row {
  const id = requiredText(holdId, "holdId");
  const row = scope.get("SELECT * FROM holds WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("hold_not_found", `보류가 없다 (${id}). 이미 푼 보류일 수 있다`);
  }
  return row;
}

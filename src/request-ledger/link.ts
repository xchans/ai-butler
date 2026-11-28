// 기록과 요청의 연결. 기록이 어느 요청(필요하면 어느 작업)에 속하는지와 그 역할을 저장한다.
import {
  assertAssistantMayTakeOut,
  flushLinkNotes,
  isSevered,
  type LinkNotes,
  linkSnapshot,
  newLinkNotes,
  noteLink,
  severNoting,
  unseverNoting,
} from "./bundle.ts";
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { CONVERSATION_SOURCE } from "./evidence.ts";
import { checkedFields, oneOf } from "./input.ts";
import { existingLink, existingRecord, existingRequest, taskOfRequest } from "./lookup.ts";

export const LINK_ROLES = ["intake", "progress", "completion_evidence", "delivery"] as const;

/** 연결의 역할. 접수 원본, 진행 기록, 완료 근거, 결과 전달이다. */
export type LinkRole = (typeof LINK_ROLES)[number];

export type LinkRecordInput = {
  readonly recordId: string;
  readonly requestId: string;
  /** 작업 하나에 속하면 그 작업. 그 요청의 작업이어야 한다. */
  readonly taskId?: string | null;
  readonly role: LinkRole;
};

export type LinkRecordResult = {
  readonly id: string;
  /** 연결을 새로 만들었으면 true. 같은 연결이 이미 있어 그대로 돌려줬으면 false. */
  readonly added: boolean;
};

export type UnlinkRecordInput = {
  /** 끊을 연결. */
  readonly linkId: string;
};

export type MoveRecordInput = {
  /** 옮길 연결. 역할은 그대로다. */
  readonly linkId: string;
  /** 옮겨 갈 요청. 같은 요청 안에서 작업만 바꿀 때는 지금의 요청을 적는다. */
  readonly toRequestId: string;
  /** 옮겨 갈 요청의 작업 하나에 속하게 하려면 그 작업. 없으면 요청에만 속한다. */
  readonly toTaskId?: string | null;
};

export type MoveRecordResult = {
  /** 옮긴 뒤의 연결. 옮겨 간 곳에 같은 연결이 이미 있었으면 그 연결이다. */
  readonly id: string;
  /** 옮겨 간 곳에 같은 연결이 이미 있어 하나로 합쳐졌으면 true. 옮기려던 연결은 사라진다. */
  readonly merged: boolean;
};

/**
 * 기록 하나를 요청(과 작업)에 한 역할로 연결한다. 받는 쪽은 대상이 있는지 이미 확인했다.
 * 같은 연결이 이미 있으면 그 연결을 돌려준다. 비서가 다시 연결하면 아무것도 바꾸지 않고,
 * 사용자가 다시 연결하면 사용자가 정한 연결로 표시한다.
 * 사용자가 그 요청에서 끊은 기록은 비서가 어느 역할로도, 어느 작업에도 새로 연결할 수 없다.
 * 사용자가 연결하면 새 지시이므로 끊었다는 표시를 지운다. 지운 표시는 `notes`에 모아 요청의 건에 적는다.
 */
export function connectRecord(
  scope: WriteScope,
  record: Row,
  requestId: string,
  taskId: string | null,
  role: LinkRole,
  notes: LinkNotes,
): LinkRecordResult {
  const recordId = String(record.id);
  if (record.source === CONVERSATION_SOURCE && role !== "intake") {
    throw new LedgerError(
      "conversation_record_intake_only",
      "직접 맡긴 말은 접수 원본으로만 연결한다",
    );
  }
  const byUser = scope.actor.kind === "user";
  const existing = scope.get(
    `SELECT id, user_set FROM links
      WHERE record_id = ? AND request_id = ? AND role = ? AND task_id IS ?`,
    recordId,
    requestId,
    role,
    taskId,
  );
  if (existing !== undefined) {
    const id = String(existing.id);
    // 남아 있던 연결을 비서가 다시 연결하는 것은 새로 연결하는 것이 아니어서 끊은 표시가 있어도 막지 않는다.
    if (byUser) {
      if (existing.user_set === 0) {
        scope.run("UPDATE links SET user_set = 1 WHERE id = ?", id);
        scope.record({
          target: { kind: "link", id },
          requestId,
          before: { userSet: false },
          after: { userSet: true },
        });
      }
      // 이미 사용자가 정한 연결이면 연결의 건이 남지 않는다. 지운 표시와 사유는 요청의 건에서 안다.
      if (unseverNoting(scope, notes, recordId, requestId)) {
        noteLink(scope, notes, requestId, "linked", { linkId: id, recordId });
      }
    }
    return { id, added: false };
  }
  if (!byUser && isSevered(scope, recordId, requestId)) {
    throw new LedgerError(
      "link_severed_by_user",
      `사용자가 그 요청에서 끊은 기록은 비서가 어느 역할로도 다시 연결할 수 없다 (기록 ${recordId}, 요청 ${requestId}). 필요하면 확인할 사항으로 묻는다`,
    );
  }
  const id = scope.newId();
  scope.run(
    `INSERT INTO links (id, record_id, request_id, task_id, role, user_set)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    recordId,
    requestId,
    taskId,
    role,
    byUser ? 1 : 0,
  );
  // 제목을 마지막으로 쓴 뒤에 기록이 연결됐는지 가리는 데 쓴다.
  scope.run("UPDATE requests SET added_seq = ? WHERE id = ?", scope.seq, requestId);
  scope.record({
    target: { kind: "link", id },
    requestId,
    before: null,
    after: { recordId, requestId, taskId, role, userSet: byUser },
  });
  if (byUser && unseverNoting(scope, notes, recordId, requestId)) {
    noteLink(scope, notes, requestId, "linked", { linkId: id, recordId });
  }
  return { id, added: true };
}

/**
 * 쓰기 하나를 직접 불렀으면 요청의 건에 적을 것을 그 쓰기 하나의 것만 모아 바로 남긴다.
 * 답하면서 부른 쓰기는 답 전체의 것을 모으는 곳(`shared`)을 받아, 답하는 쓰기가 마지막에 한 번 남긴다.
 */
function withNotes<Result>(
  scope: WriteScope,
  shared: LinkNotes | undefined,
  body: (notes: LinkNotes) => Result,
): Result {
  if (shared !== undefined) {
    return body(shared);
  }
  const notes = newLinkNotes();
  const result = body(notes);
  flushLinkNotes(scope, notes, () => scope);
  return result;
}

/** 기록을 요청(필요하면 그 요청의 작업)에 연결한다. 사용자가 만든 연결은 사용자가 정한 것으로 표시한다. */
export function linkRecord(
  scope: WriteScope,
  input: LinkRecordInput,
  shared?: LinkNotes,
): LinkRecordResult {
  const fields = checkedFields(input, "linkRecord의 인자", [
    "recordId",
    "requestId",
    "taskId",
    "role",
  ]);
  const role = oneOf(fields.role, "연결의 역할(role)", LINK_ROLES);
  const record = existingRecord(scope, fields.recordId);
  const requestId = String(existingRequest(scope, fields.requestId).id);
  const taskId = taskOfRequest(scope, requestId, fields.taskId);
  return withNotes(scope, shared, (notes) =>
    connectRecord(scope, record, requestId, taskId, role, notes),
  );
}

/** 사용자가 만들었거나 옮긴 연결은 비서가 끊거나 옮길 수 없다. */
function assertNotUserSet(scope: WriteScope, link: Row): void {
  if (scope.actor.kind !== "user" && link.user_set === 1) {
    throw new LedgerError(
      "user_link_protected",
      `사용자가 만들었거나 옮긴 연결은 비서가 끊거나 옮길 수 없다 (${String(link.id)})`,
    );
  }
}

/**
 * 연결을 끊는다. 끊은 연결은 줄을 지우고 변경 이력에만 남긴다.
 * 사용자가 끊으면 끊었다는 사실을 기록과 요청의 쌍으로 남긴다. 그 뒤로 비서는 그 기록을 그 요청에 어느 역할로도
 * 새로 연결할 수 없다. 그 기록의 다른 연결이 그 요청에 남아 있으면 그 연결은 그대로다.
 * 비서는 사용자가 정한 연결을 끊을 수 없다. 비서가 끊은 연결에는 표시가 남지 않는다.
 * 사용자가 나눈 요청과 사용자가 합친 요청에서는 비서가 어떤 기록의 마지막 남은 연결을 끊을 수 없다.
 * 다른 요청에 먼저 연결한 뒤 여기서 끊어 기록을 옮겨 내는 길을 막으려는 것이다. 그 기록의 다른 연결이
 * 그 요청에 남으면 끊을 수 있다.
 */
export function unlinkRecord(
  scope: WriteScope,
  input: UnlinkRecordInput,
  shared?: LinkNotes,
): void {
  const fields = checkedFields(input, "unlinkRecord의 인자", ["linkId"]);
  const link = existingLink(scope, fields.linkId);
  const linkId = String(link.id);
  const requestId = String(link.request_id);
  const recordId = String(link.record_id);
  assertNotUserSet(scope, link);
  const remains = scope.get(
    "SELECT 1 FROM links WHERE record_id = ? AND request_id = ? AND id <> ? LIMIT 1",
    recordId,
    requestId,
    linkId,
  );
  if (remains === undefined) {
    assertAssistantMayTakeOut(
      scope,
      scope.get("SELECT * FROM requests WHERE id = ?", requestId) as Row,
      "어떤 기록의 마지막 남은 연결을 끊을",
    );
  }
  withNotes(scope, shared, (notes) => {
    scope.run("DELETE FROM links WHERE id = ?", linkId);
    // 끊어서 지운 연결은 이전 값에 줄의 내용을 모두 적는다.
    scope.record({
      target: { kind: "link", id: linkId },
      requestId,
      before: linkSnapshot(link),
      after: null,
    });
    // 끊었다는 표시가 새로 생겼으면 그 요청의 건에 적는다.
    if (scope.actor.kind === "user" && severNoting(scope, notes, recordId, requestId)) {
      noteLink(scope, notes, requestId, "unlinked", { linkId, recordId });
    }
  });
}

/**
 * 연결을 다른 요청(이나 같은 요청의 다른 작업)으로 옮긴다. 역할은 그대로다.
 * - 사용자가 옮기면 사용자가 정한 연결로 표시한다. 다른 요청으로 옮겨 냈으면 떠나는 요청에 그 기록을 끊었다는
 *   표시를 남기고, 옮겨 간 요청에 있던 그 기록의 끊은 표시는 지운다. 같은 요청 안에서 옮겨도 그 표시를 지운다.
 * - 비서는 사용자가 만들었거나 옮긴 연결을 옮길 수 없고, 사용자가 그 기록을 끊은 요청으로 옮길 수 없다.
 *   같은 요청의 다른 작업으로 옮길 때도 사용자가 그 요청에서 끊은 기록이면 옮길 수 없다. 끊은 연결을 그렇게
 *   다시 만들 수 있기 때문이다. 사용자가 나눈 요청과 사용자가 합친 요청에서는 다른 요청으로 옮겨 낼 수 없다.
 * - 옮겨 간 곳에 같은 기록의 같은 역할 연결이 이미 있으면 하나로 합친다. 어느 한쪽이라도 사용자가 정한 연결이었으면
 *   남는 연결도 그렇다.
 * 닫혔거나 끝내기로 정한 요청이어도 막지 않는다. 받는 요청에는 제목을 쓴 뒤에 더해진 것으로 센다.
 * 변경 이력에는 옮긴 연결의 건을 남기고, 두 요청에 걸쳐 옮겼으면 떠나는 요청과 받는 요청의 건에 모은다.
 */
export function moveRecord(
  scope: WriteScope,
  input: MoveRecordInput,
  shared?: LinkNotes,
): MoveRecordResult {
  const fields = checkedFields(input, "moveRecord의 인자", ["linkId", "toRequestId", "toTaskId"]);
  const link = existingLink(scope, fields.linkId);
  const linkId = String(link.id);
  const recordId = String(link.record_id);
  const fromRequestId = String(link.request_id);
  const fromTaskId = (link.task_id as string | null) ?? null;
  const toRequestId = String(existingRequest(scope, fields.toRequestId).id);
  const toTaskId = taskOfRequest(scope, toRequestId, fields.toTaskId);
  const crossing = toRequestId !== fromRequestId;
  if (!crossing && toTaskId === fromTaskId) {
    throw new LedgerError("invalid_argument", "옮겨 갈 곳이 그 연결이 지금 있는 곳과 같다");
  }
  const byUser = scope.actor.kind === "user";
  assertNotUserSet(scope, link);
  if (crossing) {
    assertAssistantMayTakeOut(
      scope,
      scope.get("SELECT * FROM requests WHERE id = ?", fromRequestId) as Row,
      "작업이나 기록을 다른 요청으로 옮겨 낼",
    );
  }
  // 옮겨 간 곳이 같은 요청이어도 본다. 남은 연결을 끊은 작업으로 옮기면 끊은 연결이 다시 생긴다.
  if (!byUser && isSevered(scope, recordId, toRequestId)) {
    throw new LedgerError(
      "link_severed_by_user",
      `사용자가 그 요청에서 끊은 기록은 비서가 그 요청으로 옮기거나 그 요청 안에서 옮길 수 없다 (기록 ${recordId}, 요청 ${toRequestId})`,
    );
  }
  return withNotes(scope, shared, (notes) => {
    // 이 쓰기에서 이미 그 연결에 moveRecord의 건을 남겼으면, 또 옮기면 같은 대상에 같은 쓰기 이름의 건이 둘이 된다.
    // 겹친 연결을 흡수하면서 사용자가 정한 연결이 된 것도 그 건을 남긴 것이다. 값이 바뀌지 않아 건을 남기지 않은
    // 연결은 같은 답에서 옮길 수 있다.
    if (notes.movedLinks.has(linkId)) {
      throw new LedgerError(
        "duplicate_change",
        `답하면서 한 연결에 같은 쓰기의 변경 이력을 두 번 남길 수 없다 (moveRecord, link ${linkId})`,
      );
    }
    const userSet = byUser || link.user_set === 1;
    const same = scope.get(
      `SELECT id, user_set FROM links
        WHERE record_id = ? AND request_id = ? AND role = ? AND task_id IS ?`,
      recordId,
      toRequestId,
      String(link.role),
      toTaskId,
    );
    let resultId = linkId;
    if (same !== undefined) {
      // 같은 연결이 겹치면 하나로 합친다. 사라진 연결의 이전 값과 남은 연결의 식별자를 적는다.
      resultId = String(same.id);
      notes.movedLinks.add(linkId);
      scope.run("DELETE FROM links WHERE id = ?", linkId);
      scope.record({
        target: { kind: "link", id: linkId },
        requestId: fromRequestId,
        before: linkSnapshot(link),
        after: { mergedInto: resultId },
      });
      if (userSet && same.user_set === 0) {
        notes.movedLinks.add(resultId);
        scope.run("UPDATE links SET user_set = 1 WHERE id = ?", resultId);
        scope.record({
          target: { kind: "link", id: resultId },
          requestId: toRequestId,
          before: { userSet: false },
          after: { userSet: true },
        });
      }
    } else {
      notes.movedLinks.add(linkId);
      scope.run(
        "UPDATE links SET request_id = ?, task_id = ?, user_set = ? WHERE id = ?",
        toRequestId,
        toTaskId,
        userSet ? 1 : 0,
        linkId,
      );
      scope.record({
        target: { kind: "link", id: linkId },
        requestId: toRequestId,
        before: { requestId: fromRequestId, taskId: fromTaskId, userSet: link.user_set === 1 },
        after: { requestId: toRequestId, taskId: toTaskId, userSet },
      });
      if (crossing) {
        // 다른 요청에서 옮겨 온 기록도 제목을 쓴 뒤에 더해진 것으로 센다.
        scope.run("UPDATE requests SET added_seq = ? WHERE id = ?", scope.seq, toRequestId);
      }
    }
    // 요청의 건에 적을 항목. 옮겨 간 곳의 같은 연결과 겹쳐 하나로 합쳐졌으면 남은 연결도 적는다.
    const item = { linkId, recordId, ...(same === undefined ? {} : { mergedInto: resultId }) };
    // 사용자가 옮겨 낸 기록은 떠나는 요청에서 끊은 것이고, 옮겨 온 곳에는 새로 연결한 것이다.
    const unsevered = byUser && unseverNoting(scope, notes, recordId, toRequestId);
    if (crossing) {
      if (byUser) {
        severNoting(scope, notes, recordId, fromRequestId);
      }
      noteLink(scope, notes, fromRequestId, "movedOut", { ...item, toRequestId });
      noteLink(scope, notes, toRequestId, "movedIn", { ...item, fromRequestId });
    } else if (unsevered) {
      // 같은 요청 안에서 옮긴 것은 연결의 건만 남기는데, 끊었다는 표시가 사라졌으면 요청의 건도 남긴다.
      noteLink(scope, notes, toRequestId, "movedWithin", item);
    }
    return { id: resultId, merged: same !== undefined };
  });
}

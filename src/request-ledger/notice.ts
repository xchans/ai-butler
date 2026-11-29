// 알릴 일. 사용자에게 전할 일이고, 전하는 일은 화면이 한다.

import { bundleBuilder, type CausedResult, existingResult, recalled } from "./cause.ts";
import type { Row, WriteScope } from "./changes.ts";
import { inReadTransaction, type LedgerDb } from "./db.ts";
import { LedgerError } from "./errors.ts";
import { currentRequestRow } from "./get-request.ts";
import { checkedFields, oneOf, optionalText, requiredText } from "./input.ts";
import { existingOpenItem, existingRequest, taskOfRequest } from "./lookup.ts";

export const NOTICE_KINDS = [
  "new_request",
  "my_turn",
  "open_item",
  "verified_result",
  "closed",
] as const;

/** 알릴 일의 종류. 새 요청, 내 차례, 확인할 사항, 확인된 결과, 닫힘이다. */
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const NOTICE_STATES = ["undelivered", "unseen", "seen"] as const;

/** 알릴 일이 어디까지 갔는지. 전하지 않은 것, 전했지만 사용자가 보지 않은 것, 사용자가 본 것이다. */
export type NoticeState = (typeof NOTICE_STATES)[number];

export type AddNoticeInput = {
  /** 어느 요청에 대한 것인지. */
  readonly requestId: string;
  /** 작업에 대한 것이면 그 작업. */
  readonly taskId?: string | null;
  /** 확인할 사항에 대한 것이면 그 확인할 사항. */
  readonly openItemId?: string | null;
  readonly kind: NoticeKind;
  /** 전할 내용. */
  readonly content: string;
  /** 이 알릴 일을 남기게 한 원인. 비서만 적는다. */
  readonly cause?: string | null;
};

/**
 * 알릴 일을 남기는 결과. 원인을 적었고 같은 원인의 묶음이 이미 있으면 새로 만들지 않고 그 묶음을 돌려준다.
 */
export type AddNoticeResult = CausedResult;

/**
 * 다른 쓰기와 함께 남기는 알릴 일. 종류와 전할 내용만 받고, 대상(요청, 작업, 확인할 사항)은 함께 남기는 쓰기의
 * 대상으로 원장이 채운다. 함께 받은 알릴 일이 규칙에 어긋나면 그 쓰기 전체를 거부한다.
 */
export type AttachedNoticeInput = {
  readonly kind: NoticeKind;
  readonly content: string;
};

/**
 * 완료나 보류 풀기와 함께 남기는 알릴 일. 같은 요청의 다른 작업을 대상으로 적을 수 있다. 선행 작업이 끝나 사용자의 작업을
 * 진행할 수 있게 된 것을 그 작업에 달아 알리려는 것이다.
 */
export type TaskNoticeInput = AttachedNoticeInput & {
  /** 알릴 일을 달 작업. 같은 요청의 작업이어야 한다. 적지 않으면 완료한 작업이나 보류의 대상에 단다. */
  readonly taskId?: string | null;
};

/** 확인을 마친 알릴 일. 저장은 `insertNotice`가 한다. */
export type NoticeDraft = {
  readonly requestId: string;
  readonly taskId: string | null;
  readonly openItemId: string | null;
  readonly kind: NoticeKind;
  readonly content: string;
};

/** 함께 받은 알릴 일의 형태를 확인한다. 없으면 null. 대상은 부르는 쪽이 채운다. */
export function checkedAttachedNotice(
  value: unknown,
): { readonly kind: NoticeKind; readonly content: string } | null {
  if (value === undefined || value === null) {
    return null;
  }
  const fields = checkedFields(value, "함께 남기는 알릴 일(notice)", ["kind", "content"]);
  return {
    kind: oneOf(fields.kind, "알릴 일의 종류(kind)", NOTICE_KINDS),
    content: requiredText(fields.content, "전할 내용(content)"),
  };
}

/**
 * 완료나 보류 풀기와 함께 받은 알릴 일의 형태를 확인한다. 없으면 null. 대상 작업을 적었으면 그 요청의 작업인지 확인하고,
 * 적지 않았으면 `fallbackTaskId`에 단다.
 */
export function checkedTaskNotice(
  scope: WriteScope,
  value: unknown,
  requestId: string,
  fallbackTaskId: string | null,
): { readonly taskId: string | null; readonly kind: NoticeKind; readonly content: string } | null {
  if (value === undefined || value === null) {
    return null;
  }
  const fields = checkedFields(value, "함께 남기는 알릴 일(notice)", ["kind", "content", "taskId"]);
  const kind = oneOf(fields.kind, "알릴 일의 종류(kind)", NOTICE_KINDS);
  const content = requiredText(fields.content, "전할 내용(content)");
  const taskId =
    fields.taskId === undefined || fields.taskId === null
      ? fallbackTaskId
      : taskOfRequest(scope, requestId, fields.taskId);
  return { taskId, kind, content };
}

/** 확인을 마친 알릴 일을 저장하고 변경 이력을 남긴다. 검사는 부르는 쪽이 마친 뒤에 부른다. */
export function insertNotice(scope: WriteScope, draft: NoticeDraft, cause: string | null): string {
  const { requestId, taskId, openItemId, kind, content } = draft;
  const id = scope.newId();
  scope.run(
    `INSERT INTO notices (id, request_id, task_id, open_item_id, kind, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    taskId,
    openItemId,
    kind,
    content,
    scope.at,
  );
  scope.record({
    target: { kind: "notice", id },
    requestId,
    before: null,
    after: {
      requestId,
      taskId,
      openItemId,
      kind,
      // 내용은 "본문은 옮겨 적지 않는다"에 따라 적지 않는다. 버전 15까지 남긴 건에는 들어 있고 그대로 둔다.
      createdAt: scope.at,
      ...(cause === null ? {} : { cause }),
    },
  });
  return id;
}

export type MarkNoticeInput = { readonly noticeId: string };

export type ListNoticesFilter = {
  /** 이 상태인 것만. */
  readonly state?: NoticeState;
  /** 이 요청에 대한 것만. */
  readonly requestId?: string;
};

/** 알릴 일 하나. 대상과 내용이 함께 나온다. */
export type Notice = {
  readonly id: string;
  readonly requestId: string;
  readonly taskId: string | null;
  readonly openItemId: string | null;
  readonly kind: NoticeKind;
  readonly content: string;
  /** 만든 시각. */
  readonly createdAt: string;
  /** 전한 시각. 아직 전하지 않았으면 null. */
  readonly deliveredAt: string | null;
  /** 사용자가 본 시각. 아직 보지 않았으면 null. */
  readonly seenAt: string | null;
  readonly state: NoticeState;
};

/**
 * 알릴 일을 남긴다. 비서는 원인을 적을 수 있고, 같은 원인으로 남긴 것이 이미 있으면 새로 만들지 않고
 * 그 원인의 가장 나중 묶음을 돌려준다. 이때는 새로 쓸 때의 검사를 하지 않는다.
 */
export function addNotice(scope: WriteScope, input: AddNoticeInput): AddNoticeResult {
  const { cause, existing } = recalled(scope, input, "addNotice의 인자");
  if (existing !== undefined) {
    return existingResult(existing);
  }
  const fields = checkedFields(input, "addNotice의 인자", [
    "requestId",
    "taskId",
    "openItemId",
    "kind",
    "content",
    "cause",
  ]);
  const requestId = String(existingRequest(scope, fields.requestId).id);
  const taskId = taskOfRequest(scope, requestId, fields.taskId);
  let openItemId: string | null = null;
  if (fields.openItemId !== undefined && fields.openItemId !== null) {
    const openItem = existingOpenItem(scope, fields.openItemId);
    openItemId = String(openItem.id);
    if (openItem.request_id !== requestId) {
      throw new LedgerError(
        "invalid_argument",
        `확인할 사항(${openItemId})이 그 요청(${requestId})에 속하지 않는다`,
      );
    }
    // 작업과 확인할 사항을 둘 다 가리키면 그 확인할 사항은 그 작업에 달린 것이어야 한다.
    if (taskId !== null && openItem.task_id !== taskId) {
      throw new LedgerError(
        "open_item_not_on_task",
        `확인할 사항(${openItemId})이 그 작업(${taskId})에 달린 것이 아니다`,
      );
    }
  }
  const kind = oneOf(fields.kind, "알릴 일의 종류(kind)", NOTICE_KINDS);
  const content = requiredText(fields.content, "전할 내용(content)");
  const id = insertNotice(scope, { requestId, taskId, openItemId, kind, content }, cause);
  const bundle = bundleBuilder(scope, cause);
  bundle.add("notice", id);
  return bundle.result(id);
}

function existingNotice(scope: WriteScope, noticeId: unknown): Row {
  const id = requiredText(noticeId, "noticeId");
  const row = scope.get("SELECT * FROM notices WHERE id = ?", id);
  if (row === undefined) {
    throw new LedgerError("notice_not_found", `알릴 일이 없다 (${id})`);
  }
  return row;
}

/** 알릴 일을 전했다고 표시한다. 이미 전한 것이면 아무것도 바꾸지 않는다. */
export function markNoticeDelivered(scope: WriteScope, input: MarkNoticeInput): void {
  const fields = checkedFields(input, "markNoticeDelivered의 인자", ["noticeId"]);
  const row = existingNotice(scope, fields.noticeId);
  if (row.delivered_at !== null) {
    return;
  }
  const id = String(row.id);
  scope.run("UPDATE notices SET delivered_at = ? WHERE id = ?", scope.at, id);
  scope.record({
    target: { kind: "notice", id },
    requestId: String(row.request_id),
    before: { deliveredAt: null },
    after: { deliveredAt: scope.at },
  });
}

/**
 * 사용자가 알릴 일을 봤다고 표시한다. 사용자만 쓴다. 이미 본 것이면 아무것도 바꾸지 않는다.
 * 화면에서 먼저 봐서 아직 전하지 않은 것이면 전한 시각도 같은 시각으로 채운다.
 */
export function markNoticeSeen(scope: WriteScope, input: MarkNoticeInput): void {
  const fields = checkedFields(input, "markNoticeSeen의 인자", ["noticeId"]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "알릴 일을 봤다는 표시는 사용자만 한다");
  }
  const row = existingNotice(scope, fields.noticeId);
  if (row.seen_at !== null) {
    return;
  }
  const undelivered = row.delivered_at === null;
  scope.run(
    "UPDATE notices SET seen_at = ?, delivered_at = coalesce(delivered_at, ?) WHERE id = ?",
    scope.at,
    scope.at,
    String(row.id),
  );
  scope.record({
    target: { kind: "notice", id: String(row.id) },
    requestId: String(row.request_id),
    before: { seenAt: null, ...(undelivered ? { deliveredAt: null } : {}) },
    after: { seenAt: scope.at, ...(undelivered ? { deliveredAt: scope.at } : {}) },
  });
}

const STATE_CONDITIONS: Record<NoticeState, string> = {
  undelivered: "delivered_at IS NULL",
  unseen: "delivered_at IS NOT NULL AND seen_at IS NULL",
  seen: "seen_at IS NOT NULL",
};

/**
 * 알릴 일을 만든 순서대로 돌려준다. 전하지 않은 것, 전했지만 보지 않은 것, 본 것을 따로 조회할 수 있다.
 * 다른 요청에 합쳐진 요청으로 거르면 합쳐져 들어간 요청의 알릴 일이 나온다. 알릴 일도 그 요청으로 옮겨졌다.
 * 조회 한 번은 한 시점의 값을 돌려준다. 합쳐져 들어간 요청을 찾는 것과 알릴 일을 읽는 것 사이에
 * 다른 프로세스가 요청을 합쳐도, 어느 시점에도 없던 빈 결과가 나오지 않는다.
 */
export function listNotices(db: LedgerDb, filter: ListNoticesFilter = {}): Notice[] {
  const fields = checkedFields(filter, "listNotices의 인자", ["state", "requestId"]);
  const state =
    fields.state === undefined ? undefined : oneOf(fields.state, "state", NOTICE_STATES);
  const requestId = optionalText(fields.requestId, "requestId");
  return inReadTransaction(db, () => {
    const conditions: string[] = [];
    const params: string[] = [];
    if (state !== undefined) {
      conditions.push(STATE_CONDITIONS[state]);
    }
    // 거둔 확인할 사항을 가리키는 알릴 일은 전하지 않은 것과 보지 않은 것의 조회에 나오지 않는다.
    if (state === "undelivered" || state === "unseen") {
      conditions.push(
        "(open_item_id IS NULL OR open_item_id NOT IN (SELECT id FROM open_items WHERE voided_at IS NOT NULL))",
      );
    }
    if (requestId !== null) {
      conditions.push("request_id = ?");
      params.push(String(currentRequestRow(db, requestId)?.id ?? requestId));
    }
    const rows = db
      .prepare(
        `SELECT id, request_id, task_id, open_item_id, kind, content, created_at, delivered_at, seen_at
           FROM notices
          ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
          ORDER BY rowid`,
      )
      .all(...params);
    return rows.map(
      (row): Notice => ({
        id: String(row.id),
        requestId: String(row.request_id),
        taskId: (row.task_id as string | null) ?? null,
        openItemId: (row.open_item_id as string | null) ?? null,
        kind: row.kind as NoticeKind,
        content: String(row.content),
        createdAt: String(row.created_at),
        deliveredAt: (row.delivered_at as string | null) ?? null,
        seenAt: (row.seen_at as string | null) ?? null,
        state: row.seen_at !== null ? "seen" : row.delivered_at !== null ? "unseen" : "undelivered",
      }),
    );
  });
}

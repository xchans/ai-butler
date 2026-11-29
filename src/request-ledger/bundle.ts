// 묶음. 기록과 작업이 어느 요청에 속하는지를 바꾸는 쓰기(기록을 옮기고 끊기, 합치기, 나누기, 작업 옮기기)가
// 함께 쓰는 것을 둔다. 사용자가 끊은 연결과 사용자가 나눈 요청이라는 표시, 작업을 다른 요청으로 옮기는 일,
// 두 요청에 걸친 쓰기가 남기는 변경 이력이다.
import type { Row, WriteScope } from "./changes.ts";
import { touchDelegation } from "./delegation.ts";
import { assertNotClosed, readEnding } from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { inheritHold } from "./hold.ts";
import type { JsonValue, WriteAction } from "./types.ts";

/**
 * 합치거나 나눌 수 있고 작업을 옮겨 내거나 받을 수 있는 요청인지 확인한다.
 * 닫혔거나 끝내기로 정한 요청은 그럴 수 없다. 먼저 다시 열거나 사유를 거둔다.
 * 기록을 연결하거나 옮기는 것은 막지 않으므로 그 쓰기들은 이 검사를 하지 않는다.
 */
export function assertRegroupable(scope: WriteScope, request: Row): void {
  assertNotClosed(request);
  const ending = readEnding(scope, String(request.id));
  if (ending !== null) {
    throw new LedgerError(
      "ending_in_effect",
      `끝내기로 정한 요청은 합치거나 나눌 수 없고 작업을 옮겨 내거나 받을 수 없다 (${String(request.id)}, ${ending.reason}). 먼저 사유를 거둔다`,
    );
  }
}

/** 사용자가 그 기록을 그 요청에서 끊었다는 표시가 있는지. 있으면 비서는 그 기록을 그 요청에 새로 연결할 수 없다. */
export function isSevered(scope: WriteScope, recordId: string, requestId: string): boolean {
  return (
    scope.get(
      "SELECT 1 FROM severed_links WHERE record_id = ? AND request_id = ?",
      recordId,
      requestId,
    ) !== undefined
  );
}

/** 사용자가 그 기록을 그 요청에서 끊었다는 표시를 남긴다. 이미 있으면 그대로다. */
export function markSevered(scope: WriteScope, recordId: string, requestId: string): void {
  scope.run(
    "INSERT OR IGNORE INTO severed_links (record_id, request_id) VALUES (?, ?)",
    recordId,
    requestId,
  );
}

/** 끊었다는 표시를 지운다. 사용자가 그 기록을 그 요청에 다시 연결하거나 옮겨 오면 지운다. */
export function clearSevered(scope: WriteScope, recordId: string, requestId: string): void {
  scope.run(
    "DELETE FROM severed_links WHERE record_id = ? AND request_id = ?",
    recordId,
    requestId,
  );
}

/** 사용자가 나눈 두 요청의 쌍을 저장하는 순서. 두 식별자 가운데 작은 쪽이 앞이다. */
function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** 사용자가 나눈 두 요청인지. 그런 두 요청은 비서가 한 요청에 모을 수 없고 그 사이에서 작업이나 기록을 옮길 수 없다. */
export function isUserSplit(scope: WriteScope, a: string, b: string): boolean {
  return (
    scope.get(
      "SELECT 1 FROM user_splits WHERE request_id = ? AND other_request_id = ?",
      ...orderedPair(a, b),
    ) !== undefined
  );
}

/** 두 요청이 사용자가 나눈 요청이라는 표시를 남긴다. 이미 있으면 그대로다. */
export function addUserSplit(scope: WriteScope, a: string, b: string): void {
  scope.run(
    "INSERT OR IGNORE INTO user_splits (request_id, other_request_id) VALUES (?, ?)",
    ...orderedPair(a, b),
  );
}

/** 두 요청이 사용자가 나눈 요청이라는 표시를 지운다. */
export function removeUserSplit(scope: WriteScope, a: string, b: string): void {
  scope.run(
    "DELETE FROM user_splits WHERE request_id = ? AND other_request_id = ?",
    ...orderedPair(a, b),
  );
}

/** 그 요청과 사용자가 나눈 사이인 요청들. */
export function userSplitPartners(scope: WriteScope, requestId: string): string[] {
  return scope
    .all(
      `SELECT CASE WHEN request_id = ?1 THEN other_request_id ELSE request_id END AS partner
         FROM user_splits
        WHERE request_id = ?1 OR other_request_id = ?1
        ORDER BY rowid`,
      requestId,
    )
    .map((row) => String(row.partner));
}

/**
 * 비서가 그 요청에서 작업이나 기록을 빼내도 되는지 확인한다.
 * 사용자가 나눈 요청(나눈 상대가 있는 요청)과 사용자가 다른 요청을 합쳐 넣은 요청에서는 작업과 기록을 어느 요청으로든
 * 옮겨 낼 수 없고, 어떤 기록의 마지막 남은 연결을 끊을 수도 없다. 상대 요청으로 바로 옮기는 것뿐 아니라
 * 다른 요청을 거치거나, 다른 요청에 먼저 연결한 뒤 여기서 끊어 옮기는 길도 막으려는 것이다.
 * 나가는 쪽 요청의 상태가 기준이다. 그 요청으로 옮겨 오는 것은 막지 않고, 사용자가 하는 것은 모두 받는다.
 * `what`은 오류에 적을, 하려던 일이다.
 */
export function assertAssistantMayTakeOut(scope: WriteScope, request: Row, what: string): void {
  if (scope.actor.kind === "user") {
    return;
  }
  const requestId = String(request.id);
  if (request.user_merged === 1) {
    throw new LedgerError(
      "user_merged_protected",
      `사용자가 합친 요청에서는 비서가 ${what} 수 없다 (${requestId})`,
    );
  }
  if (userSplitPartners(scope, requestId).length > 0) {
    throw new LedgerError(
      "user_split_protected",
      `사용자가 나눈 요청에서는 비서가 ${what} 수 없다 (${requestId})`,
    );
  }
}

/** 한 요청에 걸려 있는 표시. 사용자가 그 요청에서 끊은 기록들과, 사용자가 그 요청과 나눈 요청들이다. */
export type Markers = {
  readonly severed: readonly string[];
  readonly splitFrom: readonly string[];
};

/** 이 쓰기가 새로 만드는 요청의 표시. 아직 아무것도 없다. */
export const NO_MARKERS: Markers = { severed: [], splitFrom: [] };

export function readMarkers(scope: WriteScope, requestId: string): Markers {
  return {
    severed: scope
      .all("SELECT record_id FROM severed_links WHERE request_id = ? ORDER BY rowid", requestId)
      .map((row) => String(row.record_id)),
    splitFrom: userSplitPartners(scope, requestId),
  };
}

/**
 * 한 쓰기에서 그 요청의 표시가 어떻게 바뀌었는지. 변경 이력의 요청의 건에 적는다.
 * 끊었다는 표시는 생긴 기록(`severedAdded`)과 사라진 기록(`severedRemoved`)을,
 * 나눴다는 표시는 생긴 상대 요청(`userSplitAdded`)과 사라진 상대 요청(`userSplitRemoved`)을 각각 적는다.
 * 이미 있어 바뀌지 않은 쌍은 적지 않는다. 바뀐 것이 없는 종류는 항목도 없다.
 */
export function markerChanges(before: Markers, after: Markers): { [key: string]: JsonValue } {
  const changes: { [key: string]: JsonValue } = {};
  const diff = (key: string, from: readonly string[], to: readonly string[]): void => {
    const only = to.filter((id) => !from.includes(id));
    if (only.length > 0) {
      changes[key] = only;
    }
  };
  diff("severedAdded", before.severed, after.severed);
  diff("severedRemoved", after.severed, before.severed);
  diff("userSplitAdded", before.splitFrom, after.splitFrom);
  diff("userSplitRemoved", after.splitFrom, before.splitFrom);
  return changes;
}

/** 변경 이력에 적는 연결 한 줄의 내용. */
export function linkSnapshot(link: Row): { [key: string]: JsonValue } {
  return {
    recordId: String(link.record_id),
    requestId: String(link.request_id),
    taskId: (link.task_id as string | null) ?? null,
    role: String(link.role),
    userSet: link.user_set === 1,
  };
}

/** 한 쓰기가 다른 요청으로 옮긴 것들. 종류마다 식별자다. */
export type Moved = {
  readonly tasks: string[];
  readonly links: string[];
  readonly holds: string[];
  readonly openItems: string[];
  readonly notices: string[];
  readonly materials: string[];
  /** 작업과 함께 옮긴 그 작업에 대한 확인 내용. */
  readonly checks: string[];
  /** 작업과 함께 옮긴 그 작업에 준 방향 변경, 합치면서 옮긴 요청에 준 방향 변경. */
  readonly directions: string[];
  /** 합치면서 옮긴 다음 작업 판단의 기록. */
  readonly plans: string[];
};

export function nothingMoved(): Moved {
  return {
    tasks: [],
    links: [],
    holds: [],
    openItems: [],
    notices: [],
    materials: [],
    checks: [],
    directions: [],
    plans: [],
  };
}

/** 변경 이력에 적는 모습. 옮긴 것이 있는 종류만 적는다. */
function movedSnapshot(moved: Moved): JsonValue {
  return Object.fromEntries(Object.entries(moved).filter(([, ids]) => ids.length > 0));
}

/**
 * 작업 하나를 다른 요청으로 옮긴다. 합치기, 나누기, `moveTask`가 함께 쓴다.
 * 검사는 부르는 쪽이 모두 마친 뒤에 부른다. 여기서는 거부하지 않는다.
 * - 작업의 속한 요청을 바꾼다. 더한 쓰기 순번은 그대로 둔다. 사용자가 옮겼으면 사용자가 옮긴 작업으로 표시한다.
 * - 그 작업을 가리키는 연결, 확인할 사항, 준비 자료, 보류, 알릴 일, 확인 내용, 방향 변경이 함께 간다. 알릴 일은 그 작업에 대한
 *   것과 그 작업에 달린 확인할 사항에 대한 것이 모두 간다.
 * - 떠나는 요청에 건 보류(`inherited`)가 있으면 작업이 물려받는다. 보류마다 그 작업의 보류로 새 줄을 만든다.
 * - 받는 요청에 작업이 더해진 쓰기 순번을 이 쓰기로 바꾼다. 제목을 쓴 뒤에 더해진 것으로 센다.
 * 옮긴 작업마다 변경 이력을 한 건 남기고, 함께 간 것의 식별자는 `moved`에 모아 부르는 쪽이 두 요청의 건에 적는다.
 */
export function relocateTask(
  scope: WriteScope,
  task: Row,
  toRequestId: string,
  inherited: readonly Row[],
  moved: Moved,
): void {
  const taskId = String(task.id);
  const fromRequestId = String(task.request_id);
  const wasUserPlaced = task.user_placed === 1;
  const userPlaced = scope.actor.kind === "user" || wasUserPlaced;
  scope.run(
    "UPDATE tasks SET request_id = ?, user_placed = ? WHERE id = ?",
    toRequestId,
    userPlaced ? 1 : 0,
    taskId,
  );
  const follow = (table: string, into: string[], where = "task_id = ?1"): void => {
    const rows = scope.all(`SELECT id FROM ${table} WHERE ${where} ORDER BY rowid`, taskId);
    scope.run(`UPDATE ${table} SET request_id = ?2 WHERE ${where}`, taskId, toRequestId);
    into.push(...rows.map((row) => String(row.id)));
  };
  follow("links", moved.links);
  follow("open_items", moved.openItems);
  follow("materials", moved.materials);
  follow("holds", moved.holds);
  follow(
    "notices",
    moved.notices,
    "task_id = ?1 OR open_item_id IN (SELECT id FROM open_items WHERE task_id = ?1)",
  );
  // 그 작업에 대한 확인 내용도 작업을 따라가고, 연결이나 확인할 사항처럼 옮긴 것으로 두 요청의 건에 적는다.
  // 배정과 그 아래의 줄은 작업을 따라가므로 바꿀 것이 없다.
  follow("checks", moved.checks);
  // 그 작업에 준 방향 변경도 작업을 따라간다. 대상 배정은 그대로여서 받는 요청에 있던 배정에 전달할 것이 되지 않는다.
  follow("directions", moved.directions);
  for (const hold of inherited) {
    inheritHold(scope, hold, taskId, toRequestId);
  }
  scope.run("UPDATE requests SET added_seq = ? WHERE id = ?", scope.seq, toRequestId);
  // 작업이 옮겨 갔으므로 떠나는 요청과 받는 요청의 작업이 바뀐 순번이 이 쓰기다.
  // 맡긴 작업이면 두 요청의 맡긴 작업이 늘거나 준 것이다. 작업은 원래 맡긴 범위를 계속 따른다.
  touchTasks(scope, [fromRequestId, toRequestId]);
  if (task.delegation_id !== null) {
    touchDelegation(scope, [fromRequestId, toRequestId]);
  }
  moved.tasks.push(taskId);
  scope.record({
    target: { kind: "task", id: taskId },
    requestId: toRequestId,
    before: { requestId: fromRequestId, userPlaced: wasUserPlaced },
    after: { requestId: toRequestId, userPlaced },
  });
}

/** 요청의 작업이 바뀐 순번을 이 쓰기로 바꾼다. */
function touchTasks(scope: WriteScope, requestIds: readonly string[]): void {
  for (const id of new Set(requestIds)) {
    scope.run("UPDATE requests SET tasks_seq = ? WHERE id = ?", scope.seq, id);
  }
}

/** 두 요청에 걸친 쓰기에서 한 요청에 남기는 건에 더 적을 것. 요청 단위의 값이 바뀌었으면 그 이전 값과 새 값이다. */
export type SideChange = {
  readonly id: string;
  /** 이 쓰기가 무엇이든 바꾸기 전에 읽어 둔 그 요청의 표시. 이 쓰기가 새로 만든 요청이면 `NO_MARKERS`다. */
  readonly markers: Markers;
  /** 이전 값. 이 쓰기가 새로 만든 요청이면 null이다. */
  readonly before?: { readonly [key: string]: JsonValue } | null;
  readonly after?: { readonly [key: string]: JsonValue };
  /** 이 쓰기에서 그 요청의 값을 정하면서 단 근거. */
  readonly evidence?: readonly JsonValue[];
};

/**
 * 두 요청에 걸친 쓰기가 떠나는 요청과 받는 요청에 한 건씩 남기는 변경 이력.
 * 상대 요청과, 옮긴 것의 종류와 식별자를 적는다. 그 쓰기에서 생기거나 사라진 끊었다는 표시와 나눴다는 표시도
 * 요청마다 적는다. 값을 모두 쓴 뒤에 부른다.
 */
export function recordBothSides(
  scope: WriteScope,
  leaving: SideChange,
  receiving: SideChange,
  moved: Moved,
): void {
  const snapshot = movedSnapshot(moved);
  scope.record({
    target: { kind: "request", id: leaving.id },
    requestId: leaving.id,
    before: leaving.before === undefined ? {} : leaving.before,
    after: {
      ...leaving.after,
      movedTo: receiving.id,
      moved: snapshot,
      ...markerChanges(leaving.markers, readMarkers(scope, leaving.id)),
    },
  });
  scope.record({
    target: { kind: "request", id: receiving.id },
    requestId: receiving.id,
    before: receiving.before === undefined ? {} : receiving.before,
    after: {
      ...receiving.after,
      movedFrom: leaving.id,
      moved: snapshot,
      ...markerChanges(receiving.markers, readMarkers(scope, receiving.id)),
    },
    ...(receiving.evidence === undefined ? {} : { evidence: receiving.evidence }),
  });
}

/**
 * 요청의 건에 적는, 연결 하나를 만들고 옮기고 끊은 것. 어느 연결(과 기록)을 어떻게 했는지와 그 쓰기의 사유다.
 * 모은 쓰기들의 사유가 달라 건의 사유를 비워도, 연결의 건이 따로 남지 않아도 여기서 사유를 알 수 있다.
 */
type NotedItem = { readonly [key: string]: JsonValue };

/**
 * 요청의 건의 새 값에서 항목을 적는 자리.
 * `movedOut`은 그 요청에서 나간 연결, `movedIn`은 그 요청으로 들어온 연결,
 * `movedWithin`은 같은 요청 안에서 옮기면서 끊었다는 표시를 지운 연결,
 * `linked`는 다시 연결해 끊었다는 표시를 지운 연결, `unlinked`는 끊어서 끊었다는 표시를 남긴 연결이다.
 */
type NotedList = "movedOut" | "movedIn" | "movedWithin" | "linked" | "unlinked";

const NOTED_LISTS: readonly NotedList[] = [
  "movedOut",
  "movedIn",
  "movedWithin",
  "linked",
  "unlinked",
];

/** 연결을 만들고 옮기고 끊는 쓰기가 한 요청의 건 하나에 모으는 것. */
type SideNote = {
  readonly action: WriteAction;
  readonly requestId: string;
  /** 자리마다 모은 항목들. 쓴 순서다. */
  readonly items: Map<NotedList, NotedItem[]>;
  /** 모은 항목들의 사유. 모두 같으면 그 건의 사유가 된다. */
  readonly reasons: (string | null)[];
};

/** 이 쓰기가 바꾼 끊었다는 표시 하나. 기록과 요청의 쌍이다. */
type NotedPair = {
  readonly recordId: string;
  readonly requestId: string;
  /** 이 쓰기가 무엇이든 바꾸기 전에 그 표시가 있었는지. */
  readonly before: boolean;
  /** 그 표시를 마지막으로 바꾼 쓰기의 건. 실제로 달라진 표시는 이 건에 한 번 적는다. */
  lastChangedBy: string;
};

/**
 * 연결을 만들고 옮기고 끊는 쓰기가 요청의 건에 적을 것을 한 쓰기 동안 모아 두는 곳.
 * 확인할 사항에 답하면서 기록 여럿을 옮겨도 한 요청에 같은 쓰기 이름의 건이 하나만 남게 하려는 것이다.
 * 쓰기를 직접 부르면 그 쓰기 하나의 것만 모아 바로 남기고, 답하면서 부르면 답 전체의 것을 모아 마지막에 남긴다.
 */
export type LinkNotes = {
  /** 쓰기 이름과 요청마다 모은 것. 처음 모은 순서다. */
  readonly sides: Map<string, SideNote>;
  /** 이 쓰기가 바꾼 끊었다는 표시들. 같은 쌍을 여러 번 바꿔도 하나다. */
  readonly pairs: Map<string, NotedPair>;
  /** 이 쓰기에서 `moveRecord`의 건을 남긴 연결들. 같은 연결에 같은 쓰기 이름의 건을 둘 남기지 않으려고 둔다. */
  readonly movedLinks: Set<string>;
};

export function newLinkNotes(): LinkNotes {
  return { sides: new Map(), pairs: new Map(), movedLinks: new Set() };
}

function sideKey(action: WriteAction, requestId: string): string {
  return JSON.stringify([action, requestId]);
}

function sideNote(notes: LinkNotes, action: WriteAction, requestId: string): SideNote {
  const key = sideKey(action, requestId);
  let note = notes.sides.get(key);
  if (note === undefined) {
    note = { action, requestId, items: new Map(), reasons: [] };
    notes.sides.set(key, note);
  }
  return note;
}

/**
 * 연결 하나를 만들고 옮기고 끊은 것을 그 요청의 건에 적을 항목으로 모은다.
 * 항목에는 이 쓰기의 사유를 함께 적는다.
 */
export function noteLink(
  scope: WriteScope,
  notes: LinkNotes,
  requestId: string,
  list: NotedList,
  item: NotedItem,
): void {
  const note = sideNote(notes, scope.action, requestId);
  let items = note.items.get(list);
  if (items === undefined) {
    items = [];
    note.items.set(list, items);
  }
  items.push({ ...item, reason: scope.reason });
  note.reasons.push(scope.reason);
}

/** 끊었다는 표시 하나가 이 쓰기에서 바뀌었음을 적어 둔다. 바꾸기 전에 부른다. */
function notePair(
  scope: WriteScope,
  notes: LinkNotes,
  recordId: string,
  requestId: string,
  before: boolean,
): void {
  const key = JSON.stringify([recordId, requestId]);
  const changedBy = sideKey(scope.action, requestId);
  const pair = notes.pairs.get(key);
  if (pair === undefined) {
    notes.pairs.set(key, { recordId, requestId, before, lastChangedBy: changedBy });
  } else {
    pair.lastChangedBy = changedBy;
  }
}

/**
 * 사용자가 그 기록을 그 요청에서 끊었다는 표시를 남긴다. 새로 생겼으면 true를 돌려준다.
 * 이미 있던 표시면 아무것도 바뀌지 않는다. 변경 이력에는 쓰기 전과 쓰기 뒤를 비교해 실제로 달라진 표시만 남는다.
 */
export function severNoting(
  scope: WriteScope,
  notes: LinkNotes,
  recordId: string,
  requestId: string,
): boolean {
  if (isSevered(scope, recordId, requestId)) {
    return false;
  }
  notePair(scope, notes, recordId, requestId, false);
  markSevered(scope, recordId, requestId);
  return true;
}

/** 끊었다는 표시를 지운다. 있던 표시였으면 true를 돌려준다. */
export function unseverNoting(
  scope: WriteScope,
  notes: LinkNotes,
  recordId: string,
  requestId: string,
): boolean {
  if (!isSevered(scope, recordId, requestId)) {
    return false;
  }
  notePair(scope, notes, recordId, requestId, true);
  clearSevered(scope, recordId, requestId);
  return true;
}

/**
 * 모아 둔 것을 요청마다, 쓰기 이름마다 한 건으로 남긴다. 적을 것이 없는 요청에는 남기지 않는다.
 * `scopeFor`는 그 쓰기 이름과 사유로 변경 이력을 남기는 scope를 돌려준다.
 *
 * - 끊었다는 표시는 쌍마다 쓰기 전과 지금을 비교해, 실제로 달라진 것만 한 번 적는다. 한 쓰기 안에서 같은 쌍이
 *   생겼다 사라졌다 해도 그렇다. 적는 건은 그 쌍을 마지막으로 바꾼 쓰기의 건이다. 그래서 변경 이력을 순번대로
 *   적용하면 테이블의 지금 상태가 나온다.
 * - 모은 항목들의 사유가 모두 같으면 그 건의 사유이고, 다르면 건의 사유는 비운다. 어느 경우든 항목마다의 사유가
 *   새 값에 대상과 함께 남는다.
 */
export function flushLinkNotes(
  scope: WriteScope,
  notes: LinkNotes,
  scopeFor: (action: WriteAction, reason: string | null) => WriteScope,
): void {
  const added = new Map<string, string[]>();
  const removed = new Map<string, string[]>();
  for (const pair of notes.pairs.values()) {
    const now = isSevered(scope, pair.recordId, pair.requestId);
    if (now === pair.before) {
      continue;
    }
    const changes = now ? added : removed;
    changes.set(pair.lastChangedBy, [...(changes.get(pair.lastChangedBy) ?? []), pair.recordId]);
  }
  for (const [key, note] of notes.sides) {
    const after: { [key: string]: JsonValue } = {};
    for (const list of NOTED_LISTS) {
      const items = note.items.get(list);
      if (items !== undefined) {
        after[list] = items;
      }
    }
    const severedAdded = added.get(key);
    if (severedAdded !== undefined) {
      after.severedAdded = severedAdded;
    }
    const severedRemoved = removed.get(key);
    if (severedRemoved !== undefined) {
      after.severedRemoved = severedRemoved;
    }
    if (Object.keys(after).length === 0) {
      continue;
    }
    const reasons = new Set(note.reasons);
    const reason = reasons.size === 1 ? (note.reasons[0] ?? null) : null;
    scopeFor(note.action, reason).record({
      target: { kind: "request", id: note.requestId },
      requestId: note.requestId,
      before: {},
      after,
      reason,
    });
  }
  notes.sides.clear();
  notes.pairs.clear();
}

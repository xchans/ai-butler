// 합치기. B를 A에 합치면 B의 작업, 연결, 보류, 확인할 사항, 알릴 일, 준비 자료가 A로 옮겨지고,
// B는 A로 합쳐졌다는 표시와 함께 남는다. 요청 단위의 값은 스펙의 규칙대로 고른다.
import {
  addUserSplit,
  assertRegroupable,
  clearSevered,
  isUserSplit,
  linkSnapshot,
  nothingMoved,
  readMarkers,
  recordBothSides,
  relocateTask,
  removeUserSplit,
  userSplitPartners,
} from "./bundle.ts";
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { holdSnapshot, requestHolds } from "./hold.ts";
import { checkedFields } from "./input.ts";
import { existingRequest } from "./lookup.ts";
import type { EvidenceRef, JsonValue } from "./types.ts";
import {
  mergedValue,
  REQUEST_VALUE_NAMES,
  type RequestValueName,
  readValue,
  valueColumns,
  valueSnapshot,
} from "./value.ts";

export type MergeRequestsInput = {
  /** 합쳐 넣을 요청(B). 합친 뒤에는 목록에 나오지 않고, 조회하면 합쳐 들어간 요청이 나온다. */
  readonly fromRequestId: string;
  /** 합쳐 들어갈 요청(A). 요청 단위의 값은 이 요청의 것을 쓴다. */
  readonly intoRequestId: string;
};

/** 한 요청에 연결돼 있으면서 다른 요청에서는 사용자가 끊은 기록들. 합치면 끊은 연결이 되살아난다. */
function severedButLinked(scope: WriteScope, severedIn: string, linkedIn: string): string[] {
  return scope
    .all(
      `SELECT record_id FROM severed_links
        WHERE request_id = ?1
          AND record_id IN (SELECT record_id FROM links WHERE request_id = ?2)
        ORDER BY rowid`,
      severedIn,
      linkedIn,
    )
    .map((row) => String(row.record_id));
}

function overruledEvidence(request: Row): EvidenceRef[] {
  return JSON.parse(String(request.overruled_evidence)) as EvidenceRef[];
}

/**
 * B(`fromRequestId`)를 A(`intoRequestId`)에 합친다. 한 트랜잭션이고, 검사를 모두 마친 뒤에 쓴다.
 * 닫혔거나 끝내기로 정한 요청은 합칠 수 없다.
 *
 * 비서의 합치기는 사용자의 지시와 부딪치면 거부한다.
 * - 양쪽 모두 사용자 지정이 걸려 있고 값이 다른 항목이 있다.
 * - 사용자가 한쪽에서 끊은 기록이 다른 쪽에 연결돼 있다. 합치면 끊은 연결이 되살아난다.
 * - 사용자가 나눈 두 요청이다. 한쪽을 다시 나누거나 다른 요청에 합쳐 거쳐 온 것도 그렇다.
 * 사용자가 직접 합치면 새 지시로 보고, 값은 A의 것을 쓰며 부딪친 표시만 지운다.
 * B에 사용자가 옮긴 작업이나 사용자가 정한 연결이 있어도 막지 않는다. B의 것이 통째로 오므로 그 묶음은 유지된다.
 */
export function mergeRequests(scope: WriteScope, input: MergeRequestsInput): void {
  const fields = checkedFields(input, "mergeRequests의 인자", ["fromRequestId", "intoRequestId"]);
  const from = existingRequest(scope, fields.fromRequestId);
  const into = existingRequest(scope, fields.intoRequestId);
  const fromId = String(from.id);
  const intoId = String(into.id);
  if (fromId === intoId) {
    throw new LedgerError("invalid_argument", "요청을 자기 자신에게 합칠 수 없다");
  }
  assertRegroupable(scope, from);
  assertRegroupable(scope, into);
  const byUser = scope.actor.kind === "user";

  // 요청 단위의 값. 값마다 A의 것을 쓸지 B의 것을 가져올지 고른다.
  const taken: RequestValueName[] = [];
  const conflicting: RequestValueName[] = [];
  for (const name of REQUEST_VALUE_NAMES) {
    const picked = mergedValue(name, readValue(into, name), readValue(from, name));
    if (picked === "take") {
      taken.push(name);
    } else if (picked === "conflict") {
      conflicting.push(name);
    }
  }
  if (!byUser && conflicting.length > 0) {
    throw new LedgerError(
      "user_set_conflict",
      `두 요청 모두 사용자 지정이 걸려 있고 값이 다른 항목이 있어 비서는 합칠 수 없다 (${conflicting.join(", ")})`,
      conflicting,
    );
  }
  // 합친 뒤의 연결과 끊었다는 표시가 부딪치는지 양쪽 방향으로 본다.
  const revivedInInto = severedButLinked(scope, intoId, fromId);
  const revivedInFrom = severedButLinked(scope, fromId, intoId);
  if (!byUser && revivedInInto.length + revivedInFrom.length > 0) {
    throw new LedgerError(
      "link_severed_by_user",
      `사용자가 한 요청에서 끊은 기록이 다른 요청에 연결돼 있어 비서는 합칠 수 없다 (기록 ${[...revivedInInto, ...revivedInFrom].join(", ")})`,
    );
  }
  const userSplit = isUserSplit(scope, fromId, intoId);
  if (!byUser && userSplit) {
    throw new LedgerError(
      "user_split_protected",
      `사용자가 나눈 두 요청은 비서가 한 요청에 모을 수 없다 (${fromId}, ${intoId})`,
    );
  }

  // 여기부터 쓴다. 표시가 어떻게 바뀌는지 변경 이력에 적으려고 쓰기 전의 표시를 읽어 둔다.
  const markers = { from: readMarkers(scope, fromId), into: readMarkers(scope, intoId) };
  // B의 작업을 옮긴다. B에 걸린 요청 보류는 B에서 온 작업들의 보류로 바뀐다.
  const moved = nothingMoved();
  const holds = requestHolds(scope, fromId);
  const tasks = scope.all(
    "SELECT * FROM tasks WHERE request_id = ? ORDER BY added_seq, rowid",
    fromId,
  );
  for (const task of tasks) {
    relocateTask(scope, task, intoId, holds, moved);
  }
  for (const hold of holds) {
    scope.run("DELETE FROM holds WHERE id = ?", String(hold.id));
    scope.record({
      target: { kind: "hold", id: String(hold.id) },
      requestId: fromId,
      before: holdSnapshot(hold),
      after: null,
    });
  }
  // 요청만 가리키는 연결. 같은 기록이 두 요청에 같은 역할로 연결돼 있으면 하나로 합친다.
  const links = scope.all(
    "SELECT * FROM links WHERE request_id = ? AND task_id IS NULL ORDER BY rowid",
    fromId,
  );
  for (const link of links) {
    const linkId = String(link.id);
    const same = scope.get(
      `SELECT id, user_set FROM links
        WHERE record_id = ? AND request_id = ? AND role = ? AND task_id IS NULL`,
      String(link.record_id),
      intoId,
      String(link.role),
    );
    if (same === undefined) {
      scope.run("UPDATE links SET request_id = ? WHERE id = ?", intoId, linkId);
      moved.links.push(linkId);
      continue;
    }
    const keptId = String(same.id);
    scope.run("DELETE FROM links WHERE id = ?", linkId);
    scope.record({
      target: { kind: "link", id: linkId },
      requestId: fromId,
      before: linkSnapshot(link),
      after: { mergedInto: keptId },
    });
    // 어느 한쪽에라도 사용자가 정한 연결이었으면 남는 연결도 그렇다. 사용자가 합치면 옮겨 온 연결이 모두 그렇다.
    if ((byUser || link.user_set === 1) && same.user_set === 0) {
      scope.run("UPDATE links SET user_set = 1 WHERE id = ?", keptId);
      scope.record({
        target: { kind: "link", id: keptId },
        requestId: intoId,
        before: { userSet: false },
        after: { userSet: true },
      });
    }
  }
  if (byUser) {
    for (const linkId of moved.links) {
      scope.run("UPDATE links SET user_set = 1 WHERE id = ?", linkId);
    }
  }
  // 요청만 가리키는 확인할 사항, 알릴 일, 준비 자료, 방향 변경과 다음 작업 판단의 기록. 작업을 가리키는 것은 작업과 함께
  // 이미 갔다. B에 준 방향 변경의 대상 배정은 그대로여서 A에 원래 있던 배정에 전달할 것이 되지 않는다.
  // B의 약속한 일에 대한 확인 내용과 맡긴 범위는 옮기지 않는다.
  const rest: [string, string[]][] = [
    ["open_items", moved.openItems],
    ["notices", moved.notices],
    ["materials", moved.materials],
    ["directions", moved.directions],
    ["plans", moved.plans],
  ];
  for (const [table, ids] of rest) {
    const rows = scope.all(`SELECT id FROM ${table} WHERE request_id = ? ORDER BY rowid`, fromId);
    scope.run(`UPDATE ${table} SET request_id = ? WHERE request_id = ?`, intoId, fromId);
    ids.push(...rows.map((row) => String(row.id)));
  }

  // 사용자가 끊은 연결이라는 표시는 합쳐도 따라간다. 사용자가 합치면 부딪친 표시만 지운다.
  for (const recordId of revivedInInto) {
    clearSevered(scope, recordId, intoId);
  }
  for (const recordId of revivedInFrom) {
    clearSevered(scope, recordId, fromId);
  }
  scope.run(
    `INSERT OR IGNORE INTO severed_links (record_id, request_id)
     SELECT record_id, ?1 FROM severed_links WHERE request_id = ?2`,
    intoId,
    fromId,
  );
  scope.run("DELETE FROM severed_links WHERE request_id = ?", fromId);
  // 사용자가 나눈 요청이라는 표시도 따라간다. B가 든 쌍은 A와의 쌍이 된다.
  // A와 B의 쌍은 사용자가 직접 합친 것이므로 지운다.
  for (const partner of userSplitPartners(scope, fromId)) {
    removeUserSplit(scope, fromId, partner);
    if (partner !== intoId) {
      addUserSplit(scope, intoId, partner);
    }
  }

  // A의 줄. B의 것을 가져온 값은 묶음으로 그대로 복사하고, 합친 시각으로 바꾸지 않는다.
  const columns: [string, string | number | null][] = [];
  const before: { [key: string]: JsonValue } = {};
  const after: { [key: string]: JsonValue } = {};
  for (const name of taken) {
    const state = readValue(from, name);
    columns.push(...valueColumns(name, state));
    before[name] = valueSnapshot(name, readValue(into, name));
    after[name] = valueSnapshot(name, state);
  }
  if (taken.includes("title")) {
    // 가져온 제목과 함께 옮겨 온 것은 제목을 쓴 뒤에 더해진 것으로 세지 않는다.
    columns.push(["title_written_seq", scope.seq]);
  }
  // B의 약속한 결과를 가져왔으면 해 주기로 한 일이 글자로 같아도 이 쓰기부터 다시 판정한다.
  // 그 전에 A의 약속한 일에 남긴 판정을 세지 않게 하려는 것이다. 둘 다 빈 값이면 가져온 약속이 없다.
  if (
    taken.includes("promise") &&
    (readValue(into, "promise").value !== null || readValue(from, "promise").value !== null)
  ) {
    columns.push(["promise_work_seq", scope.seq], ["promise_seq", scope.seq]);
  }
  if (moved.tasks.length + moved.links.length > 0) {
    columns.push(["added_seq", scope.seq]);
  }
  // 사용자가 되돌린 시각은 두 요청 가운데 늦은 값, 되돌린 근거는 두 요청의 것을 합친 것이다.
  const revertedAt = (into.user_reverted_at as string | null) ?? null;
  const otherRevertedAt = (from.user_reverted_at as string | null) ?? null;
  if (otherRevertedAt !== null && (revertedAt === null || otherRevertedAt > revertedAt)) {
    columns.push(["user_reverted_at", otherRevertedAt]);
    before.userRevertedAt = revertedAt;
    after.userRevertedAt = otherRevertedAt;
  }
  const overruled = overruledEvidence(into);
  const known = new Set(overruled.map((ref) => JSON.stringify(ref)));
  const added = overruledEvidence(from).filter((ref) => !known.has(JSON.stringify(ref)));
  if (added.length > 0) {
    const all = [...overruled, ...added];
    columns.push(["overruled_evidence", JSON.stringify(all)]);
    before.overruledEvidence = overruled.map((ref) => ({ ...ref }));
    after.overruledEvidence = all.map((ref) => ({ ...ref }));
  }
  // 진척은 A의 것을 쓰고 비어 있으면 B의 것을 가져온다.
  if (into.progress === null && typeof from.progress === "string") {
    columns.push(["progress", from.progress]);
    before.progress = null;
    after.progress = from.progress;
  }
  // 사용자가 다른 요청을 합쳐 넣은 요청이라는 표시. B에 걸려 있었으면 따라간다.
  if (into.user_merged !== 1 && (byUser || from.user_merged === 1)) {
    columns.push(["user_merged", 1]);
    before.userMerged = false;
    after.userMerged = true;
  }
  if (columns.length > 0) {
    scope.run(
      `UPDATE requests SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`,
      ...columns.map(([, value]) => value),
      intoId,
    );
  }
  scope.run("UPDATE requests SET merged_into = ? WHERE id = ?", intoId, fromId);
  recordBothSides(
    scope,
    {
      id: fromId,
      markers: markers.from,
      before: { mergedInto: null },
      after: { mergedInto: intoId },
    },
    { id: intoId, markers: markers.into, before, after },
    moved,
  );
}

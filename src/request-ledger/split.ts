// 나누기와 작업 옮기기. A에서 고른 작업과 연결을 새 요청으로 옮기거나, 작업 하나를 다른 요청으로 옮긴다.
// 작업을 옮기면 그 작업을 가리키는 것이 모두 함께 가고, 떠나는 요청에 걸린 보류를 물려받는다.
import {
  addUserSplit,
  assertAssistantMayTakeOut,
  assertRegroupable,
  clearSevered,
  markSevered,
  NO_MARKERS,
  nothingMoved,
  readMarkers,
  recordBothSides,
  relocateTask,
  userSplitPartners,
} from "./bundle.ts";
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedEvidence, evidenceJson } from "./evidence.ts";
import { requestHolds } from "./hold.ts";
import { checkedFields, distinctTexts } from "./input.ts";
import { existingLink, existingRequest, existingTask } from "./lookup.ts";
import {
  givenValueStates,
  insertRequest,
  type RequestValuesInput,
  type WriteGrounds,
} from "./request.ts";
import { readValue } from "./value.ts";

export type SplitRequestInput = WriteGrounds & {
  /** 나눌 요청(A). */
  readonly requestId: string;
  /** 새 요청으로 옮길 작업들. 그 작업을 가리키는 것이 모두 함께 간다. */
  readonly taskIds?: readonly string[];
  /**
   * 새 요청으로 옮길 연결들. 요청만 가리키는 연결만 고를 수 있다. 작업을 가리키는 연결은 그 작업을 따라가므로
   * 여기에 적으면 거부한다. 그 작업을 함께 골랐어도 그렇다. 작업과 연결을 합쳐 하나는 골라야 한다.
   */
  readonly linkIds?: readonly string[];
  /**
   * 새 요청에 사용자가 명시한 값. 사용자 지정이 걸린다. 사용자의 쓰기에만 넘길 수 있다.
   * 제목은 `stated`나 `decided`에 꼭 적는다. 약속한 결과는 적지 않으면 비어 있다.
   * 요청자, 기한, 긴급도, 중요도는 적지 않으면 A의 값을 정한 주체, 사용자 지정과 함께 그대로 복사한다.
   */
  readonly stated?: RequestValuesInput;
  /** 새 요청에 비서가 정한 값. 사용자 지정이 없다. */
  readonly decided?: RequestValuesInput;
};

export type SplitRequestResult = {
  /** 새 요청. */
  readonly id: string;
  /** 새 요청의 접수 시각. 나눈 시각이다. */
  readonly createdAt: string;
};

export type MoveTaskInput = {
  readonly taskId: string;
  /** 옮겨 갈 요청. */
  readonly toRequestId: string;
};

/** 나눌 때 따로 정하지 않으면 A의 값을 그대로 복사하는 값들. 제목과 약속한 결과는 나눌 때 정한다. */
const COPIED_VALUES = ["requester", "due", "urgency", "importance"] as const;

function assertNotUserPlaced(scope: WriteScope, task: Row): void {
  if (scope.actor.kind !== "user" && task.user_placed === 1) {
    throw new LedgerError(
      "user_placed_protected",
      `사용자가 옮긴 작업은 비서가 옮길 수 없다 (${String(task.id)})`,
    );
  }
}

/** 비서는 사용자가 다른 요청을 합쳐 넣은 요청을 나눌 수 없다. */
function assertNotUserMerged(scope: WriteScope, request: Row): void {
  if (scope.actor.kind !== "user" && request.user_merged === 1) {
    throw new LedgerError(
      "user_merged_protected",
      `사용자가 합친 요청은 비서가 나눌 수 없다 (${String(request.id)})`,
    );
  }
}

/**
 * A에서 고른 작업과 연결을 새 요청으로 옮긴다. 한 트랜잭션이고, 검사를 모두 마친 뒤에 쓴다.
 * - 새 요청의 제목과 약속한 결과는 나눌 때 정하고, 사용자가 명시한 값에만 사용자 지정을 건다.
 *   요청자, 기한, 긴급도, 중요도는 따로 정하지 않으면 A의 것을 그대로 복사한다. 처리 순서와 진척은 비어 있고
 *   새 요청은 미정이 아니다. A의 요청 단위 값은 A에 남는다.
 * - 새 요청으로 가는 작업과 남는 작업 사이에 선후 관계가 있으면 거부한다.
 * - 닫혔거나 끝내기로 정한 요청은 나눌 수 없다.
 * - 비서는 사용자가 합친 요청을 나눌 수 없고, 사용자가 옮긴 작업과 사용자가 정한 연결을 골라 옮길 수 없다.
 *   작업을 따라가는 연결은 사용자가 정한 것이어도 작업과 함께 간다.
 * - 사용자가 끊은 연결과 사용자가 나눈 요청이라는 표시는 새 요청에도 따라간다. 사용자가 나눴으면 A와 새 요청이
 *   사용자가 나눈 요청이 되고, 고른 연결의 기록은 A에서 끊은 것으로 남는다.
 */
export function splitRequest(scope: WriteScope, input: SplitRequestInput): SplitRequestResult {
  const fields = checkedFields(input, "splitRequest의 인자", [
    "requestId",
    "taskIds",
    "linkIds",
    "stated",
    "decided",
    "evidence",
  ]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const evidence = checkedEvidence(scope, fields.evidence);
  const states = givenValueStates(
    scope,
    { stated: fields.stated, decided: fields.decided },
    evidence,
  );
  for (const name of COPIED_VALUES) {
    if (!states.has(name)) {
      states.set(name, readValue(request, name));
    }
  }
  const taskIds = distinctTexts(fields.taskIds, "옮길 작업(taskIds)");
  const linkIds = distinctTexts(fields.linkIds, "옮길 연결(linkIds)");
  if (taskIds.length + linkIds.length === 0) {
    throw new LedgerError(
      "invalid_argument",
      "새 요청으로 옮길 작업이나 연결을 하나는 골라야 한다",
    );
  }
  const chosen = new Set<string>();
  for (const taskId of taskIds) {
    const task = existingTask(scope, taskId);
    if (task.request_id !== requestId) {
      throw new LedgerError(
        "task_not_in_request",
        `작업(${taskId})이 그 요청(${requestId})에 속하지 않는다`,
      );
    }
    chosen.add(taskId);
  }
  // 직접 고를 수 있는 것은 요청만 가리키는 연결이다. 작업을 가리키는 연결은 작업을 따라가고,
  // 직접 고른 연결과 효과가 달라(사용자가 정한 연결이라는 표시와 끊었다는 표시) 함께 고르는 것도 받지 않는다.
  const links: Row[] = [];
  for (const linkId of linkIds) {
    const link = existingLink(scope, linkId);
    if (link.request_id !== requestId) {
      throw new LedgerError(
        "invalid_argument",
        `연결(${linkId})이 그 요청(${requestId})에 속하지 않는다`,
      );
    }
    if (link.task_id !== null) {
      throw new LedgerError(
        "invalid_argument",
        `작업을 가리키는 연결(${linkId})은 따로 고를 수 없다. 그 작업(${String(link.task_id)})을 옮기면 함께 간다`,
      );
    }
    links.push(link);
  }
  assertRegroupable(scope, request);
  const byUser = scope.actor.kind === "user";
  assertNotUserMerged(scope, request);
  const tasks = scope
    .all("SELECT * FROM tasks WHERE request_id = ? ORDER BY added_seq, rowid", requestId)
    .filter((task) => chosen.has(String(task.id)));
  for (const task of tasks) {
    assertNotUserPlaced(scope, task);
  }
  const protectedLink = links.find((link) => link.user_set === 1);
  if (!byUser && protectedLink !== undefined) {
    throw new LedgerError(
      "user_link_protected",
      `사용자가 만들었거나 옮긴 연결은 비서가 옮길 수 없다 (${String(protectedLink.id)})`,
    );
  }
  // 새 요청으로 가는 작업과 남는 작업 사이의 선후 관계. 어느 쪽이 기다리든 거부한다.
  const crossing = scope
    .all(
      `SELECT task_dependencies.task_id, task_dependencies.depends_on
         FROM task_dependencies JOIN tasks ON tasks.id = task_dependencies.task_id
        WHERE tasks.request_id = ?
        ORDER BY task_dependencies.rowid`,
      requestId,
    )
    .find(
      (dependency) =>
        chosen.has(String(dependency.task_id)) !== chosen.has(String(dependency.depends_on)),
    );
  if (crossing !== undefined) {
    throw new LedgerError(
      "dependency_blocks_move",
      `새 요청으로 가는 작업과 남는 작업 사이에 선후 관계가 있다 (${String(crossing.task_id)}가 ${String(crossing.depends_on)}을 기다린다). 선후 관계를 지우거나 함께 옮긴다`,
    );
  }

  // 여기부터 쓴다. 표시가 어떻게 바뀌는지 변경 이력에 적으려고 쓰기 전의 표시를 읽어 둔다.
  const markers = readMarkers(scope, requestId);
  // 새 요청의 제목과 함께 옮겨 온 것은 제목을 쓴 뒤에 더해진 것으로 세지 않는다.
  const id = scope.newId();
  const values = insertRequest(scope, id, states, false);
  const moved = nothingMoved();
  const holds = requestHolds(scope, requestId);
  for (const task of tasks) {
    relocateTask(scope, task, id, holds, moved);
  }
  // 사용자가 끊은 연결이라는 표시는 나눠도 따라간다.
  scope.run(
    `INSERT OR IGNORE INTO severed_links (record_id, request_id)
     SELECT record_id, ?1 FROM severed_links WHERE request_id = ?2`,
    id,
    requestId,
  );
  for (const link of links) {
    const linkId = String(link.id);
    const recordId = String(link.record_id);
    scope.run(
      "UPDATE links SET request_id = ?, user_set = ? WHERE id = ?",
      id,
      byUser || link.user_set === 1 ? 1 : 0,
      linkId,
    );
    moved.links.push(linkId);
    if (byUser) {
      // 사용자가 옮겨 낸 기록은 A에서 끊은 것이고, 새 요청에는 사용자가 연결한 것이다.
      // A에서 따라온 표시가 있었으면 새 요청에서는 지운다. 작업을 따라간 연결의 기록이면 따라온 표시를 둔다.
      markSevered(scope, recordId, requestId);
      clearSevered(scope, recordId, id);
    }
  }
  // 사용자가 나눈 요청에서 다시 갈라져 나온 요청도 원래 상대와 모을 수 없다.
  for (const partner of userSplitPartners(scope, requestId)) {
    addUserSplit(scope, id, partner);
  }
  if (byUser) {
    addUserSplit(scope, requestId, id);
  }
  recordBothSides(
    scope,
    { id: requestId, markers },
    {
      id,
      markers: NO_MARKERS,
      before: null,
      after: { undecided: false, ...values },
      evidence: evidenceJson(evidence),
    },
    moved,
  );
  return { id, createdAt: scope.at };
}

/**
 * 작업 하나를 다른 요청으로 옮긴다. 함께 가는 것과 물려받는 것은 나누기와 같다.
 * - 그 작업에 선후 관계가 걸려 있으면 거부한다. 선후 관계를 지우거나 나누기로 함께 옮긴다.
 * - 닫혔거나 끝내기로 정한 요청에서는 작업을 옮겨 낼 수 없고, 그런 요청으로 옮겨 올 수도 없다.
 * - 비서는 사용자가 옮긴 작업을 옮길 수 없고, 사용자가 나눈 요청과 사용자가 합친 요청에서는 어느 요청으로든
 *   작업을 옮겨 낼 수 없다. 그 작업을 따라가는 연결의 기록을 사용자가 끊은 요청으로도 옮길 수 없다.
 * - 사용자가 옮기면 사용자가 옮긴 작업으로 표시하고, 따라온 기록에 대해 받는 요청에 있던 끊은 표시는 지운다.
 */
export function moveTask(scope: WriteScope, input: MoveTaskInput): void {
  const fields = checkedFields(input, "moveTask의 인자", ["taskId", "toRequestId"]);
  const task = existingTask(scope, fields.taskId);
  const taskId = String(task.id);
  const from = existingRequest(scope, task.request_id);
  const fromId = String(from.id);
  const to = existingRequest(scope, fields.toRequestId);
  const toId = String(to.id);
  if (fromId === toId) {
    throw new LedgerError("invalid_argument", "옮겨 갈 요청이 그 작업이 지금 속한 요청과 같다");
  }
  assertRegroupable(scope, from);
  assertRegroupable(scope, to);
  const dependency = scope.get(
    "SELECT task_id, depends_on FROM task_dependencies WHERE task_id = ?1 OR depends_on = ?1",
    taskId,
  );
  if (dependency !== undefined) {
    throw new LedgerError(
      "dependency_blocks_move",
      `선후 관계가 걸린 작업은 다른 요청으로 옮길 수 없다 (${String(dependency.task_id)}가 ${String(dependency.depends_on)}을 기다린다). 선후 관계를 지우거나 나누기로 함께 옮긴다`,
    );
  }
  const byUser = scope.actor.kind === "user";
  assertNotUserPlaced(scope, task);
  assertAssistantMayTakeOut(scope, from, "작업이나 기록을 다른 요청으로 옮겨 낼");
  // 작업을 따라가는 연결의 기록 가운데 받는 요청에서 사용자가 끊은 것. 비서가 옮기면 끊은 연결이 되살아난다.
  const revived = [
    ...new Set(
      scope
        .all(
          `SELECT links.record_id FROM links
             JOIN severed_links ON severed_links.record_id = links.record_id
            WHERE links.task_id = ? AND severed_links.request_id = ?
            ORDER BY links.rowid`,
          taskId,
          toId,
        )
        .map((row) => String(row.record_id)),
    ),
  ];
  if (!byUser && revived.length > 0) {
    throw new LedgerError(
      "link_severed_by_user",
      `그 작업에 연결된 기록을 사용자가 받는 요청에서 끊었으므로 비서는 옮길 수 없다 (기록 ${revived.join(", ")})`,
    );
  }

  const markers = { from: readMarkers(scope, fromId), to: readMarkers(scope, toId) };
  const moved = nothingMoved();
  relocateTask(scope, task, toId, requestHolds(scope, fromId), moved);
  for (const recordId of revived) {
    clearSevered(scope, recordId, toId);
  }
  recordBothSides(
    scope,
    { id: fromId, markers: markers.from },
    { id: toId, markers: markers.to },
    moved,
  );
}

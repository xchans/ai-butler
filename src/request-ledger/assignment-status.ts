// 이어 갈 수 없는 배정. 저장하지 않고 조회할 때 계산한다. 배정을 만드는 쓰기와 지시를 더하는 쓰기, 조회가 함께 쓴다.
import type { SQLInputValue } from "node:sqlite";
import type { Row } from "./changes.ts";
import type { LedgerDb } from "./db.ts";
import { isFinishedStatus } from "./display.ts";
import { wroteAfter } from "./ordering.ts";
import type { TaskStatus } from "./task.ts";

export const UNRESUMABLE_REASONS = [
  "out_of_scope",
  "task_finished",
  "on_hold",
  "must_stop",
  "request_closed",
  "delegation_changed",
] as const;

/**
 * 이어 갈 수 없는 사유. 작업이 맡긴 작업에서 빠졌다, 완료나 취소로 끝났다, 보류됐다, 끝나지 않은 작업이 멈춰야 함이다,
 * 요청이 닫혔다, 배정에 적어 둔 맡긴 범위가 그 작업이 지금 따르는 것과 다르다.
 */
export type UnresumableReason = (typeof UNRESUMABLE_REASONS)[number];

/** 읽기만 하는 길. 쓰기 안에서는 그 쓰기의 scope를, 조회에서는 연결을 쓴다. */
export type Reader = {
  get(sql: string, ...params: SQLInputValue[]): Row | undefined;
  all(sql: string, ...params: SQLInputValue[]): Row[];
};

export function dbReader(db: LedgerDb): Reader {
  return {
    get: (sql, ...params) => db.prepare(sql).get(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params),
  };
}

/**
 * 맡긴 범위를 뺀, 작업 쪽의 사유들. 배정을 만들 수 있는지 볼 때도 쓴다.
 * 사유마다 따로 보고 해당하는 것을 모두 돌려준다. 표시처럼 먼저 맞는 하나만 고르지 않는다.
 */
export function taskBlockers(read: Reader, task: Row): UnresumableReason[] {
  const reasons: UnresumableReason[] = [];
  const taskId = String(task.id);
  const requestId = String(task.request_id);
  if (task.delegation_id === null) {
    reasons.push("out_of_scope");
  }
  // 끝난 작업을 가르는 판정은 작업의 표시와 같다.
  const finished = isFinishedStatus(task.status as TaskStatus);
  if (finished) {
    reasons.push("task_finished");
  }
  const held = read.get(
    `SELECT 1 FROM holds
      WHERE task_id = ?1 OR (request_id = ?2 AND task_id IS NULL)
      LIMIT 1`,
    taskId,
    requestId,
  );
  if (held !== undefined) {
    reasons.push("on_hold");
  }
  // 끝나지 않은 작업이고, 요청을 끝내기로 정했고, 그 전에 더한 작업이며, 계속하라는 지시가 없다.
  // 작업의 표시가 끝난 작업에는 멈춰야 함을 내지 않는 것과 같은 조건이다.
  const ending = read.get("SELECT decided_seq FROM endings WHERE request_id = ?", requestId);
  if (
    !finished &&
    ending !== undefined &&
    wroteAfter(Number(ending.decided_seq), Number(task.added_seq)) &&
    task.keep_going !== 1
  ) {
    reasons.push("must_stop");
  }
  const request = read.get("SELECT closed_reason FROM requests WHERE id = ?", requestId);
  if (request?.closed_reason !== null && request?.closed_reason !== undefined) {
    reasons.push("request_closed");
  }
  return reasons;
}

/**
 * 진행 중인 배정의 이어 갈 수 없는 사유들. 끝났거나 중단된 배정에는 계산하지 않고 빈 목록이다.
 * `delegation_changed`는 작업이 맡긴 작업인데 배정에 적어 둔 맡긴 범위와 다른 범위를 따르거나,
 * 같은 범위인데 그 내용의 순번이 적어 둔 것과 다를 때다. 맡긴 작업이 아니면 `out_of_scope`만 낸다.
 */
export function unresumableReasons(read: Reader, assignment: Row): UnresumableReason[] {
  if (assignment.status !== "active") {
    return [];
  }
  const task = read.get("SELECT * FROM tasks WHERE id = ?", String(assignment.task_id)) as Row;
  const reasons = taskBlockers(read, task);
  if (task.delegation_id !== null) {
    const delegation = read.get(
      "SELECT content_seq FROM delegations WHERE id = ?",
      String(task.delegation_id),
    );
    if (
      task.delegation_id !== assignment.delegation_id ||
      Number(delegation?.content_seq) !== Number(assignment.delegation_content_seq)
    ) {
      reasons.push("delegation_changed");
    }
  }
  return UNRESUMABLE_REASONS.filter((reason) => reasons.includes(reason));
}

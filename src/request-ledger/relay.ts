// 전달할 것. 사용자의 답과 방향 변경을 어느 배정에 전달할지 저장하지 않고 조회할 때 계산한다.
// 배정 조회, 요청 조회, 전달 지시의 검사, 만들기 전의 배정에 대한 물음이 같은 계산을 쓴다.
import { canonicalJson, checkedJson, checkedTeammate } from "./assignment.ts";
import { dbReader, type Reader } from "./assignment-status.ts";
import type { Row } from "./changes.ts";
import { inReadTransaction, type LedgerDb } from "./db.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, requiredText } from "./input.ts";
import { partyKey } from "./party.ts";
import type { JsonValue, Party } from "./types.ts";

/** 배정에 아직 전달하지 않은 답 하나. 그 답의 확인할 사항과 출발 배정이다. */
export type DeliverableAnswer = {
  readonly openItemId: string;
  readonly originAssignmentId: string;
};

/** 배정에 아직 전달하지 않은 방향 변경 하나. */
export type DeliverableDirection = { readonly directionId: string };

/** 그 배정에 아직 전달하지 않은 사용자의 답과 방향 변경. */
export type Deliverables = {
  readonly answers: readonly DeliverableAnswer[];
  readonly directions: readonly DeliverableDirection[];
};

export type ListDeliverablesInput = {
  /** 이어받을 배정. */
  readonly succeeds: string;
  /** 새 배정의 팀원. */
  readonly teammate: Party;
  /** 새 배정의 권한 범위. `assignTask`에 넘길 것과 같은 형태다. */
  readonly scope: JsonValue;
};

/** 만들기 전의 배정에 대한 답 하나. 전할 수 있는지와 이미 전했는지를 따로 돌려준다. */
export type DeliverableCandidate = {
  readonly openItemId: string;
  readonly originAssignmentId: string;
  /** 주어진 팀원과 범위가 출발 배정과 같은지. */
  readonly deliverable: boolean;
  /** 그 이어받은 관계 안에서 이미 전했는지. 전하지 못했다고 표시한 지시는 세지 않는다. */
  readonly delivered: boolean;
};

/** 대상을 적은 승인에 대한 승인이라는 답인지. 어느 배정에도 전달할 것이 아니다. */
export function isScopeApproval(openItem: Row): boolean {
  return (
    openItem.kind === "approval" &&
    typeof openItem.teammate === "string" &&
    openItem.answer_kind === "approve"
  );
}

/** 그 배정이 들어 있는 이어받은 관계 전체. 처음 배정부터 이어받은 순서다. */
function successionLine(read: Reader, assignmentId: string): string[] {
  const line = predecessorsAndSelf(read, assignmentId).reverse();
  for (;;) {
    const last = line[line.length - 1] as string;
    const next = read.get("SELECT id FROM assignments WHERE succeeds = ?", last);
    if (typeof next?.id !== "string" || line.includes(next.id)) {
      break;
    }
    line.push(next.id);
  }
  return line;
}

/**
 * 그 배정과, 그 배정이 이어받은 배정들. 그 배정부터 이어받은 관계를 끝까지 거슬러 올라간다. 지시가 가리킬 수 있는 보고와
 * 그 배정에 전할 답을 찾는 데 쓴다.
 */
export function predecessorsAndSelf(read: Reader, assignmentId: string): string[] {
  const chain: string[] = [];
  let current: string | null = assignmentId;
  while (current !== null && !chain.includes(current)) {
    chain.push(current);
    const row = read.get("SELECT succeeds FROM assignments WHERE id = ?", current);
    current = typeof row?.succeeds === "string" ? row.succeeds : null;
  }
  return chain;
}

function marks(ids: readonly string[]): string {
  return ids.map(() => "?").join(", ");
}

/** 그 배정들의 지시 가운데 전하지 못했다고 표시하지 않은 지시가 가리킨 그 종류의 것들. */
function referencedIds(
  read: Reader,
  kind: "answer" | "direction",
  assignmentIds: readonly string[],
): Set<string> {
  if (assignmentIds.length === 0) {
    return new Set();
  }
  return new Set(
    read
      .all(
        `SELECT DISTINCT instruction_refs.ref_id FROM instruction_refs
           JOIN instructions ON instructions.id = instruction_refs.instruction_id
          WHERE instruction_refs.kind = ? AND instructions.undelivered = 0
            AND instructions.assignment_id IN (${marks(assignmentIds)})`,
        kind,
        ...assignmentIds,
      )
      .map((row) => String(row.ref_id)),
  );
}

/** 그 배정들의 팀원과 권한 범위, 상태. 한 번에 읽는다. */
function assignmentRows(read: Reader, assignmentIds: readonly string[]): Map<string, Row> {
  return new Map(
    read
      .all(
        `SELECT id, status, teammate_key, scope FROM assignments WHERE id IN (${marks(assignmentIds)})`,
        ...assignmentIds,
      )
      .map((row) => [String(row.id), row]),
  );
}

/**
 * 출발 배정이 있는 답을 지금 전달할 배정. 출발 배정이 진행 중이면 그 배정이다. 끝났거나 중단됐으면 이어받은 관계를
 * 끝까지 따라가 찾은 배정이 진행 중이고 팀원과 권한 범위가 출발 배정과 같을 때 그 배정이다. 그 밖에는 null.
 */
function answerTarget(read: Reader, originId: string): string | null {
  const origin = read.get("SELECT * FROM assignments WHERE id = ?", originId);
  if (origin === undefined) {
    return null;
  }
  if (origin.status === "active") {
    return originId;
  }
  const line = successionLine(read, originId);
  const last = line[line.length - 1] as string;
  if (last === originId) {
    return null;
  }
  const end = read.get("SELECT * FROM assignments WHERE id = ?", last);
  return end?.status === "active" &&
    end.teammate_key === origin.teammate_key &&
    end.scope === origin.scope
    ? last
    : null;
}

/**
 * 답한 확인할 사항 가운데 출발 배정이 있는 것. 대상을 적은 승인에 대한 승인이라는 답은 뺀다. 출발 배정은 가리킨 배정이나
 * 보고의 배정이고 `origin_id`로 함께 읽는다. 사용자가 답한 순서다.
 */
function relayableAnswers(read: Reader, where: string, ...params: string[]): Row[] {
  return read
    .all(
      `SELECT open_items.*,
              coalesce(open_items.assignment_id,
                       (SELECT reports.assignment_id FROM reports WHERE reports.id = open_items.report_id))
                AS origin_id
         FROM open_items
        WHERE open_items.resolved_at IS NOT NULL AND open_items.voided_at IS NULL
          AND (open_items.report_id IS NOT NULL OR open_items.assignment_id IS NOT NULL)
          AND ${where}
        ORDER BY open_items.resolved_seq, open_items.rowid`,
      ...params,
    )
    .filter((row) => !isScopeApproval(row));
}

/** 출발 배정이 그 배정들 가운데 하나인 답. */
function answersFrom(read: Reader, assignmentIds: readonly string[]): Row[] {
  const placeholders = marks(assignmentIds);
  return relayableAnswers(
    read,
    `(open_items.assignment_id IN (${placeholders})
      OR open_items.report_id IN (SELECT id FROM reports WHERE assignment_id IN (${placeholders})))`,
    ...assignmentIds,
    ...assignmentIds,
  );
}

/**
 * 그 배정에 아직 전달하지 않은 답과 방향 변경. 진행 중인 배정에만 있고, 끝났거나 중단된 배정은 비어 있다.
 * 답은 지금 전달할 배정이 이 배정이고 그 이어받은 관계 안에서 아직 전하지 않은 것이다. 방향 변경은 이 배정이 대상 배정이고
 * 이 배정에 아직 전하지 않은 것이다. 이어받은 배정으로 넘어가지 않는다.
 */
export function deliverablesOf(read: Reader, assignment: Row): Deliverables {
  if (assignment.status !== "active") {
    return { answers: [], directions: [] };
  }
  const id = String(assignment.id);
  // 진행 중인 배정은 아무도 이어받지 않았으므로, 거슬러 올라간 배정들이 이 배정의 이어받은 관계 전체다.
  // 그 관계와 각 배정의 팀원과 범위, 이미 전한 답을 한 번씩만 읽고 답마다 다시 읽지 않는다.
  const line = predecessorsAndSelf(read, id);
  const rows = assignmentRows(read, line);
  const self = rows.get(id);
  const delivered = referencedIds(read, "answer", line);
  // 출발 배정이 이 배정이면 이 배정에 전하고, 이 배정이 이어받은 배정이면 진행 중이 아니고 팀원과 범위가 같을 때 전한다.
  const reachesHere = (origin: string): boolean => {
    if (origin === id) {
      return true;
    }
    const from = rows.get(origin);
    return (
      from !== undefined &&
      from.status !== "active" &&
      from.teammate_key === self?.teammate_key &&
      from.scope === self?.scope
    );
  };
  const answers = answersFrom(read, line)
    .filter((row) => reachesHere(String(row.origin_id)) && !delivered.has(String(row.id)))
    .map((row) => ({ openItemId: String(row.id), originAssignmentId: String(row.origin_id) }));
  const deliveredDirections = referencedIds(read, "direction", [id]);
  const directions = read
    .all(
      `SELECT directions.id FROM direction_targets
         JOIN directions ON directions.id = direction_targets.direction_id
        WHERE direction_targets.assignment_id = ?
        ORDER BY directions.created_seq, directions.rowid`,
      id,
    )
    .filter((row) => !deliveredDirections.has(String(row.id)))
    .map((row) => ({ directionId: String(row.id) }));
  return { answers, directions };
}

/**
 * 요청에 남은 전달하지 않은 답. 출발 배정이 있고, 그 이어받은 관계 안에서 아직 전하지 않았으며, 지금 전달할 배정이 없는 답이다.
 * 대상을 적은 승인에 대한 승인이라는 답은 나오지 않는다. 같은 출발 배정의 답은 그 배정의 계산을 함께 쓴다.
 */
export function undeliveredAnswers(read: Reader, requestId: string): string[] {
  const byOrigin = new Map<string, { target: string | null; delivered: Set<string> }>();
  const originState = (origin: string) => {
    let state = byOrigin.get(origin);
    if (state === undefined) {
      state = {
        target: answerTarget(read, origin),
        delivered: referencedIds(read, "answer", successionLine(read, origin)),
      };
      byOrigin.set(origin, state);
    }
    return state;
  };
  return relayableAnswers(read, "open_items.request_id = ?", requestId)
    .filter((row) => {
      if (typeof row.origin_id !== "string") {
        return false;
      }
      const state = originState(row.origin_id);
      return state.target === null && !state.delivered.has(String(row.id));
    })
    .map((row) => String(row.id));
}

/**
 * 만들기 전의 배정에 전할 것. 이어받을 배정의 이어받은 관계에 출발 배정이 있는 답마다, 주어진 팀원과 범위의 배정에
 * 전할 수 있는지와 이미 전했는지를 돌려준다. 한 시점의 값이다.
 */
export function listDeliverables(
  db: LedgerDb,
  input: ListDeliverablesInput,
): DeliverableCandidate[] {
  const fields = checkedFields(input, "listDeliverables의 인자", ["succeeds", "teammate", "scope"]);
  const succeeds = requiredText(fields.succeeds, "이어받을 배정(succeeds)");
  const key = partyKey(checkedTeammate(fields.teammate));
  const scope = canonicalJson(checkedJson(fields.scope, "권한 범위(scope)"));
  return inReadTransaction(db, () => {
    const read = dbReader(db);
    if (read.get("SELECT 1 FROM assignments WHERE id = ?", succeeds) === undefined) {
      throw new LedgerError("assignment_not_found", `이어받을 배정이 없다 (${succeeds})`);
    }
    // 출발 배정은 모두 이어받을 배정의 이어받은 관계에 있으므로 그 관계와 이미 전한 답을 한 번만 읽는다.
    const ancestors = predecessorsAndSelf(read, succeeds);
    const rows = assignmentRows(read, ancestors);
    const delivered = referencedIds(read, "answer", successionLine(read, succeeds));
    return answersFrom(read, ancestors).map((row) => {
      const origin = String(row.origin_id);
      const from = rows.get(origin);
      return {
        openItemId: String(row.id),
        originAssignmentId: origin,
        deliverable: from?.teammate_key === key && from?.scope === scope,
        delivered: delivered.has(String(row.id)),
      };
    });
  });
}

import type { DatabaseSync } from "node:sqlite";
import { LedgerError } from "./errors.ts";
import { externalTime } from "./time.ts";

/** 스키마를 한 버전 올리는 SQL. 목록의 n번째가 버전 n을 만든다. */
export type Migration = {
  readonly name: string;
  readonly sql: string;
  /**
   * 있던 데이터를 새 형태로 옮길 수 있는지 읽기만으로 확인한다. 옮길 수 없으면 `LedgerError`를 던진다.
   * 올리는 쓰기 잠금 안에서, 밀린 마이그레이션을 하나도 적용하기 전에 부른다. 던지면 아무것도 쓰지 않은 채 끝난다.
   * 앞선 마이그레이션이 아직 적용되지 않았으므로, 아직 없는 테이블은 건너뛰게 쓴다.
   */
  readonly check?: (db: DatabaseSync) => void;
};

/** 버전 2까지의 쓰기가 저장하던 시각의 형태. UTC, 네 자리 연도, 밀리초 세 자리다. */
const MILLISECOND_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * 버전 2까지의 파일에 저장된 시각을 마이크로초 형태로 옮길 수 있는지.
 * 형태가 밀리초 형태이고, 달력에 있는 시각이며, 옮긴 값이 같은 시각이어야 한다.
 * 2월 31일처럼 자릿수는 맞지만 시각으로 읽을 수 없는 값은 옮길 수 없다.
 */
function canMoveTime(value: unknown): boolean {
  if (typeof value !== "string" || !MILLISECOND_TIME.test(value)) {
    return false;
  }
  try {
    // 마이그레이션의 SQL이 옮기는 방식과 같다. 밖에서 받는 시각을 읽는 한 곳의 규칙으로 같은 시각인지 본다.
    return externalTime(value, "저장된 시각") === `${value.slice(0, 23)}000Z`;
  } catch {
    return false;
  }
}

function tableExists(db: DatabaseSync, table: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

/**
 * 버전 2까지의 파일에 있는 시각을 모두 마이크로초 형태로 옮길 수 있는지 확인한다.
 * 예전 시계는 `Date.toISOString()`을 그대로 저장했으므로, 연도가 네 자리를 벗어난 시각은 `+010000-…`처럼 적혀 있다.
 * 그런 값은 길이와 형태가 같은 한 가지 형태로 옮길 수 없어 문자열 비교가 시각 비교라는 전제를 깬다.
 */
function assertTimesCanMove(db: DatabaseSync): void {
  const columns = [
    ["changes", "at"],
    ["requests", "created_at"],
  ] as const;
  for (const [table, column] of columns) {
    if (!tableExists(db, table)) {
      continue;
    }
    const values = db.prepare(`SELECT DISTINCT ${column} AS value FROM ${table}`).all();
    const stuck = values.find((row) => !canMoveTime(row.value));
    if (stuck !== undefined) {
      throw new LedgerError(
        "unmigratable_time",
        `원장 파일의 ${table}.${column}에 새 형태로 옮길 수 없는 시각이 있어 스키마를 올리지 않는다 (${String(stuck.value)}). 시각은 연도 0000~9999의, 달력에 있는 UTC 시각이어야 한다`,
      );
    }
  }
}

/** SQL에서 주체 하나(JSON)의 주체 키. `party.ts`의 `partyKey`와 같은 규칙이다. */
function partyKeySql(party: string): string {
  const field = (name: string): string => `json_extract(${party}, '$.${name}')`;
  return `(CASE WHEN ${field("kind")} = 'user' THEN json_array('user')
      WHEN ${field("source")} IS NOT NULL AND ${field("externalId")} IS NOT NULL
        THEN json_array(${field("kind")}, 'id', ${field("source")}, ${field("externalId")})
      ELSE json_array(${field("kind")}, 'name', ${field("name")}) END)`;
}

/**
 * SQL에서 두 약속한 결과(JSON, 비어 있을 수 있음)가 같은 값인지. `value.ts`의 `sameValue("promise", …)`와 같은 규칙이다.
 * 해 주기로 한 일이 같고, 결과를 알릴 사람들이 같은 주체들이면 이름 표기나 순서가 달라도 같다.
 */
function samePromiseSql(a: string, b: string): string {
  return `((${a} IS NULL AND ${b} IS NULL) OR (${a} IS NOT NULL AND ${b} IS NOT NULL
      AND json_extract(${a}, '$.work') IS json_extract(${b}, '$.work')
      AND coalesce(json_array_length(${a}, '$.notify'), 0)
          = coalesce(json_array_length(${b}, '$.notify'), 0)
      AND NOT EXISTS (
        SELECT 1 FROM json_each(${b}, '$.notify') AS other
         WHERE ${partyKeySql("other.value")} NOT IN
               (SELECT ${partyKeySql("one.value")} FROM json_each(${a}, '$.notify') AS one))))`;
}

/**
 * 스키마는 이 목록으로만 만든다. 이미 내보낸 항목은 고치지 않고, 바꿀 것은 뒤에 더한다.
 * 저장된 데이터를 옮겨야 하는 변경은 더하기 전에 먼저 묻는다.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    name: "변경 이력",
    sql: `
      CREATE TABLE changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        before_value TEXT NOT NULL,
        after_value TEXT NOT NULL,
        evidence TEXT NOT NULL,
        reason TEXT
      ) STRICT;
    `,
  },
  {
    name: "요청",
    sql: `
      CREATE TABLE requests (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "변경 이력"과 "요청". 버전 2까지의 파일에 있던 줄은 여기서 채운다.
    name: "변경 이력의 쓰기 순번과 요청의 값",
    check: assertTimesCanMove,
    sql: `
      ALTER TABLE changes ADD COLUMN write_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE changes ADD COLUMN action TEXT NOT NULL DEFAULT 'createRequest';
      ALTER TABLE changes ADD COLUMN request_id TEXT;
      ALTER TABLE changes ADD COLUMN applies_to TEXT
        CHECK (applies_to IN ('this_request', 'similar_future'));

      -- 밀리초 형태의 시각을 마이크로초 여섯 자리로 바꾼다. 뜻은 바뀌지 않는다.
      -- 옮길 수 없는 시각이 없다는 것은 적용하기 전에 확인했다.
      UPDATE changes
         SET at = substr(at, 1, 23) || '000Z',
             write_seq = seq,
             request_id = CASE WHEN target_kind = 'request' THEN target_id END;

      CREATE INDEX changes_by_request ON changes (request_id, seq);
      CREATE INDEX changes_by_target ON changes (target_kind, target_id, seq);

      ALTER TABLE requests ADD COLUMN created_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN undecided INTEGER NOT NULL DEFAULT 0
        CHECK (undecided IN (0, 1));
      ALTER TABLE requests ADD COLUMN user_order INTEGER;
      ALTER TABLE requests ADD COLUMN progress TEXT;
      ALTER TABLE requests ADD COLUMN added_seq INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE requests ADD COLUMN title_set_by TEXT NOT NULL DEFAULT 'assistant'
        CHECK (title_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN title_user_set_at TEXT;
      ALTER TABLE requests ADD COLUMN title_written_seq INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE requests ADD COLUMN requester TEXT;
      ALTER TABLE requests ADD COLUMN requester_set_by TEXT
        CHECK (requester_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN requester_user_set_at TEXT;

      ALTER TABLE requests ADD COLUMN promise TEXT;
      ALTER TABLE requests ADD COLUMN promise_set_by TEXT
        CHECK (promise_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN promise_user_set_at TEXT;
      ALTER TABLE requests ADD COLUMN promise_evidence_at TEXT;
      ALTER TABLE requests ADD COLUMN promise_work_seq INTEGER;

      ALTER TABLE requests ADD COLUMN due TEXT;
      ALTER TABLE requests ADD COLUMN due_set_by TEXT
        CHECK (due_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN due_user_set_at TEXT;
      ALTER TABLE requests ADD COLUMN due_evidence_at TEXT;

      ALTER TABLE requests ADD COLUMN urgency TEXT
        CHECK (urgency IN ('high', 'medium', 'low'));
      ALTER TABLE requests ADD COLUMN urgency_set_by TEXT
        CHECK (urgency_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN urgency_user_set_at TEXT;

      ALTER TABLE requests ADD COLUMN importance TEXT
        CHECK (importance IN ('high', 'medium', 'low'));
      ALTER TABLE requests ADD COLUMN importance_set_by TEXT
        CHECK (importance_set_by IN ('user', 'assistant'));
      ALTER TABLE requests ADD COLUMN importance_user_set_at TEXT;

      ALTER TABLE requests ADD COLUMN closed_reason TEXT
        CHECK (closed_reason IN
          ('completed', 'withdrawn', 'transferred', 'declined', 'not_a_request'));
      ALTER TABLE requests ADD COLUMN closed_at TEXT;
      ALTER TABLE requests ADD COLUMN closed_transferee TEXT;
      ALTER TABLE requests ADD COLUMN user_reverted_at TEXT;
      ALTER TABLE requests ADD COLUMN overruled_evidence TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE requests ADD COLUMN merged_into TEXT REFERENCES requests (id);
      ALTER TABLE requests ADD COLUMN user_merged INTEGER NOT NULL DEFAULT 0
        CHECK (user_merged IN (0, 1));

      UPDATE requests SET created_at = substr(created_at, 1, 23) || '000Z';

      -- 있던 요청은 그 요청을 등록한 변경 이력(그 요청을 대상으로 한 첫 건)에서 채운다.
      -- 사용자가 등록한 요청이면 제목에 사용자 지정을 걸고, 걸린 시각은 접수 시각이다.
      UPDATE requests
         SET created_seq = registered.seq,
             title_written_seq = registered.seq,
             added_seq = registered.seq,
             title_set_by = registered.actor_kind,
             title_user_set_at =
               CASE WHEN registered.actor_kind = 'user' THEN requests.created_at END
        FROM (
               SELECT target_id, min(seq) AS seq, json_extract(actor, '$.kind') AS actor_kind
                 FROM changes
                WHERE target_kind = 'request'
                GROUP BY target_id
             ) AS registered
       WHERE registered.target_id = requests.id;
    `,
  },
  {
    // 데이터 모델의 "기록과 연결". 연결이 작업을 가리키므로 작업 테이블도 여기서 만든다.
    name: "기록, 판본, 작업, 연결",
    sql: `
      CREATE TABLE records (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        UNIQUE (source, source_id)
      ) STRICT;

      CREATE TABLE revisions (
        id TEXT PRIMARY KEY,
        record_id TEXT NOT NULL REFERENCES records (id),
        original_at TEXT NOT NULL,
        body TEXT NOT NULL,
        url TEXT,
        author TEXT,
        fetched_at TEXT NOT NULL,
        UNIQUE (record_id, original_at)
      ) STRICT;

      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        created_at TEXT NOT NULL,
        added_seq INTEGER NOT NULL,
        work TEXT NOT NULL,
        work_seq INTEGER NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('todo', 'in_progress', 'waiting', 'done', 'cancelled')),
        assignee TEXT,
        waiting_for TEXT,
        waiting_what TEXT,
        status_corrected_at TEXT,
        status_evidence_at TEXT,
        assignee_corrected_at TEXT,
        assignee_evidence_at TEXT,
        waiting_corrected_at TEXT,
        waiting_evidence_at TEXT,
        finished_by TEXT CHECK (finished_by IN ('user', 'assistant')),
        finished_at TEXT,
        finished_evidence_at TEXT,
        finished_seq INTEGER,
        cancel_reason TEXT,
        overruled_evidence TEXT NOT NULL DEFAULT '[]',
        turn TEXT,
        turn_set_at TEXT,
        keep_going INTEGER NOT NULL DEFAULT 0 CHECK (keep_going IN (0, 1)),
        user_placed INTEGER NOT NULL DEFAULT 0 CHECK (user_placed IN (0, 1))
      ) STRICT;
      CREATE INDEX tasks_by_request ON tasks (request_id);

      CREATE TABLE links (
        id TEXT PRIMARY KEY,
        record_id TEXT NOT NULL REFERENCES records (id),
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        role TEXT NOT NULL
          CHECK (role IN ('intake', 'progress', 'completion_evidence', 'delivery')),
        user_set INTEGER NOT NULL CHECK (user_set IN (0, 1))
      ) STRICT;
      CREATE UNIQUE INDEX links_once_per_request ON links (record_id, request_id, role)
        WHERE task_id IS NULL;
      CREATE UNIQUE INDEX links_once_per_task ON links (record_id, request_id, role, task_id)
        WHERE task_id IS NOT NULL;
      CREATE INDEX links_by_request ON links (request_id);
    `,
  },
  {
    name: "먼저 끝나야 하는 작업",
    sql: `
      CREATE TABLE task_dependencies (
        task_id TEXT NOT NULL REFERENCES tasks (id),
        depends_on TEXT NOT NULL REFERENCES tasks (id),
        PRIMARY KEY (task_id, depends_on)
      ) STRICT;
    `,
  },
  {
    name: "확인할 사항",
    sql: `
      CREATE TABLE open_items (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        kind TEXT NOT NULL CHECK (kind IN ('question', 'approval', 'unverified', 'mismatch')),
        content TEXT NOT NULL,
        options TEXT,
        raised_at TEXT NOT NULL,
        answer TEXT,
        resolved_at TEXT
      ) STRICT;
      CREATE INDEX open_items_by_request ON open_items (request_id);
    `,
  },
  {
    name: "알릴 일과 준비 자료",
    sql: `
      CREATE TABLE notices (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        open_item_id TEXT REFERENCES open_items (id),
        kind TEXT NOT NULL
          CHECK (kind IN ('new_request', 'my_turn', 'open_item', 'verified_result', 'closed')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        seen_at TEXT
      ) STRICT;
      CREATE INDEX notices_by_request ON notices (request_id);

      CREATE TABLE materials (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT,
        checked_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX materials_by_request ON materials (request_id);
    `,
  },
  {
    // 데이터 모델의 "holds". 보류 하나하나를 따로 저장하고, 풀면 줄을 지운다.
    name: "보류",
    sql: `
      CREATE TABLE holds (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        resume_condition TEXT,
        placed_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX holds_by_request ON holds (request_id);
    `,
  },
  {
    // 데이터 모델의 "닫기". 끝내기로 한 사유는 요청마다 많아야 한 줄이고, 거두거나 닫으면 줄을 지운다.
    // 확인은 끝내기로 정한 요청에 지금까지 채운 것과, 닫힌 요청을 닫는 데 채운 것이다.
    name: "끝내기로 한 사유와 확인",
    sql: `
      CREATE TABLE endings (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE REFERENCES requests (id),
        reason TEXT NOT NULL CHECK (reason IN ('withdrawn', 'declined', 'transferred')),
        transferee TEXT,
        decided_at TEXT NOT NULL,
        decided_seq INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE confirmations (
        request_id TEXT NOT NULL REFERENCES requests (id),
        kind TEXT NOT NULL
          CHECK (kind IN ('outcome_achieved', 'result_delivered', 'withdrawn_by_requester',
                          'user_decided', 'decision_delivered', 'handover_accepted')),
        party_key TEXT NOT NULL,
        party TEXT,
        filled_by TEXT NOT NULL CHECK (filled_by IN ('evidence', 'user')),
        evidence TEXT NOT NULL,
        evidence_at TEXT,
        filled_at TEXT NOT NULL,
        PRIMARY KEY (request_id, kind, party_key)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "severed_links"와 "user_splits". 사용자가 끊은 연결과 사용자가 나눈 요청이라는 표시다.
    // 표시만 두는 테이블이라 식별자가 없고, 사용자가 다시 연결하거나 직접 합치면 줄을 지운다.
    name: "사용자가 끊은 연결과 사용자가 나눈 요청",
    sql: `
      CREATE TABLE severed_links (
        record_id TEXT NOT NULL REFERENCES records (id),
        request_id TEXT NOT NULL REFERENCES requests (id),
        PRIMARY KEY (record_id, request_id)
      ) STRICT;

      CREATE TABLE user_splits (
        request_id TEXT NOT NULL REFERENCES requests (id),
        other_request_id TEXT NOT NULL REFERENCES requests (id),
        PRIMARY KEY (request_id, other_request_id)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "delegations"와 "있던 테이블에 더하는 컬럼"(작업 21). 맡긴 범위와, 6단계의 규칙이 읽는 순번이다.
    // 있던 줄의 순번은 변경 이력에서 복원한다. 맡긴 범위가 바뀐 순번과 사용자가 바로잡은 순번은 비워 둔다.
    name: "맡긴 범위와 앞뒤를 가리는 순번",
    sql: `
      CREATE TABLE delegations (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        content TEXT NOT NULL,
        whole INTEGER NOT NULL CHECK (whole IN (0, 1)),
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL,
        content_seq INTEGER NOT NULL,
        cleared_at TEXT,
        cleared_seq INTEGER
      ) STRICT;
      CREATE INDEX delegations_by_request ON delegations (request_id);
      CREATE UNIQUE INDEX delegations_valid_once ON delegations (request_id)
        WHERE cleared_at IS NULL;

      ALTER TABLE requests ADD COLUMN tasks_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN delegation_seq INTEGER;
      ALTER TABLE requests ADD COLUMN promise_seq INTEGER;

      ALTER TABLE tasks ADD COLUMN delegation_id TEXT REFERENCES delegations (id);
      ALTER TABLE tasks ADD COLUMN delegated_seq INTEGER;
      ALTER TABLE tasks ADD COLUMN status_corrected_seq INTEGER;
      ALTER TABLE tasks ADD COLUMN assignee_corrected_seq INTEGER;
      ALTER TABLE tasks ADD COLUMN waiting_corrected_seq INTEGER;
      ALTER TABLE tasks ADD COLUMN last_finished_seq INTEGER;

      -- 마지막으로 완료나 취소로 끝난 쓰기. 지금은 되돌려진 작업도 채운다.
      UPDATE tasks
         SET last_finished_seq = (
               SELECT max(write_seq) FROM changes
                WHERE target_kind = 'task' AND target_id = tasks.id
                  AND action IN ('completeTask', 'cancelTask')
             );

      -- 작업이 더해지거나, 옮겨 오거나 나가거나, 끝나거나 되돌려진 쓰기 가운데 가장 큰 순번. 없으면 등록한 순번이다.
      -- 되돌린 건은 updateTask의 건 가운데 새 값에 완료나 취소(finished)를 적은 건이다.
      -- 옮긴 건은 받는 요청에 남고, 떠난 요청은 이전 값의 requestId에 있다.
      WITH task_changes (request_id, write_seq) AS (
        SELECT request_id, write_seq FROM changes
         WHERE target_kind = 'task'
           AND (action IN ('addTask', 'completeTask', 'cancelTask',
                           'mergeRequests', 'splitRequest', 'moveTask')
                OR (action = 'updateTask' AND json_type(after_value, '$.finished') IS NOT NULL))
        UNION ALL
        SELECT json_extract(before_value, '$.requestId'), write_seq FROM changes
         WHERE target_kind = 'task' AND action IN ('mergeRequests', 'splitRequest', 'moveTask')
      )
      UPDATE requests
         SET tasks_seq = coalesce(
               (SELECT max(write_seq) FROM task_changes WHERE task_changes.request_id = requests.id),
               created_seq
             );

      -- 약속한 결과가 바뀐 쓰기 가운데 가장 큰 순번. 해 주기로 한 일이나 결과를 알릴 사람의 주체가 달라진 건을 센다.
      -- 이름 표기나 순서만 다른 건은 세지 않는다. 지금의 쓰기와 같은 규칙이다.
      -- 합치면서 가져온 것은 두 값 가운데 하나라도 있으면 센다. 쓰기가 그렇게 적기 때문이다.
      UPDATE requests
         SET promise_seq = (
               SELECT max(write_seq) FROM changes
                WHERE target_kind = 'request' AND target_id = requests.id
                  AND json_type(after_value, '$.promise') IS NOT NULL
                  AND CASE WHEN action = 'mergeRequests'
                           THEN json_extract(before_value, '$.promise.value') IS NOT NULL
                                OR json_extract(after_value, '$.promise.value') IS NOT NULL
                           ELSE NOT ${samePromiseSql(
                             "json_extract(before_value, '$.promise.value')",
                             "json_extract(after_value, '$.promise.value')",
                           )}
                      END
             );
    `,
  },
  {
    // 데이터 모델의 "assignments"와 "instructions, instruction_refs"(작업 22). 배정과 지시다.
    name: "배정과 지시",
    sql: `
      CREATE TABLE assignments (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        teammate TEXT NOT NULL,
        teammate_key TEXT NOT NULL,
        work TEXT NOT NULL,
        expected TEXT NOT NULL,
        permits TEXT NOT NULL,
        scope TEXT NOT NULL,
        execution TEXT NOT NULL,
        workspace TEXT NOT NULL,
        delegation_id TEXT NOT NULL REFERENCES delegations (id),
        delegation_content_seq INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'ended', 'stopped')),
        succeeds TEXT UNIQUE REFERENCES assignments (id),
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX assignments_by_task ON assignments (task_id);
      CREATE UNIQUE INDEX assignments_active_once ON assignments (task_id)
        WHERE status = 'active';

      CREATE TABLE instructions (
        id TEXT PRIMARY KEY,
        assignment_id TEXT NOT NULL REFERENCES assignments (id),
        kind TEXT NOT NULL
          CHECK (kind IN ('first', 'answer', 'relay', 'supplement', 'status_check')),
        content TEXT NOT NULL,
        cited TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX instructions_by_assignment ON instructions (assignment_id, created_seq);
      CREATE UNIQUE INDEX instructions_first_once ON instructions (assignment_id)
        WHERE kind = 'first';

      CREATE TABLE instruction_refs (
        instruction_id TEXT NOT NULL REFERENCES instructions (id),
        kind TEXT NOT NULL CHECK (kind IN ('answer', 'direction')),
        ref_id TEXT NOT NULL,
        PRIMARY KEY (instruction_id, kind, ref_id)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "reports, artifacts"(작업 23). 보고와 보고 근거, 답 지시가 가리키는 보고다.
    name: "보고와 보고 근거",
    sql: `
      CREATE TABLE reports (
        id TEXT PRIMARY KEY,
        assignment_id TEXT NOT NULL REFERENCES assignments (id),
        kind TEXT NOT NULL CHECK (kind IN ('progress', 'question', 'result')),
        content TEXT NOT NULL,
        received_at TEXT NOT NULL,
        received_seq INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX reports_by_assignment ON reports (assignment_id, received_seq);

      CREATE TABLE artifacts (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES reports (id),
        position INTEGER NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT,
        UNIQUE (report_id, position)
      ) STRICT;

      ALTER TABLE instructions ADD COLUMN report_id TEXT REFERENCES reports (id);
    `,
  },
  {
    // 데이터 모델의 "assignments"의 멈추는 사유와 "instructions"의 전하지 못한 표시(작업 24).
    name: "멈추는 사유와 전하지 못한 지시",
    sql: `
      ALTER TABLE assignments ADD COLUMN stop_kind TEXT CHECK (stop_kind IN ('end', 'stop'));
      ALTER TABLE assignments ADD COLUMN stop_reasons TEXT;
      ALTER TABLE assignments ADD COLUMN stop_note TEXT;
      ALTER TABLE assignments ADD COLUMN stop_add_permits TEXT;
      ALTER TABLE assignments ADD COLUMN stop_requested_at TEXT;
      ALTER TABLE assignments ADD COLUMN stop_requested_seq INTEGER;
      ALTER TABLE assignments ADD COLUMN closed_at TEXT;
      ALTER TABLE assignments ADD COLUMN closed_seq INTEGER;

      ALTER TABLE instructions ADD COLUMN undelivered INTEGER NOT NULL DEFAULT 0
        CHECK (undelivered IN (0, 1));
    `,
  },
  {
    // 데이터 모델의 "checks, check_evidence"(작업 25). 확인 내용과 그 확인 내용이 본 근거다.
    name: "확인 내용",
    sql: `
      CREATE TABLE checks (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        verdict TEXT NOT NULL CHECK (verdict IN ('met', 'unmet')),
        shortfall TEXT,
        result_report_id TEXT REFERENCES reports (id),
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL,
        CHECK (task_id IS NOT NULL OR result_report_id IS NULL)
      ) STRICT;
      CREATE INDEX checks_by_request ON checks (request_id);
      CREATE INDEX checks_by_task ON checks (task_id);

      CREATE TABLE check_evidence (
        check_id TEXT NOT NULL REFERENCES checks (id),
        position INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('revision', 'artifact')),
        ref_id TEXT NOT NULL,
        PRIMARY KEY (check_id, position)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "open_items"에 더하는 컬럼(작업 26). 남긴 모듈과 순번, 출발 배정, 승인의 대상, 거두기다.
    // 있던 줄의 남긴 모듈과 순번은 남긴 변경 이력에서, 답한 순번은 답한 변경 이력에서 채운다.
    name: "확인할 사항의 대상과 거두기",
    sql: `
      ALTER TABLE open_items ADD COLUMN raised_by TEXT NOT NULL DEFAULT '';
      ALTER TABLE open_items ADD COLUMN raised_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE open_items ADD COLUMN resolved_seq INTEGER;
      ALTER TABLE open_items ADD COLUMN report_id TEXT REFERENCES reports (id);
      ALTER TABLE open_items ADD COLUMN assignment_id TEXT REFERENCES assignments (id);
      ALTER TABLE open_items ADD COLUMN check_id TEXT REFERENCES checks (id);
      ALTER TABLE open_items ADD COLUMN teammate TEXT;
      ALTER TABLE open_items ADD COLUMN permits TEXT;
      ALTER TABLE open_items ADD COLUMN answer_kind TEXT CHECK (answer_kind IN ('approve', 'deny'));
      ALTER TABLE open_items ADD COLUMN voided_at TEXT;
      ALTER TABLE open_items ADD COLUMN voided_seq INTEGER;
      ALTER TABLE open_items ADD COLUMN voided_reason TEXT;

      UPDATE open_items
         SET raised_by = coalesce((
               SELECT json_extract(actor, '$.module') FROM changes
                WHERE target_kind = 'open_item' AND target_id = open_items.id
                  AND action = 'raiseOpenItem'
                ORDER BY seq LIMIT 1
             ), ''),
             raised_seq = coalesce((
               SELECT write_seq FROM changes
                WHERE target_kind = 'open_item' AND target_id = open_items.id
                  AND action = 'raiseOpenItem'
                ORDER BY seq LIMIT 1
             ), 0),
             resolved_seq = (
               SELECT max(write_seq) FROM changes
                WHERE target_kind = 'open_item' AND target_id = open_items.id
                  AND action = 'resolveOpenItem'
             );
    `,
  },
  {
    // 데이터 모델의 "directions, direction_targets"(작업 27). 방향 변경과, 준 때 대상에 있던 진행 중인 배정이다.
    name: "방향 변경",
    sql: `
      CREATE TABLE directions (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        content TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN ('web', 'skill')),
        applies_to TEXT CHECK (applies_to IN ('this_request', 'similar_future')),
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE direction_targets (
        direction_id TEXT NOT NULL REFERENCES directions (id),
        assignment_id TEXT NOT NULL REFERENCES assignments (id),
        PRIMARY KEY (direction_id, assignment_id)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "causes"(작업 28). 원인과 그 원인으로 한 쓰기가 남긴 것이다.
    name: "원인",
    sql: `
      CREATE TABLE causes (
        cause TEXT NOT NULL,
        write_seq INTEGER NOT NULL,
        target_kind TEXT NOT NULL
          CHECK (target_kind IN ('instruction', 'open_item', 'notice', 'task', 'plan')),
        target_id TEXT NOT NULL,
        PRIMARY KEY (cause, write_seq, target_kind, target_id)
      ) STRICT;
    `,
  },
  {
    // 데이터 모델의 "plans"(작업 29). 다음 작업 판단의 기록이다.
    name: "다음 작업 판단의 기록",
    sql: `
      CREATE TABLE plans (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        basis_seq INTEGER NOT NULL,
        answers TEXT NOT NULL,
        outcome TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX plans_by_request ON plans (request_id, created_seq);
    `,
  },
  {
    // 사용자의 창구에 진입점의 명령(command)을 더한다(첫 실행 조각 B). 변경 이력의 주체는 JSON이라 그대로이고,
    // 방향 변경의 창구에만 CHECK가 있어 두 표를 새 CHECK로 다시 만든다. 이름을 바꾸면 외래 키가 따라가므로
    // 자식 표부터 옮긴다.
    name: "명령 창구",
    sql: `
      ALTER TABLE direction_targets RENAME TO direction_targets_old;
      ALTER TABLE directions RENAME TO directions_old;
      CREATE TABLE directions (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES requests (id),
        task_id TEXT REFERENCES tasks (id),
        content TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN ('web', 'skill', 'command')),
        applies_to TEXT CHECK (applies_to IN ('this_request', 'similar_future')),
        created_at TEXT NOT NULL,
        created_seq INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE direction_targets (
        direction_id TEXT NOT NULL REFERENCES directions (id),
        assignment_id TEXT NOT NULL REFERENCES assignments (id),
        PRIMARY KEY (direction_id, assignment_id)
      ) STRICT;
      INSERT INTO directions SELECT * FROM directions_old;
      INSERT INTO direction_targets SELECT * FROM direction_targets_old;
      DROP TABLE direction_targets_old;
      DROP TABLE directions_old;
    `,
  },
];

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

/**
 * 읽은 버전이 이 코드가 올릴 수 없는 버전이면 오류를 낸다.
 * 높은 버전은 더 새 프로그램이 만든 파일이고, 음수는 이 프로그램이 만든 적 없는 값이다.
 */
export function assertVersionSupported(version: number, migrations: readonly Migration[]): void {
  if (!Number.isInteger(version) || version < 0) {
    throw new LedgerError(
      "schema_version_invalid",
      `원장 파일의 스키마 버전(${version})이 올바르지 않다. 0 이상이어야 한다`,
    );
  }
  if (version > migrations.length) {
    throw new LedgerError(
      "schema_version_too_new",
      `원장 파일의 스키마 버전(${version})이 이 프로그램이 아는 버전(${migrations.length})보다 높다`,
    );
  }
}

/** 이 코드가 올릴 수 없는 버전의 파일이면 오류를 낸다. 파일은 건드리지 않는다. */
export function assertSupportedVersion(db: DatabaseSync, migrations: readonly Migration[]): void {
  assertVersionSupported(schemaVersion(db), migrations);
}

/**
 * 낮은 버전이면 밀린 마이그레이션을 순서대로 적용한다. 파일의 지금 저널 모드 그대로 한다.
 *
 * 예전 버전인지의 판정, 옮길 수 있는지의 확인, 마이그레이션을 쓰기 잠금 하나 안에서 같은 시점의 값으로 한다.
 * 잠금 없이 읽은 버전은 올릴 일이 있는지 가리는 데만 쓴다. 잠금을 잡은 뒤 버전을 다시 읽어, 그사이에
 * 다른 프로세스가 이미 올렸으면 아무것도 하지 않고 끝낸다.
 *
 * 옮길 수 있는지는 무엇이든 쓰기 전에 모두 확인한다. 옮길 수 없는 데이터가 있으면 아무것도 쓰지 않고 거부하므로
 * 파일의 저널 모드, 버전, 스키마, 줄이 그대로 남는다. 적용하다 실패해도 한 트랜잭션이라 버전과 스키마가 그대로다.
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[]): void {
  assertSupportedVersion(db, migrations);
  if (schemaVersion(db) === migrations.length) {
    // 이미 최신 버전인 파일은 쓰기 잠금을 잡지 않는다.
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    assertSupportedVersion(db, migrations);
    const from = schemaVersion(db);
    const pending = migrations.slice(from);
    for (const migration of pending) {
      migration.check?.(db);
    }
    pending.forEach((migration, index) => {
      const version = from + index + 1;
      try {
        db.exec(migration.sql);
      } catch (error) {
        throw new Error(
          `원장의 스키마를 버전 ${version}(${migration.name})로 올리지 못했다: ${String((error as Error)?.message ?? error)}`,
          { cause: error },
        );
      }
    });
    if (pending.length > 0) {
      db.exec(`PRAGMA user_version = ${migrations.length}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
}

// 보관의 스키마. 스키마는 이 목록으로만 만든다. 목록의 n번째가 버전 n을 만들고, 버전은 SQLite의 `user_version`에 둔다.
// 이미 나간 항목은 고치지 않고 뒤에 더한다.
import type { DatabaseSync } from "node:sqlite";

export type Migration = { readonly name: string; readonly sql: string };

export const MIGRATIONS: readonly Migration[] = [
  {
    name: "세션, 지시, 보고와 신호",
    sql: `
      -- 세션 하나가 배정 하나다. 범위는 정규 형태의 JSON이고 연결 설정의 환경 변수는 참조의 모양 그대로다.
      -- launched가 0인 줄은 구동기에 띄우기를 부르기 전에 적은 시도다. 실행 도구의 세션 식별자가 아직 없고,
      -- sessions의 답에 나오지 않지만 작업 폴더는 차지한다. 시도에는 처음 부른 때의 입력을 모두 적는다(팀원의 이름과
      -- 지침 포함). 이어 갈 때 구동기에 넘기는 것은 이것이다. position은 구동기가 세션을 띄운 것이 확정된 차례이고,
      -- 시도에는 없다. turn_ended_at은 지금 턴의 끝을 적은 시각이다.
      CREATE TABLE sessions (
        assignment_id TEXT PRIMARY KEY,
        teammate_id TEXT NOT NULL,
        teammate_name TEXT NOT NULL,
        teammate_instructions TEXT NOT NULL,
        first_instruction_id TEXT NOT NULL,
        first_instruction_text TEXT NOT NULL,
        workspace TEXT NOT NULL,
        scope TEXT NOT NULL,
        execution TEXT NOT NULL,
        inbox TEXT NOT NULL UNIQUE,
        session_ref TEXT,
        launched INTEGER NOT NULL CHECK (launched IN (0, 1)),
        status TEXT NOT NULL CHECK (status IN ('running', 'idle', 'ended', 'failed', 'lost')),
        turn INTEGER NOT NULL CHECK (turn >= 1),
        started_at TEXT NOT NULL,
        last_sent_at TEXT NOT NULL,
        position INTEGER UNIQUE,
        turn_ended_at TEXT,
        CHECK ((launched = 1) = (session_ref IS NOT NULL)),
        CHECK ((launched = 1) = (position IS NOT NULL)),
        CHECK (status != 'running' OR turn_ended_at IS NULL),
        CHECK (status != 'idle' OR turn_ended_at IS NOT NULL)
      ) STRICT;
      -- 끝내지 않은 세션 둘이 한 작업 폴더를 차지하지 못한다.
      CREATE UNIQUE INDEX sessions_open_workspace ON sessions (workspace) WHERE status != 'ended';

      -- 세션에 전해진 지시. 처음 지시를 포함한다. 지시의 식별자는 배정 안에서 하나다.
      CREATE TABLE instructions (
        assignment_id TEXT NOT NULL REFERENCES sessions (assignment_id),
        instruction_id TEXT NOT NULL,
        text TEXT NOT NULL,
        turn INTEGER NOT NULL,
        sent_at TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (assignment_id, instruction_id),
        UNIQUE (assignment_id, position)
      ) STRICT;

      -- 구동기에 전하기를 부르기 전에 적은 지시(처음 지시 포함). 구동기가 받으면 instructions로 옮기고 지운다.
      -- 확실히 실패하면 지운다. 배정마다 하나뿐이다.
      CREATE TABLE pending_instructions (
        assignment_id TEXT PRIMARY KEY REFERENCES sessions (assignment_id),
        instruction_id TEXT NOT NULL,
        text TEXT NOT NULL,
        turn INTEGER NOT NULL CHECK (turn >= 1),
        attempted_at TEXT NOT NULL
      ) STRICT;

      -- 보고와 신호. 한 순번(order_no)에서 차례를 받는다. 차례가 없는(NULL) 것은 아직 내놓을 수 없거나 collect가
      -- 차례를 주기 전의 것이다. returned는 collect가 돌려준 적이 있다는 표시이고, 돌려준 것만 받았다고 알릴 수 있다.
      -- 보고는 제출함의 파일 이름(inbox_key)으로 한 번만 옮긴다. seq는 그 턴 안에서 팀원이 보낸 차례다.
      -- ready_at은 질문과 결과가 내놓을 수 있게 된 시각(그 턴이 끝난 시각, 끝난 뒤에 받았으면 받은 시각)이다.
      CREATE TABLE entries (
        id TEXT PRIMARY KEY,
        assignment_id TEXT NOT NULL REFERENCES sessions (assignment_id),
        type TEXT NOT NULL CHECK (type IN ('report', 'signal')),
        kind TEXT NOT NULL CHECK (
          (type = 'report' AND kind IN ('progress', 'question', 'result'))
          OR (type = 'signal' AND kind IN ('no_report', 'scope_denied', 'failed', 'lost'))
        ),
        content TEXT,
        artifacts TEXT,
        at TEXT NOT NULL,
        turn INTEGER,
        seq INTEGER,
        inbox_key TEXT,
        order_no INTEGER UNIQUE,
        returned INTEGER NOT NULL DEFAULT 0 CHECK (returned IN (0, 1)),
        acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0, 1)),
        ready_at TEXT,
        CHECK ((type = 'report') = (inbox_key IS NOT NULL)),
        CHECK (ready_at IS NULL OR (type = 'report' AND kind != 'progress')),
        CHECK (type != 'report' OR kind = 'progress' OR order_no IS NULL OR ready_at IS NOT NULL),
        CHECK ((type = 'report') = (seq IS NOT NULL)),
        CHECK (returned = 0 OR order_no IS NOT NULL),
        CHECK (acknowledged = 0 OR returned = 1),
        UNIQUE (assignment_id, inbox_key)
      ) STRICT;
      CREATE INDEX entries_pending ON entries (assignment_id) WHERE order_no IS NULL;
    `,
  },
  {
    name: "세션을 띄운 적 없이 끝낸 배정",
    sql: `
      -- 세션을 띄운 적 없는 배정에 end를 부르면 여기에 적는다. 이 배정으로는 그 뒤에 세션을 띄우지 않는다.
      CREATE TABLE ended_assignments (
        assignment_id TEXT PRIMARY KEY,
        ended_at TEXT NOT NULL
      ) STRICT;
    `,
  },
];

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

/**
 * 밀린 마이그레이션을 쓰기 잠금 하나 안에서 차례로 적용한다. 파일의 버전이 이 목록보다 높거나 올바르지 않으면 아무것도
 * 쓰지 않고 오류를 던진다. 적용하다 실패해도 한 트랜잭션이어서 버전과 스키마가 그대로다.
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const from = schemaVersion(db);
    if (!Number.isInteger(from) || from < 0 || from > migrations.length) {
      throw new Error(
        `보관 파일의 스키마 버전(${from})을 이 프로그램이 다루지 않는다. 아는 버전은 ${migrations.length}까지다`,
      );
    }
    for (const migration of migrations.slice(from)) {
      db.exec(migration.sql);
    }
    if (from < migrations.length) {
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

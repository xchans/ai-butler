// 명부 파일. 저장 방식은 원장과 같다: 폴더 0700과 파일 0600으로 만들고, WAL 모드로 열며, 쓰기 하나는 쓰기 트랜잭션
// 하나이고, 스키마 버전(user_version)을 올리며 이 프로그램이 아는 것보다 높은 버전의 파일은 열지 않는다.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RosterError } from "./errors.ts";
import type { Clock, NewId } from "./types.ts";

export type RosterDb = DatabaseSync;

/** 다른 프로세스가 쓰는 동안 잠금을 기다리는 시간 */
export const BUSY_TIMEOUT_MS = 5_000;

const ROSTER_FILE_NAME = "teammates.sqlite";

/** 처음 있는 허용 항목의 이름 */
export const INITIAL_PERMIT_NAME = "작업 폴더 안에서 명령 실행하기";

/** 마이그레이션 하나. `seed`는 그 버전으로 올리는 트랜잭션 안에서 처음 있는 것을 넣는다 */
export type Migration = {
  readonly name: string;
  readonly sql: string;
  readonly seed?: (db: RosterDb, at: string, newId: NewId) => void;
};

export const MIGRATIONS: readonly Migration[] = [
  {
    name: "허용 항목, 팀원, 부여, 지침",
    sql: `
      CREATE TABLE permits (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        content TEXT NOT NULL,
        version INTEGER NOT NULL,
        approval TEXT NOT NULL CHECK (approval IN ('none', 'each_use')),
        outward INTEGER CHECK (outward IN (0, 1)),
        created_at TEXT NOT NULL,
        removed_at TEXT
      ) STRICT;
      CREATE UNIQUE INDEX permits_by_name ON permits (name) WHERE removed_at IS NULL;

      CREATE TABLE teammates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        execution TEXT NOT NULL,
        created_by TEXT NOT NULL,
        retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0, 1)),
        created_at TEXT NOT NULL,
        position INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE grants (
        id TEXT PRIMARY KEY,
        teammate_id TEXT NOT NULL REFERENCES teammates (id),
        permit_id TEXT NOT NULL REFERENCES permits (id),
        granted_at TEXT NOT NULL,
        granted_by TEXT NOT NULL,
        revoked_at TEXT,
        revoked_by TEXT,
        position INTEGER NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX grants_active ON grants (teammate_id, permit_id) WHERE revoked_at IS NULL;

      CREATE TABLE guidelines (
        id TEXT PRIMARY KEY,
        teammate_id TEXT NOT NULL REFERENCES teammates (id),
        text TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('initial', 'user', 'correction')),
        correction TEXT,
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        retired_at TEXT,
        retired_by TEXT,
        position INTEGER NOT NULL
      ) STRICT;
    `,
    seed: (db, at, newId) => {
      db.prepare(
        `INSERT INTO permits (id, name, description, content, version, approval, outward, created_at)
         VALUES (?, ?, ?, ?, 1, 'none', 0, ?)`,
      ).run(
        newId(),
        INITIAL_PERMIT_NAME,
        "샌드박스에 갇힌 명령 실행. 폴더와 네트워크와 추가 도구는 열지 않는다",
        JSON.stringify({ read: [], write: [], commands: "sandboxed", network: "none", tools: [] }),
        at,
      );
    },
  },
];

/** 명부 파일의 기본 위치. 원장과 같은 규칙이다 */
export function resolveRosterPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  const base = env.AI_BUTLER_HOME || join(home, "Library", "Application Support", "ai-butler");
  return join(base, ROSTER_FILE_NAME);
}

function createPrivateFile(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
}

export function schemaVersion(db: RosterDb): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

function assertVersionSupported(version: number, migrations: readonly Migration[]): void {
  if (!Number.isInteger(version) || version < 0) {
    throw new RosterError(
      "schema_version_invalid",
      `명부 파일의 스키마 버전(${version})이 올바르지 않다`,
    );
  }
  if (version > migrations.length) {
    throw new RosterError(
      "schema_version_too_new",
      `명부 파일의 스키마 버전(${version})이 이 프로그램이 아는 버전(${migrations.length})보다 높다`,
    );
  }
}

/** 낮은 버전이면 밀린 마이그레이션을 쓰기 잠금 하나 안에서 적용한다 */
function migrate(db: RosterDb, migrations: readonly Migration[], clock: Clock, newId: NewId): void {
  assertVersionSupported(schemaVersion(db), migrations);
  if (schemaVersion(db) === migrations.length) {
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const from = schemaVersion(db);
    assertVersionSupported(from, migrations);
    const at = clock().toISOString();
    for (const migration of migrations.slice(from)) {
      db.exec(migration.sql);
      migration.seed?.(db, at, newId);
    }
    db.exec(`PRAGMA user_version = ${migrations.length}`);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
}

/** 명부 파일을 열고 스키마를 올린 뒤 WAL 모드로 둔다 */
export function openRosterDb(
  path: string,
  clock: Clock,
  newId: NewId,
  migrations: readonly Migration[] = MIGRATIONS,
): RosterDb {
  const file = resolve(path);
  createPrivateFile(file);
  const db = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS });
  try {
    db.exec("PRAGMA foreign_keys = ON");
    // 높은 버전의 파일은 저널 모드도 건드리지 않고 거부한다.
    assertVersionSupported(schemaVersion(db), migrations);
    const mode = db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
    if (mode !== "wal") {
      throw new Error(`명부 파일을 WAL 모드로 바꾸지 못했다(지금 모드: ${String(mode)})`);
    }
    migrate(db, migrations, clock, newId);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * 쓰기 하나를 쓰기 트랜잭션 하나로 한다. 그사이 다른 프로그램이 파일을 더 높은 버전으로 올렸으면 거부한다. 던지면
 * 아무것도 남지 않는다.
 */
export function inWrite<T>(db: RosterDb, body: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    assertVersionSupported(schemaVersion(db), MIGRATIONS);
    if (schemaVersion(db) !== MIGRATIONS.length) {
      throw new RosterError(
        "schema_version_invalid",
        `명부 파일의 스키마 버전(${schemaVersion(db)})이 연 때와 다르다`,
      );
    }
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
}

/** 읽기 트랜잭션 하나 안에서 읽는다. 여러 조회가 같은 시점을 본다 */
export function inRead<T>(db: RosterDb, body: () => T): T {
  if (db.isTransaction) {
    return body();
  }
  db.exec("BEGIN");
  try {
    return body();
  } finally {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
  }
}

// 런타임의 보관. `$AI_BUTLER_HOME/agent-runtime/runtime.sqlite` 하나다. 세션과 배정의 대응, 실행 도구의 세션 식별자,
// 전해진 지시와 전하는 중인 지시, 보고와 신호, 돌려준 기록과 받았다고 알린 기록을 둔다. 스키마는 migrations.ts의
// 목록으로만 만들고, 한 쓰기는 한 트랜잭션이다. 보고와 신호는 한 순번에서 차례를 받고, 식별자는 주입한 `newId`로 만든다.
//
// 보관에는 환경에서 읽은 값을 넣지 않는다. 범위는 정규 형태 그대로(연결 설정의 환경 변수는 참조의 모양) 적는다.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RuntimeError } from "./errors.ts";
import type { InboxReport } from "./inbox.ts";
import { migrate } from "./migrations.ts";
import { narrowPrivate, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "./private-path.ts";
import type { Artifact, Report, ReportKind, Signal, SignalKind } from "./types.ts";

/** 보관을 두는 폴더. `AI_BUTLER_HOME` 바로 아래다. */
export const STORE_DIR = "agent-runtime";
export const STORE_FILE = "runtime.sqlite";
/** SQLite가 보관 파일 옆에 두는 파일의 꼬리 */
const SIDE_FILES = ["-wal", "-shm", "-journal"];
/** 닫은 세션의 상태. 이 세션들의 턴은 더 이어지지 않는다 */
const CLOSED_STATUSES: ReadonlySet<string> = new Set(["ended", "failed", "lost"]);

export type SessionStatus = "running" | "idle" | "ended" | "failed" | "lost";

/** 보관한 세션 한 줄 */
export type StoreSession = {
  readonly assignmentId: string;
  readonly teammateId: string;
  /** 처음 받은 팀원의 이름과 지침. 견주지 않고, 띄우기를 이어 갈 때 구동기에 넘긴다 */
  readonly teammateName: string;
  readonly teammateInstructions: string;
  readonly firstInstructionId: string;
  readonly firstInstructionText: string;
  /** 작업 폴더의 실제 경로 */
  readonly workspace: string;
  /** 정규 형태의 범위(JSON) */
  readonly scope: string;
  /** 실행 설정(JSON) */
  readonly execution: string;
  /** 제출함 폴더의 이름. `agent-runtime/inbox/` 아래다 */
  readonly inbox: string;
  /** 실행 도구가 붙인 세션의 식별자. 띄우기를 시도만 한 세션은 null이다 */
  readonly sessionRef: string | null;
  /** 구동기가 세션을 띄웠다고 답했는지. false면 띄우기를 시도만 한 것이다 */
  readonly launched: boolean;
  readonly status: SessionStatus;
  /** 지금 턴의 번호. 처음 지시가 1이다 */
  readonly turn: number;
  /** 세션을 띄운 시각. 띄우기를 시도한다고 적은 때다 */
  readonly startedAt: string;
  readonly lastSentAt: string;
};

/** 보관한, 전해진 지시 한 줄 */
export type StoreInstruction = {
  readonly assignmentId: string;
  readonly instructionId: string;
  readonly text: string;
  readonly turn: number;
  readonly sentAt: string;
};

/** 구동기에 전하기를 부르기 전에 적은 지시 */
export type PendingInstruction = {
  readonly assignmentId: string;
  readonly instructionId: string;
  readonly text: string;
  readonly turn: number;
  readonly attemptedAt: string;
};

/** 띄우기를 시도하며 적는 것. 세션과 처음 지시다 */
export type StartAttempt = {
  readonly assignmentId: string;
  readonly teammateId: string;
  readonly teammateName: string;
  readonly teammateInstructions: string;
  readonly firstInstructionId: string;
  readonly firstInstructionText: string;
  readonly workspace: string;
  readonly scope: string;
  readonly execution: string;
  readonly inbox: string;
  readonly at: string;
};

export type SignalRecord = {
  readonly assignmentId: string;
  readonly kind: SignalKind;
  readonly detail: string | null;
  readonly at: string;
};

/** 보관에서 본 제출함의 보고 하나의 처지 */
export type EntryState = "absent" | "open" | "acknowledged";

export type RuntimeStore = {
  readonly path: string;
  close(): void;
  getSession(assignmentId: string): StoreSession | null;
  /** 모든 세션. 구동기가 실제로 띄운 차례대로이고, 띄우기를 시도만 한 것은 그 뒤에 적은 차례대로다 */
  listSessions(): StoreSession[];
  /** 세션에 전해진 지시의 식별자. 처음 지시부터 전한 차례대로다. 전하는 중인 것은 넣지 않는다 */
  instructionIds(assignmentId: string): string[];
  /** 전해진 지시. 전하는 중인 것은 null이다 */
  getInstruction(assignmentId: string, instructionId: string): StoreInstruction | null;
  /** 전하는 중인 지시. 없으면 null */
  pendingInstruction(assignmentId: string): PendingInstruction | null;
  /** 그 작업 폴더를 쓰는, 끝내지 않은 다른 배정의 세션(띄우는 중 포함). 없으면 null */
  workspaceHolder(workspace: string, exceptAssignmentId: string): string | null;
  /**
   * 띄우기를 시도한다고 적는다(세션과 처음 지시, 전하는 중). 같은 배정이 이미 있으면 아무것도 쓰지 않고 `exists`다.
   * 끝내지 않은 다른 세션이 같은 작업 폴더를 차지하고 있으면 `invalid_workspace`다.
   */
  beginStart(attempt: StartAttempt): "begun" | "exists";
  /**
   * 구동기가 세션을 띄웠다. 세션을 띄운 것으로, 처음 지시를 전해진 것으로 적고 띄운 차례를 준다. 띄운 시각과 처음
   * 지시를 전한 시각은 시도를 적은 때다.
   */
  finishStart(record: { assignmentId: string; sessionRef: string }): void;
  /** 띄우기가 확실히 실패했다. 시도를 지운다. 띄운 세션에는 아무것도 하지 않는다 */
  abandonStart(assignmentId: string): void;
  /**
   * 지시를 전하기 전에 적는다(전하는 중). 그 배정에 전하는 중인 지시가 이미 있거나 같은 지시가 이미 전해졌으면
   * 아무것도 쓰지 않고 `exists`다.
   */
  beginDelivery(record: {
    assignmentId: string;
    instructionId: string;
    text: string;
    turn: number;
    at: string;
  }): "begun" | "exists";
  /**
   * 구동기가 지시를 받았다. 전해진 지시로 옮기고 세션을 실행 중으로, 턴과 마지막으로 지시를 전한 시각을 바꾼다. 전한
   * 시각은 시도를 적은 때이고, 그것을 돌려준다. 앞 턴들은 끝났으므로 이미 옮긴 그 턴들의 질문과 결과에 내놓을 수 있는
   * 때를 채운다(끝난 턴의 질문과 결과는 언제나 내놓을 수 있는 때를 가진다).
   */
  finishDelivery(record: {
    assignmentId: string;
    instructionId: string;
    /** 세션의 상태(실패, 잃어버림)와 턴을 바꾸지 않고 지시만 전해진 것으로 적는다. 끝내는 중의 확인에 쓴다 */
    keepStatus?: boolean;
  }): string;
  /** 전하기가 확실히 실패했다. 전하는 중인 그 지시를 지운다 */
  abandonDelivery(assignmentId: string, instructionId: string): void;
  /**
   * 지시 없이 끝난 턴. 제출함이 `turn`으로 넘어갔고 그 턴의 보고를 이미 받아들였는데 지시는 전해지지 않았다. 세션의
   * 턴을 `turn`으로 올리고 `at`에 끝난 쉬는 중으로 적으며, 전하는 중인 지시를 지운다. `turn`까지의 턴은 모두 끝났으므로
   * 이미 옮긴 그 턴들의 질문과 결과에 내놓을 수 있는 때를 채운다. 한 트랜잭션이다.
   */
  skipTurn(assignmentId: string, turn: number, at: string): void;
  /**
   * 제출함의 보고를 옮긴다. 이미 옮긴 키는 건너뛴다. 차례는 주지 않는다(`release`가 준다). 넘긴 보고 가운데 보관에
   * 있는 것의 키를 돌려준다(이번에 옮긴 것과 전에 옮긴 것).
   */
  ingestReports(assignmentId: string, reports: readonly InboxReport[]): string[];
  /**
   * 그 턴이 `at`에 끝났다. 세션이 그 턴에 실행 중으로 적혀 있으면 쉬는 중으로 바꾸고, 이미 옮긴 그 턴의 질문과 결과가
   * `at`에 내놓을 수 있게 된 것으로 적는다. 한 트랜잭션이다.
   */
  endTurn(assignmentId: string, turn: number, at: string): void;
  /**
   * 띄운 세션을 닫는다(끝냄, 실패, 잃어버림). 지금 턴의 끝이 비어 있으면 `at`으로 채우고, 이미 옮긴 질문과 결과에
   * 내놓을 수 있는 때를 턴과 상관없이 모두 채운다(전해졌는지 확정되지 않은 지시의 턴의 것도. 닫은 세션의 턴은 더
   * 이어지지 않는다). 끝냄이면 전하는 중인 지시도 지운다(끝낸 세션에는 다시 전하지 않는다). 이미 끝낸 세션은
   * 바꾸지 않는다. 한 트랜잭션이다.
   */
  closeSession(assignmentId: string, status: "ended" | "failed" | "lost", at: string): void;
  /**
   * 세션을 띄운 적 없는 배정을 끝낸 것으로 적는다. 이미 적었으면 그대로다. 띄우기를 시도만 한 세션이 남아 있으면 그
   * 시도(세션과 처음 지시)를 같은 트랜잭션에서 지운다(실행 도구에 그 배정의 세션이 없음을 확인한 뒤에 부른다).
   * 그 시도의 제출함에 받아 둔 보고(`reports`)는 같은 트랜잭션에서 보관에 옮기고 바로 내놓을 차례를 준다. 세션이 없어도
   * 받았다고 답한 보고는 끝낸 뒤의 collect에 나온다.
   */
  endUnlaunched(assignmentId: string, at: string, reports?: readonly InboxReport[]): void;
  /** 세션을 띄운 적 없이 끝낸 배정인지 */
  isEndedUnlaunched(assignmentId: string): boolean;
  /** 그 턴의 보고를 보관에 옮긴 것이 있는지(받아들인 증거) */
  hasReportsIn(assignmentId: string, turn: number): boolean;
  /** 그 턴의 보고 가운데 보관에 옮긴 것의 가장 큰 차례. 없으면 0 */
  maxSeq(assignmentId: string, turn: number): number;
  /** 받았다고 알리지 않은 질문이나 결과가 있는지. 아직 차례를 받지 않은 것도 센다 */
  hasOpenFinal(assignmentId: string): boolean;
  /** 제출함의 키로 본 보고의 처지 */
  entryState(assignmentId: string, inboxKey: string): EntryState;
  /** 신호를 적고 식별자를 돌려준다. 바로 차례를 받는다 */
  addSignal(record: SignalRecord): string;
  /**
   * 내놓을 수 있게 된 것에 차례를 주고, 차례를 받았고 받았다고 알리지 않은 것을 차례대로 돌려주며 돌려준 것으로
   * 적는다. 한 트랜잭션이다. 한 세션 안에서는 제출함의 차례(턴, 그 턴 안의 차례)를 언제나 지킨다. 세션 사이에서는
   * 세션마다 다음에 내놓을 것의 시각(진행은 받아들인 시각, 질문과 결과는 턴이 끝난 시각)을 견줘 이른 것부터 꺼내고,
   * 같으면 구동기가 실제로 띄운 차례가 앞선 세션의 것이 먼저다.
   */
  release(): (Report | Signal)[];
  /** 차례를 받았고 받았다고 알리지 않은 보고와 신호. 차례대로다. 아무것도 쓰지 않는다 */
  collectable(): (Report | Signal)[];
  /**
   * 받았다고 알린다. 돌려준 적 없는 식별자가 섞여 있으면 `invalid_argument`이고 어느 것도 알린 것이 되지 않는다.
   * 이미 알린 식별자는 다시 알려도 된다.
   */
  acknowledge(ids: readonly string[]): void;
};

type Row = Record<string, unknown>;

function str(row: Row, key: string): string {
  return row[key] as string;
}

function sessionOf(row: Row): StoreSession {
  return {
    assignmentId: str(row, "assignment_id"),
    teammateId: str(row, "teammate_id"),
    teammateName: str(row, "teammate_name"),
    teammateInstructions: str(row, "teammate_instructions"),
    firstInstructionId: str(row, "first_instruction_id"),
    firstInstructionText: str(row, "first_instruction_text"),
    workspace: str(row, "workspace"),
    scope: str(row, "scope"),
    execution: str(row, "execution"),
    inbox: str(row, "inbox"),
    sessionRef: (row.session_ref as string | null) ?? null,
    launched: Number(row.launched) === 1,
    status: str(row, "status") as SessionStatus,
    turn: Number(row.turn),
    startedAt: str(row, "started_at"),
    lastSentAt: str(row, "last_sent_at"),
  };
}

function entryOf(row: Row): Report | Signal {
  if (row.type === "report") {
    return {
      id: str(row, "id"),
      assignmentId: str(row, "assignment_id"),
      kind: str(row, "kind") as ReportKind,
      content: str(row, "content"),
      artifacts: JSON.parse(str(row, "artifacts")) as Artifact[],
      receivedAt: str(row, "at"),
    };
  }
  return {
    id: str(row, "id"),
    assignmentId: str(row, "assignment_id"),
    kind: str(row, "kind") as SignalKind,
    at: str(row, "at"),
    detail: (row.content as string | null) ?? null,
  };
}

/** SQLite의 제약 위반. 어느 제약인지는 메시지로 가른다. */
function constraintOf(error: unknown): string | null {
  const message = (error as { message?: unknown }).message;
  const code = (error as { errcode?: unknown }).errcode;
  if (typeof message === "string" && (code === 19 || /constraint failed/i.test(message))) {
    return message;
  }
  return null;
}

/**
 * 폴더는 0700, 파일은 0600으로 만든다. 이미 있으면 권한이 넓을 때 좁히고, 좁히지 못하거나 주인이 다르면 오류다.
 * SQLite가 만들게 두면 umask대로 0644가 된다. SQLite가 옆에 두는 파일도 있으면 같이 좁힌다.
 */
function preparePrivateStore(dir: string, path: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  narrowPrivate(dir, "dir");
  try {
    closeSync(openSync(path, "wx", PRIVATE_FILE_MODE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  narrowPrivate(path, "file");
  for (const suffix of SIDE_FILES) {
    narrowPrivate(`${path}${suffix}`, "file");
  }
}

/** 보관을 연다. 없으면 만들고, 스키마를 마이그레이션 목록으로 올린다. */
export function openStore(options: {
  readonly home: string;
  readonly newId: () => string;
}): RuntimeStore {
  const dir = join(options.home, STORE_DIR);
  const path = join(dir, STORE_FILE);
  preparePrivateStore(dir, path);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const { newId } = options;

  /** 쓰기 하나를 한 트랜잭션으로 한다. 던지면 아무것도 남기지 않는다. */
  function write<T>(body: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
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

  function nextOrder(): number {
    const row = db.prepare("SELECT COALESCE(MAX(order_no), 0) + 1 AS next FROM entries").get();
    return Number(row?.next);
  }

  /**
   * 끝난 턴(`upto`까지)의 질문과 결과 가운데 내놓을 수 있는 때가 비어 있는 것을 채운다. 때는 `at`과 받아들인 시각
   * 가운데 늦은 때다. 쓰기 트랜잭션 안에서 부른다.
   */
  function fillEnded(assignmentId: string, upto: number, at: string): void {
    db.prepare(
      `UPDATE entries SET ready_at = CASE WHEN at > ? THEN at ELSE ? END
       WHERE assignment_id = ? AND turn <= ? AND type = 'report' AND kind != 'progress' AND ready_at IS NULL`,
    ).run(at, at, assignmentId, upto);
  }

  function getSession(assignmentId: string): StoreSession | null {
    const row = db.prepare("SELECT * FROM sessions WHERE assignment_id = ?").get(assignmentId);
    return row === undefined ? null : sessionOf(row);
  }

  function getInstruction(assignmentId: string, instructionId: string): StoreInstruction | null {
    const row = db
      .prepare("SELECT * FROM instructions WHERE assignment_id = ? AND instruction_id = ?")
      .get(assignmentId, instructionId);
    if (row === undefined) {
      return null;
    }
    return {
      assignmentId: str(row, "assignment_id"),
      instructionId: str(row, "instruction_id"),
      text: str(row, "text"),
      turn: Number(row.turn),
      sentAt: str(row, "sent_at"),
    };
  }

  function pendingInstruction(assignmentId: string): PendingInstruction | null {
    const row = db
      .prepare("SELECT * FROM pending_instructions WHERE assignment_id = ?")
      .get(assignmentId);
    if (row === undefined) {
      return null;
    }
    return {
      assignmentId: str(row, "assignment_id"),
      instructionId: str(row, "instruction_id"),
      text: str(row, "text"),
      turn: Number(row.turn),
      attemptedAt: str(row, "attempted_at"),
    };
  }

  function collectable(): (Report | Signal)[] {
    return db
      .prepare(
        "SELECT * FROM entries WHERE order_no IS NOT NULL AND acknowledged = 0 ORDER BY order_no",
      )
      .all()
      .map(entryOf);
  }

  return {
    path,

    close(): void {
      if (db.isOpen) {
        db.close();
      }
    },

    getSession,

    listSessions(): StoreSession[] {
      return db
        .prepare("SELECT * FROM sessions ORDER BY position IS NULL, position, rowid")
        .all()
        .map(sessionOf);
    },

    instructionIds(assignmentId: string): string[] {
      return db
        .prepare(
          "SELECT instruction_id FROM instructions WHERE assignment_id = ? ORDER BY position",
        )
        .all(assignmentId)
        .map((row) => str(row, "instruction_id"));
    },

    getInstruction,
    pendingInstruction,

    workspaceHolder(workspace: string, exceptAssignmentId: string): string | null {
      const row = db
        .prepare(
          "SELECT assignment_id FROM sessions WHERE workspace = ? AND status != 'ended' AND assignment_id != ? ORDER BY position LIMIT 1",
        )
        .get(workspace, exceptAssignmentId);
      return row === undefined ? null : str(row, "assignment_id");
    },

    beginStart(attempt: StartAttempt): "begun" | "exists" {
      try {
        return write(() => {
          if (getSession(attempt.assignmentId) !== null) {
            return "exists" as const;
          }
          db.prepare(
            `INSERT INTO sessions (assignment_id, teammate_id, teammate_name, teammate_instructions,
               first_instruction_id, first_instruction_text, workspace, scope, execution, inbox, session_ref,
               launched, status, turn, started_at, last_sent_at, position)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 'running', 1, ?, ?, NULL)`,
          ).run(
            attempt.assignmentId,
            attempt.teammateId,
            attempt.teammateName,
            attempt.teammateInstructions,
            attempt.firstInstructionId,
            attempt.firstInstructionText,
            attempt.workspace,
            attempt.scope,
            attempt.execution,
            attempt.inbox,
            attempt.at,
            attempt.at,
          );
          db.prepare(
            `INSERT INTO pending_instructions (assignment_id, instruction_id, text, turn, attempted_at)
             VALUES (?, ?, ?, 1, ?)`,
          ).run(
            attempt.assignmentId,
            attempt.firstInstructionId,
            attempt.firstInstructionText,
            attempt.at,
          );
          return "begun" as const;
        });
      } catch (error) {
        const constraint = constraintOf(error);
        if (constraint !== null && /sessions\.workspace/.test(constraint)) {
          throw new RuntimeError(
            "invalid_workspace",
            `작업 폴더 ${attempt.workspace}는 끝내지 않은 다른 세션이 쓰고 있다`,
            attempt.workspace,
          );
        }
        if (constraint !== null && /sessions\.assignment_id/.test(constraint)) {
          return "exists";
        }
        throw error;
      }
    },

    finishStart(record: { assignmentId: string; sessionRef: string }): void {
      write(() => {
        const pending = pendingInstruction(record.assignmentId);
        if (pending === null || pending.turn !== 1) {
          throw new Error(`띄우는 중인 세션이 아니다: ${record.assignmentId}`);
        }
        // 띄운 차례는 구동기가 띄운 것이 확정된 이때 준다(시도를 적은 차례가 아니다).
        const position = Number(
          db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM sessions").get()?.next,
        );
        const changed = db
          .prepare(
            `UPDATE sessions SET launched = 1, session_ref = ?, position = ?, started_at = ?, last_sent_at = ?
             WHERE assignment_id = ? AND launched = 0`,
          )
          .run(
            record.sessionRef,
            position,
            pending.attemptedAt,
            pending.attemptedAt,
            record.assignmentId,
          );
        if (Number(changed.changes) !== 1) {
          throw new Error(`띄우는 중인 세션이 아니다: ${record.assignmentId}`);
        }
        db.prepare(
          `INSERT INTO instructions (assignment_id, instruction_id, text, turn, sent_at, position)
           VALUES (?, ?, ?, 1, ?, 1)`,
        ).run(record.assignmentId, pending.instructionId, pending.text, pending.attemptedAt);
        db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(
          record.assignmentId,
        );
      });
    },

    abandonStart(assignmentId: string): void {
      write(() => {
        const row = getSession(assignmentId);
        if (row === null || row.launched) {
          return;
        }
        db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(assignmentId);
        db.prepare("DELETE FROM sessions WHERE assignment_id = ? AND launched = 0").run(
          assignmentId,
        );
      });
    },

    beginDelivery(record): "begun" | "exists" {
      try {
        return write(() => {
          if (
            pendingInstruction(record.assignmentId) !== null ||
            getInstruction(record.assignmentId, record.instructionId) !== null
          ) {
            return "exists" as const;
          }
          db.prepare(
            `INSERT INTO pending_instructions (assignment_id, instruction_id, text, turn, attempted_at)
             VALUES (?, ?, ?, ?, ?)`,
          ).run(record.assignmentId, record.instructionId, record.text, record.turn, record.at);
          return "begun" as const;
        });
      } catch (error) {
        const constraint = constraintOf(error);
        if (constraint !== null && /pending_instructions\.assignment_id/.test(constraint)) {
          return "exists";
        }
        throw error;
      }
    },

    finishDelivery(record): string {
      return write(() => {
        const pending = pendingInstruction(record.assignmentId);
        if (pending === null || pending.instructionId !== record.instructionId) {
          throw new Error(
            `전하는 중인 지시가 아니다: ${record.assignmentId} ${record.instructionId}`,
          );
        }
        const position = Number(
          db
            .prepare(
              "SELECT COALESCE(MAX(position), 0) + 1 AS next FROM instructions WHERE assignment_id = ?",
            )
            .get(record.assignmentId)?.next,
        );
        db.prepare(
          `INSERT INTO instructions (assignment_id, instruction_id, text, turn, sent_at, position)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          record.assignmentId,
          pending.instructionId,
          pending.text,
          pending.turn,
          pending.attemptedAt,
          position,
        );
        // 앞 턴이 끝난 시각이 적혀 있으면 그때, 없으면(실행 중으로 적힌 채 다음 지시가 전해졌으면) 전한 시각이다.
        const ended = db
          .prepare("SELECT turn_ended_at FROM sessions WHERE assignment_id = ?")
          .get(record.assignmentId)?.turn_ended_at as string | null | undefined;
        if (record.keepStatus === true) {
          db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(
            record.assignmentId,
          );
          return pending.attemptedAt;
        }
        fillEnded(record.assignmentId, pending.turn - 1, ended ?? pending.attemptedAt);
        const changed = db
          .prepare(
            "UPDATE sessions SET status = 'running', turn = ?, last_sent_at = ?, turn_ended_at = NULL WHERE assignment_id = ?",
          )
          .run(pending.turn, pending.attemptedAt, record.assignmentId);
        if (Number(changed.changes) !== 1) {
          throw new Error(`보관에 없는 세션이다: ${record.assignmentId}`);
        }
        db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(
          record.assignmentId,
        );
        return pending.attemptedAt;
      });
    },

    abandonDelivery(assignmentId: string, instructionId: string): void {
      write(() => {
        db.prepare(
          "DELETE FROM pending_instructions WHERE assignment_id = ? AND instruction_id = ?",
        ).run(assignmentId, instructionId);
      });
    },

    skipTurn(assignmentId: string, turn: number, at: string): void {
      write(() => {
        const changed = db
          .prepare(
            `UPDATE sessions SET turn = ?, status = 'idle', turn_ended_at = ?
             WHERE assignment_id = ? AND launched = 1 AND turn < ? AND status IN ('running', 'idle')`,
          )
          .run(turn, at, assignmentId, turn);
        if (Number(changed.changes) !== 1) {
          throw new Error(`지시 없이 끝난 턴을 적을 세션이 아니다: ${assignmentId} ${turn}`);
        }
        fillEnded(assignmentId, turn, at);
        db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(assignmentId);
      });
    },

    ingestReports(assignmentId: string, reports: readonly InboxReport[]): string[] {
      return write(() => {
        const has = db.prepare("SELECT 1 FROM entries WHERE assignment_id = ? AND inbox_key = ?");
        const insert = db.prepare(
          `INSERT INTO entries (id, assignment_id, type, kind, content, artifacts, at, turn, seq, inbox_key, ready_at)
           VALUES (?, ?, 'report', ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const session = db
          .prepare("SELECT turn, status, turn_ended_at FROM sessions WHERE assignment_id = ?")
          .get(assignmentId);
        // 질문과 결과는 그 턴이 끝난 때 내놓을 수 있다. 이미 끝난 턴의 것이면 끝난 시각과 받은 시각 가운데 늦은 때다.
        // 닫은 세션(끝냄, 실패, 잃어버림)의 것은 턴과 상관없이 닫은 때와 받은 시각 가운데 늦은 때다.
        const closed = session !== undefined && CLOSED_STATUSES.has(String(session.status));
        const readyAt = (report: InboxReport): string | null => {
          if (report.kind === "progress" || session === undefined) {
            return null;
          }
          const turn = Number(session.turn);
          if (closed) {
            const ended = session.turn_ended_at as string | null;
            return ended !== null && ended > report.receivedAt ? ended : report.receivedAt;
          }
          if (report.turn < turn) {
            return report.receivedAt;
          }
          if (report.turn > turn || session.status === "running") {
            return null;
          }
          const ended = session.turn_ended_at as string | null;
          return ended !== null && ended > report.receivedAt ? ended : report.receivedAt;
        };
        const stored: string[] = [];
        for (const report of reports) {
          if (has.get(assignmentId, report.key) === undefined) {
            insert.run(
              newId(),
              assignmentId,
              report.kind,
              report.content,
              JSON.stringify(report.artifacts),
              report.receivedAt,
              report.turn,
              report.seq,
              report.key,
              readyAt(report),
            );
          }
          stored.push(report.key);
        }
        return stored;
      });
    },

    endTurn(assignmentId: string, turn: number, at: string): void {
      write(() => {
        const changed = db
          .prepare(
            "UPDATE sessions SET status = 'idle', turn_ended_at = ? WHERE assignment_id = ? AND status = 'running' AND turn = ?",
          )
          .run(at, assignmentId, turn);
        if (Number(changed.changes) === 1) {
          fillEnded(assignmentId, turn, at);
        }
      });
    },

    closeSession(assignmentId: string, status: "ended" | "failed" | "lost", at: string): void {
      write(() => {
        const row = db
          .prepare(
            "SELECT turn FROM sessions WHERE assignment_id = ? AND launched = 1 AND status != 'ended'",
          )
          .get(assignmentId);
        if (row === undefined) {
          return;
        }
        db.prepare(
          "UPDATE sessions SET status = ?, turn_ended_at = COALESCE(turn_ended_at, ?) WHERE assignment_id = ?",
        ).run(status, at, assignmentId);
        fillEnded(assignmentId, Number.MAX_SAFE_INTEGER, at);
        if (status === "ended") {
          db.prepare("DELETE FROM pending_instructions WHERE assignment_id = ?").run(assignmentId);
        }
      });
    },

    endUnlaunched(assignmentId: string, at: string, reports: readonly InboxReport[] = []): void {
      write(() => {
        const has = db.prepare("SELECT 1 FROM entries WHERE assignment_id = ? AND inbox_key = ?");
        const insert = db.prepare(
          `INSERT INTO entries (id, assignment_id, type, kind, content, artifacts, at, turn, seq, inbox_key, ready_at, order_no)
           VALUES (?, ?, 'report', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const ordered = [...reports].sort((a, b) => a.turn - b.turn || a.seq - b.seq);
        for (const report of ordered) {
          if (has.get(assignmentId, report.key) !== undefined) {
            continue;
          }
          insert.run(
            newId(),
            assignmentId,
            report.kind,
            report.content,
            JSON.stringify(report.artifacts),
            report.receivedAt,
            report.turn,
            report.seq,
            report.key,
            report.kind === "progress" ? null : at > report.receivedAt ? at : report.receivedAt,
            nextOrder(),
          );
        }
        db.prepare(
          "DELETE FROM pending_instructions WHERE assignment_id = ? AND EXISTS (SELECT 1 FROM sessions WHERE assignment_id = ? AND launched = 0)",
        ).run(assignmentId, assignmentId);
        const kept =
          db.prepare("SELECT 1 FROM entries WHERE assignment_id = ? LIMIT 1").get(assignmentId) !==
          undefined;
        if (kept) {
          // 보관한 보고가 그 시도의 줄을 가리키므로 줄을 지우지 않고 끝냄으로 둔다(띄운 적 없는 채로).
          db.prepare(
            "UPDATE sessions SET status = 'ended', turn_ended_at = COALESCE(turn_ended_at, ?) WHERE assignment_id = ? AND launched = 0",
          ).run(at, assignmentId);
        } else {
          db.prepare("DELETE FROM sessions WHERE assignment_id = ? AND launched = 0").run(
            assignmentId,
          );
        }
        db.prepare(
          "INSERT OR IGNORE INTO ended_assignments (assignment_id, ended_at) VALUES (?, ?)",
        ).run(assignmentId, at);
      });
    },

    isEndedUnlaunched(assignmentId: string): boolean {
      return (
        db.prepare("SELECT 1 FROM ended_assignments WHERE assignment_id = ?").get(assignmentId) !==
        undefined
      );
    },

    hasReportsIn(assignmentId: string, turn: number): boolean {
      return (
        db
          .prepare(
            "SELECT 1 FROM entries WHERE assignment_id = ? AND type = 'report' AND turn = ? LIMIT 1",
          )
          .get(assignmentId, turn) !== undefined
      );
    },

    maxSeq(assignmentId: string, turn: number): number {
      return Number(
        db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS top FROM entries WHERE assignment_id = ? AND type = 'report' AND turn = ?",
          )
          .get(assignmentId, turn)?.top,
      );
    },

    hasOpenFinal(assignmentId: string): boolean {
      return (
        db
          .prepare(
            "SELECT 1 FROM entries WHERE assignment_id = ? AND type = 'report' AND kind IN ('question', 'result') AND acknowledged = 0 LIMIT 1",
          )
          .get(assignmentId) !== undefined
      );
    },

    entryState(assignmentId: string, inboxKey: string): EntryState {
      const row = db
        .prepare("SELECT acknowledged FROM entries WHERE assignment_id = ? AND inbox_key = ?")
        .get(assignmentId, inboxKey);
      if (row === undefined) {
        return "absent";
      }
      return Number(row.acknowledged) === 1 ? "acknowledged" : "open";
    },

    addSignal(record: SignalRecord): string {
      return write(() => {
        const id = newId();
        db.prepare(
          `INSERT INTO entries (id, assignment_id, type, kind, content, at, order_no)
           VALUES (?, ?, 'signal', ?, ?, ?, ?)`,
        ).run(id, record.assignmentId, record.kind, record.detail, record.at, nextOrder());
        return id;
      });
    },

    release(): (Report | Signal)[] {
      return write(() => {
        // 세션마다 아직 차례가 없는 보고를 제출함의 차례(턴, 그 턴 안의 차례)로 줄 세운다. 줄의 앞에서부터 내놓을 수
        // 있는 것만 꺼낸다. 질문이나 결과가 아직 내놓을 수 없으면 그 뒤의 것도 기다린다(한 세션의 순서는 바뀌지 않는다).
        const rows = db
          .prepare(
            `SELECT e.id, e.assignment_id, e.kind, e.at, e.ready_at, s.position
             FROM entries e JOIN sessions s ON s.assignment_id = e.assignment_id
             WHERE e.order_no IS NULL AND e.type = 'report' AND s.launched = 1
             ORDER BY s.position, e.turn, e.seq`,
          )
          .all();
        const lanes: { key: string; id: string }[][] = [];
        let lane: { key: string; id: string }[] = [];
        let laneOf: unknown = null;
        let blocked = false;
        for (const row of rows) {
          if (row.assignment_id !== laneOf) {
            laneOf = row.assignment_id;
            lane = [];
            lanes.push(lane);
            blocked = false;
          }
          // 진행은 받아들인 시각, 질문과 결과는 그 턴이 끝나 내놓을 수 있게 된 시각이다.
          const key = row.kind === "progress" ? str(row, "at") : (row.ready_at as string | null);
          if (blocked || key === null) {
            blocked = true;
            continue;
          }
          lane.push({ key, id: str(row, "id") });
        }
        // 세션들의 줄을 합친다. 매번 줄의 머리 가운데 시각이 이른 것을 꺼내고, 같으면 띄운 차례가 앞선 세션의 것이다
        // (lanes는 띄운 차례다).
        const assign = db.prepare("UPDATE entries SET order_no = ? WHERE id = ?");
        const heads = lanes.map(() => 0);
        for (;;) {
          let pick = -1;
          for (const [index, items] of lanes.entries()) {
            const head = items[heads[index] ?? 0];
            if (head === undefined) {
              continue;
            }
            const best = pick === -1 ? undefined : lanes[pick]?.[heads[pick] ?? 0];
            if (best === undefined || head.key < best.key) {
              pick = index;
            }
          }
          if (pick === -1) {
            break;
          }
          const head = lanes[pick]?.[heads[pick] ?? 0];
          if (head === undefined) {
            break;
          }
          assign.run(nextOrder(), head.id);
          heads[pick] = (heads[pick] ?? 0) + 1;
        }
        const items = collectable();
        const mark = db.prepare("UPDATE entries SET returned = 1 WHERE id = ? AND returned = 0");
        for (const item of items) {
          mark.run(item.id);
        }
        return items;
      });
    },

    collectable,

    acknowledge(ids: readonly string[]): void {
      write(() => {
        const given = db.prepare("SELECT 1 FROM entries WHERE id = ? AND returned = 1");
        const unknown = ids.filter((id) => given.get(id) === undefined);
        if (unknown.length > 0) {
          throw new RuntimeError(
            "invalid_argument",
            `내놓은 적 없는 식별자가 있다: ${unknown.join(", ")}`,
          );
        }
        const mark = db.prepare("UPDATE entries SET acknowledged = 1 WHERE id = ?");
        for (const id of ids) {
          mark.run(id);
        }
      });
    },
  };
}

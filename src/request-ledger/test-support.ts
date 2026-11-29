// 테스트에서만 쓰는 도우미다. 모듈의 공개 계약이 아니다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { LedgerError, type LedgerErrorCode } from "./errors.ts";
import { type AssignmentView, type AssignTaskInput, type Ledger, openLedger } from "./index.ts";
import { MIGRATIONS } from "./migrations.ts";
import type { Actor, Clock, Party } from "./types.ts";

/** 저장소 밖에 임시 폴더를 만들고, 테스트가 끝나면 지운다. */
export function makeTempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "ai-butler-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * 최신 버전의 스키마를 가진, WAL 모드가 아닌 원장 파일을 만든다. 원장을 SQLite로 백업한 복사본이 이런 파일이다.
 * 올릴 것이 없어, 열면 WAL로 바꾸는 일만 남는다.
 */
export function createCurrentFileWithoutWal(path: string): void {
  const raw = new DatabaseSync(path);
  raw.exec(MIGRATIONS.map((migration) => migration.sql).join("\n"));
  raw.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  raw.close();
}

/**
 * 지금 버전의 원장 파일에 든 줄을 예전 버전의 스키마로 만든 새 파일에 옮겨 담는다. 예전 버전에 있던 테이블과
 * 컬럼만 옮기고, 그 뒤에 더한 컬럼의 값은 버린다. 예전 프로그램 없이 예전 버전의 파일을 만드는 데 쓴다.
 * 지금 버전의 쓰기는 새 컬럼에도 쓰므로 예전 스키마에 바로 쓸 수 없다. 옮긴 뒤의 파일은 WAL 모드가 아니다.
 */
export function copyToOldSchema(fromPath: string, toPath: string, version: number): void {
  const raw = new DatabaseSync(toPath);
  try {
    raw.exec(
      MIGRATIONS.slice(0, version)
        .map((migration) => migration.sql)
        .join("\n"),
    );
    raw.exec(`PRAGMA user_version = ${version}`);
    raw.exec("PRAGMA foreign_keys = OFF");
    raw.prepare("ATTACH DATABASE ? AS source").run(fromPath);
    const tables = raw
      .prepare(
        "SELECT name FROM main.sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'",
      )
      .all()
      .map((row) => String(row.name));
    raw.exec("BEGIN");
    for (const table of tables) {
      const sourceColumns = new Set(
        raw
          .prepare("SELECT name FROM pragma_table_info(?, 'source')")
          .all(table)
          .map((row) => String(row.name)),
      );
      const columns = raw
        .prepare("SELECT name FROM pragma_table_info(?, 'main')")
        .all(table)
        .map((row) => String(row.name))
        .filter((column) => sourceColumns.has(column))
        .map((column) => `"${column}"`)
        .join(", ");
      raw.exec(
        `INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM source."${table}" ORDER BY rowid`,
      );
    }
    raw.exec("COMMIT");
    raw.exec("DETACH DATABASE source");
  } finally {
    raw.close();
  }
}

/** 파일이나 폴더의 권한 비트만 돌려준다. */
export function permissionBits(mode: number): number {
  return mode & 0o777;
}

/** concurrency-writer.ts의 hold 모드가 쓰는 요청의 id. 테스트가 이 행이 보이는지를 확인한다. */
export const HELD_REQUEST_ID = "req-held";

/** 테스트가 직접 움직이는 시계. 원장은 쓰기마다 이 시각을 읽는다. */
export type TestClock = {
  readonly now: Clock;
  /** 시각을 옮긴다. `2026-03-02`의 `HH:MM`이다. */
  set(hhmm: string): void;
};

/** 테스트에서 쓰는 날짜의 `HH:MM`을 시간대가 붙은 시각으로 적는다. 밖에서 넘기는 시각에 쓴다. */
export function at(hhmm: string): string {
  return `2026-03-02T${hhmm}:00Z`;
}

/** 같은 시각이 원장에 저장되는 형태. */
export function stored(hhmm: string): string {
  return `2026-03-02T${hhmm}:00.000000Z`;
}

export function testClock(start = "09:00"): TestClock {
  let current = new Date(at(start));
  return {
    now: () => current,
    set(hhmm) {
      current = new Date(at(hhmm));
    },
  };
}

/** 메모리에 원장을 열고, 테스트가 끝나면 닫는다. 식별자는 id-1, id-2, ... 순서로 나온다. */
export function openTestLedger(
  t: TestContext,
  start = "09:00",
): { ledger: Ledger; clock: TestClock } {
  const clock = testClock(start);
  let count = 0;
  const ledger = openLedger({
    path: ":memory:",
    clock: clock.now,
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  });
  t.after(() => ledger.close());
  return { ledger, clock };
}

/**
 * 임시 폴더의 파일에 원장을 열고, 테스트가 끝나면 닫는다.
 * 조회로 나오지 않는 저장된 값(쓰기 순번 등)을 `stored`로 직접 읽어 확인할 때 쓴다.
 */
export function openFileLedger(
  t: TestContext,
  start = "09:00",
): {
  ledger: Ledger;
  clock: TestClock;
  path: string;
  /** 원장을 거치지 않고 파일에서 한 줄을 읽는다. */
  row(sql: string, ...params: string[]): Record<string, unknown>;
} {
  const path = join(makeTempDir(t), "ledger.sqlite");
  const clock = testClock(start);
  let count = 0;
  const ledger = openLedger({
    path,
    clock: clock.now,
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  });
  t.after(() => ledger.close());
  return {
    ledger,
    clock,
    path,
    row(sql, ...params) {
      const raw = new DatabaseSync(path, { readOnly: true });
      try {
        return { ...raw.prepare(sql).get(...params) };
      } finally {
        raw.close();
      }
    },
  };
}

/** 그 코드의 오류로 거부됐는지 본다. `fields`를 주면 오류가 밝힌 값도 같아야 한다. */
export function rejectsWith(
  code: LedgerErrorCode,
  fields?: readonly string[],
): (error: unknown) => boolean {
  return (error) => {
    if (!(error instanceof LedgerError) || error.code !== code) {
      return false;
    }
    if (fields !== undefined) {
      assert.deepEqual([...error.fields].sort(), [...fields].sort());
    }
    return true;
  };
}

export const user: Actor = { kind: "user", via: "web" };
export const userViaSkill: Actor = { kind: "user", via: "skill" };
export const triage: Actor = { kind: "assistant", module: "intake-triage" };
export const verifier: Actor = { kind: "assistant", module: "progress-verification" };
export const connector: Actor = { kind: "assistant", module: "channel-connectors" };

/** 근거로 달 수 있는 판본 참조. */
export type RevisionRef = { readonly kind: "revision"; readonly revisionId: string };

/**
 * 그 원본 시각의 판본을 새 기록으로 더하고, 근거로 달 수 있는 참조를 돌려주는 도우미를 만든다.
 * 판본마다 기록이 다르다. 본문은 `HH:MM의 메시지`다.
 */
export function revisionMaker(ledger: Ledger): (hhmm: string) => RevisionRef {
  let count = 0;
  return (hhmm) => {
    count += 1;
    const { revisionId } = ledger.addRevision(connector, {
      source: "slack",
      sourceId: `msg-${count}`,
      originalAt: at(hhmm),
      body: `${hhmm}의 메시지`,
    });
    return { kind: "revision", revisionId };
  };
}

/** 직접 맡긴 말을 사용자 채널의 기록으로 더하고, 그 판본의 참조를 돌려준다. 어떤 쓰기의 근거로도 달 수 없다. */
export function conversationRevision(ledger: Ledger, hhmm: string): RevisionRef {
  const { revisionId } = ledger.addRevision(user, {
    source: "conversation",
    sourceId: `turn-${hhmm}`,
    originalAt: at(hhmm),
    body: "이 건은 끝난 걸로 해 줘",
  });
  return { kind: "revision", revisionId };
}

/** 맡긴 일을 다루는 모듈. 배정을 만들고 지시를 보내며 보고를 받는다. */
export const coordination: Actor = { kind: "assistant", module: "coordination" };

/** 지어낸 팀원들. 종류는 에이전트이고 출처는 명부(`teammates`)다. */
export const builder: Party = {
  kind: "agent",
  name: "구현 담당",
  source: "teammates",
  externalId: "tm-builder",
};
export const tester: Party = {
  kind: "agent",
  name: "시험 담당",
  source: "teammates",
  externalId: "tm-tester",
};

/** 바로 앞 쓰기의 쓰기 순번. */
export function lastWriteSeq(ledger: Ledger): number {
  const last = ledger.changesSince(0).at(-1);
  assert.ok(last, "변경 이력이 없다");
  return last.writeSeq;
}

/**
 * 요청 조회에 나오는 배정 하나. 지시와 보고, 보고 근거의 내용까지 본다. 배정 조회(`listAssignments`)는 그 내용을
 * 돌려주지 않으므로, 배정 조회로 그 배정이 지금 속한 요청을 찾고 그 요청을 조회한다.
 */
export function assignmentDetail(ledger: Ledger, assignmentId: string): AssignmentView {
  const [summary] = ledger.listAssignments({ assignmentId });
  assert.ok(summary, `배정 ${assignmentId}가 조회되지 않는다`);
  const found = ledger
    .getRequest(summary.requestId)
    .assignments.find((assignment) => assignment.id === assignmentId);
  assert.ok(found, `배정 ${assignmentId}가 요청 조회에 나오지 않는다`);
  return found;
}

/**
 * 맡긴 작업 하나에 배정을 만드는 인자. 판단할 때 본 맡긴 범위와 그 내용의 순번은 그 작업이 지금 따르는 것이다.
 * 맡긴 작업이 아니면 없는 맡긴 범위를 적는다. `overrides`로 항목을 바꾼다.
 */
export function assignmentFor(
  ledger: Ledger,
  requestId: string,
  taskId: string,
  overrides: Partial<AssignTaskInput> = {},
): AssignTaskInput {
  const request = ledger.getRequest(requestId);
  const task = request.tasks.find((candidate) => candidate.id === taskId);
  const delegation = request.delegations.find((candidate) => candidate.id === task?.delegationId);
  return {
    taskId,
    teammate: builder,
    work: "결제 내역 수정",
    expected: "수정한 내역과 시험 결과",
    permits: [{ permitId: "permit-db-write", version: 3, basis: { kind: "grant", id: "grant-1" } }],
    scope: { paths: ["/srv/billing"], tools: ["sql"] },
    execution: { model: "fixture-model", effort: "high" },
    workspace: "/work/billing",
    delegationId: delegation?.id ?? "delegation-none",
    delegationContentSeq: delegation?.contentSeq ?? 0,
    instruction: { content: "3월 결제 내역에서 중복 청구를 찾아 바로잡아 주세요" },
    ...overrides,
  };
}

/**
 * 7단계에서 확인할 사항의 조회에 더한 항목들. 보고, 배정, 대상, 원인 없이 남긴 풀리지 않은 확인할 사항의 값이다.
 * 남긴 모듈과 남긴 쓰기 순번은 그 쓰기를 한 때 적어 둔 값을 넘긴다.
 */
export function plainOpenItem(raisedBy: string, raisedSeq: number) {
  return {
    state: "unresolved",
    raisedBy,
    raisedSeq,
    resolvedSeq: null,
    cause: null,
    reportId: null,
    assignmentId: null,
    checkId: null,
    teammate: null,
    permits: null,
    answerKind: null,
    voidedAt: null,
    voidedSeq: null,
    voidedReason: null,
  } as const;
}

/**
 * 사용자가 요청이나 작업에 방향 변경을 주고, 전달 지시(`relay`)가 가리킬 모습을 돌려준다.
 * 7단계부터 전달 지시는 그때 그 배정에 전달할 것으로 나오는 답이나 방향 변경을 가리켜야 한다.
 */
export function givenDirection(ledger: Ledger, requestId: string, taskId?: string) {
  const { id } = ledger.addDirection(user, {
    requestId,
    ...(taskId === undefined ? {} : { taskId }),
    content: "환불은 하지 않기로 했어요",
  });
  return { kind: "direction", directionId: id } as const;
}

/** 지어낸 주체들. */
export const jiwon: Party = {
  kind: "person",
  name: "김지원",
  source: "slack",
  externalId: "U0000001",
};
export const minsu: Party = { kind: "person", name: "박민수" };
export const csTeam: Party = { kind: "team", name: "CS팀" };
export const me: Party = { kind: "user" };

const writerScript = fileURLToPath(new URL("./concurrency-writer.ts", import.meta.url));

/** 자식 프로세스가 신호를 보내지 않고 멈추면 끝없이 기다리게 되므로, 테스트마다 시간 제한을 둔다. */
export const WORKER_TEST_TIMEOUT_MS = 30_000;

export type FinishedWorker = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type Worker = {
  /** 표준 입력으로 신호 한 줄을 보낸다. */
  send(line: string): void;
  /** 표준 출력에 그 줄이 나올 때까지 기다린다. 그 전에 프로세스가 끝나면 바로 실패한다. */
  waitForLine(line: string): Promise<void>;
  /** 표준 출력에 그렇게 시작하는 줄이 나올 때까지 기다려 그 줄을 돌려준다. */
  waitForLineStartingWith(prefix: string): Promise<string>;
  /** 끝날 때까지 기다려 종료 코드, 신호, 출력을 돌려준다. */
  finished(): Promise<FinishedWorker>;
  kill(signal?: NodeJS.Signals): void;
};

/** concurrency-writer.ts를 별도 프로세스로 띄운다. `home`이 그 프로세스의 AI_BUTLER_HOME이다. */
export function startWorker(args: readonly string[], home: string): Worker {
  const child = spawn(process.execPath, [writerScript, ...args], {
    env: { ...process.env, AI_BUTLER_HOME: home },
  });
  let stdout = "";
  let stderr = "";
  let exit: Pick<FinishedWorker, "code" | "signal"> | undefined;
  // 출력이 더 왔거나 프로세스가 끝났을 때 깨울 것들.
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const waiter of [...waiters]) {
      waiter();
    }
  };
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
    wake();
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  // 이미 끝난 프로세스에 신호를 보내도 테스트가 죽지 않게 한다. 끝난 것은 waitForLine과 finished가 알린다.
  child.stdin.on("error", () => {});
  // close는 출력이 모두 도착한 뒤에 온다. 정상 종료든 신호로 죽었든 한 번 온다.
  const closed = new Promise<void>((resolve) => {
    child.once("close", (code, signal) => {
      exit = { code, signal };
      wake();
      resolve();
    });
  });
  /** 조건에 맞는 줄이 나올 때까지 기다린다. 줄 수신과 프로세스 종료를 함께 기다린다. */
  const waitForLineWhere = async (
    matches: (line: string) => boolean,
    wanted: string,
  ): Promise<string> => {
    for (;;) {
      const found = stdout.split("\n").slice(0, -1).find(matches);
      if (found !== undefined) {
        return found;
      }
      if (exit !== undefined) {
        throw new Error(
          `${wanted}을 찍기 전에 프로세스가 끝났다 (code ${exit.code}, signal ${exit.signal}): ${stderr}`,
        );
      }
      await new Promise<void>((resolve) => {
        const waiter = (): void => {
          waiters.delete(waiter);
          resolve();
        };
        waiters.add(waiter);
      });
    }
  };

  return {
    send(line) {
      child.stdin.write(`${line}\n`);
    },
    async waitForLine(line) {
      await waitForLineWhere((candidate) => candidate === line, `"${line}"`);
    },
    waitForLineStartingWith(prefix) {
      return waitForLineWhere((candidate) => candidate.startsWith(prefix), `"${prefix}…"`);
    },
    async finished() {
      await closed;
      return { code: exit?.code ?? null, signal: exit?.signal ?? null, stdout, stderr };
    },
    kill(signal) {
      child.kill(signal);
    },
  };
}

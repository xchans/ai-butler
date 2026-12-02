// 실패 전수 테스트. 지시를 보내거나 세션을 띄우는 자리마다, 런타임과 보고 도구가 하는 파일 연산과 보관의 쓰기를 세고
// k번째 하나만 한 번 실패하게 한다(k = 1..K). 실패를 거둔 뒤 닫고 다시 열어 오류의 안내(대상이 있는 busy는 그 식별자로
// 다시 보낸다, 받았다고 알리지 않은 것이 있으면 collect하고 알린다)를 따른 뒤, 보관과 제출함이 지켜야 할 것을 모두 본다.
// 한 군데를 덧대는 대신 이 자리의 실패 전체를 닫는 테스트다. 런타임의 주입 지점(runtime.ts의 openRuntimeWith)과 보관을
// 따로 열어 들여다보므로 이 파일에 모았다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { type FakeDriver, fakeDriver, openRuntime, RuntimeError } from "./index.ts";
import { openRuntimeWith, type Runtime } from "./runtime.ts";
import {
  makeHome,
  makeWorkspace,
  sequentialIds,
  startInput,
  storePath,
  unreadyFinals,
} from "./runtime-test-support.ts";

// ── 연산을 세고 k번째를 실패하게 하는 장치 ─────────────────────────────────────────────────────────

/** 지금 세는 중인지, 몇 번째를 실패하게 할지. 세지 않는 동안에는 손대지 않는다. */
const fault = { armed: false, count: 0, failAt: 0, hit: "" };

function tick(what: string): void {
  if (!fault.armed) {
    return;
  }
  fault.count += 1;
  if (fault.count === fault.failAt) {
    fault.hit = what;
    throw Object.assign(new Error(`주입한 실패(${fault.count}번째, ${what})`), { code: "EIO" });
  }
}

const PROMISE_OPS = [
  "open",
  "rename",
  "link",
  "unlink",
  "rm",
  "mkdir",
  "readdir",
  "readFile",
  "stat",
] as const;
const SYNC_OPS = ["mkdirSync", "lstatSync", "chmodSync"] as const;

function install(): void {
  const promises = fsPromises as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const name of PROMISE_OPS) {
    const real = promises[name] as (...args: unknown[]) => Promise<unknown>;
    promises[name] = async (...args: unknown[]) => {
      tick(`${name} ${String(args[0]).split("/").at(-1)}`);
      const result = await real(...args);
      if (name === "open" && fault.armed) {
        // 연 파일에 쓰는 것과 닫는 것도 센다(임시 파일에 쓰고 디스크에 내리기, 잠금 파일을 닫아 풀기). 닫기의 실패는
        // 파일을 닫은 뒤에 알린다(운영체제가 닫기의 오류를 알려도 파일은 닫힌다).
        const handle = result as fsPromises.FileHandle;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          tick(`handle.close ${String(args[0]).split("/").at(-1)}`);
        };
        const writeFile = handle.writeFile.bind(handle);
        const sync = handle.sync.bind(handle);
        handle.writeFile = (async (...rest: Parameters<typeof writeFile>) => {
          tick("handle.writeFile");
          return writeFile(...rest);
        }) as typeof handle.writeFile;
        handle.sync = async () => {
          tick("handle.sync");
          return sync();
        };
      }
      return result;
    };
  }
  const sync = fs as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const name of SYNC_OPS) {
    const real = sync[name] as (...args: unknown[]) => unknown;
    sync[name] = (...args: unknown[]) => {
      tick(`${name} ${String(args[0]).split("/").at(-1)}`);
      return real(...args);
    };
  }
  syncBuiltinESMExports();
  // 보관의 쓰기: 바꾸는 문장과 트랜잭션의 시작과 끝. 되돌리기(ROLLBACK)는 실패하게 하지 않는다.
  const run = StatementSync.prototype.run;
  StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
    if (/^\s*(INSERT|UPDATE|DELETE)/i.test(this.sourceSQL)) {
      tick(`db ${this.sourceSQL.trim().split(/\s+/).slice(0, 3).join(" ")}`);
    }
    return run.apply(this, args as Parameters<typeof run>);
  } as typeof run;
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (/^\s*(BEGIN|COMMIT)/i.test(sql)) {
      tick(`db ${sql.trim()}`);
    }
    return exec.call(this, sql);
  };
}

install();

// ── 한 번의 실행 ──────────────────────────────────────────────────────────────────────────────

/**
 * 가(쉬는 세션에 보내기), 가-새(보고가 한 번도 없던 세션에 보내기), 나(보내는 동안 보고 도구가 새 턴에 진행이나 질문을
 * 받아들인다. 앞 턴의 결과는 받고 알려 둔다), 나-남은(앞 턴의 진행이 파일에만 남은 채 보내고, 보내는 동안 새 턴에 진행을
 * 받아들인다), 다(앞 턴의 질문을 보관에 옮겼지만 아직 돌려주지 않은 채 보내기), 라(띄우기)
 */
type Scenario =
  | "idle"
  | "freshSend"
  | "progressDuringSend"
  | "questionDuringSend"
  | "leftProgressDuringSend"
  | "openQuestion"
  | "start";

const DURING_SEND: Partial<Record<Scenario, readonly ["progress" | "question", string]>> = {
  progressDuringSend: ["progress", "새 턴의 진행"],
  questionDuringSend: ["question", "새 턴의 질문"],
  leftProgressDuringSend: ["progress", "새 턴의 진행"],
};
/** 처음 한 번의 구동기 호출이 어떻게 끝나는지 */
type Outcome = "success" | "unreachable" | "version_mismatch" | "lost_before" | "lost_after";

const OUTCOMES: readonly Outcome[] = [
  "success",
  "unreachable",
  "version_mismatch",
  "lost_before",
  "lost_after",
];

type RunResult = { readonly ops: number; readonly hit: string; readonly problems: string[] };

function codeOf(error: unknown): string {
  return (error as { code?: string }).code ?? String(error);
}

/** 처음 한 번의 호출만 `outcome`대로 끝나게 감싼다. 세는 동안에만 그렇게 한다. */
function shape<I>(call: (input: I) => Promise<unknown>, outcome: Outcome) {
  let used = false;
  return async (input: I) => {
    if (used || !fault.armed) {
      return call(input);
    }
    used = true;
    switch (outcome) {
      case "success":
        return call(input);
      case "unreachable":
        throw new RuntimeError("unreachable", "지어낸 닿지 못함");
      case "version_mismatch":
        throw new RuntimeError("version_mismatch", "지어낸 버전 다름");
      case "lost_before":
        throw new RuntimeError("unknown_outcome", "지어낸 응답 잃음(닿기 전)");
      case "lost_after":
        await call(input);
        throw new RuntimeError("unknown_outcome", "지어낸 응답 잃음(닿은 뒤)");
    }
  };
}

async function runOnce(scenario: Scenario, outcome: Outcome, failAt: number): Promise<RunResult> {
  const { home, cleanup } = makeHome();
  const driver: FakeDriver = fakeDriver();
  const newId = sequentialIds("entry");
  const problems: string[] = [];
  /** 보고 도구가 받았다고 답한 보고의 내용, 받지 않았거나 답하지 못한 것의 내용 */
  const accepted = new Set<string>();
  const unanswered = new Set<string>();
  /** collect에 나온 보고의 내용(나온 차례대로, 겹치면 두 번) */
  const collected: string[] = [];
  let reported = false;

  async function report(kind: "progress" | "question" | "result", content: string): Promise<void> {
    try {
      const answer = await driver.report("a", { kind, content });
      (answer.accepted ? accepted : unanswered).add(content);
    } catch {
      unanswered.add(content);
    }
  }

  let runtime: Runtime = openRuntimeWith(
    { driver, home, newId },
    {
      afterNextTurn: async () => {
        const during = DURING_SEND[scenario];
        if (during !== undefined && fault.armed && !reported) {
          reported = true;
          await report(...during);
        }
      },
    },
  );
  const inboxRoot = join(home, "agent-runtime", "inbox");
  const input = startInput("a", makeWorkspace(home, "ws"));
  const send = () =>
    runtime.send({ assignmentId: "a", instruction: { id: "two", text: "둘째 지시" } });
  const act = scenario === "start" ? () => runtime.start(input) : send;

  async function collectAll(): Promise<void> {
    const items = await runtime.collect();
    for (const item of items) {
      if ("content" in item) {
        collected.push(item.content);
      }
    }
    if (items.length > 0) {
      await runtime.acknowledge(items.map((item) => item.id));
    }
  }

  function inboxTurn(dir: string): number | null {
    try {
      return (JSON.parse(fs.readFileSync(join(dir, "turn.json"), "utf8")) as { turn: number }).turn;
    } catch {
      return null;
    }
  }

  /** 보관과 제출함이 언제나 지켜야 할 것(4, 5, 6, 7) */
  function invariants(when: string): void {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT assignment_id, inbox, turn, launched FROM sessions")
        .all() as { assignment_id: string; inbox: string; turn: number; launched: number }[];
      for (const final of unreadyFinals(home)) {
        problems.push(`${when}: 끝난 턴(${final.turn})의 ${final.kind}에 내놓을 때가 비었다`);
      }
      for (const row of rows) {
        const pending = db
          .prepare("SELECT turn FROM pending_instructions WHERE assignment_id = ?")
          .get(row.assignment_id);
        const turn = inboxTurn(join(inboxRoot, row.inbox));
        // 맞추기의 표 3번째 줄(시도 있음, T = N)은 맞춘 뒤에 남지 않는다.
        if (
          pending !== undefined &&
          row.launched === 1 &&
          turn !== null &&
          turn < Number(pending.turn)
        ) {
          problems.push(`${when}: 시도(턴 ${pending.turn})가 남았는데 제출함은 턴 ${turn}이다`);
        }
        if (pending === undefined && row.launched === 1 && turn !== row.turn) {
          problems.push(
            `${when}: 시도가 없는데 제출함의 턴(${turn})이 보관의 턴(${row.turn})과 다르다`,
          );
        }
      }
      const doubled = db
        .prepare(
          "SELECT turn, COUNT(*) AS n FROM entries WHERE type = 'report' AND kind != 'progress' GROUP BY assignment_id, turn HAVING n > 1",
        )
        .all();
      if (doubled.length > 0) {
        problems.push(`${when}: 한 턴에 질문·결과가 둘이다 ${JSON.stringify(doubled)}`);
      }
      const owned = new Set(rows.map((row) => row.inbox));
      const names = fs.existsSync(inboxRoot) ? fs.readdirSync(inboxRoot) : [];
      const orphans = names.filter((name) => !owned.has(name));
      if (orphans.length > 0) {
        problems.push(`${when}: 임자 없는 제출함 ${orphans.length}개`);
      }
    } finally {
      db.close();
    }
  }

  /**
   * 다 거둔 뒤에 본다. 세션의 턴마다 그 턴에 전해진 지시나 받아들인 보고가 있어야 한다. 지시 없이 끝난 턴은 받아들인
   * 보고가 있을 때만 적는다(차례 파일의 예약만으로는 적지 않는다).
   */
  function phantomTurns(when: string): void {
    const dir = driver.launches[0]?.inbox;
    const names = dir !== undefined && fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const inFiles = (turn: number) => {
      const pad = String(turn).padStart(8, "0");
      return names.some(
        (name) => name.startsWith(`report-${pad}-`) || name === `final-${pad}.json`,
      );
    };
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      const empty = db
        .prepare(
          `WITH RECURSIVE turns(assignment_id, turn) AS (
             SELECT assignment_id, 1 FROM sessions WHERE launched = 1
             UNION ALL
             SELECT t.assignment_id, t.turn + 1 FROM turns t JOIN sessions s ON s.assignment_id = t.assignment_id
             WHERE t.turn < s.turn)
           SELECT t.turn FROM turns t
           WHERE NOT EXISTS (SELECT 1 FROM instructions i WHERE i.assignment_id = t.assignment_id AND i.turn = t.turn)
           AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.assignment_id = t.assignment_id AND e.turn = t.turn)`,
        )
        .all()
        .filter((row) => !inFiles(Number(row.turn)));
      if (empty.length > 0) {
        problems.push(`${when}: 지시도 받아들인 보고도 없는 턴이 있다 ${JSON.stringify(empty)}`);
      }
    } finally {
      db.close();
    }
  }

  /** 세션 a의 제출함 파일(이름과 내용). 임시 파일은 이름을 접는다 */
  function inboxListing(): string[][] {
    const dir = driver.launches[0]?.inbox;
    if (dir === undefined || !fs.existsSync(dir)) {
      return [];
    }
    return fs
      .readdirSync(dir)
      .sort()
      .map((name) => [
        name.startsWith(".tmp-") ? ".tmp-*" : name,
        fs.readFileSync(join(dir, name), "utf8"),
      ]);
  }

  /** 보관이 적은 세션 a의 턴(없으면 0)과 전하는 중인 시도가 있는지, 알리지 않은 질문·결과가 있는지 */
  function readStore<T>(sql: string, pick: (row: Record<string, unknown> | undefined) => T): T {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      return pick(db.prepare(sql).get() as Record<string, unknown> | undefined);
    } finally {
      db.close();
    }
  }
  /** 보관에 옮긴 세션 a의 보고 파일 이름 */
  function storedKeys(): Set<string> {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      const rows = db
        .prepare(
          "SELECT inbox_key FROM entries WHERE assignment_id = 'a' AND inbox_key IS NOT NULL",
        )
        .all() as { inbox_key: string }[];
      return new Set(rows.map((row) => row.inbox_key));
    } finally {
      db.close();
    }
  }
  const storeTurn = () =>
    readStore("SELECT turn FROM sessions WHERE assignment_id = 'a'", (row) =>
      Number(row?.turn ?? 0),
    );
  const pendingNow = () =>
    readStore(
      "SELECT 1 AS one FROM pending_instructions WHERE assignment_id = 'a'",
      (row) => row !== undefined,
    );
  /** 받았다고 알리지 않은 질문·결과가 보관에 있거나, 보관에 옮기지 않은 질문·결과 파일이 제출함에 있다 */
  const openFinalNow = () =>
    readStore(
      "SELECT 1 AS one FROM entries WHERE assignment_id = 'a' AND type = 'report' AND kind != 'progress' AND acknowledged = 0",
      (row) => row !== undefined,
    ) ||
    inboxListing().some(([name]) => /^report-\d+-\d+-(question|result)\.json$/.test(name ?? ""));

  /** 지시가 전해졌을 때 그보다 앞 턴의 질문이나 결과가 받았다고 알리지 않은 채 남아 있으면 안 된다(막는 판정을 건너뜀) */
  function unblockedDelivery(): void {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      const open = db
        .prepare(
          `SELECT e.turn, e.content FROM entries e JOIN instructions i ON i.assignment_id = e.assignment_id
           WHERE i.instruction_id = 'two' AND e.type = 'report' AND e.kind != 'progress'
           AND e.acknowledged = 0 AND e.turn < i.turn`,
        )
        .all();
      if (open.length > 0) {
        problems.push(
          `앞 턴의 질문·결과를 알리지 않았는데 지시가 전해졌다 ${JSON.stringify(open)}`,
        );
      }
    } finally {
      db.close();
    }
  }

  /** 제출함의 지금 턴에 질문이나 결과가 이미 있으면 새 질문은 받지 않아야 한다(6) */
  async function secondFinalRefused(when: string): Promise<void> {
    const dir = driver.launches[0]?.inbox;
    if (dir === undefined || !fs.existsSync(dir)) {
      return;
    }
    const turn = inboxTurn(dir);
    if (turn === null) {
      return;
    }
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    let stored: unknown;
    try {
      stored = db
        .prepare(
          "SELECT 1 FROM entries WHERE type = 'report' AND kind != 'progress' AND turn = ? LIMIT 1",
        )
        .get(turn);
    } finally {
      db.close();
    }
    const pad = String(turn).padStart(8, "0");
    const inFiles = fs
      .readdirSync(dir)
      .some(
        (name) =>
          name === `final-${pad}.json` ||
          new RegExp(`^report-${pad}-\\d+-(question|result)\\.json$`).test(name),
      );
    if (stored === undefined && !inFiles) {
      return;
    }
    const content = `${when}의 두 번째 질문`;
    const answer = await driver.report("a", { kind: "question", content });
    if (answer.accepted) {
      accepted.add(content);
      problems.push(`${when}: 턴 ${turn}에 질문·결과가 있는데 두 번째 질문을 받았다`);
    } else {
      unanswered.add(content);
    }
  }

  try {
    // 준비: 열 때의 맞추기를 마친다. 보내는 자리는 세션을 띄우고 첫 턴을 끝내 둔다.
    await runtime.sessions();
    if (scenario === "freshSend") {
      await runtime.start(input);
      driver.finishMain("a");
      await runtime.sessions();
    } else if (scenario === "leftProgressDuringSend") {
      // 앞 턴의 진행은 거두지 않고 파일로 남긴다. 되돌린 뒤 그 파일을 치워도 그 턴에 다시 받는 보고가 키를 겹쳐 쓰지
      // 않는지 본다.
      await runtime.start(input);
      await report("progress", "앞 턴의 진행");
      driver.finishMain("a");
      await runtime.sessions();
    } else if (scenario !== "start") {
      // 앞 턴의 진행은 보관에 옮기고 파일을 치워 둔다(그 턴에 다시 받는 보고가 키를 겹쳐 쓰지 않는지 보려고).
      await runtime.start(input);
      await report("progress", "앞 턴의 진행");
      if (scenario === "openQuestion") {
        await report("question", "앞 턴의 질문");
      }
      if (DURING_SEND[scenario] !== undefined) {
        // 앞 턴에 결과를 받고 알려 둔다. 지시를 전하지 못해 앞 턴으로 돌아가면 그 턴에는 더 받지 않아야 한다.
        await report("result", "앞 턴의 결과");
      }
      await collectAll();
      driver.finishMain("a");
      await runtime.sessions();
      if (DURING_SEND[scenario] !== undefined) {
        await collectAll();
      }
    }
    const realDeliver = driver.deliver.bind(driver);
    const realLaunch = driver.launch.bind(driver);
    if (scenario === "start") {
      driver.launch = shape(realLaunch, outcome) as typeof driver.launch;
    } else {
      driver.deliver = shape(realDeliver, outcome) as typeof driver.deliver;
    }

    // 부르기 전: 제출함의 파일, 보관의 턴, 다음 지시를 막는 질문·결과가 있는지, 구동기가 받은 수.
    const sending = scenario !== "start";
    const inboxBefore = sending ? inboxListing() : [];
    const turnBefore = storeTurn();
    const blockedAtCall = sending && openFinalNow();
    const deliveriesBefore = driver.deliveries.length;
    const reportsBefore = accepted.size + unanswered.size;

    // 세는 구간: 보내기(또는 띄우기) 한 번.
    fault.count = 0;
    fault.failAt = failAt;
    fault.hit = "";
    fault.armed = true;
    let firstResult = "ok";
    try {
      await act();
    } catch (error) {
      // 어떤 오류든 받아들인다. 안내는 다시 연 뒤에 따른다.
      firstResult = codeOf(error);
    } finally {
      fault.armed = false;
    }
    const ops = fault.count;
    const hit = fault.hit;
    // 8: 무엇이든 collect·acknowledge하기 전에 본다. 부를 때 앞 턴의 질문·결과가 받았다고 알리지 않은 채 있었으면(보관에
    // 옮겼지만 아직 돌려주지 않은 것 포함) 그 호출로 지시가 전해지면 안 된다.
    const deliveredInWindow = driver.deliveries.length - deliveriesBefore;
    if (blockedAtCall && (firstResult === "ok" || deliveredInWindow > 0)) {
      problems.push(
        `부를 때 알리지 않은 질문·결과가 있었는데 첫 호출이 ${firstResult}이고 구동기가 ${deliveredInWindow}번 받았다`,
      );
    }

    // 실패를 거둔 뒤 닫기 전에 한 번 거둔다(제출함이 앞서 있는 채로 보고를 보관에 옮기게).
    try {
      await collectAll();
    } catch (error) {
      problems.push(`실패 뒤의 collect가 실패했다: ${codeOf(error)}`);
    }
    // 닫았다가 다시 연다.
    await runtime.close();
    runtime = openRuntime({ driver, home, newId });
    await runtime.sessions();
    invariants("다시 연 뒤");
    phantomTurns("다시 연 뒤");
    // 받아들인 것도 예약한 것도 없이 끝난 실패한 send(시도 없음, 보관의 턴 그대로) 뒤에는 제출함이 부르기 전과 같다.
    // 부르기 전에 있던 보고 파일 가운데 실패 뒤의 collect가 보관에 옮겨 치운 것은 send가 바꾼 것이 아니므로 빼고 본다.
    if (
      sending &&
      firstResult !== "ok" &&
      accepted.size + unanswered.size === reportsBefore &&
      !pendingNow() &&
      storeTurn() === turnBefore
    ) {
      const after = inboxListing();
      const moved = storedKeys();
      const expected = inboxBefore.filter(([name]) => !moved.has(name ?? ""));
      if (JSON.stringify(after) !== JSON.stringify(expected)) {
        problems.push(
          `실패한 send 뒤 제출함이 부르기 전과 다르다: ${JSON.stringify(expected.map(([name]) => name))} → ${JSON.stringify(after.map(([name]) => name))}`,
        );
      }
    }
    await secondFinalRefused("다시 연 뒤");
    // 늦게 온 보고. 받아들여지면 어느 턴의 것이든 한 번 나와야 하고, 앞 턴의 질문이면 다음 지시를 막아야 한다.
    if (driver.launches.length > 0) {
      await report("progress", "늦은 진행");
      await report("question", "늦은 질문");
    }

    // 안내를 따른다.
    let done = false;
    for (let round = 0; round < 6 && !done; round += 1) {
      try {
        await act();
        done = true;
        if (scenario !== "start") {
          unblockedDelivery();
        }
      } catch (error) {
        if (codeOf(error) !== "busy") {
          problems.push(`안내를 따를 수 없는 오류: ${codeOf(error)} ${(error as Error).message}`);
          break;
        }
        const target = (error as RuntimeError).target;
        if (target !== null && target !== "two" && target !== input.instruction.id) {
          problems.push(`busy의 대상이 보낸 적 없는 지시다: ${target}`);
          break;
        }
        if (target === null) {
          await collectAll();
        }
      }
    }
    if (!done) {
      problems.push("안내를 따라도 끝내 전하지 못했다");
    }

    // 턴을 끝내고 남은 것을 모두 거둔다.
    driver.finishMain("a");
    await runtime.sessions();
    await collectAll();
    invariants("끝에");
    phantomTurns("끝에");

    // 1: 받았다고 답한 보고는 collect에 꼭 한 번, 답하지 않은 것은 나오지 않는다.
    for (const content of accepted) {
      const times = collected.filter((item) => item === content).length;
      if (times !== 1) {
        problems.push(`받았다고 답한 "${content}"가 collect에 ${times}번 나왔다`);
      }
    }
    for (const content of collected) {
      if (!accepted.has(content)) {
        problems.push(`받았다고 답하지 않은 "${content}"가 collect에 나왔다`);
      }
    }
    // 2, 3: 한 배정에 띄운 세션은 하나, 지시는 두 번 전해지지 않고, 안내를 따르면 끝내 전해진다.
    const sessions = await runtime.sessions();
    const session = sessions.find((item) => item.assignmentId === "a");
    const fake = [
      ...driver.launches.slice(0, 1).map((launch) => launch.instruction.id),
      ...driver.deliveries.map((delivery) => delivery.instructionId),
    ];
    const expected = scenario === "start" ? [input.instruction.id] : [input.instruction.id, "two"];
    if (session === undefined) {
      problems.push("세션이 띄운 것으로 나오지 않는다");
    } else if (JSON.stringify(session.instructionIds) !== JSON.stringify(expected)) {
      problems.push(`보관의 지시가 ${JSON.stringify(session.instructionIds)}다`);
    }
    if (JSON.stringify(fake) !== JSON.stringify(expected)) {
      problems.push(`실행 도구가 받은 지시가 ${JSON.stringify(fake)}다`);
    }
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      const refs = db.prepare("SELECT session_ref FROM sessions").all();
      if (JSON.stringify(refs) !== JSON.stringify([{ session_ref: "fake-session-1" }])) {
        problems.push(`띄운 세션이 ${JSON.stringify(refs)}다`);
      }
    } finally {
      db.close();
    }
    return { ops, hit, problems };
  } finally {
    fault.armed = false;
    await runtime.close().catch(() => {});
    cleanup();
  }
}

/** 한 자리의 모든 결과와 모든 k를 돈다. 고장 없는 실행이 깨끗한지도 본다. */
async function sweep(
  scenario: Scenario,
  diagnostic: (message: string) => void,
): Promise<{ failures: string[]; sizes: string[] }> {
  const failures: string[] = [];
  const sizes: string[] = [];
  for (const outcome of OUTCOMES) {
    const clean = await runOnce(scenario, outcome, 0);
    for (const problem of clean.problems) {
      failures.push(`${outcome} 고장 없음: ${problem}`);
    }
    const total = clean.ops;
    sizes.push(`${outcome} K=${total}`);
    for (let k = 1; k <= total; k += 1) {
      const result = await runOnce(scenario, outcome, k);
      if (result.hit === "") {
        failures.push(`${outcome} k=${k}: 실패를 넣지 못했다(연산이 ${result.ops}개)`);
      }
      for (const problem of result.problems) {
        failures.push(`${outcome} k=${k} [${result.hit}]: ${problem}`);
      }
    }
  }
  diagnostic(`${scenario}: ${sizes.join(", ")}`);
  return { failures, sizes };
}

const SWEEP_TIMEOUT = 600_000;

/** 한 자리를 돌고 어긋난 것을 진단으로 남긴 뒤, 어긋난 것이 없는지 본다. */
async function checkSweep(t: TestContext, scenario: Scenario): Promise<void> {
  const { failures } = await sweep(scenario, (message) => t.diagnostic(message));
  for (const failure of failures.slice(0, 40)) {
    t.diagnostic(failure);
  }
  assert.deepEqual(failures, []);
}

test("AR5, AR6, AR7, AR8 쉬는 세션에 보내는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 지시가 한 번 전해지며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "idle");
});

test("AR5, AR6, AR7, AR8 보고가 한 번도 없던 세션에 보내는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 지시가 한 번 전해지고, 받아들인 보고 없이 실패한 send 뒤에는 제출함이 부르기 전과 같다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "freshSend");
});

test("AR5, AR6, AR7, AR8 보내는 동안 보고 도구가 새 턴에 진행을 받아들이는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 지시가 한 번 전해지며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "progressDuringSend");
});

test("AR5, AR6, AR7, AR8 보내는 동안 보고 도구가 새 턴에 질문을 받아들이는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 지시가 한 번 전해지며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "questionDuringSend");
});

test("AR5, AR6, AR7, AR8 앞 턴의 진행이 파일에만 남은 채 보내고 그동안 보고 도구가 새 턴에 진행을 받아들이는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 지시가 한 번 전해지며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "leftProgressDuringSend");
});

test("AR5, AR6, AR7, AR8 앞 턴의 질문을 받았다고 알리지 않은 채 보내는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 지시가 한 번 전해지며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "openQuestion");
});

test("AR1, AR6, AR7 세션을 띄우는 자리에서 파일 연산과 보관의 쓰기 하나가 한 번 실패해도, 다시 열고 안내를 따르면 받은 보고가 한 번씩 나오고 세션이 하나 뜨며 보관과 제출함이 맞는다", {
  timeout: SWEEP_TIMEOUT,
}, async (t) => {
  await checkSweep(t, "start");
});

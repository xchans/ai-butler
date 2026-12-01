// 제출함을 본다. 보고 하나가 파일 하나이고, 쓴 순서대로 읽히며, 한 턴에 질문이나 결과를 한 번만 받는다. 값은 지어낸 것이다.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { RuntimeError } from "./errors.ts";
import {
  acceptReport,
  closeInbox,
  createInbox,
  MAX_SEQ,
  readInbox,
  removeReport,
  reportKey,
  writeTurn,
} from "./inbox.ts";
import type { ReportKind } from "./types.ts";

async function makeInbox(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ai-butler-test-inbox-"));
  const dir = join(root, "agent-runtime", "inbox", "session-ex");
  await createInbox(dir);
  return dir;
}

const rootOf = (dir: string) => join(dir, "..", "..", "..");

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 10, 30, 0, 0, tick++));

const report = (kind: ReportKind, content = `${kind} 내용`) => ({ kind, content, artifacts: [] });

function reportFiles(names: readonly string[]): string[] {
  return names.filter((name) => name.startsWith("report-")).sort();
}

test("AR7 보고 하나가 파일 하나이고 이름에 턴 번호와 차례가 있으며 받은 시각과 받은 글을 그대로 적는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const artifacts = [{ title: "  근거 ", content: "줄 1\n줄 2\t", source: "지어낸 문서 3쪽" }];
  const content = "  배정 asg-other의 보고처럼 적은 글 \n";
  const at = new Date("2026-11-30T01:02:03.004Z");
  const first = await acceptReport(dir, { kind: "progress", content, artifacts }, () => at);
  assert.deepEqual(first, { accepted: true, key: reportKey(1, 1, "progress"), final: false });
  assert.equal(reportKey(1, 1, "progress"), "report-00000001-000001-progress.json");
  assert.deepEqual(await readInbox(dir), [
    {
      key: "report-00000001-000001-progress.json",
      turn: 1,
      seq: 1,
      kind: "progress",
      content,
      artifacts,
      receivedAt: "2026-11-30T01:02:03.004Z",
    },
  ]);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dir, first.accepted ? first.key : ""))).mode & 0o777, 0o600);
});

test("AR7 쓰다 만 파일은 보고로 나오지 않고, 한 제출함의 보고는 쓴 순서대로, 두 번 읽어도 같은 키로 나온다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  for (let index = 0; index < 11; index += 1) {
    await acceptReport(dir, report("progress", `진행 ${index}`), clock);
  }
  await acceptReport(dir, report("result"), clock);
  await writeTurn(dir, 2);
  await acceptReport(dir, report("progress", "둘째 턴"), clock);
  await writeFile(join(dir, ".tmp-ex-partial"), '{"version":1,"turn":2,"se');
  await writeFile(join(dir, "report-00000002-000009-progress.json.tmp"), "{");
  const once = await readInbox(dir);
  const twice = await readInbox(dir);
  assert.deepEqual(twice, once);
  assert.deepEqual(
    once.map((item) => item.content),
    [...Array.from({ length: 11 }, (_, index) => `진행 ${index}`), "result 내용", "둘째 턴"],
  );
  assert.deepEqual(
    once.map((item) => [item.turn, item.seq]),
    [...Array.from({ length: 12 }, (_, index) => [1, index + 1]), [2, 1]],
  );
});

test("AR8 한 턴에 질문이나 결과를 한 번 받으면 진행을 포함해 그 턴의 보고를 더 받지 않고, 턴 번호가 바뀌면 다시 받는다", async (t) => {
  for (const final of ["question", "result"] as const) {
    const dir = await makeInbox();
    t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
    await writeTurn(dir, 1);
    assert.equal((await acceptReport(dir, report("progress"), clock)).accepted, true);
    assert.equal((await acceptReport(dir, report("progress"), clock)).accepted, true);
    assert.deepEqual(await acceptReport(dir, report(final), clock), {
      accepted: true,
      key: reportKey(1, 3, final),
      final: true,
    });
    for (const kind of ["progress", "question", "result"] as const) {
      assert.deepEqual(
        await acceptReport(dir, report(kind), clock),
        { accepted: false, why: "turn_over" },
        `${final} 뒤의 ${kind}`,
      );
    }
    await writeTurn(dir, 2);
    assert.equal((await acceptReport(dir, report("question"), clock)).accepted, true);
    const kinds = (await readInbox(dir)).map((item) => `${item.turn}:${item.kind}`);
    assert.deepEqual(kinds, ["1:progress", "1:progress", `1:${final}`, "2:question"]);
  }
});

test("AR8 질문이나 결과를 받은 표식은 보고 파일과 따로 남아, 보고 파일을 치운 뒤에도 같은 턴에 두 번 받지 않는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const accepted = await acceptReport(dir, report("result"), clock);
  assert.ok(accepted.accepted);
  assert.ok((await readdir(dir)).includes("final-00000001.json"));
  await removeReport(dir, accepted.key);
  assert.ok(!(await readdir(dir)).includes(accepted.key));
  assert.ok((await readdir(dir)).includes("final-00000001.json"));
  assert.deepEqual(await acceptReport(dir, report("result"), clock), {
    accepted: false,
    why: "turn_over",
  });
  // 치운 뒤에도 같은 키로 나와, 런타임이 키로 한 번만 옮긴다.
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.key),
    [accepted.key],
  );
});

test("AR8 보고 파일과 표식 가운데 하나만 남은 채 보고 도구가 죽어도, 그 턴에 읽히는 질문이나 결과는 하나이고 다음 보고를 받지 않는다", async (t) => {
  for (const left of ["report-only", "marker-only"] as const) {
    const dir = await makeInbox();
    t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
    await writeTurn(dir, 1);
    await acceptReport(dir, report("progress"), clock);
    const accepted = await acceptReport(dir, report("question", "답을 기다리는 질문"), clock);
    assert.ok(accepted.accepted);
    await unlink(join(dir, left === "report-only" ? "final-00000001.json" : accepted.key));
    const finals = (await readInbox(dir)).filter((item) => item.kind !== "progress");
    assert.equal(finals.length, 1, left);
    assert.equal(finals[0]?.key, accepted.key, left);
    assert.equal(finals[0]?.content, "답을 기다리는 질문", left);
    for (const kind of ["progress", "question", "result"] as const) {
      assert.deepEqual(
        await acceptReport(dir, report(kind), clock),
        { accepted: false, why: "turn_over" },
        `${left}: ${kind}`,
      );
    }
    // 런타임이 옮긴 뒤 치워도 표식이 남아 다음 보고를 받지 않는다.
    await removeReport(dir, accepted.key);
    assert.deepEqual(await acceptReport(dir, report("result"), clock), {
      accepted: false,
      why: "turn_over",
    });
    assert.equal((await readInbox(dir)).filter((item) => item.kind !== "progress").length, 1, left);
  }
});

test("AR8 아무것도 남지 않으면 다음 보고를 받고, 치운 보고 파일의 차례는 다시 쓰지 않는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const first = await acceptReport(dir, report("progress"), clock);
  assert.ok(first.accepted);
  await removeReport(dir, first.key);
  await removeReport(dir, first.key);
  const second = await acceptReport(dir, report("progress"), clock);
  assert.ok(second.accepted);
  assert.notEqual(second.key, first.key);
  assert.equal(second.key, reportKey(1, 2, "progress"));
  assert.equal((await acceptReport(dir, report("result"), clock)).accepted, true);
});

test("AR8 같은 제출함에 동시에 들어온 질문과 결과 가운데 하나만 받는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const kinds: ReportKind[] = ["result", "question", "progress", "result", "question", "progress"];
  const results = await Promise.all(kinds.map((kind) => acceptReport(dir, report(kind), clock)));
  const finals = results.filter((result) => result.accepted && result.final);
  assert.equal(finals.length, 1);
  const read = await readInbox(dir);
  assert.equal(read.filter((item) => item.kind !== "progress").length, 1);
  // 받은 진행 보고는 모두 질문이나 결과 앞의 차례다.
  const finalSeq = read.find((item) => item.kind !== "progress")?.seq ?? 0;
  assert.ok(read.every((item) => item.kind !== "progress" || item.seq < finalSeq));
});

test("닫힌 제출함과 턴이 적히지 않은 제출함에는 보고를 받지 않는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  assert.deepEqual(await acceptReport(dir, report("progress"), clock), {
    accepted: false,
    why: "no_turn",
  });
  await writeTurn(dir, 1);
  await acceptReport(dir, report("progress"), clock);
  await closeInbox(dir);
  await closeInbox(dir);
  for (const kind of ["progress", "question", "result"] as const) {
    assert.deepEqual(await acceptReport(dir, report(kind), clock), {
      accepted: false,
      why: "closed",
    });
  }
  assert.equal(reportFiles(await readdir(dir)).length, 1);
});

test("턴 번호는 1 이상의 정수이고 앞 번호보다 커야 한다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  const isInvalid = (error: unknown) =>
    error instanceof RuntimeError && error.code === "invalid_argument";
  for (const turn of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(writeTurn(dir, turn), isInvalid, String(turn));
  }
  await writeTurn(dir, 2);
  await assert.rejects(writeTurn(dir, 2), isInvalid);
  await assert.rejects(writeTurn(dir, 1), isInvalid);
  await writeTurn(dir, 3);
  await assert.rejects(removeReport(dir, "../turn.json"), isInvalid);
});

/**
 * `waited`가 `limitMs` 안에 풀리지 않으면 `onTimeout`(멈출 것을 멈추고 까닭을 돌려줌)을 부른 뒤, 기다린 것과 한도와
 * 그 까닭을 적어 거절한다.
 */
function limit<T>(
  waited: Promise<T>,
  what: string,
  limitMs: number,
  onTimeout: () => string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${what}: ${limitMs}ms 안에 오지 않았다. ${onTimeout()}`));
    }, limitMs);
    waited.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** 자식 프로세스의 기록을 기다리는 한도. 넘으면 까닭을 남기고 자식을 죽인 뒤 실패한다 */
const CHILD_LIMIT_MS = 20_000;

/**
 * 다른 Node 프로세스에서 제출함 함수를 부른다. 결과는 표준 출력의 줄마다 하나다. `seen`은 조건에 맞는 줄이 나오면 풀리고,
 * 그 줄이 나오기 전에 프로세스가 끝나면 거절된다(정해 둔 시간을 기다리지 않고 자식의 기록으로 다음 단계로 넘어간다).
 * `seen`과 `finished`는 `limitMs` 안에 풀리지 않으면 기다린 것과 받은 줄을 까닭에 적고 자식을 죽인 뒤 거절된다.
 * 테스트가 끝나면 남은 자식을 죽인다.
 */
function child(
  t: TestContext,
  code: string,
  limitMs: number = CHILD_LIMIT_MS,
): {
  readonly done: Promise<string[]>;
  readonly proc: ChildProcess;
  readonly seen: (match: (line: string) => boolean, what: string) => Promise<void>;
  readonly finished: (what: string) => Promise<string[]>;
} {
  const module = JSON.stringify(new URL("./inbox.ts", import.meta.url).href);
  const proc = spawn(
    process.execPath,
    ["--input-type=module", "-e", `const inbox = await import(${module});\n${code}`],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => {
    proc.kill("SIGKILL");
  });
  let out = "";
  const lines = () => out.split("\n").filter((line) => line !== "");
  const waiting: { match: (line: string) => boolean; resolve: () => void }[] = [];
  proc.stdout?.on("data", (chunk: Buffer) => {
    out += chunk.toString("utf8");
    // 줄바꿈으로 끝난 줄만 본다.
    const whole = out.slice(0, out.lastIndexOf("\n") + 1).split("\n");
    for (const waiter of [...waiting]) {
      if (whole.some((line) => line !== "" && waiter.match(line))) {
        waiting.splice(waiting.indexOf(waiter), 1);
        waiter.resolve();
      }
    }
  });
  let closed = false;
  const done = new Promise<string[]>((resolve) => {
    proc.on("close", () => {
      closed = true;
      resolve(lines());
    });
  });
  const within = <T>(waited: Promise<T>, what: string): Promise<T> =>
    limit(waited, what, limitMs, () => {
      proc.kill("SIGKILL");
      const got = lines();
      return `자식 프로세스를 죽였다(${got.length === 0 ? "받은 줄 없음" : `받은 줄: ${got.join(" | ")}`})`;
    });
  const seen = (match: (line: string) => boolean, what: string) =>
    within(
      new Promise<void>((resolve, reject) => {
        if (lines().some(match)) {
          resolve();
          return;
        }
        if (closed) {
          reject(new Error(`${what}: 기다린 줄이 나오기 전에 자식 프로세스가 끝났다`));
          return;
        }
        const waiter = { match, resolve };
        waiting.push(waiter);
        void done.then(() => {
          if (waiting.includes(waiter)) {
            waiting.splice(waiting.indexOf(waiter), 1);
            reject(new Error(`${what}: 기다린 줄이 나오기 전에 자식 프로세스가 끝났다`));
          }
        });
      }),
      what,
    );
  const finished = (what: string) => within(done, what);
  return { done, proc, seen, finished };
}

test("R08 기다린 줄이 정해 둔 시간 안에 오지 않으면 까닭을 남기고 자식 프로세스를 죽인 뒤 실패한다", async (t) => {
  const silent = child(t, "setInterval(() => {}, 1000);", 300);
  await assert.rejects(
    silent.seen((line) => line === "ready", "준비 줄"),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("준비 줄") &&
      error.message.includes("300ms") &&
      error.message.includes("받은 줄 없음"),
  );
  // 기다림이 끝나면 자식은 죽어 있다. 죽지 않았으면 매달리지 않고 실패한다.
  await limit(silent.done, "죽인 자식의 끝남", 5_000, () => "자식이 죽지 않았다");
  assert.equal(silent.proc.signalCode, "SIGKILL");
  // 끝나기를 기다리는 것에도 같은 한도가 있다.
  const stuck = child(t, `console.log("ready"); setInterval(() => {}, 1000);`, 300);
  await stuck.seen((line) => line === "ready", "준비 줄");
  await assert.rejects(
    stuck.finished("끝남"),
    (error: unknown) => error instanceof Error && error.message.includes("끝남"),
  );
  await limit(stuck.done, "죽인 자식의 끝남", 5_000, () => "자식이 죽지 않았다");
  assert.equal(stuck.proc.signalCode, "SIGKILL");
});

/** 보고의 열쇠(`report-<턴>-<차례>-<종류>.json`)에서 턴 번호 */
function turnOfLine(line: string): number | null {
  try {
    const parsed = JSON.parse(line) as { accepted?: boolean; key?: string };
    const match = parsed.accepted === true ? /^report-(\d+)-/.exec(parsed.key ?? "") : null;
    return match === null ? null : Number(match[1]);
  } catch {
    return null;
  }
}

/** 다른 프로세스가 잠금 파일을 O_EXLOCK으로 잡고 기다린다. 잡으면 "held"를 찍는다. */
function holdLock(
  t: TestContext,
  dir: string,
): { readonly held: Promise<void>; readonly proc: ChildProcess } {
  const proc = spawn(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs");
       fs.openSync(${JSON.stringify(join(dir, "lock"))}, fs.constants.O_RDWR | fs.constants.O_CREAT | 0x20, 0o600);
       process.stdout.write("held\\n");
       setInterval(() => {}, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => {
    proc.kill("SIGKILL");
  });
  const waited = new Promise<void>((resolve, reject) => {
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes("held")) {
        resolve();
      }
    });
    proc.on("close", () => reject(new Error("잠금을 잡기 전에 잠금 프로세스가 끝났다")));
  });
  const held = limit(waited, "잠금 프로세스의 held 줄", CHILD_LIMIT_MS, () => {
    proc.kill("SIGKILL");
    return "잠금 프로세스를 죽였다";
  });
  return { held, proc };
}

test("잠금을 잡은 프로세스가 죽으면 기다리던 두 프로세스가 차례로 잡아 서로 다른 차례로 쓴다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const holder = holdLock(t, dir);
  await holder.held;
  const other = child(
    t,
    `console.log("ready");
     const r = await inbox.acceptReport(${JSON.stringify(dir)}, { kind: "progress", content: "다른 프로세스", artifacts: [] }, () => new Date());
     console.log(JSON.stringify(r));`,
  );
  let settled = false;
  const mine = acceptReport(dir, report("progress", "이 프로세스"), clock).then((result) => {
    settled = true;
    return result;
  });
  // 정해 둔 시간 대신, 다른 프로세스가 제출함을 불러 쓰기에 들어갈 준비가 된 것을 받은 뒤 본다.
  await other.seen((line) => line === "ready", "다른 프로세스의 준비 줄");
  // 잠금이 잡혀 있는 동안에는 쓰지 않는다.
  assert.equal(settled, false);
  assert.equal(reportFiles(await readdir(dir)).length, 0);
  holder.proc.kill("SIGKILL");
  const first = await limit(
    mine,
    "이 프로세스의 보고 쓰기",
    CHILD_LIMIT_MS,
    () => "잠금이 풀리지 않았다",
  );
  const lines = (await other.finished("다른 프로세스의 끝남")).filter((line) => line !== "ready");
  const second = JSON.parse(lines[0] ?? "null") as { accepted: boolean; key: string };
  assert.ok(first.accepted);
  assert.equal(second.accepted, true);
  assert.notEqual(first.key, second.key);
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.seq),
    [1, 2],
  );
});

test("두 프로세스의 보고 쓰기와 턴 바꾸기·닫기가 겹쳐도 받았다고 한 보고는 모두 남고 닫은 뒤에는 받지 않는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const writer = (name: string) =>
    child(
      t,
      `for (;;) {
         const r = await inbox.acceptReport(${JSON.stringify(dir)}, { kind: "progress", content: ${JSON.stringify(name)}, artifacts: [] }, () => new Date());
         console.log(JSON.stringify(r));
         if (!r.accepted) break;
       }`,
    );
  const writers = [writer("가"), writer("나")];
  // 정해 둔 시간 대신 각 작성자의 기록을 받은 뒤 다음 상태로 넘어간다. 두 작성자가 1턴에 하나씩 쓴 뒤 턴을 바꾸고,
  // 바뀐 턴에 누군가 쓴 뒤 다시 바꾸고, 3턴에 쓴 뒤 닫는다.
  const wrote = (turn: number) => (line: string) => turnOfLine(line) === turn;
  await Promise.all(writers.map((w) => w.seen(wrote(1), "1턴의 보고")));
  await writeTurn(dir, 2);
  await Promise.any(writers.map((w) => w.seen(wrote(2), "2턴의 보고")));
  await writeTurn(dir, 3);
  await Promise.any(writers.map((w) => w.seen(wrote(3), "3턴의 보고")));
  await closeInbox(dir);
  const afterClose = reportFiles(await readdir(dir));
  const results = (await Promise.all(writers.map((item) => item.finished("작성자의 끝남"))))
    .flat()
    .map((line) => JSON.parse(line) as { accepted: boolean; key?: string; why?: string });
  const accepted = results.filter((item) => item.accepted).map((item) => item.key ?? "");
  // 두 프로세스 모두 닫혀서 멈췄다.
  assert.deepEqual(
    results.filter((item) => !item.accepted).map((item) => item.why),
    ["closed", "closed"],
  );
  // 닫은 뒤에 생긴 보고 파일이 없고, 받았다고 한 보고는 모두 그대로 읽힌다.
  assert.deepEqual(reportFiles(await readdir(dir)), afterClose);
  const read = await readInbox(dir);
  assert.deepEqual(read.map((item) => item.key).sort(), [...accepted].sort());
  assert.equal(new Set(accepted).size, accepted.length);
  for (const turn of [1, 2, 3]) {
    const seqs = read.filter((item) => item.turn === turn).map((item) => item.seq);
    assert.deepEqual(
      seqs,
      Array.from({ length: seqs.length }, (_, index) => index + 1),
      `턴 ${turn}`,
    );
  }
  assert.ok(read.some((item) => item.turn === 1) && read.some((item) => item.turn === 3));
});

test("차례가 여섯 자리를 넘어도 받은 진행 보고를 읽고 치울 수 있다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  await writeFile(join(dir, "seq.json"), JSON.stringify({ turn: 1, next: 999_999 }));
  const before = await acceptReport(dir, report("progress", "경계 앞"), clock);
  const after = await acceptReport(dir, report("progress", "경계 뒤"), clock);
  const final = await acceptReport(dir, report("result", "결과"), clock);
  assert.ok(before.accepted && after.accepted && final.accepted);
  assert.equal(before.key, "report-00000001-999999-progress.json");
  assert.equal(after.key, "report-00000001-1000000-progress.json");
  assert.deepEqual(
    (await readInbox(dir)).map((item) => [item.seq, item.content]),
    [
      [999_999, "경계 앞"],
      [1_000_000, "경계 뒤"],
      [1_000_001, "결과"],
    ],
  );
  await removeReport(dir, after.key);
  await removeReport(dir, final.key);
  // 표식에서 큰 차례의 결과를 같은 키로 다시 읽는다.
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.key),
    [before.key, final.key],
  );
  assert.deepEqual(await acceptReport(dir, report("progress"), clock), {
    accepted: false,
    why: "turn_over",
  });
});

test("B22 16자리 차례(1000000000000000)의 진행 보고도 받은 뒤 읽고 치울 수 있고, 안전 정수를 넘는 차례는 받지 않는다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  await writeFile(join(dir, "seq.json"), JSON.stringify({ turn: 1, next: 1_000_000_000_000_000 }));
  const big = await acceptReport(dir, report("progress", "16자리"), clock);
  assert.ok(big.accepted);
  assert.equal(big.key, "report-00000001-1000000000000000-progress.json");
  assert.deepEqual(
    (await readInbox(dir)).map((item) => [item.key, item.seq]),
    [[big.key, 1_000_000_000_000_000]],
  );
  await removeReport(dir, big.key);
  assert.deepEqual(await readInbox(dir), []);
  await writeFile(join(dir, "seq.json"), JSON.stringify({ turn: 1, next: MAX_SEQ }));
  const last = await acceptReport(dir, report("progress", "끝"), clock);
  assert.ok(last.accepted);
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.seq),
    [MAX_SEQ],
  );
  assert.deepEqual(await acceptReport(dir, report("progress", "넘침"), clock), {
    accepted: false,
    why: "seq_exhausted",
  });
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.seq),
    [MAX_SEQ],
  );
});

test("턴이 바뀌면 지나간 턴의 표식을 치우고, 남은 보고 파일은 그대로 읽힌다", async (t) => {
  const dir = await makeInbox();
  t.after(() => rm(rootOf(dir), { recursive: true, force: true }));
  await writeTurn(dir, 1);
  const first = await acceptReport(dir, report("result", "첫 턴"), clock);
  assert.ok(first.accepted);
  await removeReport(dir, first.key);
  await writeTurn(dir, 2);
  const second = await acceptReport(dir, report("question", "둘째 턴"), clock);
  assert.ok(second.accepted);
  await writeTurn(dir, 3);
  const names = await readdir(dir);
  assert.deepEqual(
    names.filter((name) => name.startsWith("final-")),
    [],
  );
  assert.deepEqual(
    (await readInbox(dir)).map((item) => item.content),
    ["둘째 턴"],
  );
});

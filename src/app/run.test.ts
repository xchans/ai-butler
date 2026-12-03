// 첫 실행 조각 B4의 상시 실행을 가짜 구동기를 주입해 본다. 실제 세션을 띄우지 않고 네트워크를 쓰지 않는다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeDriver } from "../agent-runtime/index.ts";
import type { CoordinateResult } from "../coordination/index.ts";
import { runLoop } from "./run.ts";
import { lockPath, readStatus, runningPid } from "./status.ts";
import { CLI, cliJson, tempHome, writeConfig } from "./test-support.ts";

test("B4 한 바퀴마다 조율을 돌리고 status.json에 바퀴를 마친 시각, 세션마다의 상태, Paseo에 닿는지, 건너뛴 요청을 적는다. --once는 한 바퀴만 돈다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, ["delegate", "--teammate", "민지", "--title", "t", "--work", "w", "--expect", "e"]);
  const driver = fakeDriver();
  const laps: CoordinateResult[] = [];
  assert.equal(
    await runLoop({ home, driver, once: true, onLap: (result) => laps.push(result) }),
    0,
  );
  assert.equal(laps.length, 1);
  assert.equal(laps[0]?.done.assignments, 1);
  const status = readStatus(home);
  assert.ok(status);
  assert.ok(Date.parse(status.lapFinishedAt) > 0);
  assert.deepEqual(status.paseo, { reachable: true });
  assert.equal(status.sessions.length, 1);
  assert.equal(status.sessions[0]?.status, "running");
  assert.deepEqual(status.skipped, []);
  assert.equal(existsSync(lockPath(home)), false, "끝나면 잠금을 놓는다");
});

test("B4 Paseo에 닿지 못해도 죽지 않고 그 까닭을 status.json에 적으며 다음 바퀴에 다시 한다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, ["delegate", "--teammate", "민지", "--title", "t", "--work", "w", "--expect", "e"]);
  const driver = fakeDriver({ connection: "unreachable" });
  assert.equal(await runLoop({ home, driver, once: true }), 0);
  const down = readStatus(home);
  assert.equal(down?.paseo.reachable, false);
  assert.equal(down?.paseo.reachable === false && down.paseo.code, "unreachable");
  assert.ok((down?.runtimeIssues.length ?? 0) > 0);
  driver.setConnection("ok");
  await runLoop({ home, driver, once: true });
  assert.deepEqual(readStatus(home)?.paseo, { reachable: true });
  assert.equal(readStatus(home)?.sessions[0]?.status, "running");
});

test("B4 한 홈에 상시 실행은 하나만 돌고, 이미 도는 것이 있으면 시작하지 않으며, 죽은 프로세스가 남긴 잠금은 넘겨받는다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const stop = new AbortController();
  const lapped = new Promise<void>((resolve) => {
    void runLoop({
      home,
      driver: fakeDriver(),
      intervalMs: 60_000,
      stop: stop.signal,
      onLap: () => resolve(),
    }).then((code) => assert.equal(code, 0));
  });
  await lapped;
  assert.equal(runningPid(home), process.pid);
  // 같은 프로세스가 잡은 잠금은 살아 있는 주인이므로, 다른 프로세스의 상시 실행은 시작하지 않는다.
  const child = spawn(
    process.execPath,
    [CLI, "run", "--once", "--paseo-url", "ws://127.0.0.1:9/ws"],
    {
      env: { PATH: process.env.PATH ?? "", HOME: home, AI_BUTLER_HOME: home },
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  assert.equal(code, 1);
  assert.match(stderr, /이미 상시 실행이 돌고 있다/);
  stop.abort();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(runningPid(home), null);

  writeFileSync(lockPath(home), JSON.stringify({ pid: 999_999_999 }));
  assert.equal(
    await runLoop({ home, driver: fakeDriver(), once: true }),
    0,
    "죽은 주인의 잠금은 넘겨받는다",
  );
});

test("B4 멈추라는 신호를 받으면 하던 바퀴를 마치고 닫은 뒤 끝나며 팀원의 세션은 끝내지 않는다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, ["delegate", "--teammate", "민지", "--title", "t", "--work", "w", "--expect", "e"]);
  const driver = fakeDriver();
  const stop = new AbortController();
  let laps = 0;
  const code = await runLoop({
    home,
    driver,
    intervalMs: 60_000,
    stop: stop.signal,
    onLap: () => {
      laps += 1;
      stop.abort();
    },
  });
  assert.equal(code, 0);
  assert.equal(laps, 1);
  assert.equal(driver.launches.length, 1);
  assert.deepEqual(driver.removals, [], "세션을 끝내지 않는다");
  assert.deepEqual(driver.stopRequests, []);
  assert.equal(existsSync(lockPath(home)), false);
  assert.ok(existsSync(join(home, "app", "status.json")));
});

test("B4 진입점의 run은 SIGTERM을 받으면 하던 바퀴를 마치고 끝난다(닿지 않는 주소)", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const child = spawn(
    process.execPath,
    [
      CLI,
      "run",
      "--interval",
      "60",
      "--paseo-url",
      "ws://127.0.0.1:9/ws",
      "--paseo-command",
      "/nonexistent/paseo",
    ],
    { env: { PATH: process.env.PATH ?? "", HOME: home, AI_BUTLER_HOME: home } },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const deadline = Date.now() + 20_000;
  while (readStatus(home) === null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(readStatus(home)?.paseo.reachable, false);
  child.kill("SIGTERM");
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  assert.equal(code, 0, stderr);
  assert.match(stderr, /상시 실행을 멈췄다/);
  assert.equal(existsSync(lockPath(home)), false);
});

// ─── 수정 1회차: 리뷰의 반례 ───────────────────────────────────────────────

const STATUS_URL = new URL("./status.ts", import.meta.url).href;

/** 프로세스 `count`개가 같은 홈에서 함께 잠금을 잡게 하고 잡았다고 답한 수를 돌려준다. 잡은 것은 잠시 살아 있다 */
async function racers(home: string, count: number): Promise<number> {
  const code = `import { acquireLock } from ${JSON.stringify(STATUS_URL)};
let out = "busy";
try { out = acquireLock(process.argv[1]) === null ? "got" : "busy"; } catch { out = "error"; }
process.stdout.write(out);
setTimeout(() => {}, 1500);`;
  const children = Array.from({ length: count }, () =>
    spawn(process.execPath, ["--input-type=module", "-e", code, home], {
      env: { PATH: process.env.PATH ?? "" },
    }),
  );
  const outputs = await Promise.all(
    children.map(
      (child) =>
        new Promise<string>((resolve) => {
          let text = "";
          child.stdout.on("data", (chunk: Buffer) => {
            text += chunk.toString("utf8");
          });
          child.once("close", () => resolve(text));
        }),
    ),
  );
  return outputs.filter((text) => text === "got").length;
}

test("B4 여러 프로세스가 함께 시작해도 잠금은 하나만 잡고, 죽은 주인의 잠금을 함께 넘겨받아도 하나만 잡는다", async (t) => {
  for (let round = 0; round < 2; round += 1) {
    const { home, close } = tempHome();
    t.after(close);
    assert.equal(await racers(home, 8), 1, `새로 잡기 ${round}`);
    const dead = tempHome();
    t.after(dead.close);
    mkdirSync(join(dead.home, "app"), { recursive: true });
    writeFileSync(lockPath(dead.home), JSON.stringify({ pid: 999_999_999 }));
    assert.equal(await racers(dead.home, 8), 1, `넘겨받기 ${round}`);
  }
});

test("B4 바퀴 안에서 결과를 받아들이고 턴을 마친 세션은 질문도 결과도 없이 턴을 마친 것으로 적지 않는다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, ["delegate", "--teammate", "민지", "--title", "t", "--work", "w", "--expect", "e"]);
  const fake = fakeDriver();
  // 띄운 직후(같은 바퀴의 받기 뒤)에 결과를 받아들이고 턴을 마친다.
  const driver: typeof fake = Object.create(fake, {
    launch: {
      value: async (input: Parameters<typeof fake.launch>[0]) => {
        const launched = await fake.launch(input);
        const answer = await fake.report(input.assignmentId, { kind: "result", content: "끝" });
        assert.equal(answer.accepted, true);
        fake.finishMain(input.assignmentId);
        return launched;
      },
    },
  });
  await runLoop({ home, driver, once: true });
  const status = readStatus(home);
  assert.equal(status?.sessions[0]?.status, "idle");
  assert.equal(status?.sessions[0]?.idleWithoutReport, false);
});

test("B4 run --once --json은 그 바퀴의 결과를 JSON으로 표준 출력에 낸다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const child = spawn(
    process.execPath,
    [
      CLI,
      "run",
      "--once",
      "--json",
      "--paseo-url",
      "ws://127.0.0.1:9/ws",
      "--paseo-command",
      "/nonexistent/paseo",
    ],
    { env: { PATH: process.env.PATH ?? "", HOME: home, AI_BUTLER_HOME: home } },
  );
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout) as {
    lap: { done: unknown };
    status: { paseo: { reachable: boolean } };
  };
  assert.ok(parsed.lap.done);
  assert.equal(parsed.status.paseo.reachable, false);
});

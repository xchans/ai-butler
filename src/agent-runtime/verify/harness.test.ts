// 시험 데몬을 내리는 판정과 토큰이 든 파일의 정리를 가짜 명령과 가짜 파일 목록으로 본다. 실제 데몬과 소켓을 쓰지
// 않는다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaseoCli } from "../paseo/command.ts";
import { type DaemonExpect, daemonIdentity } from "./env.ts";
import { scrubLeaks, stopDaemon } from "./harness.ts";

const HOME = "/ex/aibv-x/paseo-home";
const EXPECTED: DaemonExpect = {
  home: HOME,
  listen: "127.0.0.1:61000",
  pids: [111, 112],
  serverId: "srv_ex",
};
const RUNNING = {
  localDaemon: "running",
  home: HOME,
  listen: "127.0.0.1:61000",
  pid: 111,
  workerPid: 112,
  serverId: "srv_ex",
};

/** `daemon status`에 차례로 줄 답과, 부른 하위 명령을 남기는 가짜 명령 */
function fakeCli(statuses: unknown[]): { cli: PaseoCli; calls: string[] } {
  const calls: string[] = [];
  const cli: PaseoCli = {
    command: "/ex/paseo",
    env: {},
    run: async (_file, args) => {
      const sub = args.slice(0, 2).join(" ");
      calls.push(sub);
      if (sub === "daemon status") {
        const next = statuses.shift();
        return { exitCode: 0, stdout: JSON.stringify(next ?? null), stderr: "" };
      }
      return { exitCode: 0, stdout: "{}", stderr: "" };
    },
  };
  return { cli, calls };
}

test("B13 데몬의 신원은 홈, 주소, pid, 작업 프로세스 pid, 서버 식별자가 모두 있고 확인한 것과 같아야 같다", () => {
  assert.deepEqual(daemonIdentity(RUNNING, EXPECTED), { ok: true });
  const { workerPid: _w, ...noWorker } = RUNNING;
  assert.deepEqual(daemonIdentity(noWorker, EXPECTED), { ok: true });
  for (const [what, status, expected] of [
    ["홈이 없음", { ...RUNNING, home: undefined }, EXPECTED],
    ["홈이 다름", { ...RUNNING, home: "/ex/other" }, EXPECTED],
    ["서버 식별자가 없음", { ...RUNNING, serverId: undefined }, EXPECTED],
    ["확인한 서버 식별자가 없음", RUNNING, { ...EXPECTED, serverId: null }],
    ["pid가 다름", { ...RUNNING, pid: 999 }, EXPECTED],
    ["작업 프로세스 pid가 다름", { ...RUNNING, workerPid: 999 }, EXPECTED],
    ["주소가 다름", { ...RUNNING, listen: "127.0.0.1:6767" }, EXPECTED],
    ["떠 있지 않음", { ...RUNNING, localDaemon: "stopped" }, EXPECTED],
    ["상태가 없음", null, EXPECTED],
  ] as const) {
    assert.equal(daemonIdentity(status, expected).ok, false, what);
  }
});

test("B13 내리기 직전의 상태에 홈이나 서버 식별자가 없거나 확인한 서버 식별자가 없으면 내리지 않고 자리를 알린다", async () => {
  for (const [what, status, expected] of [
    ["홈이 없음", { ...RUNNING, home: undefined }, EXPECTED],
    ["서버 식별자가 없음", { ...RUNNING, serverId: undefined }, EXPECTED],
    ["처음 확인에 실패해 서버 식별자가 없음", RUNNING, { ...EXPECTED, serverId: null }],
  ] as const) {
    const { cli, calls } = fakeCli([status]);
    const lines: string[] = [];
    const stopped = await stopDaemon(
      HOME,
      cli,
      expected,
      (l) => lines.push(l),
      () => false,
    );
    assert.equal(stopped, false, what);
    assert.deepEqual(calls, ["daemon status"], what);
    assert.ok(
      lines.some((l) => l.includes("내리지 않고 남긴다") && l.includes(HOME)),
      what,
    );
  }
  const { cli, calls } = fakeCli([RUNNING, { localDaemon: "stopped", pid: null }]);
  const stopped = await stopDaemon(
    HOME,
    cli,
    EXPECTED,
    () => {},
    () => false,
  );
  assert.equal(stopped, true);
  assert.deepEqual(calls, ["daemon status", "daemon stop", "daemon status"]);
});

test("B15 토큰이 든 파일을 지우지 못했거나, 다시 찾지 못했거나, 읽지 못한 것이 있으면 지웠다고 하지 않고 자리를 적는다", async () => {
  const root = "/ex/aibv-y";
  const run = async (input: {
    leak: { found: string[]; unreadable: string[] } | null;
    again: { found: string[]; unreadable: string[] } | null;
    removeFails?: boolean;
  }) => {
    const lines: string[] = [];
    const removed: string[] = [];
    const ok = await scrubLeaks({
      root,
      leak: input.leak,
      find: async () => {
        if (input.again === null) {
          throw new Error("찾기 실패");
        }
        return input.again;
      },
      remove: async (path) => {
        if (input.removeFails === true) {
          throw new Error("EPERM");
        }
        removed.push(path);
      },
      line: (l) => lines.push(l),
    });
    return { ok, lines, removed };
  };
  const clean = await run({
    leak: { found: ["a.log"], unreadable: [] },
    again: { found: [], unreadable: [] },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.removed, [`${root}/a.log`]);
  assert.ok(clean.lines.some((l) => l.includes("다시 찾아 없음을 확인했다")));
  const cases = [
    {
      leak: { found: ["a.log"], unreadable: [] },
      again: { found: [], unreadable: [] },
      removeFails: true,
    },
    { leak: { found: ["a.log"], unreadable: [] }, again: { found: ["a.log"], unreadable: [] } },
    { leak: { found: ["a.log"], unreadable: [] }, again: null },
    { leak: { found: ["a.log"], unreadable: [] }, again: { found: [], unreadable: ["sub"] } },
    { leak: { found: [], unreadable: ["sub"] }, again: { found: [], unreadable: [] } },
    { leak: null, again: { found: [], unreadable: [] } },
  ];
  for (const input of cases) {
    const result = await run(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(
      result.lines.some((l) => l.includes("확인했다") && !l.includes("확인하지 못했다")),
      false,
      JSON.stringify(input),
    );
    assert.ok(
      result.lines.some((l) => l.includes(root)),
      JSON.stringify(input),
    );
  }
});

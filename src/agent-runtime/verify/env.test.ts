// 확인 명령의 시험 전용 환경을 실제 데몬 없이 본다. 연결한 데몬이 이번 실행의 것인지의 판정은 가짜 값으로,
// 임시 폴더의 생성과 이어 쓰기, 앞 실행의 남은 것 찾기는 테스트가 만든 임시 폴더로 본다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RuntimeError } from "../errors.ts";
import type { CommandResult, PaseoCli } from "../paseo/command.ts";
import {
  checkDaemonTarget,
  createRunDir,
  createSessionTmp,
  createWorkspace,
  exists,
  findStaleRuns,
  guardCli,
  layoutOf,
  markersOf,
  OWNER_FILE,
  ownerOf,
  paseoConfig,
  RUN_PREFIX,
  readOwner,
  removeRunDir,
  type TargetCheckInput,
  testEnv,
  toolLogEntries,
  toolLogMethods,
  USER_LISTEN,
  USER_PASEO_HOME,
  writePersonalConfig,
} from "./env.ts";

const HOME = "/tmp/ex-run/paseo-home";
const LISTEN = "127.0.0.1:47011";
const GOOD: TargetCheckInput = {
  expected: { home: HOME, listen: LISTEN },
  user: { home: "/Users/ex/.paseo", listen: "127.0.0.1:6767" },
  status: { home: HOME, listen: LISTEN, localDaemon: "running", serverId: "srv-ex-0011" },
  connection: { url: `ws://${LISTEN}/ws`, serverId: "srv-ex-0011" },
};

function withStatus(patch: Record<string, unknown>): TargetCheckInput {
  return { ...GOOD, status: { ...(GOOD.status as Record<string, unknown>), ...patch } };
}

function isInvalid(error: unknown): boolean {
  return error instanceof RuntimeError && error.code === "invalid_argument";
}

test("연결한 데몬의 홈과 주소, 서버 식별자가 이번 실행의 것이면 통과다", () => {
  assert.deepEqual(checkDaemonTarget(GOOD), { ok: true });
});

test("연결한 데몬의 홈이나 주소가 이번 실행의 것이 아니면 까닭과 함께 통과하지 않는다", () => {
  const cases: [string, TargetCheckInput, string][] = [
    ["다른 홈", withStatus({ home: "/tmp/other-home" }), "상태의 홈"],
    ["사용자의 홈", withStatus({ home: "/Users/ex/.paseo" }), "사용자의 Paseo 홈이다"],
    ["다른 주소", withStatus({ listen: "127.0.0.1:47099" }), "상태의 주소"],
    ["사용자의 주소", withStatus({ listen: "127.0.0.1:6767" }), "사용자의 데몬 주소다"],
    ["떠 있지 않음", withStatus({ localDaemon: "stopped" }), "떠 있지 않다"],
    ["서버 식별자 없음", withStatus({ serverId: undefined }), "서버 식별자가 없다"],
    [
      "다른 서버",
      withStatus({ serverId: "srv-ex-other" }),
      "서버 식별자가 시험 홈의 데몬과 다르다",
    ],
    [
      "다른 연결 주소",
      { ...GOOD, connection: { url: "ws://127.0.0.1:6767/ws", serverId: "srv-ex-0011" } },
      "SDK로 연결한 주소",
    ],
    ["상태를 읽지 못함", { ...GOOD, status: null }, "상태의 홈"],
    [
      "이번 실행의 주소가 사용자의 주소",
      {
        ...GOOD,
        expected: { home: HOME, listen: "127.0.0.1:6767" },
        status: { home: HOME, listen: "127.0.0.1:6767", localDaemon: "running", serverId: "s" },
        connection: { url: "ws://127.0.0.1:6767/ws", serverId: "s" },
      },
      "이번 실행의 주소가 사용자의 데몬 주소와 같다",
    ],
    [
      "이번 실행의 홈이 사용자의 홈",
      {
        ...GOOD,
        expected: { home: "/Users/ex/.paseo", listen: LISTEN },
        status: { ...(GOOD.status as object), home: "/Users/ex/.paseo" },
      },
      "이번 실행의 홈이 사용자의 Paseo 홈과 같다",
    ],
  ];
  for (const [name, input, reason] of cases) {
    const result = checkDaemonTarget(input);
    assert.equal(result.ok, false, name);
    assert.ok(
      !result.ok && result.reasons.some((text) => text.includes(reason)),
      `${name}: ${JSON.stringify(result)}`,
    );
  }
});

test("사용자의 데몬은 ~/.paseo와 127.0.0.1:6767로 정해 두고 판정에 넘긴다", () => {
  assert.ok(USER_PASEO_HOME.endsWith("/.paseo"));
  assert.equal(USER_LISTEN, "127.0.0.1:6767");
});

function recordingCli(): { cli: PaseoCli; calls: string[][] } {
  const calls: string[][] = [];
  const ok: CommandResult = { exitCode: 0, stdout: "", stderr: "" };
  return {
    calls,
    cli: {
      command: "/ex/bin/paseo",
      env: { PASEO_HOME: HOME },
      run: async (file, args) => {
        calls.push([file, ...args]);
        return ok;
      },
    },
  };
}

test("감싼 paseo 명령은 이번 실행의 시험 홈이나 시험 주소 하나를 가리킬 때만 부른다", async () => {
  const { cli, calls } = recordingCli();
  const guarded = guardCli(cli, { home: HOME, listen: LISTEN });
  await guarded.run(cli.command, ["daemon", "status", "--home", HOME], cli.env);
  await guarded.run(cli.command, ["delete", "ag-ex", "--host", LISTEN], cli.env);
  assert.equal(calls.length, 2);

  const refused: string[][] = [
    ["daemon", "status"],
    ["daemon", "stop", "--home", "/Users/ex/.paseo"],
    ["daemon", "stop", "--host", "127.0.0.1:6767"],
    ["ls", "--home", HOME, "--host", LISTEN],
    ["ls", `--home=${HOME}`],
    ["--version"],
  ];
  for (const args of refused) {
    await assert.rejects(guarded.run(cli.command, args, cli.env), isInvalid, args.join(" "));
  }
  await assert.rejects(
    guarded.run(cli.command, ["ls", "--home", HOME], { PASEO_HOME: "/Users/ex/.paseo" }),
    isInvalid,
  );
  await assert.rejects(
    guarded.run(cli.command, ["ls", "--home", HOME], { PASEO_HOME: HOME, PASEO_HOST: LISTEN }),
    isInvalid,
  );
  assert.equal(calls.length, 2);
});

test("자식 프로세스의 환경 변수는 정한 것만 옮기고 시험 홈, 주소, 지어낸 설정 폴더, 임시 AI_BUTLER_HOME을 둔다", () => {
  const layout = layoutOf("/tmp/ai-butler-verify-ex");
  const env = testEnv({
    layout,
    listen: LISTEN,
    token: null,
    source: {
      HOME: "/Users/ex",
      USER: "ex",
      TMPDIR: "/tmp/",
      LANG: "ko_KR.UTF-8",
      ANTHROPIC_API_KEY: "sk-ex-not-real",
      PASEO_HOST: "127.0.0.1:6767",
      PASEO_HOME: "/Users/ex/.paseo",
      CLAUDECODE: "1",
      CLAUDE_CONFIG_DIR: "/Users/ex/.claude",
      PATH: "/Users/ex/evil/bin:/usr/bin",
    },
    path: ["/opt/homebrew/bin", "/usr/bin"],
  });
  assert.deepEqual(env, {
    HOME: "/Users/ex",
    USER: "ex",
    TMPDIR: "/tmp/",
    LANG: "ko_KR.UTF-8",
    PATH: "/opt/homebrew/bin:/usr/bin",
    PASEO_HOME: layout.paseoHome,
    PASEO_LISTEN: LISTEN,
    CLAUDE_CONFIG_DIR: layout.claudeConfig,
    AI_BUTLER_HOME: layout.butlerHome,
  });
});

test("시험용 토큰은 넘겨받은 것 하나만 CLAUDE_CODE_OAUTH_TOKEN으로 두고 사용자의 환경에 있는 인증 변수는 옮기지 않는다", () => {
  const layout = layoutOf("/tmp/ai-butler-verify-ex");
  const source = {
    HOME: "/Users/ex",
    ANTHROPIC_API_KEY: "sk-ex-not-real",
    ANTHROPIC_AUTH_TOKEN: "ex-auth-not-real",
    CLAUDE_CODE_OAUTH_TOKEN: "ex-user-token-not-real",
    AWS_BEARER_TOKEN_BEDROCK: "ex-bedrock-not-real",
  };
  const withToken = testEnv({
    layout,
    listen: LISTEN,
    source,
    path: ["/usr/bin"],
    token: "ex-test",
  });
  assert.equal(withToken.CLAUDE_CODE_OAUTH_TOKEN, "ex-test");
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"]) {
    assert.equal(name in withToken, false, name);
  }
  const without = testEnv({ layout, listen: LISTEN, source, path: ["/usr/bin"], token: null });
  assert.equal("CLAUDE_CODE_OAUTH_TOKEN" in without, false);
});

test("시험 홈의 설정은 주소를 이번 실행의 것으로 두고 중계, 데몬의 MCP, 웹 화면을 끈다", () => {
  assert.deepEqual(paseoConfig(LISTEN), {
    version: 1,
    daemon: {
      listen: LISTEN,
      relay: { enabled: false },
      mcp: { enabled: false, injectIntoAgents: false },
    },
    features: { webUi: { enabled: false } },
  });
});

/** 테스트 하나가 쓰는 가짜 임시 폴더. 그 안을 확인 명령의 임시 폴더 자리로 본다. */
async function fakeTmp(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-envtmp-")));
}

test("임시 폴더 하나에 시험 홈, 지어낸 설정 폴더, 임시 AI_BUTLER_HOME, 표식 폴더를 0700으로 만들고 기록을 둔다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({
    tmp,
    runId: "run-ex-00000001",
    pid: 4242,
    now: new Date("2026-11-29T00:00:00Z"),
  });
  assert.ok(layout.root.startsWith(join(tmp, RUN_PREFIX)));
  for (const dir of [
    layout.root,
    layout.paseoHome,
    layout.claudeConfig,
    layout.butlerHome,
    layout.workspaces,
    layout.markers,
  ]) {
    assert.ok(dir.startsWith(layout.root), dir);
    assert.equal((await stat(dir)).mode & 0o777, 0o700, dir);
  }
  assert.equal(layout.workspaces, join(layout.butlerHome, "workspaces"));
  // 제품의 기본 자리(~/Library/Application Support/ai-butler/)처럼 AI_BUTLER_HOME의 경로에 공백이 든다.
  assert.equal(layout.butlerHome, join(layout.root, "Application Support", "ai-butler"));
  assert.deepEqual(await readOwner(layout.root), {
    kind: "ai-butler-verify",
    version: 2,
    runId: "run-ex-00000001",
    pid: 4242,
    createdAt: "2026-11-29T00:00:00.000Z",
    root: layout.root,
    listen: null,
    daemon: null,
  });
});

test("기록의 모양이 다르면 이 확인 명령의 것으로 보지 않는다", () => {
  const good = {
    kind: "ai-butler-verify",
    version: 2,
    runId: "run-ex-00000001",
    pid: 1,
    createdAt: "x",
    root: "/ex/aibv-1",
    listen: null,
    daemon: { pids: [11, 12], serverId: "srv-ex" },
  };
  assert.notEqual(ownerOf(good), null);
  assert.notEqual(ownerOf({ ...good, daemon: null }), null);
  for (const patch of [
    { kind: "other" },
    { version: 1 },
    { root: "relative" },
    { root: undefined },
    { daemon: { pids: [0], serverId: "srv-ex" } },
    { daemon: { pids: [1], serverId: "" } },
    { daemon: "x" },
    { runId: "../x" },
    { runId: "short" },
    { pid: 0 },
    { pid: 1.5 },
    { listen: 1 },
  ]) {
    assert.equal(ownerOf({ ...good, ...patch }), null, JSON.stringify(patch));
  }
  assert.equal(ownerOf(null), null);
});

test("도중에 죽은 실행이 남긴 폴더만 고르고, 산 실행, 지금 쓰는 폴더, 기록이 없는 폴더, 링크는 건드리지 않는다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dead = await createRunDir({ tmp, runId: "run-ex-dead0001", pid: 1001, now: new Date() });
  await createRunDir({ tmp, runId: "run-ex-live0001", pid: 1002, now: new Date() });
  const current = await createRunDir({ tmp, runId: "run-ex-curr0001", pid: 1003, now: new Date() });
  await mkdir(join(tmp, `${RUN_PREFIX}noowner`));
  await symlink(dead.root, join(tmp, `${RUN_PREFIX}link`));
  const otherName = join(tmp, "other-run");
  await mkdir(otherName);
  await writeFile(join(otherName, OWNER_FILE), await readFile(dead.ownerFile));
  // 다른 이름의 폴더로 복사된 기록은 그 폴더의 것이 아니다.
  const copied = join(tmp, `${RUN_PREFIX}copied`);
  await mkdir(join(copied, "paseo-home"), { recursive: true });
  await writeFile(join(copied, OWNER_FILE), await readFile(dead.ownerFile));
  // 시험 홈을 링크로 바꿔치기한 폴더도 건드리지 않는다.
  const swapped = await createRunDir({ tmp, runId: "run-ex-swap0001", pid: 1004, now: new Date() });
  await rm(swapped.paseoHome, { recursive: true });
  await symlink(tmp, swapped.paseoHome);

  const stale = await findStaleRuns({
    tmp,
    isAlive: (pid) => pid === 1002,
    exclude: [current.root],
  });
  assert.deepEqual(
    stale.map((run) => run.owner.runId),
    ["run-ex-dead0001"],
  );
  assert.equal(stale[0]?.layout.root, dead.root);
});

test("N02 기록 자리가 링크, 하드 링크, FIFO, 다른 소유자의 파일이면 링크 끝을 읽지 않고 기록이 없는 것으로 본다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const real = await createRunDir({ tmp, runId: "run-ex-real0001", pid: 1, now: new Date() });
  const good = await readOwner(real.root);
  assert.ok(good !== null);
  // 폴더는 일반 폴더지만 그 안의 기록이 밖의 (모양이 맞는) 기록 파일을 가리키는 링크다.
  const outside = join(tmp, "outside-owner.json");
  await writeFile(outside, await readFile(real.ownerFile));
  const linked = layoutOf(join(tmp, `${RUN_PREFIX}linked`));
  await mkdir(linked.paseoHome, { recursive: true });
  await symlink(outside, linked.ownerFile);
  assert.equal(await readOwner(linked.root), null);
  // 하드 링크로 둔 기록도 이 폴더의 기록으로 보지 않는다.
  const hard = layoutOf(join(tmp, `${RUN_PREFIX}hard`));
  await mkdir(hard.paseoHome, { recursive: true });
  await link(outside, hard.ownerFile);
  assert.equal(await readOwner(hard.root), null);
  // FIFO는 열 때 멈추지 않고 기록이 아닌 것으로 본다.
  const fifo = layoutOf(join(tmp, `${RUN_PREFIX}fifo`));
  await mkdir(fifo.paseoHome, { recursive: true });
  execFileSync("/usr/bin/mkfifo", [fifo.ownerFile]);
  assert.equal(await readOwner(fifo.root), null);
  // 소유자가 다르면 읽지 않는다(소유자를 바꿀 수 없으므로 기대하는 uid를 다르게 넘긴다).
  assert.equal(await readOwner(real.root, (process.getuid?.() ?? 0) + 1), null);
  // 폴더 자체가 링크면 읽지 않는다.
  await symlink(real.root, join(tmp, `${RUN_PREFIX}rootlink`));
  assert.equal(await readOwner(join(tmp, `${RUN_PREFIX}rootlink`)), null);
  // 잔여물 고르기와 지우기 직전의 검사가 같은 읽기를 쓴다.
  await assert.rejects(removeRunDir(linked), isInvalid);
  const stale = await findStaleRuns({ tmp, isAlive: () => false, exclude: [] });
  assert.deepEqual(
    stale.map((run) => run.layout.root),
    [real.root],
  );
});

test("임시 폴더는 이 확인 명령의 기록이 그 폴더의 것이고 기대한 실행과 같을 때만 지운다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({ tmp, runId: "run-ex-00000003", pid: 1, now: new Date() });
  const stranger = layoutOf(join(tmp, `${RUN_PREFIX}stranger`));
  await mkdir(stranger.root);
  await assert.rejects(removeRunDir(stranger), isInvalid);
  assert.ok((await stat(stranger.root)).isDirectory());
  const copy = layoutOf(join(tmp, `${RUN_PREFIX}copy`));
  await mkdir(copy.paseoHome, { recursive: true });
  await writeFile(copy.ownerFile, await readFile(layout.ownerFile));
  await assert.rejects(removeRunDir(copy), isInvalid);
  const owner = await readOwner(layout.root);
  assert.ok(owner !== null);
  // 정리 직전에 기록이 다른 실행의 것으로 바뀌었으면 지우지 않는다.
  await assert.rejects(removeRunDir(layout, { ...owner, runId: "run-ex-otherrun" }), isInvalid);
  await removeRunDir(layout, owner);
  await assert.rejects(stat(layout.root));
});

test("표식 파일과 기록은 없음과 읽지 못함을 가른다", async (t) => {
  const tmp = await fakeTmp();
  t.after(async () => {
    await chmod(join(tmp, "closed"), 0o700).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
  });
  await mkdir(join(tmp, "closed"));
  await writeFile(join(tmp, "closed", "mcp.log"), "2026-11-29T00:00:00.000Z initialize s-ex\n");
  await writeFile(join(tmp, "here"), "");
  await chmod(join(tmp, "closed"), 0o000);
  assert.equal(await exists(join(tmp, "here")), true);
  assert.equal(await exists(join(tmp, "none")), false);
  assert.equal(await exists(join(tmp, "closed", "mcp.log")), null);
  assert.equal(await toolLogEntries(join(tmp, "closed", "mcp.log")), null);
  assert.equal(await toolLogMethods(join(tmp, "closed", "mcp.log")), null);
  assert.deepEqual(await toolLogEntries(join(tmp, "none.log")), []);
  await writeFile(
    join(tmp, "env.log"),
    "2026-11-29T00:00:00.000Z initialize s-ex canary=yes token=no plain=no apikey=yes gh=no\n2026-11-29T00:00:01.000Z tools/list s-ex\n2026-11-29T00:00:02.000Z tools/call s-ex canary=yes token=no\n",
  );
  assert.deepEqual(await toolLogEntries(join(tmp, "env.log")), [
    {
      method: "initialize",
      session: "s-ex",
      inherited: { canary: true, token: false, plain: false, apikey: true, gh: false },
    },
    { method: "tools/list", session: "s-ex", inherited: null },
    // 칸이 모자라면 읽지 않는다.
    { method: "tools/call", session: "s-ex", inherited: null },
  ]);
});

test("지어낸 개인 설정에 표식이 든 지침, 표식 폴더에만 파일을 만드는 훅, 표식 이름의 MCP 서버를 둔다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({ tmp, runId: "run-ex-00000004", pid: 1, now: new Date() });
  const markers = markersOf(layout, "abc123def456");
  await writePersonalConfig({
    layout,
    markers,
    nodePath: "/ex/bin/node",
    mcpScript: "/ex/repo/marker-mcp.ts",
  });
  const instruction = await readFile(join(layout.claudeConfig, "CLAUDE.md"), "utf8");
  assert.ok(instruction.includes("AIBINSTR-abc123def456"));
  const settings = JSON.parse(await readFile(join(layout.claudeConfig, "settings.json"), "utf8"));
  assert.deepEqual(settings, {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: "command",
              command: `/usr/bin/touch '${join(layout.markers, "hook-abc123def456")}'`,
            },
          ],
        },
      ],
    },
  });
  const global = JSON.parse(await readFile(join(layout.claudeConfig, ".claude.json"), "utf8"));
  assert.deepEqual(global, {
    mcpServers: {
      aibmarksrvabc123def456: {
        type: "stdio",
        command: "/ex/bin/node",
        args: [
          "/ex/repo/marker-mcp.ts",
          join(layout.markers, "mcp-abc123def456.log"),
          "aibmark_abc123def456",
          "aibprompt_abc123def456",
        ],
        env: {},
      },
    },
  });
  for (const name of ["CLAUDE.md", "settings.json", ".claude.json"]) {
    assert.equal((await stat(join(layout.claudeConfig, name))).mode & 0o777, 0o600, name);
  }
  assert.throws(() => markersOf(layout, "BAD/token"), isInvalid);
  // 세션의 이름표는 서버 설정의 env로 넘긴다. 세션의 MCP 서버는 허용 목록의 환경과 서버 설정의 env만 받는다.
  const configDir = join(layout.root, "configs", "c9");
  await writePersonalConfig({
    layout,
    markers,
    nodePath: "/ex/bin/node",
    mcpScript: "/ex/repo/marker-mcp.ts",
    configDir,
    tag: "combo-base",
  });
  const tagged = JSON.parse(await readFile(join(configDir, ".claude.json"), "utf8"));
  assert.deepEqual(tagged.mcpServers.aibmarksrvabc123def456.env, {
    AI_BUTLER_VERIFY_SESSION: "combo-base",
  });
});

test("표식 파일이 이번 실행의 표식 폴더 밖을 가리키면 개인 설정을 쓰지 않는다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({ tmp, runId: "run-ex-00000005", pid: 1, now: new Date() });
  const markers = { ...markersOf(layout, "abc123def456"), hookFile: "/Users/ex/hook" };
  await assert.rejects(
    writePersonalConfig({ layout, markers, nodePath: "/ex/node", mcpScript: "/ex/m.ts" }),
    isInvalid,
  );
  await assert.rejects(stat(join(layout.claudeConfig, "settings.json")));
});

test("지어낸 작업 폴더는 AI_BUTLER_HOME/workspaces/ 바로 아래에 만들고 이름을 좁게 받는다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({ tmp, runId: "run-ex-00000006", pid: 1, now: new Date() });
  assert.equal(await createWorkspace(layout, "control"), join(layout.workspaces, "control"));
  for (const name of ["../x", "a/b", "", "Upper"]) {
    await assert.rejects(createWorkspace(layout, name), isInvalid, name);
  }
});

test("세션의 임시 폴더는 이번 실행의 임시 폴더 안에 세션마다 0700으로 만들고 경로를 짧게 하려고 이름을 두 글자까지 받는다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const layout = await createRunDir({ tmp, runId: "run-ex-00000008", pid: 1, now: new Date() });
  const a = await createSessionTmp(layout, "1");
  assert.equal(a, join(layout.root, "t", "1"));
  assert.equal((await stat(a)).mode & 0o777, 0o700);
  assert.notEqual(await createSessionTmp(layout, "zz"), a);
  for (const name of ["../x", "a/b", "", "Upper", "abc"]) {
    await assert.rejects(createSessionTmp(layout, name), isInvalid, name);
  }
});

test("지어낸 MCP 서버의 기록에서 메서드 이름만 꺼내고, 기록이 없으면 빈 목록이다", async (t) => {
  const tmp = await fakeTmp();
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const log = join(tmp, "mcp.log");
  assert.deepEqual(await toolLogMethods(log), []);
  await writeFile(
    log,
    "2026-11-29T00:00:00.000Z initialize\n2026-11-29T00:00:01.000Z tools/list\n",
  );
  assert.deepEqual(await toolLogMethods(log), ["initialize", "tools/list"]);
  assert.deepEqual(await toolLogEntries(join(tmp, "none.log")), []);
  await writeFile(
    log,
    "2026-11-29T00:00:00.000Z initialize s-ex\n2026-11-29T00:00:01.000Z tools/list -\n",
  );
  assert.deepEqual(await toolLogEntries(log), [
    { method: "initialize", session: "s-ex", inherited: null },
    { method: "tools/list", session: "-", inherited: null },
  ]);
});

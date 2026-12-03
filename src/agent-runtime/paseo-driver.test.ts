// 첫 실행 조각 A1의 Paseo 구동기를 가짜 SDK와 가짜 명령 실행으로 본다. 네트워크를 쓰지 않고 실제 세션을 띄우지 않는다.
// 식별자, 경로, 주소, 글은 모두 지어낸 것이다. 세션의 임시 폴더는 /private/tmp 아래에 이 테스트가 만든 폴더에만 둔다.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeDriver, openRuntime, paseoDriver, RuntimeError, type Scope } from "./index.ts";
import type { CommandResult, RunCommand } from "./paseo/command.ts";
import { PASEO_VERSION, type PaseoTransport } from "./paseo/connect.ts";
import { REPORT_SERVER, TMP_DIR_MAX_BYTES } from "./paseo/options.ts";
import { DRIVER_SUPPORT_TABLE, SUPPORT_TABLE } from "./paseo/support-table.ts";
import { type DriverApi, paseoDriverWith } from "./paseo-driver.ts";
import { EXECUTION, makeHome, makeWorkspace, startInput } from "./runtime-test-support.ts";

type FakeAgent = {
  id: string;
  labels: Record<string, string>;
  status: string;
  lastError: string | null;
  pendingPermissions: { id: string; name: string; input?: Record<string, unknown> }[];
  timeline: { item: Record<string, unknown> & { type: string }; timestamp: string }[];
  background: { id: string; kind: string; description: string | null }[];
  created: Record<string, unknown>;
};

type FakeDaemon = {
  readonly agents: Map<string, FakeAgent>;
  readonly created: Record<string, unknown>[];
  readonly sent: { agentId: string; text: string; messageId: string | undefined }[];
  readonly responses: { agentId: string; requestId: string; behavior: string }[];
  readonly commands: { file: string; args: readonly string[] }[];
  readonly opens: string[];
  /** 다음 SDK 호출 하나가 던진다 */
  failNext: "create" | "refresh" | "send" | "list" | null;
  version: string;
  statusFails: boolean;
};

let tick = 0;
const stamp = () => {
  tick += 1;
  return new Date(Date.UTC(2026, 11, 1, 0, 0, tick)).toISOString();
};

function fakeDaemon(): {
  daemon: FakeDaemon;
  transport: PaseoTransport<DriverApi>;
  run: RunCommand;
} {
  const daemon: FakeDaemon = {
    agents: new Map(),
    created: [],
    sent: [],
    responses: [],
    commands: [],
    opens: [],
    failNext: null,
    version: PASEO_VERSION,
    statusFails: false,
  };
  let made = 0;
  const fail = (what: FakeDaemon["failNext"]) => {
    if (daemon.failNext === what) {
      daemon.failNext = null;
      throw new Error(`지어낸 SDK 오류(${what})`);
    }
  };
  const snapshot = (agent: FakeAgent) => ({
    agent: {
      id: agent.id,
      status: agent.status,
      labels: { ...agent.labels },
      lastError: agent.lastError,
      activeTurn: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
      pendingPermissions: agent.pendingPermissions.map((item) => ({ ...item })),
    },
    project: null,
  });
  const api = {
    agents: {
      async create(options: Record<string, unknown>) {
        fail("create");
        made += 1;
        const id = `agent-${made}`;
        daemon.created.push(options);
        daemon.agents.set(id, {
          id,
          labels: { ...(options.labels as Record<string, string>) },
          status: "running",
          lastError: null,
          pendingPermissions: [],
          timeline: [
            {
              item: {
                type: "user_message",
                messageId: options.clientMessageId,
                text: options.prompt,
              },
              timestamp: stamp(),
            },
          ],
          background: [],
          created: options,
        });
        return { id };
      },
      async list(options: { filter: { labels: Record<string, string> } }) {
        fail("list");
        const entries = [...daemon.agents.values()]
          .filter((agent) =>
            Object.entries(options.filter.labels).every(([k, v]) => agent.labels[k] === v),
          )
          .map((agent) => ({ agent: { id: agent.id } }));
        return { entries };
      },
      ref(id: string) {
        const agent = () => daemon.agents.get(id);
        return {
          async refresh() {
            fail("refresh");
            const found = agent();
            return found === undefined ? null : snapshot(found);
          },
          async send(text: string, options?: { messageId?: string }) {
            fail("send");
            const found = agent();
            assert.ok(found, "없는 에이전트에 보냈다");
            daemon.sent.push({ agentId: id, text, messageId: options?.messageId });
            found.timeline.push({
              item: { type: "user_message", messageId: options?.messageId, text },
              timestamp: stamp(),
            });
            found.status = "running";
          },
          async respondToPermission(options: {
            requestId: string;
            response: { behavior: string };
          }) {
            daemon.responses.push({
              agentId: id,
              requestId: options.requestId,
              behavior: options.response.behavior,
            });
            const found = agent();
            if (found !== undefined) {
              found.pendingPermissions = found.pendingPermissions.filter(
                (item) => item.id !== options.requestId,
              );
            }
          },
          timeline: {
            // 실제 SDK처럼 끝에서부터 쪽으로 나눠 준다. 커서의 seq는 그 쪽의 첫 칸의 자리다.
            async refetch(options: {
              direction: "tail" | "before";
              cursor?: { epoch: string; seq: number };
              limit: number;
            }) {
              const all = agent()?.timeline ?? [];
              const end = options.direction === "tail" ? all.length : (options.cursor?.seq ?? 0);
              const start = Math.max(0, end - options.limit);
              return {
                entries: all.slice(start, end),
                startCursor: { epoch: "ep-ex", seq: start },
                hasOlder: start > 0,
              };
            },
          },
          backgroundWork: {
            async list() {
              return agent()?.background ?? [];
            },
            async stop(item: { id: string }) {
              const found = agent();
              if (found !== undefined) {
                found.background = found.background.filter((b) => b.id !== item.id);
              }
            },
          },
        };
      },
    },
  };
  const transport: PaseoTransport<DriverApi> = {
    async readStatus() {
      if (daemon.statusFails) {
        throw new Error("지어낸 상태 읽기 실패");
      }
      return { version: daemon.version, serverId: "srv-ex-1" };
    },
    async open(url) {
      daemon.opens.push(url);
      return {
        client: api as unknown as DriverApi,
        serverId: async () => "srv-ex-1",
        close: async () => {},
      };
    },
  };
  const run: RunCommand = async (file, args) => {
    daemon.commands.push({ file, args: [...args] });
    const result: CommandResult = { exitCode: 0, stdout: "", stderr: "" };
    const id = args[1] ?? "";
    if (args[0] === "stop") {
      const found = daemon.agents.get(id);
      if (found !== undefined) {
        found.status = "idle";
      }
    }
    if (args[0] === "delete") {
      daemon.agents.delete(id);
    }
    return result;
  };
  return { daemon, transport, run };
}

type Setup = ReturnType<typeof fakeDaemon> & {
  readonly home: string;
  readonly tmpRoot: string;
  readonly personal: string;
  readonly sleeps: (() => void)[];
  readonly driver: ReturnType<typeof paseoDriverWith>;
  readonly cleanup: () => void;
};

function setup(): Setup {
  const fake = fakeDaemon();
  const { home, cleanup } = makeHome();
  const tmpRoot = mkdtempSync("/private/tmp/aibt-");
  const personal = join(tmpRoot, "p");
  const sleeps: (() => void)[] = [];
  const driver = paseoDriverWith(
    { url: "ws://127.0.0.1:45999/ws", command: "/opt/ex/paseo" },
    {
      transport: fake.transport,
      run: fake.run,
      commandEnv: { PATH: "/usr/bin" },
      userHome: home,
      osTmp: tmpRoot,
      sessionTmpRoot: tmpRoot,
      personalDirs: [personal],
      sleep: () =>
        new Promise((resolve) => {
          sleeps.push(resolve);
        }),
    },
  );
  return {
    ...fake,
    home,
    tmpRoot,
    personal,
    sleeps,
    driver,
    cleanup: () => {
      rmSync(tmpRoot, { recursive: true, force: true });
      cleanup();
    },
  };
}

/** 만들기에 넘긴 값 가운데 테스트가 보는 칸 */
type Created = {
  readonly labels: Record<string, string>;
  readonly clientMessageId: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly config: {
    readonly provider: string;
    readonly systemPrompt: string;
    readonly options: { readonly extraArgs: { readonly settings: string } };
    readonly mcpServers: Record<string, { readonly args: string[] }>;
  };
};

/** 처음 만든 세션의 임시 폴더 */
function tmpOf(s: Setup): string {
  const tmp = (s.daemon.created[0] as Created | undefined)?.env.CLAUDE_CODE_TMPDIR;
  assert.ok(tmp);
  return tmp;
}

const EMPTY: Scope = { read: [], write: [], commands: "none", network: "none", tools: [] };

function launchInput(s: Setup, assignmentId = "as-ex-1") {
  return {
    assignmentId,
    teammate: { id: "tm-ex-1", name: "지어낸 팀원", instructions: "지어낸 지침" },
    instruction: { id: `${assignmentId}-in-1`, text: "지어낸 처음 지시" },
    workspace: makeWorkspace(s.home, `ws-${assignmentId}`),
    scope: EMPTY,
    tools: [],
    execution: EXECUTION,
    inbox: join(s.home, "agent-runtime", "inbox", "ex"),
    home: s.home,
  };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
}

test("A1 paseoDriver의 url 기본값은 ws://127.0.0.1:6767/ws, command는 paseo이고, 준 값이 명령에 그대로 쓰이며 명령은 url의 데몬을 가리킨다", async () => {
  const seen: { file: string; args: readonly string[] }[] = [];
  const refuse: RunCommand = async (file, args) => {
    seen.push({ file, args: [...args] });
    return { exitCode: 1, stdout: "", stderr: "" };
  };
  const { home, cleanup } = makeHome();
  try {
    assert.equal(typeof paseoDriver, "function");
    const internals = { run: refuse, commandEnv: {}, userHome: home, personalDirs: [] };
    await expectCode(paseoDriverWith({}, internals).readState("agent-x"), "unreachable");
    await expectCode(
      paseoDriverWith(
        { url: "ws://127.0.0.1:45123/ws", command: "/opt/ex/paseo" },
        internals,
      ).readState("agent-x"),
      "unreachable",
    );
    assert.deepEqual(seen, [
      { file: "paseo", args: ["daemon", "status", "--json", "--host", "127.0.0.1:6767"] },
      {
        file: "/opt/ex/paseo",
        args: ["daemon", "status", "--json", "--host", "127.0.0.1:45123"],
      },
    ]);
  } finally {
    cleanup();
  }
});

test("A1 띄우기는 배정의 식별자를 꼬리표로 달고 toClaudeOptions의 옵션과 그 세션의 제출함을 받는 보고 도구를 붙여 처음 지시를 보낸다. 같은 배정으로 다시 불리면 있던 세션을 돌려준다", async () => {
  const s = setup();
  try {
    const input = launchInput(s);
    const first = await s.driver.launch(input);
    assert.equal(s.daemon.created.length, 1);
    const created = s.daemon.created[0] as Created;
    assert.equal(created.labels["ai-butler.assignment"], "as-ex-1");
    assert.equal(created.clientMessageId, "as-ex-1-in-1");
    assert.ok(String(created.prompt).startsWith("지어낸 처음 지시"));
    assert.equal(created.cwd, input.workspace);
    assert.equal(created.config.provider, "claude/claude-haiku-5-5");
    assert.equal(created.config.systemPrompt, "지어낸 지침");
    const settings = JSON.parse(created.config.options.extraArgs.settings);
    assert.deepEqual(settings.sandbox.filesystem.allowWrite.slice(0, 1), [input.workspace]);
    const report = created.config.mcpServers[REPORT_SERVER];
    assert.equal(report?.args.at(-1), input.inbox);
    const tmp = tmpOf(s);
    assert.ok(tmp.startsWith(`${s.tmpRoot}/`) && Buffer.byteLength(tmp) <= TMP_DIR_MAX_BYTES);
    assert.ok(existsSync(tmp));
    const again = await s.driver.launch(input);
    assert.deepEqual(again, first);
    assert.equal(s.daemon.created.length, 1);
  } finally {
    s.cleanup();
  }
});

test("A1 전하기는 지시의 식별자를 남겨 전하고, 같은 식별자로 다시 불리면 다시 전하지 않는다. 임시 폴더가 없으면 다시 만든다", async () => {
  const s = setup();
  try {
    const { sessionRef } = await s.driver.launch(launchInput(s));
    const tmp = tmpOf(s);
    rmSync(tmp, { recursive: true });
    const agent = s.daemon.agents.get(sessionRef);
    assert.ok(agent);
    agent.status = "idle";
    await s.driver.deliver({ sessionRef, instructionId: "in-2", text: "둘째" });
    await s.driver.deliver({ sessionRef, instructionId: "in-2", text: "둘째" });
    assert.deepEqual(s.daemon.sent, [{ agentId: sessionRef, text: "둘째", messageId: "in-2" }]);
    assert.ok(existsSync(tmp));
  } finally {
    s.cleanup();
  }
});

test("A1 타임라인이 길어도(4,001칸) 쉬는 세션에 처음 쓰는 식별자의 지시는 한 번 전해지고, 이미 타임라인에 있는 식별자의 지시는 전하지 않는다", async () => {
  const s = setup();
  try {
    const { sessionRef } = await s.driver.launch(launchInput(s));
    const agent = s.daemon.agents.get(sessionRef);
    assert.ok(agent);
    agent.status = "idle";
    // 처음 지시(맨 앞 칸) 뒤에 팀원의 말 4,000칸을 둔다.
    for (let index = 0; index < 4_000; index += 1) {
      agent.timeline.push({
        item: { type: "assistant_message", messageId: `m-${index}`, text: "지어낸 말" },
        timestamp: stamp(),
      });
    }
    assert.equal(agent.timeline.length, 4_001);
    const first = agent.timeline[0]?.item.messageId;
    assert.equal(typeof first, "string");
    await s.driver.deliver({
      sessionRef,
      instructionId: String(first),
      text: "다시 보낸 처음 지시",
    });
    assert.deepEqual(s.daemon.sent, [], "타임라인 맨 앞에 있는 식별자는 다시 전하지 않는다");
    await s.driver.deliver({ sessionRef, instructionId: "in-fresh", text: "새 지시" });
    assert.deepEqual(s.daemon.sent, [
      { agentId: sessionRef, text: "새 지시", messageId: "in-fresh" },
    ]);
  } finally {
    s.cleanup();
  }
});

test("A1 상태 읽기는 주 실행과 백그라운드 실행이 멎었는지, 마지막 말, 마지막으로 움직인 시각, 오류를 돌려주고, 데몬에 없으면 없음이다", async () => {
  const s = setup();
  try {
    const { sessionRef } = await s.driver.launch(launchInput(s));
    const agent = s.daemon.agents.get(sessionRef);
    assert.ok(agent);
    agent.background.push({ id: "bg-1", kind: "shell", description: null });
    agent.timeline.push({
      item: { type: "assistant_message", messageId: "m1", text: "끝" },
      timestamp: "2026-12-01T01:00:00.000Z",
    });
    const running = await s.driver.readState(sessionRef);
    assert.deepEqual(running, {
      exists: true,
      mainStopped: false,
      backgroundStopped: false,
      lastMessage: "끝",
      lastActivityAt: "2026-12-01T01:00:00.000Z",
      error: null,
    });
    agent.status = "error";
    agent.lastError = "지어낸 오류";
    agent.background = [];
    const failed = await s.driver.readState(sessionRef);
    assert.equal(failed.exists && failed.error, "지어낸 오류");
    assert.equal(failed.exists && failed.mainStopped && failed.backgroundStopped, true);
    s.daemon.agents.delete(sessionRef);
    assert.deepEqual(await s.driver.readState(sessionRef), { exists: false });
  } finally {
    s.cleanup();
  }
});

test("A1 권한 요청은 런타임이 그 세션의 범위와 작업 폴더로 판정해 답하고 구동기가 그 답을 실행 도구에 돌려준다. 범위 밖과 판정할 세션을 찾지 못한 요청은 거부한다", async () => {
  const s = setup();
  const runtime = openRuntime({ driver: s.driver, home: s.home });
  try {
    const workspace = makeWorkspace(s.home, "ws-perm");
    await runtime.start(startInput("as-ex-1", workspace));
    const [agent] = [...s.daemon.agents.values()];
    assert.ok(agent);
    agent.pendingPermissions.push(
      { id: "p-in", name: "Read", input: { file_path: join(workspace, "a.txt") } },
      { id: "p-out", name: "Read", input: { file_path: "/private/etc/hosts" } },
    );
    const stranger = s.daemon.agents.get(
      (await s.driver.launch(launchInput(s, "as-ex-9"))).sessionRef,
    );
    assert.ok(stranger);
    stranger.pendingPermissions.push({
      id: "p-stranger",
      name: "Read",
      input: { file_path: join(workspace, "a.txt") },
    });
    await runtime.sessions();
    await s.driver.readState(stranger.id);
    assert.deepEqual(
      s.daemon.responses.map((r) => [r.requestId, r.behavior]),
      [
        ["p-in", "allow"],
        ["p-out", "deny"],
        ["p-stranger", "deny"],
      ],
    );
  } finally {
    await runtime.close();
    s.cleanup();
  }
});

test("A1 지켜보는 세션의 권한 요청은 상태를 읽지 않아도 정해 둔 간격으로 살펴 답한다", async () => {
  const s = setup();
  const runtime = openRuntime({ driver: s.driver, home: s.home });
  try {
    await runtime.start(startInput("as-ex-1", makeWorkspace(s.home, "ws-poll")));
    const [agent] = [...s.daemon.agents.values()];
    assert.ok(agent);
    agent.pendingPermissions.push({
      id: "p-1",
      name: "WebFetch",
      input: { url: "https://ex.invalid" },
    });
    for (let round = 0; round < 20 && s.daemon.responses.length === 0; round += 1) {
      s.sleeps.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(s.daemon.responses, [
      { agentId: agent.id, requestId: "p-1", behavior: "deny" },
    ]);
  } finally {
    await runtime.close();
    s.sleeps.shift()?.();
    s.cleanup();
  }
});

test("A1 데몬에 닿지 못하면 unreachable, 닿은 뒤 응답을 잃으면 unknown_outcome, 버전이 다르면 version_mismatch이고, 연결은 처음 부를 때 맺고 끊긴 뒤의 호출에서 다시 맺는다", async () => {
  const s = setup();
  try {
    assert.deepEqual(s.daemon.opens, [], "만들 때는 연결하지 않는다");
    s.daemon.statusFails = true;
    await expectCode(s.driver.launch(launchInput(s)), "unreachable");
    s.daemon.statusFails = false;
    s.daemon.version = "0.0.1";
    await expectCode(s.driver.launch(launchInput(s, "as-ex-2")), "version_mismatch");
    assert.deepEqual(s.daemon.opens, []);
    s.daemon.version = PASEO_VERSION;
    s.daemon.failNext = "create";
    await expectCode(s.driver.launch(launchInput(s, "as-ex-3")), "unknown_outcome");
    assert.equal(s.daemon.opens.length, 1);
    s.daemon.failNext = "refresh";
    await expectCode(s.driver.readState("agent-x"), "unreachable");
    assert.equal(s.daemon.opens.length, 2, "실패한 연결을 버리고 다시 맺었다");
    const { sessionRef } = await s.driver.launch(launchInput(s, "as-ex-4"));
    assert.equal(s.daemon.opens.length, 3);
    s.daemon.failNext = "send";
    const agent = s.daemon.agents.get(sessionRef);
    assert.ok(agent);
    agent.status = "idle";
    await expectCode(
      s.driver.deliver({ sessionRef, instructionId: "in-2", text: "둘째" }),
      "unknown_outcome",
    );
  } finally {
    s.cleanup();
  }
});

test("A1 멈춤 요청은 paseo stop을 url의 데몬에 부르고 백그라운드 실행을 멈추며, 지우기는 paseo delete로 지우고 세션의 임시 폴더를 지운다", async () => {
  const s = setup();
  try {
    const { sessionRef } = await s.driver.launch(launchInput(s));
    const tmp = tmpOf(s);
    const agent = s.daemon.agents.get(sessionRef);
    assert.ok(agent);
    agent.background.push({ id: "bg-1", kind: "shell", description: null });
    await s.driver.requestStop(sessionRef);
    assert.deepEqual(agent.background, []);
    await s.driver.remove(sessionRef);
    assert.deepEqual(
      s.daemon.commands.map((c) => [c.file, ...c.args]),
      [
        ["/opt/ex/paseo", "stop", sessionRef, "--host", "127.0.0.1:45999"],
        ["/opt/ex/paseo", "delete", sessionRef, "--host", "127.0.0.1:45999"],
      ],
    );
    assert.equal(s.daemon.agents.has(sessionRef), false);
    assert.equal(existsSync(tmp), false);
    await s.driver.remove(sessionRef);
  } finally {
    s.cleanup();
  }
});

test("A1 구동기의 지원 표에는 구동기를 거쳐 확인한 줄만 있고, 네트워크와 추가 도구의 줄은 없다", () => {
  const s = setup();
  try {
    const shape = (r: { commands: string; network: string; tools: boolean; folders: boolean }) =>
      `${r.commands}/${r.network}/${r.tools}/${r.folders}`;
    assert.deepEqual(s.driver.supportTable.map(shape), DRIVER_SUPPORT_TABLE.map(shape));
    for (const row of s.driver.supportTable) {
      assert.equal(row.network, "none");
      assert.equal(row.tools, false);
    }
    assert.ok(SUPPORT_TABLE.some((r) => r.network !== "none" || r.tools));
  } finally {
    s.cleanup();
  }
});

test("A1 더 막을 폴더가 절대 경로가 아니거나 패턴 글자가 있거나 명령이 읽어야 하는 자리를 품으면 invalid_argument다", () => {
  for (const dir of ["relative/dir", "/Users/ex/*", "/", "/System", "/private"]) {
    assert.throws(
      () => paseoDriver({ privateDirs: [dir] }),
      (error: unknown) => error instanceof RuntimeError && error.code === "invalid_argument",
      dir,
    );
  }
  assert.equal(fakeDriver().supportTable.length, SUPPORT_TABLE.length);
});

test("B0 find는 배정의 꼬리표로 세션을 찾아 그 식별자를 주고 없으면 null이며, delivered는 타임라인에서 지시의 식별자를 찾아 전해졌는지 주고 세션이 없으면 false다. 둘 다 아무것도 바꾸지 않는다", async () => {
  const s = setup();
  try {
    const { sessionRef } = await s.driver.launch(launchInput(s));
    assert.equal(await s.driver.find("as-ex-1"), sessionRef);
    assert.equal(await s.driver.find("as-ex-none"), null);
    assert.equal(await s.driver.delivered(sessionRef, "as-ex-1-in-1"), true);
    assert.equal(await s.driver.delivered(sessionRef, "in-2"), false);
    assert.equal(s.daemon.created.length, 1);
    assert.deepEqual(s.daemon.sent, []);
    s.daemon.agents.delete(sessionRef);
    assert.equal(await s.driver.delivered(sessionRef, "as-ex-1-in-1"), false);
    s.daemon.failNext = "refresh";
    await expectCode(s.driver.delivered(sessionRef, "as-ex-1-in-1"), "unreachable");
    s.daemon.failNext = "list";
    await expectCode(s.driver.find("as-ex-1"), "unreachable");
  } finally {
    s.cleanup();
  }
});

test("B0 check는 닿으면 돌아오고, 닿지 못하면 unreachable, 버전이 다르면 version_mismatch다. 맺어 둔 연결의 읽기가 실패하면 다시 맺어 버전을 본다", async () => {
  const s = setup();
  try {
    await s.driver.check();
    s.daemon.statusFails = true;
    s.daemon.failNext = "list";
    await expectCode(s.driver.check(), "unreachable");
    s.daemon.statusFails = false;
    await s.driver.check();
    s.daemon.version = "0.0.1";
    s.daemon.failNext = "list";
    await expectCode(s.driver.check(), "version_mismatch");
    s.daemon.version = PASEO_VERSION;
    await s.driver.check();
  } finally {
    s.cleanup();
  }
});

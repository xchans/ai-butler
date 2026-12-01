// 에이전트 만들기, 지시 보내기, 권한 요청에 답하기, 상태 읽기, 지우기 호출을 주입한 가짜 클라이언트와 가짜 명령 실행으로 본다.
// 식별자, 경로, 주소, 글은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PaseoAgent,
  PaseoAgentBackgroundWorkItem,
  PaseoAgentCreateOptions,
  PaseoAgentPermissionResponse,
  PaseoAgentRefetchResult,
  PaseoAgentSendOptions,
  PaseoAgentTimelineRefetchOptions,
} from "@getpaseo/client";
import { RuntimeError } from "../errors.ts";
import {
  type AgentsApi,
  ASSIGNMENT_LABEL,
  type CreateAgentInput,
  createAgent,
  deleteAgent,
  instructionIdsOf,
  lastMessageOf,
  readAgentState,
  readTimeline,
  respondToPermission,
  sendInstruction,
  type TimelineEntry,
} from "./calls.ts";
import type { CommandResult, PaseoCli } from "./command.ts";

type FakeState = {
  readonly created: PaseoAgentCreateOptions[];
  readonly responses: {
    agentId: string;
    requestId: string;
    response: PaseoAgentPermissionResponse;
  }[];
  /** 데몬에 있는 에이전트의 식별자 */
  readonly existing: Set<string>;
  readonly refreshed: string[];
  readonly sent: { agentId: string; text: string; options: PaseoAgentSendOptions | undefined }[];
  readonly refetches: PaseoAgentTimelineRefetchOptions[];
  /** 에이전트의 스냅샷에 덮어쓸 값 */
  agent: Partial<PaseoAgent>;
  /** 타임라인. 쪽의 크기로 잘라 돌려준다 */
  timeline: TimelineEntry[];
  background: PaseoAgentBackgroundWorkItem[];
  /** 만들기가 던질 오류 */
  createError: unknown;
};

/** 가짜 클라이언트. 실제 스냅샷 대신 식별자만 든 값을 돌려준다. */
function fakeApi(existing: string[] = []): { api: AgentsApi; state: FakeState } {
  const state: FakeState = {
    created: [],
    responses: [],
    existing: new Set(existing),
    refreshed: [],
    sent: [],
    refetches: [],
    agent: {},
    timeline: [],
    background: [],
    createError: null,
  };
  const api: AgentsApi = {
    agents: {
      create: async (options) => {
        state.created.push(options);
        if (state.createError !== null) {
          throw state.createError;
        }
        const id = `ag-ex-${state.created.length.toString().padStart(4, "0")}`;
        state.existing.add(id);
        return { id };
      },
      ref: (id) => ({
        respondToPermission: async ({ requestId, response }) => {
          state.responses.push({ agentId: id, requestId, response });
        },
        refresh: async () => {
          state.refreshed.push(id);
          return state.existing.has(id)
            ? ({ agent: { id, ...state.agent } } as PaseoAgentRefetchResult)
            : null;
        },
        send: async (text, options) => {
          state.sent.push({ agentId: id, text, options });
        },
        timeline: {
          refetch: async (options = {}) => {
            state.refetches.push(options);
            const limit = options.limit ?? 50;
            const end =
              options.direction === "before" && options.cursor
                ? options.cursor.seq
                : state.timeline.length;
            const start = Math.max(0, end - limit);
            return {
              entries: state.timeline.slice(start, end),
              startCursor: start < end ? { epoch: "ep-ex", seq: start } : null,
              hasOlder: start > 0,
            };
          },
        },
        backgroundWork: { list: async () => state.background },
      }),
    },
  };
  return { api, state };
}

/** 가짜 명령 실행. 부른 인자를 남기고, `onRun`으로 데몬의 상태를 바꿀 수 있다. */
function fakeCli(
  onRun: (args: readonly string[]) => CommandResult = () => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
  }),
): { cli: PaseoCli; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    cli: {
      command: "/ex/bin/paseo",
      env: { PASEO_HOME: "/tmp/ex-paseo-home" },
      run: async (file, args) => {
        calls.push([file, ...args]);
        return onRun(args);
      },
    },
  };
}

function isCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof RuntimeError && error.code === code;
}

const INPUT: CreateAgentInput = {
  assignmentId: "as-ex-0001",
  cwd: "/tmp/ex-butler/workspaces/ws-ex",
  model: "claude/claude-haiku-5-5",
  modeId: "default",
  systemPrompt: "지어낸 팀원의 지침",
  prompt: "지어낸 처음 지시",
  instructionId: "in-ex-0001",
  title: "지어낸 제목",
  env: { CLAUDE_CONFIG_DIR: "/tmp/ex-claude" },
  options: { disallowedTools: ["Bash"] },
  labels: { "ai-butler.verify-run": "run-ex" },
};

test("에이전트를 만들 때 배정의 식별자를 꼬리표로 달고 넘긴 값을 그대로 SDK에 넘긴다", async () => {
  const { api, state } = fakeApi();
  const created = await createAgent(api, INPUT);
  assert.deepEqual(created, { agentId: "ag-ex-0001" });
  assert.deepEqual(state.created, [
    {
      config: {
        provider: "claude/claude-haiku-5-5",
        modeId: "default",
        systemPrompt: "지어낸 팀원의 지침",
        options: { disallowedTools: ["Bash"] },
      },
      cwd: "/tmp/ex-butler/workspaces/ws-ex",
      prompt: "지어낸 처음 지시",
      clientMessageId: "in-ex-0001",
      title: "지어낸 제목",
      env: { CLAUDE_CONFIG_DIR: "/tmp/ex-claude" },
      labels: { "ai-butler.verify-run": "run-ex", [ASSIGNMENT_LABEL]: "as-ex-0001" },
    },
  ]);
});

test("에이전트를 만들 값이 비었거나 배정의 꼬리표를 덮으려 하면 invalid_argument이고 SDK를 부르지 않는다", async () => {
  const { api, state } = fakeApi();
  for (const key of [
    "assignmentId",
    "cwd",
    "model",
    "modeId",
    "prompt",
    "instructionId",
    "title",
  ] as const) {
    await assert.rejects(
      createAgent(api, { ...INPUT, [key]: " " }),
      isCode("invalid_argument"),
      key,
    );
  }
  await assert.rejects(
    createAgent(api, { ...INPUT, labels: { [ASSIGNMENT_LABEL]: "as-ex-other" } }),
    isCode("invalid_argument"),
  );
  assert.deepEqual(state.created, []);
});

test("권한 요청에 허용과 까닭이 있는 거부로 답하고, 거부는 턴을 끊지 않는다", async () => {
  const { api, state } = fakeApi();
  await respondToPermission(api, {
    agentId: "ag-ex-0001",
    requestId: "perm-ex-1",
    decision: { behavior: "allow" },
  });
  await respondToPermission(api, {
    agentId: "ag-ex-0001",
    requestId: "perm-ex-2",
    decision: { behavior: "deny", message: "범위 밖이다. 필요하면 보고 도구로 질문한다" },
  });
  assert.deepEqual(state.responses, [
    { agentId: "ag-ex-0001", requestId: "perm-ex-1", response: { behavior: "allow" } },
    {
      agentId: "ag-ex-0001",
      requestId: "perm-ex-2",
      response: {
        behavior: "deny",
        message: "범위 밖이다. 필요하면 보고 도구로 질문한다",
        interrupt: false,
      },
    },
  ]);
});

test("권한 요청의 식별자가 비었거나 거부에 까닭이 없으면 invalid_argument이고 답하지 않는다", async () => {
  const { api, state } = fakeApi();
  const cases = [
    { agentId: "", requestId: "perm-ex-1", decision: { behavior: "allow" } as const },
    { agentId: "ag-ex-0001", requestId: " ", decision: { behavior: "allow" } as const },
    {
      agentId: "ag-ex-0001",
      requestId: "perm-ex-1",
      decision: { behavior: "deny", message: "  " } as const,
    },
  ];
  for (const input of cases) {
    await assert.rejects(respondToPermission(api, input), isCode("invalid_argument"));
  }
  assert.deepEqual(state.responses, []);
});

test("에이전트를 지울 때 paseo delete <전체 식별자> --host <주소>를 부르고 SDK로 없어진 것을 확인한다", async () => {
  const { api, state } = fakeApi(["ag-ex-0001-full-id"]);
  const { cli, calls } = fakeCli((args) => {
    state.existing.delete(args[1] ?? "");
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  const result = await deleteAgent(api, cli, {
    url: "ws://127.0.0.1:47001/ws",
    agentId: "ag-ex-0001-full-id",
  });
  assert.deepEqual(result, { alreadyGone: false });
  assert.deepEqual(calls, [
    ["/ex/bin/paseo", "delete", "ag-ex-0001-full-id", "--host", "127.0.0.1:47001"],
  ]);
  assert.deepEqual(state.refreshed, ["ag-ex-0001-full-id", "ag-ex-0001-full-id"]);
});

test("이미 없는 에이전트를 지우라고 하면 명령을 부르지 않고 성공이다", async () => {
  const { api } = fakeApi();
  const { cli, calls } = fakeCli();
  const result = await deleteAgent(api, cli, {
    url: "ws://127.0.0.1:47001/ws",
    agentId: "ag-ex-gone",
  });
  assert.deepEqual(result, { alreadyGone: true });
  assert.deepEqual(calls, []);
});

test("명령이 성공했다고 끝나도 SDK에 에이전트가 남아 있으면 지우지 못한 것으로 던진다", async () => {
  const { api } = fakeApi(["ag-ex-stays"]);
  const { cli } = fakeCli();
  await assert.rejects(
    deleteAgent(api, cli, { url: "ws://127.0.0.1:47001/ws", agentId: "ag-ex-stays" }),
    (error: unknown) =>
      isCode("unreachable")(error) && (error as RuntimeError).target === "ag-ex-stays",
  );
});

test("명령이 실패로 끝나도 SDK로 없어진 것이 확인되면 지운 것이다", async () => {
  const { api, state } = fakeApi(["ag-ex-0002"]);
  const { cli } = fakeCli((args) => {
    state.existing.delete(args[1] ?? "");
    return { exitCode: 1, stdout: '{"error":{"code":"AGENT_NOT_FOUND"}}', stderr: "" };
  });
  const result = await deleteAgent(api, cli, {
    url: "ws://127.0.0.1:47001/ws",
    agentId: "ag-ex-0002",
  });
  assert.deepEqual(result, { alreadyGone: false });
});

test("지울 에이전트의 식별자가 비었거나 주소가 ws://host:port/ws 꼴이 아니면 명령을 부르지 않는다", async () => {
  const { api } = fakeApi(["ag-ex-0003"]);
  const { cli, calls } = fakeCli();
  await assert.rejects(
    deleteAgent(api, cli, { url: "ws://127.0.0.1:47001/ws", agentId: "" }),
    isCode("invalid_argument"),
  );
  await assert.rejects(
    deleteAgent(api, cli, { url: "127.0.0.1:47001", agentId: "ag-ex-0003" }),
    isCode("invalid_argument"),
  );
  assert.deepEqual(calls, []);
});

/** 지어낸 타임라인의 칸. */
function entry(item: { type: string } & Record<string, unknown>, at: number): TimelineEntry {
  return {
    item,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString(),
    turnId: "t-ex",
  };
}

const SECRET = "ex-secret-value-0451";

test("자격 증명은 에이전트를 만드는 호출의 연결 설정에만 들어가고 꼬리표와 오류의 글에 남지 않는다", async () => {
  const { api, state } = fakeApi();
  const withTool: CreateAgentInput = {
    ...INPUT,
    mcpServers: {
      extool: { type: "stdio", command: "/ex/bin/tool", args: [], env: { EX_KEY: SECRET } },
    },
  };
  await createAgent(api, withTool);
  const sent = state.created[0];
  assert.deepEqual(sent?.config.mcpServers, withTool.mcpServers);
  assert.equal(JSON.stringify(sent?.labels).includes(SECRET), false);
  assert.equal(JSON.stringify(sent?.title).includes(SECRET), false);
  state.createError = new Error(`데몬이 거부했다: env EX_KEY=${SECRET}`);
  await assert.rejects(
    createAgent(api, withTool),
    (error: unknown) =>
      error instanceof Error && !error.message.includes(SECRET) && error.message.includes("<가림>"),
  );
  // 문자열 예외, cause와 추가 칸에 든 값, JSON 안에서 이스케이프된 값도 밖으로 나가지 않는다.
  const quoted = 'ex-"quoted"\\secret';
  const withQuoted: CreateAgentInput = {
    ...INPUT,
    mcpServers: {
      extool: { type: "http", url: "http://ex.test", headers: { Authorization: quoted } },
      other: { type: "stdio", command: "/ex/t", args: [], env: { EX_KEY: SECRET } },
    },
  };
  const rich = Object.assign(new Error(`설정 ${JSON.stringify({ h: quoted })}`), {
    cause: new Error(SECRET),
    request: { env: { EX_KEY: SECRET } },
    code: "EX_DENIED",
  });
  for (const thrown of [`문자열 예외 ${SECRET}`, rich]) {
    state.createError = thrown;
    await assert.rejects(createAgent(api, withQuoted), (error: unknown) => {
      assert.ok(error instanceof Error);
      const all = JSON.stringify({
        message: error.message,
        cause: String((error as { cause?: unknown }).cause),
        rest: { ...error },
        stack: error.stack,
      });
      assert.equal(all.includes(SECRET), false, all);
      assert.equal(all.includes("quoted"), false, all);
      assert.equal(error.message.includes("<가림>"), true);
      return true;
    });
  }
  assert.equal(
    await createAgent(api, withQuoted).catch((error: { code?: unknown }) => error.code),
    "EX_DENIED",
  );
  await assert.rejects(
    createAgent(api, { ...withTool, assignmentId: "" }),
    (error: unknown) => error instanceof RuntimeError && !error.message.includes(SECRET),
  );
});

test("지시를 보낼 때 지시의 식별자를 messageId로 함께 넘긴다", async () => {
  const { api, state } = fakeApi(["ag-ex-0001"]);
  await sendInstruction(api, {
    agentId: "ag-ex-0001",
    instructionId: "in-ex-0002",
    text: "지어낸 지시",
  });
  assert.deepEqual(state.sent, [
    { agentId: "ag-ex-0001", text: "지어낸 지시", options: { messageId: "in-ex-0002" } },
  ]);
});

test("지시를 보낼 값이 비면 invalid_argument이고 보내지 않는다", async () => {
  const { api, state } = fakeApi(["ag-ex-0001"]);
  for (const input of [
    { agentId: "", instructionId: "in-ex-1", text: "글" },
    { agentId: "ag-ex-0001", instructionId: " ", text: "글" },
    { agentId: "ag-ex-0001", instructionId: "in-ex-1", text: "" },
  ]) {
    await assert.rejects(sendInstruction(api, input), isCode("invalid_argument"));
  }
  assert.deepEqual(state.sent, []);
});

test("타임라인을 오래된 쪽으로 넘겨 처음부터 차례대로 읽고, 쪽 수를 넘으면 다 읽지 못했다고 알린다", async () => {
  const { api, state } = fakeApi(["ag-ex-0001"]);
  state.timeline = Array.from({ length: 7 }, (_, at) =>
    entry({ type: "user_message", text: `지시 ${at}`, messageId: `in-ex-${at}` }, at),
  );
  const all = await readTimeline(api, "ag-ex-0001", { pageSize: 3 });
  assert.equal(all.complete, true);
  assert.deepEqual(
    instructionIdsOf(all.entries),
    [0, 1, 2, 3, 4, 5, 6].map((at) => `in-ex-${at}`),
  );
  assert.deepEqual(
    state.refetches.map((options) => options.direction),
    ["tail", "before", "before"],
  );
  const part = await readTimeline(api, "ag-ex-0001", { pageSize: 3, pageLimit: 2 });
  assert.equal(part.complete, false);
  assert.deepEqual(
    instructionIdsOf(part.entries),
    [1, 2, 3, 4, 5, 6].map((at) => `in-ex-${at}`),
  );
});

test("마지막 말은 마지막 팀원의 말이고 같은 식별자의 조각을 잇는다", () => {
  assert.equal(lastMessageOf([]), null);
  assert.equal(
    lastMessageOf([
      entry({ type: "assistant_message", text: "앞선 말", messageId: "m-1" }, 0),
      entry({ type: "tool_call", name: "Read" }, 1),
      entry({ type: "assistant_message", text: "마지막 ", messageId: "m-2" }, 2),
      entry({ type: "assistant_message", text: "말", messageId: "m-2" }, 3),
      entry({ type: "user_message", text: "다음 지시", messageId: "in-ex-9" }, 4),
    ]),
    "마지막 말",
  );
});

test("상태를 읽으면 주 실행이 멎었는지, 남은 백그라운드 실행, 마지막 말, 마지막으로 움직인 시각, 오류가 나온다", async () => {
  const { api, state } = fakeApi(["ag-ex-0001"]);
  state.agent = {
    status: "idle",
    activeTurn: null,
    updatedAt: "2026-01-01T00:10:00.000Z",
    lastError: null,
    pendingPermissions: [],
  } as unknown as Partial<PaseoAgent>;
  state.timeline = [
    entry({ type: "user_message", text: "지시", messageId: "in-ex-0001" }, 1),
    entry({ type: "assistant_message", text: "끝냈다", messageId: "m-1" }, 2),
  ];
  state.background = [
    {
      id: "bg-ex-1",
      kind: "shell",
      description: "지어낸 백그라운드",
      startedAt: "2026-01-01T00:00:01.000Z",
    },
  ] as PaseoAgentBackgroundWorkItem[];
  const read = await readAgentState(api, "ag-ex-0001");
  assert.deepEqual(read, {
    status: "idle",
    mainStopped: true,
    background: [{ id: "bg-ex-1", kind: "shell", description: "지어낸 백그라운드" }],
    lastMessage: "끝냈다",
    lastActivityAt: "2026-01-01T00:00:02.000Z",
    error: null,
    pendingPermissions: [],
    instructionIds: ["in-ex-0001"],
    timelineComplete: true,
  });
  state.agent = { ...state.agent, status: "running" } as Partial<PaseoAgent>;
  assert.equal((await readAgentState(api, "ag-ex-0001"))?.mainStopped, false);
  state.agent = {
    ...state.agent,
    status: "idle",
    activeTurn: { id: "turn-ex" },
  } as unknown as Partial<PaseoAgent>;
  assert.equal((await readAgentState(api, "ag-ex-0001"))?.mainStopped, false);
  state.agent = {
    ...state.agent,
    status: "error",
    activeTurn: null,
    lastError: "지어낸 오류",
  } as Partial<PaseoAgent>;
  state.timeline = [];
  const failed = await readAgentState(api, "ag-ex-0001");
  assert.equal(failed?.error, "지어낸 오류");
  assert.equal(failed?.lastActivityAt, "2026-01-01T00:10:00.000Z");
  assert.equal(failed?.lastMessage, null);
});

test("데몬에 없는 에이전트의 상태는 null이고 식별자가 비면 invalid_argument다", async () => {
  const { api } = fakeApi();
  assert.equal(await readAgentState(api, "ag-ex-gone"), null);
  await assert.rejects(readAgentState(api, ""), isCode("invalid_argument"));
});

test("B05 타임라인이 더 있다고 하는데 이어 읽을 자리가 없으면 끝까지 읽지 못한 것이다", async () => {
  const { api } = fakeApi(["ag-ex-0001"]);
  const ref = api.agents.ref("ag-ex-0001");
  const broken: AgentsApi = {
    agents: {
      ...api.agents,
      ref: () => ({
        ...ref,
        timeline: {
          refetch: async () => ({
            entries: [entry({ type: "user_message", text: "지시", messageId: "in-ex-9" }, 9)],
            startCursor: null,
            hasOlder: true,
          }),
        },
      }),
    },
  };
  const read = await readTimeline(broken, "ag-ex-0001");
  assert.equal(read.complete, false);
  assert.equal(read.entries.length, 1);
});

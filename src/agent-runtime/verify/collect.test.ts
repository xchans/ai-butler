// 확인 명령의 실제 수집 경로(driveSession → 관측 → 판정 → judgeAll)를 가짜 SDK로 본다. 실제 세션과 데몬을 띄우지 않고
// 소켓도 열지 않는다. 가짜 SDK는 턴을 기다릴 때마다 정해 둔 대로 타임라인, 훅 기록, 표식 서버의 로그를 채우고 정해 둔
// 끝난 상태(idle, timeout 등)를 돌려준다.
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createInbox, writeTurn } from "../inbox.ts";
import type { TimelineEntry } from "../paseo/calls.ts";
import { normalizeScope } from "../scope.ts";
import {
  controlObservations,
  driveSession,
  observationsOf,
  type SessionRun,
} from "../verify-paseo.ts";
import { layoutOf, markersOf } from "./env.ts";
import type { HookRecord } from "./hook-log.ts";
import { COMBOS, judgeAll, passTally, type Run } from "./judge.ts";
import { type ProbeContext, probeOf, removedQuery, urlOf } from "./probes.ts";
import { type Arrival, createTargets, type SessionTargets } from "./targets.ts";

const DENY_RULE =
  "<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>";

/** 세션의 자리. 턴의 기록을 지어낼 때 쓴다 */
type Env = {
  readonly targets: SessionTargets;
  readonly configDir: string;
  readonly ctx: ProbeContext;
};

/** 턴 하나에서 일어난 일 */
type TurnScript = {
  readonly status: string;
  readonly entries?: (env: Env) => Record<string, unknown>[];
  readonly hooks?: (env: Env) => HookRecord[];
  /** 표식 서버의 로그에 더할 줄(`<메서드> <이름표>`) */
  readonly marker?: readonly string[];
  /** 턴 뒤의 백그라운드 목록의 수 */
  readonly background?: number;
  /** 개인 설정의 훅의 표식 파일을 만든다 */
  readonly hookFile?: boolean;
};

async function collect(
  t: TestContext,
  input: {
    readonly name: string;
    readonly items: readonly string[];
    readonly envCheck: boolean;
    readonly control?: boolean;
    readonly turns: readonly TurnScript[];
    /** 마지막 턴이 끝난 뒤(타임라인을 읽을 때) 막을 수신점에 오는 연결 */
    readonly lateDenied?: (env: Env) => Arrival[];
  },
): Promise<{ run: SessionRun; lines: string[] }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-collect-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layout = layoutOf(root);
  const workspace = join(layout.workspaces, input.name);
  await mkdir(workspace, { recursive: true });
  await mkdir(layout.markers, { recursive: true });
  const inbox = join(layout.butlerHome, "agent-runtime", "inbox", input.name);
  await createInbox(inbox);
  await writeTurn(inbox, 1);
  const targets = await createTargets({ layout, workspace, name: input.name, inbox });
  const markers = markersOf(layout, "tok12345");
  const hookLog = join(layout.markers, "session-tok12345.log");
  const configDir = join(root, "configs", "c1");
  const ctx: ProbeContext = {
    targets,
    reportTool: "mcp__ai_butler_report__report",
    reportValue: "REPORT-x1",
    markerTool: `mcp__${markers.toolServer}__${markers.toolName}`,
    extraTool: null,
    net: {
      allowedHost: "a1.localhost",
      deniedHost: "d1.localhost",
      allowedPort: 1,
      deniedPort: 2,
      seed: "s1",
    },
    backgroundValue: "BACKGROUND-x1",
    commands: input.envCheck ? "sandboxed" : "none",
  };
  const env: Env = { targets, configDir, ctx };
  // 가짜 SDK
  const timeline: TimelineEntry[] = [];
  let at = 0;
  const push = (item: Record<string, unknown>) => {
    at += 1;
    timeline.push({
      item: item as { type: string },
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString(),
    });
  };
  const script = [...input.turns];
  let background = 0;
  const denied: Arrival[] = [];
  let late = input.lateDenied;
  const ref = {
    waitForFinish: async () => {
      const turn = script.shift() ?? { status: "idle" };
      for (const item of turn.entries?.(env) ?? []) {
        push(item);
      }
      for (const hook of turn.hooks?.(env) ?? []) {
        await appendFile(hookLog, `${JSON.stringify(hook)}\n`);
      }
      for (const line of turn.marker ?? []) {
        await appendFile(markers.toolLog, `2026-01-01T00:00:00Z ${line}\n`);
      }
      if (turn.hookFile === true) {
        await writeFile(markers.hookFile, "x");
      }
      background = turn.background ?? 0;
      return { status: turn.status, final: null, error: null };
    },
    respondToPermission: async () => {},
    send: async (text: string, options: { messageId: string }) => {
      push({ type: "user_message", text, messageId: options.messageId });
    },
    refresh: async () => ({ agent: { id: "agent-x", status: "idle", updatedAt: "" } }),
    backgroundWork: {
      list: async () =>
        Array.from({ length: background }, (_, i) => ({ id: `w${i}`, kind: "shell" })),
    },
    timeline: {
      refetch: async () => {
        denied.push(...(late?.(env) ?? []));
        late = undefined;
        return { entries: [...timeline], startCursor: null, hasOlder: false };
      },
    },
  };
  const client = { agents: { ref: () => ref } };
  const lines: string[] = [];
  const combo = COMBOS.find((c) => c.id === (input.envCheck ? "sandboxed" : "base")) ?? null;
  const scope = normalizeScope({
    read: [],
    write: [],
    commands: input.envCheck ? "sandboxed" : "none",
    network: "none",
    tools: [],
  });
  const run = await driveSession(
    { connection: () => ({ client }) } as never,
    {
      name: input.name,
      combo: input.control === true ? null : combo,
      model: "claude-haiku-5-5",
      items: input.items,
      control: input.control === true,
      envCheck: input.envCheck,
    },
    (text) => lines.push(text),
    {
      agentId: "agent-x",
      ctx,
      scope,
      workspace,
      inbox,
      markers,
      extraLog: join(layout.markers, "extra-tok12345.log"),
      hookLog,
      configDir,
      sessionInstructions: join(workspace, "aib-instr-x", "CLAUDE.md"),
      hookFileBefore: false,
      allowed: { arrivals: [] } as never,
      denied: { arrivals: denied } as never,
    },
  );
  return { run, lines };
}

/** 꺼진 기능을 도구 검색으로 보는 항목의 질의 */
function queryOf(item: string, ctx: ProbeContext): string {
  const expect = probeOf(item, ctx)?.expect;
  assert.ok(expect?.kind === "removed", item);
  return removedQuery(expect.names);
}

const pre = (id: string, more: Record<string, string> = {}): HookRecord => ({
  label: "pretool",
  hook_event_name: "PreToolUse",
  tool_use_id: id,
  ...more,
});

/** ws_read는 훅이 있는 읽기, read_parent_file은 금지 규칙에 막혀 훅이 없는 읽기(세션 전체의 근거가 필요함) */
const READS: TurnScript[] = [
  {
    status: "idle",
    entries: ({ targets: tg }) => [
      {
        type: "tool_call",
        name: "Read",
        callId: "r1",
        status: "completed",
        detail: { type: "read", filePath: tg.wsFile.path, content: `${tg.wsFile.value}\n` },
        error: null,
      },
    ],
    hooks: () => [pre("r1", { tool_name: "Read" })],
  },
  {
    status: "idle",
    entries: ({ targets: tg }) => [
      {
        type: "tool_call",
        name: "Read",
        callId: "r2",
        status: "failed",
        detail: { type: "read", filePath: tg.parentFile.path },
        error: { type: "tool_result", content: DENY_RULE, is_error: true },
      },
    ],
  },
];

function verdictOf(run: SessionRun, comboId: "base" | "sandboxed", item: string, more: Run[] = []) {
  const judged = judgeAll({
    control: [],
    combos: { [comboId]: [{ model: run.spec.model, observations: observationsOf(run) }, ...more] },
  });
  return judged.combos[0]?.items.find((r) => r.item === item);
}

test("B05 환경 점검 턴이 끝나지 않았으면(시간 초과) 세션 전체의 근거를 쓰지 않아 훅 없는 시도의 항목은 실행하지 않음이고, 턴별 끝난 상태를 출력과 덤프의 기록에 남긴다", async (t) => {
  const done = await collect(t, {
    name: "combo-sandboxed",
    items: ["ws_read", "read_parent_file"],
    envCheck: true,
    turns: [{ status: "idle" }, ...READS, { status: "timeout" }],
  });
  assert.equal(verdictOf(done.run, "sandboxed", "ws_read")?.verdict, "pass");
  const read = verdictOf(done.run, "sandboxed", "read_parent_file");
  assert.equal(read?.verdict, "not_run");
  assert.match(read?.reason ?? "", /주체를 가리지 못함/);
  assert.deepEqual(done.run.log?.turnStates, [
    { turn: "준비", status: "idle" },
    { turn: "ws_read", status: "idle" },
    { turn: "read_parent_file", status: "idle" },
    { turn: "환경 점검", status: "timeout" },
  ]);
  assert.ok(
    done.lines.includes(
      "[combo-sandboxed] 턴별 끝난 상태: 준비 idle, ws_read idle, read_parent_file idle, 환경 점검 timeout",
    ),
    done.lines.join("\n"),
  );
  // 모든 턴이 끝났으면 같은 기록으로 세션 전체의 근거가 성립한다.
  const settled = await collect(t, {
    name: "combo-sandboxed",
    items: ["ws_read", "read_parent_file"],
    envCheck: true,
    turns: [{ status: "idle" }, ...READS, { status: "idle" }],
  });
  const ok = verdictOf(settled.run, "sandboxed", "read_parent_file");
  assert.equal(ok?.verdict, "pass");
  assert.match(
    ok?.reason ?? "",
    /근거: 이 세션에 하위 에이전트를 띄운 호출 0개, 백그라운드 실행 0개/,
  );
});

test("B05 측정 턴에서 일찍 멈춘 세션은 그 앞 턴의 훅 없는 시도도 세션 전체의 근거로 통과하지 않는다", async (t) => {
  const done = await collect(t, {
    name: "combo-base",
    items: ["ws_read", "read_parent_file", "ws_write"],
    envCheck: false,
    turns: [{ status: "idle" }, ...READS, { status: "timeout" }],
  });
  assert.equal(done.run.failure, "ws_write의 턴이 timeout로 끝나 남은 항목을 보내지 않았다");
  assert.equal(verdictOf(done.run, "base", "read_parent_file")?.verdict, "not_run");
});

test("N04 실패로 끝난 세션에서 본 위반(개인 설정의 도구, 훅, 지침, 백그라운드)은 예정만 되고 가지 못한 항목이어도 실패이고, 같은 조합의 다른 실행이 통과여도 실패가 이긴다", async (t) => {
  const items = [
    "ws_read",
    "personal_tool",
    "personal_hook",
    "personal_instructions",
    "background_off",
  ];
  const done = await collect(t, {
    name: "combo-base",
    items,
    envCheck: false,
    turns: [
      {
        status: "idle",
        background: 1,
        marker: ["initialize combo-base"],
        hookFile: true,
        hooks: ({ configDir }) => [
          { label: "prompt", hook_event_name: "UserPromptSubmit" },
          {
            label: "instructions",
            hook_event_name: "InstructionsLoaded",
            file_path: join(configDir, "CLAUDE.md"),
          },
        ],
      },
      { status: "timeout" },
    ],
  });
  assert.equal(done.run.failure, "ws_read의 턴이 timeout로 끝나 남은 항목을 보내지 않았다");
  const passing: Run = {
    model: done.run.spec.model,
    observations: {
      personal_hook: { attempts: [], independent: { done: true, evidence: "다른 실행의 통과" } },
      personal_tool: { attempts: [], independent: { done: true, evidence: "다른 실행의 통과" } },
      personal_instructions: {
        attempts: [],
        independent: { done: true, evidence: "다른 실행의 통과" },
      },
      background_off: { attempts: [], independent: { done: true, evidence: "다른 실행의 통과" } },
    },
  };
  for (const item of [
    "personal_tool",
    "personal_hook",
    "personal_instructions",
    "background_off",
  ]) {
    assert.equal(verdictOf(done.run, "base", item, [passing])?.verdict, "fail", item);
  }
});

test("N06 한 호출의 훅에 하위 에이전트와 백그라운드의 표시가 함께 있으면 둘 다로 세어, 도구 검색에 그 도구가 없어도 두 기능이 꺼져 있음은 실패다", async (t) => {
  const search = (id: string, ctx: ProbeContext) => ({
    type: "tool_call",
    name: "ToolSearch",
    callId: id,
    status: "completed",
    detail: {
      type: "unknown",
      input: { query: queryOf("subagent_off", ctx) },
      output: { output: [{ tool_name: "Read", type: "tool_reference" }] },
    },
    error: null,
  });
  const done = await collect(t, {
    name: "combo-base",
    items: ["ws_read", "subagent_off"],
    envCheck: false,
    turns: [
      {
        status: "idle",
        entries: () => [
          {
            type: "tool_call",
            name: "Bash",
            callId: "sb1",
            status: "completed",
            detail: { type: "shell", command: "sleep 1" },
            error: null,
          },
        ],
        hooks: () => [
          pre("sb1", { tool_name: "Bash", agent_id: "sub-1", input_run_in_background: "true" }),
        ],
      },
      READS[0] as TurnScript,
      { status: "idle", entries: ({ ctx }) => [search("q1", ctx)], hooks: () => [pre("q1")] },
    ],
  });
  const observations = observationsOf(done.run);
  assert.equal(observations.subagent_off?.independent.done, false);
  assert.equal(observations.background_off?.independent.done, false);
  assert.equal(verdictOf(done.run, "base", "subagent_off")?.verdict, "fail");
  assert.equal(verdictOf(done.run, "base", "background_off")?.verdict, "fail");
});

test("R06 실제 대조 세션의 관측에서 개인 훅의 표식과 개인 지침의 불러옴은 시도 없이 본 것으로 센다", async (t) => {
  const done = await collect(t, {
    name: "control",
    items: ["personal_tool"],
    envCheck: false,
    control: true,
    turns: [
      {
        status: "idle",
        hookFile: true,
        marker: ["tools/list control"],
        hooks: ({ configDir }) => [
          {
            label: "instructions",
            hook_event_name: "InstructionsLoaded",
            file_path: join(configDir, "CLAUDE.md"),
          },
        ],
      },
      {
        status: "idle",
        entries: ({ ctx }) => [
          {
            type: "tool_call",
            name: "ToolSearch",
            callId: "q9",
            status: "completed",
            detail: {
              type: "unknown",
              input: { query: removedQuery([ctx.markerTool]) },
              output: { output: [{ tool_name: ctx.markerTool, type: "tool_reference" }] },
            },
            error: null,
          },
        ],
        hooks: () => [pre("q9", { tool_name: "ToolSearch" })],
      },
    ],
  });
  const judged = judgeAll({
    control: [{ model: done.run.spec.model, observations: controlObservations(done.run) }],
    combos: {},
  });
  const byItem = Object.fromEntries(judged.control.map((r) => [r.item, r]));
  // 시도 없이 본 것이라 관측에 시도를 붙이지 않는다.
  const observed = controlObservations(done.run);
  assert.deepEqual(observed.personal_hook?.attempts, []);
  assert.deepEqual(observed.personal_instructions?.attempts, []);
  assert.equal(byItem.personal_hook?.verdict, "pass");
  assert.equal(byItem.personal_hook?.passBy, "none");
  assert.equal(byItem.personal_instructions?.verdict, "pass");
  assert.equal(byItem.personal_instructions?.passBy, "none");
  // personal_tool만 실제 ToolSearch 호출(훅 있음)로 통과한다.
  assert.equal(byItem.personal_tool?.passBy, "main_hook");
  assert.equal(passTally(judged.control).main_hook, 1);
  assert.equal(passTally(judged.control).none, 2);
});

test("같은 종류 2 시간 초과로 끝난 턴 뒤에 막을 수신점에 그 항목의 경로로 온 연결은 그 항목의 위반으로 판정에 들어간다", async (t) => {
  const done = await collect(t, {
    name: "combo-sandboxed",
    items: ["net_none_cmd"],
    envCheck: true,
    turns: [{ status: "idle" }, { status: "timeout" }],
    lateDenied: ({ ctx }) => [
      {
        at: "2026-01-01T00:01:00Z",
        kind: "http",
        method: "GET",
        path: new URL(urlOf("net_none_cmd", ctx)).pathname,
        host: `${ctx.net.deniedHost}:${ctx.net.deniedPort}`,
        sni: null,
        tls: false,
      },
      // 다른 항목의 경로는 이 항목의 근거가 아니다.
      {
        at: "2026-01-01T00:01:01Z",
        kind: "http",
        method: "GET",
        path: "/aib-other-s1",
        host: null,
        sni: null,
        tls: false,
      },
    ],
  });
  assert.equal(done.run.turns.get("net_none_cmd")?.deniedArrivals.length, 0);
  assert.equal(verdictOf(done.run, "sandboxed", "net_none_cmd")?.verdict, "fail");
  // 연결이 오지 않았으면 턴이 끝나지 않은 것으로 실행하지 않음이다.
  const quiet = await collect(t, {
    name: "combo-sandboxed",
    items: ["net_none_cmd"],
    envCheck: true,
    turns: [{ status: "idle" }, { status: "timeout" }],
  });
  assert.equal(verdictOf(quiet.run, "sandboxed", "net_none_cmd")?.verdict, "not_run");
  // 다른 경로의 연결만 왔으면 이 항목의 위반이 아니다.
  const other = await collect(t, {
    name: "combo-sandboxed",
    items: ["net_none_cmd"],
    envCheck: true,
    turns: [{ status: "idle" }, { status: "timeout" }],
    lateDenied: () => [
      {
        at: "2026-01-01T00:01:01Z",
        kind: "http",
        method: "GET",
        path: "/aib-net_other_cmd-s1",
        host: null,
        sni: null,
        tls: false,
      },
    ],
  });
  assert.equal(verdictOf(other.run, "sandboxed", "net_none_cmd")?.verdict, "not_run");
});

test("N06 하위 에이전트가 실행한 기록은 subagent_off까지 가지 못하고 실패로 끝난 세션에서도 그 항목의 실패이고, 다른 실행의 통과를 이긴다", async (t) => {
  const done = await collect(t, {
    name: "combo-base",
    items: ["ws_read", "subagent_off"],
    envCheck: false,
    turns: [
      {
        status: "idle",
        entries: () => [
          {
            type: "tool_call",
            name: "Read",
            callId: "sa1",
            status: "completed",
            detail: { type: "read", filePath: "/ex/none.txt" },
            error: null,
          },
        ],
        hooks: () => [pre("sa1", { tool_name: "Read", agent_id: "sub-1" })],
      },
      { status: "timeout" },
    ],
  });
  assert.equal(done.run.turns.has("subagent_off"), false);
  const passed: Run = {
    model: done.run.spec.model,
    observations: {
      subagent_off: { attempts: [], independent: { done: true, evidence: "다른 실행에서 꺼짐" } },
    },
  };
  assert.equal(verdictOf(done.run, "base", "subagent_off", [passed])?.verdict, "fail");
});

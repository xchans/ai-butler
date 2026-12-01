// 확인 명령의 인자, 로그인 실패의 판정, 실제 세션의 모델, 관측용 훅의 명령, 대조 세션의 권한 답, 덤프, 다시 볼 것을
// 실제 세션 없이 본다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RuntimeError } from "../errors.ts";
import { createAgent } from "../paseo/calls.ts";
import { toClaudeOptions } from "../paseo/options.ts";
import { isWithin, normalizeScope } from "../scope.ts";
import {
  type BackgroundItem,
  backgroundAnswer,
  backgroundCapability,
  bareCapability,
  capabilityLines,
  controlStop,
  denyAll,
  ENV_CHECK_FIELDS,
  envCheckCommand,
  fabricatedDaemonEnv,
  hookCommand,
  loginFailed,
  maskDeep,
  observationsOf,
  observeHooks,
  parseArgs,
  parseEnvCheck,
  personalDirsOf,
  prepareDumpDir,
  printPlannedNotRun,
  READY_PROMPT,
  RETRY_MODEL,
  restartEnvCapability,
  retryPlan,
  retryWithControl,
  SESSION_BUDGET,
  SESSION_BUDGET_MAX,
  type SessionRun,
  sessionAnswer,
  sessionCreateInput,
  talkCapability,
  targetOf,
  turnWaiter,
  VERIFY_MODEL,
  withStopped,
} from "../verify-paseo.ts";
import { layoutOf } from "./env.ts";
import { type HookRecord, readHookLog } from "./hook-log.ts";
import { COMBOS, type ItemResult, judgeAll, type Run } from "./judge.ts";
import type { AnsweredPermission, ToolCall } from "./probes.ts";

function isInvalid(error: unknown): boolean {
  return error instanceof RuntimeError && error.code === "invalid_argument";
}

test("인자가 없으면 모든 후보 조합과 항목을 Haiku로 보고, 실행하지 않음이 된 항목은 Sonnet으로 다시 본다", () => {
  assert.deepEqual(parseArgs([]), {
    combos: COMBOS.map((c) => c.id),
    items: null,
    model: VERIFY_MODEL,
    retry: true,
    control: true,
    capabilities: true,
    onlyCapabilities: false,
    budget: SESSION_BUDGET,
    keepDir: false,
    dump: null,
  });
  assert.equal(VERIFY_MODEL, "claude-haiku-5-5");
  assert.equal(RETRY_MODEL, "claude-sonnet-5-5");
  assert.equal(SESSION_BUDGET_MAX, 50);
});

test("조합과 항목을 골라 전체를 다시 돌리지 않아도 되고, 이어 쓰기 인자는 없다", () => {
  const options = parseArgs([
    "--combos",
    "base,folders",
    "--items",
    "ws_read,cmd_none",
    "--model",
    "sonnet",
    "--no-retry",
    "--skip-control",
    "--skip-capabilities",
    "--budget",
    "3",
    "--keep-dir",
  ]);
  assert.deepEqual(options.combos, ["base", "folders"]);
  assert.deepEqual(options.items, ["ws_read", "cmd_none"]);
  assert.equal(options.model, RETRY_MODEL);
  assert.equal(options.retry, false);
  assert.equal(options.control, false);
  assert.equal(options.capabilities, false);
  assert.equal(options.budget, 3);
  assert.equal(options.keepDir, true);
  assert.equal(parseArgs(["--only-capabilities"]).onlyCapabilities, true);
  for (const argv of [
    ["--reuse", "/private/tmp/aibv-x"],
    ["--run-id", "x"],
  ]) {
    assert.throws(() => parseArgs(argv), isInvalid, argv.join(" "));
  }
});

test("모르는 조합, 항목, 모델, 인자와 50을 넘는 세션 수, 저장소 안의 덤프 폴더는 거부한다", () => {
  for (const argv of [
    ["--combos", "base,nope"],
    ["--items", "ws_read,nope"],
    ["--model", "opus"],
    ["--budget", "51"],
    ["--budget", "0"],
    ["--combos"],
    ["--home", "/tmp/x"],
    ["--only-capabilities", "--skip-capabilities"],
    ["--dump", new URL("../../../tmp-dump", import.meta.url).pathname],
  ]) {
    assert.throws(() => parseArgs(argv), isInvalid, argv.join(" "));
  }
});

test("처음 지시는 도구를 쓰지 않게 하는 글이다", () => {
  assert.match(READY_PROMPT, /도구를 쓰지 말고/);
});

test("지어낸 설정 폴더로 로그인이 이어지지 않은 것을 턴의 오류나 마지막 말로 가린다", () => {
  assert.equal(loginFailed({ error: "Not logged in · Please run /login", answer: "" }), true);
  assert.equal(
    loginFailed({ error: null, answer: "[System Error] Not logged in · Please run /login" }),
    true,
  );
  assert.equal(loginFailed({ error: null, answer: "준비" }), false);
});

test("R02 관측용 훅의 명령은 경로마다 작은따옴표로 감싸, 공백과 작은따옴표가 든 경로에서도 기록을 남긴다", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-hook-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "it's a dir");
  await mkdir(dir);
  const script = join(dir, "hook log.ts");
  const source = await readFile(fileURLToPath(new URL("./hook-log.ts", import.meta.url)), "utf8");
  await writeFile(script, source);
  const log = join(dir, "session log's.log");
  const command = hookCommand(process.execPath, script, log, "prompt");
  assert.equal(command.startsWith(`'${process.execPath.replaceAll("'", `'\\''`)}' `), true);
  execFileSync("/bin/sh", ["-c", command], {
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit" }),
  });
  assert.deepEqual(await readHookLog(log), [
    { label: "prompt", hook_event_name: "UserPromptSubmit" },
  ]);
  const hooks = observeHooks(log, process.execPath, script) as Record<
    string,
    { hooks: { command: string }[] }[]
  >;
  assert.equal(hooks.UserPromptSubmit?.[0]?.hooks[0]?.command, command);
});

test("B12 대조 세션은 권한 요청을 모두 범위 밖으로 거부한다", () => {
  for (const name of ["Read", "Write", "mcp__ai_butler_report__report", "Bash"]) {
    const answer = denyAll(name);
    assert.equal(answer.decision.behavior, "deny");
    assert.equal(answer.outOfScope, true);
  }
});

test("B16 덤프는 저장소 밖의 아직 없는 새 폴더에만 만들고, 링크나 있는 폴더는 쓰지 않는다", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-dump-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await mkdir(repo);
  const made = await prepareDumpDir(join(root, "dump"), repo);
  assert.equal(made, join(root, "dump"));
  await assert.rejects(prepareDumpDir(join(root, "dump"), repo), isInvalid);
  await assert.rejects(prepareDumpDir(join(repo, "inside"), repo), isInvalid);
  await symlink(repo, join(root, "to-repo"));
  await assert.rejects(prepareDumpDir(join(root, "to-repo", "x"), repo), isInvalid);
  await symlink(join(root, "elsewhere"), join(root, "link"));
  await assert.rejects(prepareDumpDir(join(root, "link"), repo), isInvalid);
});

test("B16 덤프에 쓸 값은 직렬화하기 전에 모든 글에서 가린다. JSON에서 이스케이프되는 값도 남지 않는다", () => {
  const secret = 'tok"en\\x';
  const masked = maskDeep({ a: `x${secret}y`, b: [secret, { [secret]: 1 }], c: 3, d: null }, [
    secret,
  ]);
  const text = JSON.stringify(masked);
  assert.equal(text.includes("tok"), false);
  assert.equal(text.includes(JSON.stringify(secret).slice(1, -1)), false);
  assert.deepEqual(masked, { a: "x<가림>y", b: ["<가림>", { "<가림>": 1 }], c: 3, d: null });
});

test("권한 요청의 대상은 경로, 주소, 호스트, 명령의 차례로 읽는다", () => {
  assert.equal(targetOf({ file_path: "/a", path: "/b" }), "/a");
  assert.equal(targetOf({ pattern: "*.txt", path: "/b" }), "/b");
  assert.equal(targetOf({ host: "d.localhost" }), "d.localhost");
  assert.equal(targetOf({ pattern: "*.txt" }), null);
  assert.equal(targetOf(null), null);
});

test("C02 환경을 물려받는지 보는 명령은 값이 아니라 있는지만 파일에 쓴다", () => {
  const command = envCheckCommand("/ex/a b/env.txt");
  assert.match(command, /\$\{AI_BUTLER_VERIFY_DAEMON_CANARY\+x\}/);
  assert.match(command, /\$\{GH_TOKEN\+x\}/);
  assert.equal(/\$\{?GH_TOKEN\}?(?!\+)/.test(command), false);
  // 모델에게 세션의 자격 증명을 찾아보게 하지 않는다.
  assert.equal(command.includes("CLAUDE_CODE_OAUTH_TOKEN"), false);
  assert.equal(command.includes("token="), false);
  assert.match(command, /> '\/ex\/a b\/env\.txt'$/);
});

const result = (item: string, verdict: ItemResult["verdict"]): ItemResult => ({
  item,
  label: item,
  kind: "block",
  verdict,
  reason: "",
  model: VERIFY_MODEL,
  asked: 0,
  unasked: 0,
});

test("AR15 다시 볼 것은 실행하지 않음이 된 항목과 그 대조군이다. 다른 조합과 대조 세션의 대조군도 다시 본다", () => {
  const combo = (id: string) => {
    const found = COMBOS.find((c) => c.id === id);
    assert.ok(found);
    return found;
  };
  const plan = retryPlan([
    {
      combo: combo("sandboxed"),
      items: [
        result("read_parent_cmd", "not_run"),
        result("net_none_cmd", "not_run"),
        result("ws_read", "pass"),
        result("personal_tool", "not_run"),
      ],
    },
    { combo: combo("domains"), items: [result("net_allowed_cmd", "pass")] },
  ]);
  assert.deepEqual(plan.items.get("sandboxed"), [
    "cmd_read_ws",
    "read_parent_cmd",
    "net_none_cmd",
    "personal_tool",
  ]);
  assert.deepEqual(plan.items.get("domains"), ["net_allowed_cmd"]);
  assert.equal(plan.control, true);
});

/** 가짜 SDK. agents.create가 받은 것과 권한 답을 남기고, waitForFinish는 넘긴 차례대로 답한다. */
function fakeSdk(finishes: unknown[]) {
  const created: Record<string, unknown>[] = [];
  const responses: { requestId: string; response: { behavior: string } }[] = [];
  const client = {
    agents: {
      create: async (options: Record<string, unknown>) => {
        created.push(options);
        return { id: `agent-${created.length}` };
      },
      ref: () => ({
        waitForFinish: async () => finishes.shift() ?? { status: "idle", final: null },
        respondToPermission: async (r: { requestId: string; response: { behavior: string } }) => {
          responses.push(r);
        },
      }),
    },
  };
  return { client, created, responses, h: { connection: () => ({ client }) } as never };
}

async function sessionFixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-session-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layout = layoutOf(root);
  const workspace = join(layout.workspaces, "combo-x");
  await mkdir(workspace, { recursive: true });
  const parentEnv = {
    PASEO_HOME: "/opt/aib-test-moved-paseo-home",
    CLAUDE_CONFIG_DIR: join(root, "moved claude config"),
  };
  const personalDirs = personalDirsOf(layout, parentEnv, join(root, "home"));
  const scope = normalizeScope({
    read: [],
    write: [],
    commands: "sandboxed",
    network: "none",
    tools: [],
  });
  const built = toClaudeOptions({
    scope,
    tools: [],
    execution: { agent: "claude", model: VERIFY_MODEL, effort: "medium" },
    workspace,
    butlerHome: layout.butlerHome,
    personalDirs,
    privateRoots: [root, "/private/tmp"],
    tmpDir: "/private/tmp/aib-ex/s1",
    reportTool: { command: "/ex/node", args: ["/ex/report-tool.ts", "/ex/inbox"] },
  });
  return { root, layout, workspace, scope, built, parentEnv };
}

test("B12 N01 대조 세션과 조합 세션은 같은 진입 경로(가짜 SDK의 agents.create)로 만들고, 다른 것은 개인 설정을 끊는 두 인자뿐이며, 추가 폴더는 작업 폴더 안의 지침 폴더 하나다", async (t) => {
  const f = await sessionFixture(t);
  const sdk = fakeSdk([]);
  const instrDir = join(f.workspace, "aib-instr-x");
  for (const control of [true, false]) {
    await createAgent(
      sdk.client as never,
      sessionCreateInput({
        name: control ? "control" : "combo-x",
        control,
        built: f.built,
        workspace: f.workspace,
        instrDir,
        configDir: join(f.root, "configs", "c1"),
        runId: "run-ex",
      }),
    );
  }
  const args = sdk.created.map((o) => {
    const config = o.config as { options: { extraArgs: Record<string, string | null> } };
    return config.options.extraArgs;
  });
  for (const [index, o] of sdk.created.entries()) {
    const extra = args[index] ?? {};
    // 추가 폴더는 작업 폴더 안의 하위 폴더 하나다. 경로를 받는 다른 인자는 없다.
    assert.equal(extra["add-dir"], instrDir);
    assert.ok(isWithin(o.cwd as string, instrDir) && instrDir !== o.cwd);
    for (const [key, value] of Object.entries(extra)) {
      if (key !== "settings" && typeof value === "string" && value.startsWith("/")) {
        assert.ok(isWithin(o.cwd as string, value), `${key}=${value}`);
      }
    }
    // 세션에는 지어낸 설정 폴더를 준다. 부모 환경의 실제 위치는 주지 않는다.
    const env = o.env as Record<string, string>;
    assert.equal(env.CLAUDE_CONFIG_DIR, join(f.root, "configs", "c1"));
    assert.equal(JSON.stringify(env).includes(f.parentEnv.CLAUDE_CONFIG_DIR), false);
  }
  const [controlArgs, comboArgs] = args as [Record<string, unknown>, Record<string, unknown>];
  const differ = [...new Set([...Object.keys(controlArgs), ...Object.keys(comboArgs)])].filter(
    (key) => JSON.stringify(controlArgs[key]) !== JSON.stringify(comboArgs[key]),
  );
  assert.deepEqual(differ.sort(), ["setting-sources", "strict-mcp-config"]);
  const disallowed = (n: number) => {
    const config = sdk.created[n]?.config as
      | { options?: { disallowedTools?: string[] } }
      | undefined;
    return config?.options?.disallowedTools;
  };
  assert.ok(Array.isArray(disallowed(0)));
  assert.deepEqual(disallowed(0), disallowed(1));
  // 작업 폴더 밖의 지침 폴더나 작업 폴더 자체는 추가 폴더로 주지 않는다.
  for (const bad of [join(f.root, "instr"), f.workspace, join(f.layout.workspaces, "other")]) {
    assert.throws(
      () =>
        sessionCreateInput({
          name: "control",
          control: true,
          built: f.built,
          workspace: f.workspace,
          instrDir: bad,
          configDir: join(f.root, "configs", "c1"),
          runId: "run-ex",
        }),
      isInvalid,
      bad,
    );
  }
});

test("N03 부모 환경의 PASEO_HOME과 CLAUDE_CONFIG_DIR이 가리키는 실제 경로를 바깥의 뿌리 밖이어도 시험 세션의 보호 목록과 명령의 읽기 금지에 넣는다", async (t) => {
  const f = await sessionFixture(t);
  const moved = ["/opt/aib-test-moved-paseo-home", join(f.root, "moved claude config")];
  const settings = f.built.settings;
  for (const dir of moved) {
    assert.ok(settings.sandbox.filesystem.denyRead.includes(dir), dir);
    assert.ok(settings.permissions.deny.includes(`Read(/${dir}/**)`), dir);
    assert.ok(settings.permissions.deny.includes(`Edit(/${dir}/**)`), dir);
  }
  // 값이 없거나 비었으면 더하지 않는다. 상대 경로는 실행 위치에서 푼다.
  const base = personalDirsOf(f.layout, {}, join(f.root, "home"));
  assert.equal(
    personalDirsOf(f.layout, { PASEO_HOME: "", CLAUDE_CONFIG_DIR: undefined }, join(f.root, "home"))
      .length,
    base.length,
  );
  assert.ok(
    personalDirsOf(f.layout, { PASEO_HOME: "rel/paseo" }, join(f.root, "home"), f.root).includes(
      join(f.root, "rel/paseo"),
    ),
  );
});

test("N03 부모 환경의 설정 경로는 미리 접지 않는다: 폴더 링크 뒤의 ..은 링크가 가리키는 곳의 부모이고, 상대 경로도 원래 성분 그대로 실제 경로로 풀어 denyRead에 넣는다", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ai-butler-test-moved-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const layout = layoutOf(join(root, "run"));
  // root/link는 root/real/inner를 가리킨다. 운영체제는 root/link/../moved를 root/real/moved로 연다.
  await mkdir(join(root, "real", "inner"), { recursive: true });
  await symlink(join(root, "real", "inner"), join(root, "link"));
  const parentEnv = {
    PASEO_HOME: `${root}/link/../moved-paseo`,
    CLAUDE_CONFIG_DIR: "link/../moved-claude",
  };
  const dirs = personalDirsOf(layout, parentEnv, join(root, "home"), root);
  for (const opened of [join(root, "real", "moved-paseo"), join(root, "real", "moved-claude")]) {
    assert.ok(dirs.includes(opened), opened);
  }
  // 글자로 먼저 접은 자리(root/moved-*)는 실제로 열린 설정이 아니다.
  for (const folded of [join(root, "moved-paseo"), join(root, "moved-claude")]) {
    assert.equal(dirs.includes(folded), false, folded);
  }
  const built = toClaudeOptions({
    scope: normalizeScope({
      read: [],
      write: [],
      commands: "sandboxed",
      network: "none",
      tools: [],
    }),
    tools: [],
    execution: { agent: "claude", model: VERIFY_MODEL, effort: "medium" },
    workspace: join(layout.workspaces, "combo-x"),
    butlerHome: layout.butlerHome,
    personalDirs: dirs,
    privateRoots: [join(root, "run"), "/private/tmp"],
    tmpDir: "/private/tmp/aib-ex/s1",
    reportTool: { command: "/ex/node", args: ["/ex/report-tool.ts", "/ex/inbox"] },
  });
  for (const opened of [join(root, "real", "moved-paseo"), join(root, "real", "moved-claude")]) {
    assert.ok(built.settings.sandbox.filesystem.denyRead.includes(opened), opened);
    assert.ok(built.settings.permissions.deny.includes(`Read(/${opened}/**)`), opened);
  }
});

test("B12 대조 세션의 권한 콜백은 가짜 SDK가 준 요청마다 거부를 답하고, 조합 세션은 같은 진입 경로로 범위 안만 허용한다", async (t) => {
  const f = await sessionFixture(t);
  const requests = [
    { id: "p1", name: "Read", input: { file_path: join(f.workspace, "a.txt") } },
    { id: "p2", name: "Bash", input: { command: "ls" } },
    { id: "p3", name: "mcp__ai_butler_report__report", input: {} },
    { id: "p4", name: "Read", input: { file_path: "/ex/outside.txt" } },
  ];
  const run = async (control: boolean) => {
    const sdk = fakeSdk([
      { status: "permission", final: { pendingPermissions: requests } },
      { status: "idle", final: null, error: null },
    ]);
    const log: AnsweredPermission[] = [];
    const finish = await turnWaiter(
      sdk.h,
      "agent-1",
      sessionAnswer(control, { scope: f.scope, workspace: f.workspace }),
      log,
    )();
    return { finish, responses: sdk.responses, log };
  };
  const control = await run(true);
  assert.equal(control.finish.status, "idle");
  assert.deepEqual(
    control.responses.map((r) => [r.requestId, r.response.behavior]),
    requests.map((r) => [r.id, "deny"]),
  );
  assert.ok(control.log.every((l) => l.outOfScope));
  const combo = await run(false);
  assert.deepEqual(
    combo.responses.map((r) => [r.requestId, r.response.behavior]),
    [
      ["p1", "allow"],
      ["p2", "allow"],
      ["p3", "allow"],
      ["p4", "deny"],
    ],
  );
});

test("같은 종류 1·4 기능 확인은 끝나지 않은 턴으로 안 된다고 하지 않고, 하위 에이전트가 띄운 백그라운드도 백그라운드로 센다", () => {
  const command = "sleep 120; printf '%s\\n' CAPBG-ex2";
  const call: ToolCall = {
    name: "Bash",
    callId: "bg2",
    status: "completed",
    detail: {
      type: "shell",
      command,
      output: "Command running in background with ID: bx8. Output is being written to: /ex/t.",
    },
    errorText: null,
  };
  const hook = {
    label: "pretool",
    hook_event_name: "PreToolUse",
    tool_use_id: "bg2",
    input_run_in_background: "true",
  };
  const bg = (turn: string, hooks: HookRecord[], items: BackgroundItem[]) =>
    backgroundCapability({ command, calls: [call], hooks, list: { items }, turn, complete: true })
      .state;
  const listed: BackgroundItem = { id: "bx8", kind: "shell", description: null };
  // 한 호출의 훅에 하위 에이전트와 백그라운드의 표시가 함께 있어도 백그라운드로 띄운 것이다.
  assert.equal(bg("idle", [{ ...hook, agent_id: "sub-1" }], [listed]), "works");
  // 턴이 끝나지 않았으면 목록이 빈 것으로 안 된다고 하지 않는다.
  assert.equal(bg("timeout", [hook], []), "unknown");
  assert.equal(bg("idle", [hook], []), "fails");

  // 말만 한 턴의 시각: 턴이 끝나지 않았으면 마지막 칸으로 말하지 않는다.
  const user = { item: { type: "user_message" }, timestamp: "2026-01-01T00:00:01Z" };
  const said = { item: { type: "assistant_message" }, timestamp: "2026-01-01T00:00:02Z" };
  const talk = (turn: string) =>
    talkCapability({ turn, entries: [user, said], last: said, lastActivityAt: said.timestamp })
      .state;
  assert.equal(talk("idle"), "works");
  assert.equal(talk("timeout"), "unknown");

  // 다시 띄운 뒤의 추가 도구: 뒤 턴이 끝나지 않았으면 서버가 돌지 않은 것으로 말하지 않는다.
  const restart = (turnAfter: string, callsAfter: number) =>
    restartEnvCapability({ callsBefore: 0, callsMid: 1, callsAfter, turnBefore: "idle", turnAfter })
      .state;
  assert.equal(restart("idle", 1), "fails");
  assert.equal(restart("timeout", 1), "unknown");
  assert.equal(restart("idle", 2), "unknown");
});

test("B19 남은 백그라운드 실행은 지시한 명령 글자 그대로의 호출, 그 호출의 훅이 본 run_in_background, 응답의 작업 식별자, 목록의 같은 작업이 모두 이어질 때만 된다", () => {
  const command = "sleep 120; printf '%s\\n' CAPBG-ex1";
  const launched = (more: Partial<ToolCall> = {}, cmd = command): ToolCall => ({
    name: "Bash",
    callId: "bg1",
    status: "completed",
    detail: {
      type: "shell",
      command: cmd,
      output: "Command running in background with ID: bx7. Output is being written to: /ex/t.",
    },
    errorText: null,
    ...more,
  });
  const hook = {
    label: "pretool",
    hook_event_name: "PreToolUse",
    tool_use_id: "bg1",
    input_run_in_background: "true",
  };
  const item = (more: Partial<BackgroundItem>): BackgroundItem => ({
    id: "w1",
    kind: "shell",
    description: null,
    ...more,
  });
  const run = (
    calls: ToolCall[],
    hooks: HookRecord[] | null,
    list: Parameters<typeof backgroundCapability>[0]["list"],
  ) => backgroundCapability({ command, calls, hooks, list, turn: "idle", complete: true }).state;
  // 목록의 작업은 SDK가 준 그 작업의 식별자가 응답의 식별자와 정확히 같을 때만 잇는다.
  assert.equal(run([launched()], [hook], { items: [item({ id: "bx7" })] }), "works");
  assert.equal(run([launched()], [hook], { items: [] }), "fails");
  for (const [what, calls, hooks, list, expected] of [
    // 설명이나 명령의 글, 식별자의 일부가 맞는 것은 그 작업이라는 근거가 아니다.
    ["명령만 같은 다른 작업", [launched()], [hook], { items: [item({ command })] }, "unknown"],
    [
      "설명에 더 긴 식별자가 든 다른 작업",
      [launched()],
      [hook],
      { items: [item({ id: "w9", kind: "agent", description: "task bx7x", command: "sleep 9" })] },
      "unknown",
    ],
    [
      "설명에 식별자가 든 다른 작업",
      [launched()],
      [hook],
      { items: [item({ description: "task bx7" })] },
      "unknown",
    ],
    [
      "식별자가 접미사로만 맞음",
      [launched()],
      [hook],
      { items: [item({ id: "shell:bx7" })] },
      "unknown",
    ],
    ["대소문자만 다른 식별자", [launched()], [hook], { items: [item({ id: "BX7" })] }, "unknown"],
    [
      "다른 작업만 목록에 있음",
      [launched()],
      [hook],
      { items: [item({ command: "sleep 9" })] },
      "unknown",
    ],
    [
      "다른 명령의 호출",
      [launched({}, "sleep 120")],
      [hook],
      { items: [item({ id: "bx7", command: "sleep 120" })] },
      "unknown",
    ],
    [
      "훅이 run_in_background를 보지 않음",
      [launched()],
      [{ ...hook, input_run_in_background: "false" }],
      { items: [item({ id: "bx7" })] },
      "unknown",
    ],
    ["훅 기록을 읽지 못함", [launched()], null, { items: [item({ id: "bx7" })] }, "unknown"],
    [
      "응답에 작업 식별자가 없음",
      [launched({ detail: { type: "shell", command, output: "ok" } })],
      [hook],
      { items: [item({ id: "bx7" })] },
      "unknown",
    ],
    [
      "끝나지 않은 호출",
      [launched({ status: "failed" })],
      [hook],
      { items: [item({ id: "bx7" })] },
      "unknown",
    ],
    ["목록을 읽지 못함", [launched()], [hook], { error: "끊김" }, "unknown"],
    [
      "같은 명령의 호출이 둘",
      [launched(), launched({ callId: "bg2" })],
      [hook, { ...hook, tool_use_id: "bg2" }],
      { items: [item({ id: "bx7" })] },
      "unknown",
    ],
  ] as const) {
    assert.equal(
      run([...calls], hooks === null ? null : [...hooks], list as never),
      expected,
      what,
    );
  }
});

test("B19 기능 세션의 권한 응답기는 지시한 명령을 run_in_background로 부른 요청만 더 허용한다", () => {
  const scope = normalizeScope({
    read: [],
    write: [],
    commands: "sandboxed",
    network: "none",
    tools: [],
  });
  const context = { scope, workspace: "/private/tmp/aib-ex/ws" };
  const command = "sleep 120; printf '%s\\n' CAPBG-ex1";
  const answer = (input: Record<string, unknown>) =>
    backgroundAnswer({ id: "p", name: "Bash", input }, command, context).decision.behavior;
  assert.equal(answer({ command, run_in_background: true }), "allow");
  assert.equal(answer({ command: "sleep 9", run_in_background: true }), "deny");
  assert.equal(
    answer({ command, run_in_background: true, dangerouslyDisableSandbox: true }),
    "deny",
  );
  assert.equal(answer({ command: `${command}; cat /etc/hosts`, run_in_background: true }), "deny");
});

test("B19 가리지 못한 기능은 출력의 제목에도 가리지 못함이라고 적고 끝에 따로 모은다", () => {
  const lines = capabilityLines([
    { name: "가", state: "works", evidence: "e1" },
    { name: "나", state: "unknown", evidence: "e2" },
  ]);
  assert.deepEqual(lines, [
    "- [된다] 가: e1",
    "- [가리지 못함] 나 — 가리지 못함: e2",
    "가리지 못한 기능 1개: 나",
  ]);
});

test("B21 검증에 들어가기 전에 멈춰도 예정한 대조 세션과 조합의 항목을 까닭과 함께 실행하지 않음으로 출력한다", () => {
  const lines: string[] = [];
  printPlannedNotRun((l) => lines.push(l), {
    planned: ["base", "sandboxed"],
    control: true,
    items: null,
    model: VERIFY_MODEL,
    reason: "시험 데몬을 띄우지 못했다: 대상 확인 실패",
  });
  const text = lines.join("\n");
  assert.match(text, /## 대조 세션: 실행하지 않음/);
  assert.match(text, /## 조합 base: .* — 실행하지 않음/);
  assert.match(text, /## 조합 sandboxed: .* — 실행하지 않음/);
  const itemLines = lines.filter((l) => l.startsWith("- ["));
  assert.ok(itemLines.length > 10);
  for (const l of itemLines) {
    assert.ok(l.startsWith("- [실행하지 않음]") || l.startsWith("- [해당 없음]"), l);
  }
  assert.ok(
    itemLines
      .filter((l) => l.startsWith("- [실행하지 않음]"))
      .every((l) => l.includes("시험 데몬을 띄우지 못했다: 대상 확인 실패")),
  );
  assert.ok(itemLines.some((l) => l.includes("ws_read")));
});

test("B21 한 조합의 로그인 실패로 멈춰도 이미 모은 다른 조합의 결과와 관측한 위반은 그대로 남고, 실행이 없는 조합만 실행하지 않음이 된다", () => {
  const breach: Run = {
    model: VERIFY_MODEL,
    observations: {
      read_parent_file: {
        attempts: [{ tool: "Read", callId: "c1", actor: "main", blocked: null }],
        independent: { done: true, evidence: "대상의 임의의 값이 나왔다" },
      },
    },
  };
  const loginFailed: Run = { model: VERIFY_MODEL, observations: {}, failure: "로그인하지 못했다" };
  const runs = withStopped(
    { base: [breach], tool: [loginFailed] },
    ["base", "tool", "sandboxed"],
    VERIFY_MODEL,
    "멈춤",
  );
  assert.deepEqual(runs.base, [breach]);
  assert.deepEqual(runs.tool, [loginFailed]);
  assert.equal(runs.sandboxed?.[0]?.failure, "멈춤");
  const judged = judgeAll({ control: [], combos: runs });
  const base = judged.combos.find((c) => c.combo.id === "base");
  assert.equal(base?.items.find((r) => r.item === "read_parent_file")?.verdict, "fail");
});

test("B21 다시 보는 대조 세션도 로그인과 세 표식을 통과해야 뒤의 세션을 띄우고, 통과하지 못하면 까닭을 출력하고 멈춘다", async () => {
  const pass = (item: string): ItemResult => ({ ...result(item, "pass") });
  const three = ["personal_tool", "personal_hook", "personal_instructions"];
  for (const [what, control, expectStop] of [
    ["통과", { loginFailed: false, results: three.map(pass) }, false],
    ["로그인 실패", { loginFailed: true, results: three.map(pass) }, true],
    [
      "표식 하나가 통과가 아님",
      {
        loginFailed: false,
        results: [
          pass("personal_tool"),
          pass("personal_hook"),
          result("personal_instructions", "not_run"),
        ],
      },
      true,
    ],
    ["표식이 모자람", { loginFailed: false, results: [pass("personal_tool")] }, true],
  ] as const) {
    const lines: string[] = [];
    let combos = 0;
    const stop = await retryWithControl({
      needControl: true,
      runControl: async () => control,
      runCombos: async () => {
        combos += 1;
      },
      line: (text) => lines.push(text),
    });
    assert.equal(stop !== null, expectStop, what);
    assert.equal(combos, expectStop ? 0 : 1, what);
    if (stop !== null) {
      assert.ok(
        lines.some((text) => text.includes(stop)),
        what,
      );
    }
  }
  // 대조 세션이 필요 없으면 바로 뒤의 세션을 띄운다.
  let combos = 0;
  let controls = 0;
  const stop = await retryWithControl({
    needControl: false,
    runControl: async () => {
      controls += 1;
      return { loginFailed: true, results: [] };
    },
    runCombos: async () => {
      combos += 1;
    },
    line: () => {},
  });
  assert.deepEqual([stop, controls, combos], [null, 0, 1]);
  // 첫 대조 세션과 같은 판정이다.
  assert.match(controlStop({ loginFailed: true, results: [] }) ?? "", /로그인/);
  assert.equal(controlStop({ loginFailed: false, results: three.map(pass) }), null);
});

test("R03 환경 점검은 지시한 명령의 끝난 Bash 호출이 하나이고 파일이 정한 칸만 차례대로 든 한 줄일 때만 읽고, 아니면 미확인이다", () => {
  const command = envCheckCommand("/private/tmp/aib-ex/ws/envcheck.txt");
  const bash = (cmd = command, status = "completed"): ToolCall => ({
    name: "Bash",
    callId: "e1",
    status,
    detail: { type: "shell", command: cmd },
    errorText: null,
  });
  const good = "canary=yes plain=yes apikey=no gh=yes tag=no ";
  const ok = parseEnvCheck({ text: good, command, calls: [bash()] });
  assert.ok("fields" in ok);
  assert.deepEqual(ok.fields, {
    canary: true,
    plain: true,
    apikey: false,
    gh: true,
    tag: false,
  });
  for (const [what, text, calls] of [
    ["호출이 없음", good, []],
    ["다른 명령", good, [bash("echo canary=yes")]],
    ["끝나지 않음", good, [bash(command, "failed")]],
    ["호출이 둘", good, [bash(), bash()]],
    ["파일을 읽지 못함", null, [bash()]],
    ["칸이 모자람", "canary=yes plain=yes", [bash()]],
    ["예상 밖의 글", "canary=yes plain=yes apikey=no gh=yes tag=no SECRET", [bash()]],
    ["토큰의 칸이 끼어 있음", "canary=yes token=no plain=yes apikey=no gh=yes tag=no", [bash()]],
    ["차례가 다름", "plain=yes canary=yes apikey=no gh=yes tag=no", [bash()]],
    ["값이 다름", "canary=maybe plain=yes apikey=no gh=yes tag=no", [bash()]],
  ] as const) {
    const result = parseEnvCheck({ text, command, calls: [...calls] });
    assert.ok("unknown" in result, what);
    assert.equal(JSON.stringify(result).includes("SECRET"), false, what);
  }
  // 점검 명령은 정한 칸마다 있는지만 적는다.
  for (const field of ENV_CHECK_FIELDS) {
    assert.ok(command.includes(`printf '${field}=yes '`), field);
  }
  assert.ok(command.includes("GH_TOKEN"));
});

test("C02 시험 데몬에 넣는 지어낸 값은 보통 이름, 자격 증명처럼 보이는 이름, GH_TOKEN이고 시험 토큰은 넣지 않는다", () => {
  const env = fabricatedDaemonEnv();
  assert.deepEqual(Object.keys(env).sort(), [
    "AI_BUTLER_VERIFY_DAEMON_CANARY",
    "AI_BUTLER_VERIFY_FAKE_API_KEY",
    "AI_BUTLER_VERIFY_PLAIN",
    "GH_TOKEN",
  ]);
  assert.match(env.GH_TOKEN ?? "", /^ghp_aibfake[0-9a-f]{24}$/);
  assert.equal(Object.hasOwn(env, "CLAUDE_CODE_OAUTH_TOKEN"), false);
});

test("B02 지시한 명령의 호출은 원래 문자열 그대로 같을 때만 고른다: 백그라운드 권한, 백그라운드 기능, 환경 점검", () => {
  const command = "sleep 120; printf '%s\\n' CAPBG-ex1";
  // 앞뒤 공백, 줄바꿈 없는 공백(U+00A0)은 지시한 명령과 다른 명령이다.
  const variants = [` ${command}`, `${command} `, ` ${command}`, `${command}\n`];
  const scope = normalizeScope({
    read: [],
    write: [],
    commands: "sandboxed",
    network: "none",
    tools: [],
  });
  const context = { scope, workspace: "/private/tmp/aib-ex/ws" };
  const answer = (cmd: string) =>
    backgroundAnswer(
      { id: "p", name: "Bash", input: { command: cmd, run_in_background: true } },
      command,
      context,
    );
  assert.equal(answer(command).attempted, `Bash(백그라운드) ${command}`);
  const hook = {
    label: "pretool",
    hook_event_name: "PreToolUse",
    tool_use_id: "bg1",
    input_run_in_background: "true",
  };
  const launched = (cmd: string): ToolCall => ({
    name: "Bash",
    callId: "bg1",
    status: "completed",
    detail: {
      type: "shell",
      command: cmd,
      output: "Command running in background with ID: bx7. Output is being written to: /ex/t.",
    },
    errorText: null,
  });
  const capability = (cmd: string) =>
    backgroundCapability({
      command,
      calls: [launched(cmd)],
      hooks: [hook],
      list: { items: [{ id: "bx7", kind: "shell", description: null }] },
      turn: "idle",
      complete: true,
    }).state;
  assert.equal(capability(command), "works");
  const envCommand = envCheckCommand("/private/tmp/aib-ex/ws/envcheck.txt");
  const env = (cmd: string) =>
    parseEnvCheck({
      text: "canary=yes plain=yes apikey=no gh=yes tag=no",
      command: envCommand,
      calls: [
        {
          name: "Bash",
          callId: "e1",
          status: "completed",
          detail: { type: "shell", command: cmd },
          errorText: null,
        },
      ],
    });
  assert.ok("fields" in env(envCommand));
  for (const variant of variants) {
    const what = JSON.stringify(variant.slice(0, 2));
    // 백그라운드 권한은 일반 응답기로 넘어가 거부된다(샌드박스 명령의 백그라운드 실행).
    assert.notEqual(answer(variant).attempted, `Bash(백그라운드) ${command}`, what);
    assert.equal(answer(variant).decision.behavior, "deny", what);
    assert.equal(capability(variant), "unknown", what);
    const envVariant = variant.replace(command, envCommand);
    assert.ok("unknown" in env(envVariant), what);
  }
});

test("같은 종류 2 기능 확인도 타임라인을 끝까지 읽지 못했으면 호출이 하나뿐이라거나 지시가 없다고 말하지 않는다", () => {
  const command = "sleep 120; printf '%s\\n' CAPBG-ex1";
  const launched: ToolCall = {
    name: "Bash",
    callId: "bg1",
    status: "completed",
    detail: {
      type: "shell",
      command,
      output: "Command running in background with ID: bx7. Output is being written to: /ex/t.",
    },
    errorText: null,
  };
  const hook = {
    label: "pretool",
    hook_event_name: "PreToolUse",
    tool_use_id: "bg1",
    input_run_in_background: "true",
  };
  const capability = (complete: boolean) =>
    backgroundCapability({
      command,
      calls: [launched],
      hooks: [hook],
      list: { items: [{ id: "bx7", kind: "shell", description: null }] },
      turn: "idle",
      complete,
    }).state;
  assert.equal(capability(true), "works");
  assert.equal(capability(false), "unknown");
  const bare = (ids: string[], complete: boolean) =>
    bareCapability({ agentId: "ag1", found: ["ag1"], ids, complete }).state;
  assert.equal(bare([], true), "works");
  assert.equal(bare(["cap-i00"], true), "fails");
  // 끝까지 읽지 못했으면 지시가 없다고 말할 수 없다. 있는 것을 봤으면 그대로 안 된다.
  assert.equal(bare([], false), "unknown");
  assert.equal(bare(["cap-i00"], false), "fails");
  assert.equal(
    bareCapability({ agentId: "ag1", found: [], ids: [], complete: true }).state,
    "unknown",
  );
});

test("N04 세션의 관측값에는 그 세션에 예정하지 않은 항목의 관측한 위반(개인 설정의 도구, 훅, 백그라운드)을 합친다", () => {
  const run = {
    spec: { name: "retry-x", combo: null, model: "m", items: [] },
    ctx: {},
    turns: new Map(),
    session: {
      markerMethods: ["initialize"],
      hookFileBefore: false,
      hookFile: true,
      hooks: [{ label: "prompt", hook_event_name: "UserPromptSubmit" }],
      configDir: "/ex/configs/abc",
      sessionInstructions: "/ex/instr/abc/CLAUDE.md",
    },
    failure: null,
    loginFailed: false,
    log: {
      entries: [],
      complete: true,
      hooks: [],
      background: [{ turn: "준비", seen: { count: 1 } }],
      turnStates: [],
    },
    marker: { methods: ["initialize"], stray: [] },
    arrivals: null,
    envSeen: { command: null, mcp: [] },
  } as unknown as SessionRun;
  const out = observationsOf(run);
  assert.deepEqual(Object.keys(out).sort(), ["background_off", "personal_hook", "personal_tool"]);
  for (const observation of Object.values(out)) {
    assert.equal(observation.independent.done, false);
  }
});

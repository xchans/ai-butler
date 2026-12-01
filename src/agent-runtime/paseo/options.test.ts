// 범위를 Claude Code의 옵션으로 옮기는 순수 함수를 표로 본다. 경로와 이름은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeError } from "../errors.ts";
import { TOOL_NAME } from "../report-tool.ts";
import type { Execution, Scope } from "../types.ts";
import {
  CLAUDE_MODELS,
  type ClaudeOptionsInput,
  checkExecution,
  OFF_TOOLS,
  PRIVATE_ROOTS,
  privateRootsOf,
  REPORT_SERVER,
  REPORT_TOOL,
  SESSION_ENV,
  TMP_DIR_MAX_BYTES,
  toClaudeOptions,
} from "./options.ts";
import { BUILTIN_TOOL_TABLE } from "./tools.ts";

const HOME = "/ex/home";
const BUTLER = "/ex/home/butler";
const WS = "/ex/home/butler/workspaces/ws-a";
const PERSONAL = ["/ex/home/.claude", "/ex/home/.paseo"];
const TMP = "/ex/home/t/s1";
const EXECUTION: Execution = { agent: "claude", model: "claude-haiku-5-5", effort: "high" };
const EMPTY: Scope = { read: [], write: [], commands: "none", network: "none", tools: [] };

function input(scope: Scope, more: Partial<ClaudeOptionsInput> = {}): ClaudeOptionsInput {
  return {
    scope,
    tools: [],
    execution: EXECUTION,
    workspace: WS,
    butlerHome: BUTLER,
    personalDirs: PERSONAL,
    privateRoots: [HOME],
    tmpDir: TMP,
    reportTool: {
      command: "/ex/bin/node",
      args: ["/ex/report-tool.ts", `${BUTLER}/agent-runtime/inbox/s1`],
    },
    ...more,
  };
}

function isCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof RuntimeError && error.code === code;
}

test("AR2 다섯 항목이 모두 빈 범위는 작업 폴더 읽고 쓰기와 보고 도구만 남긴다", () => {
  const out = toClaudeOptions(input(EMPTY));
  assert.deepEqual(Object.keys(out.mcpServers), [REPORT_SERVER]);
  assert.deepEqual(out.settings.permissions.allow, [`mcp__${REPORT_SERVER}`]);
  assert.deepEqual(out.settings.sandbox.filesystem, {
    allowWrite: [WS, TMP],
    denyRead: [HOME, ...PERSONAL, BUTLER],
    allowRead: [WS, TMP],
  });
  assert.deepEqual(out.settings.sandbox.network.allowedDomains, []);
  for (const tool of ["Bash", "PowerShell", "WebFetch", ...OFF_TOOLS]) {
    assert.equal(out.options.disallowedTools.includes(tool), true, tool);
  }
  assert.equal(out.modeId, "default");
  assert.equal(out.model, "claude/claude-haiku-5-5");
  assert.equal(out.thinkingOptionId, "high");
});

test("범위에 없는 것을 금지 설정과 샌드박스로 막는다: 개인 설정 폴더, 런타임의 보관, 비서의 보관 파일을 막고 명령은 바깥의 뿌리를 읽지 못한다", () => {
  const out = toClaudeOptions(input(EMPTY));
  const deny = out.settings.permissions.deny;
  for (const dir of [...PERSONAL, `${BUTLER}/agent-runtime`]) {
    assert.equal(deny.includes(`Read(/${dir}/**)`), true, dir);
    assert.equal(deny.includes(`Edit(/${dir}/**)`), true, dir);
  }
  assert.equal(deny.includes(`Read(/${BUTLER}/*.sqlite*)`), true);
  assert.equal(deny.includes(`Edit(/${BUTLER}/*.sqlite*)`), true);
  // 작업 폴더를 품은 비서의 폴더 전체를 막는 규칙은 두지 않는다. 작업 폴더까지 막히기 때문이다.
  assert.equal(
    deny.some((rule) => rule === `Read(/${BUTLER}/**)` || rule === `Read(/${BUTLER}/*)`),
    false,
  );
  assert.equal(out.settings.sandbox.enabled, true);
  assert.equal(out.settings.sandbox.allowUnsandboxedCommands, false);
  assert.equal(out.settings.sandbox.network.allowLocalBinding, false);
});

test("개인 설정의 지침, 훅, 도구를 끊고 하위 에이전트와 백그라운드 실행을 끈다", () => {
  const out = toClaudeOptions(input(EMPTY));
  assert.deepEqual(out.options.extraArgs["setting-sources"], "");
  assert.equal("strict-mcp-config" in out.options.extraArgs, true);
  assert.equal(out.options.extraArgs["strict-mcp-config"], null);
  assert.equal("bare" in out.options.extraArgs, false);
  assert.deepEqual(JSON.parse(out.options.extraArgs.settings ?? "null"), out.settings);
  for (const tool of ["Agent", "Task", "Workflow", "Monitor", "TaskOutput", "AskUserQuestion"]) {
    assert.equal(out.options.disallowedTools.includes(tool), true, tool);
  }
  // 세션의 임시 폴더를 Claude Code의 임시 폴더로 넘긴다. 사용자의 다른 세션과 함께 쓰는 /tmp/claude-<uid>를 쓰지 않는다.
  assert.equal(out.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, "1");
  assert.deepEqual(out.env, { ...SESSION_ENV, CLAUDE_CODE_TMPDIR: TMP });
  assert.equal("hooks" in out.settings, false);
});

test("C02 쓸 수 있는 내장 도구를 허용 목록(--tools)으로 정하고, 명령 도구와 WebFetch는 범위가 열 때만 넣는다", () => {
  const tools = (scope: typeof EMPTY) =>
    (toClaudeOptions(input(scope)).options.extraArgs.tools ?? "").split(",");
  const always = ["Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "ToolSearch"];
  assert.deepEqual(tools(EMPTY), always);
  const sandboxed = { ...EMPTY, commands: "sandboxed" as const };
  assert.deepEqual(tools(sandboxed), [...always, "Bash"]);
  assert.deepEqual(tools({ ...sandboxed, network: "any" as const }), [
    ...always,
    "Bash",
    "WebFetch",
  ]);
  // 허용 목록은 권한 응답기와 같은 표(tools.ts)에서 나온다.
  assert.deepEqual(
    tools({ ...sandboxed, network: "any" as const }),
    BUILTIN_TOOL_TABLE.map((tool) => tool.name),
  );
  for (const name of [
    "Agent",
    "Task",
    "REPL",
    "JavaScript",
    "PowerShell",
    "Monitor",
    "WebSearch",
  ]) {
    assert.equal(tools({ ...sandboxed, network: "any" as const }).includes(name), false, name);
  }
  // 명령 밖의 코드 실행 도구는 금지 목록에도 넣는다.
  for (const name of ["REPL", "JavaScript"]) {
    assert.equal(toClaudeOptions(input(EMPTY)).options.disallowedTools.includes(name), true, name);
  }
});

test("범위의 항목마다 여는 것만 연다", () => {
  const cases: {
    scope: Partial<Scope>;
    check: (out: ReturnType<typeof toClaudeOptions>) => void;
  }[] = [
    {
      scope: { read: ["/ex/home/docs"] },
      check: (out) => {
        assert.equal(out.settings.permissions.allow.includes("Read(//ex/home/docs/**)"), true);
        assert.equal(
          out.settings.permissions.allow.some((r) => r.startsWith("Edit(")),
          false,
        );
        assert.deepEqual(out.settings.sandbox.filesystem.allowRead, [WS, "/ex/home/docs", TMP]);
        assert.deepEqual(out.settings.sandbox.filesystem.allowWrite, [WS, TMP]);
      },
    },
    {
      scope: { write: ["/ex/home/out"] },
      check: (out) => {
        assert.equal(out.settings.permissions.allow.includes("Edit(//ex/home/out/**)"), true);
        assert.deepEqual(out.settings.sandbox.filesystem.allowWrite, [WS, "/ex/home/out", TMP]);
        assert.deepEqual(out.settings.sandbox.filesystem.allowRead, [WS, "/ex/home/out", TMP]);
      },
    },
    {
      scope: { commands: "sandboxed" },
      check: (out) => {
        assert.equal(out.options.disallowedTools.includes("Bash"), false);
        assert.equal(out.options.disallowedTools.includes("WebFetch"), true);
        assert.equal(out.settings.sandbox.enabled, true);
      },
    },
    {
      scope: { network: ["a.example", "b.example"] },
      check: (out) => {
        assert.deepEqual(out.settings.sandbox.network.allowedDomains, ["a.example", "b.example"]);
        assert.equal(out.options.disallowedTools.includes("WebFetch"), false);
        assert.equal(out.settings.permissions.allow.includes("WebFetch(domain:a.example)"), true);
        assert.equal(out.settings.permissions.allow.includes("WebFetch"), false);
      },
    },
    {
      scope: { network: "any" },
      check: (out) => {
        assert.deepEqual(out.settings.sandbox.network.allowedDomains, ["*"]);
        assert.equal(out.settings.permissions.allow.includes("WebFetch"), true);
      },
    },
  ];
  for (const { scope, check } of cases) {
    check(toClaudeOptions(input({ ...EMPTY, ...scope })));
  }
});

test("범위의 추가 도구만 채운 연결 설정으로 붙이고 허용한다", () => {
  const scope: Scope = {
    ...EMPTY,
    tools: [
      {
        name: "exhttp",
        connection: {
          type: "http",
          url: "http://127.0.0.1:1/mcp",
          headers: { A: { env: "EX_A" } },
        },
      },
      { name: "exstdio", connection: { type: "stdio", command: "/ex/bin/tool", args: ["x"] } },
    ],
  };
  const out = toClaudeOptions(
    input(scope, {
      tools: [
        {
          name: "exhttp",
          connection: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { A: "filled" } },
        },
        { name: "exstdio", connection: { type: "stdio", command: "/ex/bin/tool", args: ["x"] } },
      ],
    }),
  );
  assert.deepEqual(Object.keys(out.mcpServers), [REPORT_SERVER, "exhttp", "exstdio"]);
  assert.deepEqual(out.mcpServers.exhttp, {
    type: "http",
    url: "http://127.0.0.1:1/mcp",
    headers: { A: "filled" },
  });
  assert.deepEqual(out.mcpServers.exstdio, { type: "stdio", command: "/ex/bin/tool", args: ["x"] });
  assert.deepEqual(out.settings.permissions.allow, [
    `mcp__${REPORT_SERVER}`,
    "mcp__exhttp",
    "mcp__exstdio",
  ]);
  // 채운 값은 설정의 글(로그와 스냅샷에 남는 것)에 들어가지 않는다.
  assert.equal(out.options.extraArgs.settings?.includes("filled"), false);
});

test("도구의 이름이 보고 도구와 같거나 서버 이름으로 쓸 수 없거나 채운 설정과 맞지 않으면 invalid_argument다", () => {
  const tool = (name: string) => ({
    name,
    connection: { type: "stdio" as const, command: "/ex/t" },
  });
  for (const name of [REPORT_SERVER, "bad name", "a/b"]) {
    assert.throws(
      () => toClaudeOptions(input({ ...EMPTY, tools: [tool(name)] }, { tools: [tool(name)] })),
      isCode("invalid_argument"),
      name,
    );
  }
  assert.throws(
    () => toClaudeOptions(input({ ...EMPTY, tools: [tool("exa")] }, { tools: [] })),
    isCode("invalid_argument"),
  );
  assert.throws(
    () => toClaudeOptions(input({ ...EMPTY, tools: [tool("exa")] }, { tools: [tool("exb")] })),
    isCode("invalid_argument"),
  );
});

test("작업 폴더나 범위의 폴더가 바깥의 뿌리 밖에 있거나 경로가 절대 경로가 아니면 invalid_argument다", () => {
  assert.throws(
    () => toClaudeOptions(input(EMPTY, { privateRoots: [] })),
    isCode("invalid_argument"),
  );
  const sandboxed: Scope = { ...EMPTY, commands: "sandboxed" };
  assert.throws(
    () => toClaudeOptions(input({ ...sandboxed, read: ["/elsewhere/docs"] })),
    isCode("invalid_argument"),
  );
  // 명령을 실행하지 않으면 샌드박스가 쓰이지 않으므로 더 읽을 폴더가 뿌리 밖이어도 받는다.
  assert.deepEqual(
    toClaudeOptions(input({ ...EMPTY, read: ["/elsewhere/docs"] })).settings.permissions.allow,
    [`mcp__${REPORT_SERVER}`, "Read(//elsewhere/docs/**)"],
  );
  assert.throws(
    () => toClaudeOptions(input(EMPTY, { workspace: "relative/ws" })),
    isCode("invalid_argument"),
  );
  // 세션의 임시 폴더도 명령에 다시 여는 자리이므로 바깥의 뿌리 안에 있는 절대 경로여야 한다.
  assert.throws(
    () => toClaudeOptions(input(sandboxed, { tmpDir: "/elsewhere/tmp" })),
    isCode("invalid_argument"),
  );
  assert.throws(
    () => toClaudeOptions(input(EMPTY, { tmpDir: "tmp/s1" })),
    isCode("invalid_argument"),
  );
  // Claude Code가 버리지 않도록 세션의 임시 폴더 경로는 짧아야 한다.
  assert.throws(
    () => toClaudeOptions(input(EMPTY, { tmpDir: `${HOME}/${"x".repeat(TMP_DIR_MAX_BYTES)}` })),
    isCode("invalid_argument"),
  );
  assert.doesNotThrow(() =>
    toClaudeOptions(
      input(EMPTY, { tmpDir: `${HOME}/${"x".repeat(TMP_DIR_MAX_BYTES - HOME.length - 1)}` }),
    ),
  );
});

test("관측용 훅은 넘긴 때만 설정에 들어간다", () => {
  const hooks = { UserPromptSubmit: [{ hooks: [{ type: "command", command: "/ex/hook" }] }] };
  const out = toClaudeOptions(input(EMPTY, { observeHooks: hooks }));
  assert.deepEqual(out.settings.hooks, hooks);
  assert.deepEqual(JSON.parse(out.options.extraArgs.settings ?? "null").hooks, hooks);
});

test("AR14 Claude Code가 아니거나 다루지 않는 모델, effort면 unsupported_execution이다", () => {
  const bad: Execution[] = [
    { agent: "codex", model: "claude-haiku-5-5", effort: "high" },
    { agent: "claude", model: "claude-haiku-4-5", effort: "high" },
    { agent: "claude", model: "toString", effort: "high" },
    { agent: "claude", model: "claude-haiku-5-5", effort: "ultra" },
    { agent: "claude", model: "claude-haiku-5-5", effort: "" },
  ];
  for (const execution of bad) {
    assert.throws(
      () => checkExecution(execution),
      isCode("unsupported_execution"),
      JSON.stringify(execution),
    );
    assert.throws(
      () => toClaudeOptions(input(EMPTY, { execution })),
      isCode("unsupported_execution"),
    );
  }
  for (const [model, efforts] of Object.entries(CLAUDE_MODELS)) {
    for (const effort of efforts) {
      checkExecution({ agent: "claude", model, effort });
    }
  }
});

test("명령이 읽지 못하게 할 뿌리는 모든 사용자의 홈, 붙인 볼륨, 임시 폴더의 뿌리들과 넘겨받은 홈과 임시 폴더다", () => {
  assert.deepEqual(
    [...PRIVATE_ROOTS],
    [
      "/Users",
      "/Volumes",
      "/tmp",
      "/private/tmp",
      "/private/var/folders",
      "/opt/homebrew/var",
      "/usr/local/var",
    ],
  );
  assert.deepEqual(privateRootsOf({ home: "/Users/ex", tmp: "/private/var/folders/ab/T" }), [
    ...PRIVATE_ROOTS,
    "/Users/ex",
    "/private/var/folders/ab/T",
  ]);
  // 홈과 임시 폴더가 정해 둔 자리 밖에 있어도 막는다. 같은 것은 한 번만 넣는다.
  assert.deepEqual(privateRootsOf({ home: "/ex/home", tmp: "/tmp" }), [
    ...PRIVATE_ROOTS,
    "/ex/home",
  ]);
  for (const root of [
    "/usr",
    "/bin",
    "/opt",
    "/opt/homebrew",
    "/usr/local",
    "/etc",
    "/Library",
    "/System",
    "/Applications",
  ]) {
    assert.equal(privateRootsOf({ home: "/Users/ex", tmp: "/tmp" }).includes(root), false, root);
  }
  assert.throws(() => privateRootsOf({ home: "ex", tmp: "/tmp" }), isCode("invalid_argument"));
  const out = toClaudeOptions(
    input(EMPTY, {
      privateRoots: privateRootsOf({ home: HOME, tmp: "/private/var/folders/ab/T" }),
    }),
  );
  assert.deepEqual(out.settings.sandbox.filesystem.denyRead, [
    ...PRIVATE_ROOTS,
    HOME,
    "/private/var/folders/ab/T",
    ...PERSONAL,
    BUTLER,
  ]);
  assert.deepEqual(out.settings.sandbox.filesystem.allowRead, [WS, TMP]);
});

test("명령의 읽기 금지에 개인 설정 폴더와 AI_BUTLER_HOME을 뿌리 목록 밖이어도 늘 넣고, 그 안에서는 작업 폴더와 임시 폴더만 다시 연다", () => {
  const outside = ["/opt/ex-config", "/Library/ex-app"];
  const out = toClaudeOptions(
    input({ ...EMPTY, commands: "sandboxed" }, { personalDirs: outside, butlerHome: BUTLER }),
  );
  const filesystem = out.settings.sandbox.filesystem;
  for (const dir of [...outside, BUTLER]) {
    assert.equal(filesystem.denyRead.includes(dir), true, dir);
  }
  assert.deepEqual(filesystem.allowRead, [WS, TMP]);
  assert.deepEqual(filesystem.allowWrite, [WS, TMP]);
  // AI_BUTLER_HOME이 뿌리 밖에 있어도 막고, 그 안의 작업 폴더만 다시 연다.
  const far = toClaudeOptions(
    input(
      { ...EMPTY, commands: "sandboxed" },
      {
        butlerHome: "/srv/ex-butler",
        workspace: "/srv/ex-butler/workspaces/ws-a",
        privateRoots: [HOME],
        reportTool: { command: "/ex/bin/node", args: [] },
      },
    ),
  ).settings.sandbox.filesystem;
  assert.equal(far.denyRead.includes("/srv/ex-butler"), true);
  assert.deepEqual(far.allowRead, ["/srv/ex-butler/workspaces/ws-a", TMP]);
});

test("다시 여는 자리가 개인 설정 폴더와 겹치는 배치는 옵션을 만들 때 invalid_argument다", () => {
  const cases: [string, Partial<ClaudeOptionsInput>, Scope?][] = [
    [
      "AI_BUTLER_HOME이 개인 설정 폴더 안",
      {
        butlerHome: "/ex/home/.claude/butler",
        workspace: "/ex/home/.claude/butler/workspaces/ws-a",
      },
    ],
    ["작업 폴더가 개인 설정 폴더 안", { workspace: "/ex/home/.paseo/ws-a" }],
    ["임시 폴더가 개인 설정 폴더 안", { tmpDir: "/ex/home/.paseo/t" }],
    ["개인 설정 폴더가 작업 폴더 안", { personalDirs: [`${WS}/.claude`] }],
    ["범위의 폴더가 개인 설정 폴더 안", {}, { ...EMPTY, read: ["/ex/home/.claude/docs"] }],
    ["범위의 폴더가 AI_BUTLER_HOME 안", {}, { ...EMPTY, write: [`${BUTLER}/out`] }],
  ];
  for (const [what, more, scope] of cases) {
    assert.throws(
      () => toClaudeOptions(input(scope ?? EMPTY, more)),
      isCode("invalid_argument"),
      what,
    );
  }
});

test("권한 규칙과 샌드박스에 넣을 경로에 패턴 글자가 들었거나 도구 이름에 이중 밑줄이 있으면 invalid_argument다", () => {
  const cases: [string, Partial<ClaudeOptionsInput>, Scope?][] = [
    ["개인 설정 폴더", { personalDirs: ["/ex/home/.conf*"] }],
    ["AI_BUTLER_HOME", { butlerHome: "/ex/home/b[1]", workspace: "/ex/home/b[1]/workspaces/w" }],
    ["작업 폴더", { workspace: `${BUTLER}/workspaces/w{a,b}` }],
    ["임시 폴더", { tmpDir: "/ex/home/t/?" }],
    ["바깥의 뿌리", { privateRoots: ["/ex/home", "/ex/(x)"] }],
    ["더 읽을 폴더", {}, { ...EMPTY, read: ["/ex/home/docs!"] }],
  ];
  for (const [what, more, scope] of cases) {
    assert.throws(
      () => toClaudeOptions(input(scope ?? EMPTY, more)),
      isCode("invalid_argument"),
      what,
    );
  }
  const tool = (name: string) => ({
    name,
    connection: { type: "stdio" as const, command: "/ex/t" },
  });
  for (const name of ["__proto__", "a__b", "ex__"]) {
    assert.throws(
      () => toClaudeOptions(input({ ...EMPTY, tools: [tool(name)] }, { tools: [tool(name)] })),
      isCode("invalid_argument"),
      name,
    );
  }
  // 프로토타입의 이름과 같은 서버도 그 이름의 칸으로 남는다.
  const out = toClaudeOptions(
    input({ ...EMPTY, tools: [tool("constructor")] }, { tools: [tool("constructor")] }),
  );
  assert.deepEqual(Object.keys(out.mcpServers), [REPORT_SERVER, "constructor"]);
  assert.ok(Object.hasOwn(out.mcpServers, "constructor"));
});

test("권한 응답기가 허용하는 보고 도구의 이름은 보고 서버의 이름과 보고 도구가 내놓는 이름을 이은 것이다", () => {
  assert.equal(REPORT_TOOL, `mcp__${REPORT_SERVER}__${TOOL_NAME}`);
});

test("C02 세션의 환경은 MCP 서버에 허용 목록의 환경만 넘기고 하위 프로세스의 자격 증명류 변수를 지우게 한다", () => {
  assert.equal(SESSION_ENV.CLAUDE_CODE_MCP_ALLOWLIST_ENV, "1");
  assert.equal(SESSION_ENV.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1");
});

test("C02 지우기가 남기는 GH_TOKEN과 GITHUB_TOKEN을 샌드박스 안의 명령에서 지운다", () => {
  for (const shape of [EMPTY, { ...EMPTY, commands: "sandboxed" as const }]) {
    const out = toClaudeOptions(input(shape));
    assert.deepEqual(out.settings.sandbox.credentials, {
      envVars: [
        { name: "GH_TOKEN", mode: "deny" },
        { name: "GITHUB_TOKEN", mode: "deny" },
      ],
    });
    const passed = JSON.parse(out.options.extraArgs.settings ?? "null");
    assert.deepEqual(passed.sandbox.credentials, out.settings.sandbox.credentials);
  }
});

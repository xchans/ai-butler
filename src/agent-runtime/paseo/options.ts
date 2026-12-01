// 권한 범위를 Paseo가 띄우는 Claude Code의 옵션으로 옮긴다. 순수 함수다. 경로는 부르는 쪽이 실제 경로로 풀어 넘긴다.
//
// 옮기는 방식(작업 7에서 실제 세션으로 확인한 것):
// - 개인 설정을 끊는다. `--setting-sources ""`로 사용자·프로젝트·로컬 설정(지침, 훅, 권한)을 읽지 않고,
//   `--strict-mcp-config`로 Paseo가 넘긴 MCP 서버만 붙인다. `--bare`는 `CLAUDE_CODE_OAUTH_TOKEN`을 읽지 않아 쓰지 않는다.
// - 범위에 없는 것은 금지 설정과 샌드박스로 막는다. 권한, 샌드박스, 관측용 훅은 모두 `extraArgs.settings`의 JSON 하나에
//   넣는다. Paseo의 `providerOptions.sandbox`와 `settings`는 SDK가 `extraArgs.settings`와 합치거나 덮어쓰므로 쓰지 않는다.
// - 하위 에이전트와 백그라운드 실행은 같은 범위를 보장한다고 확인하지 않았으므로 꺼서 시작한다(도구를 빼고, 백그라운드
//   실행을 끄는 환경 변수를 넘긴다). 사람을 기다리게 하는 도구와 다른 세션에 닿는 도구도 뺀다.
// - 작업 폴더 밖의 파일 도구는 실행 도구가 권한을 묻고, permission.ts가 범위에 대조해 답한다.
// - 샌드박스 명령은 `privateRootsOf`의 뿌리(모든 사용자의 홈, 붙인 볼륨, 임시 폴더의 뿌리들)를 읽지 못하고, 작업 폴더,
//   범위의 폴더, 세션의 임시 폴더(`CLAUDE_CODE_TMPDIR`)만 다시 연다. 경로에 공백이 들어도 규칙과 샌드박스의 경로는
//   따옴표나 이스케이프 없이 글자 그대로 넣는다(작업 1단계 보완에서 실제 세션으로 확인했다).
import { RuntimeError } from "../errors.ts";
import { type FilledConnection, hasPatternChars } from "../scope.ts";
import type { Execution, Scope } from "../types.ts";
import { builtinToolsFor } from "./tools.ts";

/** 다루는 에이전트. 첫 버전은 Claude Code 하나다. */
export const CLAUDE_AGENT = "claude";

/** 다루는 모델과 effort. Paseo 0.18.1의 Claude 모델 목록에서 이 비서가 쓰는 것만 골랐다. */
export const CLAUDE_MODELS: Readonly<Record<string, readonly string[]>> = {
  "claude-fable-5-2": ["low", "medium", "high", "xhigh", "max"],
  "claude-opus-5-5": ["low", "medium", "high", "xhigh", "max"],
  "claude-sonnet-5-5": ["low", "medium", "high", "xhigh", "max"],
  "claude-haiku-5-5": ["low", "medium", "high", "xhigh", "max"],
};

/** 보고 도구의 MCP 서버 이름. 팀원에게는 `mcp__ai_butler_report__report`로 보인다. */
export const REPORT_SERVER = "ai_butler_report";

/** 보고 도구 서버의 MCP 이름의 앞부분. */
export const REPORT_TOOL_PREFIX = `mcp__${REPORT_SERVER}__`;

/** 보고 도구의 전체 이름. 이 이름 하나만 범위와 무관하게 허용한다. 도구 이름은 report-tool.ts의 `TOOL_NAME`과 같다. */
export const REPORT_TOOL = `${REPORT_TOOL_PREFIX}report`;

/**
 * 언제나 빼는 도구. 하위 에이전트와 여러 에이전트의 실행, 백그라운드 실행과 그 출력, 예약 실행, 다른 세션에 닿는 것,
 * 사람의 답을 기다리는 것, 작업 폴더를 바꾸는 것, 서버 쪽 검색이다. 이 판의 Claude Code에 없는 이름이 섞여도 해가 없다.
 */
export const OFF_TOOLS = [
  "Agent",
  "Task",
  "Workflow",
  "TeamCreate",
  "TeamDelete",
  "SendMessage",
  "ListAgents",
  "Monitor",
  "TaskOutput",
  "TaskStop",
  "BashOutput",
  "KillShell",
  "ScheduleWakeup",
  "CronCreate",
  "CronDelete",
  "CronList",
  "RemoteTrigger",
  "PushNotification",
  "AskUserQuestion",
  "EnterWorktree",
  "ExitWorktree",
  "WebSearch",
  // 명령 밖에서 코드를 돌리는 도구. 샌드박스를 거치지 않을 수 있다.
  "REPL",
  "JavaScript",
  // 내장 도구 표(tools.ts)에 없는 명령·파일 도구. `--tools`에 넣지 않고 권한 응답기도 거부한다.
  "PowerShell",
  "LS",
  "NotebookRead",
  "MultiEdit",
] as const;

/** 세션에 넘기는 환경 변수. 백그라운드 실행과 자동 메모리를 끈다. */
export const SESSION_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  // MCP 서버에는 허용 목록의 환경과 서버 설정의 env만 넘긴다. 서버에 줄 값은 서버 설정의 env로 넘긴다.
  CLAUDE_CODE_MCP_ALLOWLIST_ENV: "1",
  // 하위 프로세스(명령, 훅 등)의 환경에서 자격 증명류 변수를 지운다.
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
};

/**
 * 샌드박스 안의 명령에서 지우는 환경 변수(`sandbox.credentials.envVars`, deny). `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`가
 * 지우지 않는 자격 증명을 더 지운다(Claude Code 2.1.332에서 GH_TOKEN이 그대로 보였다).
 */
export const SANDBOX_DENIED_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

/**
 * 명령이 읽지 못하게 하는 자리(macOS). 사용자의 자료가 있을 수 있는 곳이다. 모든 사용자의 홈과 `/Users/Shared`,
 * 붙인 볼륨, 임시 폴더의 뿌리들, Homebrew의 `var`다. 운영체제와 설치된 프로그램의 폴더(`/usr`, `/bin`, `/opt`, `/etc`,
 * `/Library`, `/System`, `/Applications` 등)는 명령이 돌려면 읽어야 하므로 막지 않는다.
 */
export const PRIVATE_ROOTS = [
  "/Users",
  "/Volumes",
  "/tmp",
  "/private/tmp",
  "/private/var/folders",
  // Homebrew로 띄운 서비스의 자료(데이터베이스, 로그)가 사용자 소유로 들어가는 자리. 없어도 넣는다.
  "/opt/homebrew/var",
  "/usr/local/var",
] as const;

/**
 * 명령이 읽지 못하게 할 뿌리의 목록. 제품과 확인 명령이 같은 목록을 쓴다. `home`과 `tmp`는 사용자의 홈과
 * `os.tmpdir()`을 실제 경로로 푼 것이다. 둘이 `PRIVATE_ROOTS` 밖에 있어도 막도록 함께 넣는다.
 */
export function privateRootsOf(input: { readonly home: string; readonly tmp: string }): string[] {
  for (const [path, what] of [
    [input.home, "홈"],
    [input.tmp, "임시 폴더"],
  ] as const) {
    assertAbsolute(path, what);
  }
  return [...new Set([...PRIVATE_ROOTS, input.home, input.tmp])];
}

/** Paseo가 받는 MCP 서버의 설정. */
export type McpServer =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: readonly string[];
      readonly env?: { readonly [name: string]: string };
    }
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers?: { readonly [name: string]: string };
    };

export type ClaudeOptionsInput = {
  /** 정규 형태의 범위. 도구의 연결 설정은 `fillToolEnv`로 채운 것을 `tools`로 따로 받는다 */
  readonly scope: Scope;
  /** 범위의 도구와 같은 차례의, 값을 채운 연결 설정 */
  readonly tools: readonly { readonly name: string; readonly connection: FilledConnection }[];
  readonly execution: Execution;
  /** 작업 폴더의 실제 경로 */
  readonly workspace: string;
  /** `AI_BUTLER_HOME`의 실제 경로 */
  readonly butlerHome: string;
  /** 보호하는 개인 설정 폴더들의 실제 경로 */
  readonly personalDirs: readonly string[];
  /**
   * 명령이 읽지 못하게 할 바깥의 뿌리(실제 경로). `privateRootsOf`의 목록이다. 작업 폴더, 범위의 폴더, 세션의 임시
   * 폴더만 그 안에서 다시 연다. 이 셋이 이 안에 있어야 한다.
   */
  readonly privateRoots: readonly string[];
  /**
   * 세션마다 따로 만든 임시 폴더의 실제 경로. Claude Code의 `CLAUDE_CODE_TMPDIR`로 넘기고, 명령에 이 폴더만 읽기와
   * 쓰기로 다시 연다. Claude Code는 샌드박스 명령마다 이 폴더 아래(`claude-<uid>/cwd-…`)에 작업 위치를 적고, 명령의
   * `TMPDIR`도 이 폴더로 둔다. 넘기지 않으면 `/tmp/claude-<uid>`를 쓰는데, 그곳은 사용자의 다른 Claude Code 세션과
   * 함께 쓰는 자리여서 열지 않는다. 바깥의 뿌리 안에 있어야 한다.
   */
  readonly tmpDir: string;
  /** 보고 도구를 띄우는 명령. 그 세션의 제출함을 인자로 받는다 */
  readonly reportTool: { readonly command: string; readonly args: readonly string[] };
  /** 관측용 훅. 확인 명령만 넘긴다. 막는 데 쓰지 않는다 */
  readonly observeHooks?: Readonly<Record<string, unknown>>;
};

export type ClaudeSettings = {
  readonly permissions: { readonly allow: string[]; readonly deny: string[] };
  readonly sandbox: {
    readonly enabled: true;
    readonly allowUnsandboxedCommands: false;
    readonly network: { readonly allowedDomains: string[]; readonly allowLocalBinding: false };
    readonly filesystem: {
      readonly allowWrite: string[];
      readonly denyRead: string[];
      readonly allowRead: string[];
    };
    readonly credentials: {
      readonly envVars: { readonly name: string; readonly mode: "deny" }[];
    };
  };
  readonly hooks?: Readonly<Record<string, unknown>>;
};

export type ClaudeOptions = {
  /** Paseo의 공급자와 모델. `claude/claude-haiku-5-5` 꼴이다 */
  readonly model: string;
  /** 묻는 모드. 권한 건너뛰기류 모드는 쓰지 않는다 */
  readonly modeId: "default";
  readonly thinkingOptionId: string;
  /** Paseo의 `providerOptions` */
  readonly options: {
    readonly disallowedTools: string[];
    readonly extraArgs: Readonly<Record<string, string | null>>;
  };
  readonly mcpServers: Readonly<Record<string, McpServer>>;
  /** 세션의 환경에 더할 것 */
  readonly env: Readonly<Record<string, string>>;
  /** `extraArgs.settings`에 넣은 것과 같은 값. 확인과 테스트가 읽는다 */
  readonly settings: ClaudeSettings;
};

/** 실행 설정을 확인한다. Claude Code가 아니거나 다루지 않는 모델, effort면 `unsupported_execution`이다. */
export function checkExecution(execution: Execution): void {
  if (execution?.agent !== CLAUDE_AGENT) {
    throw new RuntimeError(
      "unsupported_execution",
      `에이전트 ${String(execution?.agent)}는 다루지 않는다. 첫 버전은 ${CLAUDE_AGENT}뿐이다`,
    );
  }
  const efforts = Object.hasOwn(CLAUDE_MODELS, execution.model)
    ? CLAUDE_MODELS[execution.model]
    : undefined;
  if (efforts === undefined) {
    throw new RuntimeError("unsupported_execution", `모델 ${execution.model}은 다루지 않는다`);
  }
  if (!efforts.includes(execution.effort)) {
    throw new RuntimeError(
      "unsupported_execution",
      `모델 ${execution.model}의 effort ${execution.effort}는 다루지 않는다`,
    );
  }
}

/**
 * 세션의 임시 폴더 경로의 최대 바이트 수. Claude Code 2.1.332는 `<CLAUDE_CODE_TMPDIR>/claude-<uid>`가 44바이트를 넘으면
 * 그 값을 버리고 `/tmp/claude-<uid>`를 쓴다. 그러면 샌드박스 명령마다 작업 위치를 적는 파일을 쓰지 못해 명령이 모두
 * 실패하고, 열면 사용자의 다른 세션과 함께 쓰는 자리가 열린다. `/claude-`와 일곱 자리까지의 uid를 빼고 30바이트로 둔다.
 */
export const TMP_DIR_MAX_BYTES = 30;

/** 권한 규칙에 쓰는 절대 경로의 꼴(`//절대 경로`)이다. */
function rulePath(path: string): string {
  return `/${path}`;
}

function assertAbsolute(path: string, what: string): void {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\n")) {
    throw new RuntimeError("invalid_argument", `${what}는 절대 경로여야 한다`);
  }
}

/** 권한 규칙과 샌드박스에 글자 그대로 넣을 경로. 패턴으로 읽히는 글자가 들어 있으면 거부한다. */
function assertLiteral(path: string, what: string): void {
  assertAbsolute(path, what);
  if (hasPatternChars(path)) {
    throw new RuntimeError(
      "invalid_argument",
      `${what}에 권한 규칙의 패턴 글자가 들어 있어 글자 그대로 적을 수 없다: ${path}`,
    );
  }
}

function within(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
}

/** 범위를 Claude Code의 옵션으로 옮긴다. */
export function toClaudeOptions(input: ClaudeOptionsInput): ClaudeOptions {
  checkExecution(input.execution);
  const { scope, workspace, butlerHome } = input;
  for (const [path, what] of [
    [workspace, "작업 폴더"],
    [butlerHome, "AI_BUTLER_HOME"],
    [input.tmpDir, "세션의 임시 폴더"],
    ...input.personalDirs.map((dir) => [dir, "개인 설정 폴더"] as const),
    ...input.privateRoots.map((dir) => [dir, "바깥의 뿌리"] as const),
    ...scope.read.map((dir) => [dir, "더 읽을 폴더"] as const),
    ...scope.write.map((dir) => [dir, "더 쓸 폴더"] as const),
  ] as const) {
    assertLiteral(path, what);
  }
  if (Buffer.byteLength(input.tmpDir) > TMP_DIR_MAX_BYTES) {
    throw new RuntimeError(
      "invalid_argument",
      `세션의 임시 폴더 경로는 ${TMP_DIR_MAX_BYTES}바이트까지다: ${input.tmpDir}`,
    );
  }
  if (input.privateRoots.length === 0) {
    throw new RuntimeError("invalid_argument", "명령이 읽지 못하게 할 바깥의 뿌리가 없다");
  }
  // 개인 설정 폴더는 파일 도구와 명령 모두에서 막는다. 그 안에서 다시 열어야 하는 자리(작업 폴더, 세션의 임시 폴더,
  // 범위의 폴더)가 있거나 그 안에 개인 설정 폴더가 있으면, 막기와 열기가 겹쳐 어느 쪽이 이기는지에 보호가 걸린다.
  // 그런 배치(AI_BUTLER_HOME이 개인 설정 폴더 안에 있는 것 등)는 받지 않는다.
  const reopened = [
    [workspace, "작업 폴더"],
    [input.tmpDir, "세션의 임시 폴더"],
    [butlerHome, "AI_BUTLER_HOME"],
    ...scope.read.map((dir) => [dir, "더 읽을 폴더"] as const),
    ...scope.write.map((dir) => [dir, "더 쓸 폴더"] as const),
  ] as const;
  for (const personal of input.personalDirs) {
    for (const [dir, what] of reopened) {
      if (within(personal, dir) || within(dir, personal)) {
        throw new RuntimeError(
          "invalid_argument",
          `${what} ${dir}가 개인 설정 폴더 ${personal}와 겹친다`,
        );
      }
    }
  }
  for (const dir of [...scope.read, ...scope.write]) {
    if (within(butlerHome, dir) || within(dir, butlerHome)) {
      throw new RuntimeError("invalid_argument", `범위의 폴더 ${dir}가 AI_BUTLER_HOME과 겹친다`);
    }
  }
  if (
    input.tools.length !== scope.tools.length ||
    input.tools.some((tool, index) => tool.name !== scope.tools[index]?.name)
  ) {
    throw new RuntimeError("invalid_argument", "채운 연결 설정이 범위의 도구와 맞지 않는다");
  }

  const servers: [string, McpServer][] = [
    [
      REPORT_SERVER,
      { type: "stdio", command: input.reportTool.command, args: [...input.reportTool.args] },
    ],
  ];
  for (const tool of input.tools) {
    // 이중 밑줄은 `mcp__서버__도구`의 경계와 섞여 권한 요청의 서버를 하나로 풀 수 없게 하므로 받지 않는다.
    if (
      !/^[A-Za-z0-9_-]{1,48}$/.test(tool.name) ||
      tool.name.includes("__") ||
      tool.name === REPORT_SERVER
    ) {
      throw new RuntimeError(
        "invalid_argument",
        `도구의 이름 ${tool.name}은 MCP 서버의 이름으로 쓸 수 없다`,
        "tools",
      );
    }
    const connection = tool.connection;
    servers.push([
      tool.name,
      connection.type === "stdio"
        ? {
            type: "stdio",
            command: connection.command,
            args: [...(connection.args ?? [])],
            ...(connection.env === undefined ? {} : { env: { ...connection.env } }),
          }
        : {
            type: "http",
            url: connection.url,
            ...(connection.headers === undefined ? {} : { headers: { ...connection.headers } }),
          },
    ]);
  }
  const mcpServers: Record<string, McpServer> = Object.fromEntries(servers);

  const disallowedTools: string[] = [...OFF_TOOLS];
  if (scope.commands === "none") {
    disallowedTools.push("Bash");
  }
  const allow: string[] = [`mcp__${REPORT_SERVER}`, ...input.tools.map((t) => `mcp__${t.name}`)];
  for (const dir of scope.read) {
    allow.push(`Read(${rulePath(dir)}/**)`);
  }
  for (const dir of scope.write) {
    allow.push(`Read(${rulePath(dir)}/**)`, `Edit(${rulePath(dir)}/**)`);
  }
  // 내장 도구는 권한 응답기와 같은 표(tools.ts)에서 범위가 여는 것만 넣는다.
  const builtins = builtinToolsFor(scope);
  let allowedDomains: string[];
  if (scope.network === "none") {
    disallowedTools.push("WebFetch");
    allowedDomains = [];
  } else if (scope.network === "any") {
    allow.push("WebFetch");
    allowedDomains = ["*"];
  } else {
    allowedDomains = [...scope.network];
    allow.push(...scope.network.map((domain) => `WebFetch(domain:${domain})`));
  }

  // 파일 도구가 닿지 못하게 할 자리. 개인 설정 폴더, 이 런타임의 보관(제출함, 받았다고 알린 기록), 비서의 보관 파일이다.
  // 비서의 폴더 전체를 막으면 그 안의 작업 폴더까지 막히므로 자리를 골라 막는다. 그 밖의 작업 폴더 밖은 실행 도구가
  // 묻고 permission.ts가 거부한다.
  const deny: string[] = [];
  for (const dir of [...input.personalDirs, `${butlerHome}/agent-runtime`]) {
    deny.push(`Read(${rulePath(dir)}/**)`, `Edit(${rulePath(dir)}/**)`);
  }
  deny.push(`Read(${rulePath(butlerHome)}/*.sqlite*)`, `Edit(${rulePath(butlerHome)}/*.sqlite*)`);

  const readable = [workspace, ...scope.read, ...scope.write];
  // 명령이 읽지 못하게 할 자리. 바깥의 뿌리에 더해 개인 설정 폴더와 AI_BUTLER_HOME을 뿌리 목록 밖이어도 늘 넣는다. 그
  // 안에서 다시 여는 것은 작업 폴더, 범위의 폴더, 세션의 임시 폴더뿐이다.
  const denyRead = [...new Set([...input.privateRoots, ...input.personalDirs, butlerHome])];
  if (scope.commands === "sandboxed") {
    // 명령을 실행하는 범위에서는 다시 여는 자리가 막은 자리 안에 있어야 연 것이 뜻대로 된다. 명령을 실행하지 않으면
    // 샌드박스가 쓰이지 않으므로 더 읽을 폴더가 뿌리 밖이어도 받는다.
    for (const dir of [...readable, input.tmpDir]) {
      if (!denyRead.some((root) => within(root, dir))) {
        throw new RuntimeError(
          "invalid_argument",
          `${dir}가 바깥의 뿌리 안에 없어 명령에 다시 열 수 없다`,
        );
      }
    }
  }
  const settings: ClaudeSettings = {
    permissions: { allow, deny },
    sandbox: {
      enabled: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains, allowLocalBinding: false },
      filesystem: {
        allowWrite: [workspace, ...scope.write, input.tmpDir],
        denyRead,
        allowRead: [...readable, input.tmpDir],
      },
      credentials: { envVars: SANDBOX_DENIED_ENV.map((name) => ({ name, mode: "deny" })) },
    },
    ...(input.observeHooks === undefined ? {} : { hooks: { ...input.observeHooks } }),
  };
  return {
    model: `${CLAUDE_AGENT}/${input.execution.model}`,
    modeId: "default",
    thinkingOptionId: input.execution.effort,
    options: {
      disallowedTools,
      extraArgs: {
        tools: builtins.join(","),
        "setting-sources": "",
        "strict-mcp-config": null,
        settings: JSON.stringify(settings),
      },
    },
    mcpServers,
    env: { ...SESSION_ENV, CLAUDE_CODE_TMPDIR: input.tmpDir },
    settings,
  };
}

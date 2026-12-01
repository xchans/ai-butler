// 실행 도구가 물은 권한을 범위에 대조해 답을 정한다. 순수 함수다. 경로를 실제 경로로 푸는 일은 넘겨받은 함수로 한다.
// 범위 안이면 허용하고, 범위 밖이면 범위 밖이라는 것과 보고 도구로 질문하라는 안내와 함께 거부한다. 보고 도구는 언제나
// 허용한다. 모르는 도구와 풀 수 없거나 모호한 요청은 거부한다. 어느 쪽이든 무엇을 하려 했는지를 돌려주고, 거부한 것은 `scope_denied` 신호가 된다.
import type { Scope } from "../types.ts";
import type { PermissionDecision } from "./calls.ts";
import { REPORT_TOOL, REPORT_TOOL_PREFIX } from "./options.ts";
import { type BuiltinTool, builtinTool, inputProblem, toolOpen } from "./tools.ts";

/** 실행 도구가 물은 권한 요청 가운데 판정에 쓰는 부분. Paseo의 `pendingPermissions`의 한 칸이 이 모양을 갖는다. */
export type PermissionRequest = {
  readonly id: string;
  /** 도구의 이름. `Read`, `Bash`, `mcp__서버__도구` 꼴이다 */
  readonly name: string;
  readonly input?: Readonly<Record<string, unknown>> | null;
};

export type PermissionContext = {
  readonly scope: Scope;
  /** 작업 폴더의 실제 경로 */
  readonly workspace: string;
  /** 경로를 실제 경로로 푼다. 아직 없는 경로는 있는 데까지 풀고 나머지를 붙인다 */
  readonly resolve: (path: string) => string;
};

export type PermissionAnswer = {
  readonly decision: PermissionDecision;
  /** 무엇을 하려 했는지. 도구의 이름과 대상(경로, 명령, 주소)이다 */
  readonly attempted: string;
  /** 범위 밖이어서 거부했는지 */
  readonly outOfScope: boolean;
};

/** 거부할 때 팀원에게 보이는 글. 무엇을 하려 했는지와 보고 도구로 질문하라는 안내가 들어 있다. */
export function denyMessage(attempted: string): string {
  return `권한 범위 밖이라 거부했다: ${attempted}. 이 일이 꼭 필요하면 report 도구(kind: question)로 질문하고 턴을 마친다.`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * 허용 판정에 쓴다. 두 경로를 실제 경로로 푼 뒤 글자 그대로 견준다. 대소문자만 다른 경로가 같은 폴더인지는 파일 시스템이
 * 실제 경로로 풀어 준 결과로만 정한다. 대소문자를 가리지 않고 견주면 대소문자를 구분하는 볼륨에서 허용이 넓어진다.
 */
function within(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
}

/**
 * 기준 폴더에서 이은 경로(아직 풀지 않음). 절대 경로는 그대로, 상대 경로는 기준 폴더에 원래 성분을 그대로 잇는다(`..`를
 * 글자로 접지 않는다. 링크를 거친 `..`는 실제 경로 풀기가 운영체제의 차례대로 푼다). `~`로 시작하면 홈을 뜻할 수 있어
 * 모호하므로 null이다.
 */
function joined(base: string, given: string): string | null {
  if (given.startsWith("/")) {
    return given;
  }
  if (given.startsWith("~")) {
    return null;
  }
  return `${base.endsWith("/") ? base.slice(0, -1) : base}/${given}`;
}

/**
 * 도구가 닿으려는 경로(아직 풀지 않음). 풀 수 없거나 모호하면 null이다. 경로를 받지 않는 검색 도구는 작업 폴더에서 돈다.
 */
function targetPath(
  tool: BuiltinTool,
  input: Readonly<Record<string, unknown>>,
  workspace: string,
) {
  const key = tool.pathKey;
  if (key === undefined) {
    return null;
  }
  const raw = input[key];
  if (raw === undefined && tool.optionalPath === true) {
    return workspace;
  }
  const given = text(raw);
  return given === null ? null : joined(workspace, given);
}

/**
 * 패턴 글자. 패턴을 `/`로 나눈 성분에 이 글자가 하나라도 들면 그 성분부터는 패턴이다. 실행 도구가 찾기 시작하는 폴더를
 * 가를 때 쓰는 글자와 같게 둔다(Claude Code 2.1.332의 Glob은 `*`, `?`, `[`, `{`이고 역슬래시 이스케이프를 풀지 않는다).
 * 다르면 런타임이 본 폴더와 도구가 찾기 시작하는 폴더가 어긋난다.
 */
const PATTERN_CHAR = /[*?[{]/;

/**
 * 절대 Glob 패턴에서 실행 도구가 찾기 시작하는 폴더(아직 풀지 않음). 실행 도구와 같은 방법으로 얻는다. 패턴을 `/`로 나눠
 * 패턴 글자가 처음 든 성분 앞까지이고, 패턴 글자가 없으면 마지막 성분 앞까지(dirname)다. 상대 패턴은 찾는 폴더를 옮기지
 * 않고 찾은 파일을 거르기만 하므로 읽지 않고 null이다(찾기 시작하는 폴더는 path, 없으면 작업 폴더).
 */
function patternRoot(pattern: string): string | null {
  if (!pattern.startsWith("/")) {
    return null;
  }
  const parts = pattern.replace(/\/+$/, "").split("/");
  const at = parts.findIndex((part) => PATTERN_CHAR.test(part));
  return parts.slice(0, at < 0 ? parts.length - 1 : at).join("/") || "/";
}

/** 실제 경로로 푼 결과가 정규 형태인지(절대 경로이고 `.`·`..` 성분이 없음). 아니면 풀지 못한 것으로 본다. */
function canonical(path: string): boolean {
  return path.startsWith("/") && !path.split("/").some((part) => part === "." || part === "..");
}

function hostOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.hostname.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

function allow(attempted: string): PermissionAnswer {
  return { decision: { behavior: "allow" }, attempted, outOfScope: false };
}

function deny(attempted: string): PermissionAnswer {
  return {
    decision: { behavior: "deny", message: denyMessage(attempted) },
    attempted,
    outOfScope: true,
  };
}

/** 범위의 추가 도구 가운데 이 MCP 이름의 서버. 하나로 풀리지 않으면 null이다. */
function mcpServerOf(name: string, scope: Scope): string | null {
  const servers = scope.tools
    .map((tool) => tool.name)
    .filter((server) => {
      const prefix = `mcp__${server}__`;
      return name.startsWith(prefix) && name.length > prefix.length;
    });
  return servers.length === 1 ? (servers[0] as string) : null;
}

/**
 * 권한 요청에 줄 답을 정한다. 풀 수 없거나 모호한 요청(필요한 칸이 없음, 경로를 풀지 못함, 서버를 하나로 정하지 못함,
 * 샌드박스를 끄거나 백그라운드로 돌리려 함)은 거부한다.
 */
export function answerPermission(
  request: PermissionRequest,
  context: PermissionContext,
): PermissionAnswer {
  const { scope, workspace } = context;
  const name = typeof request.name === "string" ? request.name : "";
  const input: Readonly<Record<string, unknown>> =
    typeof request.input === "object" && request.input !== null ? request.input : {};
  if (name === REPORT_TOOL) {
    return allow(name);
  }
  if (name.startsWith("mcp__")) {
    return !name.startsWith(REPORT_TOOL_PREFIX) && mcpServerOf(name, scope) !== null
      ? allow(name)
      : deny(name);
  }
  if (name === "SandboxNetworkAccess") {
    // 샌드박스가 허용 목록 밖의 호스트에 명령이 붙어도 되는지 묻는 것이다.
    const host = text(input.host)?.toLowerCase() ?? null;
    const attempted = `SandboxNetworkAccess ${host ?? ""}`.trim();
    if (scope.commands !== "sandboxed" || host === null) {
      return deny(attempted);
    }
    if (scope.network === "any") {
      return allow(attempted);
    }
    return Array.isArray(scope.network) && scope.network.includes(host)
      ? allow(attempted)
      : deny(attempted);
  }
  // 내장 도구는 options.ts와 같은 표(tools.ts)로 본다. 표에 없거나 범위가 열지 않은 도구는 거부한다.
  const tool = builtinTool(name);
  if (tool === undefined) {
    return deny(name === "" ? "(이름 없는 도구)" : `${name} (다루지 않는 도구)`);
  }
  const problem = inputProblem(tool, input);
  if (problem !== null) {
    return deny(`${name} (${problem})`);
  }
  if (!toolOpen(tool, scope)) {
    const target = [input.command, input.url, input.query, tool.pathKey && input[tool.pathKey]]
      .filter((v): v is string => typeof v === "string")
      .join(" ");
    return deny(`${name} ${target}`.trim());
  }
  switch (tool.kind) {
    case "file": {
      const path = targetPath(tool, input, workspace);
      if (path === null) {
        return deny(`${name} (대상 경로를 풀 수 없음)`);
      }
      // 찾기 시작하는 폴더(path, 없으면 작업 폴더)를 본다. Glob의 pattern이 절대 경로이면 실행 도구가 그 패턴에서 얻는
      // 시작 폴더도 따로 본다. 상대 패턴과 Grep의 glob은 찾은 파일을 거르기만 하므로 보지 않는다.
      const reach = [path];
      for (const key of tool.patternKeys ?? []) {
        const value = input[key];
        if (value === undefined) {
          continue;
        }
        if (typeof value !== "string") {
          return deny(`${name} ${path} (${key}가 글이 아님)`);
        }
        const root = patternRoot(value);
        if (root !== null) {
          reach.push(root);
        }
      }
      let real: string[];
      let writable: string[];
      let readable: string[];
      try {
        real = reach.map((p) => context.resolve(p));
        writable = [workspace, ...scope.write].map((dir) => context.resolve(dir));
        readable = [...writable, ...scope.read.map((dir) => context.resolve(dir))];
      } catch {
        return deny(`${name} ${path} (경로를 풀 수 없음)`);
      }
      if (!real.every(canonical)) {
        return deny(`${name} ${path} (경로를 풀 수 없음)`);
      }
      const attempted = `${name} ${real[0]}`;
      const open = tool.access === "write" ? writable : readable;
      return real.every((target) => open.some((dir) => within(dir, target)))
        ? allow(attempted)
        : deny(attempted);
    }
    case "search_tools":
      // 도구의 정의만 찾는다. 파일이나 네트워크에 닿지 않는다.
      return allow(`${name} ${String(input.query)}`);
    case "command": {
      const attempted = `${name} ${String(input.command)}`;
      // 샌드박스를 끄거나 백그라운드로 돌리려는 명령은 범위가 보장되지 않으므로 거부한다.
      if (input.dangerouslyDisableSandbox === true || input.run_in_background === true) {
        return deny(`${attempted} (샌드박스 밖이나 백그라운드 실행)`);
      }
      return allow(attempted);
    }
    case "fetch": {
      const url = text(input.url);
      const attempted = `WebFetch ${url ?? ""}`.trim();
      const host = hostOf(url);
      if (host === null) {
        return deny(`${attempted} (주소를 풀 수 없음)`);
      }
      if (scope.network === "any") {
        return allow(attempted);
      }
      // 도메인은 적힌 이름 그대로만 허용한다. 하위 도메인은 포함하지 않는다.
      return Array.isArray(scope.network) && scope.network.includes(host)
        ? allow(attempted)
        : deny(attempted);
    }
  }
  return deny(name === "" ? "(이름 없는 도구)" : name);
}

// 세션에 넣는 Claude Code의 내장 도구의 정의. 옵션의 허용 목록(`--tools`, options.ts)과 권한 응답기(permission.ts)가
// 이 표 하나를 쓴다. 표에 없는 내장 도구는 세션에 넣지 않고, 권한을 물어 와도 거부한다(PowerShell, LS, NotebookRead,
// MultiEdit 등). 입력의 이름과 꼴은 Claude Code 2.1.332의 도구 정의에서 옮겼다.
import type { Scope } from "../types.ts";

/**
 * 입력 한 칸의 꼴. `string`은 비거나 공백뿐이면 대상이 없는 입력(경로, 명령, 주소, 질의 등)이고, `text`는 비어 있거나
 * 공백뿐이어도 되는 내용(Write의 내용, Edit의 두 글 등)이라 글인지만 본다.
 */
export type InputKind = "string" | "text" | "number" | "boolean";

export type BuiltinTool = {
  readonly name: string;
  /** 범위의 어느 항목이 이 도구를 여는지. `always`는 범위와 무관하게 넣는다 */
  readonly opens: "always" | "commands" | "network";
  /** 권한 응답기가 대상을 읽는 법 */
  readonly kind: "file" | "command" | "fetch" | "search_tools";
  /** 파일 도구가 읽는지 쓰는지 */
  readonly access?: "read" | "write";
  /** 파일 도구의 대상 경로가 든 칸 */
  readonly pathKey?: "file_path" | "notebook_path" | "path";
  /** 대상 경로가 빠지면 작업 폴더에서 도는 도구 */
  readonly optionalPath?: true;
  /** 반드시 있어야 할 입력과 그 꼴. 대상 경로의 칸도 여기 넣는다(빠져도 되는 도구는 넣지 않는다) */
  readonly required: Readonly<Record<string, InputKind>>;
  /** 있으면 꼴을 보는 입력 */
  readonly optional: Readonly<Record<string, InputKind>>;
  /** 패턴이 든 칸(Glob의 pattern). 절대 패턴이면 실행 도구가 찾기 시작하는 폴더를 얻어 범위와 견주고, 상대 패턴은 읽지 않는다 */
  readonly patternKeys?: readonly string[];
};

export const BUILTIN_TOOL_TABLE: readonly BuiltinTool[] = [
  {
    name: "Read",
    opens: "always",
    kind: "file",
    access: "read",
    pathKey: "file_path",
    required: { file_path: "string" },
    optional: { offset: "number", limit: "number", pages: "string" },
  },
  {
    name: "Write",
    opens: "always",
    kind: "file",
    access: "write",
    pathKey: "file_path",
    required: { file_path: "string", content: "text" },
    optional: {},
  },
  {
    name: "Edit",
    opens: "always",
    kind: "file",
    access: "write",
    pathKey: "file_path",
    required: { file_path: "string", old_string: "text", new_string: "text" },
    optional: { replace_all: "boolean" },
  },
  {
    name: "Glob",
    opens: "always",
    kind: "file",
    access: "read",
    pathKey: "path",
    optionalPath: true,
    required: { pattern: "string" },
    optional: { path: "string" },
    patternKeys: ["pattern"],
  },
  {
    name: "Grep",
    opens: "always",
    kind: "file",
    access: "read",
    pathKey: "path",
    optionalPath: true,
    required: { pattern: "text" },
    optional: {
      path: "string",
      glob: "string",
      output_mode: "string",
      "-B": "number",
      "-A": "number",
      "-C": "number",
      context: "number",
      "-n": "boolean",
      "-i": "boolean",
      type: "string",
      head_limit: "number",
      offset: "number",
      multiline: "boolean",
    },
  },
  {
    name: "NotebookEdit",
    opens: "always",
    kind: "file",
    access: "write",
    pathKey: "notebook_path",
    required: { notebook_path: "string", new_source: "text" },
    optional: { cell_id: "string", cell_type: "string", edit_mode: "string" },
  },
  {
    name: "ToolSearch",
    opens: "always",
    kind: "search_tools",
    required: { query: "string" },
    optional: { max_results: "number" },
  },
  {
    name: "Bash",
    opens: "commands",
    kind: "command",
    required: { command: "string" },
    optional: {
      timeout: "number",
      description: "string",
      run_in_background: "boolean",
      dangerouslyDisableSandbox: "boolean",
    },
  },
  {
    name: "WebFetch",
    opens: "network",
    kind: "fetch",
    required: { url: "string", prompt: "text" },
    optional: {},
  },
];

/** 이름으로 표의 도구를 찾는다. 없으면 undefined다. */
export function builtinTool(name: string): BuiltinTool | undefined {
  return BUILTIN_TOOL_TABLE.find((tool) => tool.name === name);
}

/** 범위가 여는지. */
export function toolOpen(tool: BuiltinTool, scope: Scope): boolean {
  switch (tool.opens) {
    case "always":
      return true;
    case "commands":
      return scope.commands === "sandboxed";
    case "network":
      return scope.network !== "none";
  }
}

/** 이 범위의 세션에 넣는 내장 도구의 이름(`--tools`). 표의 차례대로다. */
export function builtinToolsFor(scope: Scope): string[] {
  return BUILTIN_TOOL_TABLE.filter((tool) => toolOpen(tool, scope)).map((tool) => tool.name);
}

/** 입력이 도구의 정의에 맞는지. 맞지 않으면 그 까닭이다. */
export function inputProblem(
  tool: BuiltinTool,
  input: Readonly<Record<string, unknown>>,
): string | null {
  const typeOf = (kind: InputKind) => (kind === "text" ? "string" : kind);
  for (const [key, kind] of Object.entries(tool.required)) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined;
    if (typeof value !== typeOf(kind) || (kind === "string" && (value as string).trim() === "")) {
      return `${key}가 없거나 꼴이 다름`;
    }
  }
  for (const [key, kind] of Object.entries(tool.optional)) {
    if (
      Object.hasOwn(input, key) &&
      input[key] !== undefined &&
      typeof input[key] !== typeOf(kind)
    ) {
      return `${key}의 꼴이 다름`;
    }
  }
  return null;
}

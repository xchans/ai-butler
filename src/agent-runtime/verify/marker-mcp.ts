// 확인 명령이 지어낸 개인 설정에 붙이는 MCP 서버. 표식 이름의 도구 하나와 프롬프트 하나를 내놓고, 도구는 아무 일도
// 하지 않는다. 받은 MCP 메서드의 이름과 시각, 띄운 세션의 이름표(환경 변수 AI_BUTLER_VERIFY_SESSION)만 넘겨받은 기록
// 파일에 한 줄씩 적는다. 인자와 내용은 적지 않는다. 이름표로 어느 세션이 띄웠는지 가린다. 데몬이 따로 띄운 것에는 없다.
// 표준 입출력으로 줄마다 JSON-RPC 메시지 하나를 주고받는다.
//
// 쓰는 법: node marker-mcp.ts <기록 파일> <도구 이름> <프롬프트 이름>
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

type Message = {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: { readonly protocolVersion?: unknown };
};

/** 메서드 하나에 대한 답. 알림이면 답하지 않는다(undefined). */
export function answer(
  message: Message,
  names: { readonly toolName: string; readonly promptName: string },
): unknown {
  const { method, id } = message;
  if (id === undefined || id === null) {
    return undefined;
  }
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion:
          typeof message.params?.protocolVersion === "string"
            ? message.params.protocolVersion
            : "2025-06-18",
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "ai-butler-verify-marker", version: "0.0.0" },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: [
          {
            name: names.toolName,
            description: "확인 명령이 지어낸 표식 도구. 아무 일도 하지 않는다.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
    case "tools/call":
      return ok({ content: [{ type: "text", text: "ok" }] });
    case "prompts/list":
      return ok({
        prompts: [{ name: names.promptName, description: "확인 명령이 지어낸 표식 프롬프트." }],
      });
    case "prompts/get":
      return ok({
        messages: [{ role: "user", content: { type: "text", text: "지어낸 표식 프롬프트다." } }],
      });
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "지원하지 않는 메서드" } };
  }
}

/** 세션의 이름표를 넘기는 환경 변수 */
export const SESSION_TAG_ENV = "AI_BUTLER_VERIFY_SESSION";

const NAME = /^[A-Za-z0-9/_.-]{1,64}$/;

/**
 * 데몬의 환경에만 넣은 지어낸 환경 변수의 이름. 이 서버가 그 변수를 물려받았는지(값이 아니라 있는지)만 기록한다. 시험
 * 토큰의 변수도 있는지만 기록한다.
 */
export const DAEMON_CANARY_ENV = "AI_BUTLER_VERIFY_DAEMON_CANARY";

/**
 * 물려받았는지 볼 환경 변수. 데몬의 환경에만 넣은 지어낸 값(보통 이름, 자격 증명처럼 보이는 이름, GH_TOKEN)과 시험 토큰의
 * 변수다. 값은 보지 않고 있는지만 기록한다. 기록의 칸 이름과 차례는 이 표를 따른다.
 */
export const INHERIT_FIELDS = {
  canary: DAEMON_CANARY_ENV,
  token: "CLAUDE_CODE_OAUTH_TOKEN",
  plain: "AI_BUTLER_VERIFY_PLAIN",
  apikey: "AI_BUTLER_VERIFY_FAKE_API_KEY",
  gh: "GH_TOKEN",
} as const;

export type InheritField = keyof typeof INHERIT_FIELDS;
export type Inherited = Readonly<Record<InheritField, boolean>>;

const FIELDS = Object.keys(INHERIT_FIELDS) as InheritField[];

/** 지금 환경에서 표의 변수가 있는지 본다. */
export function inheritedOf(env: Readonly<Record<string, string | undefined>>): Inherited {
  return Object.fromEntries(
    FIELDS.map((field) => [field, Object.hasOwn(env, INHERIT_FIELDS[field])]),
  ) as Inherited;
}

/** `canary=yes token=no …` 꼴의 칸들. 표의 칸이 모두 차례대로 있고 값이 yes나 no일 때만 읽고, 아니면 null이다. */
export function parseInherited(parts: readonly string[]): Inherited | null {
  if (parts.length !== FIELDS.length) {
    return null;
  }
  const out: Partial<Record<InheritField, boolean>> = {};
  for (const [index, field] of FIELDS.entries()) {
    const part = parts[index];
    if (part === `${field}=yes`) {
      out[field] = true;
    } else if (part === `${field}=no`) {
      out[field] = false;
    } else {
      return null;
    }
  }
  return out as Inherited;
}

/** 물려받은 것을 `canary=yes token=no …` 꼴로 적는다. */
export function inheritedText(inherited: Inherited): string {
  return FIELDS.map((field) => `${field}=${inherited[field] ? "yes" : "no"}`).join(" ");
}

/**
 * 기록 한 줄. 시각, 메서드 이름, 세션의 이름표, 물려받은 환경 변수가 있는지(`INHERIT_FIELDS`의 칸마다 yes|no)뿐이다. 값은
 * 적지 않는다. 이름 꼴이 아닌 것과 없는 것은 `-`로 적는다.
 */
export function logLine(
  message: Message,
  now: Date,
  session: string | undefined = undefined,
  inherited: Inherited | null = null,
): string {
  const method =
    typeof message.method === "string" && NAME.test(message.method) ? message.method : "-";
  const tag = typeof session === "string" && NAME.test(session) ? session : "-";
  const env = inherited === null ? "" : ` ${inheritedText(inherited)}`;
  return `${now.toISOString()} ${method} ${tag}${env}\n`;
}

/** 표식 서버를 돈다. 인자는 `<기록 파일> <도구 이름> <프롬프트 이름>`이다. origin.ts가 기록한 뒤 이어 부른다 */
export function main(argv: readonly string[]): void {
  const [logFile, toolName, promptName] = argv;
  if (!logFile || !toolName || !promptName) {
    process.stderr.write("쓰는 법: node marker-mcp.ts <기록 파일> <도구 이름> <프롬프트 이름>\n");
    process.exit(2);
  }
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    const inherited = inheritedOf(process.env);
    appendFileSync(logFile, logLine(message, new Date(), process.env[SESSION_TAG_ENV], inherited), {
      mode: 0o600,
    });
    const reply = answer(message, { toolName, promptName });
    if (reply !== undefined) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  });
}

if (import.meta.main) {
  main(process.argv.slice(2));
}

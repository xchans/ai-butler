// 보고 도구. 세션에 붙이는 표준 입출력 MCP 서버이고 의존성 없이 직접 구현한다.
//
//   node src/agent-runtime/report-tool.ts <제출함 폴더>
//
// 도구는 `report` 하나다. 종류(progress, question, result), 내용, 보고 근거의 목록을 받아 자기 제출함에만 쓴다. 받은 글을
// 고치지 않는다. 배정의 식별자나 경로를 인자로 받지 않고, 파일을 대신 읽어 주지 않는다. 제출함 폴더는 런타임이 세션을
// 띄울 때 명령의 인자로 정해 주고, 팀원은 바꾸지 못한다.
//
// Claude Code는 표준에 없는 `server/discover`를 먼저 보내고, 세션 하나에 이 서버를 두 번 띄우기도 한다. 모르는 메서드에는
// "메서드 없음"으로 답하고, 턴의 상태는 프로세스에 두지 않고 매번 제출함에서 읽는다. 그래서 서버가 둘 떠도, 죽었다 다시
// 떠도 한 턴에 질문이나 결과를 두 번 받지 않는다.
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { type AcceptResult, acceptReport, REPORT_KINDS, type ReportInput } from "./inbox.ts";
import type { Artifact, ReportKind } from "./types.ts";

export const TOOL_NAME = "report";
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** 도구 목록에 내놓는 정의. 인자는 종류, 내용, 보고 근거뿐이다. */
export const REPORT_TOOL = {
  name: TOOL_NAME,
  description: [
    "맡은 일의 진행, 질문, 결과를 비서에게 보고한다. 말로 답한 것은 보고가 아니다.",
    "kind: progress(진행. 질문이나 결과 앞에 여러 번), question(답을 기다리는 질문), result(맡은 일을 마친 결과).",
    "질문이나 결과를 보고하면 그 턴에는 더 보고하지 말고 턴을 마친다.",
    "artifacts: 보고의 근거. 제목, 내용, 어디서 확인했는지를 적는다. 이 도구는 파일을 대신 읽어 주지 않는다.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...REPORT_KINDS] },
      content: { type: "string", description: "보고의 내용" },
      artifacts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            content: { type: "string" },
            source: { type: "string", description: "어디서 확인했는지" },
          },
          required: ["title", "content", "source"],
          additionalProperties: false,
        },
      },
    },
    required: ["kind", "content"],
    additionalProperties: false,
  },
} as const;

const ARGUMENT_KEYS = new Set(["kind", "content", "artifacts"]);
const ARTIFACT_KEYS = new Set(["title", "content", "source"]);

/** 도구 호출의 인자를 검사한다. 맞으면 고치지 않은 그대로, 아니면 까닭을 돌려준다. */
export function parseReportArguments(
  args: unknown,
):
  | { readonly ok: true; readonly input: ReportInput }
  | { readonly ok: false; readonly reason: string } {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return { ok: false, reason: "인자는 kind, content, artifacts를 담은 객체여야 한다." };
  }
  const record = args as Record<string, unknown>;
  const extra = Object.keys(record).filter((key) => !ARGUMENT_KEYS.has(key));
  if (extra.length > 0) {
    return {
      ok: false,
      reason: `받지 않는 인자다: ${extra.join(", ")}. 인자는 kind, content, artifacts뿐이다.`,
    };
  }
  const kind = record.kind;
  if (typeof kind !== "string" || !REPORT_KINDS.includes(kind as ReportKind)) {
    return { ok: false, reason: "kind는 progress, question, result 가운데 하나여야 한다." };
  }
  const content = record.content;
  if (typeof content !== "string" || content.trim() === "") {
    return { ok: false, reason: "content가 비어 있다. 보고할 내용을 적는다." };
  }
  const rawArtifacts = record.artifacts ?? [];
  if (!Array.isArray(rawArtifacts)) {
    return { ok: false, reason: "artifacts는 보고 근거의 목록이어야 한다." };
  }
  const artifacts: Artifact[] = [];
  for (const [index, item] of rawArtifacts.entries()) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return {
        ok: false,
        reason: `artifacts[${index}]는 title, content, source를 담은 객체여야 한다.`,
      };
    }
    const artifact = item as Record<string, unknown>;
    const unknownKeys = Object.keys(artifact).filter((key) => !ARTIFACT_KEYS.has(key));
    if (
      unknownKeys.length > 0 ||
      typeof artifact.title !== "string" ||
      typeof artifact.content !== "string" ||
      typeof artifact.source !== "string"
    ) {
      return {
        ok: false,
        reason: `artifacts[${index}]는 글로 된 title, content, source만 담는다.`,
      };
    }
    artifacts.push({ title: artifact.title, content: artifact.content, source: artifact.source });
  }
  return { ok: true, input: { kind: kind as ReportKind, content, artifacts } };
}

/** 쓰기 결과를 팀원에게 줄 답으로 옮긴다. */
export function answerOf(
  result: AcceptResult,
  kind: ReportKind,
): { text: string; isError: boolean } {
  if (result.accepted) {
    if (!result.final) {
      return { text: "진행 보고를 받았다.", isError: false };
    }
    const what = kind === "question" ? "질문" : "결과";
    return {
      text: `${what}를 받았다. 이 턴에는 더 보고하지 말고 턴을 마친다.`,
      isError: false,
    };
  }
  if (result.why === "turn_over") {
    return {
      text: "이 턴에는 이미 질문이나 결과를 받아 더 받지 않는다. 더 보고하지 말고 턴을 마친다.",
      isError: true,
    };
  }
  if (result.why === "seq_exhausted") {
    return {
      text: "이 턴에 받을 수 있는 보고의 수를 넘어 더 받지 않는다. 더 보고하지 말고 턴을 마친다.",
      isError: true,
    };
  }
  if (result.why === "closed") {
    return { text: "이 세션은 끝났다. 보고를 받지 않는다.", isError: true };
  }
  return { text: "아직 보고를 받을 수 없다. 지시를 받은 뒤에 보고한다.", isError: true };
}

type Message = {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
};

type Context = { readonly dir: string; readonly now: () => Date };

function reply(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/**
 * MCP 메시지 하나에 답한다. 알림(id가 없는 것)에는 답하지 않는다(undefined). 초기화, ping, 도구 목록, 도구 호출에 답하고
 * 그 밖의 메서드(`server/discover` 포함)는 "메서드 없음"이다.
 */
export async function handleMessage(
  message: Message,
  context: Context,
): Promise<object | undefined> {
  const isRequest = message.id !== undefined && message.id !== null;
  const method = message.method;
  if (!isRequest) {
    return undefined;
  }
  const params = (
    typeof message.params === "object" && message.params !== null ? message.params : {}
  ) as Record<string, unknown>;
  if (method === "initialize") {
    const asked = params.protocolVersion;
    const version =
      typeof asked === "string" && SUPPORTED_PROTOCOLS.includes(asked)
        ? asked
        : SUPPORTED_PROTOCOLS[0];
    return reply(message.id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "ai-butler-report", version: "0.1.0" },
    });
  }
  if (method === "ping") {
    return reply(message.id, {});
  }
  if (method === "tools/list") {
    return reply(message.id, { tools: [REPORT_TOOL] });
  }
  if (method === "tools/call") {
    if (params.name !== TOOL_NAME) {
      return failure(message.id, -32602, `없는 도구다: ${String(params.name)}`);
    }
    const parsed = parseReportArguments(params.arguments ?? {});
    if (!parsed.ok) {
      return reply(message.id, { content: [{ type: "text", text: parsed.reason }], isError: true });
    }
    let answer: { text: string; isError: boolean };
    try {
      answer = answerOf(
        await acceptReport(context.dir, parsed.input, context.now),
        parsed.input.kind,
      );
    } catch {
      answer = { text: "보고를 남기지 못했다. 잠시 뒤 다시 보고한다.", isError: true };
    }
    return reply(message.id, {
      content: [{ type: "text", text: answer.text }],
      isError: answer.isError,
    });
  }
  return failure(message.id, -32601, "지원하지 않는 메서드");
}

/** 표준 입출력으로 줄마다 JSON-RPC 메시지를 받아 차례대로 답한다. 입력이 끝나면 남은 답을 마치고 끝난다. */
export function serve(
  context: Context,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();
  const send = (value: object | undefined) => {
    if (value !== undefined) {
      output.write(`${JSON.stringify(value)}\n`);
    }
  };
  const take = (line: string) => {
    if (line.trim() === "") {
      return;
    }
    chain = chain.then(async () => {
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        send(failure(null, -32700, "JSON으로 읽지 못했다"));
        return;
      }
      send(await handleMessage(message, context));
    });
  };
  return new Promise((resolve) => {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        take(line);
      }
    });
    input.on("end", () => {
      take(buffer);
      buffer = "";
      chain.then(resolve, resolve);
    });
  });
}

if (import.meta.main) {
  const dir = process.argv[2];
  let ok = false;
  try {
    ok = typeof dir === "string" && isAbsolute(dir) && statSync(dir).isDirectory();
  } catch {
    ok = false;
  }
  if (!ok || dir === undefined) {
    process.stderr.write("보고 도구: 제출함 폴더(절대 경로)를 인자로 준다\n");
    process.exitCode = 2;
  } else {
    serve({ dir, now: () => new Date() }, process.stdin, process.stdout).then(() => {
      process.exitCode = 0;
    });
  }
}

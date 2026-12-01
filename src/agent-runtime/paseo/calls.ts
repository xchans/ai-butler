// Paseo에 에이전트를 만들고, 지시를 보내고, 실행 도구가 물은 권한에 답하고, 상태를 읽고, 에이전트를 지우는 호출. 확인
// 명령과 Paseo 구동기가 같은 것을 쓴다. SDK는 패키지 루트의 공개 API만 쓴다. 공개 SDK에 에이전트를 완전히 지우는 기능이 없어(handle.archive()는
// 보관만 한다) 지우기는 `paseo delete` 명령으로 하고, 지워졌는지는 SDK로 확인한다.
import type {
  PaseoAgent,
  PaseoAgentBackgroundWorkItem,
  PaseoAgentConfig,
  PaseoAgentCreateOptions,
  PaseoAgentPermissionResponse,
  PaseoAgentRefetchResult,
  PaseoAgentSendOptions,
  PaseoAgentTimelineRefetchOptions,
} from "@getpaseo/client";
import { RuntimeError } from "../errors.ts";
import { hostOfUrl, type PaseoCli, runPaseo } from "./command.ts";
import { describe } from "./connect.ts";

/** 에이전트에 다는 꼬리표의 열쇠. 값은 배정의 식별자다. */
export const ASSIGNMENT_LABEL = "ai-butler.assignment";

/** 이 호출들이 쓰는 SDK의 부분. 실제 `PaseoClient`가 이 모양을 갖고, 테스트에서는 가짜 클라이언트를 넣는다. */
export type AgentsApi = {
  readonly agents: {
    create(options: PaseoAgentCreateOptions): Promise<{ readonly id: string }>;
    ref(id: string): AgentRef;
  };
};

/** 타임라인의 한 칸. SDK가 돌려주는 것 가운데 이 호출들이 읽는 부분이다. */
export type TimelineEntry = {
  readonly item: { readonly type: string };
  readonly timestamp: string;
  readonly turnId?: string | null | undefined;
};

/** 타임라인 칸의 한 값을 읽는다. 칸의 모양은 종류마다 달라 이름으로 꺼낸다. */
export function fieldOf(item: { readonly type: string }, name: string): unknown {
  return (item as unknown as Readonly<Record<string, unknown>>)[name];
}

/** 타임라인의 한 쪽. */
export type TimelinePage = {
  readonly entries: readonly TimelineEntry[];
  readonly startCursor: { readonly epoch: string; readonly seq: number } | null;
  readonly hasOlder: boolean;
};

/** 에이전트 하나에 대한 SDK의 손잡이 가운데 이 호출들이 쓰는 부분. */
export type AgentRef = {
  respondToPermission(options: {
    requestId: string;
    response: PaseoAgentPermissionResponse;
  }): Promise<void>;
  /** 에이전트의 지금 모습. 데몬에 없으면 null이다 */
  refresh(): Promise<PaseoAgentRefetchResult | null>;
  send(text: string, options?: PaseoAgentSendOptions): Promise<void>;
  readonly timeline: {
    refetch(options?: PaseoAgentTimelineRefetchOptions): Promise<TimelinePage>;
  };
  readonly backgroundWork: {
    list(): Promise<readonly PaseoAgentBackgroundWorkItem[]>;
  };
};

export type CreateAgentInput = {
  /** 배정의 식별자. 꼬리표로 단다 */
  readonly assignmentId: string;
  /** 작업 폴더 */
  readonly cwd: string;
  /** 실행 도구의 공급자와 모델. `claude/claude-haiku-5-5` 꼴이다 */
  readonly model: string;
  /** 권한 모드. Claude Code는 `default`처럼 묻는 모드를 쓴다 */
  readonly modeId: string;
  readonly thinkingOptionId?: string;
  /** 팀원의 지침. 시스템 프롬프트로 넘긴다 */
  readonly systemPrompt?: string;
  /** 처음 지시의 글 */
  readonly prompt: string;
  /** 처음 지시의 식별자. 타임라인의 사용자 말에 남는다 */
  readonly instructionId: string;
  /** 에이전트의 제목. 주면 데몬이 제목을 지어내지 않는다 */
  readonly title: string;
  /** 세션에 넘길 환경 변수. 시험에 필요한 것만 넘긴다 */
  readonly env: Readonly<Record<string, string>>;
  /** 공급자의 옵션. Claude Code의 금지 설정, 샌드박스, 도구 목록이 여기 들어간다 */
  readonly options?: Readonly<Record<string, unknown>>;
  /** 세션에 붙일 MCP 서버 */
  readonly mcpServers?: PaseoAgentConfig["mcpServers"];
  /** 더 달 꼬리표. 배정의 꼬리표와 같은 열쇠는 쓸 수 없다 */
  readonly labels?: Readonly<Record<string, string>>;
};

export type CreatedAgent = {
  /** 실행 도구가 붙인 에이전트의 전체 식별자 */
  readonly agentId: string;
};

/** 에이전트를 만들고 처음 지시를 보낸다. 배정의 식별자를 꼬리표로 단다. */
export async function createAgent(api: AgentsApi, input: CreateAgentInput): Promise<CreatedAgent> {
  for (const [name, value] of [
    ["assignmentId", input.assignmentId],
    ["cwd", input.cwd],
    ["model", input.model],
    ["modeId", input.modeId],
    ["prompt", input.prompt],
    ["instructionId", input.instructionId],
    ["title", input.title],
  ] as const) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new RuntimeError("invalid_argument", `에이전트를 만들 값 ${name}이 비어 있다`);
    }
  }
  if (input.labels && ASSIGNMENT_LABEL in input.labels) {
    throw new RuntimeError(
      "invalid_argument",
      `꼬리표 ${ASSIGNMENT_LABEL}는 배정의 식별자로만 단다`,
    );
  }
  const config: PaseoAgentConfig = {
    provider: input.model,
    modeId: input.modeId,
    ...(input.thinkingOptionId === undefined ? {} : { thinkingOptionId: input.thinkingOptionId }),
    ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
    ...(input.options === undefined ? {} : { options: { ...input.options } }),
    ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
  };
  let handle: { readonly id: string };
  try {
    handle = await api.agents.create({
      config,
      cwd: input.cwd,
      prompt: input.prompt,
      clientMessageId: input.instructionId,
      title: input.title,
      env: { ...input.env },
      labels: { ...input.labels, [ASSIGNMENT_LABEL]: input.assignmentId },
    });
  } catch (error) {
    throw safeError(error, secretsOf(input.mcpServers));
  }
  return { agentId: handle.id };
}

/** 연결 설정에 채워 넣은 값(환경 변수와 머리글의 값). 오류의 글에서 가린다. */
function secretsOf(servers: PaseoAgentConfig["mcpServers"] | undefined): string[] {
  const values: string[] = [];
  for (const server of Object.values(servers ?? {})) {
    const record = server as { env?: Record<string, unknown>; headers?: Record<string, unknown> };
    for (const value of [
      ...Object.values(record.env ?? {}),
      ...Object.values(record.headers ?? {}),
    ]) {
      if (typeof value === "string" && value !== "") {
        values.push(value);
      }
    }
  }
  return values;
}

/**
 * SDK가 던진 오류를 밖으로 내보낼 새 오류로 바꾼다. 원래 오류의 cause, 추가 칸, 스택에는 연결 설정의 값이 남아 있을 수
 * 있으므로 넘기지 않는다. 글(문자열 예외면 그 글)에서 자격 증명을 가리고, 이름과 글자뿐인 `code`만 옮긴다. 값이
 * JSON 안에서 이스케이프된 꼴로 들어 있어도 가린다.
 */
function safeError(error: unknown, secrets: readonly string[]): Error {
  const hide = (text: string) => {
    let out = text;
    for (const secret of secrets) {
      for (const form of new Set([secret, JSON.stringify(secret).slice(1, -1)])) {
        if (form !== "") {
          out = out.split(form).join("<가림>");
        }
      }
    }
    return out;
  };
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "에이전트를 만들지 못했다";
  const safe = new Error(hide(String(message)));
  if (error instanceof Error && typeof error.name === "string") {
    safe.name = hide(error.name);
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && hide(code) === code) {
    (safe as Error & { code?: string }).code = code;
  }
  return safe;
}

export type SendInstructionInput = {
  readonly agentId: string;
  /** 지시의 식별자. 타임라인의 사용자 말에 남아 응답을 잃은 뒤에도 전해졌는지 찾을 수 있다 */
  readonly instructionId: string;
  readonly text: string;
};

/** 에이전트에 지시를 보낸다. 지시의 식별자를 함께 남긴다. 쉬는 중인지는 부르는 쪽이 먼저 확인한다. */
export async function sendInstruction(api: AgentsApi, input: SendInstructionInput): Promise<void> {
  for (const [name, value] of [
    ["agentId", input.agentId],
    ["instructionId", input.instructionId],
    ["text", input.text],
  ] as const) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new RuntimeError("invalid_argument", `지시를 보낼 값 ${name}이 비어 있다`);
    }
  }
  await api.agents.ref(input.agentId).send(input.text, { messageId: input.instructionId });
}

/**
 * 타임라인을 처음부터 읽는다. 오래된 쪽으로 `pageLimit`쪽까지 넘기고, 더 남았거나 더 있다는데 이어 읽을 자리가 없으면
 * `complete`가 false다.
 */
export async function readTimeline(
  api: AgentsApi,
  agentId: string,
  options: { readonly pageSize?: number; readonly pageLimit?: number } = {},
): Promise<{ readonly entries: TimelineEntry[]; readonly complete: boolean }> {
  const ref = api.agents.ref(agentId);
  const pageSize = options.pageSize ?? 200;
  const pageLimit = options.pageLimit ?? 20;
  let page = await ref.timeline.refetch({ direction: "tail", limit: pageSize });
  const pages: (readonly TimelineEntry[])[] = [page.entries];
  for (let count = 1; page.hasOlder && page.startCursor !== null; count += 1) {
    if (count >= pageLimit) {
      return { entries: pages.reverse().flat(), complete: false };
    }
    page = await ref.timeline.refetch({
      direction: "before",
      cursor: page.startCursor,
      limit: pageSize,
    });
    pages.push(page.entries);
  }
  // 더 있다고 하는데 이어 읽을 자리가 없으면 끝까지 읽은 것이 아니다.
  return { entries: pages.reverse().flat(), complete: !page.hasOlder };
}

/** 타임라인에 남은 지시의 식별자. 사용자 말의 `messageId`이고 차례대로다. */
export function instructionIdsOf(entries: readonly TimelineEntry[]): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    const id = entry.item.type === "user_message" ? fieldOf(entry.item, "messageId") : undefined;
    if (typeof id === "string" && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/** 팀원의 마지막 말. 마지막 말의 식별자가 같은 조각을 이어 붙인다. 말한 것이 없으면 null이다. */
export function lastMessageOf(entries: readonly TimelineEntry[]): string | null {
  let index = entries.length - 1;
  while (index >= 0 && entries[index]?.item.type !== "assistant_message") {
    index -= 1;
  }
  const last = entries[index];
  if (last === undefined) {
    return null;
  }
  const id = fieldOf(last.item, "messageId");
  const parts: string[] = [];
  for (let at = index; at >= 0; at -= 1) {
    const item = entries[at]?.item;
    if (item?.type !== "assistant_message" || fieldOf(item, "messageId") !== id) {
      break;
    }
    const text = fieldOf(item, "text");
    parts.unshift(typeof text === "string" ? text : "");
  }
  return parts.join("");
}

/** 에이전트의 상태. 실행 도구에서 읽은 그대로이고, 런타임이 판단을 더하지 않는다. */
export type AgentState = {
  /** 실행 도구가 알려 준 상태 */
  readonly status: PaseoAgent["status"];
  /** 주 실행이 멎었는지. 상태가 실행 중이나 준비 중이 아니고 진행 중인 턴이 없다 */
  readonly mainStopped: boolean;
  /** 남은 백그라운드 실행 */
  readonly background: readonly {
    readonly id: string;
    readonly kind: string;
    readonly description: string | null;
  }[];
  /** 팀원의 마지막 말 */
  readonly lastMessage: string | null;
  /** 마지막으로 움직인 시각. 타임라인의 마지막 칸의 시각이고, 비었으면 에이전트를 고친 시각이다 */
  readonly lastActivityAt: string;
  /** 실행 도구가 알려 준 오류. 없으면 null이다 */
  readonly error: string | null;
  /** 답을 기다리는 권한 요청 */
  readonly pendingPermissions: PaseoAgent["pendingPermissions"];
  /** 타임라인에 남은 지시의 식별자 */
  readonly instructionIds: readonly string[];
  /** 타임라인을 끝까지 읽었는지 */
  readonly timelineComplete: boolean;
};

/** 에이전트의 상태를 읽는다. 데몬에 없으면 null이다. */
export async function readAgentState(api: AgentsApi, agentId: string): Promise<AgentState | null> {
  if (typeof agentId !== "string" || agentId.trim() === "") {
    throw new RuntimeError("invalid_argument", "상태를 읽을 에이전트의 식별자가 비어 있다");
  }
  const ref = api.agents.ref(agentId);
  const refreshed = await ref.refresh();
  if (refreshed === null) {
    return null;
  }
  const agent = refreshed.agent;
  const background = await ref.backgroundWork.list();
  const timeline = await readTimeline(api, agentId);
  const lastEntry = timeline.entries[timeline.entries.length - 1];
  const running = agent.status === "running" || agent.status === "initializing";
  return {
    status: agent.status,
    mainStopped: !running && (agent.activeTurn ?? null) === null,
    background: background.map((item) => ({
      id: item.id,
      kind: item.kind,
      description: item.description,
    })),
    lastMessage: lastMessageOf(timeline.entries),
    lastActivityAt: lastEntry?.timestamp ?? agent.updatedAt,
    error: agent.lastError ?? null,
    pendingPermissions: agent.pendingPermissions,
    instructionIds: instructionIdsOf(timeline.entries),
    timelineComplete: timeline.complete,
  };
}

/** 권한 요청에 줄 답. 거부에는 팀원에게 보일 까닭을 붙인다. */
export type PermissionDecision =
  | { readonly behavior: "allow" }
  | { readonly behavior: "deny"; readonly message: string };

export type RespondToPermissionInput = {
  readonly agentId: string;
  /** 실행 도구가 붙인 권한 요청의 식별자 */
  readonly requestId: string;
  readonly decision: PermissionDecision;
};

/** 실행 도구가 물은 권한에 답한다. 거부해도 턴을 끊지 않고 까닭을 팀원에게 돌려준다. */
export async function respondToPermission(
  api: AgentsApi,
  input: RespondToPermissionInput,
): Promise<void> {
  if (typeof input.agentId !== "string" || input.agentId.trim() === "") {
    throw new RuntimeError("invalid_argument", "권한에 답할 에이전트의 식별자가 비어 있다");
  }
  if (typeof input.requestId !== "string" || input.requestId.trim() === "") {
    throw new RuntimeError("invalid_argument", "답할 권한 요청의 식별자가 비어 있다");
  }
  const { decision } = input;
  let response: PaseoAgentPermissionResponse;
  if (decision.behavior === "allow") {
    response = { behavior: "allow" };
  } else if (decision.behavior === "deny" && decision.message.trim() !== "") {
    response = { behavior: "deny", message: decision.message, interrupt: false };
  } else {
    throw new RuntimeError("invalid_argument", "권한 요청의 답은 허용이거나 까닭이 있는 거부다");
  }
  await api.agents.ref(input.agentId).respondToPermission({ requestId: input.requestId, response });
}

export type DeleteAgentInput = {
  /** 데몬의 주소. `paseo delete --host`에 같은 데몬을 가리켜 준다 */
  readonly url: string;
  /** 지울 에이전트의 전체 식별자 */
  readonly agentId: string;
};

export type DeleteAgentResult = {
  /** 지우기 전에 이미 없었는지 */
  readonly alreadyGone: boolean;
};

/**
 * 에이전트를 지운다. 이미 없으면 명령을 부르지 않고 성공이다. 있으면 `paseo delete <전체 식별자> --host <주소>`를
 * 부르고, 명령의 결과와 무관하게 SDK로 다시 읽어 없어진 것을 확인한다. 남아 있으면 `unreachable`을 던진다.
 */
export async function deleteAgent(
  api: AgentsApi,
  cli: PaseoCli,
  input: DeleteAgentInput,
): Promise<DeleteAgentResult> {
  if (typeof input.agentId !== "string" || input.agentId.trim() === "") {
    throw new RuntimeError("invalid_argument", "지울 에이전트의 식별자가 비어 있다");
  }
  const host = hostOfUrl(input.url);
  const agent = api.agents.ref(input.agentId);
  if ((await agent.refresh()) === null) {
    return { alreadyGone: true };
  }
  let commandNote = "";
  try {
    const result = await runPaseo(cli, { host }, ["delete", input.agentId]);
    if (result.exitCode !== 0) {
      commandNote = ` (paseo delete가 코드 ${result.exitCode}로 끝났다)`;
    }
  } catch (error) {
    commandNote = ` (paseo delete를 부르지 못했다: ${describe(error)})`;
  }
  if ((await agent.refresh()) !== null) {
    throw new RuntimeError(
      "unreachable",
      `에이전트 ${input.agentId}를 지우지 못했다${commandNote}`,
      input.agentId,
    );
  }
  return { alreadyGone: false };
}

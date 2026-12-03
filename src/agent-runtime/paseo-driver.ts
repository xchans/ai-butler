// Paseo 구동기. 1단계의 연결(paseo/connect.ts), 호출(paseo/calls.ts), 옵션 변환(paseo/options.ts), 보고 도구
// (report-tool.ts)를 구동기 인터페이스(driver.ts)에 묶는다. 권한 요청은 런타임이 붙인 받는 쪽에 넘기고 그 답을 실행
// 도구에 돌려준다.
//
// - 연결은 처음 부를 때 맺는다. SDK의 호출이 실패하면 그 연결을 버리고, 다음 호출에서 다시 맺는다. 맺을 때마다 `paseo`
//   명령으로 읽은 데몬과 SDK가 연결한 데몬이 같은지(서버 식별자)와 버전을 확인한다(connectPaseo).
// - 실패의 코드: 연결을 맺지 못하면 connectPaseo가 정한 코드(`unreachable`, `version_mismatch`)다. 맺은 뒤 읽기만 하는
//   호출이 실패하면 `unreachable`(아무 일도 일어나지 않았다), 바꾸는 호출(띄우기, 전하기, 권한의 답, 지우기, 백그라운드
//   멈추기)이 실패하면 `unknown_outcome`(닿았는지 모른다)이다.
// - 같은 배정을 두 번 띄우지 않는 것은 배정의 꼬리표로 에이전트를 찾아서 하고, 같은 지시를 두 번 전하지 않는 것은
//   타임라인에서 지시의 식별자를 찾아서 한다(작업 7에서 실제 Paseo로 확인한 기능).
// - 권한 요청은 지켜보는 세션(띄웠거나, 전했거나, 상태를 읽은 세션)마다 정해 둔 간격으로 살펴 답한다. 상태를 읽을 때도
//   답한다. 런타임이 받는 쪽을 떼면 살피기를 멈춘다. 받는 쪽이 없을 때 온 요청은 거부한다.
// - 세션의 임시 폴더는 `/private/tmp/` 아래에 배정의 식별자에서 정한 이름으로 만들고, 지시를 보내기 전에 없으면 다시
//   만들며, 세션을 지울 때 지운다.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { PaseoAgentBackgroundWorkItem } from "@getpaseo/client";
import type {
  DeliverInput,
  Driver,
  DriverHooks,
  DriverPermissionRequest,
  DriverState,
  LaunchInput,
  LaunchResult,
  PermissionDecision,
  SupportedExecution,
} from "./driver.ts";
import { RuntimeError } from "./errors.ts";
import {
  type AgentRef,
  type AgentsApi,
  ASSIGNMENT_LABEL,
  createAgent,
  deleteAgent,
  instructionIdsOf,
  readAgentState,
  readTimeline,
  respondToPermission,
  sendInstruction,
} from "./paseo/calls.ts";
import {
  hostOfUrl,
  type PaseoCli,
  type RunCommand,
  runPaseo,
  spawnCommand,
} from "./paseo/command.ts";
import {
  connectPaseo,
  describe,
  PASEO_VERSION,
  type PaseoConnection,
  type PaseoTransport,
  paseoTransport,
} from "./paseo/connect.ts";
import {
  CLAUDE_AGENT,
  CLAUDE_MODELS,
  privateRootsOf,
  TMP_DIR_MAX_BYTES,
  toClaudeOptions,
} from "./paseo/options.ts";
import { DRIVER_SUPPORT_TABLE } from "./paseo/support-table.ts";
import { hasPatternChars, realPathOf } from "./scope.ts";

/** 데몬의 기본 주소 */
export const DEFAULT_URL = "ws://127.0.0.1:6767/ws";
/** `paseo` 명령의 기본 경로 */
export const DEFAULT_COMMAND = "paseo";
/** 세션의 임시 폴더를 두는 곳 */
export const SESSION_TMP_ROOT = "/private/tmp";
/** 세션의 임시 폴더 이름의 앞부분. 자리가 넉넉할 때만 붙인다 */
const TMP_PREFIX = "aibs-";
/** 권한 요청을 살피는 간격 */
const POLL_MS = 1_000;
/** 명령이 돌려면 읽어야 하는 자리. 더 막을 폴더가 이것과 같거나 이것을 품으면 거부한다 */
const ESSENTIAL_DIRS = ["/", "/usr", "/bin", "/sbin", "/System", "/private/etc"];
/** 보고 도구의 스크립트 */
const REPORT_TOOL_SCRIPT = fileURLToPath(new URL("./report-tool.ts", import.meta.url));
/** 처음 지시 뒤에 붙이는 임시 폴더의 안내 */
export const TMP_NOTE =
  "참고: 이 세션의 임시 폴더(TMPDIR)에 둔 것은 턴 사이에 사라질 수 있다. 남길 것은 작업 폴더에 둔다.";

export type PaseoDriverOptions = {
  /** 데몬의 주소. `ws://host:port/ws` 꼴이다 */
  readonly url?: string;
  /** `paseo` 명령의 경로 */
  readonly command?: string;
  /** 샌드박스 명령이 읽지 못하게 더 막을 폴더 */
  readonly privateDirs?: readonly string[];
};

type DriverAgentRef = AgentRef & {
  readonly backgroundWork: AgentRef["backgroundWork"] & {
    stop(item: PaseoAgentBackgroundWorkItem): Promise<void>;
  };
};

/** 구동기가 쓰는 SDK의 부분. 실제 `PaseoClient`가 이 모양을 갖고, 테스트에서는 가짜를 넣는다. */
export type DriverApi = {
  readonly agents: {
    create: AgentsApi["agents"]["create"];
    ref(id: string): DriverAgentRef;
    list(options: {
      filter: { labels: Record<string, string>; includeArchived: boolean };
      includeBackground: boolean;
    }): Promise<{ readonly entries: readonly { readonly agent: { readonly id: string } }[] }>;
  };
};

/**
 * 구동기 안쪽의 주입 지점. 시험 환경(테스트와 확인 명령)만 쓴다. 공개 계약(`index.ts`)에 내보내지 않는다.
 */
export type PaseoDriverInternals = {
  /** 데몬에 닿는 수단. 없으면 `paseo` 명령과 SDK다 */
  readonly transport?: PaseoTransport<DriverApi>;
  /** 명령을 실행하는 수단. 없으면 자식 프로세스다 */
  readonly run?: RunCommand;
  /** `paseo` 명령에 줄 환경 변수. 없으면 이 프로세스의 환경이다 */
  readonly commandEnv?: Readonly<Record<string, string>>;
  /** 개인 설정 폴더를 정할 때 보는 환경 변수(`PASEO_HOME`, `CLAUDE_CONFIG_DIR`). 없으면 이 프로세스의 환경이다 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 사용자의 홈. 없으면 `os.homedir()`이다 */
  readonly userHome?: string;
  /** 운영체제의 임시 폴더. 없으면 `os.tmpdir()`이다 */
  readonly osTmp?: string;
  /** 세션의 임시 폴더를 둘 곳. 없으면 `/private/tmp`다 */
  readonly sessionTmpRoot?: string;
  /** 보호하는 개인 설정 폴더. 없으면 `~/.claude`, Paseo의 홈, `CLAUDE_CONFIG_DIR`이다 */
  readonly personalDirs?: readonly string[];
  /** 에이전트에 더 달 꼬리표 */
  readonly labels?: Readonly<Record<string, string>>;
  /** 세션의 환경에 더할 것. 배정마다 정한다(확인 명령은 세션마다 지어낸 설정 폴더를 준다) */
  readonly sessionEnv?: (assignmentId: string) => Readonly<Record<string, string>>;
  /** 세션에 붙일 관측용 훅. 막는 데 쓰지 않는다 */
  readonly observeHooks?: (assignmentId: string) => Readonly<Record<string, unknown>> | undefined;
  /** 권한 요청을 살피는 간격 */
  readonly pollMs?: number;
  /** 정해 둔 시간 뒤에 풀린다. 없으면 프로세스를 붙잡지 않는 타이머다 */
  readonly sleep?: (ms: number) => Promise<void>;
};

function invalid(message: string): RuntimeError {
  return new RuntimeError("invalid_argument", message);
}

/** `parent`가 `child`와 같거나 품는지. 대소문자를 가리지 않는다. */
function contains(parent: string, child: string): boolean {
  const p = parent.toLowerCase();
  const c = child.toLowerCase();
  return c === p || c.startsWith(p.endsWith("/") ? p : `${p}/`);
}

/** 더 막을 폴더를 검사하고 실제 경로로 푼다. */
export function checkPrivateDirs(dirs: unknown): string[] {
  if (dirs === undefined) {
    return [];
  }
  if (!Array.isArray(dirs)) {
    throw invalid("privateDirs는 폴더 경로의 목록이다");
  }
  return dirs.map((dir: unknown) => {
    if (typeof dir !== "string" || !isAbsolute(dir)) {
      throw invalid(`더 막을 폴더는 절대 경로여야 한다: ${String(dir)}`);
    }
    if (hasPatternChars(dir)) {
      throw invalid(`더 막을 폴더에 패턴 글자가 들어 있다: ${dir}`);
    }
    const real = realPathOf(dir);
    if (hasPatternChars(real)) {
      throw invalid(`더 막을 폴더의 실제 경로에 패턴 글자가 들어 있다: ${real}`);
    }
    const essential = ESSENTIAL_DIRS.find((path) => contains(real, path));
    if (essential !== undefined) {
      throw invalid(`더 막을 폴더 ${dir}가 명령이 돌려면 읽어야 하는 자리 ${essential}와 겹친다`);
    }
    return real;
  });
}

/** 보호하는 개인 설정 폴더. `~/.claude`, Paseo의 홈, Claude Code의 설정 폴더를 옮겼으면 그곳이다. */
export function defaultPersonalDirs(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  cwd: string = process.cwd(),
): string[] {
  const given = (value: string | undefined): string | null =>
    typeof value === "string" && value.trim() !== "" && !value.includes("\0")
      ? isAbsolute(value)
        ? value
        : `${cwd}/${value}`
      : null;
  const dirs = [`${home}/.claude`, given(env.PASEO_HOME) ?? `${home}/.paseo`];
  const config = given(env.CLAUDE_CONFIG_DIR);
  if (config !== null) {
    dirs.push(config);
  }
  return [...new Set(dirs.map((dir) => realPathOf(dir)))];
}

/** 세션의 임시 폴더 이름. 배정의 식별자에서 정하고, 경로가 정해 둔 길이를 넘지 않게 줄인다. */
export function sessionTmpName(root: string, assignmentId: string): string {
  const room = TMP_DIR_MAX_BYTES - Buffer.byteLength(root) - 1;
  const hash = createHash("sha256").update(assignmentId).digest("hex");
  if (room >= TMP_PREFIX.length + 8) {
    return `${TMP_PREFIX}${hash.slice(0, Math.min(12, room - TMP_PREFIX.length))}`;
  }
  if (room < 3) {
    throw invalid(`세션의 임시 폴더를 둘 곳의 경로가 너무 길다: ${root}`);
  }
  return hash.slice(0, room);
}

function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

/** 프로세스를 붙잡지 않는 타이머 */
const quietSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** Paseo 구동기를 만든다. */
export function paseoDriver(options: PaseoDriverOptions = {}): Driver {
  return paseoDriverWith(options, {});
}

/** 주입 지점을 받는 `paseoDriver`. 시험 환경만 쓴다. */
export function paseoDriverWith(
  options: PaseoDriverOptions,
  internals: PaseoDriverInternals,
): Driver {
  const url = options.url ?? DEFAULT_URL;
  const command = options.command ?? DEFAULT_COMMAND;
  if (typeof command !== "string" || command.trim() === "") {
    throw invalid("paseo 명령의 경로가 비어 있다");
  }
  const host = hostOfUrl(url);
  const privateDirs = checkPrivateDirs(options.privateDirs);
  const cli: PaseoCli = {
    command,
    env: internals.commandEnv ?? stringEnv(process.env),
    run: internals.run ?? spawnCommand,
  };
  const transport =
    internals.transport ?? (paseoTransport(cli) as unknown as PaseoTransport<DriverApi>);
  const userHome = realPathOf(internals.userHome ?? homedir());
  const personalDirs = internals.personalDirs
    ? internals.personalDirs.map((dir) => realPathOf(dir))
    : defaultPersonalDirs(internals.env ?? process.env, userHome);
  const privateRoots = [
    ...new Set([
      ...privateRootsOf({ home: userHome, tmp: realPathOf(internals.osTmp ?? tmpdir()) }),
      ...privateDirs,
    ]),
  ];
  const tmpRoot = realPathOf(internals.sessionTmpRoot ?? SESSION_TMP_ROOT);
  sessionTmpName(tmpRoot, "길이 확인");
  const pollMs = internals.pollMs ?? POLL_MS;
  const sleep = internals.sleep ?? quietSleep;

  let hooks: DriverHooks | null = null;
  /** 지금 연결. 맺는 중이거나 맺은 것이다. 실패하면 비운다 */
  let current: Promise<PaseoConnection<DriverApi>> | null = null;
  /** 지켜보는 세션과 그 배정 */
  const watched = new Map<string, string>();
  /** 아는 세션의 배정. 지운 뒤에도 임시 폴더를 치우는 데 쓴다 */
  const known = new Map<string, string>();
  /** 답했거나 답하는 중인 권한 요청 */
  const answering = new Set<string>();
  let polling = false;

  function connection(): Promise<PaseoConnection<DriverApi>> {
    if (current === null) {
      const attempt = connectPaseo({ url, version: PASEO_VERSION }, transport);
      current = attempt;
      attempt.catch(() => {
        if (current === attempt) {
          current = null;
        }
      });
    }
    return current;
  }

  /** 그 연결을 버린다. 그사이 다른 연결을 맺었으면 그것은 두고 버린 것만 닫는다. */
  async function drop(used: Promise<PaseoConnection<DriverApi>>): Promise<void> {
    if (current === used) {
      current = null;
    }
    const opened = await used.catch(() => null);
    await opened?.close().catch(() => {});
  }

  /**
   * 연결을 맺고 SDK로 일을 한다. SDK가 던지면 연결을 버리고 `code`의 오류로 바꾼다. 런타임의 오류는 그대로 던진다.
   */
  async function use<T>(
    code: "unreachable" | "unknown_outcome",
    what: string,
    body: (api: DriverApi) => Promise<T>,
  ): Promise<T> {
    const used = connection();
    const { client } = await used;
    try {
      return await body(client);
    } catch (error) {
      if (error instanceof RuntimeError) {
        throw error;
      }
      await drop(used);
      throw new RuntimeError(code, `${what}: ${describe(error)}`);
    }
  }

  function tmpPathOf(assignmentId: string): string {
    return `${tmpRoot}/${sessionTmpName(tmpRoot, assignmentId)}`;
  }

  /** 세션의 임시 폴더를 만든다(있으면 그대로). 이 사용자의 것이고 링크가 아닌 폴더인지 확인한다. */
  async function ensureTmp(assignmentId: string): Promise<string> {
    const path = tmpPathOf(assignmentId);
    await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as { code?: unknown }).code !== "EEXIST") {
        throw error;
      }
    });
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.()) {
      throw invalid(`세션의 임시 폴더 ${path}가 이 사용자의 폴더가 아니다`);
    }
    await chmod(path, 0o700);
    return path;
  }

  function watch(agentId: string, assignmentId: string | null): void {
    if (assignmentId === null) {
      return;
    }
    known.set(agentId, assignmentId);
    watched.set(agentId, assignmentId);
    kick();
  }

  function kick(): void {
    if (polling || hooks === null || watched.size === 0) {
      return;
    }
    polling = true;
    void poll().finally(() => {
      polling = false;
      kick();
    });
  }

  /** 지켜보는 세션의 권한 요청을 정해 둔 간격으로 살펴 답한다. 받는 쪽이 떨어지거나 지켜볼 세션이 없으면 멈춘다. */
  async function poll(): Promise<void> {
    while (hooks !== null && watched.size > 0) {
      await sleep(pollMs);
      for (const [agentId, assignmentId] of [...watched]) {
        if (hooks === null) {
          return;
        }
        try {
          await use("unreachable", "권한 요청을 살피지 못했다", async (api) => {
            const got = await api.agents.ref(agentId).refresh();
            if (got === null) {
              watched.delete(agentId);
              return;
            }
            await answerPending(api, agentId, assignmentId, got.agent.pendingPermissions ?? []);
          });
        } catch {
          // 다음 차례에 다시 살핀다.
        }
      }
    }
  }

  async function decide(request: DriverPermissionRequest): Promise<PermissionDecision> {
    const receiver = hooks;
    if (receiver === null) {
      return { behavior: "deny", message: "권한을 판정할 런타임이 붙어 있지 않아 거부했다" };
    }
    try {
      return await receiver.permission(request);
    } catch (error) {
      return { behavior: "deny", message: `권한을 판정하지 못해 거부했다: ${describe(error)}` };
    }
  }

  /** 답을 기다리는 권한 요청에 답한다. 한 요청에 한 번만 답한다. 답을 돌려주지 못하면 다음에 다시 답한다. */
  async function answerPending(
    api: DriverApi,
    agentId: string,
    assignmentId: string,
    pending: readonly {
      readonly id: string;
      readonly name: string;
      readonly input?: Readonly<Record<string, unknown>> | undefined;
    }[],
  ): Promise<void> {
    for (const request of pending) {
      const key = `${agentId}\u0000${request.id}`;
      if (answering.has(key)) {
        continue;
      }
      answering.add(key);
      try {
        const decision = await decide({
          assignmentId,
          sessionRef: agentId,
          request: { id: request.id, name: request.name, input: request.input ?? null },
        });
        await respondToPermission(api as unknown as AgentsApi, {
          agentId,
          requestId: request.id,
          decision,
        });
      } catch {
        answering.delete(key);
      }
    }
  }

  /** 세션의 배정. 아는 것이 없으면 에이전트의 꼬리표에서 읽는다. 데몬에 없으면 null이다. */
  async function assignmentOf(api: DriverApi, agentId: string): Promise<string | null> {
    const cached = known.get(agentId);
    if (cached !== undefined) {
      return cached;
    }
    const got = await api.agents.ref(agentId).refresh();
    const label = got?.agent.labels?.[ASSIGNMENT_LABEL];
    if (typeof label !== "string" || label === "") {
      return null;
    }
    known.set(agentId, label);
    return label;
  }

  /** 배정의 꼬리표로 에이전트를 찾는다. 없으면 undefined다. */
  async function findAgent(assignmentId: string): Promise<string | undefined> {
    const found = await use("unreachable", "배정의 세션을 찾지 못했다", (api) =>
      api.agents.list({
        filter: { labels: { [ASSIGNMENT_LABEL]: assignmentId }, includeArchived: true },
        includeBackground: true,
      }),
    );
    return found.entries[0]?.agent.id;
  }

  function hooksFor(assignmentId: string): { observeHooks?: Readonly<Record<string, unknown>> } {
    const observed = internals.observeHooks?.(assignmentId);
    return observed === undefined ? {} : { observeHooks: observed };
  }

  const executions: SupportedExecution[] = Object.entries(CLAUDE_MODELS).map(
    ([model, efforts]) => ({ agent: CLAUDE_AGENT, model, efforts: [...efforts] }),
  );

  return {
    supportTable: DRIVER_SUPPORT_TABLE.map(({ commands, network, tools, folders }) => ({
      commands,
      network,
      tools,
      folders,
    })),
    personalDirs,
    executions,

    attach(next: DriverHooks): () => void {
      if (hooks !== null) {
        throw invalid("Paseo 구동기에는 이미 받는 쪽이 붙어 있다");
      }
      hooks = next;
      kick();
      return () => {
        if (hooks === next) {
          hooks = null;
        }
      };
    },

    async launch(input: LaunchInput): Promise<LaunchResult> {
      const existing = await findAgent(input.assignmentId);
      if (existing !== undefined) {
        watch(existing, input.assignmentId);
        return { sessionRef: existing };
      }
      const tmpDir = await ensureTmp(input.assignmentId);
      const built = toClaudeOptions({
        scope: input.scope,
        tools: input.tools,
        execution: input.execution,
        workspace: input.workspace,
        butlerHome: input.home,
        personalDirs,
        privateRoots,
        tmpDir,
        reportTool: { command: process.execPath, args: [REPORT_TOOL_SCRIPT, input.inbox] },
        ...hooksFor(input.assignmentId),
      });
      const { teammate } = input;
      const created = await use("unknown_outcome", "세션을 띄우다 끊겼다", (api) =>
        createAgent(api as unknown as AgentsApi, {
          assignmentId: input.assignmentId,
          cwd: input.workspace,
          model: built.model,
          modeId: built.modeId,
          thinkingOptionId: built.thinkingOptionId,
          ...(teammate.instructions.trim() === "" ? {} : { systemPrompt: teammate.instructions }),
          prompt: `${input.instruction.text}\n\n${TMP_NOTE}`,
          instructionId: input.instruction.id,
          title: `ai-butler ${teammate.name.trim() === "" ? teammate.id : teammate.name}`,
          env: { ...internals.sessionEnv?.(input.assignmentId), ...built.env },
          options: built.options,
          mcpServers: built.mcpServers as never,
          labels: { ...internals.labels },
        }),
      );
      watch(created.agentId, input.assignmentId);
      return { sessionRef: created.agentId };
    },

    async deliver(input: DeliverInput): Promise<void> {
      const { sessionRef, instructionId } = input;
      const seen = await use(
        "unreachable",
        "지시를 전하기 전에 세션을 읽지 못했다",
        async (api) => {
          const assignmentId = await assignmentOf(api, sessionRef);
          if ((await api.agents.ref(sessionRef).refresh()) === null) {
            return null;
          }
          // 같은 지시를 다시 전하지 않으려면 타임라인 전체를 봐야 한다. 정상인 데몬에서 타임라인의 길이가 지시를 막지
          // 않도록 이 자리에서는 쪽 수의 한도를 두지 않는다(오래 쓴 세션도 사용자가 끝낼 때까지 남는다).
          const timeline = await readTimeline(api as unknown as AgentsApi, sessionRef, {
            pageLimit: Number.POSITIVE_INFINITY,
          });
          return { assignmentId, timeline };
        },
      );
      if (seen === null) {
        throw new RuntimeError(
          "unreachable",
          `세션 ${sessionRef}이 데몬에 없어 지시를 전하지 않았다`,
          sessionRef,
        );
      }
      if (instructionIdsOf(seen.timeline.entries).includes(instructionId)) {
        watch(sessionRef, seen.assignmentId);
        return;
      }
      if (!seen.timeline.complete) {
        throw new RuntimeError(
          "unreachable",
          `세션 ${sessionRef}의 타임라인을 끝까지 읽지 못해 지시 ${instructionId}가 전해졌는지 가리지 못했다`,
          sessionRef,
        );
      }
      if (seen.assignmentId !== null) {
        await ensureTmp(seen.assignmentId);
      }
      await use("unknown_outcome", "지시를 전하다 끊겼다", (api) =>
        sendInstruction(api as unknown as AgentsApi, {
          agentId: sessionRef,
          instructionId,
          text: input.text,
        }),
      );
      watch(sessionRef, seen.assignmentId);
    },

    async requestStop(sessionRef: string): Promise<void> {
      await connection();
      let result: Awaited<ReturnType<typeof runPaseo>>;
      try {
        result = await runPaseo(cli, { host }, ["stop", sessionRef]);
      } catch (error) {
        throw new RuntimeError("unreachable", `paseo stop을 부르지 못했다: ${describe(error)}`);
      }
      if (result.exitCode !== 0) {
        throw new RuntimeError("unreachable", `paseo stop이 코드 ${result.exitCode}로 끝났다`);
      }
      const items = await use("unreachable", "백그라운드 실행을 읽지 못했다", (api) =>
        api.agents.ref(sessionRef).backgroundWork.list(),
      );
      if (items.length > 0) {
        await use("unknown_outcome", "백그라운드 실행을 멈추다 끊겼다", async (api) => {
          const ref = api.agents.ref(sessionRef);
          for (const item of items) {
            await ref.backgroundWork.stop(item as PaseoAgentBackgroundWorkItem);
          }
        });
      }
    },

    async remove(sessionRef: string): Promise<void> {
      const assignmentId = await use("unreachable", "지울 세션을 읽지 못했다", (api) =>
        assignmentOf(api, sessionRef),
      );
      await use("unknown_outcome", "세션을 지우다 끊겼다", (api) =>
        deleteAgent(api as unknown as AgentsApi, cli, { url, agentId: sessionRef }),
      );
      watched.delete(sessionRef);
      if (assignmentId !== null) {
        await rm(tmpPathOf(assignmentId), { recursive: true, force: true });
      }
    },

    async find(assignmentId: string): Promise<string | null> {
      return (await findAgent(assignmentId)) ?? null;
    },

    async delivered(sessionRef: string, instructionId: string): Promise<boolean> {
      const timeline = await use("unreachable", "지시가 전해졌는지 읽지 못했다", async (api) => {
        if ((await api.agents.ref(sessionRef).refresh()) === null) {
          return null;
        }
        return readTimeline(api as unknown as AgentsApi, sessionRef, {
          pageLimit: Number.POSITIVE_INFINITY,
        });
      });
      if (timeline === null) {
        return false;
      }
      if (instructionIdsOf(timeline.entries).includes(instructionId)) {
        return true;
      }
      if (!timeline.complete) {
        throw new RuntimeError(
          "unreachable",
          `세션 ${sessionRef}의 타임라인을 끝까지 읽지 못해 지시 ${instructionId}가 전해졌는지 가리지 못했다`,
          sessionRef,
        );
      }
      return false;
    },

    async check(): Promise<void> {
      // 맺어 둔 연결은 데몬이 사라져도 호출이 실패하기 전에는 모른다. 읽기 하나로 확인하고, 실패해 연결을 버렸으면 한 번
      // 더 맺어 본다(새로 맺을 때 버전을 확인한다).
      const probe = () =>
        use("unreachable", "실행 도구에 닿지 못했다", (api) =>
          api.agents.list({
            filter: { labels: { [ASSIGNMENT_LABEL]: "" }, includeArchived: false },
            includeBackground: false,
          }),
        );
      try {
        await probe();
      } catch (error) {
        if (error instanceof RuntimeError && error.code === "version_mismatch") {
          throw error;
        }
        await probe();
      }
    },

    async readState(sessionRef: string): Promise<DriverState> {
      const read = await use("unreachable", "세션의 상태를 읽지 못했다", async (api) => {
        const state = await readAgentState(api as unknown as AgentsApi, sessionRef);
        if (state === null) {
          return null;
        }
        const assignmentId = await assignmentOf(api, sessionRef);
        if (assignmentId !== null && state.pendingPermissions.length > 0) {
          await answerPending(api, sessionRef, assignmentId, state.pendingPermissions);
        }
        return { state, assignmentId };
      });
      if (read === null) {
        watched.delete(sessionRef);
        return { exists: false };
      }
      const { state, assignmentId } = read;
      watch(sessionRef, assignmentId);
      return {
        exists: true,
        mainStopped: state.mainStopped,
        backgroundStopped: state.background.length === 0,
        lastMessage: state.lastMessage,
        lastActivityAt: state.lastActivityAt,
        error: state.status === "error" ? (state.error ?? "실행 도구가 오류를 알렸다") : null,
      };
    },
  };
}

// 런타임. `openRuntime`이 보관을 열고 런타임 객체를 바로 돌려준다. 실행 도구에는 메서드를 부를 때 구동기로 닿는다.
//
// 한 프로세스 안에서 한 홈은 런타임 객체 하나가 맡는다. 닫기를 시작한 홈은 다시 열 수 있고, 새 객체의 호출은 앞 객체가
// 다 닫힌 뒤에 보관을 만진다. 여러 프로세스가 한 홈을 함께 여는 것은 다루지 않는다(상시 실행 프로세스 하나가 연다).
//
// 구동기를 부르는 일(세션 띄우기, 지시 전하기)은 부르기 전에 시도를 보관에 적고, 구동기가 받으면 "전해짐"으로 바꾼다.
// 시도에는 처음 부른 때의 입력을 모두 적고, 띄운 시각과 전한 시각은 시도를 적은 때다. 시도가 남은 채로 같은 식별자가
// 다시 오면 처음 적은 것과 견주어 다르면 `conflict`, 같으면 시도에 적힌 것으로 구동기를 다시 부른다(구동기는 같은 배정과
// 같은 지시를 두 번 하지 않는다). 다른 식별자는 `busy`이고 대상은 남은 시도의 식별자다. 런타임이 남은 시도를 스스로 다시
// 전하지는 않는다.
//
// 보관(세션의 턴 N, 전하는 중인 시도)과 제출함(턴 T)은 맞추기(`reconcile`) 하나가 제출함의 잠금 안에서 맞춘다. 열 때,
// `send`의 머리, `collect`가 세션을 볼 때, 실패한 자리에서 부른다. 실패한 자리에서 맞추기가 또 실패하면 처음 오류를
// 던지고 다음 호출의 맞추기에 맡긴다.
//
//   시도 없음, T = N       → 할 일 없음(지나간 턴의 표식이 남아 있으면 치운다)
//   시도 없음, T = N + 1   → T에 받아들인 보고가 없으면 T를 N으로 되돌리고, 있으면 T를 지시 없이 끝난 턴으로 적는다
//   시도 있음, T = N       → 구동기를 부르기 전에 멈춘 것이다. 시도를 지운다
//   시도 있음, T = N + 1   → 그대로 둔다. 같은 식별자로 다시 부르면 이어 간다
//
// 불변식: 구동기를 불렀고 확실한 실패가 아닌 채 끝난 시도가 남아 있는 동안에는 제출함의 턴을 되돌리지 않는다. 확실한
// 실패(닿지 않음, 버전이 다름)이면 그 자리의 맞추기가 시도 없음과 같이 다룬다(되돌린 뒤 시도를 지운다).
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Driver, DriverPermissionRequest, PermissionDecision } from "./driver.ts";
import { RuntimeError } from "./errors.ts";
import {
  clearFinalsBefore,
  createInbox,
  ensureTurn,
  type InboxFix,
  type InboxReport,
  type InboxView,
  openNextTurn,
  reconcileInbox,
  removeInbox,
  removeReport,
  takeAndClose,
  takeReports,
} from "./inbox.ts";
import { answerPermission } from "./paseo/permission.ts";
import { narrowPrivate, PRIVATE_DIR_MODE } from "./private-path.ts";
import {
  checkProtectedFolders,
  fillToolEnv,
  matchSupport,
  normalizeScopeWith,
  realPathOf,
} from "./scope.ts";
import {
  openStore,
  type PendingInstruction,
  type SessionStatus,
  STORE_DIR,
  type StoreSession,
} from "./store.ts";
import type { Execution, Instruction, Report, Scope, Signal, Teammate } from "./types.ts";
import { checkWorkspace } from "./workspace.ts";

export type { SessionStatus };

/**
 * `send` 한 번의 값. 이번 호출이 적은 시도가 이번 구동기 호출에서 확실히 실패했으면 그 시도의 식별자다. 호출마다 새로
 * 만들어 실패한 자리의 맞추기에 넘긴다(다른 호출과 나누지 않는다).
 */
type SendAttempt = { definitelyFailed: string | undefined };

/** 지금 시각을 돌려준다 */
export type Clock = () => Date;
/** 보고와 신호의 식별자를 만든다 */
export type NewId = () => string;
/** 정해 둔 시간(밀리초) 뒤에 풀린다. 깨어났을 때 시간이 지났는지는 `clock`으로 따진다 */
export type Timer = (ms: number) => Promise<void>;

/** 정해 둔 시간. 밀리초다 */
export type Waits = {
  /** `stop`과 `end`가 턴이 끝난 것을 확인하느라 기다리는 시간. 기본 30초 */
  readonly stop?: number;
  /** 질문이나 결과를 받은 뒤 턴이 끝나기를 기다리는 시간. 기본 2분. 아직 쓰지 않는다 */
  readonly final?: number;
};

/** `stop`과 `end`의 기다림의 기본값 */
export const DEFAULT_STOP_WAIT_MS = 30_000;
/** 멈췄는지 다시 묻는 간격 */
const STOP_POLL_MS = 500;

const defaultTimer: Timer = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export type RuntimeOptions = {
  readonly driver: Driver;
  /** `AI_BUTLER_HOME`. 없으면 환경 변수 `AI_BUTLER_HOME`, 그것도 없으면 `~/Library/Application Support/ai-butler`다 */
  readonly home?: string;
  readonly clock?: Clock;
  readonly newId?: NewId;
  readonly waits?: Waits;
  readonly timer?: Timer;
};

export type StartInput = {
  readonly assignmentId: string;
  readonly teammate: Teammate;
  /** 처음 지시 */
  readonly instruction: Instruction;
  /** 작업 폴더. `AI_BUTLER_HOME/workspaces/` 바로 아래의 폴더다 */
  readonly workspace: string;
  readonly scope: Scope;
  readonly execution: Execution;
};

export type SendInput = {
  readonly assignmentId: string;
  readonly instruction: Instruction;
};

/** `send`의 답. 전해진 지시와 그 시각이다. 이미 전해진 지시의 식별자로 다시 불러도 같은 답이다. */
export type SendResult = {
  readonly assignmentId: string;
  readonly instructionId: string;
  /** 그 지시를 전한 시각 */
  readonly sentAt: string;
};

/** `sessions`의 한 칸 */
export type Session = {
  readonly assignmentId: string;
  readonly status: SessionStatus;
  /** 세션을 띄운 시각 */
  readonly startedAt: string;
  /** 마지막으로 지시를 전한 시각. 처음 지시도 지시다 */
  readonly lastSentAt: string;
  /** 전해진 지시의 식별자. 처음 지시부터 전한 차례대로다 */
  readonly instructionIds: readonly string[];
};

/** `collect`가 돌려주는 것 하나. 보고이거나 신호다. `kind`로 가른다. */
export type Collected = Report | Signal;

/** 연 런타임. 메서드는 모두 Promise를 돌려준다. */
export type Runtime = {
  /** 진행 중인 호출이 모두 끝난 뒤 보관을 닫는다. 여러 번 불러도 같은 Promise다. 부른 뒤에 온 호출은 거부한다 */
  close(): Promise<void>;
  start(input: StartInput): Promise<Session>;
  send(input: SendInput): Promise<SendResult>;
  /**
   * 세션을 끝낸다. 하던 턴을 멈추고 끝난 것을 확인한 뒤 세션을 지우고, 전해진 지시의 식별자를 돌려준다. 이미 끝낸
   * 세션이면 같은 답이다. 세션을 띄운 적 없는 배정이면 끝낸 것으로 적고 빈 목록을 돌려준다
   */
  end(assignmentId: string): Promise<readonly string[]>;
  sessions(): Promise<readonly Session[]>;
  /** 실행 도구에 닿는지와 버전이 맞는지 본다. 던지지 않고 값으로 돌려준다 */
  check(): Promise<CheckResult>;
  collect(): Promise<readonly Collected[]>;
  acknowledge(ids: readonly string[]): Promise<void>;
};

/** `check`의 답. 닿으면 `reachable`이 true이고, 아니면 오류 코드와 까닭이다 */
export type CheckResult =
  | { readonly reachable: true }
  | {
      readonly reachable: false;
      readonly code: "unreachable" | "version_mismatch";
      readonly reason: string;
    };

/** 런타임 안쪽의 주입 지점. 테스트가 정해 둔 지점에서 멈춘 것처럼 만들 때만 쓴다. 공개 계약에 내보내지 않는다. */
export type RuntimeInternals = {
  /** 제출함의 보고를 보관에 옮긴 뒤, 그 파일을 치우기 전에 부른다. 던지면 치우지 않고 그 오류로 끝난다 */
  readonly afterIngest?: (assignmentId: string, keys: readonly string[]) => void | Promise<void>;
  /** `send`가 읽기만 하는 판정을 마친 뒤, 제출함의 잠금을 잡고 다음 턴을 열기 직전에 부른다 */
  readonly beforeNextTurn?: (assignmentId: string) => void | Promise<void>;
  /** `send`가 다음 턴을 열고 제출함의 잠금을 푼 직후, 구동기에 지시를 전하기 전에 부른다 */
  readonly afterNextTurn?: (assignmentId: string) => void | Promise<void>;
};

/** `AI_BUTLER_HOME`의 기본 위치. 원장과 같은 규칙이다. */
export function defaultHome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): string {
  return env.AI_BUTLER_HOME || join(home, "Library", "Application Support", "ai-butler");
}

function closedError(): RuntimeError {
  return new RuntimeError("invalid_argument", "닫힌 런타임이다. openRuntime으로 다시 연다");
}

function invalid(message: string): RuntimeError {
  return new RuntimeError("invalid_argument", message);
}

function busy(message: string, target: string | null = null): RuntimeError {
  return new RuntimeError("busy", message, target);
}

/**
 * 처음 오류에 제출함을 치우지 못한 사실을 붙인다. 코드(와 대상)는 처음 오류의 것을 지키고, 글에 그 사실을 더하며,
 * `cause`에 치우다 난 오류를 둔다.
 */
function withCleanupFailure(original: unknown, cleanup: unknown): Error {
  const note = `제출함을 치우지 못했다: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`;
  const message = `${original instanceof Error ? original.message : String(original)} (${note})`;
  const wrapped =
    original instanceof RuntimeError
      ? new RuntimeError(original.code, message, original.target)
      : Object.assign(new Error(message), {
          code: (original as { code?: unknown } | null)?.code,
        });
  wrapped.cause = cleanup;
  return wrapped;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 빈 글이 아닌 글. 공백뿐인 글도 빈 글이다. */
function filled(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalid(`${what}이 비어 있다`);
  }
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") {
    throw invalid(`${what}은 글이어야 한다`);
  }
  return value;
}

function instructionOf(value: unknown, what: string): Instruction {
  if (!isRecord(value)) {
    throw invalid(`${what}가 없다`);
  }
  return { id: filled(value.id, `${what}의 식별자`), text: filled(value.text, `${what}의 글`) };
}

type ShapedStart = Omit<StartInput, "scope"> & { readonly scope: unknown };

/** `start`의 입력의 모양을 본다. 맞으면 쓰는 값만 담아 돌려준다. 범위는 따로 정규 형태로 바꾼다. */
function startShape(input: unknown): ShapedStart {
  if (!isRecord(input)) {
    throw invalid("start에 넘긴 값이 없다");
  }
  const teammate = input.teammate;
  if (!isRecord(teammate)) {
    throw invalid("팀원이 없다");
  }
  const execution = input.execution;
  if (!isRecord(execution)) {
    throw invalid("실행 설정이 없다");
  }
  return {
    assignmentId: filled(input.assignmentId, "배정의 식별자"),
    teammate: {
      id: filled(teammate.id, "팀원의 식별자"),
      name: text(teammate.name, "팀원의 이름"),
      instructions: text(teammate.instructions, "팀원의 지침"),
    },
    instruction: instructionOf(input.instruction, "처음 지시"),
    workspace: filled(input.workspace, "작업 폴더"),
    scope: input.scope,
    execution: {
      agent: filled(execution.agent, "실행 설정의 에이전트"),
      model: filled(execution.model, "실행 설정의 모델"),
      effort: filled(execution.effort, "실행 설정의 effort"),
    },
  };
}

/** 부르는 쪽의 값을 깊이 복사한다. 부른 뒤에 부르는 쪽이 자기 값을 바꿔도 런타임이 쓰는 값은 바뀌지 않는다. */
function snapshotOf(value: unknown, what: string): unknown {
  try {
    return structuredClone(value);
  } catch {
    throw invalid(`${what}에 넘긴 값을 복사하지 못했다(함수 같은, 계약에 없는 값이 들어 있다)`);
  }
}

/** 실행 설정을 구동기가 다루는지 본다. */
function checkExecution(driver: Driver, execution: Execution): void {
  const agents = driver.executions.filter((item) => item.agent === execution.agent);
  if (agents.length === 0) {
    throw new RuntimeError(
      "unsupported_execution",
      `구동기가 에이전트 ${execution.agent}를 다루지 않는다`,
    );
  }
  const model = agents.find((item) => item.model === execution.model);
  if (model === undefined) {
    throw new RuntimeError(
      "unsupported_execution",
      `구동기가 ${execution.agent}의 모델 ${execution.model}을 다루지 않는다`,
    );
  }
  if (!model.efforts.includes(execution.effort)) {
    throw new RuntimeError(
      "unsupported_execution",
      `구동기가 모델 ${execution.model}의 effort ${execution.effort}를 다루지 않는다`,
    );
  }
}

/** 보관에 적는 실행 설정. 칸의 차례를 정해 두어 같은 설정이 같은 글이 된다. */
function executionText(execution: Execution): string {
  return JSON.stringify({
    agent: execution.agent,
    model: execution.model,
    effort: execution.effort,
  });
}

/** 작업 폴더를 견줄 때 쓰는 실제 경로. 풀 수 없으면 적힌 그대로다. */
function realOrGiven(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/**
 * 배정의 제출함 폴더 이름. 배정의 식별자에서 정해지므로, 응답을 잃은 뒤 같은 배정으로 다시 띄울 때도 같은 제출함이다.
 * 식별자는 부르는 쪽이 준 글이어서 폴더 이름으로 그대로 쓰지 않는다.
 */
function inboxName(assignmentId: string): string {
  return createHash("sha256").update(assignmentId).digest("hex").slice(0, 32);
}

/** 같은 열쇠의 일을 한 번에 하나씩 차례로 한다. 다른 열쇠의 일은 서로 기다리지 않는다. */
function keyedQueue() {
  const tails = new Map<string, Promise<void>>();
  return async function run<T>(key: string, body: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    tails.set(key, tail);
    await previous;
    try {
      return await body();
    } finally {
      release();
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    }
  };
}

/** 구동기가 아무 일도 하지 않았다고 확실한 실패. 이때만 부르기 전에 적은 시도를 지운다. */
function isDefiniteFailure(error: unknown): boolean {
  return (
    error instanceof RuntimeError &&
    (error.code === "unreachable" || error.code === "version_mismatch")
  );
}

/** 실행 도구에 닿지 못한 것. `collect`와 `sessions`는 이것으로 멈추지 않고 보관한 것을 돌려준다. */
function isConnectionError(error: unknown): boolean {
  return (
    error instanceof RuntimeError &&
    (error.code === "unreachable" ||
      error.code === "unknown_outcome" ||
      error.code === "version_mismatch")
  );
}

/** `start`가 들어오자마자 잡아 두는 한 벌. 검사, 보관, 구동기에 넘기는 것이 모두 이것을 쓴다. */
type PreparedStart = {
  readonly input: ShapedStart;
  /** 정규 형태의 범위. 경로는 아래 `folders`의 실제 경로다 */
  readonly scope: Scope;
  readonly scopeText: string;
  /** 범위에 적힌 폴더와 그 실제 경로. 경로마다 한 번만 풀었다 */
  readonly folders: readonly { readonly given: string; readonly real: string }[];
  /** 작업 폴더의 실제 경로와, 자리 검사에서 거부됐으면 그 오류 */
  readonly workspace: { readonly real: string; readonly error: RuntimeError | null };
};

function prepareStart(raw: unknown, home: string): PreparedStart {
  const input = startShape(snapshotOf(raw, "start"));
  const resolved = new Map<string, string>();
  const resolveOnce = (path: string): string => {
    const known = resolved.get(path);
    if (known !== undefined) {
      return known;
    }
    const real = realPathOf(path);
    resolved.set(path, real);
    return real;
  };
  const scope = normalizeScopeWith(input.scope as Scope, resolveOnce);
  const given = input.scope as Scope;
  const folders = [...given.read, ...given.write].map((path) => ({
    given: path,
    real: resolveOnce(path),
  }));
  let workspace: PreparedStart["workspace"];
  try {
    workspace = {
      real: checkWorkspace({ workspace: input.workspace, butlerHome: home }),
      error: null,
    };
  } catch (error) {
    if (!(error instanceof RuntimeError)) {
      throw error;
    }
    workspace = { real: realOrGiven(input.workspace), error };
  }
  return { input, scope, scopeText: JSON.stringify(scope), folders, workspace };
}

function sendShape(input: unknown): SendInput {
  if (!isRecord(input)) {
    throw invalid("send에 넘긴 값이 없다");
  }
  return {
    assignmentId: filled(input.assignmentId, "배정의 식별자"),
    instruction: instructionOf(input.instruction, "지시"),
  };
}

function acknowledgeShape(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id === "")) {
    throw invalid("acknowledge에는 보고와 신호의 식별자 목록을 넘긴다");
  }
  return [...ids] as string[];
}

/** 한 프로세스 안에서 연 홈. 열쇠는 홈의 실제 경로다. `closing`이 있으면 닫는 중이다. */
const openHomes = new Map<string, { closing: Promise<void> | null }>();

/** 런타임을 연다. 보관을 열고 바로 돌아오며 구동기를 부르지 않는다. */
export function openRuntime(options: RuntimeOptions): Runtime {
  return openRuntimeWith(options, {});
}

/** 주입 지점을 받는 `openRuntime`. 테스트만 쓴다. */
export function openRuntimeWith(options: RuntimeOptions, internals: RuntimeInternals): Runtime {
  if (!isRecord(options) || !isRecord(options.driver)) {
    throw new RuntimeError("invalid_argument", "openRuntime에는 구동기(driver)를 넘긴다");
  }
  const driver = options.driver as Driver;
  const given = options.home ?? defaultHome();
  const clock = options.clock ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const timer = options.timer ?? defaultTimer;
  const stopWait = options.waits?.stop ?? DEFAULT_STOP_WAIT_MS;
  if (!Number.isFinite(stopWait) || stopWait < 0) {
    throw invalid("waits.stop은 0 이상의 밀리초다");
  }
  // 홈은 먼저 실제 경로로 한 번 푼다(있는 데까지 풀고 나머지를 잇는다). 글자로 접지 않는다: `링크/..`는 링크가
  // 가리키는 곳의 부모다. 객체의 열쇠, 보관, 제출함, 작업 폴더의 검사, 구동기에 넘기는 홈이 모두 이 경로다.
  // 한 번만 푼다. 만든 뒤에 다시 풀면 그 사이에 바뀐 링크를 따라가 다른 곳을 쓸 수 있다.
  const spelled = isAbsolute(given) ? given : `${process.cwd()}/${given}`;
  const home = realPathOf(spelled);
  mkdirSync(join(home, STORE_DIR), { recursive: true, mode: PRIVATE_DIR_MODE });
  const key = home;
  const prior = openHomes.get(key);
  if (prior !== undefined && prior.closing === null) {
    throw invalid(`이 프로세스에서 이미 연 홈이다. 연 런타임을 닫은 뒤 다시 연다: ${home}`);
  }
  /** 앞 객체가 다 닫힌 뒤에 풀린다 */
  const priorClosed = (prior?.closing ?? Promise.resolve()).then(
    () => {},
    () => {},
  );
  const store = openStore({ home, newId });
  const inboxRoot = join(home, STORE_DIR, "inbox");
  try {
    // 제출함의 뿌리는 열 때 만든다(띄우기가 실패해도 남는 것이 없게). 이미 있는 제출함의 권한이 넓으면 좁힌다.
    if (!existsSync(inboxRoot)) {
      mkdirSync(inboxRoot, { mode: PRIVATE_DIR_MODE });
    }
    narrowPrivate(inboxRoot, "dir");
    for (const row of store.listSessions()) {
      narrowPrivate(join(inboxRoot, row.inbox), "dir");
    }
  } catch (error) {
    store.close();
    throw error;
  }

  /**
   * 구동기가 넘긴 권한 요청에 답한다. 그 배정의 세션의 범위와 작업 폴더로 판정한다. 세션을 찾지 못하거나(없음, 끝남,
   * 실패, 잃어버림, 다른 세션의 요청) 판정하다 오류가 나면 거부한다. 띄우는 중인 세션(구동기가 처음 지시를 보내는 중)은
   * 세션의 식별자가 아직 없으므로 배정으로만 찾는다.
   */
  async function answerFor(request: DriverPermissionRequest): Promise<PermissionDecision> {
    const refuse = (why: string): PermissionDecision => ({
      behavior: "deny",
      message: `권한을 판정할 세션을 찾지 못해 거부했다: ${why}`,
    });
    try {
      const row = store.getSession(request.assignmentId);
      if (row === null) {
        return refuse("세션이 없다");
      }
      if (isClosed(row)) {
        return refuse(`세션이 ${row.status}이다`);
      }
      if (row.sessionRef !== null && row.sessionRef !== request.sessionRef) {
        return refuse("다른 세션의 요청이다");
      }
      const scope = JSON.parse(row.scope) as Scope;
      return answerPermission(request.request, {
        scope,
        workspace: row.workspace,
        resolve: realPathOf,
      }).decision;
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error));
    }
  }

  /** 구동기에서 받는 쪽을 뗀다. 앞 객체가 다 닫힌 뒤에 붙인다(그 객체가 같은 구동기를 썼으면 그때 뗐다) */
  let detach: () => void = () => {};
  const slot: { closing: Promise<void> | null } = { closing: null };
  openHomes.set(key, slot);
  const queue = keyedQueue();
  /** 진행 중인 호출. `close`가 이것이 끝나기를 기다린 뒤 보관을 닫는다. */
  const inFlight = new Set<Promise<unknown>>();

  const now = () => clock().toISOString();
  const inboxOf = (row: StoreSession) => join(inboxRoot, row.inbox);

  function refOf(row: StoreSession): string {
    if (row.sessionRef === null) {
      throw new Error(`띄우지 않은 세션이다: ${row.assignmentId}`);
    }
    return row.sessionRef;
  }

  function toSession(row: StoreSession): Session {
    return {
      assignmentId: row.assignmentId,
      status: row.status,
      startedAt: row.startedAt,
      lastSentAt: row.lastSentAt,
      instructionIds: store.instructionIds(row.assignmentId),
    };
  }

  /**
   * 메서드 하나를 부른다. 닫기를 시작했으면 거부한다. 입력은 부른 자리에서 바로 복사하고 검사한다(그 뒤에 부르는 쪽이
   * 값을 바꿔도 바뀌지 않는다). 본문은 앞 객체가 다 닫힌 뒤에 돈다.
   */
  function call<P, R>(prepare: () => P, body: (prepared: P) => Promise<R>): Promise<R> {
    if (slot.closing !== null) {
      return Promise.reject(closedError());
    }
    let prepared: P;
    try {
      prepared = prepare();
    } catch (error) {
      return Promise.reject(error);
    }
    const running = ready.then(() => body(prepared));
    inFlight.add(running);
    const forget = () => {
      inFlight.delete(running);
    };
    running.then(forget, forget);
    return running;
  }

  function close(): Promise<void> {
    if (slot.closing === null) {
      slot.closing = (async () => {
        await ready.catch(() => {});
        await Promise.allSettled([...inFlight]);
        detach();
        store.close();
      })().finally(() => {
        if (openHomes.get(key) === slot) {
          openHomes.delete(key);
        }
      });
    }
    return slot.closing;
  }

  /** 같은 배정의 세션이 이미 있을 때 받은 것이 처음과 다르면 `conflict`다. */
  function compareStart(row: StoreSession, prepared: PreparedStart): void {
    const { input } = prepared;
    const differs: string[] = [];
    if (row.teammateId !== input.teammate.id) {
      differs.push("팀원의 식별자");
    }
    if (
      row.firstInstructionId !== input.instruction.id ||
      row.firstInstructionText !== input.instruction.text
    ) {
      differs.push("처음 지시");
    }
    if (row.workspace !== prepared.workspace.real) {
      differs.push("작업 폴더");
    }
    if (row.scope !== prepared.scopeText) {
      differs.push("권한 범위");
    }
    if (row.execution !== executionText(input.execution)) {
      differs.push("실행 설정");
    }
    if (differs.length > 0) {
      throw new RuntimeError(
        "conflict",
        `배정 ${row.assignmentId}의 세션이 이미 있는데 ${differs.join(", ")}이 처음과 다르다`,
      );
    }
  }

  function readSession(assignmentId: string): StoreSession {
    const row = store.getSession(assignmentId);
    if (row === null) {
      throw new Error(`보관에 적은 세션을 읽지 못했다: ${assignmentId}`);
    }
    return row;
  }

  async function start(prepared: PreparedStart): Promise<Session> {
    const { input } = prepared;
    const { assignmentId } = input;
    return queue(`assignment:${assignmentId}`, async () => {
      const existing = store.getSession(assignmentId);
      if ((existing === null || !existing.launched) && store.isEndedUnlaunched(assignmentId)) {
        throw new RuntimeError(
          "session_closed",
          `배정 ${assignmentId}은 세션을 띄우기 전에 끝냈다. 이 배정으로는 세션을 띄우지 않는다`,
        );
      }
      if (existing !== null) {
        compareStart(existing, prepared);
        if (existing.launched) {
          return toSession(existing);
        }
        // 띄우기를 시도만 한 세션이다. 같은 값이므로 검사부터 다시 하고 구동기를 다시 부른다.
      }
      checkExecution(driver, input.execution);
      if (prepared.workspace.error !== null) {
        throw prepared.workspace.error;
      }
      const workspace = prepared.workspace.real;
      return queue(`workspace:${workspace}`, async () => {
        const holder = store.workspaceHolder(workspace, assignmentId);
        if (holder !== null) {
          throw new RuntimeError(
            "invalid_workspace",
            `작업 폴더 ${input.workspace}는 끝내지 않은 다른 세션(${holder})이 쓰고 있다`,
            input.workspace,
          );
        }
        // 범위를 정규 형태로 바꿀 때 푼 실제 경로로 본다. 구동기에 넘기는 범위도 그 경로다. 거부할 때는 적힌 폴더를 밝힌다.
        checkProtectedFolders({
          folders: prepared.folders,
          butlerHome: home,
          personalDirs: driver.personalDirs,
        });
        const match = matchSupport(prepared.scope, driver.supportTable);
        if (!match.ok) {
          throw new RuntimeError(
            "unsupported_scope",
            `범위의 ${match.item} 항목 때문에 구동기의 지원 표의 어느 줄에도 맞지 않는다`,
            match.item,
          );
        }
        const tools = fillToolEnv(prepared.scope.tools, process.env);
        const inbox = inboxName(assignmentId);
        const inboxDir = join(inboxRoot, inbox);
        try {
          return await launchWith(prepared, inbox, inboxDir, tools);
        } catch (error) {
          // 세션이 생기지 않았으면(시도를 적지 못했거나 지웠으면) 제출함은 임자가 없다. 앞 호출이 남긴 것이어도 이번
          // 호출의 것으로 보고 치워 부르기 전과 같게 한다. 치우지 못하면 처음 오류의 코드를 지키고 그 사실을 함께 알린다.
          if (store.getSession(assignmentId) === null) {
            try {
              await removeInbox(inboxDir);
            } catch (cleanup) {
              throw withCleanupFailure(error, cleanup);
            }
          }
          throw error;
        }
      });
    });
  }

  /**
   * 제출함을 만들고 시도를 적은 뒤 구동기에 띄우기를 부른다. 시도가 이미 있으면(앞 호출이 남긴 것) 구동기에는 시도에
   * 적힌 것을 넘긴다(팀원의 이름과 지침은 처음 받은 것이다).
   */
  async function launchWith(
    prepared: PreparedStart,
    inbox: string,
    inboxDir: string,
    tools: ReturnType<typeof fillToolEnv>,
  ): Promise<Session> {
    const { input } = prepared;
    const { assignmentId } = input;
    await createInbox(inboxDir);
    narrowPrivate(inboxRoot, "dir");
    await ensureTurn(inboxDir, 1);
    const begun = store.beginStart({
      assignmentId,
      teammateId: input.teammate.id,
      teammateName: input.teammate.name,
      teammateInstructions: input.teammate.instructions,
      firstInstructionId: input.instruction.id,
      firstInstructionText: input.instruction.text,
      workspace: prepared.workspace.real,
      scope: prepared.scopeText,
      execution: executionText(input.execution),
      inbox,
      at: now(),
    });
    const attempt = readSession(assignmentId);
    if (begun === "exists") {
      compareStart(attempt, prepared);
      if (attempt.launched) {
        return toSession(attempt);
      }
    }
    let sessionRef: string;
    try {
      ({ sessionRef } = await driver.launch({
        assignmentId,
        teammate: {
          id: attempt.teammateId,
          name: attempt.teammateName,
          instructions: attempt.teammateInstructions,
        },
        instruction: { id: attempt.firstInstructionId, text: attempt.firstInstructionText },
        workspace: attempt.workspace,
        scope: prepared.scope,
        tools,
        execution: input.execution,
        inbox: inboxDir,
        home,
      }));
    } catch (error) {
      // 이번 호출이 적은 시도만 지운다. 앞 호출이 남긴 시도는 그 호출이 구동기에 닿았을 수 있어 남긴다.
      if (begun === "begun" && isDefiniteFailure(error)) {
        store.abandonStart(assignmentId);
      }
      throw error;
    }
    store.finishStart({ assignmentId, sessionRef });
    return toSession(readSession(assignmentId));
  }

  /** 세션이 끝냈거나 실패했거나 잃어버린 세션인지 */
  function isClosed(row: StoreSession): boolean {
    return row.status === "ended" || row.status === "failed" || row.status === "lost";
  }

  /**
   * 세션의 제출함에 있는 보고를 보관에 옮기고, 옮긴 것을 확인한 파일만 치운다. 차례는 collect가 준다. 읽고 보관에 옮기는
   * 일은 제출함의 잠금 안에서 한다(보고 도구가 쓰는 중인 보고를 읽지 않는다). 파일을 치우는 일은 잠금을 푼 뒤에 키마다
   * 한다.
   */
  async function ingest(row: StoreSession): Promise<void> {
    const dir = inboxOf(row);
    const stored = await takeReports(dir, (reports) =>
      reports.length === 0 ? [] : store.ingestReports(row.assignmentId, reports),
    );
    if (stored.length === 0) {
      return;
    }
    await internals.afterIngest?.(row.assignmentId, stored);
    for (const key of stored) {
      await removeReport(dir, key);
    }
  }

  /**
   * 띄운 세션의 상태를 구동기에 묻고 적는다. 실행 도구에 세션이 없으면 잃어버림, 주 실행이 오류로 멎었으면 실패로
   * 적는다(그 전에 제출함의 보고를 옮긴다). 실행 중으로 적힌 세션의 주 실행이 멎었으면 턴의 끝을 적는다. 이 단계에서는
   * 구동기가 알린 주 실행의 끝을 그대로 믿는다(백그라운드 실행과 기한은 뒤의 작업). 닿지 못한 것은 여기서 던진다.
   */
  async function settle(row: StoreSession): Promise<void> {
    const state = await driver.readState(refOf(row));
    if (!state.exists) {
      await closeWith(row, "lost");
      return;
    }
    if (state.error !== null && state.mainStopped) {
      await closeWith(row, "failed");
      return;
    }
    if (row.status === "running" && state.mainStopped && state.error === null) {
      store.endTurn(row.assignmentId, row.turn, now());
    }
  }

  /** 세션을 실패나 잃어버림으로 적는다. 받아 둔 보고를 먼저 옮겨 그 뒤에도 나오게 한다. */
  async function closeWith(row: StoreSession, status: "failed" | "lost"): Promise<void> {
    await ingest(row);
    store.closeSession(row.assignmentId, status, now());
  }

  /**
   * 세션 하나의 상태를 본다. `withIngest`면 먼저 맞추고 제출함의 보고도 옮긴다. 닿지 못하면 넘어간다.
   *
   * 제출함을 닫는 것은 `end`뿐이다. 실패했거나 잃어버린 세션은 상태를 다시 묻지 않지만, `withIngest`면 제출함은 계속
   * 옮긴다. 실패나 잃어버림을 적는 사이에, 또는 그 뒤에 보고 도구가 받아들인 보고가 `end` 전에도 다음 `collect`에 나온다.
   */
  async function refresh(assignmentId: string, withIngest: boolean): Promise<void> {
    await queue(`assignment:${assignmentId}`, async () => {
      if (withIngest) {
        await reconcile(assignmentId);
      }
      const row = store.getSession(assignmentId);
      if (row === null || !row.launched || row.status === "ended") {
        return;
      }
      if (!isClosed(row)) {
        try {
          await settle(row);
        } catch (error) {
          if (!isConnectionError(error)) {
            throw error;
          }
        }
      }
      const after = readSession(assignmentId);
      if (withIngest && after.status !== "ended") {
        await ingest(after);
      }
    });
  }

  async function sessions(): Promise<Session[]> {
    for (const row of store.listSessions()) {
      if (row.launched && !isClosed(row)) {
        await refresh(row.assignmentId, false);
      }
    }
    return store
      .listSessions()
      .filter((row) => row.launched)
      .map(toSession);
  }

  async function collect(): Promise<Collected[]> {
    // 세션을 띄운 차례로 하나씩 본다. 차례는 다 옮긴 뒤 한 번에 준다(받아들인 시각의 차례).
    for (const row of store.listSessions()) {
      if (row.launched && row.status !== "ended") {
        await refresh(row.assignmentId, true);
      }
    }
    return store.release();
  }

  /** 다음 턴을 막는 질문이나 결과가 보관이나 제출함에 있는지. 제출함의 잠금 안에서 부른다. */
  function blockedBy(assignmentId: string, reports: readonly InboxReport[]): boolean {
    return (
      store.hasOpenFinal(assignmentId) ||
      reports.some(
        (report) =>
          report.kind !== "progress" &&
          store.entryState(assignmentId, report.key) !== "acknowledged",
      )
    );
  }

  /**
   * 이미 적은 시도로 구동기에 지시를 전하고 전해진 것으로 적는다. `began`이면 이번 호출이 시도를 적었다. 이번 호출이
   * 적은 시도가 이번 구동기 호출에서 확실히 실패하면 그 시도의 식별자를 이 호출의 `attempt`에 적는다. 맞추기는 `send`의
   * 실패한 자리가 그 값을 받아 한다. 오류 객체에는 아무것도 붙이지 않는다(구동기는 같은 오류 객체를 여러 호출에 돌려줄
   * 수 있다).
   */
  async function deliver(
    row: StoreSession,
    pending: Pick<PendingInstruction, "instructionId" | "text" | "turn">,
    began: boolean,
    attempt: SendAttempt,
  ): Promise<SendResult> {
    const dir = inboxOf(row);
    await ensureTurn(dir, pending.turn);
    try {
      await driver.deliver({
        sessionRef: refOf(row),
        instructionId: pending.instructionId,
        text: pending.text,
      });
    } catch (error) {
      // 앞 호출이 적은 시도는 그 호출이 구동기에 닿았을 수 있으므로 확실한 실패로 다루지 않는다.
      if (began && isDefiniteFailure(error)) {
        attempt.definitelyFailed = pending.instructionId;
      }
      throw error;
    }
    // 앞 턴은 끝났다. 제출함에 남은 앞 턴의 보고를 옮긴다(차례는 collect가 준다).
    await ingest(row);
    const sentAt = store.finishDelivery({
      assignmentId: row.assignmentId,
      instructionId: pending.instructionId,
    });
    // 전해진 것이 확정됐으니 앞 턴의 표식은 더 쓸 데가 없다.
    await clearFinalsBefore(dir, pending.turn);
    return { assignmentId: row.assignmentId, instructionId: pending.instructionId, sentAt };
  }

  /** 전해졌는지 확정되지 않은 지시가 있어 다른 지시를 받지 않는다. 대상은 그 지시의 식별자다. */
  function unsettled(row: StoreSession, instructionId: string): RuntimeError {
    if (!row.launched) {
      return busy(
        `배정 ${row.assignmentId}의 세션은 띄웠는지 확정되지 않았다. 같은 배정의 start를 처음과 같은 값으로 다시 불러 확정한 뒤 보낸다(처음 지시 ${instructionId})`,
        instructionId,
      );
    }
    return busy(
      `배정 ${row.assignmentId}의 세션에 전해졌는지 확정되지 않은 지시(${instructionId})가 있다. 그 식별자와 같은 글로 send를 다시 불러 확정한 뒤 보낸다`,
      instructionId,
    );
  }

  /** 이미 적힌 지시(전해졌거나 전하는 중)에 대한 답. 없으면 null이다. */
  async function knownInstruction(
    row: StoreSession,
    instruction: Instruction,
    attempt: SendAttempt,
  ): Promise<SendResult | null> {
    const { assignmentId } = row;
    const prior = store.getInstruction(assignmentId, instruction.id);
    if (prior !== null) {
      if (prior.text !== instruction.text) {
        throw new RuntimeError("conflict", `지시 ${instruction.id}는 이미 다른 글로 전해졌다`);
      }
      return { assignmentId, instructionId: prior.instructionId, sentAt: prior.sentAt };
    }
    const pending = store.pendingInstruction(assignmentId);
    if (pending === null) {
      return null;
    }
    if (pending.instructionId !== instruction.id) {
      // 런타임이 남은 시도를 스스로 다시 전하지 않는다. 부르는 쪽은 그 지시가 실패한 것으로 알고 있을 수 있다.
      throw unsettled(row, pending.instructionId);
    }
    if (pending.text !== instruction.text) {
      throw new RuntimeError("conflict", `지시 ${instruction.id}는 이미 다른 글로 전하는 중이다`);
    }
    return deliver(row, pending, false, attempt);
  }

  async function send(input: SendInput): Promise<SendResult> {
    const { assignmentId } = input;
    return queue(`assignment:${assignmentId}`, async () => {
      const first = store.getSession(assignmentId);
      if (first === null) {
        throw new RuntimeError("session_closed", `배정 ${assignmentId}에는 세션을 띄운 적이 없다`);
      }
      if (isClosed(first)) {
        throw new RuntimeError(
          "session_closed",
          `배정 ${assignmentId}의 세션은 ${first.status}이다`,
        );
      }
      if (!first.launched) {
        throw unsettled(first, first.firstInstructionId);
      }
      // 머리의 맞추기. 실패하면 이 호출이 그 오류를 받는다.
      await reconcile(assignmentId);
      const attempt: SendAttempt = { definitelyFailed: undefined };
      try {
        return await sendReconciled(input, attempt);
      } catch (error) {
        // 실패한 자리의 맞추기. 이것도 실패하면 처음 오류를 던지고 다음 호출의 맞추기에 맡긴다.
        await reconcile(assignmentId, attempt.definitelyFailed).catch(() => {});
        throw error;
      }
    });
  }

  /**
   * 세션을 끝낸다. 차례는 이렇다. 아무 데서나 실패하면 그 오류를 던지고, 끝냄으로 적지 않는다(다시 부르면 이어 간다).
   *
   * 1. 띄웠는지 확정되지 않은 배정이면 실행 도구에서 그 배정의 세션을 찾는다. 있으면 띄운 것으로 확정하고 이어 가고,
   *    없으면 시도를 지우고 띄운 적 없는 배정처럼 끝낸 것으로 적는다(제출함도 치운다).
   * 2. 실행 중이면 멈춰 달라고 요청하고, 주 실행과 백그라운드 실행이 멎은 것을 정해 둔 시간 안에 확인한다. 확인하지
   *    못하면 `stop_timeout`이다. 실패했거나 잃어버린 세션은 멈추지 않는다.
   * 3. 전해졌는지 확정되지 않은 지시가 있으면 실행 도구에서 전해졌는지 읽어, 전해졌으면 전해진 것으로 적는다. 읽지
   *    못하면 `unreachable`이고 세션은 그대로다. 실패했거나 잃어버린 세션은 읽지 못하면 전해지지 않은 것으로 둔다.
   * 4. 실행 도구에서 세션을 지운다.
   * 5. 제출함의 잠금 안에서 받아 둔 보고를 보관에 옮기고 제출함을 닫는다. 그 뒤로는 보고를 받지 않는다.
   * 6. 끝냄으로 적는다(전해지지 않은 지시는 지운다).
   */
  async function end(assignmentId: string): Promise<string[]> {
    return queue(`assignment:${assignmentId}`, async () => {
      let first = store.getSession(assignmentId);
      if (first === null) {
        store.endUnlaunched(assignmentId, now());
        return [];
      }
      if (first.status === "ended") {
        return store.instructionIds(assignmentId);
      }
      if (!first.launched) {
        const found = await driver.find(assignmentId);
        if (found === null) {
          // 세션이 없어도 그 시도의 제출함에 받아 둔 보고(받았다고 답한 것)는 보관에 옮긴 뒤 닫는다.
          const dir = inboxOf(first);
          await takeAndClose(dir, (reports) => store.endUnlaunched(assignmentId, now(), reports));
          await removeInbox(dir);
          return [];
        }
        store.finishStart({ assignmentId, sessionRef: found });
        first = readSession(assignmentId);
      }
      const closed = isClosed(first);
      if (!closed) {
        await reconcile(assignmentId);
        await stopAndConfirm(first);
      }
      const pending = store.pendingInstruction(assignmentId);
      if (pending !== null) {
        if (closed) {
          // 실패했거나 잃어버린 세션은 확정을 기다리지 않는다. 전해진 것을 읽었으면 지우기 전에 확정으로 적되, 상태는
          // 바꾸지 않는다(지우기가 실패해도 실패·잃어버림이 그대로 남고, 다시 end해도 같은 식별자들이 나온다).
          const delivered = await driver
            .delivered(refOf(first), pending.instructionId)
            .catch(() => false);
          if (delivered) {
            store.finishDelivery({
              assignmentId,
              instructionId: pending.instructionId,
              keepStatus: true,
            });
          }
        } else if (await driver.delivered(refOf(first), pending.instructionId)) {
          store.finishDelivery({ assignmentId, instructionId: pending.instructionId });
        }
      }
      const row = readSession(assignmentId);
      await driver.remove(refOf(row));
      const dir = inboxOf(row);
      const stored = await takeAndClose(dir, (reports) =>
        reports.length === 0 ? [] : store.ingestReports(assignmentId, reports),
      );
      store.closeSession(assignmentId, "ended", now());
      for (const key of stored) {
        await removeReport(dir, key);
      }
      return store.instructionIds(assignmentId);
    });
  }

  /**
   * 실행 도구에 닿는지와 버전이 맞는지 본다. 던지지 않는다. `sessions`와 `collect`는 닿지 못해도 보관한 것을 돌려주므로
   * 닿는지는 이것으로 본다.
   */
  async function check(): Promise<CheckResult> {
    try {
      await driver.check();
      return { reachable: true };
    } catch (error) {
      const code =
        error instanceof RuntimeError && error.code === "version_mismatch"
          ? "version_mismatch"
          : "unreachable";
      return {
        reachable: false,
        code,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 하던 턴을 멈춰 달라고 요청하고 주 실행과 백그라운드 실행이 멎은 것을 확인한다. 이미 멎었으면 요청하지 않는다. */
  async function stopAndConfirm(row: StoreSession): Promise<void> {
    const ref = refOf(row);
    const stopped = (state: Awaited<ReturnType<Driver["readState"]>>) =>
      !state.exists || (state.mainStopped && state.backgroundStopped);
    if (stopped(await driver.readState(ref))) {
      return;
    }
    const deadline = clock().getTime() + stopWait;
    await driver.requestStop(ref);
    for (;;) {
      if (stopped(await driver.readState(ref))) {
        return;
      }
      const left = deadline - clock().getTime();
      if (left <= 0) {
        throw new RuntimeError(
          "stop_timeout",
          `배정 ${row.assignmentId}의 세션이 멎은 것을 ${stopWait}밀리초 안에 확인하지 못했다`,
        );
      }
      await timer(Math.min(STOP_POLL_MS, left));
    }
  }

  /** 머리의 맞추기를 마친 `send`의 본문. 배정의 차례 안에서 부른다. */
  async function sendReconciled(input: SendInput, attempt: SendAttempt): Promise<SendResult> {
    const { assignmentId, instruction } = input;
    const row = readSession(assignmentId);
    const known = await knownInstruction(row, instruction, attempt);
    if (known !== null) {
      return known;
    }
    // 여기서부터 시도를 적기까지는 읽기만 한다. busy는 세션도 보관도 제출함도 바꾸지 않는다.
    if (row.status === "running") {
      const state = await driver.readState(refOf(row));
      if (!state.exists || !state.mainStopped || state.error !== null) {
        throw busy(`배정 ${assignmentId}의 세션은 실행 중이다`);
      }
    }
    if (store.hasOpenFinal(assignmentId)) {
      throw busy(`배정 ${assignmentId}의 세션에 받았다고 알리지 않은 질문이나 결과가 있다`);
    }
    await internals.beforeNextTurn?.(assignmentId);
    const turn = row.turn + 1;
    // 제출함의 잠금 안에서: 판정 → 보관에 시도를 적는다(새 턴 번호와 함께) → 제출함의 턴 번호를 올린다. 시도를 적다
    // 실패하면 제출함은 건드리지 않은 채다.
    const opened = await openNextTurn(inboxOf(row), turn, {
      blocked: (reports) => blockedBy(assignmentId, reports),
      record: () =>
        store.beginDelivery({
          assignmentId,
          instructionId: instruction.id,
          text: instruction.text,
          turn,
          at: now(),
        }) === "begun",
    });
    if (opened === "blocked") {
      throw busy(`배정 ${assignmentId}의 세션에 받았다고 알리지 않은 질문이나 결과가 있다`);
    }
    if (opened === "declined") {
      // 다른 쓰는 쪽이 먼저 적었다. 그것과 견준다.
      const again = await knownInstruction(row, instruction, attempt);
      if (again !== null) {
        return again;
      }
      throw new Error(`지시를 적지 못했다: ${assignmentId} ${instruction.id}`);
    }
    await internals.afterNextTurn?.(assignmentId);
    return deliver(
      row,
      { instructionId: instruction.id, text: instruction.text, turn },
      true,
      attempt,
    );
  }

  /**
   * 맞추기. 파일 맨 위의 표대로 세션 하나의 보관과 제출함을 맞춘다. 판정과 보관의 쓰기는 제출함의 잠금 안에서 한다
   * (보고 도구가 그 사이에 보고를 받아들이지 못한다). `failed`는 실패한 자리에서 넘기는, 이번 호출이 적었고 구동기가
   * 확실히 실패한 시도의 식별자다. 띄우지 않았거나 끝난 세션은 맞추지 않는다. 배정의 차례 안에서 부른다.
   */
  async function reconcile(assignmentId: string, failed?: string): Promise<void> {
    const row = store.getSession(assignmentId);
    if (row === null || !row.launched || isClosed(row)) {
      return;
    }
    await reconcileInbox(inboxOf(row), (view) => decide(assignmentId, view, failed));
  }

  /** 맞추기의 판정. 제출함의 잠금 안에서 보관을 다시 읽고, 보관에 쓸 것은 쓰고 제출함에 할 일을 돌려준다. */
  function decide(assignmentId: string, view: InboxView, failed: string | undefined): InboxFix {
    const row = readSession(assignmentId);
    const pending = store.pendingInstruction(assignmentId);
    const turn = view.turn;
    if (turn === null || turn <= row.turn) {
      if (pending !== null) {
        // 시도 있음, T = N: 턴을 올리기 전에 멈췄으니 구동기를 부르지 않았다.
        store.abandonDelivery(assignmentId, pending.instructionId);
        return { kind: "none" };
      }
      return turn !== null && view.hasFinalBefore(turn)
        ? { kind: "clearFinalsBefore", turn }
        : { kind: "none" };
    }
    if (pending !== null && pending.instructionId !== failed) {
      // 시도 있음, T = N + 1: 구동기에 닿았을 수 있다. 되돌리지 않는다.
      return { kind: "none" };
    }
    // 시도 없음(또는 이번 호출의 시도가 확실히 실패), T = N + 1. 받아들인 증거는 공개된 보고 파일, 그 턴의 표식,
    // 보관에 옮긴 그 턴의 보고다. 차례 파일은 예약일 뿐이다.
    if (view.published(turn) || store.hasReportsIn(assignmentId, turn)) {
      store.skipTurn(assignmentId, turn, now());
      return { kind: "clearFinalsBefore", turn };
    }
    return {
      kind: "revert",
      to: row.turn,
      storedMaxSeq: store.maxSeq(assignmentId, row.turn),
      ...(pending !== null
        ? { afterRevert: () => store.abandonDelivery(assignmentId, pending.instructionId) }
        : {}),
    };
  }

  /**
   * 열 때 한 번 한다. 세션 행이 없는 제출함(임자 없음)을 치우고, 세션마다 맞춘다. 실패해도 프로세스를 멈추지 않는다
   * (잡아 두고, 다음 호출의 머리에서 다시 맞춘다). 띄우는 중인 시도의 제출함도 세션 행이 있으므로 건드리지 않는다.
   */
  async function openReconcile(): Promise<void> {
    const owned = new Set(store.listSessions().map((row) => row.inbox));
    for (const name of await readdir(inboxRoot)) {
      if (!owned.has(name)) {
        await removeInbox(join(inboxRoot, name));
      }
    }
    for (const row of store.listSessions()) {
      await reconcile(row.assignmentId);
    }
  }

  /** 열 때의 맞추기가 실패한 오류. 잡아 두기만 한다(호출은 머리에서 다시 맞추고, 그 실패는 그 호출이 받는다) */
  const openFailures: unknown[] = [];

  /** 앞 객체가 다 닫히고 열 때의 맞추기를 마친 뒤에 풀린다. 맞추기가 실패해도 풀린다(거부하지 않는다) */
  const ready = priorClosed
    .then(() => {
      detach = driver.attach({ permission: answerFor });
    })
    .then(openReconcile)
    .catch((error: unknown) => {
      openFailures.push(error);
    });

  return {
    close,
    start: (input) => call(() => prepareStart(input, home), start),
    send: (input) => call(() => sendShape(snapshotOf(input, "send")), send),
    end: (assignmentId) =>
      call(
        () => filled(assignmentId, "배정의 식별자"),
        (id) => end(id),
      ),
    sessions: () =>
      call(
        () => null,
        () => sessions(),
      ),
    check: () =>
      call(
        () => null,
        () => check(),
      ),
    collect: () =>
      call(
        () => null,
        () => collect(),
      ),
    acknowledge: (ids) =>
      call(
        () => acknowledgeShape(ids),
        async (copy) => {
          store.acknowledge(copy);
        },
      ),
  };
}

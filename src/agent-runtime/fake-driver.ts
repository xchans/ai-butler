// 가짜 구동기. 테스트에서 실행 도구를 대신한다. 다른 모듈의 테스트도 `index.ts`의 `fakeDriver`로 런타임을 연다.
//
// 세션마다 주 실행, 백그라운드 실행, 마지막 말, 움직인 시각, 오류, 없어짐을 메모리에 두고, 테스트가 그것을 일으킨다.
// 보고는 실제 보고 도구와 같은 길로 그 세션의 제출함에 쓴다(보고 도구의 인자 검사와 제출함의 쓰기). 연결 결과와 멈춤 요청에
// 따를지를 정할 수 있고, 받은 세션 인자, 전해진 지시, 권한 요청의 답, 멈춤 요청, 지우기를 볼 수 있다.
//
// 가짜 구동기는 런타임이 잘못 부른 것을 숨기지 않는다. 실행 중인 세션이나 없는 세션에 지시가 오면 `RuntimeError`가
// 아닌 오류를 던진다.
import type {
  DeliverInput,
  Driver,
  DriverHooks,
  DriverState,
  LaunchInput,
  LaunchResult,
  PermissionDecision,
  PermissionRequest,
  SupportedExecution,
  SupportRow,
} from "./driver.ts";
import { RuntimeError } from "./errors.ts";
import { acceptReport } from "./inbox.ts";
import { CLAUDE_AGENT, CLAUDE_MODELS } from "./paseo/options.ts";
import { SUPPORT_TABLE } from "./paseo/support-table.ts";
import { answerOf, parseReportArguments } from "./report-tool.ts";
import type { Instruction } from "./types.ts";

/**
 * 실행 도구에 닿는 결과. `ok`는 정상, `unreachable`은 닿지 못함(아무 일도 일어나지 않음), `lost_response`는 닿아서 일은
 * 했는데 응답을 잃음(`unknown_outcome`), `lost_request`는 닿았는지 모른 채 끊겼는데 실제로는 닿지 않음(`unknown_outcome`,
 * 아무 일도 일어나지 않음), `version_mismatch`는 버전이 다름(아무 일도 일어나지 않음)이다.
 */
export type FakeConnection =
  | "ok"
  | "unreachable"
  | "lost_response"
  | "lost_request"
  | "version_mismatch";

/** 멈춤 요청에 따를지. `obey`면 주 실행과 백그라운드 실행이 멎고, `ignore`면 요청만 받고 그대로 돈다. */
export type FakeStopBehavior = "obey" | "ignore";

export type FakeDriverOptions = {
  /** 지원 표. 없으면 Paseo 구동기의 지원 표와 같은 줄이다 */
  readonly supportTable?: readonly SupportRow[];
  /** 보호하는 개인 설정 폴더. 없으면 없다 */
  readonly personalDirs?: readonly string[];
  /** 다루는 실행 설정. 없으면 Paseo 구동기와 같다 */
  readonly executions?: readonly SupportedExecution[];
  /** 움직인 시각과 보고를 받은 시각을 재는 시계 */
  readonly clock?: () => Date;
  readonly connection?: FakeConnection;
  readonly stopBehavior?: FakeStopBehavior;
};

/** 구동기의 메서드 하나를 부른 기록. 닿지 못한 것도 남는다. */
export type FakeCall = {
  readonly method:
    | "launch"
    | "deliver"
    | "requestStop"
    | "remove"
    | "readState"
    | "find"
    | "delivered"
    | "check";
  /** 그 호출이 가리킨 배정. 가짜 구동기가 모르는 세션이면 null */
  readonly assignmentId: string | null;
  readonly connection: FakeConnection;
};

/** 전해진 지시 하나. `deliver`로 받은 것이다(처음 지시는 `launches`에 있다). */
export type FakeDelivery = {
  readonly assignmentId: string;
  readonly sessionRef: string;
  readonly instructionId: string;
  readonly text: string;
};

/** 권한 요청과 런타임의 답 */
export type FakePermissionAnswer = {
  readonly assignmentId: string;
  readonly request: PermissionRequest;
  readonly decision: PermissionDecision;
};

/** 보고 도구가 팀원에게 준 답 */
export type FakeReportAnswer = { readonly accepted: boolean; readonly text: string };

/** 가짜 구동기가 아는 한 세션의 모습 */
export type FakeSessionView = {
  readonly assignmentId: string;
  readonly sessionRef: string;
  readonly mainRunning: boolean;
  readonly background: readonly string[];
  readonly lastMessage: string | null;
  readonly lastActivityAt: string;
  readonly error: string | null;
  /** 실행 도구에서 없어졌는지(지워졌거나 사라졌다) */
  readonly gone: boolean;
  /** 세션이 받은 지시. 처음 지시부터 차례대로다 */
  readonly instructions: readonly Instruction[];
};

export type FakeDriver = Driver & {
  /** 연결 결과를 바꾼다. 그 뒤의 호출부터 적용한다 */
  setConnection(connection: FakeConnection): void;
  /** 멈춤 요청에 따를지를 바꾼다 */
  setStopBehavior(behavior: FakeStopBehavior): void;
  /**
   * 팀원이 보고 도구를 부른 것처럼 한다. 인자는 보고 도구가 받는 그대로(kind, content, artifacts)이고, 그 세션의
   * 제출함에 보고 도구와 같은 검사와 쓰기를 거친다. 보고 도구가 팀원에게 준 답을 돌려준다.
   */
  report(assignmentId: string, args: unknown): Promise<FakeReportAnswer>;
  /** 주 실행을 마친다 */
  finishMain(assignmentId: string): void;
  /** 백그라운드 실행을 띄운다 */
  startBackground(assignmentId: string, backgroundId: string): void;
  /** 백그라운드 실행을 마친다 */
  finishBackground(assignmentId: string, backgroundId: string): void;
  /** 팀원이 말한 것처럼 한다. 마지막 말과 움직인 시각이 바뀐다 */
  say(assignmentId: string, text: string): void;
  /** 팀원이 도구를 쓴 것처럼 한다. 움직인 시각이 바뀐다 */
  useTool(assignmentId: string, toolName: string): void;
  /** 세션을 오류로 끝낸다. 주 실행과 백그라운드 실행이 멎는다 */
  failWith(assignmentId: string, error: string): void;
  /** 실행 도구에서 세션이 없어진 것처럼 한다 */
  vanish(assignmentId: string): void;
  /** 실행 도구가 권한을 묻는다. 붙은 런타임의 답을 돌려준다 */
  askPermission(assignmentId: string, request: PermissionRequest): Promise<PermissionDecision>;
  /** 실행 도구에 닿은 세션 띄우기의 인자. 받은 그대로이고 차례대로다 */
  readonly launches: readonly LaunchInput[];
  /** 실행 도구에 닿은 지시 전하기 가운데 세션이 받은 것 */
  readonly deliveries: readonly FakeDelivery[];
  readonly permissionAnswers: readonly FakePermissionAnswer[];
  /** 실행 도구에 닿은 멈춤 요청의 배정 */
  readonly stopRequests: readonly string[];
  /** 실행 도구에 닿은 지우기의 배정 */
  readonly removals: readonly string[];
  /** 모든 호출의 기록. 닿지 못한 것도 있다 */
  readonly calls: readonly FakeCall[];
  /** 배정의 세션. 띄운 적이 없으면 undefined */
  session(assignmentId: string): FakeSessionView | undefined;
};

type FakeSession = {
  readonly assignmentId: string;
  readonly sessionRef: string;
  readonly inbox: string;
  mainRunning: boolean;
  readonly background: Set<string>;
  lastMessage: string | null;
  lastActivityAt: string;
  error: string | null;
  gone: boolean;
  readonly instructions: Instruction[];
};

/** Paseo 구동기와 같은 실행 설정. 첫 버전의 에이전트는 Claude Code다. */
function claudeExecutions(): SupportedExecution[] {
  return Object.entries(CLAUDE_MODELS).map(([model, efforts]) => ({
    agent: CLAUDE_AGENT,
    model,
    efforts: [...efforts],
  }));
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** 가짜 구동기를 만든다. */
export function fakeDriver(options: FakeDriverOptions = {}): FakeDriver {
  const clock = options.clock ?? (() => new Date());
  let connection: FakeConnection = options.connection ?? "ok";
  let stopBehavior: FakeStopBehavior = options.stopBehavior ?? "obey";
  let hooks: DriverHooks | null = null;
  let made = 0;
  const byAssignment = new Map<string, FakeSession>();
  const byRef = new Map<string, FakeSession>();
  const launches: LaunchInput[] = [];
  const deliveries: FakeDelivery[] = [];
  const permissionAnswers: FakePermissionAnswer[] = [];
  const stopRequests: string[] = [];
  const removals: string[] = [];
  const calls: FakeCall[] = [];

  /**
   * 호출 하나를 연결 결과에 따라 처리한다. 닿지 못하거나 버전이 다르면 아무 일도 하지 않고 던진다. 응답을 잃으면 일은
   * 한 뒤에 `unknown_outcome`을 던진다.
   */
  async function reach<T>(
    method: FakeCall["method"],
    assignmentId: string | null,
    effect: () => T,
  ): Promise<T> {
    const now = connection;
    calls.push({ method, assignmentId, connection: now });
    if (now === "unreachable") {
      throw new RuntimeError("unreachable", "가짜 실행 도구에 닿지 못했다");
    }
    if (now === "version_mismatch") {
      throw new RuntimeError("version_mismatch", "가짜 실행 도구의 버전이 정해 둔 것과 다르다");
    }
    if (now === "lost_request") {
      throw new RuntimeError(
        "unknown_outcome",
        "가짜 실행 도구에 닿았는지 모른 채 끊겼다(닿지 않았다)",
      );
    }
    const result = effect();
    if (now === "lost_response") {
      throw new RuntimeError("unknown_outcome", "가짜 실행 도구에 닿은 뒤 응답을 잃었다");
    }
    return result;
  }

  function known(assignmentId: string): FakeSession {
    const session = byAssignment.get(assignmentId);
    if (session === undefined) {
      throw new Error(`가짜 구동기가 띄운 적 없는 배정이다: ${assignmentId}`);
    }
    return session;
  }

  function touch(session: FakeSession): void {
    session.lastActivityAt = clock().toISOString();
  }

  const driver: FakeDriver = {
    supportTable: copy(
      options.supportTable ??
        SUPPORT_TABLE.map(({ commands, network, tools, folders }) => ({
          commands,
          network,
          tools,
          folders,
        })),
    ),
    personalDirs: [...(options.personalDirs ?? [])],
    executions: copy(options.executions ?? claudeExecutions()),

    attach(next: DriverHooks): () => void {
      if (hooks !== null) {
        throw new Error("가짜 구동기에는 이미 받는 쪽이 붙어 있다");
      }
      hooks = next;
      return () => {
        if (hooks === next) {
          hooks = null;
        }
      };
    },

    launch(input: LaunchInput): Promise<LaunchResult> {
      return reach("launch", input.assignmentId, () => {
        launches.push(copy(input));
        const existing = byAssignment.get(input.assignmentId);
        if (existing !== undefined && !existing.gone) {
          return { sessionRef: existing.sessionRef };
        }
        made += 1;
        const session: FakeSession = {
          assignmentId: input.assignmentId,
          sessionRef: `fake-session-${made}`,
          inbox: input.inbox,
          mainRunning: true,
          background: new Set(),
          lastMessage: null,
          lastActivityAt: clock().toISOString(),
          error: null,
          gone: false,
          instructions: [{ id: input.instruction.id, text: input.instruction.text }],
        };
        byAssignment.set(input.assignmentId, session);
        byRef.set(session.sessionRef, session);
        return { sessionRef: session.sessionRef };
      });
    },

    deliver(input: DeliverInput): Promise<void> {
      const session = byRef.get(input.sessionRef);
      return reach("deliver", session?.assignmentId ?? null, () => {
        if (session === undefined || session.gone) {
          throw new Error(`가짜 실행 도구에 없는 세션에 지시가 왔다: ${input.sessionRef}`);
        }
        if (session.instructions.some((item) => item.id === input.instructionId)) {
          return;
        }
        if (session.error !== null) {
          throw new Error(`오류로 끝난 세션에 지시가 왔다: ${session.assignmentId}`);
        }
        if (session.mainRunning || session.background.size > 0) {
          throw new Error(`실행 중인 세션에 지시가 왔다: ${session.assignmentId}`);
        }
        session.instructions.push({ id: input.instructionId, text: input.text });
        session.mainRunning = true;
        deliveries.push({
          assignmentId: session.assignmentId,
          sessionRef: session.sessionRef,
          instructionId: input.instructionId,
          text: input.text,
        });
      });
    },

    requestStop(sessionRef: string): Promise<void> {
      const session = byRef.get(sessionRef);
      return reach("requestStop", session?.assignmentId ?? null, () => {
        if (session === undefined) {
          return;
        }
        stopRequests.push(session.assignmentId);
        if (stopBehavior === "obey") {
          session.mainRunning = false;
          session.background.clear();
        }
      });
    },

    remove(sessionRef: string): Promise<void> {
      const session = byRef.get(sessionRef);
      return reach("remove", session?.assignmentId ?? null, () => {
        if (session === undefined) {
          return;
        }
        removals.push(session.assignmentId);
        session.gone = true;
        session.mainRunning = false;
        session.background.clear();
      });
    },

    readState(sessionRef: string): Promise<DriverState> {
      const session = byRef.get(sessionRef);
      return reach("readState", session?.assignmentId ?? null, (): DriverState => {
        if (session === undefined || session.gone) {
          return { exists: false };
        }
        return {
          exists: true,
          mainStopped: !session.mainRunning,
          backgroundStopped: session.background.size === 0,
          lastMessage: session.lastMessage,
          lastActivityAt: session.lastActivityAt,
          error: session.error,
        };
      });
    },

    find(assignmentId: string): Promise<string | null> {
      return reach("find", assignmentId, () => {
        const session = byAssignment.get(assignmentId);
        return session === undefined || session.gone ? null : session.sessionRef;
      });
    },

    delivered(sessionRef: string, instructionId: string): Promise<boolean> {
      const session = byRef.get(sessionRef);
      return reach("delivered", session?.assignmentId ?? null, () => {
        if (session === undefined || session.gone) {
          return false;
        }
        return session.instructions.some((item) => item.id === instructionId);
      });
    },

    check(): Promise<void> {
      return reach("check", null, () => undefined);
    },

    setConnection(next: FakeConnection): void {
      connection = next;
    },

    setStopBehavior(next: FakeStopBehavior): void {
      stopBehavior = next;
    },

    async report(assignmentId: string, args: unknown): Promise<FakeReportAnswer> {
      const session = known(assignmentId);
      touch(session);
      const parsed = parseReportArguments(args);
      if (!parsed.ok) {
        return { accepted: false, text: parsed.reason };
      }
      const result = await acceptReport(session.inbox, parsed.input, clock);
      return { accepted: result.accepted, text: answerOf(result, parsed.input.kind).text };
    },

    finishMain(assignmentId: string): void {
      known(assignmentId).mainRunning = false;
    },

    startBackground(assignmentId: string, backgroundId: string): void {
      const session = known(assignmentId);
      session.background.add(backgroundId);
      touch(session);
    },

    finishBackground(assignmentId: string, backgroundId: string): void {
      known(assignmentId).background.delete(backgroundId);
    },

    say(assignmentId: string, text: string): void {
      const session = known(assignmentId);
      session.lastMessage = text;
      touch(session);
    },

    useTool(assignmentId: string, _toolName: string): void {
      touch(known(assignmentId));
    },

    failWith(assignmentId: string, error: string): void {
      const session = known(assignmentId);
      session.error = error;
      session.mainRunning = false;
      session.background.clear();
    },

    vanish(assignmentId: string): void {
      const session = known(assignmentId);
      session.gone = true;
      session.mainRunning = false;
      session.background.clear();
    },

    async askPermission(
      assignmentId: string,
      request: PermissionRequest,
    ): Promise<PermissionDecision> {
      const session = known(assignmentId);
      touch(session);
      if (hooks === null) {
        throw new Error("가짜 구동기에 권한 요청을 받을 쪽이 붙어 있지 않다");
      }
      const decision = await hooks.permission({
        assignmentId,
        sessionRef: session.sessionRef,
        request: copy(request),
      });
      permissionAnswers.push({ assignmentId, request: copy(request), decision: copy(decision) });
      return decision;
    },

    get launches() {
      return launches.map(copy);
    },
    get deliveries() {
      return deliveries.map(copy);
    },
    get permissionAnswers() {
      return permissionAnswers.map(copy);
    },
    get stopRequests() {
      return [...stopRequests];
    },
    get removals() {
      return [...removals];
    },
    get calls() {
      return calls.map(copy);
    },

    session(assignmentId: string): FakeSessionView | undefined {
      const session = byAssignment.get(assignmentId);
      if (session === undefined) {
        return undefined;
      }
      return {
        assignmentId: session.assignmentId,
        sessionRef: session.sessionRef,
        mainRunning: session.mainRunning,
        background: [...session.background],
        lastMessage: session.lastMessage,
        lastActivityAt: session.lastActivityAt,
        error: session.error,
        gone: session.gone,
        instructions: session.instructions.map(copy),
      };
    },
  };
  return driver;
}

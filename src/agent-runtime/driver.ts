// 구동기 인터페이스. 구동기는 실행 도구 하나를 계약에 맞춘다. 보관, 식별자, 같은 호출을 한 번만 처리하는 일, 보호하는
// 폴더와 작업 폴더의 검사는 런타임이 하고, 구동기는 아래의 일만 한다.
//
// 1단계에서 정한 Paseo 호출(paseo/calls.ts)과 작업 7에서 실제 Paseo로 확인한 기능에 맞춘 모양이다.
//   launch        ← createAgent. 배정의 식별자를 꼬리표로 달고 처음 지시를 지시의 식별자와 함께 보낸다
//   deliver       ← sendInstruction. 지시의 식별자를 타임라인에 남긴다
//   requestStop   ← `paseo stop` 명령(공개 SDK에 주 턴을 멈추는 함수가 없다)
//   remove        ← deleteAgent. 이미 없는 것을 지우는 것은 성공이다
//   readState     ← readAgentState. 데몬에 없으면 세션이 없음이다
//   find          ← agents.list(배정의 꼬리표). 띄웠는지 확정되지 않은 배정을 `end`가 확정할 때 쓴다
//   delivered     ← 타임라인에서 지시의 식별자를 찾기. 전해졌는지 확정되지 않은 지시를 `end`가 확정할 때 쓴다
//   check         ← 연결을 맺고 읽기 하나. 닿는지와 버전이 맞는지를 본다
//   attach        ← 실행 도구의 권한 요청을 런타임에 넘기고 그 답을 respondToPermission으로 돌려준다
// 응답을 잃은 뒤 같은 호출을 다시 받았을 때 같은 일을 두 번 하지 않는 것은 작업 7에서 확인한 기능(배정의 꼬리표로
// 에이전트를 찾기, 타임라인에서 지시의 식별자를 찾기)으로 구동기가 한다. 그래서 launch와 deliver의 계약에 적었다.
import type { PermissionDecision } from "./paseo/calls.ts";
import type { PermissionRequest } from "./paseo/permission.ts";
import type { FilledConnection, SupportRow } from "./scope.ts";
import type { Execution, Instruction, Scope, Teammate } from "./types.ts";

export type { PermissionDecision, PermissionRequest, SupportRow };

/** 구동기가 다루는 실행 설정 하나. 에이전트와 모델, 그 모델에서 다루는 effort다. */
export type SupportedExecution = {
  readonly agent: string;
  readonly model: string;
  readonly efforts: readonly string[];
};

/** 세션을 띄울 때 구동기에 넘기는 것. 런타임이 검사를 마친 값이다. */
export type LaunchInput = {
  readonly assignmentId: string;
  readonly teammate: Teammate;
  /** 처음 지시. 세션을 띄우면서 보낸다 */
  readonly instruction: Instruction;
  /** 작업 폴더의 실제 경로 */
  readonly workspace: string;
  /** 정규 형태의 범위. 연결 설정의 환경 변수 참조는 그대로다 */
  readonly scope: Scope;
  /**
   * 범위의 도구와 같은 차례의, 환경에서 값을 채운 연결 설정. 세션을 띄우는 데만 쓰고 저장하지 않는다. 구동기는 이것을
   * 실행 도구에 넘기기만 하고 꼬리표, 로그, 오류의 글에 남기지 않는다.
   */
  readonly tools: readonly { readonly name: string; readonly connection: FilledConnection }[];
  readonly execution: Execution;
  /** 이 세션의 제출함 폴더. 보고 도구에 이 폴더를 넘긴다 */
  readonly inbox: string;
  /** `AI_BUTLER_HOME`의 실제 경로 */
  readonly home: string;
};

/** 띄운 세션. `sessionRef`는 실행 도구가 붙인 식별자이고 런타임이 보관해 뒤의 호출에 넘긴다. */
export type LaunchResult = { readonly sessionRef: string };

export type DeliverInput = {
  readonly sessionRef: string;
  readonly instructionId: string;
  readonly text: string;
};

/**
 * 실행 도구에서 읽은 세션의 상태. 판단을 더하지 않은 그대로다. 실행 도구에 세션이 없으면 `exists`가 false다.
 */
export type DriverState =
  | { readonly exists: false }
  | {
      readonly exists: true;
      /** 주 실행이 멎었는지 */
      readonly mainStopped: boolean;
      /** 그 세션이 띄운 백그라운드 실행이 모두 멎었는지 */
      readonly backgroundStopped: boolean;
      /** 팀원의 마지막 말. 말한 것이 없으면 null */
      readonly lastMessage: string | null;
      /** 팀원이 말하거나 도구를 쓴 가장 나중 시각. UTC ISO 8601 */
      readonly lastActivityAt: string;
      /** 세션이 오류로 끝났으면 그 오류의 내용. 아니면 null */
      readonly error: string | null;
    };

/** 실행 도구가 물은 권한 요청. 구동기가 런타임에 넘긴다. */
export type DriverPermissionRequest = {
  readonly assignmentId: string;
  readonly sessionRef: string;
  readonly request: PermissionRequest;
};

/** 런타임이 구동기에 붙이는 받는 쪽. */
export type DriverHooks = {
  /** 권한 요청에 답한다. 구동기는 이 답을 실행 도구에 돌려준다 */
  permission(request: DriverPermissionRequest): Promise<PermissionDecision>;
};

/**
 * 구동기. 메서드는 실행 도구에 닿지 못하면 `unreachable`, 닿은 뒤 응답을 잃으면 `unknown_outcome`, 실행 도구의 버전이
 * 정해 둔 것과 다르면 `version_mismatch`를 코드로 하는 `RuntimeError`를 던진다.
 */
export type Driver = {
  /** 지원 표. 실제 실행 도구로 확인한 범위의 조합이다 */
  readonly supportTable: readonly SupportRow[];
  /** 보호하는 개인 설정 폴더. 범위의 폴더가 여기에 닿으면 런타임이 세션을 띄우지 않는다 */
  readonly personalDirs: readonly string[];
  /** 다루는 실행 설정 */
  readonly executions: readonly SupportedExecution[];
  /** 권한 요청을 넘길 받는 쪽을 붙인다. 돌려준 함수를 부르면 뗀다 */
  attach(hooks: DriverHooks): () => void;
  /**
   * 세션을 띄우고 처음 지시를 보낸다. 같은 배정으로 다시 불리면(응답을 잃은 뒤의 재시도) 새로 띄우지 않고 있던 세션을
   * 돌려준다.
   */
  launch(input: LaunchInput): Promise<LaunchResult>;
  /** 쉬는 중인 세션에 지시를 전한다. 같은 지시의 식별자로 다시 불리면 이미 전해진 것은 다시 전하지 않는다. */
  deliver(input: DeliverInput): Promise<void>;
  /** 하던 턴을 멈춰 달라고 요청한다. 멎었는지는 `readState`로 따로 확인한다 */
  requestStop(sessionRef: string): Promise<void>;
  /** 세션을 지운다. 이미 없는 세션을 지우는 것은 성공이다 */
  remove(sessionRef: string): Promise<void>;
  /** 세션의 상태를 읽는다 */
  readState(sessionRef: string): Promise<DriverState>;
  /** 실행 도구에서 그 배정의 세션을 찾는다. 없으면 null이다. 아무것도 바꾸지 않는다 */
  find(assignmentId: string): Promise<string | null>;
  /**
   * 그 지시가 세션에 전해졌는지 실행 도구에서 읽는다. 세션이 없으면 false다. 끝까지 읽지 못해 가리지 못하면
   * `unreachable`이다. 아무것도 바꾸지 않는다
   */
  delivered(sessionRef: string, instructionId: string): Promise<boolean>;
  /** 실행 도구에 닿는지와 버전이 맞는지 본다. 닿으면 돌아오고, 아니면 `unreachable`이나 `version_mismatch`를 던진다 */
  check(): Promise<void>;
};

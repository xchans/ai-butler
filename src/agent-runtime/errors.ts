/**
 * 거부와 실패를 가르는 코드. 스펙(docs/spec/SPEC-agent-runtime.md)의 "오류" 표와 같아야 하고, 테스트가 표와 견준다.
 * 코드를 더하거나 지울 때는 스펙의 표를 먼저 고친다.
 */
export const RUNTIME_ERROR_CODES = [
  /** 범위가 지원 표의 어느 줄에도 맞지 않는다. 어느 항목인지 `target`에 있다 */
  "unsupported_scope",
  /** 범위의 폴더가 보호하는 폴더에 닿는다. 어느 폴더인지 `target`에 있다 */
  "protected_path",
  /** 작업 폴더가 없거나, 정해진 자리가 아니거나, 끝내지 않은 다른 세션이 쓰고 있다 */
  "invalid_workspace",
  /** 실행 설정의 에이전트, 모델, effort를 구동기가 다루지 않는다 */
  "unsupported_execution",
  /** 연결 설정이 가리키는 환경 변수가 없다. 어느 이름인지 `target`에 있다 */
  "missing_env",
  /** 같은 식별자인데 내용이 다르다 */
  "conflict",
  /** 실행 중이거나 받았다고 알리지 않은 질문·결과가 있는 세션에 아직 전해지지 않은 지시를 보냈다 */
  "busy",
  /** 끝냈거나 실패했거나 잃어버린 세션, 또는 세션을 띄운 적이 없는 배정에 `send`나 `stop`을 불렀다 */
  "session_closed",
  /** 턴이 끝난 것을 정해 둔 시간 안에 확인하지 못했다 */
  "stop_timeout",
  /** 실행 도구에 연결하지 못했다 */
  "unreachable",
  /** 실행 도구에 닿았는지 알 수 없이 끊겼다 */
  "unknown_outcome",
  /** 실행 도구의 버전이 정해 둔 것과 다르다. 연결하지 않는다 */
  "version_mismatch",
  /** 넘긴 값의 모양이 계약과 다르거나, 내놓은 적 없는 식별자를 알렸다 */
  "invalid_argument",
] as const;

export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];

/** 계약을 어긴 호출과 실행 도구의 실패에 던지는 오류. 코드로 가르고, 글은 사람이 읽는 설명이다. */
export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  /**
   * 거부의 대상. `unsupported_scope`이면 맞지 않는 항목, `protected_path`이면 닿은 폴더, `missing_env`이면
   * 환경 변수의 이름이다. 대상이 없는 오류에는 없다(null). 자격 증명의 값은 여기에도 글에도 넣지 않는다.
   */
  readonly target: string | null;

  constructor(code: RuntimeErrorCode, message: string, target: string | null = null) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
    this.target = target;
  }
}

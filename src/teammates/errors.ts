/** 명부가 거부한 까닭. */
export type RosterErrorCode =
  /** 주체를 밝히지 않았거나 모양이 틀렸다 */
  | "invalid_actor"
  /** 이번 조각에서 비서의 쓰기는 모두 거부한다(스펙보다 좁다) */
  | "assistant_write_rejected"
  /** 인자의 모양이 틀렸다 */
  | "invalid_argument"
  /** 가리킨 허용 항목, 팀원, 지침, 부여가 없다 */
  | "not_found"
  /** 이름이 같은 팀원이나 허용 항목이 이미 있다 */
  | "duplicate_name"
  /** 승인이 필요한 항목이나 밖으로 쓰는 항목이라 부여할 수 없다. 대상은 그 항목이다 */
  | "approval_required"
  /** 네트워크를 열거나 추가 도구를 담은 항목인데 밖으로 쓰는 것인지 밝히지 않았다 */
  | "outward_undeclared"
  /** 비밀 값을 받는 자리에 환경 변수를 가리키는 모양이 아닌 값이 있다 */
  | "secret_literal"
  /** 이름이 같은 추가 도구의 연결 설정이 달라 합칠 수 없다 */
  | "incompatible_tools"
  /** 닫은 명부다 */
  | "roster_closed"
  /** 이 프로그램이 아는 것보다 높은 스키마 버전의 파일이다 */
  | "schema_version_too_new"
  /** 파일의 스키마 버전이 올바르지 않다 */
  | "schema_version_invalid";

/** 명부의 계약을 어긴 쓰기나 조회. 거부한 쓰기는 아무것도 바꾸지 않았다. */
export class RosterError extends Error {
  readonly code: RosterErrorCode;
  /** 거부의 대상. 승인이 필요한 항목, 맞지 않는 도구의 이름 등이다. 없으면 null */
  readonly target: string | null;

  constructor(code: RosterErrorCode, message: string, target: string | null = null) {
    super(message);
    this.name = "RosterError";
    this.code = code;
    this.target = target;
  }
}

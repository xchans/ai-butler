// teammates의 공개 타입. 이름은 스펙(docs/spec/SPEC-teammates.md)의 "용어 대응" 표를 따른다.
// 권한 범위의 모양은 agent-runtime의 권한 범위와 같다. 명부는 다른 모듈에 기대지 않으므로(capability map) 여기에 둔다.

/** 현재 시각. 테스트에서 고정할 수 있게 열 때 주입한다. */
export type Clock = () => Date;

/** 새 식별자. 테스트에서 고정할 수 있게 열 때 주입한다. */
export type NewId = () => string;

/** 사용자가 쓰는 창구. 원장과 같다. `command`는 사용자가 진입점의 명령을 직접 부른 쓰기다. */
export type UserSurface = "web" | "skill" | "command";

/** 쓰기의 주체. 원장과 같은 모양이다. */
export type Actor =
  | { readonly kind: "user"; readonly via: UserSurface }
  | { readonly kind: "assistant"; readonly module: string };

/** 연결 설정에서 값이 들어갈 자리. 값을 적지 않고 환경 변수의 이름을 가리킨다. */
export type EnvRef = { readonly env: string };

/** 추가 도구 하나의 연결 설정. 비밀 값을 받는 자리(환경 변수, 헤더, 인자)는 `EnvRef`만 받는다. */
export type ToolConnection =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args?: readonly EnvRef[];
      readonly env?: { readonly [name: string]: EnvRef };
    }
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers?: { readonly [name: string]: EnvRef };
    };

export type PermitTool = { readonly name: string; readonly connection: ToolConnection };

/** 명령 실행. agent-runtime의 권한 범위와 같다 */
export type Commands = "none" | "sandboxed";

/** 네트워크. 없음, 허용할 도메인의 목록, 모두다 */
export type Network = "none" | "any" | readonly string[];

/**
 * 권한 범위. agent-runtime의 권한 범위와 같은 다섯 항목이다. 허용 항목의 내용과 합치기의 결과가 이 모양이다.
 * 작업 폴더를 읽고 쓰는 것은 바탕이어서 여기에 적지 않는다.
 */
export type Scope = {
  readonly read: readonly string[];
  readonly write: readonly string[];
  readonly commands: Commands;
  readonly network: Network;
  readonly tools: readonly PermitTool[];
};

/** 허용 항목의 내용을 받는 모양. 적지 않은 항목은 열지 않는 것이다. */
export type PermitContentInput = {
  readonly read?: readonly string[];
  readonly write?: readonly string[];
  readonly commands?: Commands;
  readonly network?: Network;
  readonly tools?: readonly PermitTool[];
};

/** 승인 조건. 승인 없이 쓸 수 있음, 작업마다 사용자의 승인이 있어야 함 */
export type Approval = "none" | "each_use";

/** 실행 설정. agent-runtime에 그대로 넘긴다 */
export type Execution = {
  readonly agent: string;
  readonly model: string;
  readonly effort: string;
};

/** 지침이 어디서 왔는지 */
export type GuidelineOrigin = "initial" | "user" | "correction";

export type PermitView = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly content: Scope;
  readonly version: number;
  readonly approval: Approval;
  /** 밖으로 쓰는 것인지. 밝히지 않았으면(네트워크도 추가 도구도 없는 항목) null이다 */
  readonly outward: boolean | null;
  /** 이 항목을 부여받은 팀원의 식별자. 만든 차례대로다 */
  readonly grantees: readonly string[];
};

export type GrantView = {
  readonly grantId: string;
  readonly permitId: string;
  readonly permitName: string;
};

export type TeammateSummary = {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly execution: Execution;
  readonly retired: boolean;
  readonly grants: readonly GrantView[];
};

export type GuidelineView = {
  readonly id: string;
  readonly text: string;
  readonly origin: GuidelineOrigin;
  /** 정정에서 온 지침이면 어느 정정인지. 아니면 null */
  readonly correction: string | null;
  readonly addedAt: string;
  readonly retiredAt: string | null;
};

export type TeammateView = TeammateSummary & {
  /** 지금의 지침. 더한 차례대로다 */
  readonly guidelines: readonly GuidelineView[];
  /** 거둔 지침. 더한 차례대로다 */
  readonly retiredGuidelines: readonly GuidelineView[];
};

/** 권한 조회의 한 줄. 부여된 허용 항목이다 */
export type PermissionView = {
  readonly grantId: string;
  readonly permitId: string;
  readonly name: string;
  readonly version: number;
  readonly content: Scope;
};

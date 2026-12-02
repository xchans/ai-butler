// agent-runtime의 공개 타입. 이름은 스펙(docs/spec/SPEC-agent-runtime.md)의 "용어 대응" 표를 따른다.

/** 연결 설정에서 값이 들어갈 자리. 값을 적지 않고 런타임의 환경 변수 이름을 가리킨다. */
export type EnvRef = { readonly env: string };

/** 연결 설정의 값. 자격 증명은 글자 그대로 적지 않고 `EnvRef`로 가리킨다. */
export type ConnectionValue = string | EnvRef;

/** 추가 도구 하나의 연결 설정. MCP 서버다. */
export type ToolConnection =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: { readonly [name: string]: ConnectionValue };
    }
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers?: { readonly [name: string]: ConnectionValue };
    };

/** 범위에 적은 추가 도구. 이름과 연결 설정이다. */
export type ScopeTool = { readonly name: string; readonly connection: ToolConnection };

/** 명령 실행. 실행하지 않음, 또는 읽고 쓸 수 있는 폴더 밖에 닿지 못하는 샌드박스 안의 명령이다. */
export type ScopeCommands = "none" | "sandboxed";

/** 네트워크. 없음, 허용할 도메인의 목록, 모두다. */
export type ScopeNetwork = "none" | "any" | readonly string[];

/**
 * 권한 범위(`scope`). 세션이 작업 폴더 밖에서 더 읽고 쓰고 실행할 수 있는 한계다. 작업 폴더를 읽고 쓰는 것은
 * 범위와 무관하게 언제나 된다. 다섯 항목이 모두 비어 있으면 작업 폴더밖에 쓰지 못한다.
 */
export type Scope = {
  /** 더 읽을 수 있는 폴더 */
  readonly read: readonly string[];
  /** 더 쓸 수 있는 폴더 */
  readonly write: readonly string[];
  readonly commands: ScopeCommands;
  readonly network: ScopeNetwork;
  readonly tools: readonly ScopeTool[];
};

/** 실행 설정(`execution`). 어느 에이전트를 어느 모델과 effort로 돌릴지다. */
export type Execution = {
  readonly agent: string;
  readonly model: string;
  readonly effort: string;
};

/** 보고의 종류. 진행, 질문, 결과다. */
export type ReportKind = "progress" | "question" | "result";

/** 보고 근거(`artifact`). 팀원이 보고에 붙인 자료다. 글은 팀원이 넘긴 그대로다. */
export type Artifact = {
  readonly title: string;
  readonly content: string;
  /** 어디서 확인했는지 */
  readonly source: string;
};

/** 보고(`report`). 팀원이 보고 도구로 보낸 것이다. */
export type Report = {
  /** 런타임이 붙인 식별자. 신호의 식별자와 겹치지 않는다 */
  readonly id: string;
  readonly assignmentId: string;
  readonly kind: ReportKind;
  readonly content: string;
  readonly artifacts: readonly Artifact[];
  /** 보고 도구가 받은 때. UTC ISO 8601 */
  readonly receivedAt: string;
};

/** 신호의 종류. 스펙의 "신호" 표와 같다. */
export type SignalKind = "no_report" | "scope_denied" | "failed" | "lost";

/** 신호(`signal`). 팀원이 보낸 것이 아니라 런타임이 세션에서 본 일이다. */
export type Signal = {
  /** 런타임이 붙인 식별자. 보고의 식별자와 겹치지 않는다 */
  readonly id: string;
  readonly assignmentId: string;
  readonly kind: SignalKind;
  /** 신호가 생긴 때. UTC ISO 8601 */
  readonly at: string;
  /**
   * 신호에 딸린 글. `no_report`는 팀원의 마지막 말, `scope_denied`는 하려던 일, `failed`는 오류의 내용이다.
   * `lost`에는 없다(null).
   */
  readonly detail: string | null;
};

/** 팀원. 식별자는 부르는 쪽이 준다. 이름과 지침은 세션을 처음 띄울 때 받은 것을 쓴다. */
export type Teammate = {
  readonly id: string;
  readonly name: string;
  /** 팀원의 지침. 구동기가 시스템 프롬프트로 넘긴다 */
  readonly instructions: string;
};

/** 지시(`instruction`). 세션에 보내는 글이다. 식별자는 부르는 쪽이 준다. */
export type Instruction = { readonly id: string; readonly text: string };

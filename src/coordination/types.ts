// coordination의 공개 타입. 이름은 스펙(docs/spec/SPEC-coordination.md)을 따른다.
import type { Runtime } from "../agent-runtime/index.ts";
import type { Ledger, Party } from "../request-ledger/index.ts";
import type { Roster } from "../teammates/index.ts";

/** 실행 설정. agent-runtime과 teammates의 것과 같은 모양이다 */
export type Execution = { readonly agent: string; readonly model: string; readonly effort: string };

/** 판단 함수에 넘기는, 팀원 하나와 그 팀원에게 넘길 수 있는 허용 항목들 */
export type TeammateOption = {
  readonly teammateId: string;
  readonly name: string;
  readonly role: string;
  /** 부여된 허용 항목. 식별자, 이름, 지금의 판본이다 */
  readonly permits: readonly {
    readonly permitId: string;
    readonly name: string;
    readonly version: number;
  }[];
};

/** 팀원 고르기에 넘기는 것 */
export type PickTeammateInput = {
  readonly requestId: string;
  readonly requestTitle: string | null;
  readonly taskId: string;
  readonly work: string;
  /** 그 작업이 따르는 맡긴 범위의 내용 */
  readonly delegationContent: string;
  readonly teammates: readonly TeammateOption[];
  /** 비서가 부여할 수 있는 허용 항목. 이번 조각에서는 비서가 명부에 쓰지 않으므로 늘 비어 있다 */
  readonly assignablePermits: readonly never[];
  /** 그 작업의 확인할 사항에 사용자가 앞서 한 답 */
  readonly answers: readonly { readonly openItemId: string; readonly answer: string | null }[];
  readonly guidance: readonly string[];
};

/** 이 작업에 넘길 허용 항목. 판단 함수가 본 판본을 함께 준다. 지금 판본과 다르면 넘기지 않는다 */
export type ChosenPermit = { readonly permitId: string; readonly version: number };

export type PickTeammateAnswer =
  | {
      readonly kind: "teammate";
      readonly teammateId: string;
      readonly permits: readonly ChosenPermit[];
    }
  | {
      /** 새 팀원. 이번 조각에서는 명부에 비서가 쓰지 않으므로 정할 수 없는 것과 같이 사용자에게 묻는다 */
      readonly kind: "new_teammate";
      readonly name: string;
      readonly role: string;
    }
  | { readonly kind: "undecidable"; readonly question: string };

/** 지시 쓰기에 넘기는 것 */
export type WriteInstructionInput = {
  readonly requestId: string;
  readonly requestTitle: string | null;
  readonly taskId: string;
  readonly work: string;
  readonly delegationContent: string;
  readonly teammateId: string;
  readonly guidance: readonly string[];
};

export type WriteInstructionAnswer = { readonly work: string; readonly expected: string };

/** 판단 함수. 이번 조각에서는 팀원 고르기와 지시 쓰기만 묻는다 */
export type Judge = {
  pickTeammate(input: PickTeammateInput): PickTeammateAnswer | Promise<PickTeammateAnswer>;
  writeInstruction(
    input: WriteInstructionInput,
  ): WriteInstructionAnswer | Promise<WriteInstructionAnswer>;
};

export type Settings = {
  /** 새 팀원에 쓸 기본 실행 설정. 꼭 준다 */
  readonly defaultExecution: Execution;
  /** 동시에 진행할 배정의 한도. 기본 4 */
  readonly limit?: number;
  /** 다시 맡기기를 멈추는 연달은 실패의 횟수. 기본 2 */
  readonly failureLimit?: number;
  /** 작업 폴더를 두는 곳. 기본은 `$AI_BUTLER_HOME/workspaces` */
  readonly workspaces?: string;
};

export type CoordinateInput = {
  readonly ledger: Ledger;
  readonly roster: Roster;
  readonly runtime: Runtime;
  readonly judge: Judge;
  /** 모든 물음에 적용할 지침 */
  readonly guidance?: readonly string[];
  readonly settings: Settings;
  readonly clock?: () => Date;
  readonly newId?: () => string;
};

/** 이번 바퀴에 새로 한 일의 수. 이미 있던 것을 원장이 돌려준 것은 세지 않는다 */
export type Done = {
  readonly reports: number;
  readonly instructions: number;
  readonly assignments: number;
  readonly closedAssignments: number;
  readonly openItems: number;
  readonly voidedOpenItems: number;
  readonly progress: number;
};

export type CoordinateResult = {
  readonly done: Done;
  /** 건너뛴 요청과 그 까닭 */
  readonly skipped: readonly { readonly requestId: string; readonly reason: string }[];
  /**
   * 실행 도구 전체가 닿지 않아 이번 바퀴에 하지 못한 일의 까닭. 연결하지 못함, 버전이 맞지 않음, 닿았는지 모름이다.
   * 없으면 비어 있다
   */
  readonly runtimeIssues: readonly string[];
};

export type { Party };

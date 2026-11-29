// 요청 하나를 조회한다. 요청의 값과 거기 딸린 것, 변경 이력을 함께 돌려준다.
// 쓰기를 더하는 작업이 자기가 더한 것을 여기에 함께 더한다.
import { type ArtifactView, type AssignmentView, assignmentView } from "./assignment.ts";
import { dbReader } from "./assignment-status.ts";
import { type Row, readChanges } from "./changes.ts";
import type { CheckVerdict } from "./check.ts";
import {
  type ClosedReason,
  type ConfirmationKind,
  type EndingReason,
  type FilledBy,
  neededConfirmations,
  remainingConfirmations,
  storedConfirmation,
} from "./confirmation.ts";
import { inReadTransaction, type LedgerDb } from "./db.ts";
import { type DirectionView, directionViews } from "./direction.ts";
import type { TaskDisplay, TaskStanding } from "./display.ts";
import { storedEnding } from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { FINISH_EVIDENCE_SQL, finishAction } from "./evidence.ts";
import { requiredText } from "./input.ts";
import type { LinkRole } from "./link.ts";
import type { AnswerKind, OpenItemKind, OpenItemPermit } from "./open-item.ts";
import { storedParty } from "./party.ts";
import { type PlanView, planBasisSeq, planViews } from "./plan.ts";
import { undeliveredAnswers } from "./relay.ts";
import {
  type RequestRows,
  type RequestState,
  readRequestRows,
  standingOf,
  taskStandingIn,
} from "./status.ts";
import type { TaskStatus } from "./task.ts";
import { readUserTurn, type UserTurn } from "./turn.ts";
import type { Change, EvidenceRef, Party, SetBy } from "./types.ts";
import {
  type PriorityLevel,
  type PromisedOutcome,
  parsedValue,
  type RequestValueName,
  readValue,
} from "./value.ts";

/** 요청의 값 하나. 값과 함께 정한 주체와 사용자 지정이 나온다. */
export type ValueView<T> = {
  /** 비어 있으면 null. */
  readonly value: T | null;
  /** 지금 값을 마지막으로 쓴 쪽. 빈 값에는 없다. */
  readonly setBy: SetBy | null;
  /** 사용자 지정이 걸려 있는지. 걸려 있으면 비서는 조건을 채워야만 값을 바꿀 수 있다. */
  readonly userSet: boolean;
  /** 사용자 지정이 걸린 시각. */
  readonly userSetAt: string | null;
};

/** 판본. 원본을 읽은 내용이다. */
export type RevisionView = {
  readonly id: string;
  readonly recordId: string;
  /** 원본 시각. 원본에서 생기거나 바뀐 시각이다. */
  readonly originalAt: string;
  /** 원본 그대로의 본문. */
  readonly body: string;
  readonly url: string | null;
  readonly author: Party | null;
  /** 읽어 온 시각. */
  readonly fetchedAt: string;
};

/**
 * 근거로 달린 판본. 판단할 때 본 내용이고, 어느 기록의 판본인지 출처와 함께 나온다.
 * 요청에 연결하지 않은 기록의 판본이어도 나온다.
 */
export type CitedRevisionView = RevisionView & {
  readonly source: string;
  readonly sourceId: string;
};

/** 요청에 연결된 기록 하나와 그 판본들. 판본은 원본 시각 순서다. */
export type RecordView = {
  readonly id: string;
  readonly source: string;
  readonly sourceId: string;
  readonly revisions: readonly RevisionView[];
};

/** 기록과 요청의 연결. */
export type LinkView = {
  readonly id: string;
  readonly recordId: string;
  /** 작업 하나에 속하면 그 작업. */
  readonly taskId: string | null;
  readonly role: LinkRole;
  /** 사용자가 만든 연결인지. */
  readonly userSet: boolean;
};

/** 쓰기에 달았던 근거. 종류와 함께 나오고, 판본 근거는 판단할 때 본 판본으로 나온다. */
export type EvidenceView =
  | { readonly kind: "revision"; readonly revision: RevisionView }
  | { readonly kind: "user_confirmation" }
  | {
      readonly kind: "answer";
      readonly openItemId: string;
      readonly answer: string | null;
      /** 대상을 적은 승인의 답이면 승인인지 거절인지. 그 밖의 답에는 없다. */
      readonly answerKind?: AnswerKind;
    }
  | { readonly kind: "artifact"; readonly artifact: ArtifactView };

/** 완료나 취소를 쓴 내용. */
export type FinishView = {
  /** 쓴 쪽. */
  readonly by: SetBy;
  readonly at: string;
  /** 그 쓰기에 단 근거. */
  readonly evidence: readonly EvidenceView[];
};

export type TaskView = {
  readonly id: string;
  /** 더한 시각. */
  readonly createdAt: string;
  /** 할 일. */
  readonly work: string;
  readonly status: TaskStatus;
  readonly assignee: Party | null;
  /** 대기 대상. 상태가 대기일 때만 있다. */
  readonly waitingFor: { readonly party: Party; readonly what: string | null } | null;
  /** 먼저 끝나야 하는 작업들. */
  readonly dependsOn: readonly string[];
  /**
   * 완료를 확인한 방식과 근거. 완료가 아니면 null.
   * `confirmed`가 `user_marked`이면 사용자가 표시한 완료, `from_record`이면 비서가 기록에서 확인한 완료다.
   */
  readonly completion: (FinishView & { readonly confirmed: "user_marked" | "from_record" }) | null;
  /** 취소한 쪽과 사유. 취소가 아니면 null. */
  readonly cancellation: (FinishView & { readonly reason: string | null }) | null;
  /**
   * 보류로 조회되는지. 자기에게 걸린 보류나 속한 요청에 걸린 보류가 하나라도 남아 있으면 true다.
   * 보류는 상태 위에 얹는 표시여서 상태는 그대로 나온다.
   */
  readonly onHold: boolean;
  /** 표시. 끝나지 않은 작업을 스펙의 표에서 먼저 맞는 줄 하나로 나타낸 코드다. 끝난 작업에는 없다. */
  readonly display: TaskDisplay | null;
  /**
   * 차례. 지금 행동해야 하는 주체다. 표시에 따라 대기 대상의 주체나 담당이고, 사용자가 차례를 정했으면 그 값이다.
   * 보류된 작업처럼 차례가 없는 표시이면 사용자가 정한 차례가 있어도 null이다.
   */
  readonly turn: Party | null;
  /** 사용자가 정한 차례와 정한 시각. 정하지 않았으면 null. */
  readonly userTurn: UserTurn | null;
  /** 사용자가 이 요청으로 옮긴 작업인지. 사용자가 합치거나 나누면서 옮긴 작업도 그렇다. 비서가 옮길 수 없다. */
  readonly userPlaced: boolean;
  /** 맡긴 작업이면 따르는 맡긴 범위. 맡긴 작업이 아니면 null. */
  readonly delegationId: string | null;
  /** 할 일이 마지막으로 바뀐 쓰기 순번. 더한 쓰기도 센다. */
  readonly workSeq: number;
  /** 마지막으로 완료나 취소로 끝난 쓰기 순번. 되돌려도 남는다. 끝난 적이 없으면 null. */
  readonly lastFinishedSeq: number | null;
};

/** 맡긴 범위. */
export type DelegationView = {
  readonly id: string;
  /** 맡긴 요청. 그 요청이 합쳐져도 바뀌지 않는다. */
  readonly requestId: string;
  /** 무엇까지 맡겼는지 적은 내용. */
  readonly content: string;
  /** 요청 전체를 맡겼는지. */
  readonly whole: boolean;
  readonly createdAt: string;
  readonly createdSeq: number;
  /** 내용이 마지막으로 바뀐 쓰기 순번. */
  readonly contentSeq: number;
  /** 거뒀는지와 거둔 시각, 쓰기 순번. */
  readonly cleared: boolean;
  readonly clearedAt: string | null;
  readonly clearedSeq: number | null;
};

/** 확인 내용. 보고와 구분되어 조회된다. */
export type CheckView = {
  readonly id: string;
  /** 남긴 요청. 합쳐 온 요청의 약속한 일에 대한 것이면 그 요청이다. */
  readonly requestId: string;
  /** 대상인 작업. 약속한 일에 대한 것이면 null. */
  readonly taskId: string | null;
  readonly verdict: CheckVerdict;
  readonly shortfall: string | null;
  /** 본 근거. 판단할 때 본 내용으로 나온다. */
  readonly evidence: readonly EvidenceView[];
  /** 대상으로 삼은 결과 보고. */
  readonly resultReportId: string | null;
  readonly createdAt: string;
  readonly createdSeq: number;
  /**
   * 판정으로 세는지. 작업의 할 일이나 요청의 해 주기로 한 일이 바뀌기 전에 남긴 것과, 합쳐 온 요청의 약속한 일에 대한
   * 것은 세지 않는다. 판정은 세는 것 가운데 가장 나중 것이다.
   */
  readonly counted: boolean;
};

/** 걸려 있는 보류 하나. */
export type HoldView = {
  readonly id: string;
  /** 대상. 작업에 건 보류면 그 작업이고, 요청에 건 보류면 null이다. */
  readonly taskId: string | null;
  /** 재개 조건. 없으면 사용자가 직접 풀 때까지 둔다. */
  readonly resumeCondition: string | null;
  /** 건 시각. */
  readonly placedAt: string;
};

export type OpenItemView = {
  readonly id: string;
  /** 작업에 달렸으면 그 작업. */
  readonly taskId: string | null;
  readonly kind: OpenItemKind;
  readonly content: string;
  /** 선택지. */
  readonly options: readonly string[] | null;
  /** 남긴 시각. */
  readonly raisedAt: string;
  /** 풀렸는지. */
  readonly resolved: boolean;
  /** 사용자의 답. 대상을 적은 승인에는 덧붙인 글이고, 글 없이 답했으면 null이다. */
  readonly answer: string | null;
  /** 푼 시각. */
  readonly resolvedAt: string | null;
  /** 풀리지 않은 것, 사용자가 답한 것, 비서가 거둔 것 가운데 하나. */
  readonly state: "unresolved" | "answered" | "voided";
  /** 남긴 모듈과 남긴 쓰기 순번. */
  readonly raisedBy: string;
  readonly raisedSeq: number;
  /** 답한 쓰기 순번. 답하지 않았으면 null. */
  readonly resolvedSeq: number | null;
  /** 이 확인할 사항을 남기게 한 원인. 원인 없이 남겼으면 null. */
  readonly cause: string | null;
  /** 나온 보고. */
  readonly reportId: string | null;
  /** 질문이 보고 대신 가리키는 배정과 확인 내용. */
  readonly assignmentId: string | null;
  readonly checkId: string | null;
  /** 승인의 대상 팀원, 또는 질문에 적은 팀원. */
  readonly teammate: Party | null;
  /** 승인의 대상 허용 항목들, 또는 질문에 적은 허용 항목들. */
  readonly permits: readonly OpenItemPermit[] | null;
  /** 대상을 적은 승인의 답이 승인인지 거절인지. 그 밖에는 null. */
  readonly answerKind: AnswerKind | null;
  /** 거둔 시각, 쓰기 순번, 사유. 거두지 않았으면 null. */
  readonly voidedAt: string | null;
  readonly voidedSeq: number | null;
  readonly voidedReason: string | null;
};

/** 채운 확인 하나. 근거로 채웠는지 사용자가 확인했는지 구분된다. */
export type ConfirmationView = {
  /** 어느 확인인지. */
  readonly confirmation: ConfirmationKind;
  /** 사람마다 채우는 확인이면 그 사람. */
  readonly party: Party | null;
  /**
   * 채운 방식. `evidence`이면 근거 판본으로 채운 것이고, `user`이면 사용자가 직접 확인했거나
   * 확인할 사항의 답으로 채운 것이다. 쓴 주체가 아니다. 사용자가 판본을 내어 채운 확인은 `evidence`다.
   */
  readonly filledBy: FilledBy;
  /** 채운 시각. */
  readonly filledAt: string;
  /** 채운 근거. 판본 근거는 판단할 때 본 판본으로 나온다. */
  readonly evidence: readonly EvidenceView[];
};

/** 아직 채우지 않은 확인 하나. */
export type RemainingConfirmationView = {
  readonly confirmation: ConfirmationKind;
  readonly party: Party | null;
};

/** 끝내기로 한 사유. 약속한 결과를 이루지 않고 끝내기로 한 열린 요청에 붙는다. */
export type EndingView = {
  /** 이 결정의 식별자. `confirmClosure`, `closeRequest`, `clearEnding`이 이 값으로 결정을 가리킨다. */
  readonly id: string;
  readonly reason: EndingReason;
  /** 이관이면 넘겨받는 쪽. */
  readonly transferee: Party | null;
  /** 정한 시각. */
  readonly decidedAt: string;
  /** 지금까지 채운 확인들. 채운 순서다. */
  readonly filled: readonly ConfirmationView[];
  /** 남은 확인들. 모두 채워지면 요청이 닫힌다. */
  readonly remaining: readonly RemainingConfirmationView[];
};

/** 닫힘. 닫힌 이유와 닫는 데 채운 확인이다. */
export type ClosureView = {
  readonly reason: ClosedReason;
  /** 닫힌 시각. */
  readonly closedAt: string;
  /** 이관으로 닫혔을 때 넘겨받은 쪽. */
  readonly transferee: Party | null;
  /** 채워진 확인들. 채운 순서다. */
  readonly confirmations: readonly ConfirmationView[];
};

export type MaterialView = {
  readonly id: string;
  /** 작업에 붙였으면 그 작업. */
  readonly taskId: string | null;
  readonly title: string;
  readonly content: string;
  readonly source: string | null;
  /** 마지막으로 확인한 시각. */
  readonly checkedAt: string;
};

/** 요청 하나. */
export type RequestView = {
  readonly id: string;
  /** 접수 시각. */
  readonly createdAt: string;
  /** 처리할 요청인지 아직 정해지지 않았는지. */
  readonly undecided: boolean;
  readonly title: ValueView<string>;
  readonly requester: ValueView<Party>;
  readonly promise: ValueView<PromisedOutcome>;
  readonly due: ValueView<string>;
  readonly urgency: ValueView<PriorityLevel>;
  readonly importance: ValueView<PriorityLevel>;
  /** 사용자가 정한 처리 순서. 정하지 않았으면 null. */
  readonly order: number | null;
  /** 진척. 지금 어디까지 왔는지. */
  readonly progress: string | null;
  /**
   * 이 요청에 합쳐진 요청들. 합쳐진 요청에 또 합쳐진 요청도 든다. 등록한 순서다.
   * 이 식별자들로 조회해도 이 요청이 나오고, 이 식별자들로 부른 쓰기는 거부된다.
   */
  readonly mergedFrom: readonly string[];
  /**
   * 사용자가 다른 요청을 이 요청에 합쳤는지. 그런 요청은 비서가 나눌 수 없다.
   * 이 요청에서 나가는 것도 막힌다. 비서는 이 요청의 작업과 기록을 어느 요청으로든 옮겨 낼 수 없고,
   * 어떤 기록의 마지막 남은 연결을 끊을 수도 없다. 이 요청으로 옮겨 오는 것은 이 표시 때문에 거부되지 않는다.
   */
  readonly userMerged: boolean;
  /**
   * 사용자가 이 요청과 나눈 요청들. 비서는 이 요청들을 이 요청과 한 요청에 모을 수 없다.
   * 하나라도 있으면 이 요청에서 나가는 것도 막힌다. 비서는 이 요청의 작업과 기록을 어느 요청으로든
   * (나눈 상대가 아닌 요청으로도) 옮겨 낼 수 없고, 어떤 기록의 마지막 남은 연결을 끊을 수도 없다.
   * 나가는 쪽 요청의 상태가 기준이어서, 이 요청으로 옮겨 오는 것은 이 표시 때문에 거부되지 않는다.
   */
  readonly userSplitFrom: readonly string[];
  /** 사용자가 이 요청에서 끊은 기록들. 비서는 이 기록들을 이 요청에 어느 역할로도 새로 연결할 수 없다. */
  readonly severedRecordIds: readonly string[];
  /** 요청의 상태. 접수와 진행 중은 작업과 끝내기로 한 사유에서 계산한 값이다. */
  readonly state: RequestState;
  /** 끝내기로 한 사유. 끝내기로 정하지 않았거나 닫힌 요청이면 null. */
  readonly ending: EndingView | null;
  /** 닫힘. 열린 요청이면 null. */
  readonly closure: ClosureView | null;
  /**
   * 요청의 차례. 끝나지 않은 작업들의 차례를 작업의 순서대로 모은 것이고, 같은 주체는 한 번만 나온다.
   * 풀리지 않은 질문이나 승인이 있는 열린 요청이면 사용자가 더해진다.
   */
  readonly turn: readonly Party[];
  /** 내 차례인 요청인지. 요청의 차례에 사용자가 들어 있다. */
  readonly myTurn: boolean;
  /** 다음 작업 미정. 열린 요청에 끝나지 않은 작업이 없고 끝내기로 정하지도 않았다. */
  readonly nextTaskUndecided: boolean;
  /** 작업들. 더한 순서다. */
  readonly tasks: readonly TaskView[];
  /** 걸려 있는 보류들. 요청에 건 것과 작업에 건 것이 건 순서대로 함께 나온다. */
  readonly holds: readonly HoldView[];
  /** 기록과의 연결들. */
  readonly links: readonly LinkView[];
  /** 연결된 기록들과 그 판본들. */
  readonly records: readonly RecordView[];
  readonly openItems: readonly OpenItemView[];
  readonly materials: readonly MaterialView[];
  /** 요청의 작업이 마지막으로 바뀐 쓰기 순번. 더해지거나, 옮겨 오거나 나가거나, 끝나거나 되돌려진 것이다. */
  readonly tasksSeq: number;
  /** 맡긴 범위가 마지막으로 바뀐 쓰기 순번. 바뀐 적이 없으면 null. */
  readonly delegationSeq: number | null;
  /** 약속한 결과가 마지막으로 바뀐 쓰기 순번. 해 주기로 한 일이든 결과를 알릴 사람이든 센다. */
  readonly promiseSeq: number | null;
  /** 해 주기로 한 일이 마지막으로 바뀐 쓰기 순번. 그 전의 확인 내용은 판정으로 세지 않는다. */
  readonly promiseWorkSeq: number | null;
  /** 이 요청이 스스로 갖는 유효한 맡긴 범위. 없으면 null. */
  readonly delegation: DelegationView | null;
  /**
   * 이 요청과 관련된 맡긴 범위들. 이 요청과 이 요청으로 합쳐진 요청의 것, 이 요청의 작업이 따르는 것이다.
   * 거둔 것도 거뒀다는 표시와 함께 나온다. 맡긴 순서다.
   */
  readonly delegations: readonly DelegationView[];
  /** 이 요청에 지금 있는 작업의 배정들. 끝났거나 중단된 것도 나온다. 만든 순서다. */
  readonly assignments: readonly AssignmentView[];
  /** 이 요청에 지금 있는 방향 변경들. 이 요청에 지금 있는 작업에 준 것과 이 요청(합쳐 온 요청 포함)에 준 것이다. 준 순서다. */
  readonly directions: readonly DirectionView[];
  /**
   * 전달하지 않은 답. 출발 배정이 있는 확인할 사항의 답 가운데 아직 전하지 않았고 지금 전달할 배정이 없는 것의 식별자다.
   * 답한 순서다.
   */
  readonly undeliveredAnswers: readonly string[];
  /** 이 요청(합쳐 온 요청 포함)의 다음 작업 판단의 기록들. 남긴 순서다. */
  readonly plans: readonly PlanView[];
  /**
   * 다음 작업 판단의 기준 순번. 요청의 작업, 맡긴 범위, 약속한 결과가 바뀐 순번과 이 요청의 약속한 일에 대한 가장 나중
   * 확인 내용의 순번 가운데 가장 큰 값이다. `recordPlan`에 이 값을 넘긴다.
   */
  readonly planBasisSeq: number;
  /** 이 요청에 지금 있는 작업과 이 요청(합쳐 온 요청 포함)의 약속한 일에 대한 확인 내용. 남긴 순서다. */
  readonly checks: readonly CheckView[];
  /** 이 요청의 변경 이력. 순번 순서다. */
  readonly changes: readonly Change[];
  /**
   * 이 요청의 변경 이력에 근거로 달린 판본들. 변경 이력의 근거는 판본의 식별자만 담으므로, 그 내용을 여기서 찾는다.
   * 처음 근거로 달린 순서다.
   */
  readonly evidenceRevisions: readonly CitedRevisionView[];
};

export function nullableText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function valueView<T>(row: Row, name: RequestValueName): ValueView<T> {
  const state = readValue(row, name);
  return {
    value: parsedValue(name, state.value) as T | null,
    setBy: state.setBy,
    userSet: state.userSetAt !== null,
    userSetAt: state.userSetAt,
  };
}

function revisionView(row: Row): RevisionView {
  return {
    id: String(row.id),
    recordId: String(row.record_id),
    originalAt: String(row.original_at),
    body: String(row.body),
    url: nullableText(row.url),
    author: storedParty(row.author),
    fetchedAt: String(row.fetched_at),
  };
}

/** 저장한 근거 참조들을 조회에 내보낼 모습으로 바꾼다. 판본 근거는 판단할 때 본 내용으로 돌려준다. */
function evidenceViews(db: LedgerDb, refs: readonly EvidenceRef[]): EvidenceView[] {
  return refs.map((ref): EvidenceView => {
    if (ref.kind === "revision") {
      // 판본은 고치거나 지우지 않으므로, 원본의 새 판본이 들어와도 이 내용은 바뀌지 않는다.
      const revision = db.prepare("SELECT * FROM revisions WHERE id = ?").get(ref.revisionId);
      return { kind: "revision", revision: revisionView(revision as Row) };
    }
    if (ref.kind === "answer") {
      const openItem = db
        .prepare("SELECT answer, answer_kind FROM open_items WHERE id = ?")
        .get(ref.openItemId);
      const answerKind = nullableText(openItem?.answer_kind) as AnswerKind | null;
      return {
        kind: "answer",
        openItemId: ref.openItemId,
        answer: nullableText(openItem?.answer),
        ...(answerKind === null ? {} : { answerKind }),
      };
    }
    if (ref.kind === "artifact") {
      // 보고 근거도 고치거나 지우지 않으므로 판단할 때 본 내용이 그대로 나온다.
      return { kind: "artifact", artifact: artifactView(db, ref.artifactId) };
    }
    return { kind: "user_confirmation" };
  });
}

/** 그 작업의 지금 완료나 취소를 쓴 변경 이력에서 근거를 읽어, 판단할 때 본 내용으로 돌려준다. */
function finishEvidence(db: LedgerDb, task: Row): EvidenceView[] {
  const refs = db
    .prepare(FINISH_EVIDENCE_SQL)
    .all(Number(task.finished_seq), String(task.id), finishAction(task.status))
    .flatMap((row) => JSON.parse(String(row.evidence)) as EvidenceRef[]);
  return evidenceViews(db, refs);
}

/**
 * 끝내기로 한 사유와 닫힘. 요청 조회와 목록이 함께 쓴다.
 * 끝내기로 정한 요청이면 사유와 채운 확인, 남은 확인이, 닫힌 요청이면 닫힌 이유와 채워진 확인이 나온다.
 */
export function closingViews(
  db: LedgerDb,
  rows: RequestRows,
): { readonly ending: EndingView | null; readonly closure: ClosureView | null } {
  const filled = rows.confirmations.map(storedConfirmation);
  const views = filled.map(
    (done): ConfirmationView => ({
      confirmation: done.kind,
      party: done.party,
      filledBy: done.filledBy,
      filledAt: done.filledAt,
      evidence: evidenceViews(db, done.evidence),
    }),
  );
  const { request } = rows;
  if (request.closed_reason !== null) {
    return {
      ending: null,
      closure: {
        reason: request.closed_reason as ClosedReason,
        closedAt: String(request.closed_at),
        transferee: storedParty(request.closed_transferee),
        confirmations: views,
      },
    };
  }
  if (rows.ending === undefined) {
    return { ending: null, closure: null };
  }
  const ending = storedEnding(rows.ending);
  return {
    ending: {
      id: ending.id,
      reason: ending.reason,
      transferee: ending.transferee,
      decidedAt: ending.decidedAt,
      filled: views,
      // 끝내기로 한 사유에는 사람마다 채우는 확인이 없다.
      remaining: remainingConfirmations(neededConfirmations(ending.reason, []), filled).map(
        (slot) => ({ confirmation: slot.kind, party: slot.party }),
      ),
    },
    closure: null,
  };
}

function taskView(
  db: LedgerDb,
  row: Row,
  dependsOn: readonly string[],
  standing: TaskStanding,
): TaskView {
  const id = String(row.id);
  const finish = (): FinishView => ({
    by: row.finished_by as SetBy,
    at: String(row.finished_at),
    evidence: finishEvidence(db, row),
  });
  return {
    id,
    createdAt: String(row.created_at),
    work: String(row.work),
    status: row.status as TaskStatus,
    assignee: storedParty(row.assignee),
    waitingFor:
      typeof row.waiting_for === "string"
        ? { party: storedParty(row.waiting_for) as Party, what: nullableText(row.waiting_what) }
        : null,
    dependsOn,
    // 사용자의 완료는 언제나 사용자가 표시한 완료이고, 비서의 완료는 언제나 근거가 있는 완료다.
    completion:
      row.status === "done"
        ? { ...finish(), confirmed: row.finished_by === "user" ? "user_marked" : "from_record" }
        : null,
    cancellation:
      row.status === "cancelled" ? { ...finish(), reason: nullableText(row.cancel_reason) } : null,
    onHold: standing.onHold,
    display: standing.display,
    turn: standing.turn,
    userTurn: readUserTurn(row),
    userPlaced: row.user_placed === 1,
    delegationId: nullableText(row.delegation_id),
    workSeq: Number(row.work_seq),
    lastFinishedSeq: typeof row.last_finished_seq === "number" ? row.last_finished_seq : null,
  };
}

function artifactView(db: LedgerDb, artifactId: string): ArtifactView {
  const row = db
    .prepare(
      `SELECT artifacts.*, reports.received_at
         FROM artifacts JOIN reports ON reports.id = artifacts.report_id
        WHERE artifacts.id = ?`,
    )
    .get(artifactId) as Row;
  return {
    id: String(row.id),
    reportId: String(row.report_id),
    title: String(row.title),
    content: String(row.content),
    source: nullableText(row.source),
    receivedAt: String(row.received_at),
  };
}

export function delegationView(row: Row): DelegationView {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    content: String(row.content),
    whole: row.whole === 1,
    createdAt: String(row.created_at),
    createdSeq: Number(row.created_seq),
    contentSeq: Number(row.content_seq),
    cleared: row.cleared_at !== null,
    clearedAt: nullableText(row.cleared_at),
    clearedSeq: typeof row.cleared_seq === "number" ? row.cleared_seq : null,
  };
}

/** 요청의 확인 내용들. 판정으로 세는지를 함께 계산한다. */
function checkViews(db: LedgerDb, request: Row): CheckView[] {
  const id = String(request.id);
  const rows = db
    .prepare(
      `SELECT checks.*, tasks.work_seq AS task_work_seq FROM checks
         LEFT JOIN tasks ON tasks.id = checks.task_id
        WHERE checks.task_id IN (SELECT id FROM tasks WHERE request_id = ?1)
           OR (checks.task_id IS NULL AND checks.request_id IN (${WITH_MERGED}))
        ORDER BY checks.created_seq, checks.rowid`,
    )
    .all(id);
  const promiseWorkSeq =
    typeof request.promise_work_seq === "number" ? request.promise_work_seq : 0;
  return rows.map((row) => {
    const evidence = db
      .prepare("SELECT kind, ref_id FROM check_evidence WHERE check_id = ? ORDER BY position")
      .all(String(row.id))
      .map(
        (seen): EvidenceRef =>
          seen.kind === "revision"
            ? { kind: "revision", revisionId: String(seen.ref_id) }
            : { kind: "artifact", artifactId: String(seen.ref_id) },
      );
    const taskId = nullableText(row.task_id);
    return {
      id: String(row.id),
      requestId: String(row.request_id),
      taskId,
      verdict: row.verdict as CheckVerdict,
      shortfall: nullableText(row.shortfall),
      evidence: evidenceViews(db, evidence),
      resultReportId: nullableText(row.result_report_id),
      createdAt: String(row.created_at),
      createdSeq: Number(row.created_seq),
      counted:
        taskId === null
          ? row.request_id === id && Number(row.created_seq) > promiseWorkSeq
          : Number(row.created_seq) > Number(row.task_work_seq),
    };
  });
}

export function holdView(row: Row): HoldView {
  return {
    id: String(row.id),
    taskId: nullableText(row.task_id),
    resumeCondition: nullableText(row.resume_condition),
    placedAt: String(row.placed_at),
  };
}

export function openItemView(item: Row): OpenItemView {
  return {
    id: String(item.id),
    taskId: nullableText(item.task_id),
    kind: item.kind as OpenItemKind,
    content: String(item.content),
    options: typeof item.options === "string" ? (JSON.parse(item.options) as string[]) : null,
    raisedAt: String(item.raised_at),
    resolved: item.resolved_at !== null,
    answer: nullableText(item.answer),
    resolvedAt: nullableText(item.resolved_at),
    state:
      item.voided_at !== null ? "voided" : item.resolved_at !== null ? "answered" : "unresolved",
    raisedBy: String(item.raised_by),
    raisedSeq: Number(item.raised_seq),
    resolvedSeq: nullableNumber(item.resolved_seq),
    cause: nullableText(item.cause),
    reportId: nullableText(item.report_id),
    assignmentId: nullableText(item.assignment_id),
    checkId: nullableText(item.check_id),
    teammate: storedParty(item.teammate),
    permits:
      typeof item.permits === "string" ? (JSON.parse(item.permits) as OpenItemPermit[]) : null,
    answerKind: nullableText(item.answer_kind) as AnswerKind | null,
    voidedAt: nullableText(item.voided_at),
    voidedSeq: nullableNumber(item.voided_seq),
    voidedReason: nullableText(item.voided_reason),
  };
}

export function nullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/** 그 요청과, 그 요청으로 합쳐진 요청들. 합쳐진 요청에 또 합쳐진 요청도 든다. */
const WITH_MERGED = `
  WITH RECURSIVE merged (id) AS (
    SELECT ?1
    UNION
    SELECT requests.id FROM requests JOIN merged ON requests.merged_into = merged.id
  )
  SELECT id FROM merged`;

/**
 * 요청의 변경 이력을 고르는 조건. 그 요청이나 그 요청으로 합쳐진 요청에 속해 있을 때 남은 건과,
 * 지금 그 요청에 있는 것(작업, 연결, 보류, 확인할 사항, 알릴 일, 준비 자료)을 대상으로 한 건이다.
 * 푼 보류처럼 지운 것의 이력은 그 요청에 속해 있을 때 남은 건으로 나온다.
 * 다른 요청에서 여러 번 옮겨 온 것의 예전 이력은 대상의 식별자로 찾는다.
 */
const REQUEST_CHANGES = `
  request_id IN (${WITH_MERGED})
  OR (target_kind = 'task' AND target_id IN (SELECT id FROM tasks WHERE request_id = ?1))
  OR (target_kind = 'link' AND target_id IN (SELECT id FROM links WHERE request_id = ?1))
  OR (target_kind = 'hold' AND target_id IN (SELECT id FROM holds WHERE request_id = ?1))
  OR (target_kind = 'open_item' AND target_id IN (SELECT id FROM open_items WHERE request_id = ?1))
  OR (target_kind = 'notice' AND target_id IN (SELECT id FROM notices WHERE request_id = ?1))
  OR (target_kind = 'material' AND target_id IN (SELECT id FROM materials WHERE request_id = ?1))
  OR (target_kind = 'delegation' AND target_id IN
        (SELECT delegation_id FROM tasks WHERE request_id = ?1 AND delegation_id IS NOT NULL))
  OR (target_kind = 'assignment' AND target_id IN
        (SELECT assignments.id FROM assignments JOIN tasks ON tasks.id = assignments.task_id
          WHERE tasks.request_id = ?1))
  OR (target_kind = 'instruction' AND target_id IN
        (SELECT instructions.id FROM instructions
           JOIN assignments ON assignments.id = instructions.assignment_id
           JOIN tasks ON tasks.id = assignments.task_id
          WHERE tasks.request_id = ?1))
  OR (target_kind = 'report' AND target_id IN
        (SELECT reports.id FROM reports
           JOIN assignments ON assignments.id = reports.assignment_id
           JOIN tasks ON tasks.id = assignments.task_id
          WHERE tasks.request_id = ?1))
  OR (target_kind = 'check' AND target_id IN
        (SELECT checks.id FROM checks JOIN tasks ON tasks.id = checks.task_id
          WHERE tasks.request_id = ?1))
  OR (target_kind = 'direction' AND target_id IN (SELECT id FROM directions WHERE request_id = ?1))
  OR (target_kind = 'plan' AND target_id IN (SELECT id FROM plans WHERE request_id = ?1))
`;

/** 변경 이력에 근거로 달린 판본들을 처음 달린 순서로 찾아 내용과 함께 돌려준다. */
function citedRevisions(db: LedgerDb, changes: readonly Change[]): CitedRevisionView[] {
  const ids = new Set<string>();
  for (const change of changes) {
    for (const ref of change.evidence as readonly Partial<EvidenceRef>[]) {
      if (ref?.kind === "revision" && typeof ref.revisionId === "string") {
        ids.add(ref.revisionId);
      }
    }
  }
  const find = db.prepare(
    `SELECT revisions.*, records.source, records.source_id
       FROM revisions JOIN records ON records.id = revisions.record_id
      WHERE revisions.id = ?`,
  );
  return [...ids].flatMap((revisionId) => {
    const row = find.get(revisionId);
    return row === undefined
      ? []
      : [{ ...revisionView(row), source: String(row.source), sourceId: String(row.source_id) }];
  });
}

/**
 * 그 식별자의 요청이 지금 어느 요청인지. 다른 요청에 합쳐진 요청이면 합쳐져 들어간 요청을 끝까지 따라간다.
 * 없는 요청이면 undefined다. 조회만 따라가고, 합쳐진 요청의 식별자로 부른 쓰기는 거부한다.
 */
export function currentRequestRow(db: LedgerDb, requestId: string): Row | undefined {
  const find = db.prepare("SELECT * FROM requests WHERE id = ?");
  let row = find.get(requestId);
  // 합칠 때는 합쳐지지 않은 요청에만 합치므로 따라가다 자기에게 돌아오지 않는다.
  while (typeof row?.merged_into === "string") {
    row = find.get(row.merged_into);
  }
  return row;
}

/**
 * 요청 하나를 돌려준다. 없는 요청이면 `request_not_found` 오류다. 다른 요청에 합쳐진 요청을 찾으면
 * 합쳐져 들어간 요청이 나온다.
 * 조회 한 번은 한 시점의 값과 변경 이력을 돌려준다. 조회하는 사이에 다른 프로세스가 쓴 것이 섞이지 않는다.
 */
export function getRequest(db: LedgerDb, requestId: string): RequestView {
  return inReadTransaction(db, () => readRequest(db, requestId));
}

function readRequest(db: LedgerDb, requestId: string): RequestView {
  const asked = requiredText(requestId, "requestId");
  const row = currentRequestRow(db, asked);
  if (row === undefined) {
    throw new LedgerError("request_not_found", `요청이 없다 (${asked})`);
  }
  const id = String(row.id);
  const all = (sql: string): Row[] => db.prepare(sql).all(id);
  const links = all("SELECT * FROM links WHERE request_id = ? ORDER BY rowid");
  const recordIds = [...new Set(links.map((link) => String(link.record_id)))];
  const changes = readChanges(db, REQUEST_CHANGES, id);
  // 상태, 차례, 표시는 저장하지 않는다. 목록 조회와 같은 계산으로 구한다.
  const rows = readRequestRows(db, row);
  const standing = standingOf(rows);
  return {
    id,
    createdAt: String(row.created_at),
    undecided: row.undecided === 1,
    title: valueView(row, "title"),
    requester: valueView(row, "requester"),
    promise: valueView(row, "promise"),
    due: valueView(row, "due"),
    urgency: valueView(row, "urgency"),
    importance: valueView(row, "importance"),
    order: typeof row.user_order === "number" ? row.user_order : null,
    progress: nullableText(row.progress),
    mergedFrom: db
      .prepare(
        `SELECT id FROM requests WHERE id <> ?1 AND id IN (${WITH_MERGED}) ORDER BY created_seq`,
      )
      .all(id)
      .map((merged) => String(merged.id)),
    userMerged: row.user_merged === 1,
    userSplitFrom: all(
      `SELECT CASE WHEN request_id = ?1 THEN other_request_id ELSE request_id END AS other
         FROM user_splits
        WHERE request_id = ?1 OR other_request_id = ?1
        ORDER BY rowid`,
    ).map((split) => String(split.other)),
    severedRecordIds: all(
      "SELECT record_id FROM severed_links WHERE request_id = ? ORDER BY rowid",
    ).map((severed) => String(severed.record_id)),
    state: standing.state,
    ...closingViews(db, rows),
    turn: standing.turn,
    myTurn: standing.myTurn,
    nextTaskUndecided: standing.nextTaskUndecided,
    tasks: rows.tasks.map((task) => {
      const taskId = String(task.id);
      return taskView(db, task, rows.dependsOn.get(taskId) ?? [], taskStandingIn(standing, taskId));
    }),
    holds: rows.holds.map(holdView),
    links: links.map((link) => ({
      id: String(link.id),
      recordId: String(link.record_id),
      taskId: nullableText(link.task_id),
      role: link.role as LinkRole,
      userSet: link.user_set === 1,
    })),
    records: recordIds.map((recordId) => {
      const record = db.prepare("SELECT * FROM records WHERE id = ?").get(recordId) as Row;
      return {
        id: recordId,
        source: String(record.source),
        sourceId: String(record.source_id),
        revisions: db
          .prepare("SELECT * FROM revisions WHERE record_id = ? ORDER BY original_at")
          .all(recordId)
          .map(revisionView),
      };
    }),
    openItems: rows.openItems.map(openItemView),
    materials: all("SELECT * FROM materials WHERE request_id = ? ORDER BY rowid").map(
      (material) => ({
        id: String(material.id),
        taskId: nullableText(material.task_id),
        title: String(material.title),
        content: String(material.content),
        source: nullableText(material.source),
        checkedAt: String(material.checked_at),
      }),
    ),
    tasksSeq: Number(row.tasks_seq),
    delegationSeq: typeof row.delegation_seq === "number" ? row.delegation_seq : null,
    promiseSeq: typeof row.promise_seq === "number" ? row.promise_seq : null,
    promiseWorkSeq: typeof row.promise_work_seq === "number" ? row.promise_work_seq : null,
    delegation: (() => {
      const own = db
        .prepare("SELECT * FROM delegations WHERE request_id = ? AND cleared_at IS NULL")
        .get(id);
      return own === undefined ? null : delegationView(own);
    })(),
    delegations: all(
      `SELECT * FROM delegations
        WHERE request_id IN (${WITH_MERGED})
           OR id IN (SELECT delegation_id FROM tasks WHERE request_id = ?1)
        ORDER BY created_seq, rowid`,
    ).map(delegationView),
    assignments: all(
      `SELECT assignments.* FROM assignments JOIN tasks ON tasks.id = assignments.task_id
        WHERE tasks.request_id = ?
        ORDER BY assignments.created_seq, assignments.rowid`,
    ).map((assignment) => assignmentView(dbReader(db), assignment)),
    directions: directionViews(dbReader(db), id),
    undeliveredAnswers: undeliveredAnswers(dbReader(db), id),
    plans: planViews(dbReader(db), id),
    planBasisSeq: planBasisSeq(dbReader(db), id),
    checks: checkViews(db, row),
    changes,
    evidenceRevisions: citedRevisions(db, changes),
  };
}

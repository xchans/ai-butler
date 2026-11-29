// request-ledger의 공개 계약. 다른 모듈은 이 파일만 import한다.
import { randomUUID } from "node:crypto";
import {
  type AssignmentSummary,
  type AssignTaskInput,
  type AssignTaskResult,
  assignTask,
  type ListAssignmentsFilter,
  listAssignments,
} from "./assignment.ts";
import { changesSince, type WriteScope, write } from "./changes.ts";
import { type RecordCheckInput, type RecordCheckResult, recordCheck } from "./check.ts";
import {
  type CloseRequestInput,
  type ConfirmClosureInput,
  type ConfirmClosureResult,
  closeRequest,
  confirmClosure,
  type ReopenRequestInput,
  reopenRequest,
} from "./closure.ts";
import { type LedgerDb, openDb, resolveLedgerPath, type SyncResult } from "./db.ts";
import {
  type ClearDelegationInput,
  clearDelegation,
  type SetDelegationInput,
  type SetDelegationResult,
  setDelegation,
} from "./delegation.ts";
import { type AddDirectionInput, type AddDirectionResult, addDirection } from "./direction.ts";
import {
  type ClearEndingInput,
  clearEnding,
  type SetContinueInput,
  type SetEndingInput,
  type SetEndingResult,
  setContinue,
  setEnding,
} from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { getRequest, type RequestView } from "./get-request.ts";
import {
  type PlaceHoldInput,
  type PlaceHoldResult,
  placeHold,
  type ReleaseHoldInput,
  releaseHold,
} from "./hold.ts";
import {
  type AddInstructionInput,
  type AddInstructionResult,
  addInstruction,
} from "./instruction.ts";
import {
  type LinkRecordInput,
  type LinkRecordResult,
  linkRecord,
  type MoveRecordInput,
  type MoveRecordResult,
  moveRecord,
  type UnlinkRecordInput,
  unlinkRecord,
} from "./link.ts";
import { type ListRequestsFilter, listRequests, type RequestSummary } from "./list.ts";
import {
  type AttachMaterialInput,
  type AttachMaterialResult,
  attachMaterial,
  type ReplaceMaterialInput,
  replaceMaterial,
} from "./material.ts";
import { type MergeRequestsInput, mergeRequests } from "./merge.ts";
import {
  type AddNoticeInput,
  type AddNoticeResult,
  addNotice,
  type ListNoticesFilter,
  listNotices,
  type MarkNoticeInput,
  markNoticeDelivered,
  markNoticeSeen,
  type Notice,
} from "./notice.ts";
import {
  type RaiseOpenItemInput,
  type RaiseOpenItemResult,
  type ResolveOpenItemInput,
  raiseOpenItem,
  resolveOpenItem,
  type VoidOpenItemInput,
  voidOpenItem,
} from "./open-item.ts";
import { type RecordPlanInput, type RecordPlanResult, recordPlan } from "./plan.ts";
import { type SetProgressInput, setProgress } from "./progress.ts";
import { type AddRevisionInput, type AddRevisionResult, addRevision } from "./record.ts";
import {
  type DeliverableCandidate,
  type ListDeliverablesInput,
  listDeliverables,
} from "./relay.ts";
import { type AddReportInput, type AddReportResult, addReport } from "./report.ts";
import {
  type CreateRequestInput,
  type CreateRequestResult,
  createRequest,
  type SetOrderInput,
  type SetPriorityInput,
  setOrder,
  setPriority,
  type UpdateRequestInput,
  updateRequest,
} from "./request.ts";
import {
  type MoveTaskInput,
  moveTask,
  type SplitRequestInput,
  type SplitRequestResult,
  splitRequest,
} from "./split.ts";
import {
  type CloseAssignmentInput,
  endAssignment,
  type RequestStopInput,
  type RequestStopResult,
  requestStop,
  stopAssignment,
} from "./stop.ts";
import {
  type AddTaskInput,
  type AddTaskResult,
  addTask,
  type CancelTaskInput,
  type CompleteTaskInput,
  cancelTask,
  completeTask,
  type UpdateTaskInput,
  updateTask,
} from "./task.ts";
import { type ClearTurnInput, clearTurn, type SetTurnInput, setTurn } from "./turn.ts";
import type { Actor, AppliesTo, Change, Clock, NewId, Reasoned, WriteAction } from "./types.ts";

export type {
  ArtifactView,
  AssignmentFields,
  AssignmentStatus,
  AssignmentSummary,
  AssignmentView,
  AssignTaskInput,
  AssignTaskResult,
  InstructionSummary,
  InstructionView,
  ListAssignmentsFilter,
  Permit,
  ReportKind,
  ReportView,
  StopKind,
  StopRequestView,
} from "./assignment.ts";
export type { UnresumableReason } from "./assignment-status.ts";
export type { CheckVerdict, RecordCheckInput, RecordCheckResult } from "./check.ts";
export type {
  CloseRequestInput,
  ConfirmClosureInput,
  ConfirmClosureResult,
  ReopenRequestInput,
} from "./closure.ts";
export type {
  ClosedReason,
  ConfirmationInput,
  ConfirmationKind,
  EndingReason,
  FilledBy,
} from "./confirmation.ts";
export type {
  ClearDelegationInput,
  SetDelegationInput,
  SetDelegationResult,
} from "./delegation.ts";
export type { AddDirectionInput, AddDirectionResult, DirectionView } from "./direction.ts";
export type { TaskDisplay } from "./display.ts";
export type {
  ClearEndingInput,
  SetContinueInput,
  SetEndingInput,
  SetEndingResult,
} from "./ending.ts";
export type { LedgerErrorCode } from "./errors.ts";
export { LedgerError } from "./errors.ts";
export type {
  CheckView,
  CitedRevisionView,
  ClosureView,
  ConfirmationView,
  DelegationView,
  EndingView,
  EvidenceView,
  FinishView,
  HoldView,
  LinkView,
  MaterialView,
  OpenItemView,
  RecordView,
  RemainingConfirmationView,
  RequestView,
  RevisionView,
  TaskView,
  ValueView,
} from "./get-request.ts";
export type { PlaceHoldInput, PlaceHoldResult, ReleaseHoldInput } from "./hold.ts";
export type {
  AddInstructionInput,
  AddInstructionResult,
  CitedRef,
  FirstInstructionInput,
  InstructionKind,
  InstructionRef,
} from "./instruction.ts";
export type {
  LinkRecordInput,
  LinkRecordResult,
  LinkRole,
  MoveRecordInput,
  MoveRecordResult,
  UnlinkRecordInput,
} from "./link.ts";
export type { ListRequestsFilter, RequestSummary, TaskSummary } from "./list.ts";
export type {
  AttachMaterialInput,
  AttachMaterialResult,
  ReplaceMaterialInput,
} from "./material.ts";
export type { MergeRequestsInput } from "./merge.ts";
export type {
  AddNoticeInput,
  AddNoticeResult,
  AttachedNoticeInput,
  ListNoticesFilter,
  MarkNoticeInput,
  Notice,
  NoticeKind,
  NoticeState,
  TaskNoticeInput,
} from "./notice.ts";
export type {
  AnswerKind,
  FollowUpWrite,
  OpenItemFields,
  OpenItemKind,
  OpenItemPermit,
  RaiseOpenItemInput,
  RaiseOpenItemResult,
  ResolveOpenItemInput,
  VoidOpenItemInput,
} from "./open-item.ts";
export type {
  PlanOutcome,
  PlanTaskInput,
  PlanView,
  RecordPlanInput,
  RecordPlanResult,
} from "./plan.ts";
export type { SetProgressInput } from "./progress.ts";
export type { AddRevisionInput, AddRevisionResult } from "./record.ts";
export type {
  DeliverableAnswer,
  DeliverableCandidate,
  DeliverableDirection,
  Deliverables,
  ListDeliverablesInput,
} from "./relay.ts";
export type { AddReportInput, AddReportResult, ArtifactInput } from "./report.ts";
export type {
  CreateRequestInput,
  CreateRequestResult,
  PromisedOutcomeInput,
  RequestValuesInput,
  SetOrderInput,
  SetPriorityInput,
  UpdateRequestInput,
  WriteGrounds,
} from "./request.ts";
export type { MoveTaskInput, SplitRequestInput, SplitRequestResult } from "./split.ts";
export type { RequestState } from "./status.ts";
export type {
  CloseAssignmentInput,
  RequestStopInput,
  RequestStopResult,
  StopReason,
} from "./stop.ts";
export type {
  AddTaskInput,
  AddTaskResult,
  CancelTaskInput,
  CompleteTaskInput,
  TaskStatus,
  UnfinishedStatus,
  UpdateTaskInput,
  WaitingForInput,
} from "./task.ts";
export type { ClearTurnInput, SetTurnInput, UserTurn } from "./turn.ts";
export type {
  Actor,
  AppliesTo,
  Change,
  ChangeTarget,
  ChangeTargetKind,
  Clock,
  EvidenceInput,
  EvidenceRef,
  JsonValue,
  NewId,
  Party,
  Reasoned,
  SetBy,
  TimeInput,
  UserSurface,
  WriteAction,
} from "./types.ts";
export type { PriorityLevel, PromisedOutcome } from "./value.ts";

export type OpenLedgerOptions = {
  /** 원장 파일의 경로. 없으면 `$AI_BUTLER_HOME/ledger.sqlite`를 쓴다. */
  readonly path?: string;
  /** 현재 시각. 없으면 시스템 시계를 쓴다. */
  readonly clock?: Clock;
  /** 새 식별자. 없으면 UUID를 만든다. */
  readonly newId?: NewId;
};

/**
 * 쓰기에 함께 적는 사유와, 사용자의 쓰기에 함께 밝힐 수 있는 정정의 적용 범위.
 * 적용 범위는 이 요청에만 해당하는지, 다음 유사 업무에도 적용할지다. 밝히지 않으면 변경 이력을 조회할 때
 * 쓰기에 따른 기본값이 나온다. 비서의 쓰기에는 붙일 수 없다.
 */
export type Scoped<Input> = Reasoned<Input> & { readonly appliesTo?: AppliesTo };

/**
 * 연 원장. 쓰는 함수는 모두 첫 인자로 주체를 받고, 계약을 어기면 `LedgerError`를 던진다.
 * 규칙에 어긋난 쓰기는 아무것도 바꾸지 않는다. 함수는 작업을 구현하면서 스펙의 공개 계약 표대로 더한다.
 */
export type Ledger = {
  /** 요청을 등록한다. 사용자가 명시한 값(`stated`)에만 사용자 지정을 건다. */
  createRequest(actor: Actor, input: Scoped<CreateRequestInput>): CreateRequestResult;
  /** 제목, 요청자, 약속한 결과, 기한을 쓰고, 미정을 풀고, 사용자 지정을 푼다. */
  updateRequest(actor: Actor, input: Scoped<UpdateRequestInput>): void;
  /** 긴급도와 중요도를 쓰고, 그 사용자 지정을 푼다. */
  setPriority(actor: Actor, input: Scoped<SetPriorityInput>): void;
  /** 처리 순서를 정하거나 지운다. 사용자만 쓴다. */
  setOrder(actor: Actor, input: Scoped<SetOrderInput>): void;
  /**
   * 한 요청을 다른 요청에 합친다. 합쳐 넣은 요청의 작업과 거기 딸린 것이 모두 옮겨지고, 요청 단위의 값은
   * 합쳐 들어간 요청의 것을 쓴다. 합쳐 넣은 요청은 목록에서 빠지고, 조회하면 합쳐 들어간 요청이 나온다.
   */
  mergeRequests(actor: Actor, input: Scoped<MergeRequestsInput>): void;
  /** 요청에서 고른 작업과 연결을 새 요청으로 옮긴다. 새 요청의 제목과 약속한 결과는 나눌 때 정한다. */
  splitRequest(actor: Actor, input: Scoped<SplitRequestInput>): SplitRequestResult;
  /** 원본을 읽은 내용을 판본으로 더한다. 처음 보는 원본이면 기록도 만든다. */
  addRevision(actor: Actor, input: Scoped<AddRevisionInput>): AddRevisionResult;
  /** 기록을 요청(필요하면 그 요청의 작업)에 연결한다. */
  linkRecord(actor: Actor, input: Scoped<LinkRecordInput>): LinkRecordResult;
  /** 연결을 다른 요청(이나 다른 작업)으로 옮긴다. 사용자가 옮긴 연결은 사용자가 정한 것으로 표시한다. */
  moveRecord(actor: Actor, input: Scoped<MoveRecordInput>): MoveRecordResult;
  /** 연결을 끊는다. 사용자가 끊은 기록은 비서가 그 요청에 다시 연결할 수 없다. */
  unlinkRecord(actor: Actor, input: Scoped<UnlinkRecordInput>): void;
  /** 요청에 작업을 더한다. */
  addTask(actor: Actor, input: Scoped<AddTaskInput>): AddTaskResult;
  /** 작업의 값을 쓴다. 완료나 취소인 작업을 되돌릴 때도 쓴다. */
  updateTask(actor: Actor, input: Scoped<UpdateTaskInput>): void;
  /** 작업을 완료로 표시한다. 비서는 근거를 달아야 한다. */
  completeTask(actor: Actor, input: Scoped<CompleteTaskInput>): void;
  /** 작업을 취소로 표시한다. 비서는 사유를 적어야 한다. */
  cancelTask(actor: Actor, input: Scoped<CancelTaskInput>): void;
  /** 작업 하나를 다른 요청으로 옮긴다. 그 작업을 가리키는 것이 함께 가고, 떠나는 요청의 보류를 물려받는다. */
  moveTask(actor: Actor, input: Scoped<MoveTaskInput>): void;
  /** 끝내기로 정한 요청의 작업에 계속하라는 지시를 걸거나 푼다. 사용자만 쓴다. */
  setContinue(actor: Actor, input: Scoped<SetContinueInput>): void;
  /** 작업의 차례를 정한다. 사용자만 정한다. 담당과 상태는 그대로다. */
  setTurn(actor: Actor, input: Scoped<SetTurnInput>): void;
  /** 사용자가 정한 차례를 지운다. 사용자만 지운다. */
  clearTurn(actor: Actor, input: Scoped<ClearTurnInput>): void;
  /** 요청이나 작업에 보류를 건다. 사용자만 건다. */
  placeHold(actor: Actor, input: Scoped<PlaceHoldInput>): PlaceHoldResult;
  /** 보류를 푼다. 비서는 재개 조건이 있는 보류만, 건 시각보다 뒤의 판본을 근거로 달아 푼다. */
  releaseHold(actor: Actor, input: Scoped<ReleaseHoldInput>): void;
  /**
   * 끝내기로 한 사유를 적는다. 철회는 철회 확인이, 맡지 않음과 이관은 "정했다"는 확인이 이때 채워진다.
   * 비서는 철회만, 철회한 판본을 근거로 달아 정한다.
   */
  setEnding(actor: Actor, input: Scoped<SetEndingInput>): SetEndingResult;
  /** 끝내기로 정한 요청에 남은 확인 하나를 채운다. 남은 확인이 없어지면 그 쓰기에서 닫힌다. */
  confirmClosure(actor: Actor, input: Scoped<ConfirmClosureInput>): ConfirmClosureResult;
  /** 끝내기로 한 사유를 거둔다. 비서는 판본으로 확인한 철회만, 그 뒤의 판본을 근거로 달아 거둔다. */
  clearEnding(actor: Actor, input: Scoped<ClearEndingInput>): void;
  /**
   * 요청을 닫는다. 끝내기로 정하지 않은 요청은 닫힌 이유와 필요한 확인을 모두 받아 한 번에 닫고,
   * 끝내기로 정한 요청은 그 결정을 가리켜 남은 확인을 모두 받아 그 사유로 닫는다.
   */
  closeRequest(actor: Actor, input: Scoped<CloseRequestInput>): void;
  /** 닫힌 요청을 다시 연다. 비서는 사용자의 결정이나 직접 확인이 없는 닫힘만, 닫힌 뒤의 판본으로 다시 연다. */
  reopenRequest(actor: Actor, input: Scoped<ReopenRequestInput>): void;
  /** 확인할 사항을 남긴다. 비서만 남긴다. */
  raiseOpenItem(actor: Actor, input: Reasoned<RaiseOpenItemInput>): RaiseOpenItemResult;
  /** 확인할 사항에 답해 푼다. 사용자만 답한다. 답에 따라 값을 함께 바꿀 수 있다. */
  resolveOpenItem(actor: Actor, input: Scoped<ResolveOpenItemInput>): void;
  /** 비서가 자기 모듈이 남긴 풀리지 않은 질문이나 승인을 사유를 적어 거둔다. */
  voidOpenItem(actor: Actor, input: Reasoned<VoidOpenItemInput>): void;
  /** 알릴 일을 남긴다. */
  addNotice(actor: Actor, input: Scoped<AddNoticeInput>): AddNoticeResult;
  /** 알릴 일을 전했다고 표시한다. */
  markNoticeDelivered(actor: Actor, input: Scoped<MarkNoticeInput>): void;
  /** 사용자가 알릴 일을 봤다고 표시한다. 사용자만 쓴다. */
  markNoticeSeen(actor: Actor, input: Scoped<MarkNoticeInput>): void;
  /** 알릴 일을 만든 순서대로 돌려준다. 상태와 요청으로 거를 수 있다. */
  listNotices(filter?: ListNoticesFilter): Notice[];
  /** 요청이나 작업에 준비 자료를 붙인다. */
  attachMaterial(actor: Actor, input: Scoped<AttachMaterialInput>): AttachMaterialResult;
  /** 준비 자료를 새 내용으로 바꾼다. 이전 내용은 변경 이력에 남는다. */
  replaceMaterial(actor: Actor, input: Scoped<ReplaceMaterialInput>): void;
  /** 요청의 진척을 쓴다. 비서만 쓴다. */
  setProgress(actor: Actor, input: Reasoned<SetProgressInput>): void;
  /** 맡긴 범위를 정하거나 바꾼다. 사용자만 쓴다. 새로 정할 때는 요청을, 바꿀 때는 맡긴 범위를 가리킨다. */
  setDelegation(actor: Actor, input: Scoped<SetDelegationInput>): SetDelegationResult;
  /** 맡긴 범위를 거둔다. 사용자만 쓴다. 그 범위를 따르던 작업은 어디에 있든 맡긴 작업에서 빠진다. */
  clearDelegation(actor: Actor, input: Scoped<ClearDelegationInput>): void;
  /** 요청이나 작업에 방향 변경을 준다. 사용자만 쓴다. 그때 진행 중인 배정마다 전달할 것이 된다. */
  addDirection(actor: Actor, input: Scoped<AddDirectionInput>): AddDirectionResult;
  /** 맡긴 작업에 배정과 처음 지시를 한 쓰기로 만든다. 비서만 쓴다. 같은 식별자로 다시 부르면 있던 것을 돌려준다. */
  assignTask(actor: Actor, input: Reasoned<AssignTaskInput>): AssignTaskResult;
  /** 진행 중이고 멈추는 사유도 이어 갈 수 없는 사유도 없는 배정에 지시를 더한다. 비서만 쓴다. */
  addInstruction(actor: Actor, input: Reasoned<AddInstructionInput>): AddInstructionResult;
  /** 팀원의 보고를 남긴다. 같은 id의 같은 보고는 하나만 남는다. 끝났거나 중단된 배정에 온 것도 남긴다. */
  addReport(actor: Actor, input: Reasoned<AddReportInput>): AddReportResult;
  /** 작업이나 요청의 약속한 일에 대한 확인 내용을 남긴다. 비서만 쓰고, 본 근거가 하나는 있어야 한다. */
  recordCheck(actor: Actor, input: Reasoned<RecordCheckInput>): RecordCheckResult;
  /** 진행 중인 배정에 멈추는 사유를 적는다. 이미 적힌 배정이면 처음 적힌 것을 돌려준다. */
  requestStop(actor: Actor, input: Reasoned<RequestStopInput>): RequestStopResult;
  /** 멈추는 사유에 끝남으로 적힌 배정을 끝남으로 바꾼다. */
  endAssignment(actor: Actor, input: Reasoned<CloseAssignmentInput>): void;
  /** 멈추는 사유에 중단으로 적힌 배정을 중단으로 바꾼다. */
  stopAssignment(actor: Actor, input: Reasoned<CloseAssignmentInput>): void;
  /**
   * 진행 중인 배정을 돌려준다. 식별자를 주면 끝났거나 중단된 배정도 돌려준다. 한 시점의 내용이다.
   * 지시는 식별자와 종류, 남긴 순번만, 보고는 마지막 보고의 종류와 시각만 나온다. 내용은 요청 조회의 배정에서 본다.
   */
  listAssignments(filter?: ListAssignmentsFilter): AssignmentSummary[];
  /**
   * 만들기 전의 배정에 전할 것. 이어받을 배정과 새 배정의 팀원과 권한 범위를 주면, 그 이어받은 관계에 출발 배정이 있는
   * 답마다 전할 수 있는지와 이미 전했는지를 돌려준다. 한 시점의 내용이다.
   */
  listDeliverables(input: ListDeliverablesInput): DeliverableCandidate[];
  /**
   * 다음 작업 판단의 기록을 남긴다. 비서만 쓴다. 판단한 기준이 지금의 기준 순번과 다르면 거부하고, 결과로 더할 작업들과
   * 질문 하나와 그 알릴 일을 기록과 한 쓰기로 저장한다. 같은 원인으로 다시 부르면 있던 묶음을 돌려준다.
   */
  recordPlan(actor: Actor, input: Reasoned<RecordPlanInput>): RecordPlanResult;
  /**
   * 요청의 목록을 계산한 상태, 차례, 작업별 표시, 끝내기로 한 사유와 닫힘과 함께 정해진 순서로 돌려준다.
   * 적지 않으면 열린 요청의 목록이고, 닫힌 요청은 따로 조회한다. 내 차례인 것만, 상태별로, 닫힌 이유별로 거를 수 있다.
   * 한 시점의 내용이다.
   */
  listRequests(filter?: ListRequestsFilter): RequestSummary[];
  /**
   * 요청 하나를 값, 계산한 상태와 차례, 끝내기로 한 사유와 닫힘과 채운 확인, 작업과 표시, 보류, 연결된 기록과 판본,
   * 확인할 사항, 준비 자료, 변경 이력, 근거로 달린 판본과 함께 돌려준다. 한 시점의 내용이다.
   */
  getRequest(requestId: string): RequestView;
  /** 주어진 순번 뒤의 변경 이력을 돌려준다. 다른 프로세스가 쓴 변경도 나온다. */
  changesSince(seq: number): Change[];
  /** 파일을 닫는다. 닫은 뒤에 부른 함수는 `ledger_closed` 오류를 낸다. */
  close(): void;
};

/** 원장 파일을 열고 스키마를 올린다. 프로세스마다 따로 열어 같은 파일을 함께 읽고 쓴다. */
export function openLedger(options: OpenLedgerOptions = {}): Ledger {
  const db = openDb(options.path ?? resolveLedgerPath());
  const clock: Clock = options.clock ?? (() => new Date());
  const newId: NewId = options.newId ?? randomUUID;

  const opened = (): LedgerDb => {
    if (!db.isOpen) {
      throw new LedgerError("ledger_closed", "닫은 원장은 쓸 수 없다");
    }
    return db;
  };

  /**
   * 쓰기 함수 하나를 원장의 메서드로 만든다. 주체와 적용 범위를 확인하고, 규칙 검사와 값 저장,
   * 변경 이력을 한 쓰기 트랜잭션으로 묶는다.
   */
  const writer =
    <Input, Result>(action: WriteAction, body: (scope: WriteScope, input: Input) => Result) =>
    (actor: Actor, input: Scoped<Input>): Result => {
      const env = { db: opened(), clock, newId };
      // 적용 범위와 사유는 쓰기 전체에 붙는 값이라 쓰기의 틀이 받고, 나머지를 쓰기 함수에 넘긴다.
      let appliesTo: unknown;
      let reason: unknown;
      let rest: unknown = input;
      if (typeof input === "object" && input !== null && !Array.isArray(input)) {
        ({ appliesTo, reason, ...rest } = input as Record<string, unknown>);
      }
      return write<Result>(
        env,
        actor,
        { action, appliesTo, reason },
        (scope) => body(scope, rest as Input) as SyncResult<Result>,
      );
    };

  return {
    createRequest: writer("createRequest", createRequest),
    updateRequest: writer("updateRequest", updateRequest),
    setPriority: writer("setPriority", setPriority),
    setOrder: writer("setOrder", setOrder),
    mergeRequests: writer("mergeRequests", mergeRequests),
    splitRequest: writer("splitRequest", splitRequest),
    addRevision: writer("addRevision", addRevision),
    linkRecord: writer("linkRecord", linkRecord),
    moveRecord: writer("moveRecord", moveRecord),
    unlinkRecord: writer("unlinkRecord", unlinkRecord),
    addTask: writer("addTask", addTask),
    updateTask: writer("updateTask", updateTask),
    completeTask: writer("completeTask", completeTask),
    cancelTask: writer("cancelTask", cancelTask),
    moveTask: writer("moveTask", moveTask),
    setContinue: writer("setContinue", setContinue),
    setTurn: writer("setTurn", setTurn),
    clearTurn: writer("clearTurn", clearTurn),
    placeHold: writer("placeHold", placeHold),
    releaseHold: writer("releaseHold", releaseHold),
    setEnding: writer("setEnding", setEnding),
    confirmClosure: writer("confirmClosure", confirmClosure),
    clearEnding: writer("clearEnding", clearEnding),
    closeRequest: writer("closeRequest", closeRequest),
    reopenRequest: writer("reopenRequest", reopenRequest),
    raiseOpenItem: writer("raiseOpenItem", raiseOpenItem),
    resolveOpenItem: writer("resolveOpenItem", resolveOpenItem),
    voidOpenItem: writer("voidOpenItem", voidOpenItem),
    addNotice: writer("addNotice", addNotice),
    markNoticeDelivered: writer("markNoticeDelivered", markNoticeDelivered),
    markNoticeSeen: writer("markNoticeSeen", markNoticeSeen),
    listNotices: (filter) => listNotices(opened(), filter),
    attachMaterial: writer("attachMaterial", attachMaterial),
    replaceMaterial: writer("replaceMaterial", replaceMaterial),
    setProgress: writer("setProgress", setProgress),
    setDelegation: writer("setDelegation", setDelegation),
    clearDelegation: writer("clearDelegation", clearDelegation),
    addDirection: writer("addDirection", addDirection),
    assignTask: writer("assignTask", assignTask),
    addInstruction: writer("addInstruction", addInstruction),
    addReport: writer("addReport", addReport),
    recordCheck: writer("recordCheck", recordCheck),
    requestStop: writer("requestStop", requestStop),
    endAssignment: writer("endAssignment", endAssignment),
    stopAssignment: writer("stopAssignment", stopAssignment),
    listAssignments: (filter) => listAssignments(opened(), filter),
    listDeliverables: (input) => listDeliverables(opened(), input),
    recordPlan: writer("recordPlan", recordPlan),
    listRequests: (filter) => listRequests(opened(), filter),
    getRequest: (requestId) => getRequest(opened(), requestId),
    changesSince: (seq) => changesSince(opened(), seq),
    close: () => {
      if (db.isOpen) {
        db.close();
      }
    },
  };
}

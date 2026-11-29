// 확인할 사항. 요청이나 작업에 달린 미결 사항이고, 비서가 남기고 사용자가 답해 푼다.

import { checkedTeammate } from "./assignment.ts";
import { flushLinkNotes, type LinkNotes, newLinkNotes } from "./bundle.ts";
import { bundleBuilder, type CausedResult, existingResult, recalled } from "./cause.ts";
import { checkedReason, type Row, type WriteScope } from "./changes.ts";
import {
  type CloseRequestInput,
  type ConfirmClosureInput,
  closeRequest,
  confirmClosure,
  type ReopenRequestInput,
  reopenRequest,
} from "./closure.ts";
import {
  type ClearEndingInput,
  clearEnding,
  type SetContinueInput,
  type SetEndingInput,
  setContinue,
  setEnding,
} from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { type PlaceHoldInput, placeHold, type ReleaseHoldInput, releaseHold } from "./hold.ts";
import {
  checkedFields,
  distinctTexts,
  everyItem,
  oneOf,
  optionalText,
  requiredText,
} from "./input.ts";
import {
  type LinkRecordInput,
  linkRecord,
  type MoveRecordInput,
  moveRecord,
  type UnlinkRecordInput,
  unlinkRecord,
} from "./link.ts";
import {
  existingHold,
  existingLink,
  existingOpenItem,
  existingRequest,
  existingTask,
  taskOfRequest,
} from "./lookup.ts";
import { type AttachedNoticeInput, checkedAttachedNotice, insertNotice } from "./notice.ts";
import { partyKey } from "./party.ts";
import {
  type SetOrderInput,
  type SetPriorityInput,
  setOrder,
  setPriority,
  type UpdateRequestInput,
  updateRequest,
} from "./request.ts";
import {
  type CancelTaskInput,
  type CompleteTaskInput,
  cancelTask,
  completeTask,
  type UpdateTaskInput,
  updateTask,
} from "./task.ts";
import { type ClearTurnInput, clearTurn, type SetTurnInput, setTurn } from "./turn.ts";
import type { EvidenceRef, JsonValue, Party, Reasoned } from "./types.ts";

export const OPEN_ITEM_KINDS = ["question", "approval", "unverified", "mismatch"] as const;

/**
 * 확인할 사항의 종류. 질문(판단할 수 없어 사용자에게 묻는 것), 승인(사용자의 승인이나 추가 권한이 있어야 이어 갈 수 있는 것),
 * 미확인(기록이 어긋나거나 접근할 수 없어 확인하지 못한 것), 어긋남(사용자의 표시와 기록이 다른 것)이다.
 */
export type OpenItemKind = (typeof OPEN_ITEM_KINDS)[number];

/** 승인의 대상이나 질문에 적는 허용 항목 하나. 명부의 식별자와 판본이다. */
export type OpenItemPermit = { readonly permitId: string; readonly version: number };

/** 대상을 적은 승인의 답. 승인(`approve`)이나 거절(`deny`)이다. */
export type AnswerKind = "approve" | "deny";

export const ANSWER_KINDS = ["approve", "deny"] as const;

/** 확인할 사항의 내용. `raiseOpenItem`과 다음 작업 판단의 기록이 함께 쓴다. */
export type OpenItemFields = {
  /** 작업에 달린 것이면 그 작업. 그 요청의 작업이어야 한다. 출발 배정이 있으면 그 배정의 작업이어야 한다. */
  readonly taskId?: string | null;
  readonly content: string;
  /** 선택지. */
  readonly options?: readonly string[];
  /** 어느 보고에서 나왔는지. 그 보고의 배정이 출발 배정이다. */
  readonly reportId?: string | null;
  /** 질문이 보고 대신 가리키는 배정. 질문에만 적고, 보고와 함께 적지 않는다. 이 배정이 출발 배정이다. */
  readonly assignmentId?: string | null;
  /** 질문이 배정과 함께 가리키는 확인 내용. 그 배정의 작업에 대한 확인 내용이어야 한다. */
  readonly checkId?: string | null;
  /**
   * 승인의 대상 팀원, 또는 질문에 적은 팀원. 질문과 승인에만 적는다.
   * 승인은 팀원과 허용 항목을 둘 다 적거나 둘 다 적지 않는다. 둘 다 적은 것이 대상을 적은 승인이다.
   */
  readonly teammate?: Party | null;
  /** 승인의 대상 허용 항목들, 또는 질문에 적은 필요한 허용 항목들 가운데 명부에 있는 것. 적으면 한 건 이상이다. */
  readonly permits?: readonly OpenItemPermit[] | null;
};

export type RaiseOpenItemInput = OpenItemFields & {
  readonly requestId: string;
  readonly kind: OpenItemKind;
  /** 이 확인할 사항을 남기게 한 원인. */
  readonly cause?: string | null;
  /** 함께 남기는 알릴 일. 대상은 이 확인할 사항과 그 요청, 작업이다. */
  readonly notice?: AttachedNoticeInput | null;
};

export type RaiseOpenItemResult = CausedResult;

/** 확인을 마친 확인할 사항. 저장은 `insertOpenItem`이 한다. */
export type OpenItemDraft = {
  readonly requestId: string;
  readonly taskId: string | null;
  readonly kind: OpenItemKind;
  readonly content: string;
  readonly options: readonly string[] | null;
  readonly reportId: string | null;
  readonly assignmentId: string | null;
  readonly checkId: string | null;
  readonly teammate: Party | null;
  readonly permits: readonly OpenItemPermit[] | null;
};

export const OPEN_ITEM_FIELD_NAMES = [
  "taskId",
  "content",
  "options",
  "reportId",
  "assignmentId",
  "checkId",
  "teammate",
  "permits",
] as const;

function checkedOpenItemPermits(value: unknown): OpenItemPermit[] | null {
  if (value === undefined || value === null) {
    return null;
  }
  const items = everyItem(value, "허용 항목(permits)").map((item): OpenItemPermit => {
    const fields = checkedFields(item, "허용 항목", ["permitId", "version"]);
    const permitId = requiredText(fields.permitId, "허용 항목의 식별자(permitId)");
    const version = fields.version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
      throw new LedgerError("invalid_argument", "허용 항목의 판본(version)은 0 이상의 정수다");
    }
    return { permitId, version };
  });
  if (items.length === 0) {
    throw new LedgerError(
      "invalid_argument",
      "허용 항목(permits)을 적으면 한 건 이상이다. 없으면 적지 않는다",
    );
  }
  return items;
}

/**
 * 확인할 사항의 내용을 확인한다. 무엇도 쓰지 않는다.
 * - 보고(`reportId`)는 네 종류 모두 가리킬 수 있다. 보고 대신 배정과 확인 내용(`assignmentId`, `checkId`)은 질문만
 *   가리킨다. 보고와 배정을 함께 적지 않고, 확인 내용은 배정과 함께만 적는다.
 * - 출발 배정(보고의 배정이나 가리킨 배정)이 있으면 그 배정의 작업에 달아야 한다.
 * - 팀원과 허용 항목은 질문과 승인에만 적는다. 승인은 둘 다 적거나 둘 다 적지 않는다.
 *   대상을 적은 승인은 작업에 달아야 하고, 보고를 가리키면 대상 팀원이 그 보고의 배정의 팀원과 같아야 한다.
 */
export function checkedOpenItem(
  scope: WriteScope,
  requestId: string,
  kind: OpenItemKind,
  fields: Record<string, unknown>,
): OpenItemDraft {
  const taskId = taskOfRequest(scope, requestId, fields.taskId);
  const content = requiredText(fields.content, "확인할 사항의 내용(content)");
  const options = fields.options === undefined ? null : distinctTexts(fields.options, "선택지");
  const reportId = optionalText(fields.reportId, "나온 보고(reportId)");
  const assignmentId = optionalText(fields.assignmentId, "가리키는 배정(assignmentId)");
  const checkId = optionalText(fields.checkId, "가리키는 확인 내용(checkId)");
  if (assignmentId !== null && kind !== "question") {
    throw new LedgerError(
      "invalid_argument",
      "보고 대신 배정(assignmentId)을 가리키는 것은 질문뿐이다",
    );
  }
  if (assignmentId !== null && reportId !== null) {
    throw new LedgerError(
      "invalid_argument",
      "보고(reportId)와 배정(assignmentId)은 함께 적지 않는다",
    );
  }
  if (checkId !== null && assignmentId === null) {
    throw new LedgerError(
      "invalid_argument",
      "확인 내용(checkId)은 배정(assignmentId)과 함께만 적는다",
    );
  }
  const hasTeammate = fields.teammate !== undefined && fields.teammate !== null;
  const hasPermits = fields.permits !== undefined && fields.permits !== null;
  if ((hasTeammate || hasPermits) && kind !== "question" && kind !== "approval") {
    throw new LedgerError("invalid_argument", "팀원과 허용 항목은 질문과 승인에만 적는다");
  }
  const teammate = hasTeammate ? checkedTeammate(fields.teammate) : null;
  const permits = checkedOpenItemPermits(fields.permits);
  if (kind === "approval" && (teammate === null) !== (permits === null)) {
    throw new LedgerError(
      "invalid_argument",
      "승인의 대상은 팀원(teammate)과 허용 항목(permits)을 둘 다 적거나 둘 다 적지 않는다",
    );
  }

  // 출발 배정. 보고의 배정이나 가리킨 배정이다.
  let origin: Row | undefined;
  if (reportId !== null) {
    const report = scope.get("SELECT assignment_id FROM reports WHERE id = ?", reportId);
    if (report === undefined) {
      throw new LedgerError("report_not_found", `보고가 없다 (${reportId})`);
    }
    origin = scope.get("SELECT * FROM assignments WHERE id = ?", String(report.assignment_id));
  }
  if (assignmentId !== null) {
    origin = scope.get("SELECT * FROM assignments WHERE id = ?", assignmentId);
    if (origin === undefined) {
      throw new LedgerError("assignment_not_found", `배정이 없다 (${assignmentId})`);
    }
  }
  if (checkId !== null) {
    const check = scope.get("SELECT task_id FROM checks WHERE id = ?", checkId);
    if (check === undefined) {
      throw new LedgerError("check_not_found", `확인 내용이 없다 (${checkId})`);
    }
    if (check.task_id !== origin?.task_id) {
      throw new LedgerError(
        "invalid_argument",
        "질문이 가리키는 확인 내용은 그 배정의 작업에 대한 확인 내용이어야 한다",
      );
    }
  }
  if (kind === "approval" && teammate !== null) {
    if (taskId === null) {
      throw new LedgerError("approval_target_invalid", "대상을 적은 승인은 작업에 달아야 한다");
    }
    if (origin !== undefined && origin.teammate_key !== partyKey(teammate)) {
      throw new LedgerError(
        "approval_target_invalid",
        "대상을 적은 승인이 보고를 가리키면 대상 팀원이 그 보고의 배정의 팀원과 같아야 한다",
      );
    }
  }
  if (origin !== undefined && origin.task_id !== taskId) {
    throw new LedgerError(
      "origin_task_mismatch",
      `출발 배정이 있는 확인할 사항은 그 배정의 작업(${String(origin.task_id)})에 달아야 한다`,
    );
  }
  return {
    requestId,
    taskId,
    kind,
    content,
    options,
    reportId,
    assignmentId,
    checkId,
    teammate,
    permits,
  };
}

/** 확인을 마친 확인할 사항을 저장하고 변경 이력을 남긴다. 검사는 부르는 쪽이 마친 뒤에 부른다. */
export function insertOpenItem(
  scope: WriteScope,
  draft: OpenItemDraft,
  cause: string | null,
): string {
  const id = scope.newId();
  const { requestId, taskId, kind, content, options, reportId, assignmentId, checkId } = draft;
  const module = scope.actor.kind === "assistant" ? scope.actor.module : "";
  scope.run(
    `INSERT INTO open_items
       (id, request_id, task_id, kind, content, options, raised_at, raised_by, raised_seq,
        report_id, assignment_id, check_id, teammate, permits)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    taskId,
    kind,
    content,
    options === null ? null : JSON.stringify(options),
    scope.at,
    module,
    scope.seq,
    reportId,
    assignmentId,
    checkId,
    draft.teammate === null ? null : JSON.stringify(draft.teammate),
    draft.permits === null ? null : JSON.stringify(draft.permits),
  );
  // 보고, 배정, 승인의 대상, 원인은 입력에 있을 때만 건에 적는다.
  const extra: { [key: string]: JsonValue } = {};
  if (reportId !== null) {
    extra.reportId = reportId;
  }
  if (assignmentId !== null) {
    extra.assignmentId = assignmentId;
  }
  if (checkId !== null) {
    extra.checkId = checkId;
  }
  if (draft.teammate !== null) {
    extra.teammate = { ...draft.teammate };
  }
  if (draft.permits !== null) {
    extra.permits = draft.permits.map((permit) => ({ ...permit }));
  }
  if (cause !== null) {
    extra.cause = cause;
  }
  scope.record({
    target: { kind: "open_item", id },
    requestId,
    before: null,
    // 내용과 선택지는 "본문은 옮겨 적지 않는다"에 따라 적지 않는다. 버전 15까지 남긴 건에는 들어 있고 그대로 둔다.
    after: { requestId, taskId, kind, raisedAt: scope.at, ...extra },
  });
  return id;
}

/**
 * 답에 따라 함께 바꾸는 값. 답과 한 트랜잭션으로 저장하고, 변경 이력에는 그 값을 쓰는 함수의 이름으로 남으며
 * 그 답이 근거로 붙는다. 요청의 값과 작업의 값, 완료와 취소, 보류 걸고 풀기, 차례 정하고 지우기, 처리 순서,
 * 닫는 데 쓰는 쓰기와 계속하라는 지시, 기록을 연결하고 옮기고 끊기다. 요청을 합치고 나누는 쓰기와 작업을
 * 다른 요청으로 옮기는 쓰기는 들지 않는다. 답으로 채운 닫힘의 확인은 사용자 확인으로 남는다.
 * 답으로 채워지는 것은 근거를 따로 달지 않은 확인과 그 답을 직접 단 확인이고, 자기 판본을 단 확인은 그 판본으로 채운 것이다.
 */
export type FollowUpWrite =
  | { readonly action: "updateRequest"; readonly input: Reasoned<UpdateRequestInput> }
  | { readonly action: "setPriority"; readonly input: Reasoned<SetPriorityInput> }
  | { readonly action: "setOrder"; readonly input: Reasoned<SetOrderInput> }
  | { readonly action: "updateTask"; readonly input: Reasoned<UpdateTaskInput> }
  | { readonly action: "completeTask"; readonly input: Reasoned<CompleteTaskInput> }
  | { readonly action: "cancelTask"; readonly input: Reasoned<CancelTaskInput> }
  | { readonly action: "setTurn"; readonly input: Reasoned<SetTurnInput> }
  | { readonly action: "clearTurn"; readonly input: Reasoned<ClearTurnInput> }
  | { readonly action: "placeHold"; readonly input: Reasoned<PlaceHoldInput> }
  | { readonly action: "releaseHold"; readonly input: Reasoned<ReleaseHoldInput> }
  | { readonly action: "setEnding"; readonly input: Reasoned<SetEndingInput> }
  | { readonly action: "confirmClosure"; readonly input: Reasoned<ConfirmClosureInput> }
  | { readonly action: "clearEnding"; readonly input: Reasoned<ClearEndingInput> }
  | { readonly action: "closeRequest"; readonly input: Reasoned<CloseRequestInput> }
  | { readonly action: "reopenRequest"; readonly input: Reasoned<ReopenRequestInput> }
  | { readonly action: "setContinue"; readonly input: Reasoned<SetContinueInput> }
  | { readonly action: "linkRecord"; readonly input: Reasoned<LinkRecordInput> }
  | { readonly action: "moveRecord"; readonly input: Reasoned<MoveRecordInput> }
  | { readonly action: "unlinkRecord"; readonly input: Reasoned<UnlinkRecordInput> };

export type ResolveOpenItemInput = {
  readonly openItemId: string;
  /** 사용자의 답. 대상을 적은 승인에는 덧붙인 글이고 적지 않아도 된다. 그 밖의 확인할 사항에는 꼭 적는다. */
  readonly answer?: string | null;
  /** 대상을 적은 승인의 답. 승인(`approve`)이나 거절(`deny`)이다. 그 밖의 확인할 사항에는 적지 않는다. */
  readonly answerKind?: AnswerKind;
  /**
   * 답하면서 함께 바꾸는 값들. 하나라도 거부되면 답도 저장되지 않는다.
   * 그 확인할 사항이 달린 요청과 그 요청의 작업만 바꿀 수 있고, 한 대상에 같은 쓰기를 두 번 넣을 수 없다.
   */
  readonly changes?: readonly FollowUpWrite[];
};

/**
 * 확인할 사항을 남긴다. 비서만 남긴다. 알릴 일을 함께 받아 한 쓰기로 저장할 수 있고, 둘 가운데 하나라도 어긋나면
 * 쓰기 전체를 거부한다. 원인을 적었고 같은 원인으로 남긴 것이 이미 있으면 새로 만들지 않고 그 원인의 가장 나중
 * 묶음을 돌려준다. 이때는 새로 쓸 때의 검사를 하지 않는다. 가장 나중 묶음의 확인할 사항이 모두 거둔 것이면 새로 만든다.
 */
export function raiseOpenItem(scope: WriteScope, input: RaiseOpenItemInput): RaiseOpenItemResult {
  if (scope.actor.kind !== "assistant") {
    throw new LedgerError("requires_assistant", "확인할 사항은 비서만 남긴다");
  }
  const { cause, existing } = recalled(scope, input, "raiseOpenItem의 인자");
  if (existing !== undefined) {
    return existingResult(existing);
  }
  const fields = checkedFields(input, "raiseOpenItem의 인자", [
    "requestId",
    "kind",
    ...OPEN_ITEM_FIELD_NAMES,
    "cause",
    "notice",
  ]);
  const requestId = String(existingRequest(scope, fields.requestId).id);
  const kind = oneOf(fields.kind, "확인할 사항의 종류(kind)", OPEN_ITEM_KINDS);
  const draft = checkedOpenItem(scope, requestId, kind, fields);
  const notice = checkedAttachedNotice(fields.notice);

  const bundle = bundleBuilder(scope, cause);
  const id = insertOpenItem(scope, draft, cause);
  bundle.add("open_item", id);
  if (notice !== null) {
    const noticeId = insertNotice(
      scope,
      { requestId, taskId: draft.taskId, openItemId: id, ...notice },
      cause,
    );
    bundle.add("notice", noticeId);
  }
  return bundle.result(id);
}

export type VoidOpenItemInput = { readonly openItemId: string };

/**
 * 비서가 자기 모듈이 남긴 풀리지 않은 질문과 승인을 거둔다. 사유를 꼭 적는다.
 * 다른 모듈이 남긴 것, 이미 풀린 것, 이미 거둔 것, 미확인과 어긋남은 거둘 수 없다. 사용자는 거두지 않는다.
 * 거둔 것은 풀리지 않은 확인할 사항으로 세지 않고, 사용자가 답할 수 없으며, 거둔 시각과 사유와 함께 조회된다.
 */
export function voidOpenItem(scope: WriteScope, input: VoidOpenItemInput): void {
  const fields = checkedFields(input, "voidOpenItem의 인자", ["openItemId"]);
  if (scope.actor.kind !== "assistant") {
    throw new LedgerError("requires_assistant", "확인할 사항은 남긴 비서의 모듈만 거둔다");
  }
  const row = existingOpenItem(scope, fields.openItemId);
  const openItemId = String(row.id);
  if (row.kind !== "question" && row.kind !== "approval") {
    throw new LedgerError("open_item_not_voidable", "비서가 거둘 수 있는 것은 질문과 승인뿐이다");
  }
  if (row.voided_at !== null) {
    throw new LedgerError("open_item_voided", `이미 거둔 확인할 사항이다 (${openItemId})`);
  }
  if (row.resolved_at !== null) {
    throw new LedgerError("open_item_already_resolved", "사용자가 답한 확인할 사항은 거둘 수 없다");
  }
  if (row.raised_by !== scope.actor.module) {
    throw new LedgerError(
      "open_item_not_own",
      `다른 모듈(${String(row.raised_by)})이 남긴 확인할 사항은 거둘 수 없다`,
    );
  }
  if (scope.reason === null) {
    throw new LedgerError("reason_required", "확인할 사항을 거둘 때는 사유를 적어야 한다");
  }
  scope.run(
    "UPDATE open_items SET voided_at = ?, voided_seq = ?, voided_reason = ? WHERE id = ?",
    scope.at,
    scope.seq,
    scope.reason,
    openItemId,
  );
  scope.record({
    target: { kind: "open_item", id: openItemId },
    requestId: String(row.request_id),
    before: { voidedAt: null },
    after: { voidedAt: scope.at },
  });
}

/**
 * 값 변경을 그 값을 쓰는 함수의 이름과 그 값 변경의 사유로 남기는 scope.
 * 쓰기 순번은 같아 한 쓰기임을 알 수 있다.
 * 그 쓰기가 남기는 변경 이력에는 건마다 그 답을 근거로 붙인다. 그 쓰기가 다른 값을 함께 바꿔 남긴 건
 * (사유를 거두면서 지워지는 계속하라는 지시처럼)에도 붙는다. 호출한 쪽이 단 근거는 그대로 둔다.
 */
function scopeFor(
  scope: WriteScope,
  action: FollowUpWrite["action"],
  reason: string | null,
  answer: EvidenceRef,
): WriteScope {
  const answered = JSON.stringify(answer);
  return {
    ...scope,
    action,
    reason,
    answer,
    record: (entry) => {
      const evidence = entry.evidence ?? [];
      return scope.record({
        ...entry,
        action,
        reason: entry.reason === undefined ? reason : entry.reason,
        evidence: evidence.some((ref) => JSON.stringify(ref) === answered)
          ? evidence
          : [...evidence, { ...answer }],
      });
    },
  };
}

type FollowUpInput = Record<string, unknown>;

/** 함께 바꾸는 쓰기 하나가 쓰는 대상. 종류와 식별자로 가린다. */
type FollowUpTarget = {
  /**
   * 대상의 종류. 요청과 작업, 보류, 연결은 식별자를 따로 쓰므로 식별자 문자열이 같아도 종류가 다르면 다른 대상이다.
   * `connection`은 새로 만드는 연결이다. 아직 식별자가 없어 기록, 요청, 작업, 역할로 가린다.
   */
  readonly kind: "request" | "task" | "hold" | "link" | "connection";
  readonly id: string;
};

type FollowUp = {
  /** 그 값을 쓰는 함수. 기록을 연결하고 옮기고 끊는 쓰기는 요청의 건에 적을 것을 `notes`에 모은다. */
  readonly write: (scope: WriteScope, input: never, notes: LinkNotes) => unknown;
  /**
   * 인자가 가리키는 대상. 한 대상에 같은 쓰기를 두 번 넣었는지 가리는 데 쓴다.
   * 식별자의 형태를 먼저 검사해 문자열로 얻는다. 문자열이 아니거나 빈 식별자는 직접 부를 때처럼 `invalid_argument`다.
   * 대상을 찾기 전에 인자에서 읽는다. 앞선 쓰기가 지운 대상(푼 보류)을 다시 가리켜도 같은 대상으로 본다.
   */
  readonly target: (input: FollowUpInput) => FollowUpTarget;
  /**
   * 대상이 속한 요청들. 모두 그 확인할 사항이 달린 요청이어야 한다. 없는 대상이면 그 대상의 오류를 던진다.
   */
  readonly requestIds: (scope: WriteScope, input: FollowUpInput) => string[];
  /**
   * 두 요청에 걸친 쓰기이면 true. 그 요청들 가운데 하나가 그 확인할 사항이 달린 요청이면 받는다.
   * 기록을 옮기는 쓰기가 그렇다. 그 요청의 기록을 옮겨 내는 것과 그 요청으로 옮겨 오는 것을 모두 받는다.
   */
  readonly acrossRequests?: true;
};

function requestTarget(input: FollowUpInput): FollowUpTarget {
  return { kind: "request", id: requiredText(input.requestId, "requestId") };
}

function taskTarget(input: FollowUpInput): FollowUpTarget {
  return { kind: "task", id: requiredText(input.taskId, "taskId") };
}

function linkTarget(input: FollowUpInput): FollowUpTarget {
  return { kind: "link", id: requiredText(input.linkId, "linkId") };
}

function requestOf(scope: WriteScope, input: FollowUpInput): string[] {
  return [String(existingRequest(scope, input.requestId).id)];
}

function requestOfTask(scope: WriteScope, input: FollowUpInput): string[] {
  return [String(existingTask(scope, input.taskId).request_id)];
}

/** 요청의 값을 쓰는 쓰기. 대상은 요청이다. */
function onRequest(write: FollowUp["write"]): FollowUp {
  return { write, target: requestTarget, requestIds: requestOf };
}

/** 작업의 값을 쓰는 쓰기. 대상은 작업이다. */
function onTask(write: FollowUp["write"]): FollowUp {
  return { write, target: taskTarget, requestIds: requestOfTask };
}

const givesTask = (input: FollowUpInput): boolean =>
  input.taskId !== undefined && input.taskId !== null;

const FOLLOW_UPS: Record<FollowUpWrite["action"], FollowUp> = {
  updateRequest: onRequest(updateRequest),
  setPriority: onRequest(setPriority),
  setOrder: onRequest(setOrder),
  updateTask: onTask(updateTask),
  completeTask: onTask(completeTask),
  cancelTask: onTask(cancelTask),
  setTurn: onTask(setTurn),
  clearTurn: onTask(clearTurn),
  // 보류를 거는 대상은 보류할 요청이고, 작업을 보류하면 그 작업이다. 요청과 작업이 모두 그 요청의 것이어야 한다.
  placeHold: {
    write: placeHold,
    target: (input) => (givesTask(input) ? taskTarget(input) : requestTarget(input)),
    requestIds: (scope, input) => [
      ...requestOf(scope, input),
      ...(givesTask(input) ? requestOfTask(scope, input) : []),
    ],
  },
  // 보류를 푸는 대상은 그 보류다. 보류가 속한 요청으로 확인한다.
  releaseHold: {
    write: releaseHold,
    target: (input) => ({ kind: "hold", id: requiredText(input.holdId, "holdId") }),
    requestIds: (scope, input) => [String(existingHold(scope, input.holdId).request_id)],
  },
  // 닫는 데 쓰는 쓰기의 대상은 요청이다. 답은 그 쓰기가 근거를 따로 달지 않고 채우는 확인의 근거가 된다.
  setEnding: onRequest(setEnding),
  confirmClosure: onRequest(confirmClosure),
  clearEnding: onRequest(clearEnding),
  closeRequest: onRequest(closeRequest),
  reopenRequest: onRequest(reopenRequest),
  setContinue: onTask(setContinue),
  // 기록을 연결하는 대상은 새로 만드는 연결이다. 그 요청에 연결하는 것만 받는다.
  linkRecord: {
    write: linkRecord,
    target: (input) => ({
      kind: "connection",
      id: JSON.stringify([
        requiredText(input.recordId, "recordId"),
        requiredText(input.requestId, "requestId"),
        input.taskId ?? null,
        input.role ?? null,
      ]),
    }),
    requestIds: requestOf,
  },
  // 기록을 옮기는 대상은 그 연결이다. 연결이 지금 속한 요청과 옮겨 갈 요청 가운데 하나가 그 요청이어야 한다.
  moveRecord: {
    write: moveRecord,
    target: linkTarget,
    requestIds: (scope, input) => [
      String(existingLink(scope, input.linkId).request_id),
      String(existingRequest(scope, input.toRequestId).id),
    ],
    acrossRequests: true,
  },
  // 연결을 끊는 대상은 그 연결이다. 그 요청의 연결만 끊는다.
  unlinkRecord: {
    write: unlinkRecord,
    target: linkTarget,
    requestIds: (scope, input) => [String(existingLink(scope, input.linkId).request_id)],
  },
};

/**
 * 확인할 사항에 답해 푼다. 사용자만 답하고, 이미 푼 것에 다시 답하면 거부한다.
 * 답에 따라 값을 바꿀 때는 답과 값 변경을 한 트랜잭션으로 저장하고, 값 변경의 변경 이력에 그 답을 근거로 남긴다.
 * 함께 바꿀 수 있는 것은 그 확인할 사항이 달린 요청과 그 요청의 작업이고, 한 대상에 같은 쓰기를 두 번 넣을 수 없다.
 * 답하면서 닫힘의 확인을 채우면, 근거를 따로 달지 않은 확인이 그 답으로 채워져 사용자 확인으로 남는다.
 */
export function resolveOpenItem(scope: WriteScope, input: ResolveOpenItemInput): void {
  const fields = checkedFields(input, "resolveOpenItem의 인자", [
    "openItemId",
    "answer",
    "answerKind",
    "changes",
  ]);
  if (scope.actor.kind !== "user") {
    throw new LedgerError("requires_user", "확인할 사항은 사용자만 답해 푼다");
  }
  const row = existingOpenItem(scope, fields.openItemId);
  const openItemId = String(row.id);
  const requestId = String(row.request_id);
  if (row.voided_at !== null) {
    throw new LedgerError("open_item_voided", "비서가 거둔 확인할 사항에는 답할 수 없다");
  }
  if (row.resolved_at !== null) {
    throw new LedgerError(
      "open_item_already_resolved",
      "이미 푼 확인할 사항에는 다시 답할 수 없다",
    );
  }
  // 대상을 적은 승인은 승인이나 거절로 답하고 글을 덧붙일 수 있다. 그 밖의 답은 글이다.
  const targeted = row.kind === "approval" && row.teammate !== null;
  let answer: string | null;
  let answerKind: AnswerKind | null = null;
  if (targeted) {
    answerKind = oneOf(fields.answerKind, "승인의 답(answerKind)", ANSWER_KINDS);
    answer = optionalText(fields.answer, "덧붙인 글(answer)");
  } else {
    if (fields.answerKind !== undefined) {
      throw new LedgerError(
        "invalid_argument",
        "승인이나 거절(answerKind)은 대상을 적은 승인에만 답한다",
      );
    }
    answer = requiredText(fields.answer, "답(answer)");
  }
  const followUps = everyItem(fields.changes, "함께 바꾸는 값(changes)");
  scope.run(
    "UPDATE open_items SET answer = ?, answer_kind = ?, resolved_at = ?, resolved_seq = ? WHERE id = ?",
    answer,
    answerKind,
    scope.at,
    scope.seq,
    openItemId,
  );
  scope.record({
    target: { kind: "open_item", id: openItemId },
    requestId,
    before: { answer: null, resolvedAt: null },
    after: {
      answer,
      ...(answerKind === null ? {} : { answerKind }),
      resolvedAt: scope.at,
    },
  });
  // 한 쓰기 안에서 대상과 쓰기 이름이 같은 변경 이력은 하나뿐이어야, 어느 쓰기에 단 근거인지 가릴 수 있다.
  const written = new Set<string>();
  // 기록 여럿을 연결하고 옮기고 끊어도 한 요청에 같은 쓰기 이름의 건은 하나다. 답 전체의 것을 모아 마지막에 남긴다.
  const notes = newLinkNotes();
  const answered: EvidenceRef = { kind: "answer", openItemId };
  for (const followUp of followUps) {
    const { action, input: followUpInput } = checkedFields(followUp, "함께 바꾸는 값", [
      "action",
      "input",
    ]);
    const name = oneOf(
      action,
      "함께 바꾸는 값의 쓰기(action)",
      Object.keys(FOLLOW_UPS) as FollowUpWrite["action"][],
    );
    if (
      typeof followUpInput !== "object" ||
      followUpInput === null ||
      Array.isArray(followUpInput)
    ) {
      throw new LedgerError("invalid_argument", "함께 바꾸는 값의 인자(input)는 객체여야 한다");
    }
    const { reason, evidence: given, ...rest } = followUpInput as Record<string, unknown>;
    const followUpWrite = FOLLOW_UPS[name];
    // 식별자를 검사해 얻은 뒤에 키를 만든다. 키는 쓰기 이름, 대상의 종류, 식별자다.
    const target = followUpWrite.target(rest);
    const key = JSON.stringify([name, target.kind, target.id]);
    if (written.has(key)) {
      throw new LedgerError(
        "duplicate_change",
        `답하면서 한 대상에 같은 쓰기를 두 번 넣을 수 없다 (${name}, ${target.kind} ${target.id})`,
      );
    }
    written.add(key);
    const touched = followUpWrite.requestIds(scope, rest);
    const inRequest = followUpWrite.acrossRequests
      ? touched.includes(requestId)
      : touched.every((id) => id === requestId);
    if (!inRequest) {
      throw new LedgerError(
        "change_outside_request",
        "답하면서 함께 바꿀 수 있는 것은 그 확인할 사항이 달린 요청과 그 요청의 작업뿐이다. 기록은 그 요청에서 옮겨 내거나 그 요청으로 옮겨 올 수 있다",
      );
    }
    // 그 답은 그 쓰기가 남기는 변경 이력에 근거로 붙는다. 호출한 쪽이 단 근거는 그대로 넘긴다.
    // 쓰기마다의 권한과 근거 검사는 그 쓰기가 한다.
    (followUpWrite.write as (scope: WriteScope, input: unknown, notes: LinkNotes) => unknown)(
      scopeFor(scope, name, checkedReason(reason), answered),
      given === undefined ? rest : { ...rest, evidence: given },
      notes,
    );
  }
  flushLinkNotes(scope, notes, (action, reason) =>
    scopeFor(scope, action as FollowUpWrite["action"], reason, answered),
  );
}

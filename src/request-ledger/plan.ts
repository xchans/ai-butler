// 다음 작업 판단의 기록. 비서가 요청의 다음 작업을 판단한 기준과 넘긴 답, 결과를 남긴다. 더하기만 하고 고치거나 지우지 않는다.
import type { Reader } from "./assignment-status.ts";
import { bundleBuilder, type CausedResult, causeOf, existingResult, recalled } from "./cause.ts";
import type { WriteScope } from "./changes.ts";
import { assertNotClosed, readEnding } from "./ending.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, distinctTexts, everyItem } from "./input.ts";
import { existingRequest } from "./lookup.ts";
import { type AttachedNoticeInput, checkedAttachedNotice, insertNotice } from "./notice.ts";
import {
  checkedOpenItem,
  insertOpenItem,
  OPEN_ITEM_FIELD_NAMES,
  type OpenItemFields,
} from "./open-item.ts";
import { type AddTaskInput, insertTask, preparedTask, TASK_FIELD_NAMES } from "./task.ts";

/** 판단의 결과로 더할 작업 하나. `addTask`의 인자에서 요청을 뺀 것이다. 요청은 기록의 요청이다. */
export type PlanTaskInput = Omit<AddTaskInput, "requestId">;

export type RecordPlanInput = {
  readonly requestId: string;
  /** 판단한 기준. 요청 조회의 `planBasisSeq`이다. 지금의 기준 순번과 다르면 쓰기 전체를 거부한다. */
  readonly basisSeq: number;
  /** 판단할 때 넘긴 사용자의 답들. 그 요청의 답한 확인할 사항이다. */
  readonly answers: readonly string[];
  /** 원인. 같은 원인으로 남긴 것이 이미 있으면 새로 만들지 않고 그 원인의 가장 나중 묶음을 돌려준다. */
  readonly cause?: string | null;
  /** 결과로 더할 작업들. 하나라도 규칙에 어긋나면 쓰기 전체를 거부한다. */
  readonly tasks?: readonly PlanTaskInput[];
  /** 결과로 남길 질문 하나. 종류는 질문이다. */
  readonly question?: OpenItemFields | null;
  /** 질문과 함께 남길 알릴 일. 질문이 있을 때만 받는다. */
  readonly notice?: AttachedNoticeInput | null;
};

export type RecordPlanResult = CausedResult;

/** 판단의 결과. 더한 작업들과 남긴 질문이다. 둘 다 없으면 더한 것이 없는 기록이다. */
export type PlanOutcome = {
  readonly tasks: readonly string[];
  readonly openItemId: string | null;
};

export type PlanView = {
  readonly id: string;
  /** 지금 속한 요청. 합쳐진 요청의 기록은 합쳐져 들어간 요청이다. */
  readonly requestId: string;
  readonly basisSeq: number;
  readonly answers: readonly string[];
  readonly outcome: PlanOutcome;
  readonly cause: string | null;
  readonly createdAt: string;
  readonly createdSeq: number;
};

/**
 * 다음 작업 판단의 기준 순번. 요청의 작업이 바뀐 순번, 맡긴 범위가 바뀐 순번, 약속한 결과가 바뀐 순번과, 이 요청의 약속한 일에
 * 대한 가장 나중 확인 내용의 순번 가운데 가장 큰 값이다. 합쳐 온 요청의 약속한 일에 대한 확인 내용은 세지 않는다.
 */
export function planBasisSeq(read: Reader, requestId: string): number {
  const row = read.get(
    `SELECT max(
        coalesce(requests.tasks_seq, 0),
        coalesce(requests.delegation_seq, 0),
        coalesce(requests.promise_seq, 0),
        coalesce((SELECT max(created_seq) FROM checks
                   WHERE checks.request_id = requests.id AND checks.task_id IS NULL), 0)
      ) AS seq
       FROM requests WHERE id = ?`,
    requestId,
  );
  return Number(row?.seq ?? 0);
}

/**
 * 다음 작업 판단의 기록을 남긴다. 비서만 쓴다. 결과로 더할 작업들과 질문 하나와 그 알릴 일을 기록과 한 쓰기로 저장한다.
 * 원인을 적었고 같은 원인으로 남긴 것이 이미 있으면 새로 쓸 때의 검사 없이 그 묶음을 돌려준다. 기록이 든 묶음은 그 질문을
 * 거둬도 다시 만들지 않는다. 닫힌 요청, 끝내기로 정한 요청, 요청 전체를 보류한 요청에는 남길 수 없다.
 */
export function recordPlan(scope: WriteScope, input: RecordPlanInput): RecordPlanResult {
  if (scope.actor.kind !== "assistant") {
    throw new LedgerError("requires_assistant", "다음 작업 판단의 기록은 비서만 남긴다");
  }
  const { cause, existing } = recalled(scope, input, "recordPlan의 인자");
  if (existing !== undefined) {
    return existingResult(existing);
  }
  const fields = checkedFields(input, "recordPlan의 인자", [
    "requestId",
    "basisSeq",
    "answers",
    "cause",
    "tasks",
    "question",
    "notice",
  ]);
  const request = existingRequest(scope, fields.requestId);
  const requestId = String(request.id);
  const basisSeq = fields.basisSeq;
  if (typeof basisSeq !== "number" || !Number.isSafeInteger(basisSeq)) {
    throw new LedgerError("invalid_argument", "판단한 기준(basisSeq)은 정수다");
  }
  if (fields.answers === undefined) {
    throw new LedgerError("invalid_argument", "넘긴 답(answers)을 적는다. 없으면 빈 목록이다");
  }
  const answers = distinctTexts(fields.answers, "넘긴 답(answers)");
  const taskInputs = fields.tasks === undefined ? [] : everyItem(fields.tasks, "더할 작업(tasks)");
  const questionFields =
    fields.question === undefined || fields.question === null
      ? null
      : checkedFields(fields.question, "남길 질문(question)", OPEN_ITEM_FIELD_NAMES);
  const notice = checkedAttachedNotice(fields.notice);
  if (notice !== null && questionFields === null) {
    throw new LedgerError("invalid_argument", "알릴 일(notice)은 질문과 함께만 남긴다");
  }

  assertNotClosed(request);
  const ending = readEnding(scope, requestId);
  if (ending !== null) {
    throw new LedgerError(
      "ending_in_effect",
      `끝내기로 정한 요청에는 다음 작업 판단을 남기지 않는다 (${requestId}, ${ending.reason})`,
    );
  }
  if (
    scope.get("SELECT 1 FROM holds WHERE request_id = ? AND task_id IS NULL", requestId) !==
    undefined
  ) {
    throw new LedgerError(
      "request_on_hold",
      `요청 전체를 보류한 요청에는 다음 작업 판단을 남기지 않는다 (${requestId})`,
    );
  }
  const current = planBasisSeq(scope, requestId);
  if (basisSeq !== current) {
    throw new LedgerError(
      "plan_basis_stale",
      `판단한 기준(${basisSeq})이 지금의 기준 순번(${current})과 다르다. 요청을 다시 조회해 판단한다`,
    );
  }
  for (const openItemId of answers) {
    const item = scope.get(
      "SELECT request_id, resolved_at, voided_at FROM open_items WHERE id = ?",
      openItemId,
    );
    if (item === undefined) {
      throw new LedgerError("open_item_not_found", `확인할 사항이 없다 (${openItemId})`);
    }
    if (item.request_id !== requestId || item.resolved_at === null || item.voided_at !== null) {
      throw new LedgerError(
        "plan_answer_invalid",
        `넘긴 답은 그 요청의 사용자가 답한 확인할 사항이어야 한다 (${openItemId})`,
      );
    }
  }
  const drafts = taskInputs.map((task) =>
    preparedTask(scope, requestId, checkedFields(task, "더할 작업", TASK_FIELD_NAMES)),
  );
  const questionDraft =
    questionFields === null ? null : checkedOpenItem(scope, requestId, "question", questionFields);

  const bundle = bundleBuilder(scope, cause);
  const tasks = drafts.map((draft) => {
    const id = insertTask(scope, draft);
    bundle.add("task", id);
    return id;
  });
  let openItemId: string | null = null;
  if (questionDraft !== null) {
    openItemId = insertOpenItem(scope, questionDraft, cause);
    bundle.add("open_item", openItemId);
    if (notice !== null) {
      const noticeId = insertNotice(
        scope,
        { requestId, taskId: questionDraft.taskId, openItemId, ...notice },
        cause,
      );
      bundle.add("notice", noticeId);
    }
  }
  const id = scope.newId();
  const outcome: PlanOutcome = { tasks, openItemId };
  scope.run(
    `INSERT INTO plans (id, request_id, basis_seq, answers, outcome, created_at, created_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    basisSeq,
    JSON.stringify(answers),
    JSON.stringify(outcome),
    scope.at,
    scope.seq,
  );
  bundle.add("plan", id);
  scope.record({
    target: { kind: "plan", id },
    requestId,
    before: null,
    after: {
      basisSeq,
      answers: [...answers],
      outcome: { tasks: [...tasks], openItemId },
      ...(cause === null ? {} : { cause }),
    },
  });
  return bundle.result(id);
}

/** 그 요청에 지금 있는 다음 작업 판단의 기록들. 남긴 순서다. */
export function planViews(read: Reader, requestId: string): PlanView[] {
  return read
    .all("SELECT * FROM plans WHERE request_id = ? ORDER BY created_seq, rowid", requestId)
    .map((row) => ({
      id: String(row.id),
      requestId: String(row.request_id),
      basisSeq: Number(row.basis_seq),
      answers: JSON.parse(String(row.answers)) as string[],
      outcome: JSON.parse(String(row.outcome)) as PlanOutcome,
      cause: causeOf(read, "plan", String(row.id)),
      createdAt: String(row.created_at),
      createdSeq: Number(row.created_seq),
    }));
}

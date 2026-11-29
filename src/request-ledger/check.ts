// 확인 내용. 비서가 근거를 기대에 대조한 기록이고, 보고 근거를 쓰기에 달 수 있는지 가리는 데 쓴다.
import type { Row, WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedEvidence, evidenceJson, evidenceKey } from "./evidence.ts";
import { checkedFields, oneOf, optionalText } from "./input.ts";
import { existingRequest, existingTask } from "./lookup.ts";
import type { EvidenceInput, EvidenceRef } from "./types.ts";

export const CHECK_VERDICTS = ["met", "unmet"] as const;

/** 판정. 확인됨(`met`)과 부족(`unmet`)이다. */
export type CheckVerdict = (typeof CHECK_VERDICTS)[number];

export type RecordCheckInput = {
  /** 대상이 작업이면 그 작업. `requestId`와 함께 적지 않는다. */
  readonly taskId?: string;
  /** 대상이 요청의 약속한 일이면 그 요청. `taskId`와 함께 적지 않는다. */
  readonly requestId?: string;
  readonly verdict: CheckVerdict;
  /** 부족한 점. */
  readonly shortfall?: string | null;
  /** 본 근거. 판본과 보고 근거이고 하나는 있어야 한다. */
  readonly evidence: readonly EvidenceInput[];
  /** 대상으로 삼은 결과 보고. 작업에 대한 확인 내용에만, 그 작업의 배정에 온 결과 보고를 적는다. */
  readonly resultReportId?: string | null;
};

export type RecordCheckResult = { readonly id: string };

/** 판정으로 세는 가장 나중 확인 내용. 본 근거는 종류와 식별자를 함께 적은 열쇠(`evidenceKey`)로 모은다. */
export type CountedCheck = {
  readonly id: string;
  readonly verdict: CheckVerdict;
  readonly seen: ReadonlySet<string>;
};

function refKey(ref: EvidenceRef): string | null {
  if (ref.kind === "revision") {
    return evidenceKey("revision", ref.revisionId);
  }
  if (ref.kind === "artifact") {
    return evidenceKey("artifact", ref.artifactId);
  }
  return null;
}

function countedCheck(scope: WriteScope, row: Row | undefined): CountedCheck | undefined {
  if (row === undefined) {
    return undefined;
  }
  const id = String(row.id);
  const seen = scope
    .all("SELECT kind, ref_id FROM check_evidence WHERE check_id = ? ORDER BY position", id)
    .map((evidence) =>
      evidenceKey(evidence.kind === "artifact" ? "artifact" : "revision", String(evidence.ref_id)),
    );
  return { id, verdict: row.verdict as CheckVerdict, seen: new Set(seen) };
}

/**
 * 작업의 판정. 그 작업의 할 일이 마지막으로 바뀐 뒤에 남긴 확인 내용 가운데 가장 나중 것이다.
 * 할 일이 바뀌기 전에 남긴 확인 내용은 판정으로 세지 않는다. 앞뒤는 쓰기 순번으로 가린다.
 */
export function latestTaskCheck(scope: WriteScope, task: Row): CountedCheck | undefined {
  return countedCheck(
    scope,
    scope.get(
      `SELECT * FROM checks WHERE task_id = ? AND created_seq > ?
        ORDER BY created_seq DESC, rowid DESC LIMIT 1`,
      String(task.id),
      Number(task.work_seq),
    ),
  );
}

/**
 * 요청의 약속한 일의 판정. 해 주기로 한 일이 마지막으로 바뀐 뒤에 그 요청에 남긴 확인 내용 가운데 가장 나중 것이다.
 * 합쳐 온 요청의 약속한 일에 남긴 확인 내용은 세지 않는다.
 */
export function latestPromiseCheck(scope: WriteScope, request: Row): CountedCheck | undefined {
  return countedCheck(
    scope,
    scope.get(
      `SELECT * FROM checks WHERE request_id = ? AND task_id IS NULL AND created_seq > ?
        ORDER BY created_seq DESC, rowid DESC LIMIT 1`,
      String(request.id),
      typeof request.promise_work_seq === "number" ? request.promise_work_seq : 0,
    ),
  );
}

/**
 * 비서가 작업을 완료로 쓰거나 "약속한 일이 이루어졌다"는 확인을 채울 때 그 대상의 판정이 허락하는지 본다.
 * - 보고 근거는 가장 나중 판정이 확인됨이고, 그 확인 내용이 본 근거에 그 보고 근거가 들어 있을 때만 단다.
 * - 가장 나중 판정이 부족이면 그 확인 내용이 본 근거만으로는 쓸 수 없다. 보지 않은 근거가 하나는 있어야 한다.
 */
export function assertVerdictAllows(
  check: CountedCheck | undefined,
  refs: readonly EvidenceRef[],
): void {
  const artifacts = refs.flatMap((ref) => (ref.kind === "artifact" ? [refKey(ref) as string] : []));
  if (
    artifacts.length > 0 &&
    (check === undefined ||
      check.verdict !== "met" ||
      artifacts.some((key) => !check.seen.has(key)))
  ) {
    throw new LedgerError(
      "artifact_unchecked",
      "보고 근거는 그 대상의 가장 나중 판정이 확인됨이고 그 확인 내용이 본 근거일 때만 달 수 있다",
    );
  }
  if (check?.verdict === "unmet") {
    const keys = refs.map(refKey).filter((key): key is string => key !== null);
    if (keys.every((key) => check.seen.has(key))) {
      throw new LedgerError(
        "check_unmet",
        "가장 나중 판정이 부족이면 그 확인 내용이 본 근거만으로는 쓸 수 없다. 그 뒤의 근거를 단다",
      );
    }
  }
}

/** 대상으로 삼은 결과 보고를 확인한다. 그 작업의 배정(끝났거나 중단된 것도)에 온 결과 보고여야 한다. */
function checkedResultReport(
  scope: WriteScope,
  value: unknown,
  taskId: string | null,
): string | null {
  const reportId = optionalText(value, "대상으로 삼은 결과 보고(resultReportId)");
  if (reportId === null) {
    return null;
  }
  if (taskId === null) {
    throw new LedgerError(
      "result_report_invalid",
      "약속한 일에 대한 확인 내용에는 대상으로 삼은 결과 보고를 적지 않는다",
    );
  }
  const report = scope.get(
    `SELECT reports.kind, assignments.task_id
       FROM reports JOIN assignments ON assignments.id = reports.assignment_id
      WHERE reports.id = ?`,
    reportId,
  );
  if (report === undefined) {
    throw new LedgerError("report_not_found", `보고가 없다 (${reportId})`);
  }
  if (report.kind !== "result" || report.task_id !== taskId) {
    throw new LedgerError(
      "result_report_invalid",
      "대상으로 삼은 결과 보고는 그 작업의 배정에 온 결과 보고여야 한다",
    );
  }
  return reportId;
}

/**
 * 확인 내용을 남긴다. 비서만 남기고, 더하기만 한다. 대상은 작업 하나이거나 요청의 약속한 일이고,
 * 본 근거(판본과 보고 근거)가 하나는 있어야 한다.
 */
export function recordCheck(scope: WriteScope, input: RecordCheckInput): RecordCheckResult {
  const fields = checkedFields(input, "recordCheck의 인자", [
    "taskId",
    "requestId",
    "verdict",
    "shortfall",
    "evidence",
    "resultReportId",
  ]);
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "확인 내용은 비서만 남긴다");
  }
  if ((fields.taskId === undefined) === (fields.requestId === undefined)) {
    throw new LedgerError(
      "invalid_argument",
      "확인 내용의 대상은 작업(taskId)이나 요청의 약속한 일(requestId) 가운데 하나만 적는다",
    );
  }
  const task = fields.taskId === undefined ? null : existingTask(scope, fields.taskId);
  const requestId =
    task === null ? String(existingRequest(scope, fields.requestId).id) : String(task.request_id);
  const verdict = oneOf(fields.verdict, "판정(verdict)", CHECK_VERDICTS);
  const shortfall = optionalText(fields.shortfall, "부족한 점(shortfall)");
  const evidence = checkedEvidence(scope, fields.evidence, { artifacts: true });
  if (evidence.refs.length === 0) {
    throw new LedgerError("evidence_required", "확인 내용에는 본 근거가 하나는 있어야 한다");
  }
  const taskId = task === null ? null : String(task.id);
  const resultReportId = checkedResultReport(scope, fields.resultReportId, taskId);

  const id = scope.newId();
  scope.run(
    `INSERT INTO checks
       (id, request_id, task_id, verdict, shortfall, result_report_id, created_at, created_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    requestId,
    taskId,
    verdict,
    shortfall,
    resultReportId,
    scope.at,
    scope.seq,
  );
  evidence.refs.forEach((ref, position) => {
    scope.run(
      "INSERT INTO check_evidence (check_id, position, kind, ref_id) VALUES (?, ?, ?, ?)",
      id,
      position,
      ref.kind,
      ref.kind === "revision" ? ref.revisionId : ref.kind === "artifact" ? ref.artifactId : "",
    );
  });
  scope.record({
    target: { kind: "check", id },
    requestId,
    before: null,
    after: { requestId, taskId, verdict, shortfall, resultReportId },
    evidence: evidenceJson(evidence),
  });
  return { id };
}

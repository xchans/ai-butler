// 배정. 작업 하나를 팀원 한 명에게 맡긴 기록이다. 배정과 처음 지시를 한 쓰기로 만들고, 배정을 조회한다.

import {
  dbReader,
  type Reader,
  taskBlockers,
  type UnresumableReason,
  unresumableReasons,
} from "./assignment-status.ts";
import type { Row, WriteScope } from "./changes.ts";
import { inReadTransaction, type LedgerDb } from "./db.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, everyItem, oneOf, requiredText } from "./input.ts";
import {
  type CitedRef,
  checkedCited,
  type FirstInstructionInput,
  type InstructionKind,
  insertInstruction,
} from "./instruction.ts";
import { existingTask } from "./lookup.ts";
import { checkedParty, partyKey, storedParty } from "./party.ts";
import { assignTeammate } from "./task.ts";
import type { JsonValue, Party } from "./types.ts";

/** 팀원의 주체. 종류는 에이전트이고, 출처는 `teammates`이며, 명부의 식별자를 담는다. */
export const TEAMMATE_SOURCE = "teammates";

export const PERMIT_BASES = ["grant", "approval"] as const;

/** 넘긴 허용 항목 하나. 명부의 식별자와 판본, 근거(부여의 식별자나 승인인 확인할 사항의 식별자)다. */
export type Permit = {
  readonly permitId: string;
  readonly version: number;
  readonly basis: { readonly kind: (typeof PERMIT_BASES)[number]; readonly id: string };
};

export type AssignTaskInput = {
  /** 배정의 식별자. 부르는 쪽이 줄 수 있다. 같은 식별자의 배정이 이미 있으면 그것을 돌려준다. */
  readonly assignmentId?: string;
  readonly taskId: string;
  readonly teammate: Party;
  /** 할 일. */
  readonly work: string;
  /** 기대한 결과. */
  readonly expected: string;
  readonly permits: readonly Permit[];
  /** 권한 범위. `agent-runtime`이 정한 정규 형태를 그대로 받는다. 키를 정렬한 JSON으로 저장한다. */
  readonly scope: JsonValue;
  /** 실행 설정. 넘겨받은 대로 저장한다. */
  readonly execution: JsonValue;
  /** 작업 폴더. */
  readonly workspace: string;
  /** 팀원과 허용 항목을 고를 때 본 맡긴 범위와 그 내용의 순번. 지금 것과 다르면 거부한다. */
  readonly delegationId: string;
  readonly delegationContentSeq: number;
  /** 이어받을 배정. 같은 작업의 끝났거나 중단된 배정 하나다. */
  readonly succeeds?: string | null;
  /** 처음 지시. 없으면 거부한다. */
  readonly instruction: FirstInstructionInput;
};

export type AssignTaskResult = {
  readonly id: string;
  /** 이 쓰기가 새로 만들었는지. 같은 식별자로 다시 부르면 false다. */
  readonly created: boolean;
  /** 처음 지시의 식별자. */
  readonly instructionId: string;
};

export type AssignmentStatus = "active" | "ended" | "stopped";

export type StopKind = "end" | "stop";

/** 멈추는 사유. */
export type StopRequestView = {
  readonly kind: StopKind;
  readonly reasons: readonly string[];
  readonly note: string | null;
  /** 다음 배정에 더할 허용 항목들. */
  readonly addPermits: readonly Permit[];
  readonly requestedAt: string;
  readonly requestedSeq: number;
};

export type InstructionView = {
  readonly id: string;
  readonly kind: InstructionKind;
  readonly content: string;
  /** 답이면 어느 보고에 대한 답인지. */
  readonly reportId: string | null;
  /** 인용한 근거. */
  readonly cited: readonly CitedRef[];
  readonly createdAt: string;
  readonly createdSeq: number;
  /** 세션에 전하지 못했다고 표시한 지시인지. */
  readonly undelivered: boolean;
};

export type ArtifactView = {
  readonly id: string;
  readonly reportId: string;
  readonly title: string;
  readonly content: string;
  /** 어디서 확인했는지. */
  readonly source: string | null;
  /** 그 보고를 받은 시각. 시각을 따질 때 판본의 원본 시각처럼 쓴다. */
  readonly receivedAt: string;
};

export type ReportKind = "progress" | "question" | "result";

export type ReportView = {
  readonly id: string;
  readonly kind: ReportKind;
  readonly content: string;
  /** 처음 받은 시각. */
  readonly receivedAt: string;
  readonly receivedSeq: number;
  /** 보고 근거들. 보고에 붙은 순서다. */
  readonly artifacts: readonly ArtifactView[];
};

/** 배정 조회와 요청 조회가 함께 돌려주는 배정의 값. */
export type AssignmentFields = {
  readonly id: string;
  /** 그 작업이 지금 속한 요청. */
  readonly requestId: string;
  readonly taskId: string;
  readonly teammate: Party;
  readonly work: string;
  readonly expected: string;
  readonly permits: readonly Permit[];
  readonly scope: JsonValue;
  readonly execution: JsonValue;
  readonly workspace: string;
  /** 배정할 때 그 작업이 따르던 맡긴 범위와 그 내용의 순번. */
  readonly delegationId: string;
  readonly delegationContentSeq: number;
  readonly status: AssignmentStatus;
  /** 이어받은 배정. 없으면 null. */
  readonly succeeds: string | null;
  /** 이어받은 배정의 팀원과 그때 넘긴 권한 범위. 이어받지 않았으면 null. */
  readonly succeeded: {
    readonly id: string;
    readonly teammate: Party;
    readonly scope: JsonValue;
  } | null;
  readonly createdAt: string;
  readonly createdSeq: number;
  /** 이어 갈 수 없는 사유들. 진행 중인 배정에만 계산하고, 비어 있으면 이어 갈 수 있다. */
  readonly unresumable: readonly UnresumableReason[];
  /** 멈추는 사유. 적지 않았으면 null. */
  readonly stopRequest: StopRequestView | null;
  /** 끝내거나 중단한 시각과 쓰기 순번. 진행 중이면 null. */
  readonly closedAt: string | null;
  readonly closedSeq: number | null;
  /** 마지막 지시의 종류와 시각. */
  readonly lastInstruction: { readonly kind: InstructionKind; readonly at: string } | null;
  /** 마지막 보고의 종류와 시각. */
  readonly lastReport: { readonly kind: ReportKind; readonly at: string } | null;
};

/** 배정 조회(`listAssignments`)가 돌려주는 지시 하나. 식별자, 종류, 남긴 순번이다. 내용은 요청 조회에서 본다. */
export type InstructionSummary = {
  readonly id: string;
  readonly kind: InstructionKind;
  readonly createdSeq: number;
};

/**
 * 배정 조회(`listAssignments`)의 배정. `coordination`이 다음에 할 일을 고르는 데 쓰므로 지시는 식별자와 종류,
 * 남긴 순번만, 보고는 마지막 보고의 종류와 시각만 돌려준다. 지시와 보고, 보고 근거의 내용은 요청 조회에서 본다.
 */
export type AssignmentSummary = AssignmentFields & {
  /** 지시들. 더한 순서다. */
  readonly instructions: readonly InstructionSummary[];
};

/** 요청 조회의 배정. 그 배정의 지시와 보고, 보고 근거를 내용과 함께 돌려준다. */
export type AssignmentView = AssignmentFields & {
  /** 지시들. 더한 순서다. */
  readonly instructions: readonly InstructionView[];
  /** 보고들. 받은 순서다. */
  readonly reports: readonly ReportView[];
};

export type ListAssignmentsFilter = {
  /** 그 배정 하나. 끝났거나 중단된 배정도 돌려준다. */
  readonly assignmentId?: string;
  /** 그 요청(합쳐졌으면 합쳐져 들어간 요청)에 지금 있는 작업의 진행 중인 배정. */
  readonly requestId?: string;
  /** 그 작업의 진행 중인 배정. */
  readonly taskId?: string;
};

/** 키를 정렬한 JSON. 같은 권한 범위인지 이 문자열이 같은지로 가린다. */
export function canonicalJson(value: JsonValue): string {
  const sorted = (item: JsonValue): JsonValue => {
    if (Array.isArray(item)) {
      return item.map(sorted);
    }
    if (item !== null && typeof item === "object") {
      const record = item as { readonly [key: string]: JsonValue };
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, sorted(record[key] as JsonValue)]),
      );
    }
    return item;
  };
  return JSON.stringify(sorted(value));
}

/**
 * JSON으로 저장할 수 있는 값인지 확인한다. 자기를 품는(순환하는) 배열이나 객체는 JSON으로 적을 수 없어 거부한다.
 * 같은 하위 객체를 여러 곳에서 가리키는 것은 순환이 아니어서 받는다. 지금 내려온 길에 있는 것만 조상으로 본다.
 */
function checkedJson(value: unknown, what: string): JsonValue {
  const ancestors = new Set<object>();
  const valid = (item: unknown): boolean => {
    if (item === null || typeof item === "string" || typeof item === "boolean") {
      return true;
    }
    if (typeof item === "number") {
      return Number.isFinite(item);
    }
    const isArray = Array.isArray(item);
    if (
      !isArray &&
      (typeof item !== "object" || Object.getPrototypeOf(item) !== Object.prototype)
    ) {
      return false;
    }
    const container = item as object;
    if (ancestors.has(container)) {
      return false;
    }
    ancestors.add(container);
    const children = isArray
      ? Array.from(container as ArrayLike<unknown>)
      : Object.values(container);
    const ok = children.every(valid);
    ancestors.delete(container);
    return ok;
  };
  if (value === undefined || !valid(value)) {
    throw new LedgerError(
      "invalid_argument",
      `${what}은(는) JSON으로 적을 수 있는 값이어야 한다. 순환하는 값은 적을 수 없다`,
    );
  }
  return value as JsonValue;
}

/** 팀원의 주체를 확인한다. 종류는 에이전트, 출처는 `teammates`이고 명부의 식별자가 있어야 한다. */
function checkedTeammate(value: unknown): Party {
  const party = checkedParty(value, "팀원(teammate)");
  if (
    party.kind !== "agent" ||
    party.source !== TEAMMATE_SOURCE ||
    party.externalId === undefined
  ) {
    throw new LedgerError(
      "invalid_party",
      `팀원은 종류가 에이전트이고 출처가 ${TEAMMATE_SOURCE}이며 명부의 식별자가 있는 주체다`,
    );
  }
  return party;
}

/**
 * 허용 항목들을 확인한다. 승인을 근거로 든 것은 그 확인할 사항이 있고 종류가 승인이어야 한다.
 * 그 승인이 지금도 유효한지는 따지지 않는다.
 */
export function checkedPermits(scope: WriteScope, value: unknown, what: string): Permit[] {
  if (value === undefined) {
    throw new LedgerError("invalid_argument", `${what}을(를) 적는다. 없으면 빈 목록이다`);
  }
  return everyItem(value, what).map((item): Permit => {
    const fields = checkedFields(item, `${what}의 항목`, ["permitId", "version", "basis"]);
    const permitId = requiredText(fields.permitId, "허용 항목의 식별자(permitId)");
    const version = fields.version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
      throw new LedgerError("invalid_argument", "허용 항목의 판본(version)은 0 이상의 정수다");
    }
    const basis = checkedFields(fields.basis, "허용 항목의 근거(basis)", ["kind", "id"]);
    const kind = oneOf(basis.kind, "근거의 종류(kind)", PERMIT_BASES);
    const id = requiredText(basis.id, "근거의 식별자(id)");
    if (kind === "approval") {
      const item = scope.get("SELECT kind FROM open_items WHERE id = ?", id);
      if (item === undefined) {
        throw new LedgerError("open_item_not_found", `근거로 든 승인이 없다 (${id})`);
      }
      if (item.kind !== "approval") {
        throw new LedgerError("invalid_argument", `근거로 든 확인할 사항이 승인이 아니다 (${id})`);
      }
    }
    return { permitId, version, basis: { kind, id } };
  });
}

function assignmentSnapshot(row: {
  readonly taskId: string;
  readonly teammate: Party;
  readonly work: string;
  readonly expected: string;
  readonly permits: readonly Permit[];
  readonly scope: string;
  readonly execution: string;
  readonly workspace: string;
  readonly delegationId: string;
  readonly delegationContentSeq: number;
  readonly succeeds: string | null;
}): { [key: string]: JsonValue } {
  return {
    taskId: row.taskId,
    teammate: { ...row.teammate },
    work: row.work,
    expected: row.expected,
    permits: row.permits.map((permit) => ({ ...permit, basis: { ...permit.basis } })),
    scope: JSON.parse(row.scope) as JsonValue,
    execution: JSON.parse(row.execution) as JsonValue,
    workspace: row.workspace,
    delegationId: row.delegationId,
    delegationContentSeq: row.delegationContentSeq,
    status: "active",
    succeeds: row.succeeds,
  };
}

/**
 * 배정과 처음 지시를 한 쓰기로 만든다. 비서만 쓴다.
 * - 같은 식별자의 배정이 이미 있으면 새로 만들지 않고 있던 것을 돌려준다. 이때는 새로 만들 때의 검사를 하지 않는다.
 *   그 배정이 다른 작업의 것이면 거부한다.
 * - 맡긴 작업이고, 진행 중인 배정이 없으며, 이어 갈 수 없는 사유가 하나도 없는 작업에만 만든다.
 * - 판단할 때 본 맡긴 범위와 그 내용의 순번이 그 작업이 지금 따르는 것과 같아야 한다.
 * - 이어받는 배정은 같은 작업의 끝났거나 중단된 배정 하나이고, 한 배정을 이어받는 배정은 하나다.
 * - 배정을 만들면 그 작업의 담당이 그 팀원이 된다. 작업의 상태는 바꾸지 않는다.
 */
export function assignTask(scope: WriteScope, input: AssignTaskInput): AssignTaskResult {
  const fields = checkedFields(input, "assignTask의 인자", [
    "assignmentId",
    "taskId",
    "teammate",
    "work",
    "expected",
    "permits",
    "scope",
    "execution",
    "workspace",
    "delegationId",
    "delegationContentSeq",
    "succeeds",
    "instruction",
  ]);
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "배정은 비서만 만든다");
  }
  const task = existingTask(scope, fields.taskId);
  const taskId = String(task.id);
  if (fields.assignmentId !== undefined) {
    const assignmentId = requiredText(fields.assignmentId, "배정의 식별자(assignmentId)");
    const existing = scope.get("SELECT * FROM assignments WHERE id = ?", assignmentId);
    if (existing !== undefined) {
      if (existing.task_id !== taskId) {
        throw new LedgerError(
          "assignment_conflict",
          `같은 식별자의 배정이 다른 작업의 것이다 (${assignmentId})`,
        );
      }
      const first = scope.get(
        "SELECT id FROM instructions WHERE assignment_id = ? AND kind = 'first'",
        assignmentId,
      );
      return { id: assignmentId, created: false, instructionId: String(first?.id) };
    }
  }
  if (fields.instruction === undefined || fields.instruction === null) {
    throw new LedgerError("first_instruction_required", "배정은 처음 지시와 함께 만든다");
  }
  const instruction = checkedFields(fields.instruction, "처음 지시(instruction)", [
    "content",
    "cited",
  ]);
  const content = requiredText(instruction.content, "처음 지시의 내용(content)");
  const cited = checkedCited(scope, instruction.cited);
  const teammate = checkedTeammate(fields.teammate);
  const work = requiredText(fields.work, "할 일(work)");
  const expected = requiredText(fields.expected, "기대한 결과(expected)");
  const permits = checkedPermits(scope, fields.permits, "넘긴 허용 항목(permits)");
  const permissionScope = canonicalJson(checkedJson(fields.scope, "권한 범위(scope)"));
  const execution = JSON.stringify(checkedJson(fields.execution, "실행 설정(execution)"));
  const workspace = requiredText(fields.workspace, "작업 폴더(workspace)");
  const delegationId = requiredText(fields.delegationId, "판단할 때 본 맡긴 범위(delegationId)");
  const contentSeq = fields.delegationContentSeq;
  if (typeof contentSeq !== "number" || !Number.isSafeInteger(contentSeq)) {
    throw new LedgerError(
      "invalid_argument",
      "판단할 때 본 맡긴 범위의 내용 순번(delegationContentSeq)은 정수다",
    );
  }
  const succeeds =
    fields.succeeds === undefined || fields.succeeds === null
      ? null
      : requiredText(fields.succeeds, "이어받을 배정(succeeds)");

  const blockers = taskBlockers(scope, task);
  if (blockers.length > 0) {
    throw new LedgerError(
      "assignment_blocked",
      `배정을 만들 수 없는 작업이다 (${blockers.join(", ")})`,
      blockers,
    );
  }
  const current = scope.get(
    "SELECT content_seq FROM delegations WHERE id = ?",
    String(task.delegation_id),
  );
  if (task.delegation_id !== delegationId || Number(current?.content_seq) !== contentSeq) {
    throw new LedgerError(
      "delegation_mismatch",
      "판단할 때 본 맡긴 범위나 그 내용의 순번이 그 작업이 지금 따르는 것과 다르다. 다시 판단한다",
    );
  }
  if (succeeds !== null) {
    const previous = scope.get("SELECT * FROM assignments WHERE id = ?", succeeds);
    if (previous === undefined) {
      throw new LedgerError("assignment_not_found", `이어받을 배정이 없다 (${succeeds})`);
    }
    const taken = scope.get("SELECT id FROM assignments WHERE succeeds = ?", succeeds);
    if (previous.task_id !== taskId || previous.status === "active" || taken !== undefined) {
      throw new LedgerError(
        "succession_invalid",
        "이어받을 수 있는 배정은 같은 작업의 끝났거나 중단된 배정이고, 다른 배정이 아직 이어받지 않은 것이다",
      );
    }
  }
  const active = scope.get(
    "SELECT id FROM assignments WHERE task_id = ? AND status = 'active'",
    taskId,
  );
  if (active !== undefined) {
    throw new LedgerError(
      "assignment_active",
      `그 작업에는 진행 중인 배정이 이미 있다 (${String(active.id)})`,
    );
  }

  const id =
    fields.assignmentId === undefined
      ? scope.newId()
      : requiredText(fields.assignmentId, "배정의 식별자(assignmentId)");
  const requestId = String(task.request_id);
  scope.run(
    `INSERT INTO assignments
       (id, task_id, teammate, teammate_key, work, expected, permits, scope, execution, workspace,
        delegation_id, delegation_content_seq, status, succeeds, created_at, created_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    id,
    taskId,
    JSON.stringify(teammate),
    partyKey(teammate),
    work,
    expected,
    JSON.stringify(permits),
    permissionScope,
    execution,
    workspace,
    delegationId,
    contentSeq,
    succeeds,
    scope.at,
    scope.seq,
  );
  scope.record({
    target: { kind: "assignment", id },
    requestId,
    before: null,
    after: assignmentSnapshot({
      taskId,
      teammate,
      work,
      expected,
      permits,
      scope: permissionScope,
      execution,
      workspace,
      delegationId,
      delegationContentSeq: contentSeq,
      succeeds,
    }),
  });
  const instructionId = insertInstruction(
    scope,
    { id, requestId },
    { kind: "first", content, reportId: null, cited },
  );
  assignTeammate(scope, task, teammate);
  return { id, created: true, instructionId };
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function reportViews(read: Reader, assignmentId: string): ReportView[] {
  return read
    .all("SELECT * FROM reports WHERE assignment_id = ? ORDER BY received_seq, rowid", assignmentId)
    .map((report) => {
      const reportId = String(report.id);
      return {
        id: reportId,
        kind: report.kind as ReportKind,
        content: String(report.content),
        receivedAt: String(report.received_at),
        receivedSeq: Number(report.received_seq),
        artifacts: read
          .all("SELECT * FROM artifacts WHERE report_id = ? ORDER BY position", reportId)
          .map((artifact) => ({
            id: String(artifact.id),
            reportId,
            title: String(artifact.title),
            content: String(artifact.content),
            source: nullableText(artifact.source),
            receivedAt: String(report.received_at),
          })),
      };
    });
}

/** 저장한 배정 한 줄에서 두 조회가 함께 돌려주는 값을 만든다. 마지막 지시와 보고는 종류와 시각만 읽는다. */
function assignmentFields(read: Reader, row: Row): AssignmentFields {
  const id = String(row.id);
  const task = read.get("SELECT request_id FROM tasks WHERE id = ?", String(row.task_id));
  const lastInstruction = read.get(
    `SELECT kind, created_at FROM instructions WHERE assignment_id = ?
      ORDER BY created_seq DESC, rowid DESC LIMIT 1`,
    id,
  );
  const lastReport = read.get(
    `SELECT kind, received_at FROM reports WHERE assignment_id = ?
      ORDER BY received_seq DESC, rowid DESC LIMIT 1`,
    id,
  );
  const previous =
    typeof row.succeeds === "string"
      ? read.get("SELECT id, teammate, scope FROM assignments WHERE id = ?", row.succeeds)
      : undefined;
  return {
    id,
    requestId: String(task?.request_id),
    taskId: String(row.task_id),
    teammate: storedParty(row.teammate) as Party,
    work: String(row.work),
    expected: String(row.expected),
    permits: JSON.parse(String(row.permits)) as Permit[],
    scope: JSON.parse(String(row.scope)) as JsonValue,
    execution: JSON.parse(String(row.execution)) as JsonValue,
    workspace: String(row.workspace),
    delegationId: String(row.delegation_id),
    delegationContentSeq: Number(row.delegation_content_seq),
    status: row.status as AssignmentStatus,
    succeeds: nullableText(row.succeeds),
    succeeded:
      previous === undefined
        ? null
        : {
            id: String(previous.id),
            teammate: storedParty(previous.teammate) as Party,
            scope: JSON.parse(String(previous.scope)) as JsonValue,
          },
    createdAt: String(row.created_at),
    createdSeq: Number(row.created_seq),
    unresumable: unresumableReasons(read, row),
    stopRequest:
      typeof row.stop_kind === "string"
        ? {
            kind: row.stop_kind as StopKind,
            reasons: JSON.parse(String(row.stop_reasons)) as string[],
            note: nullableText(row.stop_note),
            addPermits: JSON.parse(String(row.stop_add_permits)) as Permit[],
            requestedAt: String(row.stop_requested_at),
            requestedSeq: Number(row.stop_requested_seq),
          }
        : null,
    closedAt: nullableText(row.closed_at),
    closedSeq: typeof row.closed_seq === "number" ? row.closed_seq : null,
    lastInstruction:
      lastInstruction === undefined
        ? null
        : {
            kind: lastInstruction.kind as InstructionKind,
            at: String(lastInstruction.created_at),
          },
    lastReport:
      lastReport === undefined
        ? null
        : { kind: lastReport.kind as ReportKind, at: String(lastReport.received_at) },
  };
}

/** 배정 조회의 배정. 지시는 식별자와 종류, 남긴 순번만 읽고, 보고와 보고 근거는 읽지 않는다. */
function assignmentSummary(read: Reader, row: Row): AssignmentSummary {
  const instructions = read
    .all(
      `SELECT id, kind, created_seq FROM instructions WHERE assignment_id = ?
        ORDER BY created_seq, rowid`,
      String(row.id),
    )
    .map(
      (instruction): InstructionSummary => ({
        id: String(instruction.id),
        kind: instruction.kind as InstructionKind,
        createdSeq: Number(instruction.created_seq),
      }),
    );
  return { ...assignmentFields(read, row), instructions };
}

/** 요청 조회의 배정. 저장한 배정 한 줄과 그 배정의 지시, 보고, 보고 근거를 내용과 함께 돌려준다. */
export function assignmentView(read: Reader, row: Row): AssignmentView {
  const id = String(row.id);
  const instructions = read
    .all("SELECT * FROM instructions WHERE assignment_id = ? ORDER BY created_seq, rowid", id)
    .map(
      (instruction): InstructionView => ({
        id: String(instruction.id),
        kind: instruction.kind as InstructionKind,
        content: String(instruction.content),
        reportId: nullableText(instruction.report_id),
        cited: JSON.parse(String(instruction.cited)) as CitedRef[],
        createdAt: String(instruction.created_at),
        createdSeq: Number(instruction.created_seq),
        undelivered: instruction.undelivered === 1,
      }),
    );
  return { ...assignmentFields(read, row), instructions, reports: reportViews(read, id) };
}

/**
 * 배정을 돌려준다. 식별자를 주면 그 배정 하나를 상태와 상관없이 돌려주고, 없으면 빈 목록이다.
 * 그 밖에는 진행 중인 배정만, 만든 순서로 돌려준다. 요청이나 작업으로 거를 수 있다. 한 시점의 내용이다.
 * 스펙의 "배정" 조회 계약대로 지시는 식별자와 종류, 남긴 순번만, 보고는 마지막 보고의 종류와 시각만 돌려준다.
 * 지시와 보고, 보고 근거의 내용은 요청 조회(`getRequest`)의 배정에서 본다.
 */
export function listAssignments(
  db: LedgerDb,
  filter: ListAssignmentsFilter = {},
): AssignmentSummary[] {
  const fields = checkedFields(filter, "listAssignments의 조건", [
    "assignmentId",
    "requestId",
    "taskId",
  ]);
  return inReadTransaction(db, () => {
    const read = dbReader(db);
    const conditions: string[] = [];
    const params: string[] = [];
    if (fields.assignmentId !== undefined) {
      conditions.push("assignments.id = ?");
      params.push(requiredText(fields.assignmentId, "assignmentId"));
    } else {
      conditions.push("assignments.status = 'active'");
    }
    if (fields.taskId !== undefined) {
      conditions.push("assignments.task_id = ?");
      params.push(requiredText(fields.taskId, "taskId"));
    }
    if (fields.requestId !== undefined) {
      let current = requiredText(fields.requestId, "requestId");
      for (;;) {
        const row = read.get("SELECT merged_into FROM requests WHERE id = ?", current);
        if (typeof row?.merged_into !== "string") {
          break;
        }
        current = row.merged_into;
      }
      conditions.push("tasks.request_id = ?");
      params.push(current);
    }
    return read
      .all(
        `SELECT assignments.* FROM assignments JOIN tasks ON tasks.id = assignments.task_id
          WHERE ${conditions.join(" AND ")}
          ORDER BY assignments.created_seq, assignments.rowid`,
        ...params,
      )
      .map((row) => assignmentSummary(read, row));
  });
}

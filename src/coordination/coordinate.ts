// 조율의 한 바퀴(첫 실행 조각 B2의 최소). 상태를 따로 두지 않고 원장, 명부, 런타임에서 할 일을 다시 구한다.
//
// 이번 조각에서 하는 것: 받기, 맞추기(표의 1, 2, 3, 4의 부여, 6의 실패·잃어버림, 8, 9와 주인 없는 세션), 이번 조각이
// 남기는 두 질문(다시 맡기기를 멈춤, 팀원을 정할 수 없음)의 거두기, 배정, 진척. 질문, 전달, 보완, 다음 작업, 늦어짐은
// 하지 않는다.
//
// 원인(스펙의 "원인" 표): 다시 맡기기를 멈추고 남긴 질문은 `blocked:<가장 나중 배정>`, 팀원을 정할 수 없어 남긴 질문은
// `assign:<작업>:<앞서 풀린 같은 질문, 없으면 없음>`이다. 원장이 같은 원인의 것을 돌려주므로 바퀴마다 늘지 않는다.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Collected,
  normalizeScope,
  type Runtime,
  RuntimeError,
  type Scope as RuntimeScope,
  type Session,
} from "../agent-runtime/index.ts";
import {
  type Actor,
  type AssignmentSummary,
  type AssignmentView,
  type Ledger,
  LedgerError,
  type OpenItemView,
  type Party,
  type Permit,
  type RequestView,
  type StopKind,
  type StopReason,
  type TaskView,
} from "../request-ledger/index.ts";
import type { PermissionView, Roster, Scope } from "../teammates/index.ts";
import { firstInstruction } from "./instruction.ts";
import { buildProgress } from "./progress.ts";
import type {
  CoordinateInput,
  CoordinateResult,
  Done,
  Execution,
  PickTeammateAnswer,
  TeammateOption,
} from "./types.ts";

export const ACTOR: Actor = { kind: "assistant", module: "coordination" };

/** 실행 도구 전체가 닿지 않는 까닭. 배정을 그대로 두고 다음 바퀴에 다시 한다 */
const RETRY_CODES: ReadonlySet<string> = new Set([
  "unreachable",
  "version_mismatch",
  "unknown_outcome",
]);

const DEFAULT_LIMIT = 4;
const DEFAULT_FAILURE_LIMIT = 2;
const TEAMMATE_SOURCE = "teammates";

/** 시험이 정해 둔 자리에서 죽은 것처럼 만들 때 쓰는 지점. 공개 계약에 내보내지 않는다 */
export type CoordinateInternals = {
  readonly at?: (
    point: "reported" | "assigned" | "started" | "stop_requested" | "ended",
    id: string,
  ) => void | Promise<void>;
};

type Counts = { -readonly [K in keyof Done]: number };

type Lap = {
  readonly input: CoordinateInput;
  readonly ledger: Ledger;
  readonly roster: Roster;
  readonly runtime: Runtime;
  readonly internals: CoordinateInternals;
  readonly counts: Counts;
  readonly skipped: { requestId: string; reason: string }[];
  readonly runtimeIssues: string[];
  /** 이번 바퀴에 배정을 끝내거나 중단한 작업 */
  readonly endedTasks: Set<string>;
  readonly newId: () => string;
  readonly workspaces: string;
};

/** 시험의 지점이 던진 것. 죽은 것처럼 바퀴 전체를 끝내야 하므로 요청을 건너뛰는 자리에서도 그대로 던진다 */
const deaths = new WeakSet<object>();

async function hook(
  lap: Lap,
  point: Parameters<NonNullable<CoordinateInternals["at"]>>[0],
  id: string,
): Promise<void> {
  try {
    await lap.internals.at?.(point, id);
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      deaths.add(error);
    }
    throw error;
  }
}

function isDeath(error: unknown): boolean {
  return typeof error === "object" && error !== null && deaths.has(error);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRetry(error: unknown): boolean {
  return error instanceof RuntimeError && RETRY_CODES.has(error.code);
}

function teammateIdOf(party: Party): string | null {
  return party.kind === "agent" && party.source === TEAMMATE_SOURCE
    ? (party.externalId ?? null)
    : null;
}

function defaultWorkspaces(): string {
  const home =
    process.env.AI_BUTLER_HOME || join(homedir(), "Library", "Application Support", "ai-butler");
  return join(home, "workspaces");
}

/** 한 바퀴를 돈다. */
export async function coordinateWith(
  input: CoordinateInput,
  internals: CoordinateInternals = {},
): Promise<CoordinateResult> {
  if (typeof input.settings?.defaultExecution?.agent !== "string") {
    throw new Error("설정에 기본 실행 설정(defaultExecution)을 꼭 준다");
  }
  const lap: Lap = {
    input,
    ledger: input.ledger,
    roster: input.roster,
    runtime: input.runtime,
    internals,
    counts: {
      reports: 0,
      instructions: 0,
      assignments: 0,
      closedAssignments: 0,
      openItems: 0,
      voidedOpenItems: 0,
      progress: 0,
    },
    skipped: [],
    runtimeIssues: [],
    endedTasks: new Set(),
    newId: input.newId ?? (() => crypto.randomUUID()),
    workspaces: input.settings.workspaces ?? defaultWorkspaces(),
  };
  const failed = new Set<string>();
  const skip = (requestId: string, error: unknown) => {
    if (isDeath(error)) {
      throw error;
    }
    if (!failed.has(requestId)) {
      failed.add(requestId);
      lap.skipped.push({ requestId, reason: message(error) });
    }
  };

  await receive(lap);

  let sessions: readonly Session[] | null = null;
  try {
    sessions = await lap.runtime.sessions();
  } catch (error) {
    lap.runtimeIssues.push(`세션을 읽지 못했다: ${message(error)}`);
  }

  if (sessions !== null) {
    const byAssignment = new Map(sessions.map((session) => [session.assignmentId, session]));
    const active = lap.ledger.listAssignments();
    for (const assignment of active) {
      if (failed.has(assignment.requestId)) {
        continue;
      }
      try {
        await reconcile(lap, assignment, byAssignment.get(assignment.id));
      } catch (error) {
        skip(assignment.requestId, error);
      }
    }
    await endOwnerless(lap, sessions);
  }

  const requests = lap.ledger.listRequests();
  // 거두기는 닫힌 요청의 것도 본다(작업이 완료·취소되거나 맡긴 작업에서 빠진 경우). 닫혔다는 것만으로는 거두지 않는다.
  for (const summary of [...requests, ...lap.ledger.listRequests({ state: "done" })]) {
    if (failed.has(summary.id)) {
      continue;
    }
    try {
      await voidStale(lap, lap.ledger.getRequest(summary.id));
    } catch (error) {
      skip(summary.id, error);
    }
  }

  if (sessions !== null) {
    for (const summary of requests) {
      if (failed.has(summary.id)) {
        continue;
      }
      try {
        await assignRequest(lap, summary.id);
      } catch (error) {
        skip(summary.id, error);
      }
    }
  }

  for (const summary of lap.ledger.listRequests()) {
    if (failed.has(summary.id)) {
      continue;
    }
    try {
      const request = lap.ledger.getRequest(summary.id);
      const line = buildProgress(request);
      if (line !== undefined && line !== request.progress) {
        lap.ledger.setProgress(ACTOR, { requestId: request.id, progress: line });
        lap.counts.progress += 1;
      }
    } catch (error) {
      skip(summary.id, error);
    }
  }

  return { done: { ...lap.counts }, skipped: lap.skipped, runtimeIssues: lap.runtimeIssues };
}

// ─── 받기 ───────────────────────────────────────────────────────────────────

function isReport(item: Collected): item is Extract<Collected, { content: string }> {
  return "content" in item;
}

/** 보고를 받은 대로 그 배정에 적고, 적은 것과 신호를 받았다고 알린다. 적지 못한 보고는 알리지 않는다 */
async function receive(lap: Lap): Promise<void> {
  let items: readonly Collected[];
  try {
    items = await lap.runtime.collect();
  } catch (error) {
    lap.runtimeIssues.push(`보고를 받지 못했다: ${message(error)}`);
    return;
  }
  const acks: string[] = [];
  for (const item of items) {
    if (!isReport(item)) {
      // 신호는 원장에 적지 않는다. 실패·잃어버림은 맞추기가 세션의 상태에서 다시 본다.
      acks.push(item.id);
      continue;
    }
    try {
      const written = lap.ledger.addReport(ACTOR, {
        id: item.id,
        assignmentId: item.assignmentId,
        kind: item.kind,
        content: item.content,
        artifacts: item.artifacts.map((artifact) => ({
          title: artifact.title,
          content: artifact.content,
          source: artifact.source,
        })),
      });
      if (written.created) {
        lap.counts.reports += 1;
      }
      // 진행 중인 배정에 적은 그 자리에서 작업을 진행 중으로 옮긴다. 같은 바퀴의 맞추기가 그 배정을 중단해도 옮겨져 있다.
      const active = lap.ledger.listAssignments({ assignmentId: item.assignmentId })[0];
      if (active !== undefined && active.status === "active") {
        moveToInProgress(lap, lap.ledger.getRequest(active.requestId), active);
      }
    } catch (error) {
      lap.skipped.push({ requestId: `report:${item.id}`, reason: message(error) });
      continue;
    }
    await hook(lap, "reported", item.id);
    acks.push(item.id);
  }
  if (acks.length > 0) {
    await lap.runtime.acknowledge(acks);
  }
}

// ─── 맞추기 ─────────────────────────────────────────────────────────────────

function taskOf(request: RequestView, taskId: string): TaskView | undefined {
  return request.tasks.find((task) => task.id === taskId);
}

/** 배정에 적어 둔 부여 근거가 모두 살아 있는지. 부여가 명부에 없거나 항목의 판본이 다르면 사라진 것이다 */
function grantsAlive(
  roster: Roster,
  teammateId: string | null,
  permits: readonly Permit[],
): boolean {
  if (teammateId === null) {
    return permits.length === 0;
  }
  const teammate = roster.getTeammate(teammateId);
  if (teammate === null || teammate.retired) {
    return false;
  }
  const current = roster.permissions(teammateId);
  return permits.every((permit) => aliveGrant(current, permit) !== undefined);
}

function aliveGrant(
  current: readonly PermissionView[],
  permit: Permit,
): PermissionView | undefined {
  // 승인으로 넣은 항목은 이번 조각에서 다루지 않는다(넣지 않으므로 오지 않는다). 오면 사라진 것으로 본다.
  return permit.basis.kind === "grant"
    ? current.find(
        (item) =>
          item.grantId === permit.basis.id &&
          item.permitId === permit.permitId &&
          item.version === permit.version,
      )
    : undefined;
}

/** 진행 중인 배정 하나를 맞추기의 표에서 먼저 맞는 줄로 처리한다 */
async function reconcile(
  lap: Lap,
  assignment: AssignmentSummary,
  session: Session | undefined,
): Promise<void> {
  if (assignment.stopRequest !== null) {
    await finishStop(lap, assignment, assignment.stopRequest.kind);
    return;
  }
  const request = lap.ledger.getRequest(assignment.requestId);
  const task = taskOf(request, assignment.taskId);
  if (task?.status === "done") {
    await stopWith(lap, assignment, "end", ["task_finished"]);
    return;
  }
  if (assignment.unresumable.length > 0) {
    await stopWith(lap, assignment, "stop", [...assignment.unresumable]);
    return;
  }
  if (!grantsAlive(lap.roster, teammateIdOf(assignment.teammate), assignment.permits)) {
    await stopWith(lap, assignment, "stop", ["roster_changed"]);
    return;
  }
  if (session?.status === "failed" || session?.status === "lost") {
    await stopWith(
      lap,
      assignment,
      "stop",
      ["session_failed"],
      `세션이 ${session.status}로 나왔다`,
    );
    return;
  }
  if (session?.status === "ended") {
    await stopWith(lap, assignment, "stop", ["interrupted"]);
    return;
  }
  if (session === undefined && unresolvedOn(request, assignment.taskId)) {
    // 띄우기 전에 그 작업에 풀리지 않은 확인할 사항이 생겼다. 띄우지 않은 채 끝낸다(띄운 적 없는 배정의 end).
    await stopWith(
      lap,
      assignment,
      "stop",
      ["interrupted"],
      "세션을 띄우기 전에 그 작업에 풀리지 않은 확인할 사항이 생겼다",
    );
    return;
  }
  if (session === undefined) {
    await startSession(lap, assignment, request);
    return;
  }
  moveToInProgress(lap, request, assignment);
}

/** 진행 중인 배정에 보고가 있는데 작업이 할 일이면 진행 중으로 옮긴다. 원장이 거부하면 그대로 둔다 */
function moveToInProgress(lap: Lap, request: RequestView, assignment: AssignmentSummary): void {
  const task = taskOf(request, assignment.taskId);
  if (task?.status !== "todo" || assignment.lastReport === null) {
    return;
  }
  try {
    lap.ledger.updateTask(ACTOR, { taskId: task.id, status: "in_progress" });
  } catch (error) {
    if (!(error instanceof LedgerError)) {
      throw error;
    }
  }
}

/** 멈추는 사유를 적고(이미 적혀 있으면 처음 것) 끝내는 순서를 마저 한다 */
async function stopWith(
  lap: Lap,
  assignment: AssignmentSummary,
  kind: StopKind,
  reasons: readonly StopReason[],
  note?: string,
): Promise<void> {
  const written = lap.ledger.requestStop(ACTOR, {
    assignmentId: assignment.id,
    kind,
    reasons,
    ...(note === undefined ? {} : { note }),
  });
  await hook(lap, "stop_requested", assignment.id);
  await finishStop(lap, assignment, written.kind);
}

/**
 * 끝내는 순서의 나머지: 세션을 끝내고, 전하지 못한 지시와 함께 끝남이나 중단을 적는다. `end`가 확인하지 못하면
 * 배정을 그대로 두고 다음 바퀴에 다시 한다.
 */
async function finishStop(lap: Lap, assignment: AssignmentSummary, kind: StopKind): Promise<void> {
  let delivered: readonly string[];
  try {
    delivered = await lap.runtime.end(assignment.id);
  } catch (error) {
    if (error instanceof RuntimeError) {
      lap.runtimeIssues.push(`배정 ${assignment.id}의 세션을 끝내지 못했다: ${error.message}`);
      return;
    }
    throw error;
  }
  await hook(lap, "ended", assignment.id);
  const sent = new Set(delivered);
  const undelivered = assignment.instructions.map((item) => item.id).filter((id) => !sent.has(id));
  const close = kind === "end" ? lap.ledger.endAssignment : lap.ledger.stopAssignment;
  close(ACTOR, { assignmentId: assignment.id, undelivered });
  lap.counts.closedAssignments += 1;
  lap.endedTasks.add(assignment.taskId);
}

/** 원장에 적힌 배정의 값과 처음 지시로 세션을 띄운다. 띄우지 못하면 까닭에 따라 그대로 두거나 `start_refused`다 */
/**
 * 세션을 띄우기 직전에 원장과 명부를 다시 읽어 그 배정을 이어 갈 수 있는지 본다. 진행 중이고, 멈추는 사유가 없고,
 * 원장이 이어 갈 수 없다고 표시하지 않았고, 그 작업에 풀리지 않은 확인할 사항이 없고, 배정에 적은 항목마다 부여가
 * 살아 있어야 한다. 아니면 띄우지 않는다(다음 바퀴의 맞추기가 사유를 적고 끝낸다).
 */
function startable(lap: Lap, assignmentId: string): AssignmentSummary | null {
  const fresh = lap.ledger.listAssignments({ assignmentId })[0];
  if (
    fresh === undefined ||
    fresh.status !== "active" ||
    fresh.stopRequest !== null ||
    fresh.unresumable.length > 0 ||
    unresolvedOn(lap.ledger.getRequest(fresh.requestId), fresh.taskId) ||
    !grantsAlive(lap.roster, teammateIdOf(fresh.teammate), fresh.permits)
  ) {
    return null;
  }
  return fresh;
}

async function startSession(
  lap: Lap,
  given: AssignmentSummary,
  request: RequestView,
): Promise<void> {
  const summary = startable(lap, given.id);
  if (summary === null) {
    return;
  }
  const view = request.assignments.find((item) => item.id === summary.id);
  const first = view?.instructions[0];
  const teammateId = teammateIdOf(summary.teammate);
  if (view === undefined || first === undefined || teammateId === null) {
    throw new Error(`배정 ${summary.id}의 처음 지시나 팀원을 원장에서 읽지 못했다`);
  }
  try {
    await lap.runtime.start({
      assignmentId: summary.id,
      teammate: {
        id: teammateId,
        name: summary.teammate.kind === "user" ? "" : summary.teammate.name,
        instructions: briefOf(lap.roster, teammateId),
      },
      instruction: { id: first.id, text: first.content },
      workspace: summary.workspace,
      scope: summary.scope as unknown as RuntimeScope,
      execution: summary.execution as unknown as Execution,
    });
    await hook(lap, "started", summary.id);
  } catch (error) {
    if (isRetry(error)) {
      lap.runtimeIssues.push(`배정 ${summary.id}의 세션을 띄우지 못했다: ${message(error)}`);
      return;
    }
    if (error instanceof RuntimeError) {
      await stopWith(lap, summary, "stop", ["start_refused"], `${error.code}: ${error.message}`);
      return;
    }
    throw error;
  }
}

function briefOf(roster: Roster, teammateId: string): string {
  try {
    return roster.brief(teammateId);
  } catch {
    return "";
  }
}

/** 원장에 진행 중인 배정이 없는, 끝내지 않은 세션을 끝낸다 */
async function endOwnerless(lap: Lap, sessions: readonly Session[]): Promise<void> {
  const active = new Set(lap.ledger.listAssignments().map((item) => item.id));
  for (const session of sessions) {
    if (session.status === "ended" || active.has(session.assignmentId)) {
      continue;
    }
    try {
      await lap.runtime.end(session.assignmentId);
    } catch (error) {
      lap.runtimeIssues.push(
        `주인 없는 세션 ${session.assignmentId}을 끝내지 못했다: ${message(error)}`,
      );
    }
  }
}

// ─── 거두기 ─────────────────────────────────────────────────────────────────

const OWN_CAUSES = ["blocked:", "assign:"];

function isOwnQuestion(item: OpenItemView): boolean {
  return (
    item.kind === "question" &&
    item.state === "unresolved" &&
    item.raisedBy === "coordination" &&
    OWN_CAUSES.some((prefix) => item.cause?.startsWith(prefix) === true)
  );
}

/** 이번 조각이 남긴 풀리지 않은 질문 가운데 작업이 끝났거나 맡긴 작업에서 빠진 것을 거둔다 */
async function voidStale(lap: Lap, request: RequestView): Promise<void> {
  for (const item of request.openItems) {
    if (!isOwnQuestion(item) || item.taskId === null) {
      continue;
    }
    const task = taskOf(request, item.taskId);
    const reason =
      task === undefined || task.delegationId === null
        ? "작업이 맡긴 작업에서 빠졌다"
        : task.status === "done"
          ? "작업이 완료됐다"
          : task.status === "cancelled"
            ? "작업이 취소됐다"
            : null;
    if (reason === null) {
      continue;
    }
    lap.ledger.voidOpenItem(ACTOR, { openItemId: item.id, reason });
    lap.counts.voidedOpenItems += 1;
  }
}

// ─── 배정 ───────────────────────────────────────────────────────────────────

/** 가장 나중 결과 보고가 아직 판정되지 않은 작업인지 */
function awaitingVerdict(request: RequestView, taskId: string): boolean {
  const results = request.assignments
    .filter((item) => item.taskId === taskId)
    .flatMap((item) => item.reports)
    .filter((report) => report.kind === "result")
    .sort((a, b) => a.receivedSeq - b.receivedSeq);
  const latest = results.at(-1);
  if (latest === undefined) {
    return false;
  }
  return !request.checks.some(
    (check) => check.taskId === taskId && check.resultReportId === latest.id,
  );
}

function unresolvedOn(request: RequestView, taskId: string): boolean {
  return request.openItems.some((item) => item.taskId === taskId && item.state === "unresolved");
}

function activeCount(lap: Lap): number {
  return lap.ledger.listAssignments().length;
}

async function assignRequest(lap: Lap, requestId: string): Promise<void> {
  const limit = lap.input.settings.limit ?? DEFAULT_LIMIT;
  const request = lap.ledger.getRequest(requestId);
  for (const task of request.tasks) {
    if (
      task.delegationId === null ||
      task.status === "done" ||
      task.status === "cancelled" ||
      task.display !== "actionable" ||
      lap.endedTasks.has(task.id) ||
      request.assignments.some((item) => item.taskId === task.id && item.status === "active") ||
      unresolvedOn(request, task.id) ||
      awaitingVerdict(request, task.id)
    ) {
      continue;
    }
    // 한도는 세션을 띄우는 것(배정을 만들고 띄우기)만 막는다. 남길 질문은 한도와 무관하게 남긴다.
    await assignTask(lap, lap.ledger.getRequest(requestId), task.id, activeCount(lap) < limit);
  }
}

/** 다시 맡기기를 멈춰야 하면 그 까닭. 사용자가 답한 멈춤 질문 뒤의 배정부터 센다 */
function blockedReason(
  lap: Lap,
  request: RequestView,
  history: readonly AssignmentView[],
): string | null {
  const limit = lap.input.settings.failureLimit ?? DEFAULT_FAILURE_LIMIT;
  const answeredAt = Math.max(
    0,
    ...request.openItems
      .filter(
        (item) =>
          item.state === "answered" &&
          item.cause?.startsWith("blocked:") === true &&
          history.some((assignment) => item.cause === `blocked:${assignment.id}`),
      )
      .map((item) => item.resolvedSeq ?? 0),
  );
  const counted = history.filter((item) => item.createdSeq > answeredAt);
  const latest = counted.at(-1);
  if (latest === undefined) {
    return null;
  }
  if (latest.stopRequest?.reasons.includes("start_refused")) {
    return `세션을 띄우지 못했다(${latest.stopRequest.note ?? "까닭 없음"})`;
  }
  let failures = 0;
  for (const item of [...counted].reverse()) {
    if (item.stopRequest?.reasons.includes("session_failed") !== true) {
      break;
    }
    failures += 1;
  }
  return failures >= limit ? `세션이 연달아 ${failures}번 실패했다` : null;
}

function raiseQuestion(
  lap: Lap,
  request: RequestView,
  taskId: string,
  cause: string,
  content: string,
): void {
  const written = lap.ledger.raiseOpenItem(ACTOR, {
    requestId: request.id,
    kind: "question",
    taskId,
    content,
    cause,
    notice: { kind: "open_item", content },
  });
  if (written.created) {
    lap.counts.openItems += 1;
  }
}

/** 팀원을 정할 수 없어 남기는 질문의 원인. 그 작업에서 같은 까닭으로 남겼다 풀린 가장 나중 것을 잇는다 */
function assignCause(request: RequestView, taskId: string): string {
  const prefix = `assign:${taskId}:`;
  const answered = request.openItems
    .filter((item) => item.state === "answered" && item.cause?.startsWith(prefix) === true)
    .sort((a, b) => (a.resolvedSeq ?? 0) - (b.resolvedSeq ?? 0))
    .at(-1);
  return `${prefix}${answered?.id ?? "없음"}`;
}

type Choice = { teammateId: string; permits: Permit[] };

/** 판단 함수의 답을 규칙에 대조한다. 어긋나면 사용자에게 물을 말을 돌려준다 */
function checkPick(lap: Lap, answer: PickTeammateAnswer): Choice | string {
  if (answer.kind === "undecidable") {
    return answer.question;
  }
  if (answer.kind === "new_teammate") {
    return `새 팀원(${answer.name})이 필요하다고 판단했지만 이번에는 비서가 명부에 팀원을 만들지 않는다. 명부에 팀원을 더한 뒤 답해 주세요`;
  }
  const teammate = lap.roster.getTeammate(answer.teammateId);
  if (teammate === null || teammate.retired) {
    return `고른 팀원(${answer.teammateId})이 명부에 없거나 쉬는 중이다`;
  }
  const current = lap.roster.permissions(teammate.id);
  const permits: Permit[] = [];
  for (const chosen of answer.permits) {
    const granted = current.find((item) => item.permitId === chosen.permitId);
    if (granted === undefined) {
      const known = lap.roster.listPermits().find((item) => item.id === chosen.permitId);
      return known === undefined
        ? `넘기려는 허용 항목(${chosen.permitId})이 명부에 없다`
        : `넘기려는 허용 항목 ${known.name}이(가) ${teammate.name}에게 부여돼 있지 않다(승인이 필요하거나 밖으로 쓰는 항목이면 부여할 수 없다)`;
    }
    if (granted.version !== chosen.version) {
      return `허용 항목 ${granted.name}의 내용이 맡긴 뒤에 바뀌었다(맡길 때 판본 ${chosen.version}, 지금 ${granted.version}). 지금 내용으로 넘겨도 되는지 답해 주세요`;
    }
    permits.push({
      permitId: granted.permitId,
      version: granted.version,
      basis: { kind: "grant", id: granted.grantId },
    });
  }
  return { teammateId: teammate.id, permits };
}

/** 앞선 배정의 항목 가운데 부여로 넣었고 근거가 살아 있는 것, 멈출 때 적어 둔 더할 항목 가운데 살아 있는 것 */
function survivingPermits(lap: Lap, teammateId: string, previous: AssignmentView): Permit[] {
  const current = lap.roster.permissions(teammateId);
  const out: Permit[] = [];
  for (const permit of [...previous.permits, ...(previous.stopRequest?.addPermits ?? [])]) {
    if (
      aliveGrant(current, permit) !== undefined &&
      !out.some((item) => item.permitId === permit.permitId)
    ) {
      out.push(permit);
    }
  }
  return out;
}

async function assignTask(
  lap: Lap,
  request: RequestView,
  taskId: string,
  room: boolean,
): Promise<void> {
  const task = taskOf(request, taskId);
  const delegation = request.delegations.find((item) => item.id === task?.delegationId);
  if (task === undefined || delegation === undefined) {
    return;
  }
  const history = request.assignments
    .filter((item) => item.taskId === taskId)
    .sort((a, b) => a.createdSeq - b.createdSeq);
  const blocked = blockedReason(lap, request, history);
  const previous = history.at(-1);
  if (blocked !== null && previous !== undefined) {
    raiseQuestion(
      lap,
      request,
      taskId,
      `blocked:${previous.id}`,
      `${blocked}. 다시 맡기지 않고 멈췄습니다. 명부나 맡긴 내용을 고친 뒤 답하면 다시 맡깁니다`,
    );
    return;
  }

  const previousTeammate = previous === undefined ? null : teammateIdOf(previous.teammate);
  const previousRetired =
    previousTeammate === null || (lap.roster.getTeammate(previousTeammate)?.retired ?? true);
  const reselect =
    previous === undefined ||
    previousRetired ||
    previous.delegationId !== delegation.id ||
    previous.delegationContentSeq !== delegation.contentSeq;

  let choice: Choice | string;
  if (reselect || previous === undefined || previousTeammate === null) {
    const answer = await lap.input.judge.pickTeammate({
      requestId: request.id,
      requestTitle: request.title.value,
      taskId,
      work: task.work,
      delegationContent: delegation.content,
      teammates: lap.roster.listTeammates().map(
        (teammate): TeammateOption => ({
          teammateId: teammate.id,
          name: teammate.name,
          role: teammate.role,
          permits: lap.roster
            .permissions(teammate.id)
            .map((item) => ({ permitId: item.permitId, name: item.name, version: item.version })),
        }),
      ),
      assignablePermits: [],
      answers: request.openItems
        .filter((item) => item.taskId === taskId && item.state === "answered")
        .map((item) => ({ openItemId: item.id, answer: item.answer })),
      guidance: lap.input.guidance ?? [],
    });
    choice = checkPick(lap, answer);
  } else {
    choice = {
      teammateId: previousTeammate,
      permits: survivingPermits(lap, previousTeammate, previous),
    };
  }
  if (typeof choice === "string") {
    raiseQuestion(
      lap,
      request,
      taskId,
      assignCause(request, taskId),
      `팀원을 정하지 못했습니다: ${choice}`,
    );
    return;
  }
  if (!room) {
    return;
  }

  const teammate = lap.roster.getTeammate(choice.teammateId);
  if (teammate === null) {
    return;
  }
  let scope: Scope;
  try {
    const contents = lap.roster
      .permissions(teammate.id)
      .filter((item) => choice.permits.some((permit) => permit.permitId === item.permitId))
      .map((item) => item.content);
    scope = lap.roster.combine(contents);
  } catch (error) {
    raiseQuestion(
      lap,
      request,
      taskId,
      assignCause(request, taskId),
      `팀원을 정하지 못했습니다: ${message(error)}`,
    );
    return;
  }
  // 원장에는 런타임의 정규 형태를 적고 런타임에도 그 값을 넘긴다. 바꾸지 못하는 범위(보호하는 폴더 등)는 적힌 그대로
  // 두어 시작이 거부되는 길로 간다.
  let normalized: unknown = scope;
  try {
    normalized = normalizeScope(scope as unknown as RuntimeScope);
  } catch (error) {
    if (!(error instanceof RuntimeError)) {
      throw error;
    }
  }
  const written = await lap.input.judge.writeInstruction({
    requestId: request.id,
    requestTitle: request.title.value,
    taskId,
    work: task.work,
    delegationContent: delegation.content,
    teammateId: teammate.id,
    guidance: lap.input.guidance ?? [],
  });

  const workspace = join(lap.workspaces, taskId);
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const assignmentId = lap.newId();
  const assigned = lap.ledger.assignTask(ACTOR, {
    assignmentId,
    taskId,
    teammate: {
      kind: "agent",
      name: teammate.name,
      source: TEAMMATE_SOURCE,
      externalId: teammate.id,
    },
    work: written.work,
    expected: written.expected,
    permits: choice.permits,
    scope: normalized as Parameters<Ledger["assignTask"]>[1]["scope"],
    execution: teammate.execution,
    workspace,
    delegationId: delegation.id,
    delegationContentSeq: delegation.contentSeq,
    succeeds: previous?.id ?? null,
    instruction: { content: firstInstruction(written.work, written.expected) },
  });
  if (assigned.created) {
    lap.counts.assignments += 1;
    lap.counts.instructions += 1;
  }
  await hook(lap, "assigned", assigned.id);
  const fresh = lap.ledger.listAssignments({ assignmentId: assigned.id })[0];
  if (fresh !== undefined && fresh.status === "active") {
    await startSession(lap, fresh, lap.ledger.getRequest(request.id));
  }
}

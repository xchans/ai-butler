// 진입점의 명령. 명령마다 원장과 명부를 읽고 쓰며, 사람이 읽을 글과 기계가 읽을 값을 함께 돌려준다.
// 주체는 사용자다. 원장에 쓰는 창구는 기본이 `command`이고 `--via skill`이면 스킬이다. 명부에 쓰는 창구는 언제나 `command`다.
import { readFileSync } from "node:fs";
import type {
  Actor,
  AssignmentView,
  ClosedReason,
  Ledger,
  RequestView,
} from "../request-ledger/index.ts";
import type { Roster } from "../teammates/index.ts";
import { buildDelegationContent } from "./delegation-content.ts";
import { importRoster, parseRosterConfig } from "./roster-config.ts";
import { readStatus, runningPid } from "./status.ts";

export type Output = { readonly json: unknown; readonly text: string };

export type Context = {
  readonly home: string;
  readonly ledger: Ledger;
  readonly roster: Roster;
  /** 원장에 쓰는 주체 */
  readonly actor: Actor;
};

const ROSTER_ACTOR: Actor = { kind: "user", via: "command" };

function scopeText(scope: unknown): string {
  const value = scope as {
    read?: string[];
    write?: string[];
    commands?: string;
    network?: unknown;
    tools?: { name: string }[];
  };
  const parts: string[] = [];
  if ((value.read ?? []).length > 0) {
    parts.push(`읽기 ${value.read?.join(", ")}`);
  }
  if ((value.write ?? []).length > 0) {
    parts.push(`쓰기 ${value.write?.join(", ")}`);
  }
  if (value.commands === "sandboxed") {
    parts.push("샌드박스 명령");
  }
  if (value.network !== undefined && value.network !== "none") {
    parts.push(
      `네트워크 ${Array.isArray(value.network) ? value.network.join(", ") : String(value.network)}`,
    );
  }
  if ((value.tools ?? []).length > 0) {
    parts.push(`도구 ${value.tools?.map((tool) => tool.name).join(", ")}`);
  }
  return parts.length === 0 ? "작업 폴더만" : parts.join(" / ");
}

// ─── roster ─────────────────────────────────────────────────────────────────

export function rosterImport(ctx: Context, file: string): Output {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`설정 파일을 읽지 못했다: ${(error as Error).message}`);
  }
  const config = parseRosterConfig(raw, ctx.roster);
  const report = importRoster(ctx.roster, ROSTER_ACTOR, config);
  const list = (items: readonly string[]) => (items.length === 0 ? "없음" : items.join(", "));
  const text = [
    `만든 허용 항목: ${list(report.created.permits)}`,
    `만든 팀원: ${list(report.created.teammates)}`,
    `고친 허용 항목: ${list(report.updated.permits)}`,
    `고친 팀원: ${list(report.updated.teammates)}`,
    `거둔 부여: ${list(report.revoked)}`,
    `파일에 없어 건드리지 않은 허용 항목: ${list(report.untouched.permits)}`,
    `파일에 없어 건드리지 않은 팀원: ${list(report.untouched.teammates)}`,
    ...(report.affected.length === 0
      ? []
      : [`고친 허용 항목의 새 내용이 이어지는, 파일에 없는 팀원: ${list(report.affected)}`]),
  ].join("\n");
  return { json: report, text };
}

export function rosterShow(ctx: Context): Output {
  const teammates = ctx.roster.listTeammates();
  const permits = ctx.roster.listPermits();
  const json = {
    teammates: teammates.map((item) => ({
      id: item.id,
      name: item.name,
      role: item.role,
      execution: item.execution,
      permits: item.grants.map((grant) => grant.permitName),
    })),
    permits: permits.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      content: item.content,
      version: item.version,
      approval: item.approval,
      outward: item.outward,
    })),
  };
  const lines = ["팀원:"];
  if (teammates.length === 0) {
    lines.push("  (없음)");
  }
  for (const item of teammates) {
    lines.push(
      `  ${item.name} — ${item.role}`,
      `    실행 설정: ${item.execution.agent} / ${item.execution.model} / ${item.execution.effort}`,
      `    부여된 허용 항목: ${item.grants.length === 0 ? "없음" : item.grants.map((grant) => grant.permitName).join(", ")}`,
    );
  }
  lines.push("허용 항목:");
  for (const item of permits) {
    lines.push(
      `  ${item.name} (판본 ${item.version}) — ${scopeText(item.content)}`,
      `    승인 조건: ${item.approval === "none" ? "승인 없이 씀" : "작업마다 승인"}${item.outward ? ", 밖으로 씀" : ""}`,
    );
  }
  return { json, text: lines.join("\n") };
}

// ─── delegate ───────────────────────────────────────────────────────────────

export type DelegateInput = {
  readonly teammate: string;
  readonly title: string;
  readonly work: string;
  readonly expect: string;
  readonly permits: readonly string[];
};

export function delegate(ctx: Context, input: DelegateInput): Output {
  for (const [value, what] of [
    [input.teammate, "--teammate"],
    [input.title, "--title"],
    [input.work, "--work"],
    [input.expect, "--expect"],
  ] as const) {
    if (value.trim() === "") {
      throw new Error(`${what}을(를) 적는다`);
    }
  }
  const teammate = ctx.roster.listTeammates().find((item) => item.name === input.teammate);
  if (teammate === undefined) {
    throw new Error(`명부에 팀원 ${input.teammate}이(가) 없다`);
  }
  const granted = ctx.roster.permissions(teammate.id);
  const known = ctx.roster.listPermits();
  const permits = input.permits.map((name) => {
    if (!known.some((item) => item.name === name)) {
      throw new Error(`허용 항목 ${name}이(가) 목록에 없다`);
    }
    const grant = granted.find((item) => item.name === name);
    if (grant === undefined) {
      throw new Error(`허용 항목 ${name}이(가) ${teammate.name}에게 부여돼 있지 않다`);
    }
    return { id: grant.permitId, name: grant.name, version: grant.version };
  });
  const content = buildDelegationContent({
    teammate: { id: teammate.id, name: teammate.name },
    permits,
    expected: input.expect,
  });
  const { id: requestId } = ctx.ledger.createRequest(ctx.actor, { stated: { title: input.title } });
  const { id: taskId } = ctx.ledger.addTask(ctx.actor, { requestId, work: input.work });
  const { id: delegationId } = ctx.ledger.setDelegation(ctx.actor, {
    requestId,
    content,
    whole: false,
    taskIds: [taskId],
  });
  const opened =
    permits.length === 0
      ? "작업 폴더만 열린다"
      : `넘길 허용 항목: ${permits.map((item) => item.name).join(", ")}`;
  return {
    json: { requestId, taskId, delegationId },
    text: [`맡겼다. 요청 ${requestId}, 작업 ${taskId}`, opened].join("\n"),
  };
}

// ─── list ───────────────────────────────────────────────────────────────────

/** 목록의 표시 */
export type Flag =
  | { readonly kind: "awaiting_check"; readonly taskId: string }
  | { readonly kind: "teammate_question"; readonly taskId: string }
  | { readonly kind: "idle_without_report"; readonly taskId: string }
  | { readonly kind: "session_failed"; readonly taskId: string }
  | { readonly kind: "start_refused"; readonly taskId: string; readonly reason: string }
  | { readonly kind: "needs_answer"; readonly openItemIds: readonly string[] };

const FLAG_TEXT: Record<Flag["kind"], string> = {
  awaiting_check: "확인을 기다림",
  teammate_question: "팀원이 질문함",
  idle_without_report: "질문도 결과도 없이 턴을 마침",
  session_failed: "세션이 실패하거나 없어짐",
  start_refused: "세션을 띄우지 못함",
  needs_answer: "답이 필요함",
};

function latestOf(
  assignments: readonly AssignmentView[],
  taskId: string,
): AssignmentView | undefined {
  return assignments
    .filter((item) => item.taskId === taskId)
    .sort((a, b) => a.createdSeq - b.createdSeq)
    .at(-1);
}

export function flagsOf(request: RequestView, idle: ReadonlySet<string>): Flag[] {
  const flags: Flag[] = [];
  for (const task of request.tasks) {
    if (task.status === "done" || task.status === "cancelled") {
      continue;
    }
    const reports = request.assignments
      .filter((item) => item.taskId === task.id)
      .flatMap((item) => item.reports)
      .sort((a, b) => a.receivedSeq - b.receivedSeq);
    const latestResult = reports.filter((report) => report.kind === "result").at(-1);
    if (
      latestResult !== undefined &&
      !request.checks.some(
        (check) => check.taskId === task.id && check.resultReportId === latestResult.id,
      )
    ) {
      flags.push({ kind: "awaiting_check", taskId: task.id });
    }
    const latest = latestOf(request.assignments, task.id);
    if (latest === undefined) {
      continue;
    }
    if (latest.status === "active") {
      if (latest.reports.at(-1)?.kind === "question") {
        flags.push({ kind: "teammate_question", taskId: task.id });
      }
      if (idle.has(latest.id)) {
        flags.push({ kind: "idle_without_report", taskId: task.id });
      }
    }
    const reasons = latest.stopRequest?.reasons ?? [];
    if (reasons.includes("session_failed")) {
      flags.push({ kind: "session_failed", taskId: task.id });
    }
    if (reasons.includes("start_refused")) {
      flags.push({
        kind: "start_refused",
        taskId: task.id,
        reason: latest.stopRequest?.note ?? "",
      });
    }
  }
  const unresolved = request.openItems
    .filter((item) => item.state === "unresolved")
    .map((item) => item.id);
  if (unresolved.length > 0) {
    flags.push({ kind: "needs_answer", openItemIds: unresolved });
  }
  return flags;
}

export function flagText(flag: Flag): string {
  return flag.kind === "start_refused"
    ? `${FLAG_TEXT[flag.kind]}(${flag.reason})`
    : FLAG_TEXT[flag.kind];
}

export function list(ctx: Context, options: { readonly all?: boolean } = {}): Output {
  const status = readStatus(ctx.home);
  const pid = runningPid(ctx.home);
  const idle = new Set(
    (status?.sessions ?? [])
      .filter((item) => item.idleWithoutReport)
      .map((item) => item.assignmentId),
  );
  // 기본은 열린 요청(원장의 기본 목록)이다. --all이면 닫힌 요청도 닫힌 이유와 함께 뒤에 보인다.
  const summaries = [
    ...ctx.ledger.listRequests(),
    ...(options.all === true ? ctx.ledger.listRequests({ state: "done" }) : []),
  ];
  const requests = summaries.map((summary) => {
    const request = ctx.ledger.getRequest(summary.id);
    const flags = flagsOf(request, idle);
    return {
      id: request.id,
      title: request.title.value,
      progress: request.progress,
      closed:
        request.closure === null
          ? null
          : { reason: request.closure.reason, closedAt: request.closure.closedAt },
      tasks: request.tasks.map((task) => ({ id: task.id, status: task.status })),
      flags,
    };
  });
  const run = {
    running: pid !== null,
    pid,
    lastLapAt: status?.lapFinishedAt ?? null,
    paseo: status?.paseo ?? null,
  };
  const lines: string[] = [];
  if (pid === null) {
    lines.push(
      `! 상시 실행이 돌고 있지 않다. 마지막으로 마친 바퀴: ${status?.lapFinishedAt ?? "없음"}`,
    );
  }
  if (status !== null && status.paseo.reachable === false) {
    lines.push(`! 마지막 바퀴에 Paseo에 닿지 못했다: ${status.paseo.code} ${status.paseo.reason}`);
  }
  if (requests.length === 0) {
    lines.push(options.all === true ? "요청이 없다" : "열린 요청이 없다");
  }
  for (const request of requests) {
    const flagged = request.flags.map(flagText);
    lines.push(
      `${request.id}  ${request.title ?? "(제목 없음)"}${request.closed === null ? "" : `  [닫힘: ${CLOSED_TEXT[request.closed.reason]}(${request.closed.reason}) ${request.closed.closedAt}]`}`,
      `  진척: ${request.progress ?? "-"}`,
      ...(flagged.length === 0 ? [] : [`  표시: ${flagged.join(", ")}`]),
    );
  }
  return { json: { run, requests }, text: lines.join("\n") };
}

// ─── show ───────────────────────────────────────────────────────────────────

export function show(ctx: Context, requestId: string): Output {
  const request = ctx.ledger.getRequest(requestId);
  const unresolved = request.openItems.filter((item) => item.state === "unresolved");
  const json = {
    id: request.id,
    title: request.title.value,
    progress: request.progress,
    tasks: request.tasks.map((task) => ({ id: task.id, work: task.work, status: task.status })),
    assignments: request.assignments.map((item) => ({
      id: item.id,
      taskId: item.taskId,
      teammate: item.teammate.kind === "user" ? "사용자" : item.teammate.name,
      scope: item.scope,
      workspace: item.workspace,
      status: item.status,
      stopReasons: item.stopRequest?.reasons ?? [],
      stopNote: item.stopRequest?.note ?? null,
      instructions: item.instructions.map((instruction) => ({
        id: instruction.id,
        kind: instruction.kind,
        content: instruction.content,
        undelivered: instruction.undelivered,
      })),
      reports: item.reports.map((report) => ({
        id: report.id,
        kind: report.kind,
        content: report.content,
        receivedAt: report.receivedAt,
        artifacts: report.artifacts.map((artifact) => ({
          title: artifact.title,
          content: artifact.content,
          source: artifact.source,
        })),
      })),
    })),
    openItems: unresolved.map((item) => ({
      id: item.id,
      taskId: item.taskId,
      kind: item.kind,
      content: item.content,
    })),
  };
  const lines = [
    `${request.id}  ${request.title.value ?? "(제목 없음)"}`,
    `진척: ${request.progress ?? "-"}`,
    "작업:",
  ];
  for (const task of json.tasks) {
    lines.push(`  ${task.id} [${task.status}] ${task.work}`);
  }
  for (const item of json.assignments) {
    lines.push(
      `배정 ${item.id} (작업 ${item.taskId})`,
      `  팀원: ${item.teammate}`,
      `  권한 범위: ${scopeText(item.scope)}`,
      `  작업 폴더: ${item.workspace}`,
      `  상태: ${item.status}${item.stopReasons.length === 0 ? "" : ` (멈춘 사유: ${item.stopReasons.join(", ")}${item.stopNote === null ? "" : ` — ${item.stopNote}`})`}`,
    );
    for (const instruction of item.instructions) {
      lines.push(
        `  지시 ${instruction.id}${instruction.undelivered ? " (전하지 못함)" : ""}:`,
        indent(instruction.content, 4),
      );
    }
    for (const report of item.reports) {
      lines.push(`  보고 [${report.kind}] ${report.receivedAt}:`, indent(report.content, 4));
      for (const artifact of report.artifacts) {
        lines.push(
          `    근거: ${artifact.title} (${artifact.source ?? "출처 없음"})`,
          indent(artifact.content, 6),
        );
      }
    }
  }
  if (unresolved.length > 0) {
    lines.push("확인할 사항:");
    for (const item of unresolved) {
      lines.push(`  ${item.id} [${item.kind}] ${item.content}`);
    }
  }
  return { json, text: lines.join("\n") };
}

function indent(text: string, width: number): string {
  const pad = " ".repeat(width);
  return text
    .split("\n")
    .map((line) => `${pad}${line}`)
    .join("\n");
}

// ─── done, withdraw, answer ─────────────────────────────────────────────────

export function done(ctx: Context, taskId: string): Output {
  ctx.ledger.completeTask(ctx.actor, { taskId });
  return {
    json: { taskId, status: "done" },
    text: `작업 ${taskId}를 완료로 했다. 다음 바퀴에 세션이 끝난다`,
  };
}

export function withdraw(ctx: Context, requestId: string): Output {
  const request = ctx.ledger.getRequest(requestId);
  const delegations = request.delegations.filter((item) => !item.cleared);
  if (delegations.length === 0) {
    throw new Error(`요청 ${requestId}에 거둘 맡긴 범위가 없다`);
  }
  for (const delegation of delegations) {
    ctx.ledger.clearDelegation(ctx.actor, { delegationId: delegation.id });
  }
  return {
    json: { requestId, cleared: delegations.map((item) => item.id) },
    text: `요청 ${requestId}의 맡긴 것을 거뒀다. 다음 바퀴에 세션이 끝난다`,
  };
}

// ─── close ──────────────────────────────────────────────────────────────────

/** 닫힌 이유의 이름. 값은 원장의 것이다 */
const CLOSED_TEXT: Readonly<Record<ClosedReason, string>> = {
  completed: "완료",
  withdrawn: "철회",
  transferred: "이관",
  declined: "맡지 않음",
  not_a_request: "요청 아님",
};

function closedReasonOf(value: string): ClosedReason {
  if (!Object.hasOwn(CLOSED_TEXT, value)) {
    throw new Error(`--reason은 ${Object.keys(CLOSED_TEXT).join(", ")} 가운데 하나다: ${value}`);
  }
  return value as ClosedReason;
}

/**
 * 사용자가 요청을 닫는다. 원장의 닫기 규칙을 그대로 따른다.
 * - 이유를 적지 않으면 작업이 모두 완료일 때 완료(completed), 아니면 철회(withdrawn)다.
 * - 철회는 원장이 한 번에 닫지 못하게 한다. 끝내기로 정한 뒤(setEnding) 그 결정을 가리켜 닫는다. 이미 철회로 정해
 *   둔 결정이 있으면(앞서 닫다가 멈춘 경우) 새로 정하지 않고 그것으로 닫는다.
 * - 그 밖의 이유는 원장에 그대로 넘긴다. 원장이 거부하면 그 까닭이 오류가 된다.
 * 진행 중인 배정은 원장의 규칙대로 이어 갈 수 없게 되고, 다음 바퀴에 조율이 세션을 끝낸다.
 */
export function close(ctx: Context, requestId: string, reasonText: string): Output {
  const request = ctx.ledger.getRequest(requestId);
  const reason =
    reasonText === ""
      ? request.tasks.length > 0 && request.tasks.every((task) => task.status === "done")
        ? "completed"
        : "withdrawn"
      : closedReasonOf(reasonText);
  if (reason === "withdrawn") {
    const endingId =
      request.ending?.reason === "withdrawn"
        ? request.ending.id
        : ctx.ledger.setEnding(ctx.actor, { requestId, endingReason: "withdrawn" }).id;
    ctx.ledger.closeRequest(ctx.actor, { requestId, endingId });
  } else {
    ctx.ledger.closeRequest(ctx.actor, { requestId, closedReason: reason });
  }
  const after = ctx.ledger.getRequest(requestId);
  const active = after.assignments.filter((item) => item.status === "active").length;
  return {
    json: { requestId, closedReason: after.closure?.reason ?? reason, activeAssignments: active },
    text: `요청 ${requestId}를 닫았다: ${CLOSED_TEXT[reason]}(${reason})${active > 0 ? `. 진행 중인 배정 ${active}개는 다음 바퀴에 세션이 끝난다` : ""}`,
  };
}

export function answer(ctx: Context, openItemId: string, text: string): Output {
  if (text.trim() === "") {
    throw new Error("--text를 적는다");
  }
  // 이 명령은 질문인 확인할 사항에만 답한다. 다른 종류(미확인, 어긋남 등)는 거부한다.
  const item = [...ctx.ledger.listRequests(), ...ctx.ledger.listRequests({ state: "done" })]
    .flatMap((summary) => ctx.ledger.getRequest(summary.id).openItems)
    .find((one) => one.id === openItemId);
  if (item === undefined) {
    throw new Error(`확인할 사항 ${openItemId}이(가) 없다`);
  }
  if (item.kind !== "question") {
    throw new Error(
      `확인할 사항 ${openItemId}은(는) 질문이 아니다(${item.kind}). answer는 질문에만 답한다`,
    );
  }
  ctx.ledger.resolveOpenItem(ctx.actor, { openItemId, answer: text });
  return { json: { openItemId, answered: true }, text: `확인할 사항 ${openItemId}에 답했다` };
}

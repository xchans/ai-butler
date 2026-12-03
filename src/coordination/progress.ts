// 진척. 한 바퀴의 끝에 요청의 지금 상태에서 목록에 보일 한 줄을 다시 짓는다(스펙의 "진척" 표 가운데 2~6과 맨 앞의 완료 조각).
import type { RequestView, TaskView } from "../request-ledger/index.ts";

const TITLE_MAX = 40;

/** 작업 제목. 원장의 작업에는 제목이 없어 할 일의 첫 줄을 줄여 쓴다 */
export function taskTitle(task: TaskView): string {
  const line = task.work.split("\n")[0]?.trim() ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

const DISPLAY_TEXT: Partial<Record<NonNullable<TaskView["display"]>, string>> = {
  on_hold: "보류",
  must_stop: "멈춰야 함",
  predecessor_cancelled: "선행 작업 취소됨",
};

function partyName(party: { readonly kind: string; readonly name?: string }): string {
  return party.kind === "user" ? "사용자" : (party.name ?? "");
}

/** 끝나지 않은 작업 하나의 조각. 없으면 null */
function pieceOf(request: RequestView, task: TaskView): string | null {
  const title = taskTitle(task);
  const unresolved = request.openItems.filter(
    (item) => item.taskId === task.id && item.state === "unresolved",
  );
  if (unresolved.some((item) => item.kind === "question" || item.kind === "approval")) {
    return `${title}: 답이 필요함`;
  }
  const shown = task.display === null ? undefined : DISPLAY_TEXT[task.display];
  if (shown !== undefined) {
    return `${title}: ${shown}`;
  }
  if (task.display === "waiting") {
    return `${title}: ${task.waitingFor === null ? "" : partyName(task.waitingFor.party)} 기다림`;
  }
  if (task.display === "actionable" && task.turn?.kind === "user") {
    return `${title}: 남음`;
  }
  const active = request.assignments.find(
    (item) => item.taskId === task.id && item.status === "active",
  );
  if (active !== undefined) {
    const progress = active.reports.filter((report) => report.kind === "progress").at(-1);
    const first = progress?.content.split("\n")[0]?.trim();
    return first === undefined || first === "" ? `${title}: 배정함` : first;
  }
  return null;
}

/**
 * 요청의 진척을 짓는다. 맡긴 범위가 있거나 배정이 있었던 열린 요청이 대상이고, 아니면 undefined(건드리지 않음)다.
 * 지을 것이 없으면 null(비움)이다.
 */
export function buildProgress(request: RequestView): string | null | undefined {
  if (request.closure !== null) {
    return undefined;
  }
  if (request.delegations.length === 0 && request.assignments.length === 0) {
    return undefined;
  }
  const pieces: string[] = [];
  const completed = request.tasks
    .filter((task) => task.status === "done" && task.delegationId !== null)
    .sort((a, b) => (a.lastFinishedSeq ?? 0) - (b.lastFinishedSeq ?? 0))
    .at(-1);
  if (completed !== undefined) {
    pieces.push(`${taskTitle(completed)} 완료`);
  }
  for (const task of request.tasks) {
    if (task.status === "done" || task.status === "cancelled") {
      continue;
    }
    const piece = pieceOf(request, task);
    if (piece !== null) {
      pieces.push(piece);
    }
  }
  return pieces.length === 0 ? null : pieces.join(" · ");
}

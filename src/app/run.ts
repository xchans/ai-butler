// 상시 실행. 정해 둔 간격마다 조율을 한 바퀴 돌리고 바퀴마다 상태 파일을 적는다. 한 홈에 하나만 돈다.
// 구동기는 부르는 쪽이 넘긴다. 진입점(cli.ts)은 언제나 paseoDriver를 넘기고, 테스트만 가짜 구동기를 넘긴다.
import { join } from "node:path";
import type { Collected, Driver, Runtime } from "../agent-runtime/index.ts";
import { openRuntime } from "../agent-runtime/index.ts";
import { type CoordinateResult, coordinate, type Execution } from "../coordination/index.ts";
import { type Ledger, openLedger } from "../request-ledger/index.ts";
import { openRoster } from "../teammates/index.ts";
import { fixedJudge } from "./judge.ts";
import { acquireLock, releaseLock, type SessionStatusLine, writeStatus } from "./status.ts";

/** 새 팀원에 쓸 기본 실행 설정. 이번 조각에서는 새 팀원을 만들지 않지만 조율의 설정에 꼭 준다 */
export const DEFAULT_EXECUTION: Execution = {
  agent: "claude",
  model: "claude-sonnet-5-5",
  effort: "medium",
};

/** 이번 조각의 동시에 진행할 배정의 한도 */
export const RUN_LIMIT = 1;

export const DEFAULT_INTERVAL_MS = 5_000;

export type RunOptions = {
  readonly home: string;
  readonly driver: Driver;
  readonly intervalMs?: number;
  /** 한 바퀴만 돌고 끝난다 */
  readonly once?: boolean;
  /** 멈추라는 신호. 받으면 하던 바퀴를 마치고 닫은 뒤 끝난다 */
  readonly stop?: AbortSignal;
  readonly log?: (line: string) => void;
  /** 바퀴를 마칠 때마다 부른다. 테스트가 바퀴를 세는 데 쓴다 */
  readonly onLap?: (result: CoordinateResult) => void;
};

/**
 * 질문도 결과도 없이 턴을 마친 세션. 확실할 때만 적는다: 그 바퀴에 세션이 쉬는 중이고, 런타임에서 받을 것을 한 번 더
 * 받아도(받았다고 알리지 않는다. 다음 바퀴의 받기가 받는다) 그 배정의 질문·결과가 없고, 원장에도 가장 나중에 전한 지시
 * 뒤의 질문·결과가 없을 때다. 한 번 더 받지 못하면 확실하지 않으므로 아무것도 적지 않는다.
 */
async function idleWithoutReport(
  ledger: Ledger,
  runtime: Runtime,
  sessions: readonly { assignmentId: string; status: string }[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const idle = sessions.filter((session) => session.status === "idle");
  if (idle.length === 0) {
    return out;
  }
  let pending: readonly Collected[];
  try {
    pending = await runtime.collect();
  } catch {
    return out;
  }
  const active = new Map(ledger.listAssignments().map((item) => [item.id, item]));
  for (const session of idle) {
    const assignment = active.get(session.assignmentId);
    if (assignment === undefined) {
      continue;
    }
    const waiting = pending.some(
      (item) =>
        "content" in item && item.assignmentId === session.assignmentId && item.kind !== "progress",
    );
    if (waiting) {
      continue;
    }
    const view = ledger
      .getRequest(assignment.requestId)
      .assignments.find((item) => item.id === assignment.id);
    if (view === undefined) {
      continue;
    }
    const lastSent = Math.max(
      0,
      ...view.instructions.filter((item) => !item.undelivered).map((item) => item.createdSeq),
    );
    if (
      view.reports.some((report) => report.kind !== "progress" && report.receivedSeq > lastSent)
    ) {
      continue;
    }
    out.add(session.assignmentId);
  }
  return out;
}

function wait(ms: number, stop: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (stop?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      stop?.removeEventListener("abort", done);
      resolve();
    }
    stop?.addEventListener("abort", done, { once: true });
  });
}

/** 상시 실행을 돈다. 끝날 때의 종료 코드를 돌려준다 */
export async function runLoop(options: RunOptions): Promise<number> {
  const log = options.log ?? (() => {});
  const owner = acquireLock(options.home);
  if (owner !== null) {
    log(`이미 상시 실행이 돌고 있다(pid ${owner}). 시작하지 않는다`);
    return 1;
  }
  const ledger = openLedger({ path: join(options.home, "ledger.sqlite") });
  const roster = openRoster({ path: join(options.home, "teammates.sqlite") });
  const runtime = openRuntime({ driver: options.driver, home: options.home });
  log(
    `상시 실행을 시작했다(pid ${process.pid}, 간격 ${options.intervalMs ?? DEFAULT_INTERVAL_MS}ms)`,
  );
  try {
    for (;;) {
      const reach = await runtime.check();
      let result: CoordinateResult;
      try {
        result = await coordinate({
          ledger,
          roster,
          runtime,
          judge: fixedJudge,
          settings: {
            defaultExecution: DEFAULT_EXECUTION,
            limit: RUN_LIMIT,
            workspaces: join(options.home, "workspaces"),
          },
        });
      } catch (error) {
        result = {
          done: {
            reports: 0,
            instructions: 0,
            assignments: 0,
            closedAssignments: 0,
            openItems: 0,
            voidedOpenItems: 0,
            progress: 0,
          },
          skipped: [],
          runtimeIssues: [`바퀴를 마치지 못했다: ${(error as Error).message}`],
        };
      }
      const sessions = await runtime.sessions().catch(() => []);
      const idle = await idleWithoutReport(ledger, runtime, sessions);
      const lines: SessionStatusLine[] = sessions.map((session) => ({
        assignmentId: session.assignmentId,
        status: session.status,
        lastSentAt: session.lastSentAt,
        idleWithoutReport: idle.has(session.assignmentId),
      }));
      writeStatus(options.home, {
        version: 1,
        pid: process.pid,
        lapFinishedAt: new Date().toISOString(),
        paseo: reach.reachable
          ? { reachable: true }
          : { reachable: false, code: reach.code, reason: reach.reason },
        sessions: lines,
        skipped: result.skipped,
        runtimeIssues: result.runtimeIssues,
      });
      const counts = Object.entries(result.done)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} ${count}`);
      if (counts.length > 0 || result.skipped.length > 0 || !reach.reachable) {
        log(
          `바퀴: ${counts.join(", ") || "새로 한 일 없음"}${reach.reachable ? "" : `, Paseo에 닿지 못함(${reach.code})`}${result.skipped.length === 0 ? "" : `, 건너뜀 ${result.skipped.length}`}`,
        );
      }
      options.onLap?.(result);
      if (options.once || options.stop?.aborted) {
        break;
      }
      await wait(options.intervalMs ?? DEFAULT_INTERVAL_MS, options.stop);
      if (options.stop?.aborted) {
        break;
      }
    }
  } finally {
    await runtime.close();
    ledger.close();
    roster.close();
    releaseLock(options.home);
    log("상시 실행을 멈췄다. 팀원의 세션은 그대로 둔다");
  }
  return 0;
}

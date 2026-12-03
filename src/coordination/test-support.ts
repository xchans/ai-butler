// 조율 테스트가 함께 쓰는 도우미. 원장과 명부는 실제 구현을 임시 파일로, 런타임은 가짜 구동기로, 판단 함수는 가짜로
// 연다. 다른 모듈은 index.ts만 쓴다. 이름과 글은 모두 지어낸 것이다.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeDriver, fakeDriver, openRuntime, type Runtime } from "../agent-runtime/index.ts";
import { type Actor, type Ledger, openLedger } from "../request-ledger/index.ts";
import { INITIAL_PERMIT_NAME, openRoster, type Roster } from "../teammates/index.ts";
import { type CoordinateInternals, coordinateWith } from "./coordinate.ts";
import type { ChosenPermit, CoordinateResult, Judge, PickTeammateAnswer } from "./types.ts";

export const user: Actor = { kind: "user", via: "command" };
export const EXECUTION = { agent: "claude", model: "claude-haiku-5-5", effort: "low" } as const;

export type World = {
  readonly home: string;
  readonly ledger: Ledger;
  readonly roster: Roster;
  driver: FakeDriver;
  runtime: Runtime;
  readonly teammateId: string;
  /** 처음 있는 허용 항목(샌드박스 명령)의 식별자. 민지에게 부여돼 있다 */
  readonly sandboxPermit: string;
  /** 판단 함수가 돌려줄 답. 바꾸면 다음 물음부터 쓴다 */
  pick: (taskId: string) => PickTeammateAnswer;
  readonly picks: string[];
  lap(internals?: CoordinateInternals, limit?: number): Promise<CoordinateResult>;
  /** 요청 하나, 작업 하나, 그 작업만 고른 맡긴 범위를 만든다 */
  delegate(work: string): { requestId: string; taskId: string; delegationId: string };
  /** 런타임을 닫고 같은 홈으로 다시 연다(같은 가짜 구동기) */
  reopen(): Promise<void>;
  /** 모두 닫고 임시 홈을 치운다 */
  close(): Promise<void>;
};

export async function makeWorld(): Promise<World> {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "aib-coord-")));
  const ledger = openLedger({ path: join(home, "ledger.sqlite") });
  const roster = openRoster({ path: join(home, "teammates.sqlite") });
  const sandboxPermit = roster.listPermits().find((item) => item.name === INITIAL_PERMIT_NAME)?.id;
  if (sandboxPermit === undefined) {
    throw new Error("처음 있는 허용 항목이 없다");
  }
  const { id: teammateId } = roster.addTeammate(user, {
    name: "민지",
    role: "자료 정리",
    execution: EXECUTION,
    guidelines: ["표로 정리한다"],
    permits: [sandboxPermit],
  });
  const open = (driver: FakeDriver) =>
    openRuntime({ driver, home, waits: { stop: 2_000 }, timer: async () => {} });
  const driver = fakeDriver();
  const picks: string[] = [];
  const world: World = {
    home,
    ledger,
    roster,
    driver,
    runtime: open(driver),
    teammateId,
    sandboxPermit,
    pick: () => ({
      kind: "teammate",
      teammateId,
      permits: [{ permitId: sandboxPermit, version: 1 }],
    }),
    picks,
    lap: (internals, limit = 4) => {
      const judge: Judge = {
        pickTeammate: (input) => {
          picks.push(input.taskId);
          return world.pick(input.taskId);
        },
        writeInstruction: (input) => ({ work: input.work, expected: `${input.work}의 결과 파일` }),
      };
      return coordinateWith(
        {
          ledger,
          roster,
          runtime: world.runtime,
          judge,
          settings: {
            defaultExecution: EXECUTION,
            limit,
            workspaces: join(home, "workspaces"),
          },
        },
        internals,
      );
    },
    delegate: (work) => {
      const { id: requestId } = ledger.createRequest(user, { stated: { title: `${work} 요청` } });
      const { id: taskId } = ledger.addTask(user, { requestId, work });
      const { id: delegationId } = ledger.setDelegation(user, {
        requestId,
        content: `${work}을(를) 맡긴다`,
        whole: false,
        taskIds: [taskId],
      });
      return { requestId, taskId, delegationId };
    },
    reopen: async () => {
      await world.runtime.close();
      world.runtime = open(world.driver);
    },
    close: async () => {
      await world.runtime.close();
      ledger.close();
      roster.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
  return world;
}

/** 원장에서 그 작업의 배정들. 만든 차례대로다 */
export function assignmentsOf(world: World, requestId: string, taskId: string) {
  return world.ledger
    .getRequest(requestId)
    .assignments.filter((item) => item.taskId === taskId)
    .sort((a, b) => a.createdSeq - b.createdSeq);
}

/** 그 작업에 달린 확인할 사항들 */
export function openItemsOf(world: World, requestId: string, taskId: string) {
  return world.ledger.getRequest(requestId).openItems.filter((item) => item.taskId === taskId);
}

export const permit = (permitId: string, version: number): ChosenPermit => ({ permitId, version });

/** 새로 한 일이 하나도 없는지 */
export function nothingDone(result: CoordinateResult): boolean {
  return Object.values(result.done).every((count) => count === 0);
}

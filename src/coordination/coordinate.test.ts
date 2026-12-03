// 첫 실행 조각 B2의 조율 한 바퀴를 본다. 원장과 명부는 실제 구현을 임시 파일로, 런타임은 가짜 구동기로, 판단 함수는
// 가짜로 연다. 실제 세션을 띄우지 않고 네트워크를 쓰지 않는다. 이름과 글은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { REPORTING_GUIDE } from "./instruction.ts";
import {
  assignmentsOf,
  makeWorld,
  nothingDone,
  openItemsOf,
  permit,
  user,
  type World,
} from "./test-support.ts";

class Crash extends Error {}

/** 한 번만 그 지점에서 죽은 것처럼 던진다 */
function crashOnceAt(point: string) {
  let fired = false;
  return {
    at: (at: string) => {
      if (at === point && !fired) {
        fired = true;
        throw new Crash(`${point}에서 죽음`);
      }
    },
  };
}

async function assigned(world: World, work = "자료 정리") {
  const ids = world.delegate(work);
  await world.lap();
  const [assignment] = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.ok(assignment, "배정이 있다");
  return { ...ids, assignmentId: assignment.id };
}

test("B2 받기: 진행·결과 보고가 받은 대로 그 배정에 적히고 받았다고 알린 뒤 다시 나오지 않으며, 보고가 있는 진행 중 배정의 할 일 작업은 진행 중으로 옮겨진다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world);
  await world.driver.report(assignmentId, { kind: "progress", content: "표를 만드는 중\n자세히" });
  const first = await world.lap();
  assert.equal(first.done.reports, 1);
  const request = world.ledger.getRequest(requestId);
  assert.equal(request.tasks.find((task) => task.id === taskId)?.status, "in_progress");
  await world.driver.report(assignmentId, {
    kind: "result",
    content: "정리했다",
    artifacts: [{ title: "결과", content: "표.md", source: "작업 폴더" }],
  });
  world.driver.finishMain(assignmentId);
  assert.equal((await world.lap()).done.reports, 1);
  const [view] = assignmentsOf(world, requestId, taskId);
  assert.deepEqual(
    view?.reports.map((report) => [report.kind, report.content]),
    [
      ["progress", "표를 만드는 중\n자세히"],
      ["result", "정리했다"],
    ],
  );
  assert.equal(view?.reports[1]?.artifacts[0]?.content, "표.md");
  assert.deepEqual(await world.runtime.collect(), []);
});

test("B2 받기: 보고를 적은 뒤 받았다고 알리기 전에 죽은 것처럼 만들면 다음 바퀴에 그 보고가 한 번만 적혀 있다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world);
  await world.driver.report(assignmentId, { kind: "progress", content: "진행" });
  await assert.rejects(world.lap(crashOnceAt("reported")), Crash);
  await world.reopen();
  const again = await world.lap();
  assert.equal(again.done.reports, 0, "이미 적힌 보고는 새로 세지 않는다");
  assert.equal(assignmentsOf(world, requestId, taskId)[0]?.reports.length, 1);
  assert.deepEqual(await world.runtime.collect(), []);
});

test("B2 받기: 끝났거나 중단된 배정에 뒤늦게 온 보고는 적고 받았다고 알리되 작업의 상태를 옮기지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId, delegationId } = await assigned(world);
  world.ledger.clearDelegation(user, { delegationId });
  // 멈추는 사유를 적은 직후(세션을 끝내기 전)에 팀원의 보고가 들어온다.
  await world.lap({
    at: async (point) => {
      if (point === "stop_requested") {
        await world.driver.report(assignmentId, { kind: "progress", content: "늦은 진행" });
      }
    },
  });
  assert.equal(assignmentsOf(world, requestId, taskId)[0]?.status, "stopped");
  const late = await world.lap();
  assert.equal(late.done.reports, 1);
  assert.equal(assignmentsOf(world, requestId, taskId)[0]?.reports[0]?.content, "늦은 진행");
  assert.equal(world.ledger.getRequest(requestId).tasks[0]?.status, "todo");
  assert.deepEqual(await world.runtime.collect(), []);
});

test("B2 배정: 작업 폴더를 만들고 배정과 처음 지시를 한 쓰기로 적은 뒤 세션이 소개서와 처음 지시로 뜬다. 넘긴 항목은 고른 것 가운데 부여된 것뿐이고 범위는 그것만 합친 값이며 배정에 식별자·판본·부여의 식별자가 적힌다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { id: extra } = world.roster.addPermit(user, {
    name: "자료 읽기",
    content: { read: ["/ex/data"] },
    approval: "none",
  });
  world.roster.grant(user, { teammateId: world.teammateId, permitId: extra });
  const { requestId, taskId } = world.delegate("자료 정리");
  const result = await world.lap();
  assert.equal(result.done.assignments, 1);
  const [assignment] = assignmentsOf(world, requestId, taskId);
  assert.ok(assignment);
  const workspace = join(world.home, "workspaces", taskId);
  assert.ok(existsSync(workspace));
  assert.equal(assignment.workspace, workspace);
  const grant = world.roster
    .permissions(world.teammateId)
    .find((item) => item.permitId === world.sandboxPermit);
  assert.deepEqual(assignment.permits, [
    { permitId: world.sandboxPermit, version: 1, basis: { kind: "grant", id: grant?.grantId } },
  ]);
  assert.deepEqual(assignment.scope, {
    read: [],
    write: [],
    commands: "sandboxed",
    network: "none",
    tools: [],
  });
  const [launch] = world.driver.launches;
  assert.equal(launch?.assignmentId, assignment.id);
  assert.equal(launch?.teammate.instructions, world.roster.brief(world.teammateId));
  assert.equal(launch?.instruction.id, assignment.instructions[0]?.id);
  assert.equal(launch?.instruction.text, assignment.instructions[0]?.content);
  assert.deepEqual(launch?.scope.read, [], "부여됐지만 고르지 않은 항목은 넘기지 않는다");
});

test("B2 배정: 처음 지시에는 할 일, 기대하는 결과, 보고하는 방법(진행 첫 줄은 목록의 한 줄, 결과와 근거, 막히면 질문)이 들어 있다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId } = await assigned(world, "회의록 요약");
  const text = assignmentsOf(world, requestId, taskId)[0]?.instructions[0]?.content ?? "";
  assert.match(text, /회의록 요약/);
  assert.match(text, /회의록 요약의 결과 파일/);
  assert.ok(text.includes(REPORTING_GUIDE));
  assert.match(text, /첫 줄은 목록에 그대로 보일 한 줄/);
  assert.match(text, /결과\(result\).*근거/);
  assert.match(text, /질문\(question\)/);
});

test("B2 배정: 판단 함수가 고른 항목이 없으면 작업 폴더만 열린 바탕 범위다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  world.pick = () => ({ kind: "teammate", teammateId: world.teammateId, permits: [] });
  const { requestId, taskId } = await assigned(world);
  const [assignment] = assignmentsOf(world, requestId, taskId);
  assert.deepEqual(assignment?.permits, []);
  assert.deepEqual(world.driver.launches[0]?.scope, {
    read: [],
    write: [],
    commands: "none",
    network: "none",
    tools: [],
  });
});

async function refusedPick(world: World, label: string) {
  const { requestId, taskId } = world.delegate(label);
  const first = await world.lap();
  assert.equal(first.done.assignments, 0, label);
  assert.equal(first.done.openItems, 1, label);
  const items = openItemsOf(world, requestId, taskId);
  assert.equal(items.length, 1, label);
  assert.equal(items[0]?.kind, "question");
  const notices = world.ledger.listNotices({ requestId });
  assert.equal(notices.filter((notice) => notice.kind === "open_item").length, 1, label);
  const again = await world.lap();
  assert.equal(again.done.openItems, 0, `${label}: 한 바퀴 더 돌아도 늘지 않는다`);
  assert.equal(openItemsOf(world, requestId, taskId).length, 1, label);
  assert.deepEqual(world.driver.launches, [], label);
}

test("B2 배정: 부여되지 않은 항목, each_use 항목, 밖으로 쓰는 항목, 맡길 때와 판본이 다른 항목을 고르거나 판단 함수가 정할 수 없다고 하면 배정하지 않고 질문과 알릴 일을 남기며, 한 바퀴 더 돌아도 늘지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { id: ungranted } = world.roster.addPermit(user, {
    name: "안 준 것",
    content: { read: ["/ex/a"] },
    approval: "none",
  });
  const { id: eachUse } = world.roster.addPermit(user, {
    name: "승인",
    content: { write: ["/ex/w"] },
    approval: "each_use",
  });
  const { id: outward } = world.roster.addPermit(user, {
    name: "밖",
    content: { network: "any" },
    approval: "none",
    outward: true,
  });
  const cases: [string, () => ReturnType<World["pick"]>][] = [
    [
      "부여 안 됨",
      () => ({ kind: "teammate", teammateId: world.teammateId, permits: [permit(ungranted, 1)] }),
    ],
    [
      "each_use",
      () => ({ kind: "teammate", teammateId: world.teammateId, permits: [permit(eachUse, 1)] }),
    ],
    [
      "밖으로 씀",
      () => ({ kind: "teammate", teammateId: world.teammateId, permits: [permit(outward, 1)] }),
    ],
    [
      "판본 다름",
      () => ({
        kind: "teammate",
        teammateId: world.teammateId,
        permits: [permit(world.sandboxPermit, 9)],
      }),
    ],
    ["정할 수 없음", () => ({ kind: "undecidable", question: "누구에게 맡길지 모르겠다" })],
  ];
  for (const [label, pick] of cases) {
    world.pick = pick;
    await refusedPick(world, label);
  }
});

test("B2 배정: 맡기지 않은 작업, 풀리지 않은 확인할 사항이 달린 작업에는 배정하지 않고, 진행 중인 배정이 한도(1)에 이르면 더 배정하지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { id: requestId } = world.ledger.createRequest(user, {
    stated: { title: "맡기지 않은 요청" },
  });
  world.ledger.addTask(user, { requestId, work: "맡기지 않은 일" });
  world.pick = () => ({ kind: "undecidable", question: "모르겠다" });
  const blocked = world.delegate("질문이 달린 일");
  await world.lap();
  assert.equal(openItemsOf(world, blocked.requestId, blocked.taskId).length, 1);
  world.pick = () => ({ kind: "teammate", teammateId: world.teammateId, permits: [] });
  const a = world.delegate("첫째 일");
  const b = world.delegate("둘째 일");
  const result = await world.lap(undefined, 1);
  assert.equal(result.done.assignments, 1);
  assert.equal(world.ledger.listAssignments().length, 1);
  assert.equal(assignmentsOf(world, a.requestId, a.taskId).length, 1);
  assert.equal(assignmentsOf(world, b.requestId, b.taskId).length, 0);
  assert.equal(assignmentsOf(world, blocked.requestId, blocked.taskId).length, 0);
  assert.equal(world.ledger.getRequest(requestId).assignments.length, 0);
});

test("B2 배정: 가장 나중 결과 보고가 아직 판정되지 않은 작업과 이번 바퀴에 배정을 끝내거나 중단한 작업에는 배정하지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world);
  await world.driver.report(assignmentId, { kind: "result", content: "결과" });
  world.driver.finishMain(assignmentId);
  await world.lap();
  world.driver.failWith(assignmentId, "지어낸 오류");
  const failedLap = await world.lap();
  assert.equal(failedLap.done.closedAssignments, 1);
  assert.equal(failedLap.done.assignments, 0, "이번 바퀴에 중단한 작업에는 배정하지 않는다");
  const next = await world.lap();
  assert.equal(next.done.assignments, 0, "판정을 기다리는 작업에는 배정하지 않는다");
  assert.equal(assignmentsOf(world, requestId, taskId).length, 1);
});

test("B2 시작하지 못하면: 연결하지 못함·버전이 맞지 않음·닿았는지 모름이면 배정을 그대로 두고 까닭을 결과로 돌려주며 다음 바퀴에 같은 식별자로 다시 띄운다", async (t) => {
  for (const connection of ["unreachable", "version_mismatch", "lost_request"] as const) {
    const world = await makeWorld();
    t.after(() => world.close());
    world.driver.setConnection(connection);
    const { requestId, taskId } = world.delegate("자료 정리");
    const first = await world.lap();
    assert.equal(first.done.assignments, 1, connection);
    assert.ok(first.runtimeIssues.length > 0, connection);
    world.driver.setConnection("ok");
    await world.lap();
    const all = assignmentsOf(world, requestId, taskId);
    assert.equal(all.length, 1, connection);
    assert.equal(all[0]?.status, "active", connection);
    assert.deepEqual(
      world.driver.launches.map((launch) => launch.assignmentId),
      [all[0]?.id],
      connection,
    );
    assert.equal((await world.runtime.sessions())[0]?.status, "running", connection);
  }
});

test("B2 시작하지 못하면: 그 밖의 거부면 start_refused로 중단하고 까닭을 적으며, 범위를 바꿔 다시 시도하지 않고 다음 바퀴에 질문을 남긴다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  world.roster.updateTeammate(user, {
    teammateId: world.teammateId,
    execution: { agent: "claude", model: "ex-unknown-model", effort: "low" },
  });
  const { requestId, taskId } = world.delegate("자료 정리");
  const first = await world.lap();
  const [stopped] = assignmentsOf(world, requestId, taskId);
  assert.equal(stopped?.status, "stopped");
  assert.deepEqual(stopped?.stopRequest?.reasons, ["start_refused"]);
  assert.match(stopped?.stopRequest?.note ?? "", /unsupported_execution/);
  assert.equal(first.done.closedAssignments, 1);
  const second = await world.lap();
  assert.equal(second.done.openItems, 1);
  const [question] = openItemsOf(world, requestId, taskId);
  assert.equal(question?.cause, `blocked:${stopped?.id}`);
  assert.equal(assignmentsOf(world, requestId, taskId).length, 1);
  assert.deepEqual(world.driver.launches, []);
});

test("B2 맞추기: 작업이 완료됐으면 끝남, 맡긴 것을 거뒀으면 그 사유로 중단하고, 끝내는 순서는 멈추는 사유 → end → 끝남이나 중단이다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const done = await assigned(world, "완료할 일");
  world.ledger.completeTask(user, { taskId: done.taskId });
  await world.lap();
  const [ended] = assignmentsOf(world, done.requestId, done.taskId);
  assert.equal(ended?.status, "ended");
  assert.deepEqual(ended?.stopRequest?.reasons, ["task_finished"]);
  assert.deepEqual(world.driver.removals, [done.assignmentId]);

  const withdrawn = await assigned(world, "거둘 일");
  world.ledger.clearDelegation(user, { delegationId: withdrawn.delegationId });
  await world.lap();
  const [stopped] = assignmentsOf(world, withdrawn.requestId, withdrawn.taskId);
  assert.equal(stopped?.status, "stopped");
  assert.deepEqual(stopped?.stopRequest?.reasons, ["out_of_scope"]);
  assert.equal(
    (await world.runtime.sessions()).find((s) => s.assignmentId === withdrawn.assignmentId)?.status,
    "ended",
  );
});

test("B2 맞추기: 배정에 적어 둔 부여가 명부에 없거나 항목의 판본이 다르면 roster_changed로 중단한다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const revoked = await assigned(world, "거둔 부여");
  world.roster.revoke(user, { teammateId: world.teammateId, permitId: world.sandboxPermit });
  await world.lap();
  assert.deepEqual(
    assignmentsOf(world, revoked.requestId, revoked.taskId)[0]?.stopRequest?.reasons,
    ["roster_changed"],
  );

  world.roster.grant(user, { teammateId: world.teammateId, permitId: world.sandboxPermit });
  world.pick = () => ({
    kind: "teammate",
    teammateId: world.teammateId,
    permits: [permit(world.sandboxPermit, 1)],
  });
  const bumped = await assigned(world, "판본이 바뀜");
  world.roster.updatePermit(user, {
    permitId: world.sandboxPermit,
    content: { commands: "sandboxed", read: ["/ex/r"] },
  });
  await world.lap();
  assert.deepEqual(assignmentsOf(world, bumped.requestId, bumped.taskId)[0]?.stopRequest?.reasons, [
    "roster_changed",
  ]);
});

test("B2 맞추기: 세션이 실패나 잃어버림이면 session_failed, 끝냄으로 나오면 interrupted로 중단한다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const failed = await assigned(world, "실패");
  world.driver.failWith(failed.assignmentId, "지어낸 오류");
  await world.lap();
  assert.deepEqual(assignmentsOf(world, failed.requestId, failed.taskId)[0]?.stopRequest?.reasons, [
    "session_failed",
  ]);

  const lost = await assigned(world, "잃어버림");
  world.driver.vanish(lost.assignmentId);
  await world.lap();
  assert.deepEqual(assignmentsOf(world, lost.requestId, lost.taskId)[0]?.stopRequest?.reasons, [
    "session_failed",
  ]);

  const outside = await assigned(world, "밖에서 끝냄");
  await world.runtime.end(outside.assignmentId);
  await world.lap();
  const [interrupted] = assignmentsOf(world, outside.requestId, outside.taskId);
  assert.deepEqual(interrupted?.stopRequest?.reasons, ["interrupted"]);
  assert.equal(interrupted?.status, "stopped");
});

test("B2 맞추기: end가 확인하지 못하면(unreachable) 배정을 그대로 두고 다음 바퀴에 마저 끝낸다. 띄웠는지 확정되지 않은 채 멈추는 사유가 적힌 배정은 start를 다시 부르지 않고 end로 끝낸다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const a = await assigned(world, "닿지 않음");
  world.ledger.completeTask(user, { taskId: a.taskId });
  world.driver.setConnection("unreachable");
  const blocked = await world.lap();
  assert.ok(blocked.runtimeIssues.length > 0);
  assert.equal(assignmentsOf(world, a.requestId, a.taskId)[0]?.status, "active");
  world.driver.setConnection("ok");
  await world.lap();
  assert.equal(assignmentsOf(world, a.requestId, a.taskId)[0]?.status, "ended");

  world.driver.setConnection("lost_response");
  const b = world.delegate("확정되지 않은 띄우기");
  await world.lap();
  world.driver.setConnection("ok");
  world.ledger.completeTask(user, { taskId: b.taskId });
  const launches = world.driver.launches.length;
  await world.lap();
  const [closed] = assignmentsOf(world, b.requestId, b.taskId);
  assert.equal(closed?.status, "ended");
  assert.equal(world.driver.launches.length, launches, "start를 다시 부르지 않는다");
  assert.equal(world.driver.session(closed?.id ?? "")?.gone, true, "있던 세션은 찾아서 끝낸다");
});

test("B2 맞추기: 원장에 진행 중인 배정이 없는 세션은 끝낸다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  await world.runtime
    .start({
      assignmentId: "as-ownerless",
      teammate: { id: world.teammateId, name: "민지", instructions: "" },
      instruction: { id: "in-ownerless", text: "주인 없음" },
      workspace: join(world.home, "workspaces", "ownerless"),
      scope: { read: [], write: [], commands: "none", network: "none", tools: [] },
      execution: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
    })
    .catch(async () => {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(join(world.home, "workspaces", "ownerless"), { recursive: true, mode: 0o700 });
      await world.runtime.start({
        assignmentId: "as-ownerless",
        teammate: { id: world.teammateId, name: "민지", instructions: "" },
        instruction: { id: "in-ownerless", text: "주인 없음" },
        workspace: join(world.home, "workspaces", "ownerless"),
        scope: { read: [], write: [], commands: "none", network: "none", tools: [] },
        execution: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
      });
    });
  await world.lap();
  assert.equal(
    (await world.runtime.sessions()).find((s) => s.assignmentId === "as-ownerless")?.status,
    "ended",
  );
});

test("B2 다시 맡기기: session_failed로 중단되면 같은 팀원과 같은 작업 폴더로 근거가 살아 있는 항목만 넘겨 다시 맡기고, 연달아 두 번이면 질문을 한 번 남기며 답하기 전에는 배정하지 않고 답하면 다시 맡긴다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world);
  world.driver.failWith(assignmentId, "첫 실패");
  await world.lap();
  const second = await world.lap();
  assert.equal(second.done.assignments, 1);
  const [first, retry] = assignmentsOf(world, requestId, taskId);
  assert.equal(retry?.teammate.kind === "agent" && retry.teammate.externalId, world.teammateId);
  assert.equal(retry?.workspace, first?.workspace);
  assert.deepEqual(retry?.permits, first?.permits);
  assert.equal(retry?.succeeds, first?.id);
  assert.deepEqual(world.picks, [taskId], "같은 팀원에게 다시 맡길 때는 판단 함수에 묻지 않는다");

  world.driver.failWith(retry?.id ?? "", "둘째 실패");
  await world.lap();
  const asked = await world.lap();
  assert.equal(asked.done.openItems, 1);
  assert.equal(asked.done.assignments, 0);
  assert.equal((await world.lap()).done.openItems, 0);
  const [question] = openItemsOf(world, requestId, taskId);
  assert.equal(question?.cause, `blocked:${retry?.id}`);
  assert.equal(assignmentsOf(world, requestId, taskId).length, 2);

  world.ledger.resolveOpenItem(user, { openItemId: question?.id ?? "", answer: "다시 해 보세요" });
  const resumed = await world.lap();
  assert.equal(resumed.done.assignments, 1);
  assert.equal(assignmentsOf(world, requestId, taskId).length, 3);
});

test("B2 다시 맡기기: roster_changed로 중단된 뒤에는 앞선 배정의 항목 가운데 근거가 살아 있는 것만 넘긴다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const folder = () => {
    const path = realpathSync.native(mkdtempSync(join(tmpdir(), "aib-coord-data-")));
    t.after(() => rmSync(path, { recursive: true, force: true }));
    return path;
  };
  const kept = world.roster.addPermit(user, {
    name: "읽기",
    content: { read: [folder()] },
    approval: "none",
  }).id;
  const dropped = world.roster.addPermit(user, {
    name: "쓰기",
    content: { write: [folder()] },
    approval: "none",
  }).id;
  for (const permitId of [kept, dropped]) {
    world.roster.grant(user, { teammateId: world.teammateId, permitId });
  }
  world.pick = () => ({
    kind: "teammate",
    teammateId: world.teammateId,
    permits: [permit(kept, 1), permit(dropped, 1)],
  });
  const { requestId, taskId } = await assigned(world);
  world.roster.revoke(user, { teammateId: world.teammateId, permitId: dropped });
  await world.lap();
  await world.lap();
  const [first, retry] = assignmentsOf(world, requestId, taskId);
  assert.deepEqual(first?.stopRequest?.reasons, ["roster_changed"]);
  assert.deepEqual(
    retry?.permits.map((item) => item.permitId),
    [kept],
  );
  assert.deepEqual(world.driver.launches.at(-1)?.scope.write, []);
  assert.equal(world.driver.launches.at(-1)?.scope.read.length, 1);
});

test("B2 거두기: 이번 조각이 남긴 풀리지 않은 질문은 작업이 완료되거나 취소되거나 맡긴 작업에서 빠지면 거두고, 사용자가 이미 답한 것은 거두지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  world.pick = () => ({ kind: "undecidable", question: "모르겠다" });
  const done = world.delegate("완료");
  const cancelled = world.delegate("취소");
  const withdrawn = world.delegate("거둠");
  const answered = world.delegate("답함");
  await world.lap(undefined, 4);
  const [answeredItem] = openItemsOf(world, answered.requestId, answered.taskId);
  world.ledger.resolveOpenItem(user, { openItemId: answeredItem?.id ?? "", answer: "나중에" });
  world.ledger.completeTask(user, { taskId: done.taskId });
  world.ledger.cancelTask(user, { taskId: cancelled.taskId });
  world.ledger.clearDelegation(user, { delegationId: withdrawn.delegationId });
  world.ledger.completeTask(user, { taskId: answered.taskId });
  const result = await world.lap(undefined, 4);
  assert.equal(result.done.voidedOpenItems, 3);
  for (const ids of [done, cancelled, withdrawn]) {
    assert.equal(openItemsOf(world, ids.requestId, ids.taskId)[0]?.state, "voided");
  }
  assert.equal(openItemsOf(world, answered.requestId, answered.taskId)[0]?.state, "answered");
  assert.equal((await world.lap(undefined, 4)).done.voidedOpenItems, 0);
});

test("B2 진척: 답이 필요함, 보류, 대기, 남음, 진행 보고의 첫 줄과 배정함, 맨 앞의 완료 조각을 짓고, 같으면 쓰지 않으며 닫힌 요청은 건드리지 않는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world, "표 만들기");
  assert.equal(world.ledger.getRequest(requestId).progress, "표 만들기: 배정함");
  await world.driver.report(assignmentId, { kind: "progress", content: "절반 정리함\n상세" });
  await world.lap();
  assert.equal(world.ledger.getRequest(requestId).progress, "절반 정리함");
  assert.equal((await world.lap()).done.progress, 0, "같으면 쓰지 않는다");

  const { id: second } = world.ledger.addTask(user, {
    requestId,
    work: "검토 받기",
    status: "waiting",
    waitingFor: { party: { kind: "person", name: "박민수" } },
  });
  const { id: third } = world.ledger.addTask(user, { requestId, work: "보낼 메일" });
  world.ledger.setTurn(user, { taskId: third, turn: { kind: "user" } });
  const { id: fourth } = world.ledger.addTask(user, { requestId, work: "보류한 일" });
  world.ledger.placeHold(user, { requestId, taskId: fourth });
  world.ledger.completeTask(user, { taskId });
  await world.lap();
  assert.equal(
    world.ledger.getRequest(requestId).progress,
    "표 만들기 완료 · 검토 받기: 박민수 기다림 · 보낼 메일: 남음 · 보류한 일: 보류",
  );
  void second;

  world.pick = () => ({ kind: "undecidable", question: "모르겠다" });
  const asking = world.delegate("물어볼 일");
  await world.lap();
  assert.equal(world.ledger.getRequest(asking.requestId).progress, "물어볼 일: 답이 필요함");
});

test("B2 같은 상태에서 두 번 돌리면 새로 한 일의 수가 0이다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { assignmentId } = await assigned(world);
  await world.driver.report(assignmentId, { kind: "progress", content: "진행" });
  await world.lap();
  assert.ok(nothingDone(await world.lap()));
});

async function crashAndRerun(t: TestContext, point: string) {
  const world = await makeWorld();
  t.after(() => world.close());
  const ids = world.delegate("자료 정리");
  if (point === "stop_requested" || point === "ended") {
    await world.lap();
    world.ledger.completeTask(user, { taskId: ids.taskId });
  }
  await assert.rejects(world.lap(crashOnceAt(point)), Crash, point);
  await world.reopen();
  await world.lap();
  await world.lap();
  const all = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.equal(all.length, 1, `${point}: 배정이 하나다`);
  assert.equal(new Set(world.driver.launches.map((launch) => launch.assignmentId)).size, 1, point);
  assert.equal(all[0]?.instructions.length, 1, point);
  if (point === "stop_requested" || point === "ended") {
    assert.equal(all[0]?.status, "ended", point);
    assert.deepEqual(world.driver.removals, [all[0]?.id], point);
  } else {
    assert.equal((await world.runtime.sessions()).length, 1, point);
  }
}

test("B2 배정을 적은 직후에 죽은 것처럼 만든 뒤 다시 돌리면 빠지거나 겹치는 것이 없다", async (t) => {
  await crashAndRerun(t, "assigned");
});

test("B2 세션을 띄운 직후에 죽은 것처럼 만든 뒤 다시 돌리면 빠지거나 겹치는 것이 없다", async (t) => {
  await crashAndRerun(t, "started");
});

test("B2 멈추는 사유를 적은 직후에 죽은 것처럼 만든 뒤 다시 돌리면 빠지거나 겹치는 것이 없다", async (t) => {
  await crashAndRerun(t, "stop_requested");
});

test("B2 세션을 끝낸 직후에 죽은 것처럼 만든 뒤 다시 돌리면 빠지거나 겹치는 것이 없다", async (t) => {
  await crashAndRerun(t, "ended");
});

test("B2 한 요청에서 오류가 나도 다른 요청은 처리되고 건너뛴 요청이 결과에 나온다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const broken = world.delegate("깨진 일");
  const fine = world.delegate("괜찮은 일");
  world.pick = (taskId) => {
    if (taskId === broken.taskId) {
      throw new Error("지어낸 판단 오류");
    }
    return { kind: "teammate", teammateId: world.teammateId, permits: [] };
  };
  const result = await world.lap(undefined, 4);
  assert.deepEqual(result.skipped, [{ requestId: broken.requestId, reason: "지어낸 판단 오류" }]);
  assert.equal(assignmentsOf(world, fine.requestId, fine.taskId).length, 1);
});

// ─── 수정 1회차: 리뷰의 반례 ───────────────────────────────────────────────

/** 배정을 적은 직후(첫 start 전)에 `change`를 한다 */
async function changeAfterAssigned(
  world: World,
  change: (ids: { requestId: string; taskId: string }) => void,
) {
  const ids = world.delegate("자료 정리");
  await world.lap({
    at: (point) => {
      if (point === "assigned") {
        change(ids);
      }
    },
  });
  return ids;
}

test("B2 띄우기 직전: 배정을 적은 직후 사용자가 부여를 거두면 세션을 띄우지 않고, 다음 바퀴의 맞추기가 roster_changed로 끝낸다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const ids = await changeAfterAssigned(world, () =>
    world.roster.revoke(user, { teammateId: world.teammateId, permitId: world.sandboxPermit }),
  );
  assert.equal(world.driver.launches.length, 0);
  await world.lap();
  assert.equal(world.driver.launches.length, 0);
  const [assignment] = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.equal(assignment?.status, "stopped");
  assert.deepEqual(assignment?.stopRequest?.reasons, ["roster_changed"]);
});

test("B2 띄우기 직전: 배정을 적은 직후 사용자가 맡긴 것을 거두면 세션을 띄우지 않고, 다음 바퀴의 맞추기가 그 사유로 끝낸다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const ids = await changeAfterAssigned(world, (made) => {
    const delegation = world.ledger.getRequest(made.requestId).delegations[0];
    world.ledger.clearDelegation(user, { delegationId: delegation?.id ?? "" });
  });
  assert.equal(world.driver.launches.length, 0);
  await world.lap();
  assert.equal(world.driver.launches.length, 0);
  const [assignment] = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.equal(assignment?.status, "stopped");
  assert.deepEqual(assignment?.stopRequest?.reasons, ["out_of_scope"]);
});

test("B2 띄우기 직전: 배정을 적은 직후 그 작업에 풀리지 않은 확인할 사항이 생기면 세션을 띄우지 않고, 다음 바퀴의 맞추기가 띄우지 않은 채 끝낸다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const ids = await changeAfterAssigned(world, (made) => {
    world.ledger.raiseOpenItem(
      { kind: "assistant", module: "coordination" },
      {
        requestId: made.requestId,
        kind: "question",
        taskId: made.taskId,
        content: "지어낸 질문",
        cause: "test:open",
        notice: { kind: "open_item", content: "지어낸 질문" },
      },
    );
  });
  assert.equal(world.driver.launches.length, 0);
  await world.lap();
  assert.equal(world.driver.launches.length, 0);
  const [assignment] = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.equal(assignment?.status, "stopped");
  assert.equal(openItemsOf(world, ids.requestId, ids.taskId).length, 1);
});

test("B2 한도: 한도가 차 있어도 다시 맡기기를 멈추는 질문과 팀원을 정할 수 없는 질문은 남기고, 한도는 세션을 띄우는 것만 막는다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { id: refused } = world.roster.addTeammate(user, {
    name: "준호",
    role: "검토",
    execution: { agent: "nope", model: "m", effort: "e" },
  });
  const a = world.delegate("가");
  const b = world.delegate("나");
  world.pick = (taskId) =>
    taskId === a.taskId
      ? { kind: "teammate", teammateId: refused, permits: [] }
      : { kind: "teammate", teammateId: world.teammateId, permits: [] };
  await world.lap(undefined, 1);
  assert.deepEqual(assignmentsOf(world, a.requestId, a.taskId)[0]?.stopRequest?.reasons, [
    "start_refused",
  ]);
  assert.equal(assignmentsOf(world, b.requestId, b.taskId)[0]?.status, "active");
  const c = world.delegate("다");
  world.pick = () => ({ kind: "undecidable", question: "누구에게 맡길까요" });
  await world.lap(undefined, 1);
  assert.equal(openItemsOf(world, a.requestId, a.taskId).length, 1, "멈춤 질문");
  assert.equal(openItemsOf(world, c.requestId, c.taskId).length, 1, "정할 수 없음 질문");
  assert.equal(world.driver.launches.length, 1);
  assert.equal(world.ledger.listAssignments().length, 1);
});

test("B2 거두기: 작업을 완료하고 요청을 닫은 뒤에도 그 작업에 이번 조각이 남긴 질문을 거둔다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  world.pick = () => ({ kind: "undecidable", question: "누구에게 맡길까요" });
  const ids = world.delegate("자료 정리");
  await world.lap();
  assert.equal(openItemsOf(world, ids.requestId, ids.taskId)[0]?.state, "unresolved");
  world.ledger.completeTask(user, { taskId: ids.taskId });
  world.ledger.closeRequest(user, { requestId: ids.requestId, closedReason: "completed" });
  await world.lap();
  assert.equal(openItemsOf(world, ids.requestId, ids.taskId)[0]?.state, "voided");
});

test("B2 배정: 원장에 적는 권한 범위는 런타임의 정규 형태이고 세션에 넘기는 범위와 같다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "aib-norm-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { id: readPermit } = world.roster.addPermit(user, {
    name: "자료 읽기",
    content: { read: [`${folder}/./`] },
    approval: "none",
  });
  world.roster.grant(user, { teammateId: world.teammateId, permitId: readPermit });
  world.pick = () => ({
    kind: "teammate",
    teammateId: world.teammateId,
    permits: [permit(readPermit, 1)],
  });
  const ids = world.delegate("자료 정리");
  await world.lap();
  const [assignment] = assignmentsOf(world, ids.requestId, ids.taskId);
  assert.deepEqual((assignment?.scope as { read?: unknown } | null)?.read, [folder]);
  assert.deepEqual(world.driver.launches[0]?.scope, assignment?.scope);
});

test("B2 받기: 진행 중인 배정에 받은 첫 보고는 적은 자리에서 작업을 진행 중으로 옮겨, 같은 바퀴의 맞추기가 그 배정을 중단해도 옮겨져 있다", async (t) => {
  const world = await makeWorld();
  t.after(() => world.close());
  const { requestId, taskId, assignmentId } = await assigned(world);
  await world.driver.report(assignmentId, { kind: "progress", content: "절반" });
  world.roster.revoke(user, { teammateId: world.teammateId, permitId: world.sandboxPermit });
  await world.lap();
  assert.deepEqual(assignmentsOf(world, requestId, taskId)[0]?.stopRequest?.reasons, [
    "roster_changed",
  ]);
  assert.equal(world.ledger.getRequest(requestId).tasks[0]?.status, "in_progress");
});

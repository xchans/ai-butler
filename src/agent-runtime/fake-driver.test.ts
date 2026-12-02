// 작업 8의 가짜 구동기를 본다. index.ts가 내보낸 것만 쓴다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  type DriverState,
  type FakeDriver,
  fakeDriver,
  type LaunchInput,
  openRuntime,
  RuntimeError,
} from "./index.ts";
import {
  EMPTY_SCOPE,
  EXECUTION,
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  startInput,
} from "./runtime-test-support.ts";

function launchInput(assignmentId: string, change: Partial<LaunchInput> = {}): LaunchInput {
  return {
    assignmentId,
    teammate: { id: "tm-ex-1", name: "지어낸 팀원", instructions: "지어낸 지침" },
    instruction: { id: `${assignmentId}-in-1`, text: "지어낸 처음 지시" },
    workspace: `/지어낸/workspaces/${assignmentId}`,
    scope: EMPTY_SCOPE,
    tools: [],
    execution: EXECUTION,
    inbox: `/지어낸/inbox/${assignmentId}`,
    home: "/지어낸/home",
    ...change,
  };
}

async function stateOf(driver: FakeDriver, assignmentId: string): Promise<DriverState> {
  const ref = driver.session(assignmentId)?.sessionRef;
  assert.ok(ref, `${assignmentId}의 세션이 없다`);
  return driver.readState(ref);
}

async function rejectsWith(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

test("가짜 구동기는 받은 세션 인자를 그대로 보여 주고, 같은 배정으로 다시 띄우면 있던 세션을 돌려준다", async () => {
  const driver = fakeDriver();
  const input = launchInput("as-ex-1");
  const first = await driver.launch(input);
  const again = await driver.launch(
    launchInput("as-ex-1", { teammate: { ...input.teammate, instructions: "다른 지침" } }),
  );
  assert.equal(again.sessionRef, first.sessionRef);
  assert.deepEqual(driver.launches[0], input);
  assert.equal(driver.launches.length, 2);
  assert.deepEqual(driver.session("as-ex-1")?.instructions, [input.instruction]);
  // 보여 준 값을 고쳐도 가짜 구동기의 기록은 바뀌지 않는다.
  (driver.launches[0] as { assignmentId: string }).assignmentId = "고친 값";
  assert.equal(driver.launches[0]?.assignmentId, "as-ex-1");
});

test("가짜 구동기는 주 실행 마치기, 백그라운드 실행 띄우기와 마치기, 말하기와 도구 쓰기의 움직인 시각을 일으킨다", async () => {
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  await driver.launch(launchInput("as-ex-1"));
  const launchedAt = clock.iso();
  assert.deepEqual(await stateOf(driver, "as-ex-1"), {
    exists: true,
    mainStopped: false,
    backgroundStopped: true,
    lastMessage: null,
    lastActivityAt: launchedAt,
    error: null,
  });
  clock.advance(1000);
  driver.startBackground("as-ex-1", "bg-1");
  driver.finishMain("as-ex-1");
  let state = await stateOf(driver, "as-ex-1");
  assert.ok(state.exists);
  assert.equal(state.mainStopped, true);
  assert.equal(state.backgroundStopped, false);
  assert.equal(state.lastActivityAt, clock.iso());
  clock.advance(1000);
  driver.say("as-ex-1", "지어낸 말");
  state = await stateOf(driver, "as-ex-1");
  assert.ok(state.exists);
  assert.equal(state.lastMessage, "지어낸 말");
  assert.equal(state.lastActivityAt, clock.iso());
  clock.advance(1000);
  driver.useTool("as-ex-1", "Read");
  state = await stateOf(driver, "as-ex-1");
  assert.ok(state.exists);
  assert.equal(state.lastActivityAt, clock.iso());
  assert.equal(state.lastMessage, "지어낸 말");
  driver.finishBackground("as-ex-1", "bg-1");
  state = await stateOf(driver, "as-ex-1");
  assert.ok(state.exists);
  assert.equal(state.backgroundStopped, true);
});

test("가짜 구동기는 오류로 끝내기와 세션 없애기를 일으킨다", async () => {
  const driver = fakeDriver();
  await driver.launch(launchInput("as-ex-1"));
  await driver.launch(launchInput("as-ex-2"));
  driver.startBackground("as-ex-1", "bg-1");
  driver.failWith("as-ex-1", "지어낸 오류");
  const failed = await stateOf(driver, "as-ex-1");
  assert.ok(failed.exists);
  assert.equal(failed.error, "지어낸 오류");
  assert.equal(failed.mainStopped, true);
  assert.equal(failed.backgroundStopped, true);
  driver.vanish("as-ex-2");
  assert.deepEqual(await stateOf(driver, "as-ex-2"), { exists: false });
});

test("가짜 구동기는 권한 묻기를 붙은 쪽에 넘기고 그 답을 보여 주며, 떼면 묻지 못한다", async () => {
  const driver = fakeDriver();
  await driver.launch(launchInput("as-ex-1"));
  const asked: unknown[] = [];
  const detach = driver.attach({
    permission: async (request) => {
      asked.push(request);
      return { behavior: "deny", message: "지어낸 거부" };
    },
  });
  const request = { id: "perm-1", name: "Read", input: { file_path: "/지어낸/밖" } };
  const decision = await driver.askPermission("as-ex-1", request);
  assert.deepEqual(decision, { behavior: "deny", message: "지어낸 거부" });
  assert.deepEqual(asked, [
    { assignmentId: "as-ex-1", sessionRef: driver.session("as-ex-1")?.sessionRef, request },
  ]);
  assert.deepEqual(driver.permissionAnswers, [
    { assignmentId: "as-ex-1", request, decision: { behavior: "deny", message: "지어낸 거부" } },
  ]);
  assert.throws(() => driver.attach({ permission: async () => ({ behavior: "allow" }) }));
  detach();
  await assert.rejects(driver.askPermission("as-ex-1", request), /붙어 있지 않다/);
});

test("가짜 구동기의 연결 결과: 닿지 않음과 버전이 다름은 아무 일도 하지 않고, 응답을 잃음은 일을 한 뒤 unknown_outcome이다", async () => {
  const driver = fakeDriver({ connection: "unreachable" });
  await rejectsWith(driver.launch(launchInput("as-ex-1")), "unreachable");
  driver.setConnection("version_mismatch");
  await rejectsWith(driver.launch(launchInput("as-ex-1")), "version_mismatch");
  assert.deepEqual(driver.launches, []);
  assert.equal(driver.session("as-ex-1"), undefined);
  driver.setConnection("lost_response");
  await rejectsWith(driver.launch(launchInput("as-ex-1")), "unknown_outcome");
  assert.equal(driver.launches.length, 1);
  assert.ok(driver.session("as-ex-1"));
  driver.setConnection("ok");
  driver.finishMain("as-ex-1");
  const ref = driver.session("as-ex-1")?.sessionRef ?? "";
  driver.setConnection("unreachable");
  await rejectsWith(
    driver.deliver({ sessionRef: ref, instructionId: "in-2", text: "다음" }),
    "unreachable",
  );
  await rejectsWith(driver.readState(ref), "unreachable");
  await rejectsWith(driver.requestStop(ref), "unreachable");
  await rejectsWith(driver.remove(ref), "unreachable");
  assert.equal(driver.deliveries.length, 0);
  assert.equal(driver.stopRequests.length, 0);
  assert.equal(driver.removals.length, 0);
  driver.setConnection("lost_response");
  await rejectsWith(
    driver.deliver({ sessionRef: ref, instructionId: "in-2", text: "다음" }),
    "unknown_outcome",
  );
  assert.deepEqual(
    driver.deliveries.map((delivery) => delivery.instructionId),
    ["in-2"],
  );
  assert.deepEqual(
    driver.calls.map((call) => [call.method, call.connection]),
    [
      ["launch", "unreachable"],
      ["launch", "version_mismatch"],
      ["launch", "lost_response"],
      ["deliver", "unreachable"],
      ["readState", "unreachable"],
      ["requestStop", "unreachable"],
      ["remove", "unreachable"],
      ["deliver", "lost_response"],
    ],
  );
});

test("가짜 구동기는 멈춤 요청을 따르거나 무시하고, 멈춤 요청과 지우기를 보여 준다", async () => {
  const driver = fakeDriver({ stopBehavior: "ignore" });
  await driver.launch(launchInput("as-ex-1"));
  driver.startBackground("as-ex-1", "bg-1");
  const ref = driver.session("as-ex-1")?.sessionRef ?? "";
  await driver.requestStop(ref);
  let state = await driver.readState(ref);
  assert.ok(state.exists);
  assert.deepEqual([state.mainStopped, state.backgroundStopped], [false, false]);
  driver.setStopBehavior("obey");
  await driver.requestStop(ref);
  state = await driver.readState(ref);
  assert.ok(state.exists);
  assert.deepEqual([state.mainStopped, state.backgroundStopped], [true, true]);
  assert.deepEqual(driver.stopRequests, ["as-ex-1", "as-ex-1"]);
  await driver.remove(ref);
  assert.deepEqual(driver.removals, ["as-ex-1"]);
  assert.deepEqual(await driver.readState(ref), { exists: false });
});

test("가짜 구동기는 전해진 지시를 보여 주고, 같은 지시는 한 번만 받으며, 실행 중이거나 없는 세션에 온 지시를 숨기지 않는다", async () => {
  const driver = fakeDriver();
  await driver.launch(launchInput("as-ex-1"));
  const ref = driver.session("as-ex-1")?.sessionRef ?? "";
  await assert.rejects(
    driver.deliver({ sessionRef: ref, instructionId: "in-2", text: "다음" }),
    /실행 중인 세션/,
  );
  driver.finishMain("as-ex-1");
  await driver.deliver({ sessionRef: ref, instructionId: "in-2", text: "다음" });
  await driver.deliver({ sessionRef: ref, instructionId: "in-2", text: "다음" });
  assert.deepEqual(driver.deliveries, [
    { assignmentId: "as-ex-1", sessionRef: ref, instructionId: "in-2", text: "다음" },
  ]);
  assert.deepEqual(
    driver.session("as-ex-1")?.instructions.map((item) => item.id),
    ["as-ex-1-in-1", "in-2"],
  );
  await assert.rejects(
    driver.deliver({ sessionRef: "없는-세션", instructionId: "in-3", text: "다음" }),
    /없는 세션/,
  );
});

test("가짜 구동기의 지원 표, 보호하는 개인 설정 폴더, 다루는 실행 설정을 정할 수 있다", () => {
  const defaults = fakeDriver();
  assert.ok(
    defaults.supportTable.some((row) => row.commands === "none" && !row.tools && !row.folders),
  );
  assert.ok(
    defaults.executions.some(
      (item) => item.agent === "claude" && item.model === "claude-haiku-5-5",
    ),
  );
  assert.deepEqual(defaults.personalDirs, []);
  const custom = fakeDriver({
    supportTable: [{ commands: "none", network: "none", tools: false, folders: false }],
    personalDirs: ["/지어낸/개인설정"],
    executions: [{ agent: "지어낸-에이전트", model: "m", efforts: ["low"] }],
  });
  assert.deepEqual(custom.supportTable, [
    { commands: "none", network: "none", tools: false, folders: false },
  ]);
  assert.deepEqual(custom.personalDirs, ["/지어낸/개인설정"]);
  assert.deepEqual(custom.executions, [{ agent: "지어낸-에이전트", model: "m", efforts: ["low"] }]);
});

test("가짜 구동기의 보고는 그 배정의 세션의 제출함을 거치고, 보고 도구와 같은 까닭으로 받지 않는다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const runtime = openRuntime({ driver, home, clock: clock.now, newId: sequentialIds("entry") });
  t.after(() => runtime.close());
  await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  await runtime.start(startInput("as-ex-2", makeWorkspace(home, "ws-2")));
  const inbox = driver.launches[0]?.inbox ?? "";
  const otherInbox = driver.launches[1]?.inbox ?? "";
  assert.notEqual(inbox, otherInbox);
  const reportFiles = (dir: string) =>
    readdirSync(dir).filter((name) => name.startsWith("report-"));
  clock.advance(1000);
  const answer = await driver.report("as-ex-1", {
    kind: "progress",
    content: "지어낸 진행",
    artifacts: [{ title: "근거", content: "근거의 글", source: "지어낸 문서" }],
  });
  assert.deepEqual(answer, { accepted: true, text: "진행 보고를 받았다." });
  const [file] = reportFiles(inbox);
  assert.ok(file);
  assert.deepEqual(reportFiles(otherInbox), []);
  const written = JSON.parse(readFileSync(join(inbox, file), "utf8"));
  assert.equal(written.content, "지어낸 진행");
  assert.equal(written.receivedAt, clock.iso());
  assert.deepEqual(await driver.report("as-ex-1", { kind: "지어낸 종류", content: "x" }), {
    accepted: false,
    text: "kind는 progress, question, result 가운데 하나여야 한다.",
  });
  assert.equal(
    (await driver.report("as-ex-1", { kind: "progress", content: " " })).accepted,
    false,
  );
  assert.equal(
    (await driver.report("as-ex-1", { kind: "result", content: "결과" })).accepted,
    true,
  );
  assert.deepEqual(await driver.report("as-ex-1", { kind: "progress", content: "결과 뒤" }), {
    accepted: false,
    text: "이 턴에는 이미 질문이나 결과를 받아 더 받지 않는다. 더 보고하지 말고 턴을 마친다.",
  });
  assert.equal(reportFiles(inbox).length, 2);
  await assert.rejects(
    driver.report("as-ex-없음", { kind: "progress", content: "x" }),
    /띄운 적 없는/,
  );
});

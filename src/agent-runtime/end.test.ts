// 첫 실행 조각 A2의 `end`와 실패·없어짐의 상태를 본다. index.ts가 내보낸 것을 쓰고, 세션을 닫는 사이에 보고가 들어오는
// 순서를 만들 때만 제출함의 잠금(inbox.ts의 takeReports)을 잡는다. 값은 모두 지어낸 것이다.
// 기다림은 주입한 시계와 timer로 하고 실제로 기다리지 않는다(제출함의 잠금을 기다리는 것만 실제 시간이다).
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { takeReports } from "./inbox.ts";
import {
  type Collected,
  type FakeDriver,
  fakeDriver,
  openRuntime,
  type Runtime,
  RuntimeError,
} from "./index.ts";
import {
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  snapshot,
  startInput,
} from "./runtime-test-support.ts";

type Fixture = {
  readonly home: string;
  readonly driver: FakeDriver;
  readonly runtime: Runtime;
  readonly clock: ReturnType<typeof manualClock>;
  /** timer가 불린 밀리초. 부를 때마다 시계를 그만큼 움직인다 */
  readonly waited: number[];
  readonly cleanup: () => Promise<void>;
};

/** 임시 홈과 가짜 구동기로 런타임을 열고 배정마다 세션을 띄운다. */
async function fixture(assignments: readonly string[] = ["as-ex-1"]): Promise<Fixture> {
  const { home, cleanup } = makeHome();
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const waited: number[] = [];
  const runtime = openRuntime({
    driver,
    home,
    clock: clock.now,
    newId: sequentialIds("entry"),
    waits: { stop: 2_000 },
    timer: async (ms) => {
      waited.push(ms);
      clock.advance(ms);
    },
  });
  for (const [index, assignmentId] of assignments.entries()) {
    await runtime.start(startInput(assignmentId, makeWorkspace(home, `ws-${index + 1}`)));
  }
  return {
    home,
    driver,
    runtime,
    clock,
    waited,
    cleanup: async () => {
      await runtime.close();
      cleanup();
    },
  };
}

const contentsOf = (items: readonly Collected[]) =>
  items.map((item) => ("content" in item ? item.content : null));

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
}

const statusOf = async (runtime: Runtime, assignmentId: string) =>
  (await runtime.sessions()).find((item) => item.assignmentId === assignmentId)?.status;

test("AR12 실행 중인 세션에 end를 부르면 멈춰 달라고 요청하고 멎은 것을 확인한 뒤 지우고 끝냄으로 적으며, 전해진 지시의 식별자를 돌려준다. 다시 불러도 같은 답이다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } });
    f.driver.startBackground("as-ex-1", "bg-1");
    const ids = await f.runtime.end("as-ex-1");
    assert.deepEqual(ids, ["as-ex-1-in-1", "in-2"]);
    assert.deepEqual(f.driver.stopRequests, ["as-ex-1"]);
    assert.deepEqual(f.driver.removals, ["as-ex-1"]);
    assert.equal(f.driver.session("as-ex-1")?.gone, true);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "ended");
    const calls = f.driver.calls.length;
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1", "in-2"]);
    assert.equal(f.driver.calls.length, calls, "끝낸 세션의 end는 구동기를 부르지 않는다");
  } finally {
    await f.cleanup();
  }
});

test("AR12 정해 둔 시간 안에 멎은 것을 확인하지 못하면 stop_timeout이고 세션은 끝나지 않은 채 남는다. 기다림은 주입한 timer와 시계로 한다", async () => {
  const f = await fixture();
  try {
    f.driver.setStopBehavior("ignore");
    await expectError(f.runtime.end("as-ex-1"), "stop_timeout");
    assert.ok(f.waited.length > 0);
    assert.equal(
      f.waited.reduce((sum, ms) => sum + ms, 0),
      2_000,
    );
    assert.deepEqual(f.driver.removals, []);
    assert.equal(f.driver.session("as-ex-1")?.gone, false);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "running");
  } finally {
    await f.cleanup();
  }
});

test("AR12 end하기 전에 팀원이 보내 둔 보고는 end한 뒤의 collect에 나오고, end한 뒤에 들어온 보고는 받지 않으며 나오지 않는다. 끝낸 세션에 send하면 session_closed다", async () => {
  const f = await fixture();
  try {
    assert.equal(
      (await f.driver.report("as-ex-1", { kind: "progress", content: "진행" })).accepted,
      true,
    );
    f.clock.advance(1_000);
    assert.equal(
      (await f.driver.report("as-ex-1", { kind: "result", content: "결과" })).accepted,
      true,
    );
    await f.runtime.end("as-ex-1");
    const after = await f.driver.report("as-ex-1", { kind: "progress", content: "끝낸 뒤" });
    assert.equal(after.accepted, false);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["진행", "결과"]);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["진행", "결과"]);
    await expectError(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "session_closed",
    );
  } finally {
    await f.cleanup();
  }
});

test("AR12 실패한 세션과 없어진 세션에 end를 부르면 끝냄이 된다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    f.driver.failWith("as-ex-1", "지어낸 오류");
    f.driver.vanish("as-ex-2");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "failed");
    assert.equal(await statusOf(f.runtime, "as-ex-2"), "lost");
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1"]);
    assert.deepEqual(await f.runtime.end("as-ex-2"), ["as-ex-2-in-1"]);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "ended");
    assert.equal(await statusOf(f.runtime, "as-ex-2"), "ended");
    assert.deepEqual(f.driver.stopRequests, []);
  } finally {
    await f.cleanup();
  }
});

test("AR12 세션을 띄운 적 없는 배정에 end를 부르면 빈 목록을 돌려주고, 그 배정으로 start를 불러도 세션이 뜨지 않는다", async () => {
  const f = await fixture([]);
  try {
    assert.deepEqual(await f.runtime.end("as-ex-9"), []);
    assert.deepEqual(await f.runtime.end("as-ex-9"), []);
    await expectError(
      f.runtime.start(startInput("as-ex-9", makeWorkspace(f.home, "ws-9"))),
      "session_closed",
    );
    assert.deepEqual(f.driver.launches, []);
    assert.deepEqual(await f.runtime.sessions(), []);
  } finally {
    await f.cleanup();
  }
});

test("AR14 데몬에 닿지 못하면 end는 unreachable이고 세션과 보관한 것이 그대로다", async () => {
  const f = await fixture();
  try {
    await f.driver.report("as-ex-1", { kind: "progress", content: "진행" });
    const before = snapshot(f.home);
    f.driver.setConnection("unreachable");
    await expectError(f.runtime.end("as-ex-1"), "unreachable");
    assert.equal(snapshot(f.home), before);
    assert.equal(f.driver.session("as-ex-1")?.gone, false);
    f.driver.setConnection("ok");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "running");
  } finally {
    await f.cleanup();
  }
});

test("AR10 sessions와 collect가 세션을 살필 때 데몬에 없으면 lost, 오류로 끝났으면 failed로 적고, 그 세션에 send하면 session_closed이며, 그 전에 받아 둔 보고는 그대로 나온다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    await f.driver.report("as-ex-1", { kind: "progress", content: "실패 전 진행" });
    f.clock.advance(1_000);
    await f.driver.report("as-ex-2", { kind: "result", content: "없어지기 전 결과" });
    f.driver.failWith("as-ex-1", "지어낸 오류");
    f.driver.vanish("as-ex-2");
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["실패 전 진행", "없어지기 전 결과"]);
    const sessions = await f.runtime.sessions();
    assert.deepEqual(
      sessions.map((item) => item.status),
      ["failed", "lost"],
    );
    for (const assignmentId of ["as-ex-1", "as-ex-2"]) {
      await expectError(
        f.runtime.send({ assignmentId, instruction: { id: "in-2", text: "둘째" } }),
        "session_closed",
      );
    }
    assert.deepEqual(f.driver.deliveries, []);
  } finally {
    await f.cleanup();
  }
});

test("AR10 닿지 못한 것은 잃어버림이 아니다: 데몬에 닿지 못하면 sessions가 세션을 그대로 둔다", async () => {
  const f = await fixture();
  try {
    f.driver.setConnection("unreachable");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "running");
    f.driver.setConnection("lost_response");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "running");
  } finally {
    await f.cleanup();
  }
});

/**
 * 첫 턴을 마친 뒤 둘째 지시의 send가 응답을 잃고(unknown_outcome), 그 턴에 보고 도구가 결과를 받아들인 다음 세션이
 * 실패하거나 데몬에서 없어지는 순서. 그 결과가 collect에 나오고, end한 뒤와 다시 연 뒤에도 한 번 나오는지 본다.
 */
async function closedAfterLostSend(how: "failed" | "lost"): Promise<void> {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "idle");
    f.driver.setConnection("lost_response");
    await expectError(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "unknown_outcome",
    );
    f.driver.setConnection("ok");
    f.clock.advance(1_000);
    const report = await f.driver.report("as-ex-1", { kind: "result", content: "둘째 결과" });
    assert.equal(report.accepted, true);
    if (how === "failed") {
      f.driver.failWith("as-ex-1", "지어낸 오류");
    } else {
      f.driver.vanish("as-ex-1");
    }
    assert.equal(await statusOf(f.runtime, "as-ex-1"), how);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["둘째 결과"]);
    // 실패한 세션은 실행 도구에 남아 있어 타임라인을 읽을 수 있으므로 전해진 둘째 지시가 들어간다. 없어진 세션은 읽을
    // 수 없어 확정하지 못한 지시를 넣지 않는다.
    assert.deepEqual(
      await f.runtime.end("as-ex-1"),
      how === "failed" ? ["as-ex-1-in-1", "in-2"] : ["as-ex-1-in-1"],
    );
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["둘째 결과"]);
    await f.runtime.close();
    const reopened = openRuntime({ driver: f.driver, home: f.home, clock: f.clock.now });
    try {
      assert.deepEqual(contentsOf(await reopened.collect()), ["둘째 결과"]);
    } finally {
      await reopened.close();
    }
  } finally {
    await f.cleanup();
  }
}

test("AR10, AR12 응답을 잃은 지시의 턴에 보고 도구가 받아들인 결과는 세션이 실패하면 collect에 나오고, end한 뒤와 다시 연 뒤에도 한 번 나온다. 실패한 세션에서 전해진 것을 읽은 지시는 end가 돌려주는 식별자에 넣는다", async () => {
  await closedAfterLostSend("failed");
});

test("AR10, AR12 응답을 잃은 지시의 턴에 보고 도구가 받아들인 결과는 세션이 없어지면 collect에 나오고, end한 뒤와 다시 연 뒤에도 한 번 나온다. 전해졌는지 구동기로 확인하지 못한 지시는 end가 돌려주는 식별자에 넣지 않는다", async () => {
  await closedAfterLostSend("lost");
});

test("AR10 응답을 잃은 지시의 턴에 받은 결과는 세션이 닫히지 않은 동안에는 지시가 확정되기 전까지 나오지 않는다(지금 동작 그대로)", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "idle");
    f.driver.setConnection("lost_response");
    await expectError(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "unknown_outcome",
    );
    f.driver.setConnection("ok");
    await f.driver.report("as-ex-1", { kind: "result", content: "둘째 결과" });
    assert.deepEqual(contentsOf(await f.runtime.collect()), []);
  } finally {
    await f.cleanup();
  }
});

/** 응답을 잃은 `start`를 만든다. `outcome`이 created면 실행 도구에 세션이 생겼고, missing이면 생기지 않았다. */
async function lostStart(outcome: "created" | "missing"): Promise<Fixture> {
  const f = await fixture([]);
  f.driver.setConnection(outcome === "created" ? "lost_response" : "lost_request");
  await expectError(
    f.runtime.start(startInput("as-ex-1", makeWorkspace(f.home, "ws-1"))),
    "unknown_outcome",
  );
  f.driver.setConnection("ok");
  return f;
}

/** 끝낸 배정에 start와 send를 다시 불러도 세션이 뜨거나 지시가 전해지지 않는다. */
async function nothingAfterEnd(f: Fixture): Promise<void> {
  const launches = f.driver.launches.length;
  const deliveries = f.driver.deliveries.length;
  await f.runtime
    .start(startInput("as-ex-1", join(f.home, "workspaces", "ws-1")))
    .catch((error: unknown) => {
      assert.ok(error instanceof RuntimeError && error.code === "session_closed", String(error));
    });
  await f.runtime
    .send({ assignmentId: "as-ex-1", instruction: { id: "in-after", text: "끝낸 뒤" } })
    .catch((error: unknown) => {
      assert.ok(error instanceof RuntimeError && error.code === "session_closed", String(error));
    });
  assert.equal(f.driver.launches.length, launches);
  assert.equal(f.driver.deliveries.length, deliveries);
}

test("B0 응답을 잃은 start 뒤에 end를 부르면, 실행 도구에 그 배정의 세션이 있으면 찾아 멈추고 지운 뒤 처음 지시를 전해진 것으로 돌려주며, 그 뒤 start와 send는 세션을 띄우거나 지시를 전하지 않는다", async () => {
  const f = await lostStart("created");
  try {
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1"]);
    assert.deepEqual(f.driver.stopRequests, ["as-ex-1"]);
    assert.deepEqual(f.driver.removals, ["as-ex-1"]);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "ended");
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1"]);
    await nothingAfterEnd(f);
  } finally {
    await f.cleanup();
  }
});

test("B0 응답을 잃은 start 뒤에 end를 부르면, 실행 도구에 그 배정의 세션이 없으면 띄운 적 없는 배정처럼 끝낸 것으로 적고 빈 목록을 돌려주며, 그 뒤 start는 session_closed이고 세션이 뜨지 않는다", async () => {
  const f = await lostStart("missing");
  try {
    assert.deepEqual(await f.runtime.end("as-ex-1"), []);
    assert.deepEqual(f.driver.removals, []);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), undefined);
    assert.deepEqual(await f.runtime.end("as-ex-1"), []);
    await expectError(
      f.runtime.start(startInput("as-ex-1", join(f.home, "workspaces", "ws-1"))),
      "session_closed",
    );
    await nothingAfterEnd(f);
  } finally {
    await f.cleanup();
  }
});

test("B0 응답을 잃은 start 뒤에 실행 도구에 닿지 못하면 end는 unreachable이고 배정은 끝나지 않은 채 남아, 닿은 뒤 다시 부르면 끝낸다", async () => {
  const f = await lostStart("created");
  try {
    f.driver.setConnection("unreachable");
    await expectError(f.runtime.end("as-ex-1"), "unreachable");
    assert.deepEqual(f.driver.removals, []);
    f.driver.setConnection("ok");
    // 끝내지 않았으므로 같은 값의 start로 확정할 수 있다(앞의 시도가 그대로 남아 있다).
    const session = await f.runtime.start(
      startInput("as-ex-1", join(f.home, "workspaces", "ws-1")),
    );
    assert.equal(session.status, "running");
    assert.equal(f.driver.launches.length, 2, "구동기는 같은 배정의 세션을 새로 띄우지 않는다");
    assert.equal(f.driver.session("as-ex-1")?.sessionRef, "fake-session-1");
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1"]);
  } finally {
    await f.cleanup();
  }
});

/** 쉬는 세션에 둘째 지시를 보내다 응답을 잃게 한다. `outcome`이 delivered면 실행 도구에 전해졌고, missing이면 아니다. */
async function lostSend(f: Fixture, outcome: "delivered" | "missing"): Promise<void> {
  f.driver.finishMain("as-ex-1");
  assert.equal(await statusOf(f.runtime, "as-ex-1"), "idle");
  f.driver.setConnection(outcome === "delivered" ? "lost_response" : "lost_request");
  await expectError(
    f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
    "unknown_outcome",
  );
  f.driver.setConnection("ok");
}

test("B0 응답을 잃은 send 뒤에 end를 부르면 다시 부르기를 요구하지 않고, 실행 도구에서 그 지시가 전해진 것을 읽어 돌려주는 식별자에 넣는다", async () => {
  const f = await fixture();
  try {
    await lostSend(f, "delivered");
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1", "in-2"]);
    assert.deepEqual(f.driver.removals, ["as-ex-1"]);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "ended");
    await nothingAfterEnd(f);
    await expectError(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "session_closed",
    );
  } finally {
    await f.cleanup();
  }
});

test("B0 응답을 잃은 send의 지시가 실행 도구에 전해지지 않았으면 end는 그 지시를 넣지 않고 끝내며, 그 뒤 같은 지시를 다시 보내도 전해지지 않는다", async () => {
  const f = await fixture();
  try {
    await lostSend(f, "missing");
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1"]);
    assert.equal(await statusOf(f.runtime, "as-ex-1"), "ended");
    await expectError(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "session_closed",
    );
    assert.deepEqual(f.driver.deliveries, []);
    await nothingAfterEnd(f);
  } finally {
    await f.cleanup();
  }
});

test("B0 응답을 잃은 send 뒤에 실행 도구에 닿지 못하면 end는 unreachable이고 세션은 끝나지 않은 채 남아, 다른 지시는 그대로 busy이고 닿은 뒤 다시 부르면 끝낸다", async () => {
  const f = await fixture();
  try {
    await lostSend(f, "delivered");
    f.driver.setConnection("unreachable");
    await expectError(f.runtime.end("as-ex-1"), "unreachable");
    f.driver.setConnection("ok");
    assert.notEqual(await statusOf(f.runtime, "as-ex-1"), "ended");
    assert.deepEqual(f.driver.removals, []);
    await assert.rejects(
      f.runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-3", text: "셋째" } }),
      (error: unknown) => {
        assert.ok(error instanceof RuntimeError);
        assert.equal(error.code, "busy");
        assert.equal(error.target, "in-2");
        return true;
      },
    );
    assert.deepEqual(await f.runtime.end("as-ex-1"), ["as-ex-1-in-1", "in-2"]);
  } finally {
    await f.cleanup();
  }
});

test("B0 check는 실행 도구에 닿으면 reachable이고, 닿지 못하거나 응답을 잃으면 unreachable, 버전이 다르면 version_mismatch를 까닭과 함께 값으로 돌려주며 던지지 않는다", async () => {
  const f = await fixture([]);
  try {
    assert.deepEqual(await f.runtime.check(), { reachable: true });
    for (const [connection, code] of [
      ["unreachable", "unreachable"],
      ["lost_response", "unreachable"],
      ["version_mismatch", "version_mismatch"],
    ] as const) {
      f.driver.setConnection(connection);
      const result = await f.runtime.check();
      assert.equal(result.reachable, false, connection);
      assert.equal(result.reachable === false && result.code, code, connection);
      assert.ok(result.reachable === false && result.reason !== "", connection);
    }
  } finally {
    await f.cleanup();
  }
});

const resultsOf = (items: readonly Collected[]) =>
  contentsOf(items.filter((item) => item.kind === "result"));

/**
 * 리뷰어의 순서: 둘째 지시를 보낸 뒤(응답을 잃거나 정상으로) 그 턴의 결과를 쓰는 쪽이 제출함의 잠금을 기다리는 동안 세션이
 * 실패하거나 없어지고, `sessions`가 제출함을 옮긴 뒤 상태를 적는 사이에 그 결과가 받아들여진다. 그 결과가 `end`를 부르지
 * 않아도 다음 `collect`에 한 번 나오고, 다시 연 뒤와 `end`한 뒤에도 한 번만 나오는지 본다.
 */
async function acceptedWhileClosing(
  how: "failed" | "lost",
  connection: "ok" | "lost_response",
): Promise<void> {
  const f = await fixture();
  let runtime = f.runtime;
  try {
    f.driver.finishMain("as-ex-1");
    assert.equal(await statusOf(runtime, "as-ex-1"), "idle");
    f.driver.setConnection(connection);
    const sent = await runtime
      .send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } })
      .then(
        () => "ok",
        (error: unknown) => (error instanceof RuntimeError ? error.code : String(error)),
      );
    assert.equal(sent, connection === "ok" ? "ok" : "unknown_outcome");
    f.driver.setConnection("ok");
    await f.driver.report("as-ex-1", { kind: "progress", content: "둘째 진행" });
    const inbox = f.driver.launches[0]?.inbox;
    assert.ok(inbox);
    const ready = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const holder = takeReports(inbox, () => {
      ready.resolve();
      return released.promise;
    });
    await ready.promise;
    const last = f.driver.report("as-ex-1", { kind: "result", content: "마지막 결과" });
    await delay(5);
    if (how === "failed") {
      f.driver.failWith("as-ex-1", "지어낸 오류");
    } else {
      f.driver.vanish("as-ex-1");
    }
    released.resolve();
    await holder;
    const [accepted, status] = await Promise.all([last, statusOf(runtime, "as-ex-1")]);
    assert.equal(accepted.accepted, true);
    assert.equal(status, how);
    assert.deepEqual(resultsOf(await runtime.collect()), ["마지막 결과"]);
    await runtime.close();
    runtime = openRuntime({ driver: f.driver, home: f.home, clock: f.clock.now });
    assert.deepEqual(resultsOf(await runtime.collect()), ["마지막 결과"]);
    await runtime.end("as-ex-1");
    assert.deepEqual(resultsOf(await runtime.collect()), ["마지막 결과"]);
  } finally {
    if (runtime !== f.runtime) {
      await runtime.close();
    }
    await f.cleanup();
  }
}

test("AR10, AR12 둘째 지시의 응답을 잃은 뒤 세션이 실패로 적히는 사이에 받아들인 결과는 end하지 않아도 다음 collect에 한 번 나오고, 다시 연 뒤와 end한 뒤에도 한 번만 나온다", async () => {
  await acceptedWhileClosing("failed", "lost_response");
});

test("AR10, AR12 둘째 지시의 응답을 잃은 뒤 세션이 잃어버림으로 적히는 사이에 받아들인 결과는 end하지 않아도 다음 collect에 한 번 나오고, 다시 연 뒤와 end한 뒤에도 한 번만 나온다", async () => {
  await acceptedWhileClosing("lost", "lost_response");
});

test("AR10, AR12 둘째 지시가 정상으로 전해진 뒤 세션이 실패로 적히는 사이에 받아들인 결과는 end하지 않아도 다음 collect에 한 번 나오고, 다시 연 뒤와 end한 뒤에도 한 번만 나온다", async () => {
  await acceptedWhileClosing("failed", "ok");
});

test("AR10, AR12 둘째 지시가 정상으로 전해진 뒤 세션이 잃어버림으로 적히는 사이에 받아들인 결과는 end하지 않아도 다음 collect에 한 번 나오고, 다시 연 뒤와 end한 뒤에도 한 번만 나온다", async () => {
  await acceptedWhileClosing("lost", "ok");
});

test("AR10, AR12 실패나 잃어버림으로 적힌 뒤에 받아들인 보고도 다음 collect에 나오고, collect와 end의 옮기기에 걸쳐 두 번 나오지 않으며, end한 뒤에 들어온 보고는 받지 않고 나오지 않는다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    f.driver.failWith("as-ex-1", "지어낸 오류");
    f.driver.vanish("as-ex-2");
    assert.deepEqual(
      (await f.runtime.sessions()).map((item) => item.status),
      ["failed", "lost"],
    );
    // 닫힌 뒤에 받아들인 진행은 다음 collect가 옮긴다.
    for (const assignmentId of ["as-ex-1", "as-ex-2"]) {
      const accepted = await f.driver.report(assignmentId, {
        kind: "progress",
        content: `${assignmentId} 닫힌 뒤 진행`,
      });
      assert.equal(accepted.accepted, true);
    }
    assert.deepEqual(contentsOf(await f.runtime.collect()), [
      "as-ex-1 닫힌 뒤 진행",
      "as-ex-2 닫힌 뒤 진행",
    ]);
    // collect가 옮긴 뒤에 결과를 하나 더 받고, collect 없이 end가 옮긴다.
    f.clock.advance(1_000);
    const result = await f.driver.report("as-ex-1", { kind: "result", content: "end 전 결과" });
    assert.equal(result.accepted, true);
    await f.runtime.end("as-ex-1");
    await f.runtime.end("as-ex-2");
    const after = await f.driver.report("as-ex-2", { kind: "progress", content: "end 뒤" });
    assert.equal(after.accepted, false);
    const expected = ["as-ex-1 닫힌 뒤 진행", "as-ex-2 닫힌 뒤 진행", "end 전 결과"];
    assert.deepEqual(contentsOf(await f.runtime.collect()), expected);
    assert.deepEqual(contentsOf(await f.runtime.collect()), expected);
  } finally {
    await f.cleanup();
  }
});

// ─── 수정 1회차: 리뷰의 반례 ───────────────────────────────────────────────

test("B0 응답을 잃은 start로 생긴 세션이 받아들인 보고는, 그 세션이 실행 도구에서 없어져 end가 띄운 적 없는 것으로 끝내도 끝낸 뒤의 collect에 나온다", async () => {
  const f = await lostStart("created");
  try {
    const answer = await f.driver.report("as-ex-1", {
      kind: "result",
      content: "사라지기 전 결과",
    });
    assert.equal(answer.accepted, true);
    f.driver.vanish("as-ex-1");
    assert.deepEqual(await f.runtime.end("as-ex-1"), []);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["사라지기 전 결과"]);
    await nothingAfterEnd(f);
  } finally {
    await f.cleanup();
  }
});

test("B0 end가 전해진 것을 확인한 지시는 세션을 지우기 전에 확정으로 적어, 지우기의 응답을 잃은 뒤 다시 end해도 같은 식별자들이 나온다", async () => {
  const { home, cleanup } = makeHome();
  const clock = manualClock();
  const fake = fakeDriver({ clock: clock.now });
  let loseRemove = false;
  // 지우기만 응답을 잃게 한다(실제로는 지운다). 나머지는 가짜 구동기 그대로다.
  const driver: FakeDriver = Object.create(fake, {
    remove: {
      value: async (sessionRef: string) => {
        await fake.remove(sessionRef);
        if (loseRemove) {
          loseRemove = false;
          throw new RuntimeError("unknown_outcome", "지우기의 응답을 잃었다(지어냄)");
        }
      },
    },
  });
  const runtime = openRuntime({
    driver,
    home,
    clock: clock.now,
    newId: sequentialIds("entry"),
    waits: { stop: 2_000 },
    timer: async (ms) => {
      clock.advance(ms);
    },
  });
  try {
    await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
    fake.finishMain("as-ex-1");
    assert.equal(await statusOf(runtime, "as-ex-1"), "idle");
    fake.setConnection("lost_response");
    await expectError(
      runtime.send({ assignmentId: "as-ex-1", instruction: { id: "in-2", text: "둘째" } }),
      "unknown_outcome",
    );
    fake.setConnection("ok");
    fake.failWith("as-ex-1", "지어낸 실패");
    assert.equal(await statusOf(runtime, "as-ex-1"), "failed");
    loseRemove = true;
    await expectError(runtime.end("as-ex-1"), "unknown_outcome");
    assert.deepEqual(await runtime.end("as-ex-1"), ["as-ex-1-in-1", "in-2"]);
  } finally {
    await runtime.close();
    cleanup();
  }
});

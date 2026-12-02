// 작업 10의 지시 전하기를 본다. 대부분 index.ts가 내보낸 것만 쓰고, 턴이 바뀌는 자리를 만들 때만 제출함과 런타임의 주입 지점을 가져온다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ensureTurn } from "./inbox.ts";
import {
  type FakeDriver,
  fakeDriver,
  openRuntime,
  type Runtime,
  RuntimeError,
  type SendInput,
} from "./index.ts";
import { openRuntimeWith } from "./runtime.ts";
import {
  dbSnapshot,
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  snapshot,
  startInput,
  storePath,
} from "./runtime-test-support.ts";

type Fixture = {
  readonly home: string;
  readonly driver: FakeDriver;
  runtime: Runtime;
  readonly clock: ReturnType<typeof manualClock>;
  readonly reopen: () => Promise<void>;
  readonly cleanup: () => Promise<void>;
};

/** 임시 홈과 가짜 구동기로 런타임을 열고, 배정 as-ex-1의 세션을 띄운다. */
async function fixture(): Promise<Fixture> {
  const { home, cleanup } = makeHome();
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const newId = sequentialIds("entry");
  const open = () => openRuntime({ driver, home, clock: clock.now, newId });
  const f: Fixture = {
    home,
    driver,
    runtime: open(),
    clock,
    reopen: async () => {
      await f.runtime.close();
      f.runtime = open();
    },
    cleanup: async () => {
      await f.runtime.close();
      cleanup();
    },
  };
  await f.runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  return f;
}

const instruction = (id: string, text = `지시 ${id}`): SendInput => ({
  assignmentId: "as-ex-1",
  instruction: { id, text },
});

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
}

/** 거부를 두 번 보고, 그 뒤 sessions와 보관한 것이 부르기 전과 같은지, 구동기에 지시가 가지 않았는지 본다. */
async function expectRefused(f: Fixture, input: unknown, code: string): Promise<void> {
  // sessions는 턴의 끝을 적을 수 있으므로 먼저 부른 뒤 잡는다. 턴의 끝을 적기 전의 거부는 collect.test.ts에서 본다.
  const sessions = await f.runtime.sessions();
  const before = snapshot(f.home);
  const deliveries = f.driver.deliveries.length;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expectError(f.runtime.send(input as SendInput), code);
  }
  assert.equal(snapshot(f.home), before, "보관한 것이 바뀌었다");
  assert.deepEqual(await f.runtime.sessions(), sessions);
  assert.equal(f.driver.deliveries.length, deliveries, "구동기에 지시가 갔다");
}

test("AR5 쉬는 중인 세션에 send하면 지시가 전해지고 세션이 실행 중이 된다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    f.clock.advance(60_000);
    const answer = await f.runtime.send(instruction("in-2", "  지어낸 다음 지시\n"));
    assert.deepEqual(answer, {
      assignmentId: "as-ex-1",
      instructionId: "in-2",
      sentAt: f.clock.iso(),
    });
    assert.deepEqual(f.driver.deliveries, [
      {
        assignmentId: "as-ex-1",
        sessionRef: f.driver.session("as-ex-1")?.sessionRef,
        instructionId: "in-2",
        text: "  지어낸 다음 지시\n",
      },
    ]);
    assert.equal(f.driver.session("as-ex-1")?.mainRunning, true);
    const [session] = await f.runtime.sessions();
    assert.equal(session?.status, "running");
    assert.deepEqual(session?.instructionIds, ["as-ex-1-in-1", "in-2"]);
  } finally {
    await f.cleanup();
  }
});

test("AR5 실행 중인 세션에 send하면 busy이고, 그 지시는 전해진 지시에 남지 않으며 세션이 쉬는 중이 된 뒤에도 전해지지 않는다", async () => {
  const f = await fixture();
  try {
    await expectRefused(f, instruction("in-busy"), "busy");
    f.driver.finishMain("as-ex-1");
    await f.runtime.collect();
    await f.runtime.sessions();
    assert.equal(f.driver.deliveries.length, 0);
    assert.deepEqual(
      f.driver.session("as-ex-1")?.instructions.map((item) => item.id),
      ["as-ex-1-in-1"],
    );
    assert.deepEqual((await f.runtime.sessions())[0]?.instructionIds, ["as-ex-1-in-1"]);
    // 다음 지시를 보내 실행 중으로 만든 뒤 다른 지시를 보내도 busy다.
    await f.runtime.send(instruction("in-2"));
    await expectRefused(f, instruction("in-3"), "busy");
    assert.deepEqual(
      f.driver.deliveries.map((item) => item.instructionId),
      ["in-2"],
    );
  } finally {
    await f.cleanup();
  }
});

test("AR5 같은 지시의 식별자로 두 번 보내면 한 번만 전해지고, 두 번째가 실행 중일 때여도 busy가 아니라 전해졌다는 답이다", async () => {
  const f = await fixture();
  try {
    const startedAt = f.clock.iso();
    // 처음 지시의 식별자로 보내면 세션이 실행 중이어도 전해졌다는 답이다.
    assert.deepEqual(await f.runtime.send(instruction("as-ex-1-in-1", "지어낸 처음 지시")), {
      assignmentId: "as-ex-1",
      instructionId: "as-ex-1-in-1",
      sentAt: startedAt,
    });
    f.driver.finishMain("as-ex-1");
    f.clock.advance(1_000);
    const first = await f.runtime.send(instruction("in-2"));
    f.clock.advance(1_000);
    const again = await f.runtime.send(instruction("in-2"));
    assert.deepEqual(again, first);
    f.driver.finishMain("as-ex-1");
    const later = await f.runtime.send(instruction("in-2"));
    assert.deepEqual(later, first);
    assert.deepEqual(
      f.driver.deliveries.map((item) => item.instructionId),
      ["in-2"],
    );
    assert.deepEqual((await f.runtime.sessions())[0]?.instructionIds, ["as-ex-1-in-1", "in-2"]);
  } finally {
    await f.cleanup();
  }
});

test("AR5 같은 지시의 식별자에 다른 글이면 conflict이고 그대로다", async () => {
  const f = await fixture();
  try {
    await expectRefused(f, instruction("as-ex-1-in-1", "다른 글"), "conflict");
    f.driver.finishMain("as-ex-1");
    await f.runtime.send(instruction("in-2", "처음 글"));
    await expectRefused(f, instruction("in-2", "다른 글"), "conflict");
    f.driver.finishMain("as-ex-1");
    await expectRefused(f, instruction("in-2", "다른 글"), "conflict");
  } finally {
    await f.cleanup();
  }
});

test("AR5 같은 지시의 send를 동시에 여러 번 불러도 구동기에 한 번만 전해지고, 서로 다른 지시를 동시에 보내면 하나만 전해진다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    const same = await Promise.all(
      Array.from({ length: 5 }, () => f.runtime.send(instruction("in-2"))),
    );
    for (const answer of same) {
      assert.deepEqual(answer, same[0]);
    }
    // 가짜 구동기는 같은 지시를 한 번만 받으므로, 받은 것이 아니라 부른 횟수를 센다.
    const deliverCalls = () => f.driver.calls.filter((call) => call.method === "deliver").length;
    assert.equal(deliverCalls(), 1);
    assert.deepEqual(
      f.driver.deliveries.map((item) => item.instructionId),
      ["in-2"],
    );
    f.driver.finishMain("as-ex-1");
    const different = await Promise.allSettled(
      ["in-3", "in-4", "in-5"].map((id) => f.runtime.send(instruction(id))),
    );
    assert.equal(different.filter((result) => result.status === "fulfilled").length, 1);
    for (const result of different) {
      if (result.status === "rejected") {
        assert.ok(result.reason instanceof RuntimeError);
        assert.equal(result.reason.code, "busy");
      }
    }
    assert.equal(f.driver.deliveries.length, 2);
    assert.equal(deliverCalls(), 2);
    assert.equal((await f.runtime.sessions())[0]?.instructionIds.length, 3);
  } finally {
    await f.cleanup();
  }
});

test("AR5, AR13 sessions에 전해진 지시의 식별자와 마지막으로 지시를 전한 시각이 나오고, 런타임을 닫았다 다시 열어도 같다", async () => {
  const f = await fixture();
  try {
    const startedAt = f.clock.iso();
    f.driver.finishMain("as-ex-1");
    f.clock.advance(90_000);
    await f.runtime.send(instruction("in-2"));
    const sentAt = f.clock.iso();
    f.clock.advance(30_000);
    const expected = [
      {
        assignmentId: "as-ex-1",
        status: "running",
        startedAt,
        lastSentAt: sentAt,
        instructionIds: ["as-ex-1-in-1", "in-2"],
      },
    ];
    assert.deepEqual(await f.runtime.sessions(), expected);
    await f.reopen();
    assert.deepEqual(await f.runtime.sessions(), expected);
    // 다시 연 런타임으로 쉬는 중인 세션에 보낸 지시도 같은 규칙으로 남는다.
    f.driver.finishMain("as-ex-1");
    await f.runtime.send(instruction("in-3"));
    await f.reopen();
    const [session] = await f.runtime.sessions();
    assert.deepEqual(session?.instructionIds, ["as-ex-1-in-1", "in-2", "in-3"]);
    assert.equal(session?.lastSentAt, f.clock.iso());
  } finally {
    await f.cleanup();
  }
});

test("세션을 띄운 적이 없는 배정에 send하면 session_closed이고, 빈 식별자나 빈 글은 invalid_argument이며 둘 다 그대로다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await expectRefused(
      f,
      { assignmentId: "as-없음", instruction: { id: "in-1", text: "지시" } },
      "session_closed",
    );
    const broken: unknown[] = [
      undefined,
      { instruction: { id: "in-2", text: "지시" } },
      { assignmentId: "", instruction: { id: "in-2", text: "지시" } },
      { assignmentId: "as-ex-1" },
      { assignmentId: "as-ex-1", instruction: { id: "", text: "지시" } },
      { assignmentId: "as-ex-1", instruction: { id: " ", text: "지시" } },
      { assignmentId: "as-ex-1", instruction: { id: "in-2", text: "" } },
      { assignmentId: "as-ex-1", instruction: { id: "in-2", text: "\n " } },
      { assignmentId: "as-ex-1", instruction: { id: "in-2" } },
    ];
    for (const input of broken) {
      await assert.doesNotReject(
        expectRefused(f, input, "invalid_argument"),
        JSON.stringify(input),
      );
    }
    assert.equal(f.driver.deliveries.length, 0);
  } finally {
    await f.cleanup();
  }
});

test("AR5 send를 부른 뒤 호출자가 넘긴 지시를 바꿔도 구동기와 보관에는 부른 때의 글이 간다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    const input = { assignmentId: "as-ex-1", instruction: { id: "in-2", text: "부른 때의 글" } };
    const sent = f.runtime.send(input);
    input.instruction.text = "바꾼 글";
    input.instruction.id = "in-바꿈";
    assert.equal((await sent).instructionId, "in-2");
    assert.deepEqual(
      f.driver.deliveries.map((item) => [item.instructionId, item.text]),
      [["in-2", "부른 때의 글"]],
    );
    f.driver.finishMain("as-ex-1");
    // 보관에도 부른 때의 글이 갔다: 같은 식별자에 그 글이면 전해졌다는 답이다.
    assert.equal((await f.runtime.send(instruction("in-2", "부른 때의 글"))).instructionId, "in-2");
  } finally {
    await f.cleanup();
  }
});

test("AR5 구동기가 지시를 받은 뒤 보관에 적다 실패하면, 다시 연 뒤 같은 식별자를 다른 글로 보낼 때 conflict이고 같은 글이면 한 번만 전해진다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await f.runtime.collect();
    const raw = new DatabaseSync(storePath(f.home));
    raw.exec(
      "CREATE TRIGGER fixture_failure BEFORE INSERT ON instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
    );
    await assert.rejects(f.runtime.send(instruction("in-2", "처음 글")), /지어낸 쓰기 실패/);
    raw.exec("DROP TRIGGER fixture_failure");
    raw.close();
    await f.reopen();
    // 전하는 중으로 남은 지시는 전해진 지시에 나오지 않는다.
    assert.deepEqual((await f.runtime.sessions())[0]?.instructionIds, ["as-ex-1-in-1"]);
    await expectError(f.runtime.send(instruction("in-2", "고친 글")), "conflict");
    assert.equal((await f.runtime.send(instruction("in-2", "처음 글"))).instructionId, "in-2");
    assert.deepEqual(
      f.driver.deliveries.map((item) => [item.instructionId, item.text]),
      [["in-2", "처음 글"]],
    );
    assert.deepEqual((await f.runtime.sessions())[0]?.instructionIds, ["as-ex-1-in-1", "in-2"]);
  } finally {
    await f.cleanup();
  }
});

test("AR5 지시를 전하다 실행 도구에 닿지 못하면 보관이 부르기 전과 같고, 같은 식별자를 다른 글로 다시 보내도 conflict가 아니다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await f.runtime.collect();
    const before = dbSnapshot(f.home);
    for (const connection of ["unreachable", "version_mismatch"] as const) {
      f.driver.setConnection(connection);
      await expectError(f.runtime.send(instruction("in-2", "처음 글")), connection);
      assert.equal(dbSnapshot(f.home), before, connection);
    }
    f.driver.setConnection("ok");
    assert.equal((await f.runtime.send(instruction("in-2", "고친 글"))).instructionId, "in-2");
    assert.deepEqual(
      f.driver.deliveries.map((item) => item.text),
      ["고친 글"],
    );
  } finally {
    await f.cleanup();
  }
});

test("AR5 지시를 전하다 응답을 잃은 뒤 같은 식별자를 다시 보내면, 다른 글은 conflict이고 같은 글은 한 번만 전해지며 다른 지시는 busy다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    // 턴의 끝을 먼저 적어 둔다. 그래야 send가 상태를 읽지 않고 곧바로 지시를 전하며, 응답을 잃는 것이 전하기다.
    await f.runtime.collect();
    f.driver.setConnection("lost_response");
    await expectError(f.runtime.send(instruction("in-2", "처음 글")), "unknown_outcome");
    f.driver.setConnection("ok");
    await expectError(f.runtime.send(instruction("in-2", "고친 글")), "conflict");
    await expectError(f.runtime.send(instruction("in-3")), "busy");
    assert.equal((await f.runtime.send(instruction("in-2", "처음 글"))).instructionId, "in-2");
    assert.deepEqual(
      f.driver.deliveries.map((item) => [item.instructionId, item.text]),
      [["in-2", "처음 글"]],
    );
    assert.deepEqual((await f.runtime.sessions())[0]?.instructionIds, ["as-ex-1-in-1", "in-2"]);
  } finally {
    await f.cleanup();
  }
});

/** 세션 as-ex-1의 제출함: 턴 번호와 파일 이름 목록 */
function inboxState(f: Fixture): { turn: number; names: string[] } {
  const dir = f.driver.launches[0]?.inbox ?? "";
  return {
    turn: (JSON.parse(readFileSync(join(dir, "turn.json"), "utf8")) as { turn: number }).turn,
    names: readdirSync(dir).sort(),
  };
}

test("AR5, AR8 지시를 전하기 전에 실패하면(시도를 적다 실패, 닿지 않음, 버전이 다름) 보관과 제출함의 턴 번호와 파일이 부르기 전과 같고, 다시 연 뒤 같은 지시가 전해지며 그 턴에 받은 질문이 collect에 나온다", async () => {
  for (const failure of ["시도를 적다 실패", "unreachable", "version_mismatch"] as const) {
    const f = await fixture();
    try {
      await f.driver.report("as-ex-1", { kind: "result", content: "첫 턴의 결과" });
      f.driver.finishMain("as-ex-1");
      await f.runtime.acknowledge((await f.runtime.collect()).map((item) => item.id));
      const before = snapshot(f.home);
      const box = inboxState(f);
      const raw = new DatabaseSync(storePath(f.home));
      if (failure === "시도를 적다 실패") {
        raw.exec(
          "CREATE TRIGGER fixture_failure BEFORE INSERT ON pending_instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
        );
        await assert.rejects(f.runtime.send(instruction("in-2")), /지어낸 쓰기 실패/, failure);
        raw.exec("DROP TRIGGER fixture_failure");
      } else {
        f.driver.setConnection(failure);
        await expectError(f.runtime.send(instruction("in-2")), failure);
        f.driver.setConnection("ok");
      }
      raw.close();
      assert.deepEqual(inboxState(f), box, failure);
      assert.equal(snapshot(f.home), before, failure);
      await f.reopen();
      // 첫 턴은 결과로 끝났으므로 지시 없이는 받지 않는다.
      const early = await f.driver.report("as-ex-1", {
        kind: "question",
        content: "지시 전의 질문",
      });
      assert.equal(early.accepted, false, failure);
      assert.deepEqual(await f.runtime.collect(), [], failure);
      assert.equal((await f.runtime.send(instruction("in-2"))).instructionId, "in-2", failure);
      assert.deepEqual(
        f.driver.deliveries.map((item) => item.instructionId),
        ["in-2"],
        failure,
      );
      const later = await f.driver.report("as-ex-1", {
        kind: "question",
        content: "둘째 턴의 질문",
      });
      assert.equal(later.accepted, true, failure);
      f.driver.finishMain("as-ex-1");
      assert.deepEqual(
        (await f.runtime.collect()).map((item) => ("content" in item ? item.content : null)),
        ["둘째 턴의 질문"],
        failure,
      );
    } finally {
      await f.cleanup();
    }
  }
});

test("AR5, AR8 지시를 전하다 확실히 실패했는데 새 턴의 질문을 이미 받아들였으면, 그 턴을 지시 없이 끝난 턴으로 적고 그 질문을 collect에 내놓으며, 받았다고 알린 뒤의 지시는 그다음 턴이다", async () => {
  const { home, cleanup } = makeHome();
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  let inject = true;
  const runtime = openRuntimeWith(
    { driver, home, clock: clock.now, newId: sequentialIds("entry") },
    {
      afterNextTurn: async () => {
        if (inject) {
          inject = false;
          const answer = await driver.report("as-ex-1", {
            kind: "question",
            content: "새 턴의 질문",
          });
          assert.equal(answer.accepted, true);
          driver.setConnection("unreachable");
        }
      },
    },
  );
  try {
    await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
    driver.finishMain("as-ex-1");
    await runtime.collect();
    await expectError(runtime.send(instruction("in-2")), "unreachable");
    driver.setConnection("ok");
    const items = await runtime.collect();
    assert.deepEqual(
      items.map((item) => ("content" in item ? item.content : null)),
      ["새 턴의 질문"],
    );
    const [session] = await runtime.sessions();
    assert.equal(session?.status, "idle");
    assert.deepEqual(session?.instructionIds, ["as-ex-1-in-1"]);
    await expectError(runtime.send(instruction("in-2")), "busy");
    await runtime.acknowledge(items.map((item) => item.id));
    assert.equal((await runtime.send(instruction("in-2"))).instructionId, "in-2");
    const dir = driver.launches[0]?.inbox ?? "";
    assert.equal(
      (JSON.parse(readFileSync(join(dir, "turn.json"), "utf8")) as { turn: number }).turn,
      3,
    );
    assert.deepEqual(
      driver.deliveries.map((item) => item.instructionId),
      ["in-2"],
    );
  } finally {
    await runtime.close();
    cleanup();
  }
});

test("AR5 다시 열 때 제출함의 턴 번호가 보관보다 앞서 있고 남은 시도가 없으면, 새 턴의 보고가 없을 때는 제출함을 앞 턴으로 되돌리고 있을 때는 지시 없이 끝난 턴으로 적는다", async () => {
  for (const withReport of [false, true]) {
    const f = await fixture();
    try {
      f.driver.finishMain("as-ex-1");
      await f.runtime.collect();
      await f.runtime.close();
      const dir = f.driver.launches[0]?.inbox ?? "";
      await ensureTurn(dir, 2);
      if (withReport) {
        await f.driver.report("as-ex-1", { kind: "progress", content: "앞선 턴의 진행" });
      }
      f.runtime = openRuntime({
        driver: f.driver,
        home: f.home,
        clock: f.clock.now,
        newId: sequentialIds("entry"),
      });
      assert.deepEqual(
        (await f.runtime.collect()).map((item) => ("content" in item ? item.content : null)),
        withReport ? ["앞선 턴의 진행"] : [],
      );
      assert.equal(inboxState(f).turn, withReport ? 2 : 1);
      assert.equal((await f.runtime.send(instruction("in-2"))).instructionId, "in-2");
      assert.equal(inboxState(f).turn, withReport ? 3 : 2);
    } finally {
      await f.cleanup();
    }
  }
});

test("AR5, AR13 구동기가 지시를 받은 뒤 보관에 적다 실패한 시도를 나중에 이어 가도, 지시를 전한 시각은 시도를 적은 때다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await f.runtime.collect();
    const raw = new DatabaseSync(storePath(f.home));
    raw.exec(
      "CREATE TRIGGER fixture_failure BEFORE INSERT ON instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
    );
    f.clock.advance(1_000);
    const attemptedAt = f.clock.iso();
    await assert.rejects(f.runtime.send(instruction("in-2")), /지어낸 쓰기 실패/);
    raw.exec("DROP TRIGGER fixture_failure");
    raw.close();
    await f.runtime.close();
    f.clock.advance(3_600_000);
    f.runtime = openRuntime({
      driver: f.driver,
      home: f.home,
      clock: f.clock.now,
      newId: sequentialIds("entry"),
    });
    assert.equal((await f.runtime.send(instruction("in-2"))).sentAt, attemptedAt);
    assert.equal((await f.runtime.sessions())[0]?.lastSentAt, attemptedAt);
    assert.equal((await f.runtime.send(instruction("in-2"))).sentAt, attemptedAt);
  } finally {
    await f.cleanup();
  }
});

test("AR5 전해졌는지 확정되지 않은 지시가 있으면 다른 지시는 busy이고 대상은 그 지시의 식별자다. 그 식별자로 다시 부르면 확정되고 그 뒤로는 보통의 규칙을 따른다", async () => {
  const f = await fixture();
  try {
    f.driver.finishMain("as-ex-1");
    await f.runtime.collect();
    const raw = new DatabaseSync(storePath(f.home));
    raw.exec(
      "CREATE TRIGGER fixture_failure BEFORE INSERT ON instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
    );
    await assert.rejects(f.runtime.send(instruction("in-2")), /지어낸 쓰기 실패/);
    raw.exec("DROP TRIGGER fixture_failure");
    raw.close();
    f.driver.finishMain("as-ex-1");
    await f.reopen();
    assert.equal((await f.runtime.sessions())[0]?.status, "idle");
    await assert.rejects(f.runtime.send(instruction("in-3")), (error: unknown) => {
      assert.ok(error instanceof RuntimeError, String(error));
      assert.equal(error.code, "busy");
      assert.equal(error.target, "in-2");
      assert.match(error.message, /in-2/);
      return true;
    });
    assert.equal((await f.runtime.send(instruction("in-2"))).instructionId, "in-2");
    // 확정된 뒤의 다른 지시는 보통의 규칙이다: 주 실행이 멎었으니 전해지고, 그 지시로 실행 중이면 busy이며 대상이 없다.
    assert.equal((await f.runtime.send(instruction("in-3"))).instructionId, "in-3");
    await assert.rejects(f.runtime.send(instruction("in-4")), (error: unknown) => {
      assert.ok(error instanceof RuntimeError, String(error));
      assert.equal(error.code, "busy");
      assert.equal(error.target, null);
      return true;
    });
  } finally {
    await f.cleanup();
  }
});

test("AR1, AR5 띄웠는지 확정되지 않은 처음 지시가 있는 배정에 send하면 busy이고, 대상은 처음 지시의 식별자이며 같은 배정의 start를 다시 부르라고 적는다", async () => {
  const { home, cleanup } = makeHome();
  const driver = fakeDriver();
  const runtime = openRuntime({ driver, home });
  try {
    driver.setConnection("lost_response");
    await expectError(
      runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1"))),
      "unknown_outcome",
    );
    driver.setConnection("ok");
    await assert.rejects(runtime.send(instruction("in-2")), (error: unknown) => {
      assert.ok(error instanceof RuntimeError, String(error));
      assert.equal(error.code, "busy");
      assert.equal(error.target, "as-ex-1-in-1");
      assert.match(error.message, /start/);
      return true;
    });
  } finally {
    await runtime.close();
    cleanup();
  }
});

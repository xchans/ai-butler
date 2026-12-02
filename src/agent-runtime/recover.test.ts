// 작업 10·11 가운데, 지시를 전하지 못하고 끝난 뒤 보관과 제출함이 어긋난 자리를 맞추는 것을 본다. 파일 연산과 보관의
// 쓰기에 한 번의 실패를 넣고, 런타임의 주입 지점(runtime.ts의 openRuntimeWith)과 제출함의 함수를 쓴다. 공개 계약이
// 아닌 것을 가져오므로 이 파일에 모았다. 값은 모두 지어낸 것이다.

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { ensureTurn } from "./inbox.ts";
import { type Collected, type FakeDriver, fakeDriver, openRuntime, RuntimeError } from "./index.ts";
import { openRuntimeWith, type RuntimeInternals } from "./runtime.ts";
import {
  makeHome,
  makeWorkspace,
  sequentialIds,
  startInput,
  storePath,
  unreadyFinals,
} from "./runtime-test-support.ts";

const contentsOf = (items: readonly Collected[]) =>
  items.map((item) => ("content" in item ? item.content : null));

async function outcome(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

type Bench = {
  readonly home: string;
  readonly driver: FakeDriver;
  runtime: ReturnType<typeof openRuntime>;
  readonly inbox: () => string;
  readonly inboxTurn: () => number;
  readonly db: DatabaseSync;
  readonly reopen: () => Promise<void>;
  readonly send: (id: string) => Promise<unknown>;
  readonly cleanup: () => Promise<void>;
};

/** 세션 a를 띄우고 첫 턴의 주 실행을 끝낸 자리. 보관은 따로 연 연결로 들여다본다. */
async function bench(internals: RuntimeInternals = {}): Promise<Bench> {
  const { home, cleanup } = makeHome();
  const driver = fakeDriver();
  const newId = sequentialIds("entry");
  const b: Bench = {
    home,
    driver,
    runtime: openRuntimeWith({ driver, home, newId }, internals),
    inbox: () => driver.launches[0]?.inbox ?? "",
    inboxTurn: () =>
      (JSON.parse(fs.readFileSync(join(b.inbox(), "turn.json"), "utf8")) as { turn: number }).turn,
    db: null as unknown as DatabaseSync,
    reopen: async () => {
      await b.runtime.close();
      b.runtime = openRuntime({ driver, home, newId });
    },
    send: (id) => b.runtime.send({ assignmentId: "a", instruction: { id, text: `지시 ${id}` } }),
    cleanup: async () => {
      b.db.close();
      await b.runtime.close();
      cleanup();
    },
  };
  await b.runtime.start(startInput("a", makeWorkspace(home, "ws")));
  (b as { db: DatabaseSync }).db = new DatabaseSync(storePath(home));
  return b;
}

/** 이름이 `name`인 fs/promises 함수가 조건에 맞을 때 한 번만 실패하게 한다. 돌려준 함수로 되돌린다. */
function failOnce(
  name: "rename" | "link" | "rm" | "readFile",
  when: (...args: unknown[]) => boolean,
  code = "EIO",
): () => void {
  const target = fsPromises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = target[name] as (...args: unknown[]) => Promise<unknown>;
  let armed = true;
  target[name] = async (...args: unknown[]) => {
    if (armed && when(...args)) {
      armed = false;
      throw Object.assign(new Error(`지어낸 ${name} 실패`), { code });
    }
    return real(...args);
  };
  syncBuiltinESMExports();
  return () => {
    target[name] = real;
    syncBuiltinESMExports();
  };
}

test("AR5, AR6 시도를 적은 뒤 제출함의 턴 번호를 쓰다 실패하면, 다시 연 뒤 앞 턴에 받은 질문이 같은 지시를 막고 collect에 나오며, 받았다고 알린 뒤에 그 지시가 한 번 전해진다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    const restore = failOnce("rename", (_from, to) => to === join(b.inbox(), "turn.json"));
    try {
      assert.equal(await outcome(b.send("two")), "EIO");
    } finally {
      restore();
    }
    assert.equal(b.inboxTurn(), 1);
    await b.reopen();
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "앞 턴의 질문" })).accepted,
      true,
    );
    assert.equal(await outcome(b.send("two")), "busy");
    const items = await b.runtime.collect();
    assert.deepEqual(contentsOf(items), ["앞 턴의 질문"]);
    await b.runtime.acknowledge(items.map((item) => item.id));
    assert.equal(await outcome(b.send("two")), "ok");
    assert.deepEqual(
      b.driver.deliveries.map((item) => item.instructionId),
      ["two"],
    );
    assert.deepEqual(unreadyFinals(b.home), []);
  } finally {
    await b.cleanup();
  }
});

test("AR5, AR6 확실히 실패해 제출함의 턴을 되돌린 뒤 시도를 지우다 실패해도, 다시 연 뒤 앞 턴에 받은 질문이 같은 지시를 막고 collect에 나온다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    b.db.exec(
      "CREATE TRIGGER fixture_failure BEFORE DELETE ON pending_instructions BEGIN SELECT RAISE(ABORT, '지어낸 지우기 실패'); END",
    );
    const deliver = b.driver.deliver.bind(b.driver);
    b.driver.deliver = async () => {
      throw new RuntimeError("unreachable", "지어낸 닿지 못함");
    };
    assert.equal(await outcome(b.send("two")), "unreachable");
    b.driver.deliver = deliver;
    b.db.exec("DROP TRIGGER fixture_failure");
    assert.equal(
      b.db.prepare("SELECT count(*) AS n FROM pending_instructions").get()?.n,
      1,
      "시도를 지우다 실패한 자리를 만들지 못했다",
    );
    assert.equal(b.inboxTurn(), 1);
    await b.reopen();
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "앞 턴의 질문" })).accepted,
      true,
    );
    assert.equal(await outcome(b.send("two")), "busy");
    const items = await b.runtime.collect();
    assert.deepEqual(contentsOf(items), ["앞 턴의 질문"]);
    await b.runtime.acknowledge(items.map((item) => item.id));
    assert.equal(await outcome(b.send("two")), "ok");
    assert.deepEqual(
      b.driver.deliveries.map((item) => item.instructionId),
      ["two"],
    );
  } finally {
    await b.cleanup();
  }
});

test("AR5, AR6 지시 없이 끝난 턴의 질문을 이미 보관에 옮겨 두었어도, 다시 연 뒤 그 질문이 collect에 나오고 받았다고 알린 뒤에 다음 지시가 전해진다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    await ensureTurn(b.inbox(), 2);
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "앞선 턴의 질문" })).accepted,
      true,
    );
    await b.runtime.collect();
    await b.reopen();
    const items = await b.runtime.collect();
    assert.deepEqual(contentsOf(items), ["앞선 턴의 질문"]);
    assert.deepEqual(unreadyFinals(b.home), []);
    assert.equal(await outcome(b.send("two")), "busy");
    await b.runtime.acknowledge(items.map((item) => item.id));
    assert.equal(await outcome(b.send("two")), "ok");
  } finally {
    await b.cleanup();
  }
});

test("AR8 새 턴에 차례만 예약하고 보고 파일을 내지 못한 보고는 받아들인 것이 아니다: 지시를 전하지 못하면 앞 턴으로 돌아가 그 턴의 결과 뒤로는 받지 않는다", async () => {
  let inject = false;
  const b = await bench({
    afterNextTurn: async () => {
      if (!inject) {
        return;
      }
      inject = false;
      const restore = failOnce("link", (_from, to) => String(to).endsWith("-progress.json"));
      try {
        assert.equal(
          await outcome(b.driver.report("a", { kind: "progress", content: "예약만 남은 진행" })),
          "EIO",
        );
      } finally {
        restore();
      }
      b.driver.setConnection("unreachable");
    },
  });
  try {
    await b.driver.report("a", { kind: "result", content: "첫 턴의 결과" });
    b.driver.finishMain("a");
    await b.runtime.acknowledge((await b.runtime.collect()).map((item) => item.id));
    inject = true;
    assert.equal(await outcome(b.send("two")), "unreachable");
    b.driver.setConnection("ok");
    await b.reopen();
    assert.equal(b.inboxTurn(), 1);
    assert.deepEqual(await b.runtime.collect(), []);
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "결과 뒤의 질문" })).accepted,
      false,
    );
    assert.deepEqual(await b.runtime.collect(), []);
    assert.deepEqual(b.driver.deliveries, []);
  } finally {
    await b.cleanup();
  }
});

test("AR7 앞 턴의 진행을 보관에 옮기고 파일을 치운 뒤, 새 턴에 차례만 예약된 채 지시를 전하지 못해 앞 턴으로 돌아가도, 그 턴에 다시 받은 진행은 앞 진행과 다른 보고로 나온다", async () => {
  let inject = false;
  const b = await bench({
    afterNextTurn: async () => {
      if (!inject) {
        return;
      }
      inject = false;
      const restore = failOnce("link", (_from, to) => String(to).endsWith("-progress.json"));
      try {
        await outcome(b.driver.report("a", { kind: "progress", content: "예약만 남은 진행" }));
      } finally {
        restore();
      }
      b.driver.setConnection("unreachable");
    },
  });
  try {
    await b.driver.report("a", { kind: "progress", content: "앞 턴의 첫 진행" });
    b.driver.finishMain("a");
    const first = await b.runtime.collect();
    assert.deepEqual(contentsOf(first), ["앞 턴의 첫 진행"]);
    inject = true;
    assert.equal(await outcome(b.send("two")), "unreachable");
    b.driver.setConnection("ok");
    assert.equal(b.inboxTurn(), 1);
    assert.equal(
      (await b.driver.report("a", { kind: "progress", content: "앞 턴의 둘째 진행" })).accepted,
      true,
    );
    assert.deepEqual(contentsOf(await b.runtime.collect()), [
      "앞 턴의 첫 진행",
      "앞 턴의 둘째 진행",
    ]);
  } finally {
    await b.cleanup();
  }
});

test("AR1 홈으로 받은 링크를 여는 동안 다른 곳으로 바꿔도, 처음 푼 한 경로에만 보관과 폴더를 만든다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const first = join(home, "first");
  const second = join(home, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const alias = join(home, "alias");
  fs.symlinkSync(first, alias);
  const realReadlink = fs.readlinkSync;
  let reads = 0;
  t.mock.method(fs, "readlinkSync", (path: fs.PathLike, ...rest: unknown[]) => {
    const target = (realReadlink as (...args: unknown[]) => string)(path, ...rest);
    if (path === alias) {
      reads += 1;
      if (reads === 1) {
        fs.unlinkSync(alias);
        fs.symlinkSync(second, alias);
      }
    }
    return target;
  });
  syncBuiltinESMExports();
  t.after(() => syncBuiltinESMExports());
  const runtime = openRuntime({ home: alias, driver: fakeDriver() });
  t.after(() => runtime.close());
  await runtime.sessions();
  assert.equal(reads, 1);
  assert.ok(fs.existsSync(storePath(first)));
  assert.ok(!fs.existsSync(join(second, "agent-runtime")));
});

test("AR1 띄우기가 세션을 남기지 못했는데 제출함을 치우다 실패하면 원래 오류의 코드에 치우지 못한 것을 알리고, 다시 열면 임자 없는 제출함을 치운다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver({ connection: "unreachable" });
  let runtime = openRuntime({ home, driver });
  t.after(() => runtime.close());
  const root = join(home, "agent-runtime", "inbox");
  const workspace = makeWorkspace(home, "ws");
  const restore = failOnce("rm", (path) => String(path).startsWith(`${root}/`), "EBUSY");
  let error: unknown;
  try {
    error = await runtime.start(startInput("a", workspace)).catch((caught: unknown) => caught);
  } finally {
    restore();
  }
  assert.ok(error instanceof RuntimeError, String(error));
  assert.equal(error.code, "unreachable");
  assert.match(error.message, /제출함/);
  assert.equal((error.cause as { code?: string } | undefined)?.code, "EBUSY");
  assert.equal(fs.readdirSync(root).length, 1);
  await runtime.close();
  runtime = openRuntime({ home, driver });
  await runtime.sessions();
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(await outcome(runtime.start(startInput("a", workspace))), "unreachable");
  assert.deepEqual(fs.readdirSync(root), []);
});

test("다시 열 때 제출함을 맞추다 실패해도 처리되지 않은 거부로 끝나지 않고, 다음 호출이 다시 맞춘다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  const first = openRuntime({ home, driver });
  await first.start(startInput("a", makeWorkspace(home, "ws")));
  await first.close();
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", listener);
  t.after(() => {
    process.off("unhandledRejection", listener);
  });
  const restore = failOnce("readFile", (path) => String(path).endsWith("/turn.json"));
  const runtime = openRuntime({ home, driver });
  t.after(() => runtime.close());
  await new Promise((resolve) => setTimeout(resolve, 100));
  restore();
  assert.deepEqual(unhandled, []);
  assert.deepEqual(
    (await runtime.sessions()).map((item) => item.assignmentId),
    ["a"],
  );
  driver.finishMain("a");
  assert.deepEqual(await runtime.collect(), []);
});

/** 다시 열되, 열 때의 맞추기가 제출함의 턴을 읽다 한 번 실패하게 한다(열 때의 맞추기가 아무것도 고치지 못한다). */
async function reopenWithFailedReconcile(b: Bench): Promise<void> {
  const restore = failOnce("readFile", (path) => String(path) === join(b.inbox(), "turn.json"));
  try {
    await b.reopen();
    await b.runtime.sessions();
  } finally {
    restore();
  }
}

test("AR5 다시 열 때의 맞추기가 실패해도 send가 머리에서 다시 맞춰 앞 턴에 받은 질문 때문에 busy이고, 머리의 맞추기가 실패하면 그 send가 오류를 받는다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    // 턴 번호를 쓰다 실패하고, 실패한 자리의 맞추기도 턴을 읽다 실패한다(시도가 남고 제출함은 앞 턴이다).
    let restoreRead = () => {};
    const restore = failOnce("rename", (_from, to) => {
      if (to !== join(b.inbox(), "turn.json")) {
        return false;
      }
      restoreRead = failOnce("readFile", (path) => String(path) === join(b.inbox(), "turn.json"));
      return true;
    });
    try {
      assert.equal(await outcome(b.send("two")), "EIO");
    } finally {
      restore();
      restoreRead();
    }
    await reopenWithFailedReconcile(b);
    assert.equal(
      b.db.prepare("SELECT count(*) AS n FROM pending_instructions").get()?.n,
      1,
      "열 때의 맞추기가 실패한 자리를 만들지 못했다",
    );
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "앞 턴의 질문" })).accepted,
      true,
    );
    assert.equal(await outcome(b.send("two")), "busy");
    const again = failOnce("readFile", (path) => String(path) === join(b.inbox(), "turn.json"));
    try {
      assert.equal(await outcome(b.send("two")), "EIO");
    } finally {
      again();
    }
    const items = await b.runtime.collect();
    assert.deepEqual(contentsOf(items), ["앞 턴의 질문"]);
    await b.runtime.acknowledge(items.map((item) => item.id));
    assert.equal(await outcome(b.send("two")), "ok");
    assert.deepEqual(
      b.driver.deliveries.map((item) => item.instructionId),
      ["two"],
    );
  } finally {
    await b.cleanup();
  }
});

test("AR6 다시 열 때의 맞추기가 실패해도 collect가 세션을 볼 때 먼저 맞춰, 지시 없이 끝난 턴의 질문이 첫 collect에 나온다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    await ensureTurn(b.inbox(), 2);
    assert.equal(
      (await b.driver.report("a", { kind: "question", content: "앞선 턴의 질문" })).accepted,
      true,
    );
    await reopenWithFailedReconcile(b);
    assert.equal(b.db.prepare("SELECT turn FROM sessions").get()?.turn, 1);
    assert.deepEqual(contentsOf(await b.runtime.collect()), ["앞선 턴의 질문"]);
    assert.deepEqual(unreadyFinals(b.home), []);
  } finally {
    await b.cleanup();
  }
});

test("AR1, AR7 띄우기의 응답을 잃어 시도가 남은 배정의 제출함은 다시 열 때 치우지 않는다: 그사이 팀원이 보낸 보고가 이어 띄운 뒤 collect에 나온다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver({ connection: "lost_response" });
  const newId = sequentialIds("entry");
  const first = openRuntime({ home, driver, newId });
  const input = startInput("a", makeWorkspace(home, "ws"));
  assert.equal(await outcome(first.start(input)), "unknown_outcome");
  await first.close();
  assert.equal(
    (await driver.report("a", { kind: "progress", content: "띄우는 중의 진행" })).accepted,
    true,
  );
  driver.setConnection("ok");
  const runtime = openRuntime({ home, driver, newId });
  t.after(() => runtime.close());
  assert.equal(await outcome(runtime.start(input)), "ok");
  assert.deepEqual(contentsOf(await runtime.collect()), ["띄우는 중의 진행"]);
});

test("AR5 시도를 적은 뒤 턴 번호를 쓰다 실패하고 그 자리의 맞추기도 실패해 시도만 남아도, 다시 열면 열 때의 맞추기가 호출 없이 그 시도를 지운다", async () => {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    let restoreRead = () => {};
    const restore = failOnce("rename", (_from, to) => {
      if (to !== join(b.inbox(), "turn.json")) {
        return false;
      }
      restoreRead = failOnce("readFile", (path) => String(path) === join(b.inbox(), "turn.json"));
      return true;
    });
    try {
      assert.equal(await outcome(b.send("two")), "EIO");
    } finally {
      restore();
      restoreRead();
    }
    const pending = () => b.db.prepare("SELECT count(*) AS n FROM pending_instructions").get()?.n;
    assert.equal(pending(), 1, "시도만 남은 자리를 만들지 못했다");
    await b.reopen();
    await b.runtime.sessions();
    assert.equal(pending(), 0);
    assert.equal(b.inboxTurn(), 1);
  } finally {
    await b.cleanup();
  }
});

// ── 수정 4회차: E1~E3 ─────────────────────────────────────────────────────────────────────────

/** 세션 둘(A, B)을 띄우고 첫 턴을 끝낸 자리 */
async function twoSessions(t: TestContext) {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  const runtime = openRuntime({ home, driver });
  t.after(() => runtime.close());
  for (const assignmentId of ["A", "B"]) {
    await runtime.start(startInput(assignmentId, makeWorkspace(home, assignmentId)));
    driver.finishMain(assignmentId);
  }
  await runtime.sessions();
  const send = (assignmentId: string, id: string, text: string) =>
    outcome(runtime.send({ assignmentId, instruction: { id, text } }));
  const stored = (sql: string) => {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      return db
        .prepare(sql)
        .all()
        .map((row) => ({ ...row }));
    } finally {
      db.close();
    }
  };
  return { home, driver, runtime, send, stored };
}

test("AR5 다른 배정에서 받은 것과 같은 오류 객체로 이어 가는 호출이 실패해도 앞 호출이 남긴 시도를 지우지 않는다: 보관에 적힌 글과 실행 도구가 받은 글이 같다", async (t) => {
  const { driver, send, stored } = await twoSessions(t);
  const deliver = driver.deliver.bind(driver);
  const shared = new RuntimeError("unreachable", "지어낸 닿지 못함(같은 객체)");
  driver.deliver = async () => {
    throw shared;
  };
  assert.equal(await send("A", "two", "A의 지시"), "unreachable");
  driver.deliver = (async (input: Parameters<typeof deliver>[0]) => {
    await deliver(input);
    throw new RuntimeError("unknown_outcome", "지어낸 응답 잃음(닿은 뒤)");
  }) as typeof driver.deliver;
  assert.equal(await send("B", "two", "원래 글"), "unknown_outcome");
  driver.deliver = async () => {
    throw shared;
  };
  assert.equal(await send("B", "two", "원래 글"), "unreachable");
  assert.deepEqual(
    stored("SELECT instruction_id, text FROM pending_instructions WHERE assignment_id = 'B'"),
    [{ instruction_id: "two", text: "원래 글" }],
  );
  driver.deliver = deliver;
  assert.equal(await send("B", "two", "바꾼 글"), "conflict");
  assert.equal(await send("B", "two", "원래 글"), "ok");
  assert.deepEqual(
    stored("SELECT text FROM instructions WHERE assignment_id = 'B' AND instruction_id = 'two'"),
    [{ text: "원래 글" }],
  );
  assert.deepEqual(
    driver.deliveries.map((item) => [item.assignmentId, item.text]),
    [["B", "원래 글"]],
  );
});

test("AR5 두 배정의 새 지시가 동시에 같은 오류 객체로 확실히 실패하면 둘 다 부르기 전으로 돌아간다", async (t) => {
  const { driver, send, stored } = await twoSessions(t);
  const outage = new RuntimeError("unreachable", "지어낸 닿지 못함(한 번의 장애)");
  const both = Promise.withResolvers<void>();
  let calls = 0;
  driver.deliver = async () => {
    calls += 1;
    if (calls === 2) {
      both.resolve();
    }
    await both.promise;
    throw outage;
  };
  assert.deepEqual(await Promise.all([send("A", "for-A", "A"), send("B", "for-B", "B")]), [
    "unreachable",
    "unreachable",
  ]);
  assert.deepEqual(stored("SELECT assignment_id FROM pending_instructions"), []);
  assert.deepEqual(driver.deliveries, []);
});

test("AR6, AR8 질문의 표식을 건 뒤 보고 파일을 걸다 실패해 받지 못했다고 답한 질문은 그사이에 collect가 제출함을 읽어도 나오지 않고, 그 턴에 다시 보낸 결과는 받는다", async () => {
  const b = await bench();
  const target = fsPromises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const link = target.link as (...args: unknown[]) => Promise<unknown>;
  const readdir = target.readdir as (...args: unknown[]) => Promise<unknown>;
  const restore = () => {
    target.link = link;
    target.readdir = readdir;
    syncBuiltinESMExports();
  };
  const wait = (promise: Promise<unknown>) =>
    Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 300))]);
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    // collect가 제출함의 목록을 읽는 자리마다(맞추기의 읽기, 보고를 옮기려는 읽기), 보고 도구가 표식만 건 때까지
    // 기다린다. 잠금 안의 읽기라면 보고 도구가 들어오지 못해 기다림이 끝까지 간다. 보고 도구 자신의 읽기는 세지 않는다.
    const reporter = new AsyncLocalStorage<true>();
    const scanning = Promise.withResolvers<void>();
    const staged = Promise.withResolvers<void>();
    const collected = Promise.withResolvers<void>();
    target.readdir = async (...args: unknown[]) => {
      if (args[0] === b.inbox() && reporter.getStore() === undefined) {
        scanning.resolve();
        await wait(staged.promise);
      }
      return readdir(...args);
    };
    target.link = async (...args: unknown[]) => {
      if (String(args[1]).endsWith("-question.json")) {
        staged.resolve();
        await wait(collected.promise);
        throw Object.assign(new Error("지어낸 link 실패"), { code: "EIO" });
      }
      return link(...args);
    };
    syncBuiltinESMExports();
    const collecting = b.runtime.collect().finally(() => collected.resolve());
    await scanning.promise;
    const answer = await outcome(
      reporter.run(true, () =>
        b.driver.report("a", { kind: "question", content: "받지 못한 질문" }),
      ),
    );
    const items = await collecting;
    restore();
    assert.equal(answer, "EIO");
    assert.deepEqual(contentsOf(items), []);
    await b.reopen();
    assert.deepEqual(contentsOf(await b.runtime.collect()), []);
    assert.equal(
      (await b.driver.report("a", { kind: "result", content: "그 턴의 결과" })).accepted,
      true,
    );
    assert.deepEqual(contentsOf(await b.runtime.collect()), ["그 턴의 결과"]);
  } finally {
    restore();
    await b.cleanup();
  }
});

/** 보고 파일을 공개한 뒤 잠금 파일을 닫는 데서 오류가 난다(파일은 닫혔다) */
async function lockCloseFails(kind: "progress" | "result"): Promise<void> {
  const b = await bench();
  const target = fsPromises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const open = target.open as (...args: unknown[]) => Promise<fsPromises.FileHandle>;
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    let hit = false;
    target.open = async (...args: unknown[]) => {
      const handle = await open(...args);
      if (!hit && args[0] === join(b.inbox(), "lock")) {
        hit = true;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw Object.assign(new Error("지어낸 close 실패"), { code: "EIO" });
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
    const answer = await b.driver.report("a", { kind, content: "공개한 보고" }).then(
      (value) => (value.accepted ? "accepted" : "refused"),
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );
    target.open = open;
    syncBuiltinESMExports();
    assert.equal(answer, "accepted");
    assert.deepEqual(contentsOf(await b.runtime.collect()), ["공개한 보고"]);
  } finally {
    target.open = open;
    syncBuiltinESMExports();
    await b.cleanup();
  }
}

test("AR6 진행 보고 파일을 공개한 뒤 잠금 파일을 닫다 오류가 나도 보고 도구는 받았다고 답하고 그 보고가 한 번 나온다", async () => {
  await lockCloseFails("progress");
});

test("AR6 결과 보고 파일을 공개한 뒤 잠금 파일을 닫다 오류가 나도 보고 도구는 받았다고 답하고 그 보고가 한 번 나온다", async () => {
  await lockCloseFails("result");
});

/** 제출함의 파일 이름과 내용. 임시 파일은 이름을 접는다 */
function inboxFiles(dir: string): string[][] {
  return fs
    .readdirSync(dir)
    .sort()
    .map((name) => [
      name.startsWith(".tmp-") ? ".tmp-*" : name,
      fs.readFileSync(join(dir, name), "utf8"),
    ]);
}

/** 보고가 한 번도 없던 세션에 보낸 지시가 확실히 실패한다 */
async function definiteFailureLeavesInbox(code: "unreachable" | "version_mismatch"): Promise<void> {
  const b = await bench();
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    const before = inboxFiles(b.inbox());
    b.driver.setConnection(code);
    assert.equal(await outcome(b.send("two")), code);
    b.driver.setConnection("ok");
    await b.reopen();
    await b.runtime.collect();
    assert.deepEqual(inboxFiles(b.inbox()), before);
    assert.deepEqual(b.driver.deliveries, []);
  } finally {
    await b.cleanup();
  }
}

test("AR5 보고가 한 번도 없던 세션에 보낸 지시가 닿지 못해 실패하면, 다시 열고 collect한 뒤에도 제출함의 파일 목록과 내용이 부르기 전과 같다", async () => {
  await definiteFailureLeavesInbox("unreachable");
});

test("AR5 보고가 한 번도 없던 세션에 보낸 지시가 버전이 달라 실패하면, 다시 열고 collect한 뒤에도 제출함의 파일 목록과 내용이 부르기 전과 같다", async () => {
  await definiteFailureLeavesInbox("version_mismatch");
});

test("AR6, AR7 앞 턴의 진행이 파일에만 남은 채 보낸 지시가 새 턴에 차례만 예약된 뒤 닿지 못해 되돌아가면, 그 진행을 거둔 뒤 같은 턴에 받은 진행도 collect에 나오고 다시 열어도 같다", async () => {
  const b = await bench();
  try {
    assert.equal(
      (await b.driver.report("a", { kind: "progress", content: "앞 턴의 진행" })).accepted,
      true,
    );
    b.driver.finishMain("a");
    await b.runtime.sessions();
    // 2턴을 연 뒤 진행의 차례는 예약됐지만 보고 파일의 공개가 실패하고, 구동기는 닿지 못한다.
    const deliver = b.driver.deliver.bind(b.driver);
    b.driver.deliver = async () => {
      const restore = failOnce("link", (_from, to) => String(to).endsWith("-progress.json"));
      try {
        assert.equal(
          await outcome(b.driver.report("a", { kind: "progress", content: "못 낸 진행" })),
          "EIO",
        );
      } finally {
        restore();
      }
      throw new RuntimeError("unreachable", "지어낸 연결 실패");
    };
    assert.equal(await outcome(b.send("two")), "unreachable");
    b.driver.deliver = deliver;
    assert.equal(b.inboxTurn(), 1);
    const first = await b.runtime.collect();
    assert.deepEqual(contentsOf(first), ["앞 턴의 진행"]);
    await b.runtime.acknowledge(first.map((item) => item.id));
    assert.equal(
      (await b.driver.report("a", { kind: "progress", content: "되돌린 턴의 진행" })).accepted,
      true,
    );
    assert.deepEqual(contentsOf(await b.runtime.collect()), ["되돌린 턴의 진행"]);
    await b.reopen();
    assert.deepEqual(contentsOf(await b.runtime.collect()), ["되돌린 턴의 진행"]);
  } finally {
    await b.cleanup();
  }
});

test("AR5 턴 번호를 쓰다 실패한 send와 보고 파일을 디스크에 내리다 실패한 보고는 임시 파일을 남기지 않는다", async () => {
  const b = await bench();
  const target = fsPromises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const open = target.open as (...args: unknown[]) => Promise<fsPromises.FileHandle>;
  try {
    b.driver.finishMain("a");
    await b.runtime.sessions();
    const restore = failOnce("rename", (_from, to) => to === join(b.inbox(), "turn.json"));
    try {
      assert.equal(await outcome(b.send("two")), "EIO");
    } finally {
      restore();
    }
    assert.deepEqual(
      inboxFiles(b.inbox()).filter(([name]) => name === ".tmp-*"),
      [],
      "턴 번호의 임시 파일이 남았다",
    );
    let hit = false;
    target.open = async (...args: unknown[]) => {
      const handle = await open(...args);
      if (!hit && String(args[0]).startsWith(join(b.inbox(), ".tmp-"))) {
        hit = true;
        handle.sync = async () => {
          throw Object.assign(new Error("지어낸 sync 실패"), { code: "EIO" });
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
    const answer = await outcome(b.driver.report("a", { kind: "progress", content: "못 낸 진행" }));
    target.open = open;
    syncBuiltinESMExports();
    assert.equal(answer, "EIO");
    assert.deepEqual(
      inboxFiles(b.inbox()).filter(([name]) => name === ".tmp-*"),
      [],
      "보고의 임시 파일이 남았다",
    );
    assert.deepEqual(contentsOf(await b.runtime.collect()), []);
  } finally {
    target.open = open;
    syncBuiltinESMExports();
    await b.cleanup();
  }
});

// 작업 8의 보관을 본다. 보관 파일의 자리와 권한, 마이그레이션, 한 쓰기의 트랜잭션, 보고와 신호의 순번, 주입한 식별자,
// 자격 증명이 남지 않는 것, openRuntime과 close다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { InboxReport } from "./inbox.ts";
import { fakeDriver, openRuntime, RuntimeError } from "./index.ts";
import { MIGRATIONS, migrate } from "./migrations.ts";
import { narrowPrivate } from "./private-path.ts";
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
import { openStore, type RuntimeStore, type StartAttempt } from "./store.ts";

function attempt(assignmentId: string, change: Partial<StartAttempt> = {}): StartAttempt {
  return {
    assignmentId,
    teammateId: "tm-ex-1",
    teammateName: "지어낸 팀원",
    teammateInstructions: "지어낸 지침",
    firstInstructionId: `${assignmentId}-in-1`,
    firstInstructionText: "지어낸 처음 지시",
    workspace: `/지어낸/workspaces/${assignmentId}`,
    scope: JSON.stringify({ read: [], write: [], commands: "none", network: "none", tools: [] }),
    execution: JSON.stringify({ agent: "claude", model: "claude-haiku-5-5", effort: "low" }),
    inbox: `inbox-${assignmentId}`,
    at: "2026-12-01T00:00:00.000Z",
    ...change,
  };
}

function inboxReport(
  turn: number,
  seq: number,
  kind: InboxReport["kind"],
  content = `${kind} ${turn}-${seq}`,
): InboxReport {
  return {
    key: `report-${String(turn).padStart(8, "0")}-${String(seq).padStart(6, "0")}-${kind}.json`,
    turn,
    seq,
    kind,
    content,
    artifacts: [{ title: "지어낸 근거", content: "근거의 글", source: "지어낸 문서" }],
    receivedAt: `2026-12-01T00:00:0${seq}.000Z`,
  };
}

/** 세션을 띄운 것으로 적는다(시도와 그 끝). */
function launch(store: RuntimeStore, assignmentId: string, change: Partial<StartAttempt> = {}) {
  assert.equal(store.beginStart(attempt(assignmentId, change)), "begun");
  store.finishStart({
    assignmentId,
    sessionRef: `ref-${assignmentId}`,
  });
}

test("보관은 AI_BUTLER_HOME/agent-runtime/runtime.sqlite이고 폴더는 0700, 파일은 0600이다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const store = openStore({ home, newId: sequentialIds() });
  t.after(() => store.close());
  assert.equal(store.path, storePath(home));
  assert.ok(existsSync(storePath(home)));
  assert.equal(statSync(join(home, "agent-runtime")).mode & 0o777, 0o700);
  assert.equal(statSync(storePath(home)).mode & 0o777, 0o600);
});

test("스키마는 마이그레이션 목록으로만 만든다: 새 보관의 스키마는 목록을 차례로 적용한 것과 같고 버전은 목록의 길이다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  openStore({ home, newId: sequentialIds() }).close();
  const expected = new DatabaseSync(":memory:");
  for (const migration of MIGRATIONS) {
    expected.exec(migration.sql);
  }
  const schemaOf = (db: DatabaseSync) =>
    db
      .prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
  const actual = new DatabaseSync(storePath(home), { readOnly: true });
  t.after(() => actual.close());
  assert.ok(MIGRATIONS.length >= 1);
  assert.deepEqual(schemaOf(actual), schemaOf(expected));
  assert.equal(
    Number(actual.prepare("PRAGMA user_version").get()?.user_version),
    MIGRATIONS.length,
  );
  expected.close();
});

test("다시 열면 마이그레이션을 다시 적용하지 않고 있던 줄이 그대로다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const first = openStore({ home, newId: sequentialIds() });
  launch(first, "as-ex-1");
  first.close();
  const before = snapshot(home);
  const second = openStore({ home, newId: sequentialIds() });
  t.after(() => second.close());
  assert.equal(snapshot(home), before);
  assert.equal(second.getSession("as-ex-1")?.firstInstructionId, "as-ex-1-in-1");
});

test("보관 파일의 버전이 이 프로그램이 아는 것보다 높으면 열지 않고 파일을 건드리지 않는다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  openStore({ home, newId: sequentialIds() }).close();
  const raw = new DatabaseSync(storePath(home));
  raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  raw.close();
  const before = readFileSync(storePath(home));
  assert.throws(() => openStore({ home, newId: sequentialIds() }), /버전/);
  assert.deepEqual(readFileSync(storePath(home)), before);
});

/**
 * 여러 문장으로 된 쓰기마다 그 쓰기의 마지막 문장을 실패시킨다. 앞 문장이 남으면 트랜잭션이 아니다. 실패시키는 자리가
 * 첫 문장의 앞이면 트랜잭션이 없어도 통과하므로, 마지막 문장(앞 문장들이 이미 돈 뒤)에 건다.
 */
const ATOMIC_CASES: {
  readonly what: string;
  readonly setup: (store: RuntimeStore) => void;
  readonly trigger: string;
  readonly write: (store: RuntimeStore) => void;
}[] = [
  {
    what: "띄우기 시도: 세션 다음의 처음 지시",
    setup: () => {},
    trigger: "BEFORE INSERT ON pending_instructions",
    write: (store) => store.beginStart(attempt("as-ex-1")),
  },
  {
    what: "띄운 끝: 세션, 처음 지시 다음의 시도 지우기",
    setup: (store) => store.beginStart(attempt("as-ex-1")),
    trigger: "BEFORE DELETE ON pending_instructions",
    write: (store) =>
      store.finishStart({
        assignmentId: "as-ex-1",
        sessionRef: "ref",
      }),
  },
  {
    what: "띄우기 시도 지우기: 처음 지시 다음의 세션",
    setup: (store) => store.beginStart(attempt("as-ex-1")),
    trigger: "BEFORE DELETE ON sessions",
    write: (store) => store.abandonStart("as-ex-1"),
  },
  {
    what: "전한 끝: 지시 다음의 세션의 상태와 턴",
    setup: (store) => {
      launch(store, "as-ex-1");
      store.endTurn("as-ex-1", 1, "2026-12-01T00:59:00.000Z");
      store.beginDelivery({
        assignmentId: "as-ex-1",
        instructionId: "in-2",
        text: "다음 지시",
        turn: 2,
        at: "2026-12-01T01:00:00.000Z",
      });
    },
    trigger: "BEFORE UPDATE OF turn ON sessions",
    write: (store) =>
      store.finishDelivery({
        assignmentId: "as-ex-1",
        instructionId: "in-2",
      }),
  },
  {
    what: "전한 끝: 지시와 세션 다음의 시도 지우기",
    setup: (store) => {
      launch(store, "as-ex-1");
      store.beginDelivery({
        assignmentId: "as-ex-1",
        instructionId: "in-2",
        text: "다음 지시",
        turn: 2,
        at: "2026-12-01T01:00:00.000Z",
      });
    },
    trigger: "BEFORE DELETE ON pending_instructions",
    write: (store) =>
      store.finishDelivery({
        assignmentId: "as-ex-1",
        instructionId: "in-2",
      }),
  },
  {
    what: "턴의 끝: 세션의 상태 다음의 질문이 내놓을 수 있게 된 시각",
    setup: (store) => {
      launch(store, "as-ex-1");
      store.ingestReports("as-ex-1", [inboxReport(1, 1, "question")]);
    },
    trigger: "BEFORE UPDATE OF ready_at ON entries",
    write: (store) => store.endTurn("as-ex-1", 1, "2026-12-01T00:59:00.000Z"),
  },
  {
    what: "보고 여럿 옮기기: 첫 보고 다음의 둘째 보고",
    setup: (store) => launch(store, "as-ex-1"),
    trigger: "BEFORE INSERT ON entries WHEN NEW.seq = 2",
    write: (store) =>
      store.ingestReports("as-ex-1", [
        inboxReport(1, 1, "progress"),
        inboxReport(1, 2, "progress"),
      ]),
  },
  {
    what: "내놓기: 차례 주기 다음의 돌려준 표시",
    setup: (store) => {
      launch(store, "as-ex-1");
      store.ingestReports("as-ex-1", [
        inboxReport(1, 1, "progress"),
        inboxReport(1, 2, "progress"),
      ]);
    },
    trigger: "BEFORE UPDATE OF returned ON entries",
    write: (store) => store.release(),
  },
  {
    what: "받았다고 알리기: 첫 식별자 다음의 둘째 식별자",
    setup: (store) => {
      launch(store, "as-ex-1");
      store.ingestReports("as-ex-1", [
        inboxReport(1, 1, "progress"),
        inboxReport(1, 2, "progress"),
      ]);
      store.release();
    },
    trigger: "BEFORE UPDATE OF acknowledged ON entries WHEN NEW.id = 'entry-2'",
    write: (store) => store.acknowledge(["entry-1", "entry-2"]),
  },
];

test("한 쓰기는 한 트랜잭션이다: 여러 문장으로 된 쓰기의 마지막 문장이 실패하면 앞 문장도 남지 않는다", (t) => {
  for (const item of ATOMIC_CASES) {
    const { home, cleanup } = makeHome();
    t.after(cleanup);
    const store = openStore({ home, newId: sequentialIds("entry") });
    t.after(() => store.close());
    item.setup(store);
    const raw = new DatabaseSync(storePath(home));
    raw.exec(
      `CREATE TRIGGER fixture_failure ${item.trigger} BEGIN SELECT RAISE(ABORT, '지어낸 실패'); END`,
    );
    raw.close();
    const before = dbSnapshot(home);
    assert.throws(() => item.write(store), /지어낸 실패/, item.what);
    assert.equal(dbSnapshot(home), before, item.what);
  }
});

test("AR6 보고와 신호가 한 순번에서 차례를 받고 식별자는 주입한 newId로 만든다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const store = openStore({ home, newId: sequentialIds("entry") });
  t.after(() => store.close());
  launch(store, "as-ex-1");
  launch(store, "as-ex-2");
  store.ingestReports("as-ex-1", [inboxReport(1, 1, "progress")]);
  store.release();
  const signal = store.addSignal({
    assignmentId: "as-ex-2",
    kind: "no_report",
    detail: "지어낸 마지막 말",
    at: "2026-12-01T00:00:05.000Z",
  });
  store.ingestReports("as-ex-1", [inboxReport(1, 2, "progress")]);
  const items = store.release();
  assert.deepEqual(
    items.map((item) => [item.id, item.kind, item.assignmentId]),
    [
      ["entry-1", "progress", "as-ex-1"],
      ["entry-2", "no_report", "as-ex-2"],
      ["entry-3", "progress", "as-ex-1"],
    ],
  );
  assert.equal(signal, "entry-2");
  assert.equal(new Set(items.map((item) => item.id)).size, 3);
});

test("같은 제출함 키의 보고는 다시 옮겨도 한 번만 남고 식별자가 바뀌지 않는다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const store = openStore({ home, newId: sequentialIds("entry") });
  t.after(() => store.close());
  launch(store, "as-ex-1");
  const report = inboxReport(1, 1, "progress");
  assert.deepEqual(store.ingestReports("as-ex-1", [report]), [report.key]);
  assert.deepEqual(store.ingestReports("as-ex-1", [report]), [report.key]);
  assert.deepEqual(
    store.release().map((item) => item.id),
    ["entry-1"],
  );
});

test("AR6 차례를 받았어도 collect가 돌려준 적 없는 신호는 받았다고 알릴 수 없고, 돌려준 뒤에는 알릴 수 있다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const store = openStore({ home, newId: sequentialIds("entry") });
  t.after(() => store.close());
  launch(store, "as-ex-1");
  const signal = store.addSignal({
    assignmentId: "as-ex-1",
    kind: "no_report",
    detail: null,
    at: "2026-12-01T00:00:05.000Z",
  });
  assert.deepEqual(
    store.collectable().map((item) => item.id),
    [signal],
  );
  assert.throws(
    () => store.acknowledge([signal]),
    (error: unknown) => error instanceof RuntimeError && error.code === "invalid_argument",
  );
  assert.deepEqual(
    store.release().map((item) => item.id),
    [signal],
  );
  store.acknowledge([signal]);
  assert.deepEqual(store.release(), []);
});

test("보관에도 막는다: 끝내지 않은 세션 둘이 한 작업 폴더를 차지하지 못하고, 같은 배정과 같은 지시는 둘이 되지 않으며 SQLite 오류 대신 계약의 답이다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  // 런타임은 한 홈을 객체 하나가 맡지만, 보관은 따로 연 연결 둘이 함께 써도 막는다.
  const one = openStore({ home, newId: sequentialIds("one") });
  t.after(() => one.close());
  const two = openStore({ home, newId: sequentialIds("two") });
  t.after(() => two.close());
  launch(one, "as-ex-1", { workspace: "/지어낸/workspaces/같은" });
  assert.equal(one.workspaceHolder("/지어낸/workspaces/같은", "as-ex-2"), "as-ex-1");
  assert.throws(
    () => two.beginStart(attempt("as-ex-2", { workspace: "/지어낸/workspaces/같은" })),
    (error: unknown) => error instanceof RuntimeError && error.code === "invalid_workspace",
  );
  assert.equal(two.beginStart(attempt("as-ex-1")), "exists");
  const delivery = {
    assignmentId: "as-ex-1",
    instructionId: "in-2",
    text: "다음 지시",
    turn: 2,
    at: "2026-12-01T01:00:00.000Z",
  };
  assert.equal(one.beginDelivery(delivery), "begun");
  assert.equal(two.beginDelivery(delivery), "exists");
  assert.equal(two.beginDelivery({ ...delivery, instructionId: "in-3" }), "exists");
  one.finishDelivery({ assignmentId: "as-ex-1", instructionId: "in-2" });
  assert.equal(two.beginDelivery(delivery), "exists");
  // 색인이 없어도 막히는지가 아니라, 색인이 막는 것을 본다: 홀더 검사를 건너뛴 직접 쓰기도 거부된다.
  const raw = new DatabaseSync(storePath(home));
  t.after(() => raw.close());
  assert.throws(
    () =>
      raw
        .prepare(
          `INSERT INTO sessions (assignment_id, teammate_id, teammate_name, teammate_instructions, first_instruction_id,
             first_instruction_text, workspace, scope, execution, inbox, session_ref, launched, status, turn, started_at,
             last_sent_at, position)
           VALUES ('as-ex-9', 't', 'n', 'g', 'i', 'x', '/지어낸/workspaces/같은', '{}', '{}', 'inbox-9', NULL, 0, 'running', 1,
             'a', 'a', NULL)`,
        )
        .run(),
    /UNIQUE constraint failed: sessions\.workspace/,
  );
});

test("openRuntime은 구동기를 부르지 않고 런타임 객체를 바로 돌려주며 메서드는 Promise를 돌려주고, close한 뒤 같은 홈으로 다시 열 수 있다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  const clock = manualClock();
  const runtime = openRuntime({ driver, home, clock: clock.now, newId: sequentialIds() });
  assert.equal(typeof (runtime as unknown as { then?: unknown }).then, "undefined");
  assert.deepEqual(driver.calls, []);
  const listed = runtime.sessions();
  assert.ok(listed instanceof Promise);
  assert.deepEqual(await listed, []);
  const workspace = makeWorkspace(home, "ws-1");
  await runtime.start(startInput("as-ex-1", workspace));
  await runtime.close();
  const reopened = openRuntime({ driver, home, clock: clock.now, newId: sequentialIds() });
  t.after(() => reopened.close());
  assert.deepEqual(
    (await reopened.sessions()).map((session) => session.assignmentId),
    ["as-ex-1"],
  );
});

test("close한 런타임의 메서드는 invalid_argument로 거부한다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const runtime = openRuntime({ driver: fakeDriver(), home });
  await runtime.close();
  await assert.rejects(runtime.sessions(), (error: unknown) => {
    assert.ok(error instanceof RuntimeError);
    assert.equal(error.code, "invalid_argument");
    return true;
  });
});

test("환경에서 읽은 자격 증명이 보관에 남지 않고 범위는 환경 변수 참조의 모양으로 보관한다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const name = `AI_BUTLER_TEST_SECRET_${randomBytes(4).toString("hex").toUpperCase()}`;
  const secret = `지어낸-비밀-${randomBytes(12).toString("hex")}`;
  process.env[name] = secret;
  t.after(() => {
    delete process.env[name];
  });
  const driver = fakeDriver();
  const runtime = openRuntime({ driver, home, newId: sequentialIds() });
  t.after(() => runtime.close());
  const workspace = makeWorkspace(home, "ws-1");
  const scope = {
    read: [],
    write: [],
    commands: "none" as const,
    network: "none" as const,
    tools: [
      {
        name: "ex_tool",
        connection: {
          type: "stdio" as const,
          command: "/지어낸/도구",
          env: { EX_TOKEN: { env: name } },
        },
      },
    ],
  };
  await runtime.start(startInput("as-ex-1", workspace, { scope }));
  await driver.report("as-ex-1", { kind: "progress", content: "진행" });
  await runtime.collect();
  // 구동기는 채운 값을 받았다.
  assert.deepEqual(driver.launches[0]?.tools, [
    {
      name: "ex_tool",
      connection: { type: "stdio", command: "/지어낸/도구", env: { EX_TOKEN: secret } },
    },
  ]);
  // 보관 폴더의 어느 파일의 바이트에도 그 값이 없다.
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        files.push(path);
      }
    }
  };
  walk(join(home, "agent-runtime"));
  assert.ok(files.includes(storePath(home)));
  for (const file of files) {
    const bytes = readFileSync(file);
    assert.equal(bytes.includes(Buffer.from(secret)), false, file);
  }
  const db = new DatabaseSync(storePath(home), { readOnly: true });
  t.after(() => db.close());
  const stored = db.prepare("SELECT scope FROM sessions").get() as { scope: string };
  assert.deepEqual(JSON.parse(stored.scope).tools[0].connection.env, { EX_TOKEN: { env: name } });
});

test("close는 진행 중인 호출이 끝나기를 기다린 뒤 보관을 닫고, 그 호출은 보관에 남는다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  const runtime = openRuntime({ driver, home });
  const started = runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  await runtime.close();
  await started;
  const reopened = openRuntime({ driver, home });
  t.after(() => reopened.close());
  assert.deepEqual(
    (await reopened.sessions()).map((session) => session.assignmentId),
    ["as-ex-1"],
  );
});

function expectInvalid(error: unknown): boolean {
  assert.ok(error instanceof RuntimeError, String(error));
  assert.equal(error.code, "invalid_argument", error.message);
  return true;
}

test("한 프로세스에서 열려 있는 홈을 다시 openRuntime하면 invalid_argument이고, 다른 표기로 적은 같은 홈도 같다. 닫은 뒤에는 다시 열린다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const alias = `${home}-별칭`;
  symlinkSync(home, alias);
  t.after(() => rmSync(alias, { force: true }));
  const driver = fakeDriver();
  const first = openRuntime({ driver, home });
  t.after(() => first.close());
  const before = snapshot(home);
  assert.throws(() => openRuntime({ driver, home }), expectInvalid);
  assert.throws(() => openRuntime({ driver, home: alias }), expectInvalid);
  assert.equal(snapshot(home), before);
  await first.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  await first.close();
  const second = openRuntime({ driver, home: alias });
  t.after(() => second.close());
  assert.deepEqual(
    (await second.sessions()).map((session) => session.assignmentId),
    ["as-ex-1"],
  );
});

test("close는 여러 번 불러도 같은 Promise이고 진행 중인 호출이 끝난 뒤 끝난다. 닫는 중에 같은 홈을 연 객체의 호출은 앞 객체가 닫힌 뒤에 보관을 만진다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  const launch = driver.launch;
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  driver.launch = async (input) => {
    entered.resolve();
    await gate.promise;
    return launch(input);
  };
  const workspace = makeWorkspace(home, "ws-1");
  const first = openRuntime({ driver, home });
  const started = first.start(startInput("as-ex-1", workspace));
  await entered.promise;
  const closing = first.close();
  assert.equal(first.close(), closing);
  let closed = false;
  void closing.then(() => {
    closed = true;
  });
  await assert.rejects(first.sessions(), expectInvalid);
  const second = openRuntime({ driver, home });
  t.after(() => second.close());
  const other = second.start(startInput("as-ex-2", workspace));
  const listed = second.sessions();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  driver.launch = launch;
  gate.resolve();
  await started;
  await closing;
  await assert.rejects(other, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, "invalid_workspace", error.message);
    return true;
  });
  assert.deepEqual(
    (await listed).map((session) => session.assignmentId),
    ["as-ex-1"],
  );
  assert.equal(driver.calls.filter((call) => call.method === "launch").length, 1);
});

test("이미 있는 보관 폴더와 보관 파일, SQLite가 옆에 두는 파일, 제출함 폴더의 권한이 넓으면 열 때 0700과 0600으로 좁힌다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const dir = join(home, "agent-runtime");
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  writeFileSync(storePath(home), "");
  chmodSync(storePath(home), 0o644);
  const sides = ["-wal", "-shm", "-journal"].map((suffix) => `${storePath(home)}${suffix}`);
  for (const side of sides) {
    writeFileSync(side, "");
    chmodSync(side, 0o666);
  }
  const driver = fakeDriver();
  const runtime = openRuntime({ driver, home });
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(storePath(home)).mode & 0o777, 0o600);
  for (const side of sides) {
    if (existsSync(side)) {
      assert.equal(statSync(side).mode & 0o777, 0o600, side);
    }
  }
  // 띄우다 응답을 잃어 남은 제출함을 넓혀 둔 뒤 다시 띄우면 좁힌다.
  const workspace = makeWorkspace(home, "ws-1");
  driver.setConnection("lost_response");
  await assert.rejects(runtime.start(startInput("as-ex-1", workspace)));
  driver.setConnection("ok");
  const [inbox] = readdirSync(join(dir, "inbox"));
  assert.ok(inbox);
  chmodSync(join(dir, "inbox", inbox), 0o755);
  chmodSync(join(dir, "inbox"), 0o755);
  await runtime.start(startInput("as-ex-1", workspace));
  assert.equal(statSync(join(dir, "inbox", inbox)).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "inbox")).mode & 0o777, 0o700);
  // 보관한 세션의 제출함을 넓혀 두고 다시 열면 좁힌다.
  await runtime.close();
  chmodSync(join(dir, "inbox", inbox), 0o777);
  const reopened = openRuntime({ driver, home });
  t.after(() => reopened.close());
  assert.equal(statSync(join(dir, "inbox", inbox)).mode & 0o777, 0o700);
});

test("home을 넘기지 않으면 환경 변수 AI_BUTLER_HOME의 보관을 쓰고, newId와 clock을 넘기지 않으면 UUID와 지금 시각을 쓴다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const saved = process.env.AI_BUTLER_HOME;
  process.env.AI_BUTLER_HOME = home;
  t.after(() => {
    if (saved === undefined) {
      delete process.env.AI_BUTLER_HOME;
    } else {
      process.env.AI_BUTLER_HOME = saved;
    }
  });
  const driver = fakeDriver();
  const runtime = openRuntime({ driver });
  t.after(() => runtime.close());
  assert.ok(existsSync(storePath(home)));
  const from = Date.now();
  const session = await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  const until = Date.now();
  const startedAt = Date.parse(session.startedAt);
  assert.ok(from <= startedAt && startedAt <= until, session.startedAt);
  await driver.report("as-ex-1", { kind: "progress", content: "진행" });
  const [item] = await runtime.collect();
  assert.match(item?.id ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const db = new DatabaseSync(storePath(home), { readOnly: true });
  t.after(() => db.close());
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n, 1);
});

test("마이그레이션은 한 트랜잭션이다: 둘째 항목이 실패하면 첫 항목의 스키마도, 버전도 남지 않는다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const db = new DatabaseSync(join(home, "migrate.sqlite"));
  t.after(() => db.close());
  const schema = () => db.prepare("SELECT name FROM sqlite_master ORDER BY name").all();
  assert.throws(() =>
    migrate(db, [
      { name: "지어낸 첫 항목", sql: "CREATE TABLE first_table (id INTEGER) STRICT;" },
      {
        name: "지어낸 둘째 항목",
        sql: "CREATE TABLE second_table (id INTEGER) STRICT; SELECT * FROM 없는_표;",
      },
    ]),
  );
  assert.deepEqual(schema(), []);
  assert.equal(Number(db.prepare("PRAGMA user_version").get()?.user_version), 0);
});

test("AR1 홈을 링크 뒤의 ..처럼 적어도 실제 경로로 한 번 풀어, 보관과 제출함과 구동기에 넘기는 홈이 그 경로이고 실제 경로로 다시 열면 invalid_argument다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const nested = join(home, "outer", "sub");
  mkdirSync(nested, { recursive: true });
  symlinkSync(nested, join(home, "alias"));
  const spelled = `${home}/alias/..`;
  const canonical = join(home, "outer");
  mkdirSync(join(canonical, "workspaces"));
  const driver = fakeDriver();
  const runtime = openRuntime({ driver, home: spelled });
  t.after(() => runtime.close());
  assert.ok(existsSync(storePath(canonical)), "실제 경로에 보관이 없다");
  assert.ok(!existsSync(storePath(home)), "글자로 접은 경로에 보관이 생겼다");
  assert.throws(() => openRuntime({ driver, home: canonical }), expectInvalid);
  const workspace = makeWorkspace(canonical, "ws-1");
  await runtime.start(startInput("as-ex-1", workspace));
  assert.equal(driver.launches[0]?.home, canonical);
  assert.ok(driver.launches[0]?.inbox.startsWith(join(canonical, "agent-runtime", "inbox")));
});

test("보관과 제출함의 주인이 지금 사용자가 아니면 권한을 바꾸기 전에 거부하고, 좁힌 뒤 다시 읽은 권한이 여전히 넓으면 쓰지 않는다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const file = join(home, "지어낸-파일");
  writeFileSync(file, "지어낸 내용");
  chmodSync(file, 0o644);
  const realLstat = fs.lstatSync;
  const realChmod = fs.chmodSync;
  t.after(() => syncBuiltinESMExports());
  const chmods: string[] = [];
  t.mock.method(fs, "chmodSync", (path: string, mode: number) => {
    chmods.push(path);
    if (path !== file || !failChmod) {
      realChmod(path, mode);
    }
  });
  let foreign = true;
  let failChmod = false;
  t.mock.method(fs, "lstatSync", (path: string) => {
    const stat = realLstat(path);
    if (path === file && foreign) {
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
        uid: stat.uid + 1,
      });
    }
    return stat;
  });
  syncBuiltinESMExports();
  assert.throws(() => narrowPrivate(file, "file"), /주인/);
  assert.deepEqual(chmods, [], "주인이 다른데 권한을 바꿨다");
  assert.equal(statSync(file).mode & 0o777, 0o644);
  foreign = false;
  failChmod = true;
  assert.throws(() => narrowPrivate(file, "file"), /좁히지 못해/);
  assert.deepEqual(chmods, [file]);
  failChmod = false;
  assert.equal(narrowPrivate(file, "file"), true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  // 기대한 종류가 아닌 것과 심볼릭 링크도 권한을 바꾸기 전에 거부한다.
  const link = join(home, "지어낸-링크");
  symlinkSync(file, link);
  chmods.length = 0;
  assert.throws(() => narrowPrivate(link, "file"), /심볼릭 링크/);
  assert.throws(() => narrowPrivate(file, "dir"), /폴더가 아니다|심볼릭 링크/);
  assert.throws(() => narrowPrivate(home, "file"), /파일가 아니다|심볼릭 링크/);
  assert.deepEqual(chmods, []);
  assert.equal(narrowPrivate(join(home, "없는-것"), "file"), false);
});

test("AR6 끝난 턴의 질문과 결과는 언제나 내놓을 때를 가진다: 지시 없이 끝난 턴으로 적거나 다음 지시를 전한 것으로 적을 때, 먼저 옮겨 두어 때가 빈 그 턴까지의 질문을 같은 쓰기에서 채운다", (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const store = openStore({ home, newId: sequentialIds("entry") });
  t.after(() => store.close());
  const readyOf = (assignmentId: string) => {
    const db = new DatabaseSync(storePath(home), { readOnly: true });
    try {
      return db
        .prepare("SELECT turn, ready_at FROM entries WHERE assignment_id = ? ORDER BY turn")
        .all(assignmentId)
        .map((row) => ({ turn: row.turn, readyAt: row.ready_at }));
    } finally {
      db.close();
    }
  };
  // 지시 없이 끝난 턴: 세션은 턴 1인데 제출함이 앞서 턴 2의 질문을 먼저 옮겼다.
  launch(store, "as-ex-1");
  store.ingestReports("as-ex-1", [inboxReport(2, 1, "question")]);
  assert.deepEqual(readyOf("as-ex-1"), [{ turn: 2, readyAt: null }]);
  store.skipTurn("as-ex-1", 2, "2026-12-01T02:00:00.000Z");
  assert.deepEqual(readyOf("as-ex-1"), [{ turn: 2, readyAt: "2026-12-01T02:00:00.000Z" }]);
  // 다음 지시를 전한 끝: 턴 1이 실행 중으로 적힌 채 옮긴 질문은 때가 비어 있다가, 턴 2를 연 쓰기에서 채워진다.
  launch(store, "as-ex-2");
  store.ingestReports("as-ex-2", [inboxReport(1, 1, "question")]);
  assert.deepEqual(readyOf("as-ex-2"), [{ turn: 1, readyAt: null }]);
  store.beginDelivery({
    assignmentId: "as-ex-2",
    instructionId: "in-2",
    text: "다음 지시",
    turn: 2,
    at: "2026-12-01T03:00:00.000Z",
  });
  store.finishDelivery({ assignmentId: "as-ex-2", instructionId: "in-2" });
  assert.deepEqual(readyOf("as-ex-2"), [{ turn: 1, readyAt: "2026-12-01T03:00:00.000Z" }]);
});

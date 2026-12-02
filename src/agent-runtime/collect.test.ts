// 작업 11의 보고 받아 오기를 본다. index.ts가 내보낸 것만 쓴다(보고 도구는 파일 경로로 별도 프로세스로 띄운다).
// 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type Collected,
  type FakeDriver,
  fakeDriver,
  openRuntime,
  type Runtime,
  RuntimeError,
  type SendInput,
} from "./index.ts";
import {
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  snapshot,
  startInput,
} from "./runtime-test-support.ts";

const REPORT_TOOL = fileURLToPath(new URL("./report-tool.ts", import.meta.url));

type Fixture = {
  readonly home: string;
  readonly driver: FakeDriver;
  runtime: Runtime;
  readonly clock: ReturnType<typeof manualClock>;
  readonly reopen: () => Promise<void>;
  readonly inbox: (assignmentId: string) => string;
  readonly cleanup: () => Promise<void>;
};

/** 임시 홈과 가짜 구동기로 런타임을 열고 배정마다 세션을 띄운다. 식별자는 entry-1부터다. */
async function fixture(assignments: readonly string[] = ["as-ex-1"]): Promise<Fixture> {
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
    inbox: (assignmentId) => {
      const launch = driver.launches.find((item) => item.assignmentId === assignmentId);
      assert.ok(launch, `${assignmentId}을 띄운 적이 없다`);
      return launch.inbox;
    },
    cleanup: async () => {
      await f.runtime.close();
      cleanup();
    },
  };
  for (const [index, assignmentId] of assignments.entries()) {
    await f.runtime.start(startInput(assignmentId, makeWorkspace(home, `ws-${index + 1}`)));
  }
  return f;
}

const send = (assignmentId: string, id: string): SendInput => ({
  assignmentId,
  instruction: { id, text: `지시 ${id}` },
});

const idsOf = (items: readonly Collected[]) => items.map((item) => item.id);
const kindsOf = (items: readonly Collected[]) => items.map((item) => item.kind);
const contentsOf = (items: readonly Collected[]) =>
  items.map((item) => ("content" in item ? item.content : null));

async function report(f: Fixture, assignmentId: string, kind: string, content: string) {
  const answer = await f.driver.report(assignmentId, { kind, content });
  return answer.accepted;
}

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
}

const reportFiles = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("report-"));

test("AR6 진행, 질문, 결과가 종류, 내용, 보고 근거, 배정의 식별자, 받은 시각과 함께 collect에 팀원이 보낸 순서대로 나오고, 내용과 보고 근거는 팀원이 넘긴 글 그대로다", async () => {
  const f = await fixture();
  try {
    const artifacts = [
      { title: "  근거 제목 ", content: "줄 1\n\t줄 2  ", source: "지어낸 문서 3쪽 " },
      { title: "", content: "", source: "" },
    ];
    f.clock.advance(1_000);
    const at1 = f.clock.iso();
    await f.driver.report("as-ex-1", { kind: "progress", content: "  진행 1\n", artifacts });
    f.clock.advance(1_000);
    const at2 = f.clock.iso();
    await f.driver.report("as-ex-1", { kind: "progress", content: "진행 2" });
    f.clock.advance(1_000);
    const at3 = f.clock.iso();
    await f.driver.report("as-ex-1", { kind: "question", content: "질문인가?\n\n둘째 문단" });
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(await f.runtime.collect(), [
      {
        id: "entry-1",
        assignmentId: "as-ex-1",
        kind: "progress",
        content: "  진행 1\n",
        artifacts,
        receivedAt: at1,
      },
      {
        id: "entry-2",
        assignmentId: "as-ex-1",
        kind: "progress",
        content: "진행 2",
        artifacts: [],
        receivedAt: at2,
      },
      {
        id: "entry-3",
        assignmentId: "as-ex-1",
        kind: "question",
        content: "질문인가?\n\n둘째 문단",
        artifacts: [],
        receivedAt: at3,
      },
    ]);
    await f.runtime.acknowledge(["entry-1", "entry-2", "entry-3"]);
    await f.runtime.send(send("as-ex-1", "in-2"));
    f.clock.advance(1_000);
    await f.driver.report("as-ex-1", { kind: "progress", content: "진행 3" });
    f.clock.advance(1_000);
    await f.driver.report("as-ex-1", { kind: "result", content: "결과" });
    f.driver.finishMain("as-ex-1");
    const second = await f.runtime.collect();
    assert.deepEqual(kindsOf(second), ["progress", "result"]);
    assert.deepEqual(
      second.map((item) => ("content" in item ? item.content : null)),
      ["진행 3", "결과"],
    );
    assert.equal(
      second[1] && "receivedAt" in second[1] ? second[1].receivedAt : null,
      f.clock.iso(),
    );
  } finally {
    await f.cleanup();
  }
});

test("AR6 acknowledge한 것은 다시 나오지 않고, 하지 않은 것은 같은 식별자로 다시 나온다", async () => {
  const f = await fixture();
  try {
    for (const content of ["진행 1", "진행 2", "진행 3"]) {
      await report(f, "as-ex-1", "progress", content);
    }
    const first = await f.runtime.collect();
    assert.deepEqual(idsOf(first), ["entry-1", "entry-2", "entry-3"]);
    assert.deepEqual(await f.runtime.collect(), first);
    await f.runtime.acknowledge(["entry-2"]);
    assert.deepEqual(await f.runtime.collect(), [first[0], first[2]]);
    await f.runtime.acknowledge(["entry-1", "entry-3"]);
    assert.deepEqual(await f.runtime.collect(), []);
  } finally {
    await f.cleanup();
  }
});

test("AR6 이미 알린 식별자를 다시 알려도 받고, 내놓은 적 없는 식별자가 섞여 있으면 invalid_argument이며 함께 넘긴 것도 알린 것이 되지 않는다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "progress", "진행 1");
    await report(f, "as-ex-1", "progress", "진행 2");
    await f.runtime.collect();
    await f.runtime.acknowledge(["entry-1"]);
    await f.runtime.acknowledge(["entry-1"]);
    await f.runtime.acknowledge([]);
    assert.deepEqual(idsOf(await f.runtime.collect()), ["entry-2"]);
    // 아직 내놓지 않은 질문의 식별자(entry-3)도 내놓은 적 없는 식별자다.
    await report(f, "as-ex-1", "question", "질문");
    assert.deepEqual(idsOf(await f.runtime.collect()), ["entry-2"]);
    const before = snapshot(f.home);
    for (const ids of [
      ["entry-2", "entry-없음"],
      ["entry-2", "entry-3"],
      ["entry-1", "entry-없음"],
    ]) {
      await expectError(f.runtime.acknowledge(ids), "invalid_argument");
    }
    for (const broken of [undefined, "entry-2", [""], [7], ["entry-2", null]]) {
      await expectError(
        f.runtime.acknowledge(broken as unknown as readonly string[]),
        "invalid_argument",
      );
    }
    assert.equal(snapshot(f.home), before);
    assert.deepEqual(idsOf(await f.runtime.collect()), ["entry-2"]);
  } finally {
    await f.cleanup();
  }
});

test("AR7 런타임을 닫았다 다시 열어도 알리지 않은 보고가 같은 식별자로 나온다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "progress", "진행 1");
    await report(f, "as-ex-1", "progress", "진행 2");
    await report(f, "as-ex-1", "result", "결과");
    f.driver.finishMain("as-ex-1");
    const first = await f.runtime.collect();
    assert.deepEqual(kindsOf(first), ["progress", "progress", "result"]);
    await f.runtime.acknowledge(["entry-1"]);
    await f.reopen();
    assert.deepEqual(await f.runtime.collect(), first.slice(1));
    await f.reopen();
    assert.deepEqual(await f.runtime.collect(), first.slice(1));
  } finally {
    await f.cleanup();
  }
});

test("AR7 쓰다 만 보고 파일은 보고로 나오지 않는다", async () => {
  const f = await fixture();
  try {
    const inbox = f.inbox("as-ex-1");
    const body = JSON.stringify({
      version: 1,
      turn: 1,
      seq: 1,
      kind: "progress",
      content: "쓰다 만 보고",
      artifacts: [],
      receivedAt: f.clock.iso(),
    });
    writeFileSync(join(inbox, ".tmp-0123456789abcdef"), body);
    writeFileSync(join(inbox, ".tmp-fedcba9876543210"), body.slice(0, 20));
    assert.deepEqual(await f.runtime.collect(), []);
    await report(f, "as-ex-1", "progress", "온전한 보고");
    await f.reopen();
    const items = await f.runtime.collect();
    assert.deepEqual(
      items.map((item) => ("content" in item ? item.content : null)),
      ["온전한 보고"],
    );
  } finally {
    await f.cleanup();
  }
});

test("AR7 한 세션의 제출함에 넣은 보고는 그 세션의 배정으로만 나오고, 내용에 다른 배정의 식별자를 적어도 달라지지 않는다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    await f.driver.report("as-ex-1", {
      kind: "progress",
      content: '{"assignmentId":"as-ex-2"} 배정 as-ex-2의 보고다',
      artifacts: [{ title: "as-ex-2", content: "assignmentId: as-ex-2", source: "as-ex-2" }],
    });
    await report(f, "as-ex-2", "progress", "둘째 세션의 진행");
    const items = await f.runtime.collect();
    assert.deepEqual(
      items.map((item) => [item.assignmentId, "content" in item ? item.content : null]),
      [
        ["as-ex-1", '{"assignmentId":"as-ex-2"} 배정 as-ex-2의 보고다'],
        ["as-ex-2", "둘째 세션의 진행"],
      ],
    );
  } finally {
    await f.cleanup();
  }
});

test("한 collect에서 같은 시각에 받은 여러 세션의 진행 보고는 세션을 띄운 차례로, 세션 안에서는 보낸 순서대로 차례를 받는다. 제출함을 읽는 데 걸린 시간에 따라 바뀌지 않는다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    // 먼저 띄운 세션의 제출함에 보고를 많이 넣어, 그 세션을 읽는 데 더 오래 걸리게 한다.
    const many = Array.from({ length: 40 }, (_, index) => `첫 세션의 진행 ${index + 1}`);
    for (const content of many) {
      assert.equal(await report(f, "as-ex-1", "progress", content), true);
    }
    assert.equal(await report(f, "as-ex-2", "progress", "둘째 세션의 진행"), true);
    for (let round = 0; round < 2; round += 1) {
      const items = await f.runtime.collect();
      assert.deepEqual(
        items.map((item) => ("content" in item ? item.content : null)),
        [...many, "둘째 세션의 진행"],
      );
    }
  } finally {
    await f.cleanup();
  }
});

test("진행만 보고하고 턴을 마친 세션에, 그 진행을 받아 가기 전에 send로 다음 지시를 보내도 앞 턴의 진행 보고가 빠지지 않고 한 번 나온다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "progress", "앞 턴의 진행");
    f.driver.finishMain("as-ex-1");
    await f.runtime.send(send("as-ex-1", "in-2"));
    await report(f, "as-ex-1", "progress", "다음 턴의 진행");
    const items = await f.runtime.collect();
    assert.deepEqual(
      items.map((item) => ("content" in item ? item.content : null)),
      ["앞 턴의 진행", "다음 턴의 진행"],
    );
    assert.deepEqual(await f.runtime.collect(), items);
    assert.deepEqual(reportFiles(f.inbox("as-ex-1")), []);
  } finally {
    await f.cleanup();
  }
});

/** 보고 도구를 별도 프로세스로 띄워 초기화한 뒤 report 도구를 부르는 함수를 돌려준다. */
function startReportTool(inbox: string) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [REPORT_TOOL, inbox], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {},
  });
  const waiting = new Map<
    number,
    { resolve: (reply: { result?: unknown }) => void; reject: (error: Error) => void }
  >();
  // 프로세스가 끝나면 기다리던 요청을 실패로 돌린다. 그러지 않으면 테스트가 답을 영영 기다린다.
  child.on("close", () => {
    for (const pending of waiting.values()) {
      pending.reject(new Error("보고 도구의 프로세스가 답하기 전에 끝났다"));
    }
    waiting.clear();
  });
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const reply = JSON.parse(line) as { id: number; result?: unknown };
      waiting.get(reply.id)?.resolve(reply);
      waiting.delete(reply.id);
    }
  });
  let nextId = 1;
  const request = (method: string, params: unknown) => {
    const id = nextId++;
    const answer = new Promise<{ result?: unknown }>((resolve, reject) =>
      waiting.set(id, { resolve, reject }),
    );
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answer;
  };
  return {
    initialize: () =>
      request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "지어낸-클라이언트", version: "0" },
      }),
    call: async (args: unknown) => {
      const reply = await request("tools/call", { name: "report", arguments: args });
      const result = reply.result as { content: { text: string }[]; isError: boolean };
      return { text: result.content[0]?.text ?? "", isError: result.isError };
    },
    stop: async () => {
      child.stdin.end();
      if (child.exitCode === null) {
        await new Promise((resolve) => child.on("close", resolve));
      }
    },
    /** 테스트가 중간에 실패해도 프로세스가 남아 테스트 프로세스를 붙잡지 않게 한다. 이미 끝났으면 아무 일도 없다. */
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
    },
  };
}

test("AR8 결과를 보관에 옮기고 파일을 치운 뒤 보고 도구의 프로세스를 다시 띄워도 같은 턴의 다음 보고는 받지 않는다", {
  timeout: 30_000,
}, async (t) => {
  const f = await fixture();
  try {
    const inbox = f.inbox("as-ex-1");
    const first = startReportTool(inbox);
    t.after(first.kill);
    await first.initialize();
    assert.equal((await first.call({ kind: "result", content: "결과" })).isError, false);
    await first.stop();
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(kindsOf(await f.runtime.collect()), ["result"]);
    assert.deepEqual(reportFiles(inbox), []);
    const again = startReportTool(inbox);
    t.after(again.kill);
    await again.initialize();
    for (const kind of ["progress", "question", "result"]) {
      const answer = await again.call({ kind, content: `다시 띄운 뒤의 ${kind}` });
      assert.equal(answer.isError, true, kind);
      assert.match(answer.text, /더 받지 않는다/);
    }
    await again.stop();
    assert.deepEqual(kindsOf(await f.runtime.collect()), ["result"]);
  } finally {
    await f.cleanup();
  }
});

test("AR8 한 턴에 질문 뒤의 결과, 결과 뒤의 질문, 질문이나 결과 뒤의 진행은 받지 않고 다음 턴에는 다시 받는다. 런타임이 start와 send에서 턴 번호를 올린다", async () => {
  const f = await fixture();
  try {
    // start가 턴 1을 적었으므로 바로 받는다.
    assert.equal(await report(f, "as-ex-1", "progress", "진행 1"), true);
    assert.equal(await report(f, "as-ex-1", "progress", "진행 2"), true);
    assert.equal(await report(f, "as-ex-1", "question", "질문"), true);
    assert.equal(await report(f, "as-ex-1", "result", "질문 뒤의 결과"), false);
    assert.equal(await report(f, "as-ex-1", "question", "질문 뒤의 질문"), false);
    assert.equal(await report(f, "as-ex-1", "progress", "질문 뒤의 진행"), false);
    f.driver.finishMain("as-ex-1");
    const turn1 = await f.runtime.collect();
    assert.deepEqual(kindsOf(turn1), ["progress", "progress", "question"]);
    await f.runtime.acknowledge(idsOf(turn1));
    await f.runtime.send(send("as-ex-1", "in-2"));
    assert.equal(await report(f, "as-ex-1", "result", "결과"), true);
    assert.equal(await report(f, "as-ex-1", "question", "결과 뒤의 질문"), false);
    assert.equal(await report(f, "as-ex-1", "progress", "결과 뒤의 진행"), false);
    f.driver.finishMain("as-ex-1");
    const turn2 = await f.runtime.collect();
    assert.deepEqual(
      turn2.map((item) => ("content" in item ? item.content : null)),
      ["결과"],
    );
    await f.runtime.acknowledge(idsOf(turn2));
    await f.runtime.send(send("as-ex-1", "in-3"));
    assert.equal(await report(f, "as-ex-1", "progress", "셋째 턴의 진행"), true);
    assert.equal(await report(f, "as-ex-1", "result", "셋째 턴의 결과"), true);
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(kindsOf(await f.runtime.collect()), ["progress", "result"]);
  } finally {
    await f.cleanup();
  }
});

test("AR8 종류가 없는 것이거나 내용이 빈 보고는 받지 않는다", async () => {
  const f = await fixture();
  try {
    const broken: unknown[] = [
      { content: "종류가 없음" },
      { kind: "summary", content: "없는 종류" },
      { kind: "progress", content: "" },
      { kind: "result", content: "  \n" },
      { kind: "question" },
    ];
    for (const args of broken) {
      assert.equal((await f.driver.report("as-ex-1", args)).accepted, false, JSON.stringify(args));
    }
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(await f.runtime.collect(), []);
    assert.deepEqual(reportFiles(f.inbox("as-ex-1")), []);
    // 받지 않은 질문이나 결과 때문에 턴이 막히지 않는다.
    await f.runtime.send(send("as-ex-1", "in-2"));
  } finally {
    await f.cleanup();
  }
});

test("AR5 턴이 끝나 결과가 나왔는데 받았다고 알리지 않은 세션에 send하면 busy이고 그대로이며, 알린 뒤에는 전해진다. 질문도 같다", async () => {
  const f = await fixture();
  try {
    for (const [kind, next] of [
      ["result", "in-2"],
      ["question", "in-3"],
    ] as const) {
      await report(f, "as-ex-1", kind, `${kind} 보고`);
      f.driver.finishMain("as-ex-1");
      const items = await f.runtime.collect();
      assert.deepEqual(kindsOf(items), [kind]);
      const before = snapshot(f.home);
      const deliveries = f.driver.deliveries.length;
      await expectError(f.runtime.send(send("as-ex-1", next)), "busy");
      await expectError(f.runtime.send(send("as-ex-1", next)), "busy");
      assert.equal(snapshot(f.home), before);
      assert.equal(f.driver.deliveries.length, deliveries);
      await f.runtime.acknowledge(idsOf(items));
      await f.runtime.send(send("as-ex-1", next));
      assert.equal(f.driver.deliveries.length, deliveries + 1);
    }
  } finally {
    await f.cleanup();
  }
});

test("AR5 턴이 끝났고 제출함에 결과가 들어 있는데 아직 collect를 부르지 않은 세션에 send해도 busy다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "result", "결과");
    f.driver.finishMain("as-ex-1");
    // 첫 거부의 앞에서 잡는다. busy는 턴의 끝을 적지도, 보고를 옮기지도, 제출함의 파일을 치우지도 않는다.
    const before = snapshot(f.home);
    await expectError(f.runtime.send(send("as-ex-1", "in-2")), "busy");
    assert.equal(snapshot(f.home), before);
    await expectError(f.runtime.send(send("as-ex-1", "in-2")), "busy");
    assert.equal(snapshot(f.home), before);
    assert.deepEqual(f.driver.deliveries, []);
    const items = await f.runtime.collect();
    assert.deepEqual(kindsOf(items), ["result"]);
    await f.runtime.acknowledge(idsOf(items));
    await f.runtime.send(send("as-ex-1", "in-2"));
    assert.equal(f.driver.deliveries.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR5 질문이 제출함에 있고 턴이 끝났는데 런타임이 닫혀 있었어도, 다시 연 뒤 send는 busy이고 collect에 그 질문이 나온다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "question", "질문");
    f.driver.finishMain("as-ex-1");
    await f.reopen();
    const before = snapshot(f.home);
    await expectError(f.runtime.send(send("as-ex-1", "in-2")), "busy");
    assert.equal(snapshot(f.home), before);
    assert.deepEqual(kindsOf(await f.runtime.collect()), ["question"]);
  } finally {
    await f.cleanup();
  }
});

test("AR5 턴이 끝났는데 아직 적지 않은 세션에서 send의 busy, conflict, invalid_argument, session_closed는 첫 거부부터 세션, 보관, 제출함의 파일을 바꾸지 않는다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "progress", "진행");
    await report(f, "as-ex-1", "result", "결과");
    f.driver.finishMain("as-ex-1");
    const before = snapshot(f.home);
    const refusals: [unknown, string][] = [
      [send("as-ex-1", "in-2"), "busy"],
      [
        { assignmentId: "as-ex-1", instruction: { id: "as-ex-1-in-1", text: "다른 글" } },
        "conflict",
      ],
      [{ assignmentId: "as-ex-1", instruction: { id: "in-2", text: " " } }, "invalid_argument"],
      [send("as-없음", "in-2"), "session_closed"],
    ];
    for (const [input, code] of refusals) {
      await expectError(f.runtime.send(input as SendInput), code);
      assert.equal(snapshot(f.home), before, code);
    }
    assert.deepEqual(f.driver.deliveries, []);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["진행", "결과"]);
  } finally {
    await f.cleanup();
  }
});

test("AR6 collect가 돌려준 적 없는 보고의 식별자가 섞여 있으면 닫았다 다시 연 뒤에도 invalid_argument이고, 함께 넘긴 것도 알린 것이 되지 않는다", async () => {
  const f = await fixture();
  try {
    await report(f, "as-ex-1", "progress", "첫 진행");
    const [seen] = await f.runtime.collect();
    assert.ok(seen);
    // 둘째 진행은 send가 보관에 옮기지만 collect가 돌려준 적은 없다.
    await report(f, "as-ex-1", "progress", "둘째 진행");
    f.driver.finishMain("as-ex-1");
    await f.runtime.send(send("as-ex-1", "in-2"));
    await f.reopen();
    await expectError(f.runtime.acknowledge([seen.id, "entry-2"]), "invalid_argument");
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 진행", "둘째 진행"]);
  } finally {
    await f.cleanup();
  }
});

test("AR6 한 collect에서 새로 나오는 진행 보고는 받아들인 시각의 차례이고, 시각이 같으면 세션을 띄운 차례다. 이미 돌려준 보고의 앞에는 끼지 않는다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    await report(f, "as-ex-2", "progress", "둘째 세션이 먼저");
    f.clock.advance(2_000);
    await report(f, "as-ex-1", "progress", "첫 세션이 나중");
    // 같은 시각이면 세션을 띄운 차례다(둘째 세션이 먼저 보냈어도).
    await report(f, "as-ex-2", "progress", "같은 시각의 둘째 세션");
    await report(f, "as-ex-1", "progress", "같은 시각의 첫 세션");
    const items = await f.runtime.collect();
    assert.deepEqual(contentsOf(items), [
      "둘째 세션이 먼저",
      "첫 세션이 나중",
      "같은 시각의 첫 세션",
      "같은 시각의 둘째 세션",
    ]);
    // 이미 돌려준 것보다 이른 시각의 보고가 뒤에 들어와도 그 앞에 끼지 않는다.
    f.clock.advance(-10_000);
    await report(f, "as-ex-2", "progress", "이른 시각으로 늦게 온 것");
    assert.deepEqual(contentsOf(await f.runtime.collect()), [
      ...contentsOf(items),
      "이른 시각으로 늦게 온 것",
    ]);
  } finally {
    await f.cleanup();
  }
});

test("구동기의 상태에 오류가 있으면 이 단계에서는 턴의 끝으로 적지 않는다: 세션은 실행 중이고 send는 busy다", async () => {
  const f = await fixture();
  try {
    f.driver.failWith("as-ex-1", "지어낸 오류");
    await f.runtime.collect();
    assert.equal((await f.runtime.sessions())[0]?.status, "running");
    await expectError(f.runtime.send(send("as-ex-1", "in-2")), "busy");
    assert.deepEqual(f.driver.deliveries, []);
  } finally {
    await f.cleanup();
  }
});

test("AR6 질문과 결과는 받은 때가 아니라 턴이 끝난 것을 확인한 때의 차례다: 그 사이에 받은 다른 세션의 진행보다 뒤이고, 확인한 뒤에 받은 진행보다 앞이다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    await report(f, "as-ex-1", "question", "첫 세션의 질문");
    f.clock.advance(1_000);
    await report(f, "as-ex-2", "progress", "끝나기 전에 받은 진행");
    f.driver.finishMain("as-ex-1");
    f.clock.advance(1_000);
    assert.equal((await f.runtime.sessions())[0]?.status, "idle");
    f.clock.advance(1_000);
    await report(f, "as-ex-2", "progress", "확인한 뒤에 받은 진행");
    assert.deepEqual(contentsOf(await f.runtime.collect()), [
      "끝나기 전에 받은 진행",
      "첫 세션의 질문",
      "확인한 뒤에 받은 진행",
    ]);
  } finally {
    await f.cleanup();
  }
});

test("AR6 턴이 끝나기 전에 옮겨 둔 질문도 턴의 끝을 확인한 때의 차례이고, 턴이 끝난 뒤에 받은 질문은 받은 때의 차례다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2", "as-ex-3"]);
  try {
    await report(f, "as-ex-1", "question", "옮겨 둔 질문");
    assert.deepEqual(contentsOf(await f.runtime.collect()), []);
    f.driver.finishMain("as-ex-1");
    f.driver.finishMain("as-ex-3");
    f.clock.advance(1_000);
    await f.runtime.sessions();
    f.clock.advance(1_000);
    await report(f, "as-ex-2", "progress", "사이의 진행");
    f.clock.advance(1_000);
    await report(f, "as-ex-3", "question", "턴이 끝난 뒤의 질문");
    assert.deepEqual(contentsOf(await f.runtime.collect()), [
      "옮겨 둔 질문",
      "사이의 진행",
      "턴이 끝난 뒤의 질문",
    ]);
  } finally {
    await f.cleanup();
  }
});

test("AR6 한 세션의 보고는 받은 시각이 거꾸로 가도 제출함에 들어간 차례대로 나온다", async () => {
  const f = await fixture(["as-ex-1", "as-ex-2"]);
  try {
    await report(f, "as-ex-1", "progress", "첫째");
    f.clock.advance(-1_000);
    await report(f, "as-ex-1", "progress", "둘째");
    f.clock.advance(-1_000);
    await report(f, "as-ex-2", "progress", "다른 세션");
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["다른 세션", "첫째", "둘째"]);
  } finally {
    await f.cleanup();
  }
});

test("AR6 받은 시각이 같으면 실제로 띄운 차례가 앞선 세션의 보고가 먼저다: 먼저 부른 띄우기가 늦게 끝나면 그 세션이 뒤다", async () => {
  const { home, cleanup } = makeHome();
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const runtime = openRuntime({ driver, home, clock: clock.now, newId: sequentialIds("entry") });
  try {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const launch = driver.launch.bind(driver);
    driver.launch = async (input) => {
      if (input.assignmentId === "as-ex-1") {
        entered.resolve();
        await release.promise;
      }
      return launch(input);
    };
    const first = runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
    await entered.promise;
    await runtime.start(startInput("as-ex-2", makeWorkspace(home, "ws-2")));
    clock.advance(1_000);
    release.resolve();
    await first;
    assert.deepEqual(
      driver.launches.map((item) => item.assignmentId),
      ["as-ex-2", "as-ex-1"],
    );
    await driver.report("as-ex-1", { kind: "progress", content: "늦게 뜬 세션" });
    await driver.report("as-ex-2", { kind: "progress", content: "먼저 뜬 세션" });
    assert.deepEqual(contentsOf(await runtime.collect()), ["먼저 뜬 세션", "늦게 뜬 세션"]);
    assert.deepEqual(
      (await runtime.sessions()).map((item) => item.assignmentId),
      ["as-ex-2", "as-ex-1"],
    );
  } finally {
    await runtime.close();
    cleanup();
  }
});

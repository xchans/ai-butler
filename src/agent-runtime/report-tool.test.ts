// 보고 도구를 별도 프로세스로 띄워 MCP의 초기화, 도구 목록, 도구 호출을 주고받는다. 제출함은 임시 폴더이고 값은 지어낸 것이다.
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { closeInbox, createInbox, readInbox, removeReport, writeTurn } from "./inbox.ts";
import { handleMessage, parseReportArguments, REPORT_TOOL } from "./report-tool.ts";

const SCRIPT = fileURLToPath(new URL("./report-tool.ts", import.meta.url));

type Reply = { id: unknown; result?: Record<string, unknown>; error?: { code: number } };

/** 보고 도구 프로세스 하나와 주고받는다. 요청마다 답을 id로 찾는다. */
function startTool(dir: string) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [SCRIPT, dir], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {},
  });
  const waiting = new Map<unknown, (reply: Reply) => void>();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const reply = JSON.parse(line) as Reply;
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });
  let nextId = 1;
  const request = (method: string, params?: unknown): Promise<Reply> => {
    const id = nextId++;
    const answer = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return answer;
  };
  const notify = (method: string) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  const call = async (args: unknown) => {
    const reply = await request("tools/call", { name: "report", arguments: args });
    const result = reply.result as { content: { text: string }[]; isError: boolean };
    return { text: result.content[0]?.text ?? "", isError: result.isError };
  };
  const stop = async () => {
    child.stdin.end();
    if (child.exitCode === null) {
      await new Promise((resolve) => child.on("close", resolve));
    }
  };
  const kill = async () => {
    child.kill("SIGKILL");
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child.on("close", resolve));
    }
  };
  return { request, notify, call, stop, kill };
}

/** Claude Code처럼 표준에 없는 server/discover를 먼저 보내고 초기화한다. */
async function handshake(tool: ReturnType<typeof startTool>) {
  const discover = await tool.request("server/discover");
  const init = await tool.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "ex-client", version: "0" },
  });
  tool.notify("notifications/initialized");
  return { discover, init };
}

async function makeInbox(): Promise<{ root: string; dir: string }> {
  const root = await mkdtemp(join(tmpdir(), "ai-butler-test-report-tool-"));
  const dir = join(root, "inbox", "session-ex");
  await createInbox(dir);
  await writeTurn(dir, 1);
  return { root, dir };
}

test("AR6 보고 도구를 별도 프로세스로 띄우면 server/discover를 견디고 초기화, 도구 목록, 도구 호출에 답하며 자기 제출함에만 쓴다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  const tool = startTool(dir);
  t.after(() => tool.kill());
  const { discover, init } = await handshake(tool);
  assert.equal(discover.error?.code, -32601);
  assert.equal(init.result?.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result?.capabilities, { tools: { listChanged: false } });
  const listed = await tool.request("tools/list");
  const tools = (listed.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
  assert.deepEqual(
    tools.map((item) => item.name),
    ["report"],
  );
  assert.deepEqual(tools[0]?.inputSchema, REPORT_TOOL.inputSchema);
  const artifacts = [{ title: "근거", content: "지어낸 표의 둘째 줄", source: "ex/표.md 2줄" }];
  assert.deepEqual(await tool.call({ kind: "progress", content: "반쯤 했다" }), {
    text: "진행 보고를 받았다.",
    isError: false,
  });
  const result = await tool.call({ kind: "result", content: "다 했다", artifacts });
  assert.equal(result.isError, false);
  assert.match(result.text, /턴을 마친다/);
  await tool.stop();
  const read = await readInbox(dir);
  assert.deepEqual(
    read.map((item) => [item.kind, item.content, item.artifacts]),
    [
      ["progress", "반쯤 했다", []],
      ["result", "다 했다", artifacts],
    ],
  );
  // 제출함 밖에는 아무것도 쓰지 않는다.
  assert.deepEqual(await readdir(join(root, "inbox")), ["session-ex"]);
});

test("AR8 보고 도구는 한 턴에 결과를 받은 뒤의 진행, 질문, 결과를 받지 않고 턴을 마치라고 답하며, 다음 턴에는 다시 받는다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  const tool = startTool(dir);
  t.after(() => tool.kill());
  await handshake(tool);
  assert.equal((await tool.call({ kind: "question", content: "어느 쪽인가" })).isError, false);
  for (const kind of ["progress", "question", "result"]) {
    const refused = await tool.call({ kind, content: "더 보낸다" });
    assert.equal(refused.isError, true, kind);
    assert.match(refused.text, /턴을 마친다/, kind);
  }
  await writeTurn(dir, 2);
  assert.equal((await tool.call({ kind: "result", content: "다음 턴의 결과" })).isError, false);
  await tool.stop();
  assert.deepEqual(
    (await readInbox(dir)).map((item) => `${item.turn}:${item.kind}`),
    ["1:question", "2:result"],
  );
});

test("AR8 종류가 셋 가운데 하나가 아니거나 내용이 빈 호출, 배정의 식별자나 경로를 담은 호출은 받지 않고 까닭을 답한다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  const tool = startTool(dir);
  t.after(() => tool.kill());
  await handshake(tool);
  const bad: [unknown, RegExp][] = [
    [{ kind: "done", content: "x" }, /kind는 progress, question, result/],
    [{ content: "x" }, /kind는/],
    [{ kind: "result", content: "" }, /비어 있다/],
    [{ kind: "result", content: "  \n " }, /비어 있다/],
    [{ kind: "result" }, /비어 있다/],
    [{ kind: "result", content: "x", assignmentId: "asg-ex" }, /받지 않는 인자다: assignmentId/],
    [{ kind: "result", content: "x", path: "/tmp/ex" }, /받지 않는 인자다: path/],
    [{ kind: "result", content: "x", artifacts: [{ title: "t", content: "c" }] }, /artifacts\[0\]/],
    [
      {
        kind: "result",
        content: "x",
        artifacts: [{ title: "t", content: "c", source: "s", file: "/etc/hosts" }],
      },
      /artifacts\[0\]/,
    ],
    [{ kind: "result", content: "x", artifacts: "ex" }, /목록/],
  ];
  for (const [args, reason] of bad) {
    const answer = await tool.call(args);
    assert.equal(answer.isError, true, JSON.stringify(args));
    assert.match(answer.text, reason, JSON.stringify(args));
  }
  const unknownTool = await tool.request("tools/call", { name: "read_file", arguments: {} });
  assert.equal(unknownTool.error?.code, -32602);
  await tool.stop();
  assert.deepEqual(await readInbox(dir), []);
});

test("AR8 같은 제출함에 보고 도구가 둘 떠도 한 턴에 질문이나 결과를 한 번만 받는다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = startTool(dir);
  const second = startTool(dir);
  t.after(() => first.kill());
  t.after(() => second.kill());
  await Promise.all([handshake(first), handshake(second)]);
  const answers = await Promise.all([
    first.call({ kind: "result", content: "첫째 서버의 결과" }),
    second.call({ kind: "result", content: "둘째 서버의 결과" }),
    first.call({ kind: "question", content: "첫째 서버의 질문" }),
    second.call({ kind: "question", content: "둘째 서버의 질문" }),
  ]);
  assert.equal(answers.filter((answer) => !answer.isError).length, 1);
  await Promise.all([first.stop(), second.stop()]);
  assert.equal((await readInbox(dir)).length, 1);
});

test("AR8 보고 파일을 치운 뒤 보고 도구를 죽였다 다시 띄워도 같은 턴에 질문이나 결과를 두 번 받지 않는다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = startTool(dir);
  await handshake(first);
  assert.equal((await first.call({ kind: "result", content: "결과" })).isError, false);
  await first.kill();
  for (const item of await readInbox(dir)) {
    await removeReport(dir, item.key);
  }
  const again = startTool(dir);
  t.after(() => again.kill());
  await handshake(again);
  const refused = await again.call({ kind: "result", content: "다시 보낸 결과" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /턴을 마친다/);
  await again.stop();
});

test("닫힌 제출함에는 보고 도구가 받지 않는다", async (t) => {
  const { root, dir } = await makeInbox();
  t.after(() => rm(root, { recursive: true, force: true }));
  await closeInbox(dir);
  const tool = startTool(dir);
  t.after(() => tool.kill());
  await handshake(tool);
  const refused = await tool.call({ kind: "progress", content: "끝난 뒤의 진행" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /끝났다/);
  await tool.stop();
  assert.deepEqual(await readInbox(dir), []);
});

test("보고 도구의 인자 검사는 받은 글을 고치지 않고 알림에는 답하지 않는다", async () => {
  const parsed = parseReportArguments({
    kind: "progress",
    content: "  앞뒤 공백과\n줄바꿈 ",
    artifacts: [{ title: " t ", content: "", source: "" }],
  });
  assert.deepEqual(parsed, {
    ok: true,
    input: {
      kind: "progress",
      content: "  앞뒤 공백과\n줄바꿈 ",
      artifacts: [{ title: " t ", content: "", source: "" }],
    },
  });
  const context = { dir: "/nonexistent-ex", now: () => new Date(0) };
  assert.equal(await handleMessage({ method: "notifications/initialized" }, context), undefined);
  assert.deepEqual(await handleMessage({ id: 7, method: "ping" }, context), {
    jsonrpc: "2.0",
    id: 7,
    result: {},
  });
});

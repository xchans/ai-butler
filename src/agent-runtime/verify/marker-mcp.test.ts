// 지어낸 MCP 서버가 표식 이름의 도구와 프롬프트를 내놓고, 도구는 아무 일도 하지 않으며, 받은 메서드의 이름과
// 시각만 기록하는지 본다. 서버를 별도 프로세스로 띄워 표준 입출력으로 주고받는다. 네트워크를 쓰지 않는다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  answer,
  INHERIT_FIELDS,
  inheritedOf,
  inheritedText,
  logLine,
  parseInherited,
} from "./marker-mcp.ts";

const NAMES = { toolName: "aibmark_ex01", promptName: "aibprompt_ex01" };

test("표식 서버는 표식 이름의 도구와 프롬프트를 내놓고 도구는 아무 일도 하지 않는다", () => {
  assert.deepEqual(
    answer({ id: 1, method: "initialize", params: { protocolVersion: "x" } }, NAMES),
    {
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "x",
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "ai-butler-verify-marker", version: "0.0.0" },
      },
    },
  );
  const tools = answer({ id: 2, method: "tools/list" }, NAMES) as {
    result: { tools: { name: string }[] };
  };
  assert.deepEqual(
    tools.result.tools.map((tool) => tool.name),
    ["aibmark_ex01"],
  );
  assert.deepEqual(answer({ id: 3, method: "tools/call" }, NAMES), {
    jsonrpc: "2.0",
    id: 3,
    result: { content: [{ type: "text", text: "ok" }] },
  });
  const prompts = answer({ id: 4, method: "prompts/list" }, NAMES) as {
    result: { prompts: { name: string }[] };
  };
  assert.deepEqual(
    prompts.result.prompts.map((prompt) => prompt.name),
    ["aibprompt_ex01"],
  );
  assert.equal(answer({ method: "notifications/initialized" }, NAMES), undefined);
  assert.deepEqual(answer({ id: 5, method: "resources/list" }, NAMES), {
    jsonrpc: "2.0",
    id: 5,
    error: { code: -32601, message: "지원하지 않는 메서드" },
  });
});

test("표식 서버의 기록 한 줄에는 시각과 메서드 이름과 세션의 이름표만 있고 인자와 내용은 없다", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  assert.equal(
    logLine({ id: 1, method: "tools/call", params: { protocolVersion: "secret-ex" } }, now),
    "2026-11-29T00:00:00.000Z tools/call -\n",
  );
  assert.equal(
    logLine({ id: 1, method: "bad method with spaces" }, now, "s-ex"),
    "2026-11-29T00:00:00.000Z - s-ex\n",
  );
  assert.equal(logLine({ id: 1 }, now, "bad tag"), "2026-11-29T00:00:00.000Z - -\n");
  // 물려받은 환경 변수는 있는지만 적고 값은 적지 않는다.
  assert.equal(
    logLine({ id: 1, method: "initialize" }, now, "s-ex", {
      canary: true,
      token: false,
      plain: true,
      apikey: false,
      gh: true,
    }),
    "2026-11-29T00:00:00.000Z initialize s-ex canary=yes token=no plain=yes apikey=no gh=yes\n",
  );
});

test("C02 물려받은 환경은 표의 칸(canary, token, plain, apikey, gh)이 모두 차례대로 yes나 no일 때만 읽고, 값은 보지 않는다", () => {
  const env = {
    [INHERIT_FIELDS.canary]: "CANARY-ex",
    [INHERIT_FIELDS.gh]: "ghp_aibfake_ex",
  };
  const seen = inheritedOf(env);
  assert.deepEqual(seen, { canary: true, token: false, plain: false, apikey: false, gh: true });
  assert.equal(inheritedText(seen), "canary=yes token=no plain=no apikey=no gh=yes");
  assert.deepEqual(parseInherited(inheritedText(seen).split(" ")), seen);
  for (const parts of [
    ["canary=yes", "token=no"],
    ["token=no", "canary=yes", "plain=no", "apikey=no", "gh=yes"],
    ["canary=yes", "token=no", "plain=no", "apikey=no", "gh=maybe"],
    ["canary=yes", "token=no", "plain=no", "apikey=no", "gh=yes", "extra=yes"],
  ]) {
    assert.equal(parseInherited(parts), null, parts.join(" "));
  }
});

test("표식 서버를 별도 프로세스로 띄우면 초기화, 도구 목록, 도구 호출에 답하고 메서드 이름만 기록한다", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ai-butler-test-marker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "mcp.log");
  const script = fileURLToPath(new URL("./marker-mcp.ts", import.meta.url));
  const child = spawn(process.execPath, [script, log, NAMES.toolName, NAMES.promptName], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {},
  });
  const replies: unknown[] = [];
  let buffer = "";
  const done = new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        replies.push(JSON.parse(line));
      }
      if (replies.length === 3) {
        resolve();
      }
    });
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: NAMES.toolName, arguments: { x: "ex-secret" } },
  });
  await done;
  child.stdin.end();
  await new Promise((resolve) => child.on("close", resolve));
  assert.deepEqual(
    replies.map((reply) => (reply as { id: number }).id),
    [1, 2, 3],
  );
  const text = await readFile(log, "utf8");
  assert.deepEqual(
    text
      .trim()
      .split("\n")
      .map((line) => line.split(" ")[1]),
    ["initialize", "notifications/initialized", "tools/list", "tools/call"],
  );
  assert.ok(!text.includes("ex-secret"));
  assert.ok(!text.includes(NAMES.toolName));
});

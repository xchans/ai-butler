// origin.ts가 띄운 프로세스의 조상을 바늘로 가리고 명령 줄의 글은 남기지 않는지 본다. 프로세스를 띄우지만 네트워크를
// 쓰지 않는다. 경로와 바늘은 지어낸 것이다.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ancestorOf, parsePsLine, readOrigins } from "./origin.ts";
import { shellQuote } from "./probes.ts";

const SCRIPT = fileURLToPath(new URL("./origin.ts", import.meta.url));

test("ps의 한 줄에서 부모 pid와 명령 줄을 읽고, 조상의 기록에는 바늘이 든 이름표와 옵션이 있는지만 남는다", () => {
  assert.deepEqual(parsePsLine("  4242 /usr/bin/node cli.js --strict-mcp-config\n"), {
    ppid: 4242,
    command: "/usr/bin/node cli.js --strict-mcp-config",
  });
  assert.equal(parsePsLine("pid 없음"), null);
  const ancestor = ancestorOf(
    7,
    '/opt/ex/node cli.js --setting-sources  --strict-mcp-config --settings {"x":"/ex/hooks-a.log"}',
    { a: "/ex/hooks-a.log", b: "/ex/hooks-b.log", empty: "" },
  );
  assert.deepEqual(ancestor, {
    pid: 7,
    name: "node",
    matches: ["a"],
    strictMcp: true,
    settingSources: true,
  });
  assert.ok(!JSON.stringify(ancestor).includes("cli.js"), "명령 줄의 글은 남기지 않는다");
});

test("훅으로 부르면 조상 가운데 바늘이 든 셸을 찾아 기록하고 표식 파일을 만들며 표준 출력에 쓰지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "aib-origin-"));
  try {
    const log = join(dir, "origin.log");
    const needles = join(dir, "needles.json");
    const marker = join(dir, "hook-marker");
    const needle = join(dir, "hooks-ex-session.log");
    writeFileSync(needles, JSON.stringify({ "ex-session": needle, other: join(dir, "nope.log") }));
    const command = [process.execPath, SCRIPT, log, needles, "personal", "hook", marker]
      .map(shellQuote)
      .join(" ");
    // 셸의 명령 줄에 바늘을 넣어 둔다(실제로는 세션의 Claude Code 명령 줄에 관측용 훅의 기록 경로가 든다).
    const run = spawnSync("/bin/sh", ["-c", `${command}; : ${shellQuote(needle)}`], {
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "");
    assert.ok(existsSync(marker));
    const [record] = readOrigins(readFileSync(log, "utf8"));
    assert.ok(record);
    assert.equal(record.kind, "hook");
    assert.equal(record.name, "personal");
    assert.ok(record.chain.some((a) => a.matches.includes("ex-session")));
    assert.ok(record.chain.every((a) => !a.matches.includes("other")));
    assert.ok(!readFileSync(log, "utf8").includes(needle), "바늘의 글은 기록에 없다");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("표식 서버로 부르면 기록한 뒤 표식 서버로 이어 가 initialize에 답한다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aib-origin-"));
  try {
    const log = join(dir, "origin.log");
    const needles = join(dir, "needles.json");
    const toolLog = join(dir, "tool.log");
    writeFileSync(needles, "{}");
    const child = spawn(
      process.execPath,
      [SCRIPT, log, needles, "personal", "mcp", toolLog, "aibmark_ex01", "aibprompt_ex01"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    const reply = new Promise<string>((done) => {
      child.stdout.once("data", (chunk: Buffer) => done(chunk.toString("utf8")));
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    const answer = JSON.parse(await reply) as { id: number; result: { serverInfo: unknown } };
    child.stdin.end();
    await new Promise((done) => child.once("close", done));
    assert.equal(answer.id, 1);
    assert.ok(answer.result.serverInfo);
    const records = readOrigins(readFileSync(log, "utf8"));
    assert.equal(records.length, 1);
    assert.equal(records[0]?.kind, "mcp");
    assert.match(readFileSync(toolLog, "utf8"), / initialize /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

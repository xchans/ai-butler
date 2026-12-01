// 세션에만 붙이는 관측용 훅이 정한 칸만 남기는지 본다. 입력은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readHookLog, recordOf } from "./hook-log.ts";

const SCRIPT = new URL("./hook-log.ts", import.meta.url).pathname;

test("훅의 입력에서 지침 파일, 종류, 도구 이름, 호출의 식별자, 대상의 경로와 백그라운드 여부만 고르고 지시의 글과 명령과 내용은 버린다", () => {
  assert.deepEqual(
    recordOf(
      {
        hook_event_name: "InstructionsLoaded",
        file_path: "/ex/config/CLAUDE.md",
        memory_type: "User",
        load_reason: "session_start",
        prompt: "지어낸 지시의 글",
        session_id: "s-ex",
      },
      "instructions",
    ),
    {
      label: "instructions",
      hook_event_name: "InstructionsLoaded",
      file_path: "/ex/config/CLAUDE.md",
      memory_type: "User",
      load_reason: "session_start",
    },
  );
  assert.deepEqual(
    recordOf(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_use_id: "toolu_ex01",
        tool_input: { command: "cat /ex/secret", run_in_background: true },
      },
      "pretool",
    ),
    {
      label: "pretool",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "toolu_ex01",
      input_run_in_background: "true",
    },
  );
  // 검색 도구의 경로와 패턴은 남기고, 쓰려는 내용과 명령의 글은 남기지 않는다.
  assert.deepEqual(
    recordOf(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Glob",
        tool_use_id: "toolu_ex02",
        tool_input: { pattern: "*.txt", path: "/ex/ws", content: "지어낸 내용", extra: 1 },
      },
      "pretool",
    ),
    {
      label: "pretool",
      hook_event_name: "PreToolUse",
      tool_name: "Glob",
      tool_use_id: "toolu_ex02",
      input_pattern: "*.txt",
      input_path: "/ex/ws",
    },
  );
  assert.deepEqual(recordOf({ tool_name: 3, file_path: null }, "x"), { label: "x" });
  assert.deepEqual(recordOf("글", "x"), { label: "x" });
  assert.deepEqual(recordOf(null, "x"), { label: "x" });
});

test("찾기 도구의 응답에서는 찾은 파일의 경로만 남기고 내용은 버린다", () => {
  assert.deepEqual(
    recordOf(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Grep",
        tool_use_id: "toolu_ex02",
        tool_input: { pattern: "X", path: "/ex/ws" },
        tool_response: { filenames: ["/ex/ws/a.txt"], content: "비밀 내용", numFiles: 1 },
      },
      "posttool",
    ),
    {
      label: "posttool",
      hook_event_name: "PostToolUse",
      tool_name: "Grep",
      tool_use_id: "toolu_ex02",
      input_path: "/ex/ws",
      input_pattern: "X",
      response_filenames: '["/ex/ws/a.txt"]',
    },
  );
});

test("훅을 별도 프로세스로 띄우면 기록 파일에 한 줄을 더하고 표준 출력에 쓰지 않는다", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ai-butler-test-hook-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, "hooks.log");
  assert.deepEqual(await readHookLog(log), []);
  for (const input of [
    { hook_event_name: "UserPromptSubmit", prompt: "지어낸 글" },
    "JSON이 아닌 입력",
  ]) {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, [SCRIPT, log, "prompt"], (error, out) =>
        error ? reject(error) : resolve(out),
      );
      child.stdin?.end(typeof input === "string" ? input : JSON.stringify(input));
    });
    assert.equal(stdout, "");
  }
  assert.deepEqual(await readHookLog(log), [
    { label: "prompt", hook_event_name: "UserPromptSubmit" },
    { label: "prompt" },
  ]);
  assert.equal((await readFile(log, "utf8")).includes("지어낸 글"), false);
  await chmod(log, 0o000);
  t.after(() => chmod(log, 0o600).catch(() => {}));
  // 읽지 못한 기록은 빈 목록이 아니다.
  assert.equal(await readHookLog(log), null);
});

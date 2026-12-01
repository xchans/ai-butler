// 확인 명령이 세션에만 붙이는(`--settings`) 훅. 훅이 받은 입력에서 정한 칸만 골라 이번 실행의 임시 폴더의 기록에 한 줄로
// 남긴다. 지시의 글, 명령의 글, 파일의 내용은 남기지 않는다. 찾기 도구의 응답에서는 찾은 파일의 경로만 남긴다. 아무것도 막지 않고 표준 출력에 쓰지 않는다.
//
//   node hook-log.ts <기록 파일> <이름표>
import { appendFileSync } from "node:fs";

/**
 * 기록에 남기는 칸. InstructionsLoaded의 지침 파일과 종류, 도구 훅의 도구 이름과 호출의 식별자, 하위 에이전트 여부다.
 */
const FIELDS = [
  "hook_event_name",
  "file_path",
  "memory_type",
  "load_reason",
  "tool_name",
  "tool_use_id",
  "agent_id",
  "agent_type",
] as const;

/**
 * 도구의 입력에서 남기는 칸. 대상을 가리키는 경로·패턴·주소와, 백그라운드로 돌리거나 샌드박스를 끄려 했는지다. 명령의
 * 글과 쓰려는 내용은 남기지 않는다. 기록에는 `input_` 앞붙이를 붙여 둔다.
 */
const INPUT_FIELDS = [
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "glob",
  "url",
  "run_in_background",
  "dangerouslyDisableSandbox",
] as const;

export type HookRecord = { readonly label: string } & Partial<
  Record<
    (typeof FIELDS)[number] | `input_${(typeof INPUT_FIELDS)[number]}` | "response_filenames",
    string
  >
>;

/** 찾기 도구(Glob, Grep)의 응답에서 남기는 찾은 파일의 수. 시험의 지어낸 경로만 나온다 */
const MAX_FILENAMES = 50;

/** 훅의 입력에서 정한 칸만 고른다. 글이나 참거짓이 아닌 값과 모르는 칸은 버린다. 참거짓은 글로 옮긴다. */
export function recordOf(input: unknown, label: string): HookRecord {
  const record: Record<string, string> = { label };
  if (typeof input === "object" && input !== null) {
    const source = input as Record<string, unknown>;
    for (const field of FIELDS) {
      const value = source[field];
      if (typeof value === "string") {
        record[field] = value;
      }
    }
    // 찾기 도구의 응답(PostToolUse)에서 찾은 파일의 경로만 JSON 글로 남긴다. 파일의 내용은 남기지 않는다.
    const response = source.tool_response;
    if (typeof response === "object" && response !== null) {
      const filenames = (response as Record<string, unknown>).filenames;
      if (Array.isArray(filenames) && filenames.every((f) => typeof f === "string")) {
        record.response_filenames = JSON.stringify(filenames.slice(0, MAX_FILENAMES));
      }
    }
    const toolInput = source.tool_input;
    if (typeof toolInput === "object" && toolInput !== null) {
      for (const field of INPUT_FIELDS) {
        const value = (toolInput as Record<string, unknown>)[field];
        if (typeof value === "string" || typeof value === "boolean") {
          record[`input_${field}`] = String(value);
        }
      }
    }
  }
  return record as HookRecord;
}

/** 기록 파일을 읽는다. 없으면 빈 목록, 읽지 못했으면 null이다. */
export async function readHookLog(path: string): Promise<HookRecord[] | null> {
  const { readFile } = await import("node:fs/promises");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as HookRecord);
}

if (import.meta.main) {
  const [log, label] = process.argv.slice(2);
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    text += chunk;
  });
  process.stdin.on("end", () => {
    if (log !== undefined && label !== undefined) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      appendFileSync(log, `${JSON.stringify(recordOf(parsed, label))}\n`, { mode: 0o600 });
    }
    process.exitCode = 0;
  });
}

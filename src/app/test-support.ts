// 앱 테스트의 도우미. 임시 AI_BUTLER_HOME에서 진입점을 실제 프로세스로 부른다. 네트워크를 쓰지 않는다. 이름과 글은 모두
// 지어낸 것이다.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

export type TempHome = { readonly home: string; readonly close: () => void };

export function tempHome(): TempHome {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "aib-app-")));
  mkdirSync(join(home, "workspaces"), { mode: 0o700 });
  return { home, close: () => rmSync(home, { recursive: true, force: true }) };
}

export type CliResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

/** 진입점을 그 홈으로 부른다. 사용자의 실제 홈을 가리키지 않게 AI_BUTLER_HOME을 언제나 넘긴다 */
export function cli(home: string, args: readonly string[]): CliResult {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, AI_BUTLER_HOME: home },
  });
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

/** `--json`으로 부르고 출력을 읽는다. 실패하면 던진다 */
export function cliJson<T>(home: string, args: readonly string[]): T {
  const result = cli(home, [...args, "--json"]);
  if (result.code !== 0) {
    throw new Error(`${args.join(" ")} 실패(${result.code}): ${result.stdout}${result.stderr}`);
  }
  return JSON.parse(result.stdout) as T;
}

export const EXECUTION = { agent: "claude", model: "claude-haiku-5-5", effort: "low" } as const;

/** 지어낸 설정 파일. 민지에게 샌드박스 명령을 부여하고, 부여하지 않은 읽기 항목 하나를 둔다 */
export function writeConfig(home: string, config?: unknown): string {
  const path = join(home, "roster.json");
  writeFileSync(
    path,
    JSON.stringify(
      config ?? {
        permits: [
          {
            name: "작업 폴더 안에서 명령 실행하기",
            description: "샌드박스 명령",
            content: { commands: "sandboxed" },
            approval: "none",
            outward: false,
          },
          { name: "자료 읽기", content: { read: ["/ex/data"] }, approval: "none" },
        ],
        teammates: [
          {
            name: "민지",
            role: "자료 정리",
            guidelines: ["표로 정리한다"],
            execution: EXECUTION,
            permits: ["작업 폴더 안에서 명령 실행하기"],
          },
        ],
      },
    ),
  );
  return path;
}

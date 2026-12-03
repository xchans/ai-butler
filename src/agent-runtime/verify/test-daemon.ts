// 시험용 진입점. 다른 모듈의 확인 명령(`src/app/verify-first-use.ts`)이 시험 전용 데몬을 쓰는 유일한 길이다. 공개
// 계약(index.ts)이 이것 하나만 내보낸다. `npm test`의 테스트는 부르지 않는다.
//
// 토큰은 확인 명령이 쓰는 자리(환경 변수나 `~/.config/ai-butler/verify.env`)에서 스스로 찾고, 데몬을 띄우는 호출에만
// 넣는다(verify/harness.ts). 돌려주는 환경(`env`)에는 토큰이 없고, 출력(`line`)은 토큰을 가린다. 확인 명령은 진입점의
// 프로세스를 이 환경으로 띄우므로 진입점의 `paseo` 호출과 AI_BUTLER_HOME은 이번 실행의 것만 가리킨다.
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSIGNMENT_LABEL, deleteAgent } from "../paseo/calls.ts";
import { describe } from "../paseo/connect.ts";
import { SESSION_TMP_ROOT, sessionTmpName } from "../paseo-driver.ts";
import type { Execution } from "../types.ts";
import { VERIFY_EFFORT, VERIFY_MODEL } from "../verify-paseo.ts";
import { VERIFY_TMP } from "./env.ts";
import { type Harness, openHarness } from "./harness.ts";
import { createOutput, defaultTokenFile, describeToken, findToken, tokenHowTo } from "./token.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type TestDaemonAgent = { readonly agentId: string; readonly status: string };

export type TestDaemon = {
  /** 토큰을 가린 출력 */
  readonly line: (text: string) => void;
  /** 시험 데몬의 주소 (`ws://…/ws`) */
  readonly url: string;
  /** 시험 홈을 가리키는 `paseo` 명령의 경로 */
  readonly paseoCommand: string;
  /** 진입점 프로세스에 줄 환경. 시험 홈, 시험 주소, 임시 AI_BUTLER_HOME을 가리키고 토큰이 없다 */
  readonly env: Readonly<Record<string, string>>;
  /** 임시 AI_BUTLER_HOME */
  readonly butlerHome: string;
  /** 이번 실행의 임시 폴더. 지어낸 폴더를 이 안에 둔다 */
  readonly root: string;
  /** 시험 팀원의 실행 설정 */
  readonly execution: Execution;
  /** 시험 데몬에 있는, 그 배정의 꼬리표가 달린 에이전트 */
  agentsOf(assignmentId: string): Promise<TestDaemonAgent[]>;
  /**
   * 이 시험이 만든 배정의 에이전트와 세션의 임시 폴더를 지운 뒤, 데몬을 내리고 토큰이 든 파일이 없는지 보고 임시 폴더를
   * 지운다. 모두 됐으면 true다
   */
  close(assignmentIds: readonly string[]): Promise<boolean>;
};

/** 시험 데몬을 띄운다. 토큰이 없거나 띄우지 못하면 까닭을 출력하고 종료 코드를 돌려준다 */
export async function openTestDaemon(
  write: (text: string) => void,
): Promise<
  { readonly ok: true; readonly daemon: TestDaemon } | { readonly ok: false; readonly code: number }
> {
  const output = createOutput(write);
  const line = output.line;
  const tokenFile = defaultTokenFile();
  const found = await findToken({
    env: process.env,
    file: tokenFile,
    repoRoot: REPO_ROOT,
    uid: process.getuid?.() ?? -1,
  });
  if (found.found) {
    output.hide(found.value);
  }
  line(`시험용 토큰: ${describeToken(found, tokenFile)}`);
  if (!found.found) {
    for (const text of tokenHowTo(tokenFile)) {
      line(text);
    }
    return { ok: false, code: 3 };
  }
  let h: Harness;
  try {
    h = await openHarness({
      tmp: VERIFY_TMP,
      runId: randomBytes(8).toString("hex"),
      token: found.value,
      line,
      prepare: async () => {},
    });
  } catch (error) {
    line(`시험 데몬을 띄우지 못했다: ${describe(error)}`);
    return { ok: false, code: 1 };
  }
  const agentsOf = async (assignmentId: string): Promise<TestDaemonAgent[]> => {
    const listed = await h.connection().client.agents.list({
      filter: { labels: { [ASSIGNMENT_LABEL]: assignmentId }, includeArchived: true },
      includeBackground: true,
    });
    return listed.entries.map((entry) => ({
      agentId: entry.agent.id,
      status: String((entry.agent as { status?: unknown }).status ?? "알 수 없음"),
    }));
  };
  const daemon: TestDaemon = {
    line,
    url: `ws://${h.listen}/ws`,
    paseoCommand: h.paseo,
    env: { ...h.cli.env },
    butlerHome: h.layout.butlerHome,
    root: h.layout.root,
    execution: { agent: "claude", model: VERIFY_MODEL, effort: VERIFY_EFFORT },
    agentsOf,
    close: async (assignmentIds) => {
      let ok = true;
      line("이 시험이 만든 세션 치우기:");
      for (const assignmentId of assignmentIds) {
        try {
          for (const agent of await agentsOf(assignmentId)) {
            const result = await deleteAgent(h.connection().client as never, h.cli, {
              url: daemon.url,
              agentId: agent.agentId,
            });
            line(
              `  ${assignmentId}의 에이전트 ${agent.agentId}: ${result.alreadyGone ? "이미 없음" : "지움"}`,
            );
          }
        } catch (error) {
          line(`  ${assignmentId}의 에이전트를 지우지 못했다: ${describe(error)}`);
          ok = false;
        }
        await rm(join(SESSION_TMP_ROOT, sessionTmpName(SESSION_TMP_ROOT, assignmentId)), {
          recursive: true,
          force: true,
        }).catch((error: unknown) => {
          line(`  ${assignmentId}의 세션 임시 폴더를 지우지 못했다: ${describe(error)}`);
          ok = false;
        });
      }
      const closed = await h.close({ keepDir: false });
      return ok && closed;
    },
  };
  return { ok: true, daemon };
}

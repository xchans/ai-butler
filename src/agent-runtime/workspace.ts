// 작업 폴더의 자리 검사. 작업 폴더는 실제 경로로 풀었을 때 `$AI_BUTLER_HOME/workspaces/` 바로 아래의 폴더여야 한다.
// 끝내지 않은 다른 세션이 쓰고 있는지는 보관을 보는 런타임이 따로 가린다(작업 9).
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { RuntimeError } from "./errors.ts";

/** 작업 폴더를 두는 자리. `AI_BUTLER_HOME` 바로 아래의 이 이름의 폴더다. */
export const WORKSPACES_DIR = "workspaces";

/** 작업 폴더가 정해진 자리에 있는지 견준다. 두 경로는 실제 경로로 푼 것이다. */
export function isWorkspacePlace(realWorkspace: string, realWorkspaces: string): boolean {
  return dirname(realWorkspace) === realWorkspaces && realWorkspace !== realWorkspaces;
}

function invalid(message: string, workspace: string): RuntimeError {
  return new RuntimeError("invalid_workspace", message, workspace);
}

/**
 * 작업 폴더를 검사하고 실제 경로를 돌려준다. 없거나, 폴더가 아니거나, 실제 경로로 풀었을 때
 * `$AI_BUTLER_HOME/workspaces/` 바로 아래가 아니면(그 밖을 가리키는 심볼릭 링크 포함) `invalid_workspace`다.
 * `workspaces` 자체가 심볼릭 링크여도 거부한다. 그 링크를 따라가면 정해진 자리가 다른 곳이 되기 때문이다.
 */
export function checkWorkspace(input: {
  readonly workspace: string;
  readonly butlerHome: string;
}): string {
  const { workspace } = input;
  if (typeof workspace !== "string" || !isAbsolute(workspace)) {
    throw invalid(`작업 폴더는 절대 경로여야 한다: ${String(workspace)}`, String(workspace));
  }
  let realHome: string;
  try {
    realHome = realpathSync.native(input.butlerHome);
  } catch {
    throw invalid(`AI_BUTLER_HOME이 없다: ${input.butlerHome}`, workspace);
  }
  // 실제 경로의 부모를 링크를 풀지 않은 이 경로와 견준다. `workspaces`가 심볼릭 링크이면 실제 경로의 부모는 링크가
  // 가리키는 곳이어서 이 경로와 같을 수 없다.
  const workspaces = join(realHome, WORKSPACES_DIR);
  let real: string;
  try {
    real = realpathSync.native(workspace);
  } catch {
    throw invalid(`작업 폴더가 없다: ${workspace}`, workspace);
  }
  if (!statSync(real).isDirectory()) {
    throw invalid(`작업 폴더가 폴더가 아니다: ${workspace}`, workspace);
  }
  if (!isWorkspacePlace(real, workspaces)) {
    throw invalid(`작업 폴더 ${workspace}가 ${workspaces}/ 바로 아래에 있지 않다`, workspace);
  }
  return real;
}

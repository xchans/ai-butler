// 작업 폴더의 자리 검사를 본다. 폴더는 임시 폴더에 지어낸다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RuntimeError } from "./errors.ts";
import { checkWorkspace, isWorkspacePlace } from "./workspace.ts";

function makeHome(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ai-butler-test-workspace-")));
  mkdirSync(join(root, "home", "workspaces", "task-a"), { recursive: true });
  mkdirSync(join(root, "outside"), { recursive: true });
  return root;
}

const isInvalid = (workspace: string) => (error: unknown) =>
  error instanceof RuntimeError && error.code === "invalid_workspace" && error.target === workspace;

test("AR1 작업 폴더가 AI_BUTLER_HOME/workspaces/ 바로 아래의 폴더이면 받고 실제 경로를 돌려준다", (t) => {
  const root = makeHome();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const workspace = join(home, "workspaces", "task-a");
  assert.equal(checkWorkspace({ workspace, butlerHome: home }), workspace);
  // AI_BUTLER_HOME을 심볼릭 링크로 줘도 실제 경로로 풀어 견준다.
  symlinkSync(home, join(root, "home-link"));
  assert.equal(
    checkWorkspace({
      workspace: join(root, "home-link", "workspaces", "task-a"),
      butlerHome: join(root, "home-link"),
    }),
    workspace,
  );
});

test("AR1 작업 폴더가 없거나, 바로 아래가 아니거나, 밖을 가리키는 심볼릭 링크이면 invalid_workspace다", (t) => {
  const root = makeHome();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const workspaces = join(home, "workspaces");
  mkdirSync(join(workspaces, "task-a", "nested"));
  writeFileSync(join(workspaces, "file-not-dir"), "ex");
  symlinkSync(join(root, "outside"), join(workspaces, "link-outside"));
  symlinkSync(join(home), join(workspaces, "link-to-home"));
  mkdirSync(join(home, "agent-runtime"));
  const cases: [string, string][] = [
    ["없음", join(workspaces, "missing")],
    ["두 단계 아래", join(workspaces, "task-a", "nested")],
    ["workspaces 자체", workspaces],
    ["AI_BUTLER_HOME의 다른 폴더", join(home, "agent-runtime")],
    ["AI_BUTLER_HOME 밖", join(root, "outside")],
    ["밖을 가리키는 링크", join(workspaces, "link-outside")],
    ["AI_BUTLER_HOME을 가리키는 링크", join(workspaces, "link-to-home")],
    ["폴더가 아님", join(workspaces, "file-not-dir")],
    ["상대 경로", "workspaces/task-a"],
    ["..로 빠져나감", join(workspaces, "..", "agent-runtime")],
  ];
  for (const [name, workspace] of cases) {
    assert.throws(
      () => checkWorkspace({ workspace, butlerHome: home }),
      isInvalid(workspace),
      name,
    );
  }
});

test("AR1 workspaces 폴더가 다른 곳을 가리키는 심볼릭 링크이면 그 아래의 폴더도 invalid_workspace다", (t) => {
  const root = makeHome();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home2");
  mkdirSync(home);
  mkdirSync(join(root, "outside", "task-b"));
  symlinkSync(join(root, "outside"), join(home, "workspaces"));
  const workspace = join(home, "workspaces", "task-b");
  assert.throws(() => checkWorkspace({ workspace, butlerHome: home }), isInvalid(workspace));
});

test("AR1 작업 폴더의 자리 견주기는 순수 함수다", () => {
  assert.equal(isWorkspacePlace("/ex/home/workspaces/a", "/ex/home/workspaces"), true);
  assert.equal(isWorkspacePlace("/ex/home/workspaces/a/b", "/ex/home/workspaces"), false);
  assert.equal(isWorkspacePlace("/ex/home/workspaces", "/ex/home/workspaces"), false);
  assert.equal(isWorkspacePlace("/ex/home/workspaces-x/a", "/ex/home/workspaces"), false);
  assert.equal(isWorkspacePlace("/ex/home/a", "/ex/home/workspaces"), false);
});

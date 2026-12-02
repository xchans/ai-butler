// 런타임 테스트가 함께 쓰는 도우미. 공개 계약(`index.ts`)과 Node 내장 모듈만 쓴다. 값은 모두 지어낸 것이다.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Execution, Scope, StartInput } from "./index.ts";

/** 임시 `AI_BUTLER_HOME`. 실제 경로로 푼 것이다. `cleanup`으로 치운다. */
export type TestHome = { readonly home: string; readonly cleanup: () => void };

export function makeHome(): TestHome {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "ai-butler-test-runtime-")));
  mkdirSync(join(home, "workspaces"), { mode: 0o700 });
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

/** `AI_BUTLER_HOME/workspaces/` 바로 아래에 작업 폴더를 만들고 실제 경로를 돌려준다. */
export function makeWorkspace(home: string, name: string): string {
  const path = join(home, "workspaces", name);
  mkdirSync(path, { mode: 0o700 });
  return path;
}

/** 손으로 움직이는 시계. 부를 때마다 같은 시각을 돌려주고 `advance`로만 간다. */
export function manualClock(start = "2026-12-01T00:00:00.000Z") {
  let at = Date.parse(start);
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
    iso: () => new Date(at).toISOString(),
  };
}

/** 차례대로 `<앞>-1`, `<앞>-2`를 내는 식별자 생성기. */
export function sequentialIds(prefix = "id"): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `${prefix}-${count}`;
  };
}

export const EMPTY_SCOPE: Scope = {
  read: [],
  write: [],
  commands: "none",
  network: "none",
  tools: [],
};

export const EXECUTION: Execution = {
  agent: "claude",
  model: "claude-haiku-5-5",
  effort: "low",
};

/** 지어낸 `start`의 입력. 바꿀 것만 넘긴다. */
export function startInput(
  assignmentId: string,
  workspace: string,
  change: Partial<StartInput> = {},
): StartInput {
  return {
    assignmentId,
    teammate: { id: "tm-ex-1", name: "지어낸 팀원", instructions: "지어낸 지침" },
    instruction: { id: `${assignmentId}-in-1`, text: "지어낸 처음 지시" },
    workspace,
    scope: EMPTY_SCOPE,
    execution: EXECUTION,
    ...change,
  };
}

/** 보관 파일의 경로 */
export function storePath(home: string): string {
  return join(home, "agent-runtime", "runtime.sqlite");
}

function dumpDb(path: string): unknown {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') ORDER BY name",
      )
      .all() as { name: string; sql: string | null }[];
    const rows = Object.fromEntries(
      tables
        .filter((table) => table.sql?.startsWith("CREATE TABLE"))
        .map((table) => [
          table.name,
          db.prepare(`SELECT * FROM "${table.name}" ORDER BY rowid`).all(),
        ]),
    );
    const version = db.prepare("PRAGMA user_version").get();
    return { version, tables, rows };
  } finally {
    db.close();
  }
}

function dumpTree(root: string): [string, string | null][] {
  const out: [string, string | null][] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(root, path);
      if (entry.isDirectory()) {
        out.push([`${name}/`, null]);
        walk(path);
      } else if (!entry.name.startsWith("runtime.sqlite")) {
        out.push([name, readFileSync(path, "utf8")]);
      }
    }
  };
  walk(root);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** 보관 파일만의 모습(스키마와 모든 줄). 제출함의 파일은 넣지 않는다. */
export function dbSnapshot(home: string): string {
  return JSON.stringify(dumpDb(storePath(home)));
}

/**
 * 보관한 것의 모습. 보관 파일의 스키마와 모든 줄, `agent-runtime` 폴더 아래의 파일 이름과 내용(보관 파일 제외)이다.
 * 거부 뒤 보관한 것이 부르기 전과 같은지 견줄 때 쓴다.
 */
export function snapshot(home: string): string {
  return JSON.stringify({
    db: dumpDb(storePath(home)),
    tree: dumpTree(join(home, "agent-runtime")),
  });
}

/**
 * 끝난 턴인데 내놓을 수 있는 시각(`ready_at`)이 빈 질문·결과. 보관이 언제나 지키는 것이므로 늘 비어야 한다. 끝난 턴은
 * 세션의 턴보다 앞 턴이거나, 세션의 턴이면서 세션이 실행 중이 아닌 것이다.
 */
export function unreadyFinals(
  home: string,
): { assignmentId: string; turn: number; kind: string }[] {
  const db = new DatabaseSync(storePath(home), { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT e.assignment_id AS assignmentId, e.turn AS turn, e.kind AS kind
         FROM entries e JOIN sessions s ON s.assignment_id = e.assignment_id
         WHERE e.type = 'report' AND e.kind != 'progress' AND e.ready_at IS NULL
           AND (e.turn < s.turn OR (e.turn = s.turn AND s.status != 'running'))`,
      )
      .all()
      .map((row) => ({
        assignmentId: String(row.assignmentId),
        turn: Number(row.turn),
        kind: String(row.kind),
      }));
  } finally {
    db.close();
  }
}

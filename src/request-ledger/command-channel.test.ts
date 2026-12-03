// 사용자의 창구 `command`(첫 실행 조각 B)를 확인한다. 진입점의 명령을 사용자가 직접 부른 쓰기다.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openLedger } from "./index.ts";
import { MIGRATIONS } from "./migrations.ts";
import { copyToOldSchema, makeTempDir } from "./test-support.ts";
import type { Actor } from "./types.ts";

const viaCommand: Actor = { kind: "user", via: "command" };

test("원장이 사용자의 창구 command를 받고 변경 이력과 방향 변경에 그 창구를 남긴다", (t) => {
  const ledger = openLedger({ path: join(makeTempDir(t), "ledger.sqlite") });
  t.after(() => ledger.close());
  const { id: requestId } = ledger.createRequest(viaCommand, {
    stated: { title: "명령으로 맡긴 일" },
  });
  ledger.addDirection(viaCommand, { requestId, content: "명령으로 준 방향" });

  const actors = ledger.changesSince(0).map((change) => change.actor);
  assert.deepEqual(actors, [viaCommand, viaCommand]);
  assert.deepEqual(
    ledger.getRequest(requestId).directions.map((direction) => direction.via),
    ["command"],
  );
});

test("앞 버전의 원장 파일을 열면 방향 변경을 그대로 옮기고 command 창구를 받는다", (t) => {
  const dir = makeTempDir(t);
  const current = join(dir, "current.sqlite");
  const old = join(dir, "old.sqlite");
  const made = openLedger({ path: current });
  const { id: requestId } = made.createRequest(
    { kind: "user", via: "web" },
    { stated: { title: "앞 버전" } },
  );
  made.addDirection({ kind: "user", via: "skill" }, { requestId, content: "앞 버전의 방향" });
  made.close();
  copyToOldSchema(current, old, MIGRATIONS.length - 1);

  const ledger = openLedger({ path: old });
  t.after(() => ledger.close());
  ledger.addDirection(viaCommand, { requestId, content: "새 창구의 방향" });
  assert.deepEqual(
    ledger.getRequest(requestId).directions.map((direction) => [direction.via, direction.content]),
    [
      ["skill", "앞 버전의 방향"],
      ["command", "새 창구의 방향"],
    ],
  );
  const raw = new DatabaseSync(old, { readOnly: true });
  t.after(() => raw.close());
  assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, MIGRATIONS.length);
  assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(
    raw
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_old'")
      .all()
      .map((row) => row.name),
    [],
  );
});

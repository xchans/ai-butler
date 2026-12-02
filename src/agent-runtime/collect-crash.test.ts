// 작업 11 가운데, 보고를 보관에 옮긴 뒤 제출함의 파일을 치우기 전의 자리를 본다. 그 자리에서 멈추게 하는 주입 지점은
// 공개 계약이 아니어서(runtime.ts의 openRuntimeWith) 이 파일만 런타임 안쪽을 가져온다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { type Collected, fakeDriver, openRuntime } from "./index.ts";
import { openRuntimeWith } from "./runtime.ts";
import {
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  startInput,
  storePath,
} from "./runtime-test-support.ts";

const reportFiles = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("report-"));
const contentsOf = (items: readonly Collected[]) =>
  items.map((item) => ("content" in item ? item.content : null));

test("AR7 보고를 보관에 옮긴 뒤 제출함의 파일을 치우기 전에 죽은 것처럼 만들고 다시 열면, 그 보고가 한 번만 같은 식별자로 나온다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const newId = sequentialIds("entry");
  let crash = false;
  // 죽는 자리에서 따로 연 읽기 전용 연결로 본 보관의 줄. 보관에 옮긴 것(커밋)이 죽기 전에 끝났는지를 이것으로 본다.
  let atCrash: { id: string; content: string }[] = [];
  const options = { driver, home, clock: clock.now, newId };
  const dying = openRuntimeWith(options, {
    afterIngest: () => {
      if (crash) {
        const db = new DatabaseSync(storePath(home), { readOnly: true });
        try {
          atCrash = db
            .prepare("SELECT id, content FROM entries ORDER BY rowid")
            .all() as typeof atCrash;
        } finally {
          db.close();
        }
        throw new Error("지어낸 죽음: 보관에 옮긴 뒤 파일을 치우기 전");
      }
    },
  });
  await dying.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  const inbox = driver.launches[0]?.inbox ?? "";
  await driver.report("as-ex-1", { kind: "progress", content: "진행" });
  await driver.report("as-ex-1", { kind: "result", content: "결과" });
  driver.finishMain("as-ex-1");
  crash = true;
  await assert.rejects(dying.collect(), /지어낸 죽음/);
  // 멈춘 자리: 보관에는 옮겼고(다른 연결에서 보인다) 파일은 그대로다.
  assert.deepEqual(
    atCrash.map((row) => row.content),
    ["진행", "결과"],
  );
  assert.equal(reportFiles(inbox).length, 2);
  await dying.close();

  const reopened = openRuntime(options);
  t.after(() => reopened.close());
  const items = await reopened.collect();
  assert.deepEqual(contentsOf(items), ["진행", "결과"]);
  assert.deepEqual(
    items.map((item) => item.id),
    atCrash.map((row) => row.id),
  );
  assert.deepEqual(reportFiles(inbox), []);
  assert.deepEqual(await reopened.collect(), items);
});

test("런타임은 보관에 옮긴 파일만 치운다: 옮긴 뒤 치우기 전에 들어온 보고는 남았다가 다음에 나온다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  let arrive = true;
  const runtime = openRuntimeWith(
    { driver, home, newId: sequentialIds("entry") },
    {
      afterIngest: async () => {
        if (arrive) {
          arrive = false;
          await driver.report("as-ex-1", { kind: "progress", content: "옮긴 뒤에 온 진행" });
        }
      },
    },
  );
  t.after(() => runtime.close());
  await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  const inbox = driver.launches[0]?.inbox ?? "";
  await driver.report("as-ex-1", { kind: "progress", content: "먼저 온 진행" });
  assert.deepEqual(contentsOf(await runtime.collect()), ["먼저 온 진행"]);
  assert.equal(reportFiles(inbox).length, 1);
  assert.deepEqual(contentsOf(await runtime.collect()), ["먼저 온 진행", "옮긴 뒤에 온 진행"]);
  assert.deepEqual(reportFiles(inbox), []);
});

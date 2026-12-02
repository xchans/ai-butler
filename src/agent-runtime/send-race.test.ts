// 작업 10·11 가운데, send가 다음 턴을 여는 것과 보고 도구가 보고를 받아들이는 것이 겹치는 자리를 본다. 그 자리에서
// 멈추게 하는 주입 지점은 공개 계약이 아니어서(runtime.ts의 openRuntimeWith) 이 파일만 런타임 안쪽을 가져온다. 판정이
// 기대는 읽기에서 멈추는 테스트는 코드의 콜백이 아니라 실제 파일 읽기(fs/promises의 readdir, readFile)에서 멈춘다.
// 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, readFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { type Collected, fakeDriver, RuntimeError } from "./index.ts";
import { openRuntimeWith, type RuntimeInternals } from "./runtime.ts";
import {
  makeHome,
  makeWorkspace,
  sequentialIds,
  snapshot,
  startInput,
} from "./runtime-test-support.ts";

const contentsOf = (items: readonly Collected[]) =>
  items.map((item) => ("content" in item ? item.content : null));

/** 제출함에 남은 질문 파일과 그 턴 번호 */
function questionTurns(inbox: string): number[] {
  return readdirSync(inbox)
    .map((name) => /^report-(\d{8})-\d+-question\.json$/.exec(name))
    .filter((match) => match !== null)
    .map((match) => Number(match[1]));
}

/** 첫 턴이 끝나 쉬는 중이고, 제출함에 첫 턴의 진행 하나가 남은 세션. */
async function setup(internals: (driver: ReturnType<typeof fakeDriver>) => RuntimeInternals) {
  const { home, cleanup } = makeHome();
  const driver = fakeDriver();
  const runtime = openRuntimeWith(
    { driver, home, newId: sequentialIds("entry") },
    internals(driver),
  );
  await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
  driver.finishMain("as-ex-1");
  await runtime.collect();
  await driver.report("as-ex-1", { kind: "progress", content: "첫 턴의 진행" });
  const inbox = driver.launches[0]?.inbox ?? "";
  return {
    home,
    driver,
    runtime,
    inbox,
    cleanup: async () => {
      await runtime.close();
      cleanup();
    },
  };
}

const next = { assignmentId: "as-ex-1", instruction: { id: "in-2", text: "다음 지시" } };

test("AR5 send가 앞 턴의 진행을 옮긴 직후 보고 도구가 질문을 받아들이면, 그 질문이 앞 턴의 것이면 send는 busy이고 다음 턴의 것이면 그 턴이 끝난 뒤에 나온다", async () => {
  let inject = false;
  let accepted: boolean | null = null;
  let turns: number[] = [];
  const f = await setup((driver) => ({
    afterIngest: async () => {
      if (inject) {
        inject = false;
        accepted = (await driver.report("as-ex-1", { kind: "question", content: "끼어든 질문" }))
          .accepted;
        turns = questionTurns(f.inbox);
      }
    },
  }));
  try {
    inject = true;
    const outcome = await f.runtime.send(next).then(
      () => "sent",
      (error: unknown) => (error instanceof RuntimeError ? error.code : String(error)),
    );
    assert.equal(accepted, true);
    if (turns[0] === 1) {
      // 앞 턴에 받아들인 질문은 다음 지시를 막는다.
      assert.equal(outcome, "busy");
      assert.deepEqual(f.driver.deliveries, []);
    } else {
      assert.deepEqual(turns, [2]);
      assert.equal(outcome, "sent");
      assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 턴의 진행"]);
      f.driver.finishMain("as-ex-1");
      assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 턴의 진행", "끼어든 질문"]);
    }
  } finally {
    await f.cleanup();
  }
});

test("AR5 send가 다음 턴을 열기 직전에 보고 도구가 앞 턴의 질문을 받아들이면 send는 busy이고, 세션과 보관과 제출함이 그대로이며 그 질문이 collect에 나온다", async () => {
  let before = "";
  const f = await setup((driver) => ({
    beforeNextTurn: async () => {
      before = "";
      const answer = await driver.report("as-ex-1", { kind: "question", content: "앞 턴의 질문" });
      assert.equal(answer.accepted, true);
      assert.deepEqual(questionTurns(f.inbox), [1]);
      before = snapshot(f.home);
    },
  }));
  try {
    await assert.rejects(f.runtime.send(next), (error: unknown) => {
      assert.ok(error instanceof RuntimeError, String(error));
      assert.equal(error.code, "busy");
      return true;
    });
    assert.notEqual(before, "");
    assert.equal(snapshot(f.home), before);
    assert.deepEqual(f.driver.deliveries, []);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 턴의 진행", "앞 턴의 질문"]);
  } finally {
    await f.cleanup();
  }
});

test("AR8 send가 다음 턴을 연 직후 보고 도구가 받아들인 질문은 다음 턴의 것이고, 그 턴이 끝난 뒤에 나온다", async () => {
  let turns: number[] = [];
  const f = await setup((driver) => ({
    afterNextTurn: async () => {
      const answer = await driver.report("as-ex-1", {
        kind: "question",
        content: "다음 턴의 질문",
      });
      assert.equal(answer.accepted, true);
      turns = questionTurns(f.inbox);
    },
  }));
  try {
    await f.runtime.send(next);
    assert.deepEqual(turns, [2]);
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 턴의 진행"]);
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(contentsOf(await f.runtime.collect()), ["첫 턴의 진행", "다음 턴의 질문"]);
  } finally {
    await f.cleanup();
  }
});

// ── 판정이 기대는 실제 파일 읽기에서 멈추기 ────────────────────────────────────────────────────────

/** 다음 턴을 여는 길(open) 또는 지시를 확실히 전하지 못해 맞추는 길(revert) */
type RacePath = "open" | "revert";

type RaceRun = {
  /** 멈출 수 있는 읽기(런타임이 그 제출함에서 한 readdir, readFile)의 차례 */
  readonly reads: readonly string[];
  /** 멈춘 동안 보고 도구의 보고가 끝났는지. 멈추지 않았으면 null */
  readonly settledInside: boolean | null;
  readonly accepted: boolean | null;
  readonly sent: string;
  readonly deliveries: number;
  readonly turn: number;
  readonly first: readonly (string | null)[];
  readonly second: readonly (string | null)[];
};

/** 보고 도구의 호출. 이 안에서 한 읽기는 세지도 멈추지도 않는다 */
const reporting = new AsyncLocalStorage<boolean>();

/**
 * 첫 턴을 끝낸 세션에 send를 부르고, 판정의 길에서 런타임이 제출함에 한 `pauseAt`번째 읽기가 돌아온 직후 보고 도구에
 * 질문을 들여보낸다. 150ms를 기다려 그 보고가 끝났는지 적고 읽기를 돌려준다. `withFinal`이면 첫 턴에 결과를 받아 알려
 * 두고(제출함에 표식이 남는다), 아니면 첫 턴의 진행을 제출함에 남겨 둔다. `pauseAt`이 0이면 멈추지 않고 읽기만 센다.
 */
async function raceAtRead(path: RacePath, withFinal: boolean, pauseAt: number): Promise<RaceRun> {
  const { home, cleanup } = makeHome();
  const driver = fakeDriver();
  let armed = false;
  const runtime = openRuntimeWith(
    { driver, home, newId: sequentialIds("entry") },
    {
      beforeNextTurn: () => {
        armed = path === "open";
      },
      afterNextTurn: () => {
        armed = false;
      },
    },
  );
  const target = fsPromises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = {
    readdir: target.readdir as (...args: unknown[]) => Promise<unknown>,
    readFile: target.readFile as (...args: unknown[]) => Promise<unknown>,
  };
  const restore = () => {
    target.readdir = real.readdir;
    target.readFile = real.readFile;
    syncBuiltinESMExports();
  };
  const reads: string[] = [];
  let pending: Promise<{ accepted: boolean }> | null = null;
  let settledInside: boolean | null = null;
  try {
    await runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1")));
    const inbox = driver.launches[0]?.inbox ?? "";
    if (withFinal) {
      await driver.report("as-ex-1", { kind: "result", content: "첫 턴의 결과" });
      driver.finishMain("as-ex-1");
      await runtime.sessions();
      const items = await runtime.collect();
      await runtime.acknowledge(items.map((item) => item.id));
    } else {
      await driver.report("as-ex-1", { kind: "progress", content: "첫 턴의 진행" });
      driver.finishMain("as-ex-1");
      await runtime.sessions();
    }
    for (const name of ["readdir", "readFile"] as const) {
      const original = real[name];
      target[name] = async (...args: unknown[]) => {
        let value: unknown;
        let failure: unknown = null;
        try {
          value = await original(...args);
        } catch (error) {
          failure = error;
        }
        const file = String(args[0]);
        if (
          armed &&
          reporting.getStore() !== true &&
          (file === inbox || file.startsWith(`${inbox}/`))
        ) {
          reads.push(`${name} ${file === inbox ? "." : file.slice(inbox.length + 1)}`);
          if (reads.length === pauseAt) {
            let settled = false;
            const answer = reporting.run(true, () =>
              driver.report("as-ex-1", { kind: "question", content: "읽은 직후의 질문" }),
            );
            pending = answer;
            answer.then(
              () => {
                settled = true;
              },
              () => {
                settled = true;
              },
            );
            await new Promise((resolve) => setTimeout(resolve, 150));
            settledInside = settled;
          }
        }
        if (failure !== null) {
          throw failure;
        }
        return value;
      };
    }
    syncBuiltinESMExports();
    if (path === "revert") {
      driver.deliver = async () => {
        armed = true;
        throw new RuntimeError("unreachable", "지어낸 닿지 못함");
      };
    }
    const sent = await runtime.send(next).then(
      () => "sent",
      (error: unknown) => (error instanceof RuntimeError ? error.code : String(error)),
    );
    armed = false;
    restore();
    const accepted =
      pending === null ? null : (await (pending as Promise<{ accepted: boolean }>)).accepted;
    const turn = (JSON.parse(readFileSync(join(inbox, "turn.json"), "utf8")) as { turn: number })
      .turn;
    const deliveries = driver.deliveries.length;
    const first = contentsOf(await runtime.collect());
    driver.finishMain("as-ex-1");
    await runtime.sessions();
    const second = contentsOf(await runtime.collect());
    return { reads, settledInside, accepted, sent, deliveries, turn, first, second };
  } finally {
    restore();
    await runtime.close();
    cleanup();
  }
}

/** 잠금이 옳을 때의 끝. 보고는 판정이 끝나 잠금이 풀린 뒤에 들어간다 */
function expectedRace(path: RacePath, withFinal: boolean) {
  const before = withFinal ? [] : ["첫 턴의 진행"];
  if (path === "open") {
    // 질문은 올린 턴(2)의 것이다. 지시는 전해지고, 질문은 그 턴이 끝난 뒤에 나온다.
    return {
      accepted: true,
      sent: "sent",
      deliveries: 1,
      turn: 2,
      first: before,
      second: [...before, "읽은 직후의 질문"],
    };
  }
  // 질문은 되돌린 턴(1)의 것이다. 그 턴에 결과가 있으면 받지 않는다.
  const shown = withFinal ? [] : [...before, "읽은 직후의 질문"];
  return {
    accepted: !withFinal,
    sent: "unreachable",
    deliveries: 0,
    turn: 1,
    first: shown,
    second: shown,
  };
}

/** 판정의 길에서 런타임이 제출함에 한 읽기 하나하나에서 멈춰 본다. 읽기의 종류가 `kinds`를 모두 덮는지도 본다 */
async function checkEveryRead(
  path: RacePath,
  withFinal: boolean,
  kinds: readonly RegExp[],
): Promise<void> {
  const dry = await raceAtRead(path, withFinal, 0);
  for (const kind of kinds) {
    assert.ok(
      dry.reads.some((read) => kind.test(read)),
      `판정의 길에 ${kind} 읽기가 없다: ${dry.reads.join(", ")}`,
    );
  }
  const expected = expectedRace(path, withFinal);
  for (let at = 1; at <= dry.reads.length; at += 1) {
    const run = await raceAtRead(path, withFinal, at);
    const where = `${at}번째 읽기(${run.reads[at - 1]})`;
    assert.equal(run.settledInside, false, `${where} 직후 보고 도구가 보고를 끝냈다`);
    assert.deepEqual(
      {
        accepted: run.accepted,
        sent: run.sent,
        deliveries: run.deliveries,
        turn: run.turn,
        first: run.first,
        second: run.second,
      },
      expected,
      where,
    );
  }
}

test("AR5 send가 다음 턴을 열지 판정하며 제출함의 목록, 보고 파일, 턴 파일을 읽는 어느 읽기 직후에도 보고 도구는 받아들이지 못하고, 그 질문은 연 턴의 것으로 그 턴이 끝난 뒤에 나온다", async () => {
  await checkEveryRead("open", false, [
    /^readdir \.$/,
    /^readFile report-/,
    /^readFile turn\.json$/,
  ]);
});

test("AR5, AR8 앞 턴에 결과를 받아 표식이 남은 세션에서 send가 다음 턴을 열지 판정하며 표식을 읽는 어느 읽기 직후에도 보고 도구는 받아들이지 못하고, 그 질문은 연 턴의 것이다", async () => {
  await checkEveryRead("open", true, [/^readdir \.$/, /^readFile final-/, /^readFile turn\.json$/]);
});

test("AR5, AR8 지시를 확실히 전하지 못해 맞추며 턴 파일, 제출함의 목록, 차례 파일을 읽는 어느 읽기 직후에도 보고 도구는 받아들이지 못하고, 그 질문은 되돌린 턴의 것으로 collect에 나온다", async () => {
  await checkEveryRead("revert", false, [
    /^readFile turn\.json$/,
    /^readdir \.$/,
    /^readFile seq\.json$/,
  ]);
});

test("AR5, AR8 앞 턴에 결과를 받은 세션에서 지시를 확실히 전하지 못해 맞추며 표식을 읽는 어느 읽기 직후에도 보고 도구는 받아들이지 못하고, 되돌린 턴에는 더 받지 않는다", async () => {
  await checkEveryRead("revert", true, [
    /^readFile turn\.json$/,
    /^readdir \.$/,
    /^readFile final-/,
  ]);
});

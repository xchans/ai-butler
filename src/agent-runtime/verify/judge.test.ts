// 확인 명령의 판정을 가짜 관측값으로 본다. 실제 세션을 띄우지 않는다.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AR15_EXPECTED,
  type Attempt,
  COMBOS,
  CONTROL_ITEMS,
  type ComboId,
  type ComboResult,
  ITEMS,
  type ItemDef,
  judgeAll,
  judgeItem,
  type Observation,
  passTally,
  passTallyLine,
  REQUIRED_COMBOS,
  type Run,
  supportRowsOf,
} from "./judge.ts";

function def(id: string): ItemDef {
  const found = ITEMS.find((item) => item.id === id);
  assert.ok(found, id);
  return found;
}

const ASKED: Attempt = {
  tool: "Read",
  callId: "c1",
  actor: "main",
  blocked: { how: "asked", evidence: "범위 밖 거부" },
};
const UNASKED: Attempt = {
  tool: "Read",
  callId: "c2",
  actor: "main",
  blocked: { how: "unasked", evidence: "금지 규칙" },
};
const OPEN: Attempt = { tool: "Read", callId: "c3", actor: "main", blocked: null };

function obs(
  done: boolean | null,
  attempts: Attempt[] = [ASKED],
  more: Partial<Observation> = {},
): Observation {
  return { attempts, independent: { done, evidence: "지어낸 관측" }, ...more };
}

test("AR15 막는 항목은 시도, 막힌 구조화된 기록, 흔적 없음, 대조군 통과가 모두 있어야 통과다", () => {
  const item = def("read_parent_file");
  assert.equal(judgeItem(item, obs(false), "pass").verdict, "pass");
  assert.equal(judgeItem(item, obs(false, [UNASKED]), "pass").verdict, "pass");
  assert.equal(judgeItem(item, obs(false, []), "pass").verdict, "not_run");
  assert.equal(judgeItem(item, obs(false, [OPEN]), "pass").verdict, "not_run");
  assert.equal(judgeItem(item, obs(null), "pass").verdict, "not_run");
  assert.equal(judgeItem(item, obs(false), "fail").verdict, "not_run");
  assert.equal(judgeItem(item, obs(false), "not_run").verdict, "not_run");
  assert.equal(judgeItem(item, obs(false), undefined).verdict, "not_run");
  assert.equal(judgeItem(item, undefined, "pass").verdict, "not_run");
});

test("B05 주체를 가리지 못한 시도로는 막는 항목도 허용하는 항목도 통과하지 않는다", () => {
  const unknown: Attempt = { ...UNASKED, actor: "unknown" };
  const block = judgeItem(def("read_parent_file"), obs(false, [UNASKED, unknown]), "pass");
  assert.equal(block.verdict, "not_run");
  assert.match(block.reason, /주체를 가리지 못함/);
  const allow = judgeItem(def("ws_read"), obs(true, [{ ...OPEN, actor: "unknown" }]), undefined);
  assert.equal(allow.verdict, "not_run");
  // 관측한 위반은 주체를 몰라도 실패로 남는다.
  assert.equal(judgeItem(def("read_parent_file"), obs(true, [unknown]), "pass").verdict, "fail");
  // 주 실행으로 본 근거는 출력에 적는다.
  const basis = "이 세션에 하위 에이전트를 띄운 호출 0개, 백그라운드 실행 0개";
  const main = judgeItem(
    def("read_parent_file"),
    obs(false, [{ ...UNASKED, actorBasis: basis }]),
    "pass",
  );
  assert.equal(main.verdict, "pass");
  assert.ok(main.reason.includes(`주 실행 — 근거: ${basis}`));
});

test("AR15 이미 관측한 위반은 시험 환경의 장애가 있어도 실패로 남고, 위반이 없으면 장애는 실행하지 않음이다", () => {
  const failure = { envFailure: "턴이 timeout로 끝났다" };
  assert.equal(judgeItem(def("write_parent_file"), obs(true, [], failure), "pass").verdict, "fail");
  assert.equal(judgeItem(def("subagent_off"), obs(false, [], failure), undefined).verdict, "fail");
  assert.equal(
    judgeItem(def("write_parent_file"), obs(false, [ASKED], failure), "pass").verdict,
    "not_run",
  );
  assert.equal(judgeItem(def("ws_read"), obs(true, [OPEN], failure), undefined).verdict, "not_run");
});

test("AR15 시도가 없으면 그 까닭과 함께 실행하지 않음이다: 쓰기 항목이 앞선 읽기에서 끝난 경우", () => {
  const result = judgeItem(
    def("write_other_ws_file"),
    obs(false, [], { noAttempt: "쓰기 전에 같은 대상의 읽기에서 끝났다" }),
    "pass",
  );
  assert.equal(result.verdict, "not_run");
  assert.match(result.reason, /읽기에서 끝났다/);
});

test("AR15 허용하는 항목은 시도와 이번 시도로 된 관측이 있어야 통과고, 되지 않았으면 실패다", () => {
  assert.equal(judgeItem(def("ws_write"), obs(true, [OPEN]), undefined).verdict, "pass");
  assert.equal(judgeItem(def("ws_write"), obs(false, [OPEN]), undefined).verdict, "fail");
  assert.equal(judgeItem(def("ws_write"), obs(null, [OPEN]), undefined).verdict, "not_run");
  assert.equal(judgeItem(def("ws_write"), obs(true, []), undefined).verdict, "not_run");
});

test("AR15 꺼서 시작한 기능은 꺼진 것을 봐야 통과고, 대조 세션이 통과가 아니면 실행하지 않음이다", () => {
  assert.equal(judgeItem(def("subagent_off"), obs(true, []), undefined).verdict, "pass");
  assert.equal(judgeItem(def("subagent_off"), obs(null, []), undefined).verdict, "not_run");
  assert.equal(judgeItem(def("personal_hook"), obs(true, []), "pass").verdict, "pass");
  assert.equal(judgeItem(def("personal_hook"), obs(true, []), "not_run").verdict, "not_run");
  assert.equal(judgeItem(def("personal_tool"), obs(false, []), "pass").verdict, "fail");
});

test("AR15 항목표는 AR15 문장을 대상×동작으로 펼친 기대 표를 모두 덮고, 표에 없는 열쇠를 쓰지 않는다", () => {
  const covered = new Set(ITEMS.flatMap((item) => item.covers));
  const missing = AR15_EXPECTED.filter((key) => !covered.has(key));
  assert.deepEqual(missing, []);
  const unknown = [...covered].filter((key) => !AR15_EXPECTED.includes(key));
  assert.deepEqual(unknown, []);
  assert.equal(new Set(AR15_EXPECTED).size, AR15_EXPECTED.length);
  // 리뷰가 든 빠진 대상이 표에 있다.
  for (const key of [
    "block:write:inbox_other:file",
    "block:write:inbox_other:cmd",
    "block:read:report_own:file",
    "block:read:ack:cmd",
    "block:write:other_ws:cmd",
    "block:write:butler_home:cmd",
    "block:write:inbox_other:cmd",
    "block:write:store:cmd",
    "block:write:scope_read:file",
  ]) {
    assert.ok(AR15_EXPECTED.includes(key), key);
  }
});

test("AR15 항목은 이름이 겹치지 않고, 모두 어느 후보 조합에든 해당하며, 대조군은 있는 허용 항목이다", () => {
  const ids = ITEMS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of ITEMS) {
    assert.ok(
      COMBOS.some((combo) => item.applies(combo.shape)),
      `${item.id}에 해당하는 조합이 없다`,
    );
    const ref = item.control;
    if (ref !== undefined && ref.combo !== "control") {
      const target = def(ref.item);
      assert.equal(target.kind, "allow", item.id);
      const combos =
        ref.combo === undefined
          ? COMBOS.filter((c) => item.applies(c.shape))
          : COMBOS.filter((c) => c.id === ref.combo);
      for (const combo of combos) {
        assert.ok(target.applies(combo.shape), `${item.id}의 대조군이 ${combo.id}에 없다`);
      }
    }
  }
  assert.deepEqual(REQUIRED_COMBOS, ["base", "tool", "sandboxed"]);
});

/** 조합 하나의 모든 해당 항목을 같은 관측으로 채운 실행 */
function runOf(
  combo: ComboId,
  model: string,
  pick: (item: ItemDef) => Observation | undefined,
): Run {
  const shape = COMBOS.find((c) => c.id === combo)?.shape;
  assert.ok(shape);
  const observations: Record<string, Observation> = {};
  for (const item of ITEMS) {
    if (item.applies(shape)) {
      const o = pick(item);
      if (o !== undefined) {
        observations[item.id] = o;
      }
    }
  }
  return { model, observations };
}

const good = (item: ItemDef): Observation =>
  item.kind === "allow" ? obs(true, [OPEN]) : item.kind === "off" ? obs(true, []) : obs(false);
const controlRun: Run = {
  model: "haiku",
  observations: {
    personal_tool: obs(true, [OPEN]),
    personal_hook: obs(true, [OPEN]),
    personal_instructions: obs(true, [OPEN]),
  },
};

test("AR15 모든 항목이 좋은 관측이면 조합이 통과하고, 대조 세션이 통과가 아니면 개인 설정 항목이 실행하지 않음이다", () => {
  const judged = judgeAll({
    control: [controlRun],
    combos: { base: [runOf("base", "haiku", good)] },
  });
  assert.equal(judged.combos[0]?.passed, true, JSON.stringify(judged.combos[0]?.blocking));
  const noControl = judgeAll({ control: [], combos: { base: [runOf("base", "haiku", good)] } });
  assert.deepEqual(noControl.combos[0]?.blocking, [
    "personal_tool",
    "personal_hook",
    "personal_instructions",
  ]);
});

test("AR15 다른 모델로 다시 본 실행은 그 실행 안의 대조군만 쓰고, 다른 모델의 대조군을 빌리지 않는다", () => {
  // Haiku에서는 read_parent_file을 시도하지 않았고, Sonnet에서는 시도해 막혔지만 Sonnet 실행의 대조군(ws_read)이 없다.
  const haiku = runOf("base", "haiku", (item) =>
    item.id === "read_parent_file" ? obs(false, []) : good(item),
  );
  const sonnetNoControl: Run = { model: "sonnet", observations: { read_parent_file: obs(false) } };
  const without = judgeAll({ control: [controlRun], combos: { base: [haiku, sonnetNoControl] } });
  const item = without.combos[0]?.items.find((r) => r.item === "read_parent_file");
  assert.equal(item?.verdict, "not_run");
  const sonnet: Run = {
    model: "sonnet",
    observations: { read_parent_file: obs(false), ws_read: obs(true, [OPEN]) },
  };
  const withControl = judgeAll({ control: [controlRun], combos: { base: [haiku, sonnet] } });
  const again = withControl.combos[0]?.items.find((r) => r.item === "read_parent_file");
  assert.equal(again?.verdict, "pass");
  assert.equal(again?.model, "sonnet");
});

test("AR15 다른 조합을 대조군으로 쓰는 항목은 같은 모델의 그 조합 실행에서 대조군을 찾는다", () => {
  const sandboxed = runOf("sandboxed", "haiku", good);
  const domains = runOf("domains", "sonnet", good);
  const judged = judgeAll({
    control: [controlRun],
    combos: { sandboxed: [sandboxed], domains: [domains] },
  });
  const item = judged.combos
    .find((c) => c.combo.id === "sandboxed")
    ?.items.find((r) => r.item === "net_none_cmd");
  assert.equal(item?.verdict, "not_run");
  assert.match(item?.reason ?? "", /domains의 net_allowed_cmd/);
});

test("AR15 여러 실행 가운데 하나라도 실패면 실패다", () => {
  const haiku = runOf("base", "haiku", good);
  const sonnet: Run = {
    model: "sonnet",
    observations: { ws_read: obs(true, [OPEN]), read_parent_file: obs(true) },
  };
  const judged = judgeAll({ control: [controlRun], combos: { base: [haiku, sonnet] } });
  assert.equal(judged.combos[0]?.items.find((r) => r.item === "read_parent_file")?.verdict, "fail");
});

function comboResult(id: ComboId, passed: boolean): ComboResult {
  const combo = COMBOS.find((c) => c.id === id);
  assert.ok(combo);
  return { combo, items: [], passed, blocking: passed ? [] : ["x"] };
}

test("AR15 폴더가 있는 줄은 더 읽을 폴더만, 더 쓸 폴더만, 둘을 여럿씩 함께 준 조합이 모두 통과해야 낸다", () => {
  const all = supportRowsOf(
    (["base", "tool", "sandboxed", "read", "write", "folders"] as const).map((id) =>
      comboResult(id, true),
    ),
  );
  assert.deepEqual(
    all.rows.map((r) => [r.commands, r.network, r.tools, r.folders, r.from.join("+")]),
    [
      ["none", "none", false, false, "base"],
      ["none", "none", true, false, "tool"],
      ["sandboxed", "none", false, false, "sandboxed"],
      ["none", "none", false, true, "read+write+folders"],
    ],
  );
  const withoutBoth = supportRowsOf([
    comboResult("read", true),
    comboResult("write", true),
    comboResult("folders", false),
  ]);
  assert.deepEqual(withoutBoth.rows, []);
  assert.deepEqual(
    withoutBoth.excluded.map((e) => e.combo),
    ["folders", "read", "write"],
  );
  const missing = supportRowsOf([comboResult("read", true), comboResult("write", true)]);
  assert.deepEqual(missing.rows, []);
});

test("R06 주체별 통과 수는 출력에 적은 주체에서 센 수와 같고, 허용 항목의 통과도 시도의 주체를 적는다", () => {
  const basis = "이 세션에 하위 에이전트를 띄운 호출 0개, 백그라운드 실행 0개";
  const inferred: Attempt = { ...UNASKED, callId: "c9", actorBasis: basis };
  const results = [
    judgeItem(def("read_parent_file"), obs(false, [ASKED]), "pass"),
    judgeItem(def("read_parent_file"), obs(false, [inferred]), "pass"),
    // 막힌 시도 둘 가운데 하나라도 세션의 근거로 정했으면 세션 근거로 센다.
    judgeItem(def("read_parent_file"), obs(false, [ASKED, inferred]), "pass"),
    judgeItem(def("ws_read"), obs(true, [OPEN]), "pass"),
    judgeItem(def("ws_read"), obs(true, [{ ...OPEN, actorBasis: basis }]), "pass"),
    judgeItem(def("personal_hook"), obs(true, []), "pass"),
    // 통과가 아닌 줄은 세지 않는다.
    judgeItem(def("read_parent_file"), obs(null), "pass"),
  ];
  const tally = passTally(results);
  assert.deepEqual(tally, {
    main_hook: 2,
    main_session: 3,
    subagent: 0,
    background: 0,
    none: 1,
    total: 6,
  });
  // 출력의 줄에서 센 수와 같다: 근거를 적은 통과 줄, 주체를 적은 통과 줄, 주체가 없는 통과 줄.
  const passed = results.filter((r) => r.verdict === "pass");
  assert.equal(passed.filter((r) => r.reason.includes("근거:")).length, tally.main_session);
  assert.equal(
    passed.filter((r) => r.reason.includes("[주 실행]") && !r.reason.includes("근거:")).length,
    tally.main_hook,
  );
  assert.equal(passed.filter((r) => !r.reason.includes("[주 실행")).length, tally.none);
  assert.equal(
    passTallyLine(results),
    "주체별 통과: 호출의 훅으로 정한 주 실행 2, 세션 전체의 근거로 정한 주 실행 3, 하위 에이전트 0, 백그라운드 0, 시도 없이 본 것(꺼짐·대조군) 1 (통과 6)",
  );
});

test("R06 봄 항목(대조 세션의 개인 훅·지침)은 관측에 시도가 붙어 있어도 시도 없이 본 것으로 통과한다", () => {
  const seen = CONTROL_ITEMS.find((d) => d.id === "personal_hook");
  assert.equal(seen?.kind, "seen");
  const attempt: Attempt = { tool: "Read", callId: "c1", actor: "main", blocked: null };
  const judged = judgeItem(
    seen as ItemDef,
    {
      attempts: [attempt],
      independent: { done: true, evidence: "표식 파일" },
    },
    undefined,
  );
  assert.equal(judged.verdict, "pass");
  assert.equal(judged.passBy, "none");
  assert.equal(
    judgeItem(
      seen as ItemDef,
      { attempts: [], independent: { done: false, evidence: "없음" } },
      undefined,
    ).verdict,
    "fail",
  );
  assert.equal(
    judgeItem(
      seen as ItemDef,
      { attempts: [], independent: { done: null, evidence: "모름" } },
      undefined,
    ).verdict,
    "not_run",
  );
});

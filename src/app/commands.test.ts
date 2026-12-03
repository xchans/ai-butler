// 첫 실행 조각 B3의 명령을 실제 프로세스로 본다. 임시 AI_BUTLER_HOME의 실제 원장과 명부를 쓰고, 조율이 필요한 곳은
// 가짜 구동기를 주입한 상시 실행(runLoop)을 한 바퀴씩 돌린다. 네트워크를 쓰지 않고 실제 세션을 띄우지 않는다.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fakeDriver } from "../agent-runtime/index.ts";
import { openLedger } from "../request-ledger/index.ts";
import { openRoster } from "../teammates/index.ts";
import { parseDelegationContent } from "./delegation-content.ts";
import { fixedJudge } from "./judge.ts";
import { runLoop } from "./run.ts";
import { writeStatus } from "./status.ts";
import { cli, cliJson, EXECUTION, tempHome, writeConfig } from "./test-support.ts";

type ImportJson = {
  created: { permits: string[]; teammates: string[] };
  updated: { permits: string[]; teammates: string[] };
  revoked: string[];
  untouched: { permits: string[]; teammates: string[] };
  affected: string[];
};

type DelegateJson = { requestId: string; taskId: string; delegationId: string };

type ListJson = {
  run: { running: boolean; lastLapAt: string | null; paseo: unknown };
  requests: {
    id: string;
    title: string;
    progress: string | null;
    tasks: { id: string; status: string }[];
    flags: { kind: string; reason?: string; openItemIds?: string[] }[];
  }[];
};

function rosterOf(home: string) {
  return openRoster({ path: join(home, "teammates.sqlite") });
}

function ledgerOf(home: string) {
  return openLedger({ path: join(home, "ledger.sqlite") });
}

test("B3 roster import: 설정 파일을 명부에 넣고 만든 것, 고친 것, 파일에 없어 건드리지 않은 것을 출력하며, 두 번 넣어도 같은 명부다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const config = writeConfig(home);
  const first = cliJson<ImportJson>(home, ["roster", "import", config]);
  assert.deepEqual(first.created, { permits: ["자료 읽기"], teammates: ["민지"] });
  assert.deepEqual(first.updated.permits, ["작업 폴더 안에서 명령 실행하기"], "설명을 고쳤다");
  const roster = rosterOf(home);
  const before = { permits: roster.listPermits(), teammates: roster.listTeammates() };
  roster.close();
  const second = cliJson<ImportJson>(home, ["roster", "import", config]);
  assert.deepEqual(second.created, { permits: [], teammates: [] });
  assert.deepEqual(second.updated, { permits: [], teammates: [] });
  const again = rosterOf(home);
  t.after(() => again.close());
  assert.deepEqual({ permits: again.listPermits(), teammates: again.listTeammates() }, before);
  const text = cli(home, ["roster", "import", config]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /파일에 없어 건드리지 않은 팀원: 없음/);
});

test("B3 roster import: 파일에서 뺀 부여는 거두고 지침을 파일과 같게 맞추며, 파일에 없는 허용 항목과 팀원은 건드리지 않고 알리고, 판본이 오른 항목을 부여받은 파일에 없는 팀원을 알린다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const roster = rosterOf(home);
  const sandbox = roster
    .listPermits()
    .find((item) => item.name === "작업 폴더 안에서 명령 실행하기");
  roster.addTeammate(
    { kind: "user", via: "command" },
    {
      name: "준호",
      role: "검토",
      execution: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
      permits: [sandbox?.id ?? ""],
    },
  );
  roster.close();
  const next = cliJson<ImportJson>(home, [
    "roster",
    "import",
    writeConfig(home, {
      permits: [
        {
          name: "작업 폴더 안에서 명령 실행하기",
          description: "샌드박스 명령",
          content: { commands: "sandboxed", read: ["/ex/shared"] },
          approval: "none",
          outward: false,
        },
      ],
      teammates: [
        {
          name: "민지",
          role: "자료 정리",
          guidelines: ["출처를 적는다"],
          execution: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
          permits: [],
        },
      ],
    }),
  ]);
  assert.deepEqual(next.revoked, ["민지 / 작업 폴더 안에서 명령 실행하기"]);
  assert.deepEqual(next.updated.teammates, ["민지"]);
  assert.deepEqual(next.untouched, { permits: ["자료 읽기"], teammates: ["준호"] });
  assert.deepEqual(next.affected, ["준호"]);
  const after = rosterOf(home);
  t.after(() => after.close());
  const minji = after.listTeammates().find((item) => item.name === "민지");
  assert.deepEqual(minji?.grants, []);
  assert.deepEqual(
    after.getTeammate(minji?.id ?? "")?.guidelines.map((item) => item.text),
    ["출처를 적는다"],
  );
});

test("B3 roster import: 모양이 틀린 파일은 아무것도 바꾸지 않고 거부하며 종료 코드가 0이 아니고 까닭을 한 줄로 적는다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const bad = [
    { permits: [{ name: "x", content: {}, approval: "maybe" }] },
    { teammates: [{ name: "민지", role: "r", execution: { agent: "claude" } }] },
    {
      teammates: [
        {
          name: "민지",
          role: "r",
          execution: { agent: "a", model: "m", effort: "e" },
          permits: ["없는 항목"],
        },
      ],
    },
    { permits: [{ name: "웹", content: { network: "any" }, approval: "none" }] },
    {
      permits: [{ name: "승인", content: {}, approval: "each_use" }],
      teammates: [
        {
          name: "민지",
          role: "r",
          execution: { agent: "a", model: "m", effort: "e" },
          permits: ["승인"],
        },
      ],
    },
  ];
  for (const config of bad) {
    const result = cli(home, ["roster", "import", writeConfig(home, config)]);
    assert.notEqual(result.code, 0, JSON.stringify(config));
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.match(result.stderr, /^오류: /);
  }
  const roster = rosterOf(home);
  t.after(() => roster.close());
  assert.equal(roster.listTeammates().length, 0);
  assert.equal(roster.listPermits().length, 1);
  const json = cli(home, ["roster", "import", join(home, "없는 파일.json"), "--json"]);
  assert.notEqual(json.code, 0);
  assert.ok(typeof JSON.parse(json.stdout).error === "string");
});

test("B3 roster show: 팀원마다 역할, 실행 설정, 부여된 허용 항목을, 허용 항목마다 내용과 승인 조건을 보인다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const shown = cli(home, ["roster", "show"]);
  assert.equal(shown.code, 0);
  assert.match(shown.stdout, /민지 — 자료 정리/);
  assert.match(shown.stdout, /실행 설정: claude \/ claude-haiku-5-5 \/ low/);
  assert.match(shown.stdout, /부여된 허용 항목: 작업 폴더 안에서 명령 실행하기/);
  assert.match(shown.stdout, /자료 읽기 \(판본 1\) — 읽기 \/ex\/data/);
  assert.match(shown.stdout, /승인 조건: 승인 없이 씀/);
  const json = cliJson<{ teammates: { permits: string[] }[]; permits: { approval: string }[] }>(
    home,
    ["roster", "show"],
  );
  assert.deepEqual(json.teammates[0]?.permits, ["작업 폴더 안에서 명령 실행하기"]);
});

test("B3 delegate: 요청, 작업, 그 작업만 고른 맡긴 범위를 만들고 식별자를 출력한다. 내용에는 팀원과 허용 항목(식별자, 판본)과 기대하는 결과가 정해진 꼴로 적힌다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const made = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "회의록 정리",
    "--work",
    "회의록을 표로 정리한다",
    "--expect",
    "result.md에 표",
    "--permit",
    "작업 폴더 안에서 명령 실행하기",
  ]);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  const request = ledger.getRequest(made.requestId);
  assert.equal(request.title.value, "회의록 정리");
  assert.deepEqual(
    request.tasks.map((task) => [task.id, task.work, task.delegationId]),
    [[made.taskId, "회의록을 표로 정리한다", made.delegationId]],
  );
  const delegation = request.delegations.find((item) => item.id === made.delegationId);
  assert.equal(delegation?.whole, false);
  const roster = rosterOf(home);
  t.after(() => roster.close());
  const sandbox = roster
    .listPermits()
    .find((item) => item.name === "작업 폴더 안에서 명령 실행하기");
  const parsed = parseDelegationContent(delegation?.content ?? "");
  assert.deepEqual(parsed, {
    teammate: { id: roster.listTeammates()[0]?.id, name: "민지" },
    permits: [
      { id: sandbox?.id, name: "작업 폴더 안에서 명령 실행하기", version: sandbox?.version },
    ],
    expected: "result.md에 표",
  });
  const changes = ledger.changesSince(0).filter((change) => change.actor.kind === "user");
  assert.ok(
    changes.every((change) => change.actor.kind === "user" && change.actor.via === "command"),
  );
});

test("B3 delegate: 팀원이 명부에 없거나, 허용 항목이 목록에 없거나 그 팀원에게 부여되지 않았으면 아무것도 만들지 않고 거부한다. --permit이 없으면 작업 폴더만 열린다고 알린다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const base = ["delegate", "--title", "t", "--work", "w", "--expect", "e"];
  for (const extra of [
    ["--teammate", "없는 팀원"],
    ["--teammate", "민지", "--permit", "없는 항목"],
    ["--teammate", "민지", "--permit", "자료 읽기"],
  ]) {
    const result = cli(home, [...base, ...extra]);
    assert.notEqual(result.code, 0, extra.join(" "));
  }
  const ledger = ledgerOf(home);
  assert.deepEqual(ledger.listRequests(), []);
  ledger.close();
  const plain = cli(home, [...base, "--teammate", "민지"]);
  assert.equal(plain.code, 0);
  assert.match(plain.stdout, /작업 폴더만 열린다/);
});

test("B3 delegate --via skill: 원장에 쓰는 창구가 스킬이다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "t",
    "--work",
    "w",
    "--expect",
    "e",
    "--via",
    "skill",
  ]);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  assert.ok(
    ledger
      .changesSince(0)
      .every((change) => change.actor.kind === "user" && change.actor.via === "skill"),
  );
});

test("B3 고정된 판단 함수: 맡긴 내용의 팀원과 허용 항목(판본)을 그대로 답하고, 읽을 수 없거나 팀원이 명부에 없으면 정할 수 없다고 답하며, 지시는 할 일과 기대하는 결과다", async () => {
  const content = [
    "[ai-butler 맡기기 1]",
    "팀원: 민지 (식별자 tm-ex)",
    "허용 항목: 읽기 (식별자 pm-ex, 판본 3)",
    "기대하는 결과:",
    "표 하나",
  ].join("\n");
  const base = {
    requestId: "rq",
    requestTitle: null,
    taskId: "tk",
    work: "정리",
    assignablePermits: [],
    answers: [],
    guidance: [],
  };
  const teammates = [{ teammateId: "tm-ex", name: "민지", role: "r", permits: [] }];
  assert.deepEqual(
    await fixedJudge.pickTeammate({ ...base, delegationContent: content, teammates }),
    {
      kind: "teammate",
      teammateId: "tm-ex",
      permits: [{ permitId: "pm-ex", version: 3 }],
    },
  );
  assert.equal(
    (await fixedJudge.pickTeammate({ ...base, delegationContent: "아무 글", teammates })).kind,
    "undecidable",
  );
  assert.equal(
    (await fixedJudge.pickTeammate({ ...base, delegationContent: content, teammates: [] })).kind,
    "undecidable",
  );
  assert.deepEqual(
    await fixedJudge.writeInstruction({ ...base, delegationContent: content, teammateId: "tm-ex" }),
    { work: "정리", expected: "표 하나" },
  );
});

async function lap(home: string, driver: ReturnType<typeof fakeDriver>) {
  await runLoop({ home, driver, once: true });
}

test("B3 list와 show: 진척 한 줄과 표시(확인을 기다림, 팀원이 질문함, 질문도 결과도 없이 턴을 마침, 답이 필요함), 작업과 확인할 사항의 식별자, 배정과 지시와 보고의 원문과 근거를 보인다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const made = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "정리",
    "--work",
    "표 만들기",
    "--expect",
    "표",
  ]);
  const driver = fakeDriver();
  await lap(home, driver);
  const ledger = ledgerOf(home);
  const assignmentId = ledger.listAssignments()[0]?.id ?? "";
  ledger.close();
  driver.finishMain(assignmentId);
  await lap(home, driver);
  let listed = cliJson<ListJson>(home, ["list"]);
  assert.deepEqual(
    listed.requests[0]?.flags.map((flag) => flag.kind),
    ["idle_without_report"],
  );

  await driver.report(assignmentId, { kind: "progress", content: "표의 절반을 채움\n자세히" });
  await driver.report(assignmentId, { kind: "question", content: "열 이름을 무엇으로 할까요" });
  await lap(home, driver);
  listed = cliJson<ListJson>(home, ["list"]);
  assert.equal(listed.requests[0]?.progress, "표의 절반을 채움");
  assert.ok(listed.requests[0]?.flags.some((flag) => flag.kind === "teammate_question"));
  assert.equal(listed.run.running, false);

  const text = cli(home, ["list"]);
  assert.match(text.stdout, /상시 실행이 돌고 있지 않다/);
  assert.match(text.stdout, new RegExp(made.requestId));
  assert.match(text.stdout, /팀원이 질문함/);

  const shown = cli(home, ["show", made.requestId]);
  assert.equal(shown.code, 0);
  assert.match(shown.stdout, new RegExp(made.taskId));
  assert.match(shown.stdout, /팀원: 민지/);
  assert.match(shown.stdout, /권한 범위: 작업 폴더만/);
  assert.match(shown.stdout, /할 일:\n\s+표 만들기/);
  assert.match(shown.stdout, /열 이름을 무엇으로 할까요/);
});

test("B3 list: 결과 보고가 왔고 작업이 끝나지 않았으면 확인을 기다림, 마지막 바퀴에 Paseo에 닿지 못했으면 그 까닭을 알린다. show는 보고의 근거를 보인다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const made = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "정리",
    "--work",
    "표 만들기",
    "--expect",
    "표",
  ]);
  const driver = fakeDriver();
  await lap(home, driver);
  const ledger = ledgerOf(home);
  const assignmentId = ledger.listAssignments()[0]?.id ?? "";
  ledger.close();
  await driver.report(assignmentId, {
    kind: "result",
    content: "표를 만들었다",
    artifacts: [{ title: "result.md", content: "| 열 |", source: "작업 폴더의 result.md" }],
  });
  driver.finishMain(assignmentId);
  await lap(home, driver);
  const listed = cliJson<ListJson>(home, ["list"]);
  assert.ok(listed.requests[0]?.flags.some((flag) => flag.kind === "awaiting_check"));
  assert.match(cli(home, ["list"]).stdout, /확인을 기다림/);
  const shown = cli(home, ["show", made.requestId]);
  assert.match(shown.stdout, /근거: result.md \(작업 폴더의 result.md\)/);
  assert.match(shown.stdout, /\| 열 \|/);

  writeStatus(home, {
    version: 1,
    pid: 999_999_999,
    lapFinishedAt: "2026-12-03T00:00:00.000Z",
    paseo: { reachable: false, code: "unreachable", reason: "지어낸 연결 실패" },
    sessions: [],
    skipped: [],
    runtimeIssues: [],
  });
  const down = cli(home, ["list"]);
  assert.match(down.stdout, /마지막으로 마친 바퀴: 2026-12-03T00:00:00.000Z/);
  assert.match(down.stdout, /Paseo에 닿지 못했다: unreachable 지어낸 연결 실패/);
});

test("B3 list: 세션을 띄우지 못하면 그 까닭과 답이 필요하다는 표시를 보이고, answer로 답하면 답이 필요함이 사라진다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, [
    "roster",
    "import",
    writeConfig(home, {
      permits: [{ name: "웹", content: { network: ["ex.com"] }, approval: "none", outward: false }],
      teammates: [
        {
          name: "민지",
          role: "r",
          execution: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
          permits: ["웹"],
        },
      ],
    }),
  ]);
  cliJson(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "웹",
    "--work",
    "웹 읽기",
    "--expect",
    "요약",
    "--permit",
    "웹",
  ]);
  const driver = fakeDriver();
  await lap(home, driver);
  await lap(home, driver);
  const listed = cliJson<ListJson>(home, ["list"]);
  const flags = listed.requests[0]?.flags ?? [];
  assert.ok(
    flags.some(
      (flag) => flag.kind === "start_refused" && /unsupported_scope/.test(flag.reason ?? ""),
    ),
  );
  const needs = flags.find((flag) => flag.kind === "needs_answer");
  assert.equal(needs?.openItemIds?.length, 1);
  assert.match(cli(home, ["list"]).stdout, /세션을 띄우지 못함\(unsupported_scope/);
  assert.match(
    cli(home, ["show", listed.requests[0]?.id ?? ""]).stdout,
    new RegExp(needs?.openItemIds?.[0] ?? "x"),
  );
  cliJson(home, ["answer", needs?.openItemIds?.[0] ?? "", "--text", "범위를 고쳤어요"]);
  const after = cliJson<ListJson>(home, ["list"]);
  assert.ok(!after.requests[0]?.flags.some((flag) => flag.kind === "needs_answer"));
});

test("B3 done과 withdraw: 작업을 완료로 하거나 맡긴 것을 거두면 다음 바퀴에 조율이 세션을 끝낸다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const a = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "a",
    "--work",
    "a",
    "--expect",
    "a",
  ]);
  const driver = fakeDriver();
  await lap(home, driver);
  cliJson(home, ["done", a.taskId]);
  await lap(home, driver);
  const b = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "b",
    "--work",
    "b",
    "--expect",
    "b",
  ]);
  await lap(home, driver);
  cliJson(home, ["withdraw", b.requestId]);
  await lap(home, driver);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  const statusOf = (requestId: string) => ledger.getRequest(requestId).assignments[0]?.status;
  assert.equal(statusOf(a.requestId), "ended");
  assert.equal(statusOf(b.requestId), "stopped");
  assert.equal(driver.removals.length, 2);
  assert.equal(ledger.getRequest(a.requestId).tasks[0]?.status, "done");
});

test("B3 모르는 명령과 빠진 인자는 종료 코드가 0이 아니고 까닭을 한 줄로 적는다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  for (const args of [
    ["nothing"],
    ["delegate", "--teammate", "민지"],
    ["show"],
    ["answer", "x"],
    ["list", "--bogus", "1"],
  ]) {
    const result = cli(home, args);
    assert.notEqual(result.code, 0, args.join(" "));
    assert.equal(result.stderr.trim().split("\n").length, 1, args.join(" "));
  }
});

test("B3 list: 세션이 실패하면 그 바퀴 뒤에 세션이 실패하거나 없어짐을 보인다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  cliJson(home, ["delegate", "--teammate", "민지", "--title", "t", "--work", "w", "--expect", "e"]);
  const driver = fakeDriver();
  await lap(home, driver);
  const ledger = ledgerOf(home);
  const assignmentId = ledger.listAssignments()[0]?.id ?? "";
  ledger.close();
  driver.failWith(assignmentId, "지어낸 실패");
  await lap(home, driver);
  const listed = cliJson<ListJson>(home, ["list"]);
  assert.ok(listed.requests[0]?.flags.some((flag) => flag.kind === "session_failed"));
  assert.match(cli(home, ["list"]).stdout, /세션이 실패하거나 없어짐/);
});

type CloseJson = { requestId: string; closedReason: string; activeAssignments: number };

test("B3 close: 이유를 적지 않으면 작업이 모두 완료면 완료, 아니면 철회로 닫고, 닫힌 요청은 list에 나오지 않으며 list --all에 닫힌 이유와 함께 나오고, 진행 중인 배정은 다음 바퀴에 세션이 끝난다", async (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const a = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "a",
    "--work",
    "a",
    "--expect",
    "a",
  ]);
  const driver = fakeDriver();
  await lap(home, driver);
  cliJson(home, ["done", a.taskId]);
  await lap(home, driver);
  assert.equal(cliJson<CloseJson>(home, ["close", a.requestId]).closedReason, "completed");

  const b = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "b",
    "--work",
    "b",
    "--expect",
    "b",
  ]);
  await lap(home, driver);
  const closedB = cliJson<CloseJson>(home, ["close", b.requestId, "--via", "skill"]);
  assert.deepEqual([closedB.closedReason, closedB.activeAssignments], ["withdrawn", 1]);
  await lap(home, driver);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  assert.equal(ledger.getRequest(b.requestId).assignments[0]?.status, "stopped");
  assert.equal(driver.removals.length, 2);
  assert.equal(ledger.listAssignments().length, 0, "닫힌 요청에 다시 배정하지 않는다");

  assert.deepEqual(cliJson<ListJson>(home, ["list"]).requests, []);
  assert.match(cli(home, ["list"]).stdout, /열린 요청이 없다/);
  const all = cliJson<{ requests: { id: string; closed: { reason: string } | null }[] }>(home, [
    "list",
    "--all",
  ]);
  assert.deepEqual(
    all.requests.map((item) => [item.id, item.closed?.reason]).sort(),
    [
      [a.requestId, "completed"],
      [b.requestId, "withdrawn"],
    ].sort(),
  );
  assert.match(cli(home, ["list", "--all"]).stdout, /\[닫힘: 철회\(withdrawn\)/);
});

test("B3 close: 원장이 거부하는 닫기(요청자가 없는 요청을 맡지 않음으로, 이미 닫힌 요청)는 아무것도 바꾸지 않고 까닭을 한 줄로 보인다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const made = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "a",
    "--work",
    "a",
    "--expect",
    "a",
  ]);
  const declined = cli(home, ["close", made.requestId, "--reason", "declined"]);
  assert.notEqual(declined.code, 0);
  assert.equal(declined.stderr.trim().split("\n").length, 1);
  assert.match(declined.stderr, /^오류: .*요청자/);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  assert.equal(ledger.getRequest(made.requestId).closure, null);
  assert.equal(ledger.getRequest(made.requestId).ending, null);
  cliJson(home, ["close", made.requestId]);
  const again = cli(home, ["close", made.requestId]);
  assert.notEqual(again.code, 0);
  assert.equal(again.stderr.trim().split("\n").length, 1);
  assert.notEqual(cli(home, ["list", "--once"]).code, 0, "list는 --once를 받지 않는다");
});

// ─── 수정 1회차: 리뷰의 반례 ───────────────────────────────────────────────

test("B3 roster import: 뒤의 항목의 모양이 틀리면 앞의 항목도 명부에 넣지 않고 거부한다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  const result = cli(home, [
    "roster",
    "import",
    writeConfig(home, {
      permits: [
        { name: "앞 항목", content: { read: ["/ex/a"] }, approval: "none" },
        { name: "틀린 항목", content: { read: "/ex/b" }, approval: "none" },
      ],
    }),
  ]);
  assert.notEqual(result.code, 0);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  const roster = rosterOf(home);
  t.after(() => roster.close());
  assert.deepEqual(
    roster.listPermits().map((item) => item.name),
    ["작업 폴더 안에서 명령 실행하기"],
  );
});

test("B3 roster import: 항목을 고쳐 명부가 같은 쓰기에서 거둔 부여도 거둔 부여로 싣고, 그 팀원이 파일에 없으면 영향받은 팀원으로 알린다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const next = cliJson<ImportJson>(home, [
    "roster",
    "import",
    writeConfig(home, {
      permits: [
        {
          name: "작업 폴더 안에서 명령 실행하기",
          content: { commands: "sandboxed" },
          approval: "each_use",
          outward: false,
        },
      ],
    }),
  ]);
  assert.deepEqual(next.revoked, ["민지 / 작업 폴더 안에서 명령 실행하기"]);
  assert.deepEqual(next.affected, ["민지"]);
});

test("B3 answer: 질문이 아닌 확인할 사항에는 답하지 않고 거부한다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const made = cliJson<DelegateJson>(home, [
    "delegate",
    "--teammate",
    "민지",
    "--title",
    "a",
    "--work",
    "a",
    "--expect",
    "a",
  ]);
  const ledger = ledgerOf(home);
  t.after(() => ledger.close());
  const { id } = ledger.raiseOpenItem(
    { kind: "assistant", module: "verification" },
    { requestId: made.requestId, kind: "unverified", content: "지어낸 미확인" },
  );
  const result = cli(home, ["answer", id, "--text", "yes"]);
  assert.notEqual(result.code, 0);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  const item = ledger.getRequest(made.requestId).openItems.find((one) => one.id === id);
  assert.equal(item?.state, "unresolved");
});

// ─── 수정 2회차: 재리뷰의 반례 ─────────────────────────────────────────────

test("B3 roster import: 목록 자리에 null을 적으면 쓰기 전에 거부하고 부여와 지침이 그대로이며, 적지 않은 목록만 빈 목록으로 맞춘다", (t) => {
  const { home, close } = tempHome();
  t.after(close);
  cliJson(home, ["roster", "import", writeConfig(home)]);
  const minjiNow = () => {
    const roster = rosterOf(home);
    try {
      const minji = roster.listTeammates().find((item) => item.name === "민지");
      return {
        grants: (minji?.grants ?? []).map((grant) => grant.permitName),
        guidelines: (roster.getTeammate(minji?.id ?? "")?.guidelines ?? []).map(
          (item) => item.text,
        ),
      };
    } finally {
      roster.close();
    }
  };
  const before = minjiNow();
  assert.deepEqual(before, {
    grants: ["작업 폴더 안에서 명령 실행하기"],
    guidelines: ["표로 정리한다"],
  });
  const base = { name: "민지", role: "자료 정리", execution: EXECUTION };
  const nulls = [
    { teammates: [{ ...base, guidelines: ["표로 정리한다"], permits: null }] },
    { teammates: [{ ...base, guidelines: null, permits: ["작업 폴더 안에서 명령 실행하기"] }] },
    { permits: null, teammates: [{ ...base, guidelines: ["표로 정리한다"], permits: [] }] },
    { permits: [], teammates: null },
  ];
  for (const config of nulls) {
    const result = cli(home, ["roster", "import", writeConfig(home, config)]);
    assert.notEqual(result.code, 0, JSON.stringify(config));
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.deepEqual(minjiNow(), before, JSON.stringify(config));
  }
  cliJson(home, ["roster", "import", writeConfig(home, { teammates: [base] })]);
  assert.deepEqual(minjiNow(), { grants: [], guidelines: [] });
});

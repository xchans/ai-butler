// 첫 실행 조각 B1의 명부를 본다. 임시 폴더의 명부 파일을 쓴다. 이름, 경로, 도메인은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import {
  type Actor,
  INITIAL_PERMIT_NAME,
  openRoster,
  type Roster,
  RosterError,
  type Scope,
} from "./index.ts";

const user: Actor = { kind: "user", via: "command" };
const assistant: Actor = { kind: "assistant", module: "coordination" };
const EXECUTION = { agent: "claude", model: "ex-model", effort: "low" };

function rosterPath(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "aib-roster-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "home", "teammates.sqlite");
}

function open(t: TestContext, path = rosterPath(t)): Roster {
  let n = 0;
  const roster = openRoster({
    path,
    newId: () => `id-${++n}-${Math.random().toString(36).slice(2, 6)}`,
  });
  t.after(() => roster.close());
  return roster;
}

function rejects(code: string, target?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof RosterError, String(error));
    assert.equal(error.code, code, error.message);
    if (target !== undefined) {
      assert.equal(error.target, target);
    }
    return true;
  };
}

const initialPermit = (roster: Roster) => {
  const permit = roster.listPermits().find((item) => item.name === INITIAL_PERMIT_NAME);
  assert.ok(permit);
  return permit;
};

test("B1 TM1 명부를 처음 열면 팀원이 없고 작업 폴더 안에서 명령 실행하기 하나가 승인 없이, 밖으로 쓰지 않는 것으로 있으며 내용은 샌드박스 명령뿐이다. 닫았다 열어도 그대로이고 파일은 0600이다", (t) => {
  const path = rosterPath(t);
  const first = openRoster({ path });
  assert.deepEqual(first.listTeammates(), []);
  const permits = first.listPermits();
  assert.equal(permits.length, 1);
  const [permit] = permits;
  assert.ok(permit);
  assert.equal(permit.name, INITIAL_PERMIT_NAME);
  assert.equal(permit.approval, "none");
  assert.equal(permit.outward, false);
  assert.equal(permit.version, 1);
  assert.deepEqual(permit.content, {
    read: [],
    write: [],
    commands: "sandboxed",
    network: "none",
    tools: [],
  });
  first.close();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const again = open(t, path);
  assert.deepEqual(again.listPermits(), permits);
  assert.deepEqual(again.listTeammates(), []);
});

test("B1 TM3 처음 있는 허용 항목을 지운 뒤 다시 열어도 되살아나지 않는다", (t) => {
  const path = rosterPath(t);
  const roster = openRoster({ path });
  roster.removePermit(user, { permitId: initialPermit(roster).id });
  roster.close();
  assert.deepEqual(open(t, path).listPermits(), []);
});

test("B1 TM11 이 프로그램이 아는 것보다 높은 스키마 버전의 명부 파일은 열지 않는다", (t) => {
  const path = rosterPath(t);
  openRoster({ path }).close();
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version = 99");
  raw.close();
  assert.throws(() => openRoster({ path }), rejects("schema_version_too_new"));
});

test("B1 TM3 사용자가 허용 항목을 더하고 고치고 지운다. 내용·승인 조건·밖으로 쓰는 것인지를 고치면 판본이 오르고 이름과 설명만 고치면 오르지 않는다", (t) => {
  const roster = open(t);
  const { id, version } = roster.addPermit(user, {
    name: "자료 읽기",
    description: "지어낸 자료 폴더",
    content: { read: ["/ex/data"] },
    approval: "none",
  });
  assert.equal(version, 1);
  assert.equal(
    roster.updatePermit(user, { permitId: id, name: "자료 읽기 2", description: "설명" }).version,
    1,
  );
  assert.equal(
    roster.updatePermit(user, { permitId: id, content: { read: ["/ex/data2"] } }).version,
    2,
  );
  assert.equal(
    roster.updatePermit(user, { permitId: id, content: { read: ["/ex/data2"] } }).version,
    2,
    "같은 내용은 오르지 않는다",
  );
  assert.equal(roster.updatePermit(user, { permitId: id, outward: false }).version, 3);
  assert.equal(roster.updatePermit(user, { permitId: id, approval: "each_use" }).version, 4);
  const view = roster.listPermits().find((item) => item.id === id);
  assert.equal(view?.name, "자료 읽기 2");
  assert.deepEqual(view?.content.read, ["/ex/data2"]);
  roster.removePermit(user, { permitId: id });
  assert.equal(
    roster.listPermits().find((item) => item.id === id),
    undefined,
  );
});

test("B1 TM3 지우면 그 항목의 부여가 사라지고, 내용만 고치면 부여가 같은 식별자로 남으며, each_use나 밖으로 쓰는 것으로 바꾸면 부여가 같은 쓰기에서 사라진다", (t) => {
  const roster = open(t);
  const { id: teammateId } = roster.addTeammate(user, {
    name: "지어낸 팀원",
    role: "정리",
    execution: EXECUTION,
  });
  const make = (name: string) =>
    roster.addPermit(user, { name, content: { read: [`/ex/${name}`] }, approval: "none" }).id;
  const kept = make("a");
  const removed = make("b");
  const toEachUse = make("c");
  const toOutward = make("d");
  const grants = Object.fromEntries(
    [kept, removed, toEachUse, toOutward].map((permitId) => [
      permitId,
      roster.grant(user, { teammateId, permitId }).grantId,
    ]),
  );
  roster.updatePermit(user, { permitId: kept, content: { read: ["/ex/a2"] } });
  roster.removePermit(user, { permitId: removed });
  roster.updatePermit(user, { permitId: toEachUse, approval: "each_use" });
  roster.updatePermit(user, { permitId: toOutward, outward: true });
  assert.deepEqual(
    roster.permissions(teammateId).map((item) => [item.grantId, item.permitId, item.version]),
    [[grants[kept], kept, 2]],
  );
});

test("B1 TM3 고친 내용이 어느 팀원의 다른 부여와 맞지 않으면 거부되고 아무것도 바뀌지 않는다", (t) => {
  const roster = open(t);
  const tool = (url: string) => ({
    network: "none",
    tools: [{ name: "ex-tool", connection: { type: "http", url } }],
  });
  const a = roster.addPermit(user, {
    name: "a",
    content: tool("https://a.ex"),
    approval: "none",
    outward: false,
  }).id;
  const b = roster.addPermit(user, {
    name: "b",
    content: { read: ["/ex/b"] },
    approval: "none",
  }).id;
  const { id: teammateId } = roster.addTeammate(user, {
    name: "팀원",
    role: "r",
    execution: EXECUTION,
    permits: [a, b],
  });
  const before = roster.listPermits();
  assert.throws(
    () => roster.updatePermit(user, { permitId: b, content: tool("https://b.ex"), outward: false }),
    rejects("incompatible_tools", "ex-tool"),
  );
  assert.deepEqual(roster.listPermits(), before);
  assert.equal(roster.permissions(teammateId).length, 2);
});

test("B1 TM2 TM3 네트워크를 열거나 추가 도구를 담은 항목은 밖으로 쓰는 것인지 밝혀야 더할 수 있다", (t) => {
  const roster = open(t);
  assert.throws(
    () =>
      roster.addPermit(user, { name: "웹", content: { network: ["Ex.COM"] }, approval: "none" }),
    rejects("outward_undeclared"),
  );
  assert.throws(
    () =>
      roster.addPermit(user, {
        name: "도구",
        content: { tools: [{ name: "t", connection: { type: "stdio", command: "/ex/t" } }] },
        approval: "none",
      }),
    rejects("outward_undeclared"),
  );
  const { id } = roster.addPermit(user, {
    name: "웹",
    content: { network: ["Ex.COM"] },
    approval: "none",
    outward: false,
  });
  assert.deepEqual(roster.listPermits().find((item) => item.id === id)?.content.network, [
    "ex.com",
  ]);
  assert.equal(roster.listPermits().length, 2);
});

test("B1 TM9 연결 설정의 비밀 값을 받는 자리(환경 변수, 헤더, 인자)에 { env } 모양이 아닌 글자열을 적으면 거부된다", (t) => {
  const roster = open(t);
  const add = (connection: unknown) =>
    roster.addPermit(user, {
      name: "도구",
      content: { tools: [{ name: "t", connection }] },
      approval: "none",
      outward: false,
    });
  assert.throws(
    () => add({ type: "stdio", command: "/ex/t", env: { TOKEN: "sk-ex" } }),
    rejects("secret_literal"),
  );
  assert.throws(
    () => add({ type: "http", url: "https://t.ex", headers: { Authorization: "Bearer ex" } }),
    rejects("secret_literal"),
  );
  assert.throws(
    () => add({ type: "stdio", command: "/ex/t", args: ["--token=ex"] }),
    rejects("secret_literal"),
  );
  assert.equal(roster.listPermits().length, 1);
  add({
    type: "stdio",
    command: "/ex/t",
    env: { TOKEN: { env: "EX_TOKEN" } },
    args: [{ env: "EX_ARG" }],
  });
  assert.equal(roster.listPermits().length, 2);
});

test("B1 TM2 TM4 TM5 사용자가 팀원을 만들고 고치며 none이고 밖으로 쓰지 않는 항목을 부여하고 거둔다. each_use와 밖으로 쓰는 항목은 부여할 수 없고, 다시 준 부여는 식별자가 다르며, 이름이 같은 팀원은 만들 수 없다", (t) => {
  const roster = open(t);
  const sandbox = initialPermit(roster).id;
  const eachUse = roster.addPermit(user, {
    name: "승인",
    content: { write: ["/ex/w"] },
    approval: "each_use",
  }).id;
  const outward = roster.addPermit(user, {
    name: "밖",
    content: { network: "any" },
    approval: "none",
    outward: true,
  }).id;
  const { id } = roster.addTeammate(user, {
    name: "민지",
    role: "문서 정리",
    execution: EXECUTION,
  });
  assert.throws(
    () => roster.addTeammate(user, { name: "민지", role: "다른", execution: EXECUTION }),
    rejects("duplicate_name"),
  );
  assert.throws(
    () => roster.grant(user, { teammateId: id, permitId: eachUse }),
    rejects("approval_required", eachUse),
  );
  assert.throws(
    () => roster.grant(user, { teammateId: id, permitId: outward }),
    rejects("approval_required", outward),
  );
  assert.throws(
    () =>
      roster.addTeammate(user, {
        name: "준호",
        role: "r",
        execution: EXECUTION,
        permits: [eachUse],
      }),
    rejects("approval_required", eachUse),
  );
  assert.equal(roster.listTeammates().length, 1, "거부한 만들기는 팀원을 남기지 않는다");
  const first = roster.grant(user, { teammateId: id, permitId: sandbox }).grantId;
  assert.equal(roster.grant(user, { teammateId: id, permitId: sandbox }).grantId, first);
  roster.revoke(user, { teammateId: id, permitId: sandbox });
  assert.deepEqual(roster.permissions(id), []);
  const second = roster.grant(user, { teammateId: id, permitId: sandbox }).grantId;
  assert.notEqual(second, first);
  roster.updateTeammate(user, {
    teammateId: id,
    role: "보고서 정리",
    execution: { ...EXECUTION, effort: "high" },
  });
  const [summary] = roster.listTeammates();
  assert.equal(summary?.role, "보고서 정리");
  assert.equal(summary?.execution.effort, "high");
  assert.deepEqual(summary?.grants, [
    { grantId: second, permitId: sandbox, permitName: INITIAL_PERMIT_NAME },
  ]);
  assert.deepEqual(roster.listPermits().find((item) => item.id === sandbox)?.grantees, [id]);
});

test("B1 TM7 TM8 지침을 더하면 팀원 조회와 소개서에 나오고 거두면 소개서에서 빠져 거둔 지침으로 조회된다. 소개서는 역할과 지금의 지침이고 두 번 불러도 같다", (t) => {
  const roster = open(t);
  const { id } = roster.addTeammate(user, {
    name: "민지",
    role: "문서 정리",
    execution: EXECUTION,
    guidelines: ["표로 정리한다"],
  });
  const { id: added } = roster.addGuideline(user, { teammateId: id, text: "출처를 적는다" });
  assert.equal(roster.brief(id), "역할: 문서 정리\n\n지침:\n- 표로 정리한다\n- 출처를 적는다");
  assert.equal(roster.brief(id), roster.brief(id));
  roster.retireGuideline(user, { guidelineId: added });
  const view = roster.getTeammate(id);
  assert.deepEqual(
    view?.guidelines.map((item) => [item.text, item.origin]),
    [["표로 정리한다", "initial"]],
  );
  assert.deepEqual(
    view?.retiredGuidelines.map((item) => [item.text, item.origin]),
    [["출처를 적는다", "user"]],
  );
  assert.equal(roster.brief(id), "역할: 문서 정리\n\n지침:\n- 표로 정리한다");
  assert.equal(roster.getTeammate("없는-팀원"), null);
});

test("B1 TM9 권한 조회는 부여의 식별자, 항목의 식별자, 판본, 내용을 돌려준다", (t) => {
  const roster = open(t);
  const sandbox = initialPermit(roster);
  const { id } = roster.addTeammate(user, {
    name: "민지",
    role: "r",
    execution: EXECUTION,
    permits: [sandbox.id],
  });
  const [grant] = roster.listTeammates()[0]?.grants ?? [];
  assert.deepEqual(roster.permissions(id), [
    {
      grantId: grant?.grantId,
      permitId: sandbox.id,
      name: INITIAL_PERMIT_NAME,
      version: 1,
      content: sandbox.content,
    },
  ]);
});

const scope = (part: Partial<Scope>): Scope => ({
  read: [],
  write: [],
  commands: "none",
  network: "none",
  tools: [],
  ...part,
});

test("B1 TM9 합치기는 표의 줄마다 표대로 합치고, 항목 없이 합치면 빈 범위이며, 순서를 바꿔도 같다", (t) => {
  const roster = open(t);
  assert.deepEqual(roster.combine([]), scope({}));
  const contents = [
    scope({ read: ["/ex/b", "/ex/a"], write: ["/ex/w"], network: ["B.ex"] }),
    scope({ read: ["/ex/a"], commands: "sandboxed", network: ["a.ex", "b.ex"] }),
    scope({ tools: [{ name: "t", connection: { type: "http", url: "https://t.ex" } }] }),
  ];
  const combined = roster.combine(contents);
  assert.deepEqual(combined, {
    read: ["/ex/a", "/ex/b"],
    write: ["/ex/w"],
    commands: "sandboxed",
    network: ["a.ex", "b.ex"],
    tools: [{ name: "t", connection: { type: "http", url: "https://t.ex", headers: {} } }],
  });
  assert.deepEqual(roster.combine([...contents].reverse()), combined);
  assert.equal(roster.combine([...contents, scope({ network: "any" })]).network, "any");
  assert.equal(roster.combine([scope({}), scope({})]).network, "none");
});

test("B1 TM9 이름이 같고 연결 설정이 다른 도구가 있으면 합치기와 부여가 거부된다", (t) => {
  const roster = open(t);
  const tool = (url: string) => ({
    tools: [{ name: "t", connection: { type: "http" as const, url } }],
  });
  assert.throws(
    () => roster.combine([scope(tool("https://a.ex")), scope(tool("https://b.ex"))]),
    rejects("incompatible_tools", "t"),
  );
  const a = roster.addPermit(user, {
    name: "a",
    content: tool("https://a.ex"),
    approval: "none",
    outward: false,
  }).id;
  const b = roster.addPermit(user, {
    name: "b",
    content: tool("https://b.ex"),
    approval: "none",
    outward: false,
  }).id;
  const { id } = roster.addTeammate(user, {
    name: "민지",
    role: "r",
    execution: EXECUTION,
    permits: [a],
  });
  assert.throws(
    () => roster.grant(user, { teammateId: id, permitId: b }),
    rejects("incompatible_tools", "t"),
  );
  assert.equal(roster.permissions(id).length, 1);
});

test("B1 주체가 비서인 쓰기는 모두 거부되고 아무것도 바뀌지 않는다", (t) => {
  const roster = open(t);
  const sandbox = initialPermit(roster).id;
  const { id } = roster.addTeammate(user, { name: "민지", role: "r", execution: EXECUTION });
  const { id: guidelineId } = roster.addGuideline(user, { teammateId: id, text: "지침" });
  const before = { permits: roster.listPermits(), teammate: roster.getTeammate(id) };
  const writes: (() => unknown)[] = [
    () => roster.addPermit(assistant, { name: "x", content: {}, approval: "none" }),
    () => roster.updatePermit(assistant, { permitId: sandbox, name: "y" }),
    () => roster.removePermit(assistant, { permitId: sandbox }),
    () => roster.addTeammate(assistant, { name: "비서가 만든", role: "r", execution: EXECUTION }),
    () => roster.updateTeammate(assistant, { teammateId: id, role: "바꿈" }),
    () => roster.grant(assistant, { teammateId: id, permitId: sandbox }),
    () => roster.revoke(assistant, { teammateId: id, permitId: sandbox }),
    () => roster.addGuideline(assistant, { teammateId: id, text: "비서의 지침" }),
    () => roster.retireGuideline(assistant, { guidelineId }),
  ];
  for (const attempt of writes) {
    assert.throws(attempt, rejects("assistant_write_rejected"));
  }
  assert.deepEqual({ permits: roster.listPermits(), teammate: roster.getTeammate(id) }, before);
  assert.equal(roster.listTeammates().length, 1);
});

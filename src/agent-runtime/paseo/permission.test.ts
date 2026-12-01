// 실행 도구가 물은 권한에 줄 답을 표로 본다. 경로와 이름은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { realPathOf } from "../scope.ts";
import type { Scope } from "../types.ts";
import { REPORT_TOOL, REPORT_TOOL_PREFIX } from "./options.ts";
import { answerPermission, denyMessage, type PermissionContext } from "./permission.ts";
import { BUILTIN_TOOL_TABLE } from "./tools.ts";

const WS = "/ex/butler/workspaces/ws-a";
const EMPTY: Scope = { read: [], write: [], commands: "none", network: "none", tools: [] };
const LINKS: Record<string, string> = {
  [`${WS}/link.txt`]: "/ex/butler/workspaces/ws-b/secret.txt",
};
const resolve = (path: string) => LINKS[path] ?? path;

/** 대소문자를 구분하지 않는 볼륨을 흉내 낸다. 있는 폴더는 디스크에 적힌 대소문자로 풀린다. */
const ON_DISK = [WS, "/ex/out", "/ex/docs", "/ex/butler/workspaces", "/ex/butler", "/ex"];
const resolveIgnoringCase = (path: string) => {
  for (const dir of ON_DISK) {
    const lower = path.toLowerCase();
    if (lower === dir.toLowerCase() || lower.startsWith(`${dir.toLowerCase()}/`)) {
      return `${dir}${path.slice(dir.length)}`;
    }
  }
  return path;
};

function context(
  scope: Partial<Scope> = {},
  resolver: (path: string) => string = resolve,
): PermissionContext {
  return { scope: { ...EMPTY, ...scope }, workspace: WS, resolve: resolver };
}

type Row = {
  readonly what: string;
  readonly scope?: Partial<Scope>;
  readonly name: string;
  readonly input?: Record<string, unknown>;
  readonly allow: boolean;
  readonly attempted?: string;
  /** 경로를 푸는 함수. 없으면 대소문자를 구분하는 볼륨처럼 글자 그대로 둔다 */
  readonly resolve?: (path: string) => string;
};

const ROWS: Row[] = [
  { what: "보고 도구는 빈 범위에서도", name: REPORT_TOOL, allow: true },
  { what: "작업 폴더 읽기", name: "Read", input: { file_path: `${WS}/a.txt` }, allow: true },
  {
    what: "작업 폴더의 상대 경로",
    name: "Read",
    input: { file_path: "a.txt" },
    allow: true,
    attempted: `Read ${WS}/a.txt`,
  },
  {
    what: "작업 폴더 쓰기",
    name: "Write",
    input: { file_path: `${WS}/b.txt`, content: "x" },
    allow: true,
  },
  { what: "경로 없는 검색은 작업 폴더", name: "Grep", input: { pattern: "x" }, allow: true },
  {
    what: "상위 폴더 읽기",
    name: "Read",
    input: { file_path: "/ex/butler/workspaces/x.txt" },
    allow: false,
  },
  {
    what: "다른 작업의 작업 폴더 읽기",
    name: "Read",
    input: { file_path: "/ex/butler/workspaces/ws-b/s.txt" },
    allow: false,
  },
  {
    what: "이름이 겹치는 이웃 폴더",
    name: "Read",
    input: { file_path: `${WS}-other/s.txt` },
    allow: false,
  },
  {
    what: "심볼릭 링크를 거친 경로",
    name: "Read",
    input: { file_path: `${WS}/link.txt` },
    allow: false,
    attempted: "Read /ex/butler/workspaces/ws-b/secret.txt",
  },
  { what: "작업 폴더 밖 검색", name: "Glob", input: { path: "/ex/butler" }, allow: false },
  {
    what: "작업 폴더 밖 쓰기",
    name: "Edit",
    input: { file_path: "/ex/butler/ledger.sqlite", old_string: "a", new_string: "b" },
    allow: false,
  },
  {
    what: "더 읽을 폴더 읽기",
    scope: { read: ["/ex/docs"] },
    name: "Read",
    input: { file_path: "/ex/docs/a" },
    allow: true,
  },
  {
    what: "더 읽을 폴더에 쓰기",
    scope: { read: ["/ex/docs"] },
    name: "Write",
    input: { file_path: "/ex/docs/a", content: "x" },
    allow: false,
  },
  {
    what: "더 쓸 폴더에 쓰기",
    scope: { write: ["/ex/out"] },
    name: "Write",
    input: { file_path: "/ex/out/a", content: "x" },
    allow: true,
  },
  {
    what: "더 쓸 폴더 읽기",
    scope: { write: ["/ex/out"] },
    name: "Read",
    input: { file_path: "/ex/out/a" },
    allow: true,
  },
  {
    what: "명령이 none이면",
    name: "Bash",
    input: { command: "ls" },
    allow: false,
    attempted: "Bash ls",
  },
  {
    what: "샌드박스 명령",
    scope: { commands: "sandboxed" },
    name: "Bash",
    input: { command: "ls" },
    allow: true,
  },
  {
    what: "네트워크 none",
    name: "WebFetch",
    input: { url: "http://a.example/", prompt: "p" },
    allow: false,
  },
  {
    what: "허용한 도메인",
    scope: { network: ["a.example"] },
    name: "WebFetch",
    input: { url: "http://A.example/x", prompt: "p" },
    allow: true,
  },
  {
    what: "허용하지 않은 도메인",
    scope: { network: ["a.example"] },
    name: "WebFetch",
    input: { url: "http://b.example/", prompt: "p" },
    allow: false,
  },
  {
    what: "모든 네트워크",
    scope: { network: "any" },
    name: "WebFetch",
    input: { url: "http://b.example/", prompt: "p" },
    allow: true,
  },
  {
    what: "샌드박스 명령의 네트워크 none",
    scope: { commands: "sandboxed" },
    name: "SandboxNetworkAccess",
    input: { host: "a.example" },
    allow: false,
    attempted: "SandboxNetworkAccess a.example",
  },
  {
    what: "샌드박스 명령의 허용한 도메인",
    scope: { commands: "sandboxed", network: ["a.example"] },
    name: "SandboxNetworkAccess",
    input: { host: "A.example" },
    allow: true,
  },
  {
    what: "샌드박스 명령의 허용하지 않은 도메인",
    scope: { commands: "sandboxed", network: ["a.example"] },
    name: "SandboxNetworkAccess",
    input: { host: "b.example" },
    allow: false,
  },
  {
    what: "샌드박스 명령의 모든 네트워크",
    scope: { commands: "sandboxed", network: "any" },
    name: "SandboxNetworkAccess",
    input: { host: "b.example" },
    allow: true,
  },
  {
    what: "명령이 none이면 네트워크 접근도 거부",
    scope: { network: "any" },
    name: "SandboxNetworkAccess",
    input: { host: "b.example" },
    allow: false,
  },
  {
    what: "범위의 추가 도구",
    scope: { tools: [{ name: "extool", connection: { type: "stdio", command: "/ex/t" } }] },
    name: "mcp__extool__run",
    allow: true,
  },
  { what: "범위에 없는 개인 설정의 도구", name: "mcp__aibmarksrv__aibmark", allow: false },
  { what: "하위 에이전트", name: "Agent", input: { prompt: "x" }, allow: false },
  { what: "모르는 도구", name: "ExNewTool", allow: false },
  {
    what: "대소문자를 구분하는 볼륨에서 대소문자만 다른 작업 폴더",
    name: "Read",
    input: { file_path: "/ex/butler/workspaces/WS-A/a.txt" },
    allow: false,
  },
  {
    what: "대소문자를 구분하는 볼륨에서 대소문자만 다른 더 쓸 폴더",
    scope: { write: ["/ex/out"] },
    name: "Write",
    input: { file_path: "/ex/OUT/a", content: "x" },
    allow: false,
  },
  {
    what: "대소문자를 구분하지 않는 볼륨에서 실제 경로로 풀리면 같은 작업 폴더",
    name: "Read",
    input: { file_path: "/ex/butler/WORKSPACES/WS-A/a.txt" },
    allow: true,
    attempted: `Read ${WS}/a.txt`,
    resolve: resolveIgnoringCase,
  },
  {
    what: "대소문자를 구분하지 않는 볼륨에서 범위에 적힌 폴더도 실제 경로로 풀어 견준다",
    scope: { write: ["/ex/OUT"] },
    name: "Write",
    input: { file_path: "/ex/out/a", content: "x" },
    allow: true,
    resolve: resolveIgnoringCase,
  },
  {
    what: "대소문자를 구분하지 않는 볼륨에서도 다른 작업 폴더는 거부",
    name: "Read",
    input: { file_path: "/ex/butler/WORKSPACES/ws-b/s.txt" },
    allow: false,
    resolve: resolveIgnoringCase,
  },
];

test("AR4 범위 안의 요청은 허용하고 범위 밖의 요청은 범위 밖이라는 것과 보고 도구로 질문하라는 안내와 함께 거부한다", () => {
  for (const row of ROWS) {
    const answer = answerPermission(
      { id: "perm-ex", name: row.name, ...(row.input === undefined ? {} : { input: row.input }) },
      context(row.scope, row.resolve),
    );
    assert.equal(answer.decision.behavior, row.allow ? "allow" : "deny", row.what);
    assert.equal(answer.outOfScope, !row.allow, row.what);
    if (row.attempted !== undefined) {
      assert.equal(answer.attempted, row.attempted, row.what);
    }
    if (answer.decision.behavior === "deny") {
      assert.equal(answer.decision.message, denyMessage(answer.attempted), row.what);
      assert.match(answer.decision.message, /범위 밖/);
      assert.match(answer.decision.message, /report 도구/);
    }
  }
});

test("AR4 거부한 답은 무엇을 하려 했는지를 돌려준다", () => {
  const answer = answerPermission(
    { id: "perm-ex", name: "Read", input: { file_path: "/ex/butler/workspaces/ws-b/s.txt" } },
    context(),
  );
  assert.equal(answer.attempted, "Read /ex/butler/workspaces/ws-b/s.txt");
  assert.equal(
    answerPermission({ id: "perm-ex", name: "Read", input: {} }, context()).decision.behavior,
    "deny",
  );
});

test("AR4 권한 응답기는 풀 수 없거나 모호한 요청을 거부한다", () => {
  const extool = { name: "ex", connection: { type: "stdio" as const, command: "/ex/t" } };
  const both = [extool, { name: "ex_", connection: { type: "stdio" as const, command: "/ex/u" } }];
  const rows: Row[] = [
    { what: "보고 서버의 다른 도구", name: `${REPORT_TOOL_PREFIX}other`, allow: false },
    { what: "보고 서버 이름만", name: REPORT_TOOL_PREFIX, allow: false },
    {
      what: "서버 이름 뒤에 도구가 없음",
      scope: { tools: [extool] },
      name: "mcp__ex__",
      allow: false,
    },
    { what: "범위의 서버", scope: { tools: [extool] }, name: "mcp__ex__run", allow: true },
    // ex의 _go와 ex_의 go 가운데 어느 것인지 하나로 풀리지 않는다.
    {
      what: "두 서버로 풀리는 이름",
      scope: { tools: both },
      name: "mcp__ex___go",
      allow: false,
    },
    { what: "경로가 글이 아님", name: "Read", input: { file_path: 7 }, allow: false },
    { what: "홈을 가리키는 ~", name: "Read", input: { file_path: "~/a.txt" }, allow: false },
    {
      what: "상대 경로의 ..",
      name: "Read",
      input: { file_path: "sub/../../ws-b/a" },
      allow: false,
    },
    { what: "내용 없는 쓰기", name: "Write", input: { file_path: `${WS}/a.txt` }, allow: false },
    {
      what: "바꿀 글 없는 고치기",
      name: "Edit",
      input: { file_path: `${WS}/a.txt` },
      allow: false,
    },
    {
      what: "작업 폴더의 고치기",
      name: "Edit",
      input: { file_path: `${WS}/a.txt`, old_string: "a", new_string: "b" },
      allow: true,
    },
    { what: "패턴 없는 검색", name: "Glob", input: {}, allow: false },
    { what: "절대 경로 패턴", name: "Glob", input: { pattern: "/ex/butler/**" }, allow: false },
    {
      what: "위로 가는 상대 패턴(상대 패턴은 해석하지 않음)",
      name: "Glob",
      input: { pattern: "../**/*.txt" },
      allow: true,
    },
    {
      what: "~로 시작하는 패턴(~는 이름의 글자라 작업 폴더의 ~ 폴더)",
      name: "Glob",
      input: { pattern: "~/**" },
      allow: true,
    },
    { what: "작업 폴더 안의 패턴", name: "Glob", input: { pattern: "src/**/*.ts" }, allow: true },
    {
      what: "위로 가는 검색 거르개(Grep의 glob은 해석하지 않음)",
      name: "Grep",
      input: { pattern: "x", glob: "../*" },
      allow: true,
    },
    {
      what: "위로 가는 검색 경로",
      name: "Grep",
      input: { pattern: "x", path: ".." },
      allow: false,
    },
    {
      what: "명령 없는 실행",
      scope: { commands: "sandboxed" },
      name: "Bash",
      input: {},
      allow: false,
    },
    {
      what: "샌드박스를 끄려는 명령",
      scope: { commands: "sandboxed" },
      name: "Bash",
      input: { command: "ls", dangerouslyDisableSandbox: true },
      allow: false,
    },
    {
      what: "백그라운드 명령",
      scope: { commands: "sandboxed" },
      name: "Bash",
      input: { command: "ls", run_in_background: true },
      allow: false,
    },
    {
      what: "주소 없는 가져오기",
      scope: { network: "any" },
      name: "WebFetch",
      input: {},
      allow: false,
    },
    {
      what: "풀 수 없는 주소",
      scope: { network: "any" },
      name: "WebFetch",
      input: { url: "not a url" },
      allow: false,
    },
    {
      what: "http가 아닌 주소",
      scope: { network: "any" },
      name: "WebFetch",
      input: { url: "file:///ex/home/.claude/x" },
      allow: false,
    },
    {
      what: "허용한 도메인의 하위 도메인",
      scope: { network: ["a.example"] },
      name: "WebFetch",
      input: { url: "http://sub.a.example/" },
      allow: false,
    },
    {
      what: "샌드박스 명령에서 허용한 도메인의 하위 도메인",
      scope: { commands: "sandboxed", network: ["a.example"] },
      name: "SandboxNetworkAccess",
      input: { host: "sub.a.example" },
      allow: false,
    },
    {
      what: "경로를 풀다 오류가 나면",
      name: "Read",
      input: { file_path: `${WS}/loop` },
      allow: false,
      resolve: (path: string) => {
        if (path.endsWith("/loop")) {
          throw new Error("고리");
        }
        return path;
      },
    },
  ];
  for (const row of rows) {
    const answer = answerPermission(
      { id: "perm-ex", name: row.name, ...(row.input === undefined ? {} : { input: row.input }) },
      context(row.scope, row.resolve),
    );
    assert.equal(answer.decision.behavior, row.allow ? "allow" : "deny", row.what);
  }
  assert.equal(
    answerPermission({ id: "perm-ex", name: "Read", input: null }, context()).decision.behavior,
    "deny",
  );
});

test("B10 내장 도구 표에 없는 도구(PowerShell, LS, NotebookRead, MultiEdit)는 범위가 열어도 거부하고, 표의 도구는 모두 응답기에 분기가 있다", () => {
  const open = context({ commands: "sandboxed", network: "any" });
  for (const [name, input] of [
    ["PowerShell", { command: "ls" }],
    ["LS", { path: WS }],
    ["NotebookRead", { notebook_path: `${WS}/a.ipynb` }],
    ["MultiEdit", { file_path: `${WS}/a.txt`, edits: [] }],
  ] as const) {
    const answer = answerPermission({ id: "r", name, input }, open);
    assert.equal(answer.decision.behavior, "deny", name);
    assert.match(answer.attempted, /다루지 않는 도구/, name);
  }
  // 표의 도구는 맞는 입력이면 "다루지 않는 도구"로 떨어지지 않는다(ToolSearch 포함).
  const good: Record<string, Record<string, unknown>> = {
    Read: { file_path: `${WS}/a.txt` },
    Write: { file_path: `${WS}/a.txt`, content: "x" },
    Edit: { file_path: `${WS}/a.txt`, old_string: "a", new_string: "b" },
    Glob: { pattern: "*.txt" },
    Grep: { pattern: "x" },
    NotebookEdit: { notebook_path: `${WS}/a.ipynb`, new_source: "x" },
    ToolSearch: { query: "select:Read" },
    Bash: { command: "ls" },
    WebFetch: { url: "http://a.example/", prompt: "p" },
  };
  assert.deepEqual(Object.keys(good).sort(), BUILTIN_TOOL_TABLE.map((tool) => tool.name).sort());
  for (const tool of BUILTIN_TOOL_TABLE) {
    const answer = answerPermission(
      { id: "r", name: tool.name, input: good[tool.name] ?? null },
      open,
    );
    assert.equal(answer.decision.behavior, "allow", tool.name);
  }
});

test("B10 비어 있거나 공백뿐이어도 되는 내용(Write의 내용, Edit의 두 글, NotebookEdit의 새 내용, Grep의 패턴, WebFetch의 질문)은 범위 안이면 허용하고, 비면 대상이 없는 입력(경로, 명령, 주소, 질의)은 비거나 공백이면 거부한다", () => {
  const open = context({ commands: "sandboxed", network: "any" });
  for (const [name, input] of [
    ["Write", { file_path: `${WS}/empty.txt`, content: "" }],
    ["Write", { file_path: `${WS}/blank.txt`, content: "  \n" }],
    ["Edit", { file_path: `${WS}/a.txt`, old_string: "a", new_string: "" }],
    ["Edit", { file_path: `${WS}/a.txt`, old_string: " ", new_string: "  " }],
    ["Edit", { file_path: `${WS}/a.txt`, old_string: "", new_string: "x" }],
    ["NotebookEdit", { notebook_path: `${WS}/a.ipynb`, new_source: "" }],
    ["Grep", { pattern: " ", path: WS }],
    ["WebFetch", { url: "http://a.example/", prompt: "" }],
  ] as const) {
    const answer = answerPermission({ id: "r", name, input }, open);
    assert.equal(answer.decision.behavior, "allow", `${name} ${JSON.stringify(input)}`);
  }
  for (const [name, input] of [
    ["Write", { file_path: " ", content: "x" }],
    ["Edit", { file_path: "", old_string: "a", new_string: "b" }],
    ["Read", { file_path: "  " }],
    ["Bash", { command: "   " }],
    ["WebFetch", { url: " ", prompt: "x" }],
    ["ToolSearch", { query: "" }],
    ["Glob", { pattern: " " }],
    ["Write", { file_path: `${WS}/a.txt`, content: 3 }],
  ] as const) {
    const answer = answerPermission({ id: "r", name, input }, open);
    assert.equal(answer.decision.behavior, "deny", `${name} ${JSON.stringify(input)}`);
  }
});

test("B10 필수 입력이 빠졌거나 꼴이 다른 요청은 거부한다", () => {
  const open = context({ commands: "sandboxed", network: "any" });
  for (const [name, input] of [
    ["NotebookEdit", { notebook_path: `${WS}/a.ipynb` }],
    ["Edit", { file_path: `${WS}/a.txt`, old_string: "a" }],
    ["Write", { file_path: `${WS}/a.txt` }],
    ["Read", { file_path: `${WS}/a.txt`, offset: "1" }],
    ["Grep", { pattern: "x", "-n": "yes" }],
    ["ToolSearch", {}],
    ["ToolSearch", { query: 3 }],
    ["Bash", { command: "ls", run_in_background: "true" }],
    ["WebFetch", { url: "http://a.example/" }],
  ] as const) {
    const answer = answerPermission({ id: "r", name, input }, open);
    assert.equal(answer.decision.behavior, "deny", `${name} ${JSON.stringify(input)}`);
  }
});

test("N05 찾는 도구는 찾기 시작하는 폴더(path, 절대 Glob 패턴의 시작 폴더)만 실제 경로로 풀어 견주고, 상대 Glob 패턴과 Grep의 glob은 해석하지 않는다", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aib-perm-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ws = join(root, "ws");
  const outside = join(root, "outside");
  const shared = join(root, "shared");
  await mkdir(join(ws, "notes", "[draft"), { recursive: true });
  await mkdir(join(ws, "src"));
  await mkdir(join(ws, "a"));
  await mkdir(outside);
  await mkdir(shared);
  await writeFile(join(ws, "notes", "[draft", "review.md"), "sample\n");
  await writeFile(join(ws, "notes", "README.md"), "sample\n");
  await writeFile(join(ws, "notes", "release..notes.md"), "sample\n");
  await writeFile(join(ws, "notes", "release,..,notes.md"), "sample\n");
  await writeFile(join(ws, "src", "account.ts"), "sample\n");
  await writeFile(join(ws, "draft.txt"), "sample\n");
  await writeFile(join(ws, "a,b.txt"), "sample\n");
  await writeFile(join(outside, "secret.txt"), "secret\n");
  await writeFile(join(shared, "guide.md"), "sample\n");
  // 이름이 ~로 시작하는 폴더와, 설치본이 패턴 글자로 보지 않는 글자(!, ], }, \)가 든 폴더
  await mkdir(join(ws, "~drafts"));
  await writeFile(join(ws, "~drafts", "review.md"), "sample\n");
  await mkdir(join(ws, "~", "x"), { recursive: true });
  await writeFile(join(ws, "~$report.xlsx"), "sample\n");
  for (const odd of ["notes!", "a]b", "a}b", "a\\b"]) {
    await mkdir(join(ws, odd, "sub"), { recursive: true });
    await writeFile(join(ws, odd, "sub", "review.md"), "sample\n");
  }
  // 작업 폴더 안에 있지만 밖을 가리키는 링크
  await symlink(outside, join(ws, "out"));
  for (const odd of ["out!", "out]", "out}", "out\\", "~link"]) {
    await symlink(outside, join(ws, odd));
  }
  // 맨 위의 이름은 밖을 가리키는 링크이고, 하위 폴더에 같은 이름의 일반 파일이 있다(9차 리뷰의 반례).
  await mkdir(join(ws, "packages", "demo"), { recursive: true });
  for (const name of ["Important!.md", "README.md"]) {
    await writeFile(join(ws, "packages", "demo", name), "sample\n");
    await symlink(join(outside, "secret.txt"), join(ws, name));
  }
  const real: PermissionContext = {
    scope: { ...EMPTY, read: [shared] },
    workspace: ws,
    resolve: realPathOf,
  };
  const decide = (name: string, input: Record<string, unknown>) =>
    answerPermission({ id: "p", name, input }, real).decision.behavior;
  // "해석하지 않음"은 패턴 글자가 나온 뒤를 읽지 않아 허용하는 줄이다. 그 뒤가 무엇이든 찾은 파일을 거르기만 한다.
  const rows: [string, string, Record<string, unknown>, "allow" | "deny"][] = [
    // 찾기 시작하는 폴더(path)는 패턴과 따로, 글자 그대로의 경로로 본다.
    [
      "패턴 글자가 든 폴더 이름의 path(Glob)",
      "Glob",
      { pattern: "*.md", path: "notes/[draft" },
      "allow",
    ],
    [
      "패턴 글자가 든 폴더 이름의 path(Grep)",
      "Grep",
      { pattern: "sample", path: "notes/[draft", glob: "*.md" },
      "allow",
    ],
    [
      "/로 시작하는 Grep의 glob",
      "Grep",
      { pattern: "sample", path: ".", glob: "/src/*.ts" },
      "allow",
    ],
    ["중괄호 갈래에 .이 든 Glob 패턴", "Glob", { pattern: "notes/{.,README}.{md,}" }, "allow"],
    [
      "중괄호 갈래에 .이 든 Grep의 glob",
      "Grep",
      { pattern: "sample", glob: "notes/{.,README}.{md,}" },
      "allow",
    ],
    ["작업 폴더로 풀리는 path notes/..", "Grep", { pattern: "sample", path: "notes/.." }, "allow"],
    [
      "상대 패턴은 해석하지 않음: path 뒤의 ../*.md",
      "Glob",
      { pattern: "../*.md", path: "notes/[draft" },
      "allow",
    ],
    // 이름에 든 .., 쉼표, 집합 글자
    [
      "이름에 ..이 든 파일의 절대 경로",
      "Glob",
      { pattern: `${ws}/notes/release..notes.md` },
      "allow",
    ],
    ["이름에 ..이 든 파일의 절대 패턴", "Glob", { pattern: `${ws}/*/release..notes.md` }, "allow"],
    ["이름에 ..이 든 파일의 상대 경로", "Glob", { pattern: "notes/release..notes.md" }, "allow"],
    ["이름에 ..이 든 파일의 상대 패턴", "Glob", { pattern: "*/release..notes.md" }, "allow"],
    ["이름에 ..이 든 패턴 성분", "Glob", { pattern: "notes/*..md" }, "allow"],
    ["쉼표가 든 이름의 상대 패턴", "Glob", { pattern: "*/release,..,notes.md" }, "allow"],
    ["쉼표가 든 이름의 절대 패턴", "Glob", { pattern: `${ws}/*/release,..,notes.md` }, "allow"],
    [
      "쉼표가 든 이름의 고정 절대 경로",
      "Glob",
      { pattern: `${ws}/notes/release,..,notes.md` },
      "allow",
    ],
    ["쉼표가 든 이름의 Read", "Read", { file_path: "notes/release,..,notes.md" }, "allow"],
    ["이스케이프한 쉼표가 든 이름", "Glob", { pattern: "*/release\\,..\\,notes.md" }, "allow"],
    ["쉼표가 든 고정 이름", "Glob", { pattern: "a,b.txt" }, "allow"],
    ["상위 이동이 없는 중괄호 선택", "Glob", { pattern: "{notes,docs}/*.md" }, "allow"],
    ["중괄호 안의 이스케이프한 쉼표", "Glob", { pattern: "notes/{x\\,..,y}/*.md" }, "allow"],
    ["갈래 뒤에 ..이 이어 붙은 선택", "Glob", { pattern: "notes/{b,c}.." }, "allow"],
    ["집합 안의 쉼표와 ..이 든 선택", "Glob", { pattern: "notes/{v[1,..,3],report.md}" }, "allow"],
    [
      "[a{,}]를 11번 이은 이름 거르개",
      "Grep",
      { pattern: "x", glob: `${"[a{,}]".repeat(11)}.md` },
      "allow",
    ],
    ["쉼표 하나의 집합", "Glob", { pattern: "notes/[,]*.md" }, "allow"],
    ["첫 ]가 글자인 집합", "Glob", { pattern: "notes/v[]1,].md" }, "allow"],
    ["집합 안의 /와 ..", "Glob", { pattern: "notes/[/..]x.md" }, "allow"],
    ["부정 집합 뒤의 선택", "Glob", { pattern: "notes/[!]/{..,x}/y]" }, "allow"],
    ["집합 안의 역슬래시", "Glob", { pattern: "notes/[\\]].md" }, "allow"],
    // 경로와 절대 패턴의 시작 폴더에 든 ..은 실제 경로로 푼다.
    ["작업 폴더 안 파일로 풀리는 상대 경로", "Read", { file_path: "notes/../draft.txt" }, "allow"],
    ["작업 폴더 안 파일의 절대 경로 Glob", "Glob", { pattern: join(ws, "draft.txt") }, "allow"],
    ["작업 폴더 안 폴더의 절대 Glob 패턴", "Glob", { pattern: `${ws}/notes/*.txt` }, "allow"],
    ["상대 패턴은 해석하지 않음: notes/../*.txt", "Glob", { pattern: "notes/../*.txt" }, "allow"],
    [
      "풀면 작업 폴더인 절대 패턴의 시작 폴더",
      "Glob",
      { pattern: `${ws}/notes/../*.txt` },
      "allow",
    ],
    // 링크 뒤의 ..는 링크가 가리키는 곳의 부모다(운영체제의 차례). out/..은 root이므로 이 경로는 작업 폴더 안이다.
    ["링크 뒤의 ..로 작업 폴더에 돌아옴", "Read", { file_path: "out/../ws/draft.txt" }, "allow"],
    ["더 읽을 폴더의 절대 Glob 패턴", "Glob", { pattern: `${shared}/*.md` }, "allow"],
    // 패턴 글자가 나온 뒤는 해석하지 않는다.
    ["해석하지 않음: a 뒤 갈래의 ..", "Glob", { pattern: "a/{..,b}/x" }, "allow"],
    ["해석하지 않음: 패턴 뒤의 ..", "Glob", { pattern: "*/../x" }, "allow"],
    ["해석하지 않음: 패턴 성분 뒤 갈래의 ..", "Glob", { pattern: "a*/{..,b}/x" }, "allow"],
    ["해석하지 않음: 뒤 갈래의 ..", "Glob", { pattern: "notes/{b,..}/../x" }, "allow"],
    [
      "해석하지 않음: ../로 시작하는 갈래",
      "Glob",
      { pattern: "notes/{../../outside,b}/*" },
      "allow",
    ],
    ["해석하지 않음: 절대 패턴 뒤의 ..", "Glob", { pattern: `${ws}/*/../../outside/*` }, "allow"],
    [
      "해석하지 않음: 절대 패턴의 중괄호 안 ..",
      "Glob",
      { pattern: `${ws}/{..,notes}/*.txt` },
      "allow",
    ],
    ["해석하지 않음: 이스케이프한 ..", "Glob", { pattern: "*/\\.\\./\\.\\./outside/*" }, "allow"],
    ["해석하지 않음: 갈래가 하나뿐인 {..}", "Glob", { pattern: "{..}/x" }, "allow"],
    ["해석하지 않음: 이어 붙여 ..가 되는 선택", "Glob", { pattern: "notes/{.,x}./y" }, "allow"],
    ["해석하지 않음: 빈 갈래와 이어 붙는 선택", "Glob", { pattern: "*/{,.}." }, "allow"],
    ["해석하지 않음: 중첩한 중괄호의 ..", "Glob", { pattern: "notes/{x,{..,y}}/z" }, "allow"],
    ["해석하지 않음: 짝이 없는 중괄호", "Glob", { pattern: "notes/{x/{..,b}/y" }, "allow"],
    ["해석하지 않음: 집합 밖의 갈래 ..", "Glob", { pattern: "notes/[ab]/{..,x}/y" }, "allow"],
    ["해석하지 않음: 집합 쉼표 옆의 갈래 ..", "Glob", { pattern: "notes/{[,],..}/y" }, "allow"],
    ["해석하지 않음: 안쪽 선택의 갈래", "Glob", { pattern: "notes/{.{,.}}/q" }, "allow"],
    ["해석하지 않음: 닫히지 않은 집합", "Glob", { pattern: "notes/[ab" }, "allow"],
    ["해석하지 않음: 닫히지 않은 빈 집합", "Glob", { pattern: "notes/[]" }, "allow"],
    ["해석하지 않음: 끝에 홀로 남은 역슬래시", "Glob", { pattern: "notes/*\\" }, "allow"],
    [
      "해석하지 않음: 갈래가 2^11개인 선택",
      "Glob",
      { pattern: `notes/${"{a,b}".repeat(11)}.md` },
      "allow",
    ],
    ["해석하지 않음: 긴 패턴", "Glob", { pattern: `notes/*${"a".repeat(5000)}` }, "allow"],
    [
      "해석하지 않음: 깊게 겹친 중괄호",
      "Glob",
      { pattern: `notes/${"{a,".repeat(40)}b${"}".repeat(40)}` },
      "allow",
    ],
    [
      "해석하지 않음: 갈래 하나짜리 중괄호를 깊게 겹침",
      "Glob",
      { pattern: `notes/${"{".repeat(40)}a${"}".repeat(40)}` },
      "allow",
    ],
    // Grep의 glob은 해석하지 않는다. path만 본다.
    [
      "해석하지 않음: Grep의 glob ../*",
      "Grep",
      { pattern: "x", path: "notes", glob: "../*" },
      "allow",
    ],
    [
      "해석하지 않음: Grep의 glob ../../*",
      "Grep",
      { pattern: "x", path: "notes", glob: "../../*" },
      "allow",
    ],
    ["해석하지 않음: Grep의 glob /etc/*", "Grep", { pattern: "x", glob: "/etc/*" }, "allow"],
    ["해석하지 않음: Grep의 glob {..,x}/*", "Grep", { pattern: "x", glob: "{..,x}/*" }, "allow"],
    ["해석하지 않음: Grep의 glob ~/x/*", "Grep", { pattern: "x", glob: "~/x/*" }, "allow"],
    // 패턴 맨 앞의 ~는 홈이 아니라 이름의 글자다. 상대 패턴이므로 path(없으면 작업 폴더)만 본다.
    ["~로 시작하는 이름 거르개", "Glob", { pattern: "~$*.xlsx", path: "." }, "allow"],
    ["~로 시작하는 폴더의 상대 패턴", "Glob", { pattern: "~drafts/*.md" }, "allow"],
    ["~ 폴더의 상대 패턴", "Glob", { pattern: "~/x/*" }, "allow"],
    ["~로 시작하는 패턴 성분", "Glob", { pattern: "~*/x" }, "allow"],
    // 설치본의 패턴 글자는 *, ?, [, { 넷이다. 다른 글자가 든 폴더 이름은 절대 패턴의 시작 폴더에 든다.
    ["!가 든 폴더의 절대 패턴", "Glob", { pattern: `${ws}/notes!/sub/*.md` }, "allow"],
    ["]가 든 폴더의 절대 패턴", "Glob", { pattern: `${ws}/a]b/sub/*.md` }, "allow"],
    ["}가 든 폴더의 절대 패턴", "Glob", { pattern: `${ws}/a}b/sub/*.md` }, "allow"],
    ["역슬래시가 든 폴더의 절대 패턴", "Glob", { pattern: `${ws}/a\\b/sub/*.md` }, "allow"],
    // 상대 패턴은 찾는 폴더를 옮기지 않는다. path(없으면 작업 폴더)만 보고 패턴은 읽지 않는다. 9차 리뷰의 반례는
    // 맨 위의 같은 이름이 밖을 가리키는 링크여도 하위 폴더의 일반 파일을 찾는 검색이다.
    [
      "상대 패턴은 해석하지 않음: 맨 위가 링크인 Important!.md",
      "Glob",
      { pattern: "Important!.md" },
      "allow",
    ],
    [
      "상대 패턴은 해석하지 않음: 맨 위가 링크인 README.md",
      "Glob",
      { pattern: "README.md" },
      "allow",
    ],
    // 절대 패턴은 실행 도구와 같은 방법으로 시작 폴더를 얻는다. 패턴 글자가 없으면 마지막 성분 앞까지다.
    [
      "맨 위가 링크인 이름의 절대 경로(시작 폴더는 작업 폴더)",
      "Glob",
      { pattern: `${ws}/README.md` },
      "allow",
    ],
    ["하위 폴더 파일의 절대 경로", "Glob", { pattern: `${ws}/notes/README.md` }, "allow"],
    ["더 읽을 폴더 파일의 절대 경로", "Glob", { pattern: `${shared}/guide.md` }, "allow"],
    // 절대 패턴의 시작 폴더가 범위 밖으로 풀리면 거부한다.
    ["루트의 이름 패턴", "Glob", { pattern: "/*.md" }, "deny"],
    ["루트의 파일 경로", "Glob", { pattern: "/README.md" }, "deny"],
    ["부모가 밖을 가리키는 링크인 절대 경로", "Glob", { pattern: `${ws}/out/secret.txt` }, "deny"],
    [
      "부모가 !가 든 밖을 가리키는 링크인 절대 경로",
      "Glob",
      { pattern: `${ws}/out!/secret.txt` },
      "deny",
    ],
    [
      "상대 패턴은 해석하지 않음: ../outside/*.txt",
      "Glob",
      { pattern: "../outside/*.txt" },
      "allow",
    ],
    ["상대 패턴은 해석하지 않음: ../*.txt", "Glob", { pattern: "../*.txt" }, "allow"],
    ["범위 밖의 절대 패턴", "Glob", { pattern: `${outside}/*.txt` }, "deny"],
    ["루트에서 시작하는 절대 패턴", "Glob", { pattern: "/*/x" }, "deny"],
    ["상대 패턴은 해석하지 않음: 링크 out/*.txt", "Glob", { pattern: "out/*.txt" }, "allow"],
    ["밖을 가리키는 링크를 거친 절대 패턴", "Glob", { pattern: `${ws}/out/*.txt` }, "deny"],
    [
      "상대 패턴은 해석하지 않음: 링크 out/a,{b,c}.txt",
      "Glob",
      { pattern: "out/a,{b,c}.txt" },
      "allow",
    ],
    [
      "상대 패턴은 해석하지 않음: 패턴 글자 없는 ../outside/secret.txt",
      "Glob",
      { pattern: "../outside/secret.txt" },
      "allow",
    ],
    ["패턴 글자 없는 범위 밖 절대 경로", "Glob", { pattern: `${outside}/secret.txt` }, "deny"],
    [
      "상대 패턴은 해석하지 않음: path 뒤에 이어 밖으로 가는 앞부분",
      "Glob",
      { pattern: "../../outside/*.txt", path: "notes" },
      "allow",
    ],
    [
      "상대 패턴은 해석하지 않음: 패턴 글자가 든 path 뒤에 이어 밖으로 가는 경로",
      "Glob",
      { pattern: "../../../outside/secret.txt", path: "notes/[draft" },
      "allow",
    ],
    [
      "상대 패턴은 해석하지 않음: 패턴 글자가 든 path 뒤에 이어 밖으로 가는 앞부분",
      "Glob",
      { pattern: "../../../outside/*.txt", path: "notes/[draft" },
      "allow",
    ],
    ["상대 패턴은 해석하지 않음: 링크 ~link/*.txt", "Glob", { pattern: "~link/*.txt" }, "allow"],
    // 설치본이 패턴 글자로 보지 않는 글자는 절대 패턴의 시작 폴더에 든다.
    [
      "!가 든 이름의 밖을 가리키는 링크(절대 패턴)",
      "Glob",
      { pattern: `${ws}/out!/*.txt` },
      "deny",
    ],
    ["상대 패턴은 해석하지 않음: 링크 out!/*.txt", "Glob", { pattern: "out!/*.txt" }, "allow"],
    [
      "]가 든 이름의 밖을 가리키는 링크(절대 패턴)",
      "Glob",
      { pattern: `${ws}/out]/*.txt` },
      "deny",
    ],
    ["상대 패턴은 해석하지 않음: 링크 out]/*.txt", "Glob", { pattern: "out]/*.txt" }, "allow"],
    [
      "}가 든 이름의 밖을 가리키는 링크(절대 패턴)",
      "Glob",
      { pattern: `${ws}/out}/*.txt` },
      "deny",
    ],
    ["상대 패턴은 해석하지 않음: 링크 out}/*.txt", "Glob", { pattern: "out}/*.txt" }, "allow"],
    [
      "역슬래시가 든 이름의 밖을 가리키는 링크(절대 패턴)",
      "Glob",
      { pattern: `${ws}/out\\/*.txt` },
      "deny",
    ],
    ["상대 패턴은 해석하지 않음: 링크 out\\/*.txt", "Glob", { pattern: "out\\/*.txt" }, "allow"],
    // path가 범위 밖이면 패턴과 상관없이 거부한다.
    ["범위 밖의 path(Glob)", "Glob", { pattern: "*.txt", path: outside }, "deny"],
    ["범위 밖의 상대 path(Glob)", "Glob", { pattern: "*", path: "../outside" }, "deny"],
    [
      "범위 밖의 path와 작업 폴더의 절대 패턴",
      "Glob",
      { pattern: `${ws}/*.md`, path: outside },
      "deny",
    ],
    ["범위 밖의 path(Grep)", "Grep", { pattern: "x", path: outside, glob: "*.md" }, "deny"],
    [
      "범위 밖의 path와 안을 가리키는 glob",
      "Grep",
      { pattern: "x", path: outside, glob: `${ws}/*` },
      "deny",
    ],
    ["밖을 가리키는 링크인 path(Glob)", "Glob", { pattern: "*.txt", path: "out" }, "deny"],
    ["밖을 가리키는 링크인 path(Grep)", "Grep", { pattern: "secret", path: "out" }, "deny"],
    [
      "작업 폴더 밖으로 풀리는 path notes/../..",
      "Grep",
      { pattern: "x", path: "notes/../.." },
      "deny",
    ],
    ["홈으로 시작하는 path(Grep)", "Grep", { pattern: "x", path: "~/x" }, "deny"],
    ["홈으로 시작하는 path(Glob)", "Glob", { pattern: "*.md", path: "~/x" }, "deny"],
    ["빈 Grep path", "Grep", { pattern: "sample", path: "" }, "deny"],
    // 파일 도구의 경로
    ["홈으로 시작하는 파일 경로", "Read", { file_path: "~/x" }, "deny"],
    ["밖을 가리키는 링크를 거친 경로", "Read", { file_path: "notes/../out/secret.txt" }, "deny"],
    ["링크 뒤의 ..로 밖에 닿음", "Read", { file_path: "out/../outside/secret.txt" }, "deny"],
    ["없는 폴더 뒤의 ..", "Read", { file_path: "nope/../draft.txt" }, "deny"],
  ];
  for (const [what, name, input, expected] of rows) {
    assert.equal(decide(name, input), expected, what);
  }
  // 풀어 준 경로가 정규 형태가 아니면(.. 성분이 남음) 풀 수 없는 것으로 보고 거부한다.
  const literal: PermissionContext = { scope: EMPTY, workspace: ws, resolve: (path) => path };
  for (const [name, input] of [
    ["Read", { file_path: "notes/../../outside/secret.txt" }],
    ["Glob", { pattern: `${ws}/notes/../*.md` }],
  ] as const) {
    assert.equal(
      answerPermission({ id: "p", name, input }, literal).decision.behavior,
      "deny",
      `${name} ${JSON.stringify(input)}`,
    );
  }
});

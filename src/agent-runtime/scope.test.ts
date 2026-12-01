// 권한 범위의 정규 형태, 보호하는 폴더, 연결 설정의 환경 변수, 지원 표를 본다. 폴더는 임시 폴더에 지어낸다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RuntimeError } from "./errors.ts";
import * as runtimeModule from "./index.ts";
import {
  checkProtectedPaths,
  fillToolEnv,
  findProtectedTouch,
  matchSupport,
  normalizeScope,
  realPathOf,
  type SupportRow,
} from "./scope.ts";
import type { Scope } from "./types.ts";

/** 임시 폴더를 만들고 실제 경로를 돌려준다. macOS의 임시 폴더는 심볼릭 링크를 거치므로 실제 경로로 푼다. */
function makeRoot(): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), "ai-butler-test-scope-")));
}

function dirs(root: string, ...names: string[]): string[] {
  return names.map((name) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  });
}

const EMPTY: Scope = { read: [], write: [], commands: "none", network: "none", tools: [] };

const isCode = (code: string, target?: string | null) => (error: unknown) =>
  error instanceof RuntimeError &&
  error.code === code &&
  (target === undefined || error.target === target);

test("AR14 normalizeScope는 순서와 표기만 다른 두 범위를 같은 값으로 만든다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [a, b, c] = dirs(root, "a", "b", "c") as [string, string, string];
  symlinkSync(b, join(root, "link-to-b"));
  const first: Scope = {
    read: [a, join(root, "link-to-b"), join(a, "inner"), `${c}/`],
    write: [join(root, "x", "..", "c")],
    commands: "sandboxed",
    network: ["Example.COM", "api.example.com", "example.com"],
    tools: [
      {
        name: "zeta",
        connection: {
          type: "stdio",
          command: "node",
          args: ["z.ts"],
          env: { TOKEN: { env: "EX_ZETA" }, MODE: "ex" },
        },
      },
      {
        name: "alpha",
        connection: { type: "http", url: "http://127.0.0.1:9/ex", headers: { B: "2", A: "1" } },
      },
    ],
  };
  const second: Scope = {
    read: [`${c}`, b, a, a],
    write: [c],
    commands: "sandboxed",
    network: ["api.EXAMPLE.com", "example.com"],
    tools: [
      {
        name: "alpha",
        connection: { headers: { A: "1", B: "2" }, url: "http://127.0.0.1:9/ex", type: "http" },
      },
      {
        name: "zeta",
        connection: {
          env: { MODE: "ex", TOKEN: { env: "EX_ZETA" } },
          args: ["z.ts"],
          command: "node",
          type: "stdio",
        },
      },
    ],
  };
  const left = normalizeScope(first);
  const right = normalizeScope(second);
  assert.deepEqual(left, right);
  assert.equal(JSON.stringify(left), JSON.stringify(right));
  assert.deepEqual(left.read, [a, b, c]);
  assert.deepEqual(left.network, ["api.example.com", "example.com"]);
  assert.deepEqual(
    left.tools.map((tool) => tool.name),
    ["alpha", "zeta"],
  );
});

test("정규 형태는 겹치는 경로 가운데 바깥 것만 남기고, 이름의 앞부분만 같은 형제는 둘 다 남긴다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [a, inner, ab] = dirs(root, "a", "a/inner", "ab") as [string, string, string];
  const normalized = normalizeScope({ ...EMPTY, read: [inner, ab, a], write: [inner, inner] });
  assert.deepEqual(normalized.read, [a, ab]);
  assert.deepEqual(normalized.write, [inner]);
});

test("정규 형태는 연결 설정의 환경 변수 참조를 그대로 두고 값을 읽지 않으며, 값을 바로 돌려준다", (t) => {
  const name = "AI_BUTLER_TEST_SCOPE_EX";
  process.env[name] = "ex-value-not-real";
  t.after(() => {
    delete process.env[name];
  });
  const scope: Scope = {
    ...EMPTY,
    tools: [
      {
        name: "ex",
        connection: {
          type: "stdio",
          command: "node",
          env: { A: { env: name }, B: { env: "AI_BUTLER_TEST_SCOPE_MISSING" } },
        },
      },
    ],
  };
  const normalized = normalizeScope(scope);
  assert.ok(!(normalized instanceof Promise));
  assert.deepEqual(normalized.tools[0]?.connection, {
    type: "stdio",
    command: "node",
    env: { A: { env: name }, B: { env: "AI_BUTLER_TEST_SCOPE_MISSING" } },
  });
  assert.ok(!JSON.stringify(normalized).includes("ex-value-not-real"));
  assert.equal(runtimeModule.normalizeScope, normalizeScope);
});

test("정규 형태는 아직 없는 폴더를 있는 데까지 풀어 적고, 가리키는 곳이 없는 심볼릭 링크는 그 링크가 가리키는 곳으로 푼다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [real] = dirs(root, "real") as [string];
  symlinkSync(real, join(root, "via"));
  symlinkSync(join(root, "target-not-yet"), join(root, "dangling"));
  assert.equal(realPathOf(join(root, "via", "new", "deeper")), join(real, "new", "deeper"));
  assert.equal(realPathOf(join(root, "dangling", "x")), join(root, "target-not-yet", "x"));
  symlinkSync(join(root, "loop-b"), join(root, "loop-a"));
  symlinkSync(join(root, "loop-a"), join(root, "loop-b"));
  assert.throws(() => realPathOf(join(root, "loop-a", "x")), isCode("invalid_argument"));
});

test("실제 경로는 운영체제가 따라가는 차례대로 풀어, 링크 뒤의 ..는 링크가 가리키는 곳의 부모이고 풀 수 없는 경로는 거부한다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [ws, deep] = dirs(root, "ws", "far/deep/dir");
  const wsDir = ws as string;
  symlinkSync(deep as string, join(wsDir, "link"));
  writeFileSync(join(wsDir, "file.txt"), "지어낸 내용");
  // 글자로 먼저 접으면 ws/x가 되지만, 운영체제는 링크가 가리키는 far/deep/dir의 부모로 간다.
  assert.equal(realPathOf(`${wsDir}/link/../x`), join(root, "far/deep/x"));
  assert.equal(realPathOf(`${wsDir}/link/../../deep/./dir`), deep);
  assert.equal(realPathOf(`${wsDir}/./sub/new.txt`), join(wsDir, "sub/new.txt"));
  // 상대 링크 안의 ..도 링크가 있는 자리에서 푼다.
  symlinkSync("../far/deep", join(wsDir, "rel"));
  assert.equal(realPathOf(`${wsDir}/rel/dir`), deep);
  for (const bad of [`${wsDir}/missing/../x`, `${wsDir}/file.txt/x`, "relative/path"]) {
    assert.throws(() => realPathOf(bad), isCode("invalid_argument"), bad);
  }
  symlinkSync(join(root, "nowhere"), join(wsDir, "dangling"));
  assert.throws(() => realPathOf(`${wsDir}/dangling/../x`), isCode("invalid_argument"));
});

test("B08 파일이나 파일을 가리키는 링크 뒤에 성분(.., ., 이름)이나 끝 슬래시가 더 있는 경로는 운영체제처럼 ENOTDIR로 거부한다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [ws, far] = dirs(root, "ws", "far");
  const wsDir = ws as string;
  writeFileSync(join(far as string, "secret.txt"), "지어낸 내용");
  writeFileSync(join(wsDir, "file.txt"), "지어낸 내용");
  symlinkSync(join(far as string, "secret.txt"), join(wsDir, "to-file"));
  symlinkSync("../far/secret.txt", join(wsDir, "rel-file"));
  for (const bad of [
    `${wsDir}/to-file/..`,
    `${wsDir}/to-file/../x`,
    `${wsDir}/rel-file/..`,
    `${wsDir}/to-file/.`,
    `${wsDir}/to-file/`,
    `${wsDir}/file.txt/..`,
    `${wsDir}/file.txt/.`,
    `${wsDir}/file.txt/`,
    `${wsDir}/file.txt/x`,
  ]) {
    assert.throws(() => realPathOf(bad), isCode("invalid_argument"), bad);
  }
  // 끝에 있는 파일과 파일 링크는 그대로 푼다.
  assert.equal(realPathOf(`${wsDir}/to-file`), join(far as string, "secret.txt"));
  assert.equal(realPathOf(`${wsDir}/file.txt`), join(wsDir, "file.txt"));
  // 폴더 뒤의 끝 슬래시와 .은 받는다.
  assert.equal(realPathOf(`${wsDir}/`), wsDir);
  assert.equal(realPathOf(`${wsDir}/.`), wsDir);
});

test("범위의 폴더 이름에 권한 규칙의 패턴 글자가 들었거나 도메인이 호스트 이름 꼴이 아니면 invalid_argument다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of [
    "star*",
    "q?",
    "br[a]",
    "c{u}",
    "p(x)",
    "bang!",
    "back\\slash",
    "tab\tname",
  ]) {
    const [dir] = dirs(root, name);
    assert.throws(
      () => normalizeScope({ ...EMPTY, read: [dir as string] }),
      isCode("invalid_argument"),
      name,
    );
  }
  // 링크의 이름은 평범해도 가리키는 곳에 패턴 글자가 있으면 거부한다.
  const [starred] = dirs(root, "real*dir");
  symlinkSync(starred as string, join(root, "plain"));
  assert.throws(
    () => normalizeScope({ ...EMPTY, write: [join(root, "plain")] }),
    isCode("invalid_argument"),
  );
  for (const domain of [
    "*",
    "*.example.test",
    "example.test:443",
    "example.test.",
    "exa_mple.test",
    "https://example.test",
    "[::1]",
    "example.test/path",
    "-bad.test",
  ]) {
    assert.throws(
      () => normalizeScope({ ...EMPTY, network: [domain] }),
      isCode("invalid_argument"),
      domain,
    );
  }
  assert.deepEqual(
    normalizeScope({ ...EMPTY, network: ["API.Example.test", "localhost"] }).network,
    ["api.example.test", "localhost"],
  );
  const [spaced] = dirs(root, "extra read 1");
  assert.deepEqual(normalizeScope({ ...EMPTY, read: [spaced as string] }).read, [spaced]);
});

test("연결 설정의 이름이 __proto__여도 그 이름의 칸으로 남고, 물려받은 이름이나 글이 아닌 값은 없는 환경 변수다", () => {
  const env = JSON.parse('{"__proto__": {"env": "EX_PROTO"}, "PLAIN": "값"}') as Record<
    string,
    never
  >;
  const scope = normalizeScope({
    ...EMPTY,
    tools: [{ name: "ex", connection: { type: "stdio", command: "/bin/ex", env } }],
  });
  const normalized = scope.tools[0]?.connection;
  assert.ok(normalized?.type === "stdio");
  assert.deepEqual(Object.keys(normalized.env ?? {}), ["PLAIN", "__proto__"]);
  assert.ok(Object.hasOwn(normalized.env ?? {}, "__proto__"));
  const filled = fillToolEnv(scope.tools, { EX_PROTO: "지어낸 값" })[0]?.connection;
  assert.ok(filled?.type === "stdio");
  assert.equal(Object.getOwnPropertyDescriptor(filled.env, "__proto__")?.value, "지어낸 값");
  for (const missing of ["toString", "constructor", "hasOwnProperty"]) {
    const tools = normalizeScope({
      ...EMPTY,
      tools: [
        {
          name: "ex",
          connection: { type: "stdio", command: "/bin/ex", env: { A: { env: missing } } },
        },
      ],
    }).tools;
    assert.throws(() => fillToolEnv(tools, {}), isCode("missing_env", missing), missing);
  }
  const tools = normalizeScope({
    ...EMPTY,
    tools: [
      {
        name: "ex",
        connection: { type: "http", url: "http://ex.test", headers: { H: { env: "N" } } },
      },
    ],
  }).tools;
  assert.throws(
    () => fillToolEnv(tools, { N: 7 } as unknown as Record<string, string>),
    isCode("missing_env", "N"),
  );
  const inherited = Object.create({ env: "EX_INHERITED" }) as Record<string, unknown>;
  inherited.other = "x";
  assert.throws(
    () =>
      normalizeScope({
        ...EMPTY,
        tools: [
          {
            name: "ex",
            connection: { type: "stdio", command: "/bin/ex", env: { A: inherited as never } },
          },
        ],
      }),
    isCode("invalid_argument"),
  );
});

test("범위의 모양이 계약과 다르면 정규 형태로 바꾸지 않고 invalid_argument를 낸다", () => {
  const bad: [string, unknown][] = [
    ["상대 경로", { ...EMPTY, read: ["relative/dir"] }],
    ["빈 경로", { ...EMPTY, write: [""] }],
    ["명령 실행의 값", { ...EMPTY, commands: "any" }],
    ["빈 도메인 목록", { ...EMPTY, network: [] }],
    ["빈 도메인", { ...EMPTY, network: [""] }],
    ["네트워크의 값", { ...EMPTY, network: "some" }],
    [
      "같은 이름의 도구",
      {
        ...EMPTY,
        tools: [
          { name: "ex", connection: { type: "stdio", command: "a" } },
          { name: "ex", connection: { type: "stdio", command: "b" } },
        ],
      },
    ],
    ["연결 방식", { ...EMPTY, tools: [{ name: "ex", connection: { type: "ws", url: "x" } }] }],
    [
      "환경 변수 참조의 모양",
      {
        ...EMPTY,
        tools: [
          {
            name: "ex",
            connection: { type: "stdio", command: "a", env: { A: { env: "X", value: "y" } } },
          },
        ],
      },
    ],
    ["도구 목록이 아님", { ...EMPTY, tools: "ex" }],
  ];
  for (const [name, scope] of bad) {
    assert.throws(() => normalizeScope(scope as Scope), isCode("invalid_argument"), name);
  }
});

test("AR3 범위의 폴더가 보호하는 폴더와 같거나, 그 안이거나, 그것을 품거나, 그리로 가는 심볼릭 링크이면 그 폴더와 함께 protected_path다", (t) => {
  const root = makeRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, claude, paseo, outside] = dirs(
    root,
    "butler",
    "personal/claude",
    "personal/paseo",
    "outside",
  ) as [string, string, string, string];
  dirs(root, "butler/workspaces/other-task", "personal/claude/projects");
  symlinkSync(claude, join(outside, "to-claude"));
  symlinkSync(join(claude, "not-yet"), join(outside, "dangling-into-claude"));
  // 아직 없는 개인 설정 폴더도 보호한다. 대소문자만 바꾼 경로로 빠져나가지 못한다.
  const personalDirs = [claude, paseo, join(root, "personal", "codex-not-yet")];
  const touching: [string, string][] = [
    ["같음", home],
    ["안", join(claude, "projects")],
    ["품음", join(root, "personal")],
    ["심볼릭 링크", join(outside, "to-claude")],
    ["가리키는 곳이 없는 링크", join(outside, "dangling-into-claude")],
    ["둘째 개인 설정 폴더", join(paseo, "sub")],
    ["다른 작업의 작업 폴더", join(home, "workspaces", "other-task")],
    ["대소문자만 다름", join(root, "BUTLER", "data")],
    ["없는 보호 폴더를 대소문자만 바꿈", join(root, "personal", "CODEX-NOT-YET", "x")],
  ];
  for (const [name, folder] of touching) {
    for (const item of ["read", "write"] as const) {
      assert.throws(
        () =>
          checkProtectedPaths({
            scope: { read: [], write: [], [item]: [outside, folder] },
            butlerHome: home,
            personalDirs,
          }),
        isCode("protected_path", folder),
        `${name} (${item})`,
      );
    }
  }
  // 개인 설정 폴더를 심볼릭 링크로 넘겨받아도 링크가 가리키는 실제 폴더를 보호한다.
  const [dotfiles] = dirs(root, "dotfiles/claude-real") as [string];
  symlinkSync(dotfiles, join(root, "personal", "claude-link"));
  assert.throws(
    () =>
      checkProtectedPaths({
        scope: { read: [join(dotfiles, "sub")], write: [] },
        butlerHome: home,
        personalDirs: [join(root, "personal", "claude-link")],
      }),
    isCode("protected_path", join(dotfiles, "sub")),
  );
  // 닿지 않는 폴더와 이름의 앞부분만 같은 형제는 받는다.
  const [sibling] = dirs(root, "butler-other") as [string];
  checkProtectedPaths({
    scope: { read: [outside, sibling], write: [join(outside, "new")] },
    butlerHome: home,
    personalDirs,
  });
});

test("AR3 보호하는 폴더의 견주기는 순수 함수이고 같음, 안, 품음을 모두 잡는다", () => {
  const guarded = ["/ex/home", "/ex/personal/claude"];
  const touch = (real: string) => findProtectedTouch([{ given: `given:${real}`, real }], guarded);
  assert.deepEqual(touch("/ex/home"), { folder: "given:/ex/home", protectedDir: "/ex/home" });
  assert.deepEqual(touch("/ex/personal/claude/x"), {
    folder: "given:/ex/personal/claude/x",
    protectedDir: "/ex/personal/claude",
  });
  assert.deepEqual(touch("/ex"), { folder: "given:/ex", protectedDir: "/ex/home" });
  assert.equal(touch("/ex/homes"), null);
  assert.equal(touch("/ex/personal/other"), null);
  assert.equal(touch("/elsewhere"), null);
});

test("AR3 연결 설정의 환경 변수를 채우는 함수는 없는 이름을 missing_env로 밝히고 오류의 글에 값을 넣지 않는다", () => {
  const tools: Scope["tools"] = [
    {
      name: "ex-stdio",
      connection: {
        type: "stdio",
        command: "node",
        args: ["ex.ts"],
        env: { KEY: { env: "EX_KEY" }, PLAIN: "ex-plain" },
      },
    },
    {
      name: "ex-http",
      connection: {
        type: "http",
        url: "http://127.0.0.1:9/ex",
        headers: { Auth: { env: "EX_AUTH" } },
      },
    },
  ];
  const env = { EX_KEY: "ex-key-value", EX_AUTH: "" };
  assert.deepEqual(fillToolEnv(tools, env), [
    {
      name: "ex-stdio",
      connection: {
        type: "stdio",
        command: "node",
        args: ["ex.ts"],
        env: { KEY: "ex-key-value", PLAIN: "ex-plain" },
      },
    },
    {
      name: "ex-http",
      connection: { type: "http", url: "http://127.0.0.1:9/ex", headers: { Auth: "" } },
    },
  ]);
  // 넘긴 범위는 바뀌지 않는다.
  assert.deepEqual(tools[0]?.connection, {
    type: "stdio",
    command: "node",
    args: ["ex.ts"],
    env: { KEY: { env: "EX_KEY" }, PLAIN: "ex-plain" },
  });
  assert.throws(
    () => fillToolEnv(tools, { EX_KEY: "ex-key-value" }),
    (error: unknown) =>
      isCode("missing_env", "EX_AUTH")(error) &&
      !(error as Error).message.includes("ex-key-value") &&
      (error as Error).message.includes("EX_AUTH"),
  );
});

const TABLE: SupportRow[] = [
  { commands: "none", network: "none", tools: false, folders: false },
  { commands: "none", network: "none", tools: true, folders: false },
  { commands: "sandboxed", network: "none", tools: false, folders: false },
  { commands: "none", network: "domains", tools: false, folders: true },
];

const TOOL = { name: "ex", connection: { type: "stdio", command: "node" } } as const;

test("AR2 범위를 지원 표의 줄에 맞춰 보고, 다섯 항목이 빈 범위는 바탕 줄에 맞는다", () => {
  assert.deepEqual(matchSupport(EMPTY, TABLE), { ok: true, row: TABLE[0] });
  assert.deepEqual(matchSupport({ ...EMPTY, tools: [TOOL] }, TABLE), { ok: true, row: TABLE[1] });
  assert.deepEqual(matchSupport({ ...EMPTY, commands: "sandboxed" }, TABLE), {
    ok: true,
    row: TABLE[2],
  });
  assert.deepEqual(matchSupport({ ...EMPTY, network: ["example.com"], read: ["/ex/r"] }, TABLE), {
    ok: true,
    row: TABLE[3],
  });
});

test("AR2 항목 하나하나는 표에 있어도 그 조합이 없으면 맞지 않고 어느 항목 때문인지 돌려준다", () => {
  const cases: [string, Scope, string][] = [
    ["샌드박스 명령과 추가 도구", { ...EMPTY, commands: "sandboxed", tools: [TOOL] }, "tools"],
    [
      "도메인과 샌드박스 명령",
      { ...EMPTY, commands: "sandboxed", network: ["example.com"] },
      "network",
    ],
    ["표에 없는 네트워크", { ...EMPTY, network: "any" }, "network"],
    ["도메인만, 폴더 없음", { ...EMPTY, network: ["example.com"] }, "write"],
    ["추가 도구와 더 읽을 폴더", { ...EMPTY, tools: [TOOL], read: ["/ex/r"] }, "read"],
    ["추가 도구와 더 쓸 폴더", { ...EMPTY, tools: [TOOL], write: ["/ex/w"] }, "write"],
  ];
  for (const [name, scope, item] of cases) {
    assert.deepEqual(matchSupport(scope, TABLE), { ok: false, item }, name);
  }
  assert.deepEqual(matchSupport(EMPTY, []), { ok: false, item: "commands" });
});

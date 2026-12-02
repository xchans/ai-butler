// 작업 9의 세션 띄우기를 본다. index.ts가 내보낸 것만 쓴다. 값은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  type FakeDriver,
  fakeDriver,
  openRuntime,
  type Runtime,
  RuntimeError,
  type Scope,
  type StartInput,
} from "./index.ts";
import {
  dbSnapshot,
  EMPTY_SCOPE,
  EXECUTION,
  makeHome,
  makeWorkspace,
  manualClock,
  sequentialIds,
  snapshot,
  startInput,
  storePath,
} from "./runtime-test-support.ts";

type Fixture = {
  readonly home: string;
  readonly driver: FakeDriver;
  readonly runtime: Runtime;
  readonly clock: ReturnType<typeof manualClock>;
  readonly personal: readonly [string, string];
  /** 홈과 개인 설정 폴더 밖의 지어낸 폴더를 둘 자리. cleanup이 치운다 */
  readonly scratch: (name: string) => string;
  readonly cleanup: () => Promise<void>;
};

/** 임시 홈, 지어낸 개인 설정 폴더 둘, 가짜 구동기, 연 런타임. */
function fixture(): Fixture {
  const { home, cleanup } = makeHome();
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "ai-butler-test-personal-")));
  const personal = [join(outside, "personal-a"), join(outside, "personal-b")] as const;
  for (const dir of personal) {
    mkdirSync(dir);
  }
  const clock = manualClock();
  const driver = fakeDriver({ personalDirs: personal, clock: clock.now });
  const runtime = openRuntime({ driver, home, clock: clock.now, newId: sequentialIds("entry") });
  return {
    home,
    driver,
    runtime,
    clock,
    personal,
    scratch: (name) => {
      const path = join(outside, "scratch", name);
      mkdirSync(path, { recursive: true });
      return path;
    },
    cleanup: async () => {
      await runtime.close();
      cleanup();
      rmSync(outside, { recursive: true, force: true });
    },
  };
}

/**
 * 거부를 본다. 같은 값으로 두 번 불러 둘 다 그 코드(와 대상)인지, 그 뒤 sessions와 보관한 것이 부르기 전과 같은지,
 * 구동기에 띄우기를 부르지 않았는지 본다.
 */
async function expectRefused(
  f: Fixture,
  input: StartInput,
  code: string,
  target?: string,
): Promise<void> {
  // sessions는 턴의 끝을 적을 수 있으므로 먼저 부른 뒤 잡는다. 구동기는 띄우기를 부르지 않았는지 본다.
  const sessions = await f.runtime.sessions();
  const before = snapshot(f.home);
  const launches = () => f.driver.calls.filter((call) => call.method === "launch").length;
  const calls = launches();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(f.runtime.start(input), (error: unknown) => {
      assert.ok(error instanceof RuntimeError, String(error));
      assert.equal(error.code, code, error.message);
      if (target !== undefined) {
        assert.equal(error.target, target, error.message);
      }
      return true;
    });
  }
  assert.equal(snapshot(f.home), before, "보관한 것이 바뀌었다");
  assert.deepEqual(await f.runtime.sessions(), sessions);
  assert.equal(launches(), calls, "구동기에 띄우기를 불렀다");
}

const scopeWith = (change: Partial<Scope>): Scope => ({ ...EMPTY_SCOPE, ...change });

test("AR1 start가 배정의 식별자, 팀원의 지침, 처음 지시, 작업 폴더, 권한 범위, 실행 설정을 구동기에 그대로 넘기고 세션을 돌려준다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const readDir = f.scratch("read");
    const input = startInput("as-ex-1", workspace, {
      teammate: { id: "tm-ex-9", name: "지어낸 이름", instructions: "  지어낸 지침\n둘째 줄 " },
      instruction: { id: "in-ex-1", text: " 지어낸 처음 지시\n" },
      scope: scopeWith({ read: [readDir] }),
      execution: { agent: "claude", model: "claude-opus-5-5", effort: "high" },
    });
    const session = await f.runtime.start(input);
    assert.deepEqual(session, {
      assignmentId: "as-ex-1",
      status: "running",
      startedAt: f.clock.iso(),
      lastSentAt: f.clock.iso(),
      instructionIds: ["in-ex-1"],
    });
    const [launch] = f.driver.launches;
    assert.ok(launch);
    assert.equal(launch.assignmentId, "as-ex-1");
    assert.deepEqual(launch.teammate, input.teammate);
    assert.deepEqual(launch.instruction, input.instruction);
    assert.equal(launch.workspace, workspace);
    assert.deepEqual(launch.scope, scopeWith({ read: [realpathSync.native(readDir)] }));
    assert.deepEqual(launch.execution, input.execution);
    assert.deepEqual(launch.tools, []);
    assert.equal(launch.home, f.home);
    assert.equal(dirname(launch.inbox), join(f.home, "agent-runtime", "inbox"));
    assert.equal(statSync(launch.inbox).mode & 0o777, 0o700);
    assert.equal(statSync(dirname(launch.inbox)).mode & 0o777, 0o700);
  } finally {
    await f.cleanup();
  }
});

test("AR2 다섯 항목이 모두 빈 범위는 작업 폴더만 열린 채로 그대로 구동기에 전달된다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-ex-1", makeWorkspace(f.home, "ws-1")));
    assert.deepEqual(f.driver.launches[0]?.scope, {
      read: [],
      write: [],
      commands: "none",
      network: "none",
      tools: [],
    });
  } finally {
    await f.cleanup();
  }
});

test("AR1 같은 배정으로 다시 부르면 세션이 늘지 않고 있던 세션을 돌려준다. 순서와 표기만 다른 범위도 같은 범위다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const a = f.scratch("a");
    const b = f.scratch("b");
    const first = await f.runtime.start(
      startInput("as-ex-1", workspace, { scope: scopeWith({ read: [a, b] }) }),
    );
    f.clock.advance(60_000);
    const again = await f.runtime.start(
      startInput("as-ex-1", workspace, { scope: scopeWith({ read: [`${b}/`, `${a}/./`] }) }),
    );
    assert.deepEqual(again, first);
    assert.equal(f.driver.launches.length, 1);
    assert.equal((await f.runtime.sessions()).length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR1 같은 배정에 다른 범위, 다른 팀원의 식별자, 다른 처음 지시, 다른 작업 폴더, 다른 실행 설정이면 conflict이고 그대로다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const other = makeWorkspace(f.home, "ws-2");
    const input = startInput("as-ex-1", workspace);
    await f.runtime.start(input);
    const changes: [string, Partial<StartInput>][] = [
      ["범위", { scope: scopeWith({ commands: "sandboxed" }) }],
      ["팀원의 식별자", { teammate: { ...input.teammate, id: "tm-ex-2" } }],
      ["처음 지시의 식별자", { instruction: { ...input.instruction, id: "in-ex-다른" } }],
      ["처음 지시의 글", { instruction: { ...input.instruction, text: "다른 처음 지시" } }],
      ["작업 폴더", { workspace: other }],
      ["실행 설정의 모델", { execution: { ...EXECUTION, model: "claude-opus-5-5" } }],
      ["실행 설정의 effort", { execution: { ...EXECUTION, effort: "high" } }],
    ];
    for (const [what, change] of changes) {
      await assert.doesNotReject(
        expectRefused(f, { ...input, ...change }, "conflict"),
        `${what}이 다른데 conflict가 아니다`,
      );
    }
    assert.equal(f.driver.launches.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR1 팀원의 이름과 지침만 다르면 있던 세션을 돌려주고 구동기가 받은 지침은 처음 것 그대로다", async () => {
  const f = fixture();
  try {
    const input = startInput("as-ex-1", makeWorkspace(f.home, "ws-1"));
    const first = await f.runtime.start(input);
    const again = await f.runtime.start({
      ...input,
      teammate: { ...input.teammate, name: "다른 이름", instructions: "다른 지침" },
    });
    assert.deepEqual(again, first);
    assert.equal(f.driver.launches.length, 1);
    assert.deepEqual(f.driver.launches[0]?.teammate, input.teammate);
  } finally {
    await f.cleanup();
  }
});

test("AR1 작업 폴더가 없거나, 정해진 자리가 아니거나, 밖을 가리키는 심볼릭 링크이거나, 끝내지 않은 다른 세션의 작업 폴더이면 invalid_workspace이고 그대로다", async () => {
  const f = fixture();
  const outside = mkdtempSync(join(tmpdir(), "ai-butler-test-outside-"));
  try {
    const used = makeWorkspace(f.home, "ws-used");
    await f.runtime.start(startInput("as-base", used));
    const nested = join(makeWorkspace(f.home, "ws-parent"), "child");
    mkdirSync(nested);
    const link = join(f.home, "workspaces", "ws-link");
    symlinkSync(outside, link);
    const homeLink = join(f.home, "workspaces", "ws-home");
    symlinkSync(f.home, homeLink);
    const cases: [string, string][] = [
      ["없는 폴더", join(f.home, "workspaces", "ws-없음")],
      ["workspaces 자체", join(f.home, "workspaces")],
      ["AI_BUTLER_HOME", f.home],
      ["한 층 더 아래", nested],
      ["밖의 폴더", outside],
      ["밖을 가리키는 링크", link],
      ["홈을 가리키는 링크", homeLink],
      ["상대 경로", "workspaces/ws-used"],
      ["끝내지 않은 다른 세션의 작업 폴더", used],
    ];
    for (const [what, workspace] of cases) {
      await assert.doesNotReject(
        expectRefused(f, startInput("as-ex-1", workspace), "invalid_workspace"),
        what,
      );
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
    await f.cleanup();
  }
});

test("AR1 같은 작업 폴더로 두 배정의 start를 동시에 불러도 하나만 뜬다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const results = await Promise.allSettled(
      ["as-ex-1", "as-ex-2", "as-ex-3"].map((id) => f.runtime.start(startInput(id, workspace))),
    );
    const started = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    assert.equal(started.length, 1);
    assert.equal(refused.length, 2);
    for (const result of refused) {
      assert.ok(result.reason instanceof RuntimeError);
      assert.equal(result.reason.code, "invalid_workspace");
    }
    assert.equal(f.driver.launches.length, 1);
    assert.equal((await f.runtime.sessions()).length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR2 지원 표에 맞지 않는 범위는 그 항목을 밝혀 unsupported_scope로 거부되고 세션이 생기지 않는다. 항목 하나하나는 표에 있어도 조합이 없으면 거부된다", async () => {
  const f = fixture();
  const base = mkdtempSync(join(tmpdir(), "ai-butler-test-scope-"));
  try {
    await f.runtime.start(startInput("as-base", makeWorkspace(f.home, "ws-base")));
    const workspace = makeWorkspace(f.home, "ws-1");
    const tool = {
      name: "ex_tool",
      connection: { type: "stdio" as const, command: "/지어낸/도구" },
    };
    // 기본 지원 표에는 샌드박스 명령, 추가 도구, 폴더, 도메인 목록이 저마다 있지만 아래 조합은 없다.
    const cases: [string, Scope, string][] = [
      ["샌드박스 명령과 추가 도구", scopeWith({ commands: "sandboxed", tools: [tool] }), "tools"],
      ["샌드박스 명령과 더 읽을 폴더", scopeWith({ commands: "sandboxed", read: [base] }), "read"],
      ["샌드박스 명령과 더 쓸 폴더", scopeWith({ commands: "sandboxed", write: [base] }), "write"],
      ["명령 없이 도메인 목록", scopeWith({ network: ["example.com"] }), "network"],
      ["명령 없이 모든 네트워크", scopeWith({ network: "any" }), "network"],
      ["추가 도구와 폴더", scopeWith({ tools: [tool], read: [base] }), "read"],
      [
        "도메인 목록과 추가 도구",
        scopeWith({ commands: "sandboxed", network: ["example.com"], tools: [tool] }),
        "tools",
      ],
    ];
    for (const [what, scope, item] of cases) {
      await assert.doesNotReject(
        expectRefused(f, startInput("as-ex-1", workspace, { scope }), "unsupported_scope", item),
        what,
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
    await f.cleanup();
  }
});

test("AR2 구동기의 지원 표가 다르면 그 표로 가른다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver({
    supportTable: [
      { commands: "sandboxed", network: "none", tools: false, folders: false },
      { commands: "none", network: "none", tools: true, folders: false },
    ],
  });
  const runtime = openRuntime({ driver, home });
  t.after(() => runtime.close());
  await assert.rejects(
    runtime.start(startInput("as-ex-1", makeWorkspace(home, "ws-1"))),
    (error: unknown) => error instanceof RuntimeError && error.code === "unsupported_scope",
  );
  await runtime.start(
    startInput("as-ex-2", makeWorkspace(home, "ws-2"), {
      scope: scopeWith({ commands: "sandboxed" }),
    }),
  );
  assert.equal(driver.launches.length, 1);
});

test("AR3 범위의 폴더가 AI_BUTLER_HOME이나 개인 설정 폴더와 같거나, 그 안에 있거나, 그것을 품고 있거나, 그런 폴더를 가리키는 심볼릭 링크이면 그 폴더를 밝혀 protected_path이고 그대로다", async () => {
  const f = fixture();
  const links = mkdtempSync(join(tmpdir(), "ai-butler-test-links-"));
  try {
    await f.runtime.start(startInput("as-base", makeWorkspace(f.home, "ws-base")));
    const workspace = makeWorkspace(f.home, "ws-1");
    const otherWorkspace = makeWorkspace(f.home, "ws-other");
    const [personalA, personalB] = f.personal;
    const homeLink = join(links, "to-home");
    symlinkSync(f.home, homeLink);
    const personalLink = join(links, "to-personal-b");
    symlinkSync(personalB, personalLink);
    const insideLink = join(links, "to-inside");
    symlinkSync(join(personalA, "아직-없는-폴더"), insideLink);
    const folders: [string, string][] = [
      ["AI_BUTLER_HOME과 같음", f.home],
      ["AI_BUTLER_HOME 안", join(f.home, "agent-runtime")],
      ["AI_BUTLER_HOME을 품음", dirname(f.home)],
      ["AI_BUTLER_HOME을 가리키는 링크", homeLink],
      ["첫째 개인 설정 폴더와 같음", personalA],
      ["둘째 개인 설정 폴더와 같음", personalB],
      ["개인 설정 폴더 안", join(personalB, "sub")],
      ["개인 설정 폴더를 품음", dirname(personalA)],
      ["개인 설정 폴더를 가리키는 링크", personalLink],
      ["개인 설정 폴더 안을 가리키는 링크", insideLink],
      ["다른 작업의 작업 폴더", otherWorkspace],
    ];
    for (const [what, folder] of folders) {
      for (const item of ["read", "write"] as const) {
        await assert.doesNotReject(
          expectRefused(
            f,
            startInput("as-ex-1", workspace, { scope: scopeWith({ [item]: [folder] }) }),
            "protected_path",
            folder,
          ),
          `${item}: ${what}`,
        );
      }
    }
  } finally {
    rmSync(links, { recursive: true, force: true });
    await f.cleanup();
  }
});

test("AR3 연결 설정이 가리키는 환경 변수가 없으면 그 이름을 밝혀 missing_env이고 그대로다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-base", makeWorkspace(f.home, "ws-base")));
    const workspace = makeWorkspace(f.home, "ws-1");
    const name = "AI_BUTLER_TEST_없는_변수_7F3A";
    assert.equal(process.env[name], undefined);
    const tools: [string, Scope["tools"]][] = [
      [
        "명령 도구의 환경",
        [
          {
            name: "ex_tool",
            connection: { type: "stdio", command: "/지어낸/도구", env: { TOKEN: { env: name } } },
          },
        ],
      ],
      [
        "주소 도구의 머리글",
        [
          {
            name: "ex_http",
            connection: {
              type: "http",
              url: "https://지어낸.example/mcp",
              headers: { Authorization: { env: name } },
            },
          },
        ],
      ],
    ];
    for (const [what, scopeTools] of tools) {
      await assert.doesNotReject(
        expectRefused(
          f,
          startInput("as-ex-1", workspace, { scope: scopeWith({ tools: scopeTools }) }),
          "missing_env",
          name,
        ),
        what,
      );
    }
  } finally {
    await f.cleanup();
  }
});

test("AR14 구동기가 다루지 않는 에이전트, 모델, effort는 unsupported_execution이고 그대로다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-base", makeWorkspace(f.home, "ws-base")));
    const workspace = makeWorkspace(f.home, "ws-1");
    const executions = [
      { ...EXECUTION, agent: "codex" },
      { ...EXECUTION, model: "claude-지어낸-모델" },
      { ...EXECUTION, effort: "ultra" },
      { ...EXECUTION, model: "toString" },
    ];
    for (const execution of executions) {
      await assert.doesNotReject(
        expectRefused(f, startInput("as-ex-1", workspace, { execution }), "unsupported_execution"),
        JSON.stringify(execution),
      );
    }
  } finally {
    await f.cleanup();
  }
});

test("빠진 값, 빈 식별자, 처음 지시의 빈 글은 invalid_argument이고 구동기를 부르지 않으며 그대로다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-base", makeWorkspace(f.home, "ws-base")));
    const workspace = makeWorkspace(f.home, "ws-1");
    const input = startInput("as-ex-1", workspace);
    const broken: [string, unknown][] = [
      ["입력이 없음", undefined],
      ["배정의 식별자가 빔", { ...input, assignmentId: "" }],
      ["배정의 식별자가 공백", { ...input, assignmentId: "  " }],
      ["배정의 식별자가 글이 아님", { ...input, assignmentId: 7 }],
      ["팀원이 없음", { ...input, teammate: undefined }],
      ["팀원의 식별자가 빔", { ...input, teammate: { ...input.teammate, id: "" } }],
      ["팀원의 이름이 없음", { ...input, teammate: { id: "tm", instructions: "지침" } }],
      [
        "팀원의 지침이 글이 아님",
        { ...input, teammate: { id: "tm", name: "이름", instructions: 3 } },
      ],
      ["처음 지시가 없음", { ...input, instruction: undefined }],
      ["처음 지시의 식별자가 빔", { ...input, instruction: { id: "", text: "글" } }],
      ["처음 지시의 글이 빔", { ...input, instruction: { id: "in-1", text: "" } }],
      ["처음 지시의 글이 공백", { ...input, instruction: { id: "in-1", text: " \n\t" } }],
      ["작업 폴더가 없음", { ...input, workspace: undefined }],
      ["범위가 없음", { ...input, scope: undefined }],
      [
        "범위의 명령 실행이 정해지지 않은 값",
        { ...input, scope: { ...EMPTY_SCOPE, commands: "all" } },
      ],
      ["실행 설정이 없음", { ...input, execution: undefined }],
      ["실행 설정의 effort가 빔", { ...input, execution: { ...EXECUTION, effort: "" } }],
    ];
    for (const [what, value] of broken) {
      await assert.doesNotReject(expectRefused(f, value as StartInput, "invalid_argument"), what);
    }
  } finally {
    await f.cleanup();
  }
});

test("AR1 같은 배정의 start를 동시에 여러 번 불러도 구동기가 세션을 한 번만 띄운다", async () => {
  const f = fixture();
  try {
    const input = startInput("as-ex-1", makeWorkspace(f.home, "ws-1"));
    const results = await Promise.all(Array.from({ length: 5 }, () => f.runtime.start(input)));
    assert.equal(f.driver.launches.length, 1);
    for (const result of results) {
      assert.deepEqual(result, results[0]);
    }
    assert.equal((await f.runtime.sessions()).length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR5, AR13 sessions가 세션마다 배정의 식별자, 상태, 띄운 시각, 처음 지시를 포함한 전해진 지시의 식별자를 돌려주고, 런타임을 닫았다 다시 열어도 같다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-ex-1", makeWorkspace(f.home, "ws-1")));
    const firstAt = f.clock.iso();
    f.clock.advance(5_000);
    await f.runtime.start(
      startInput("as-ex-2", makeWorkspace(f.home, "ws-2"), {
        instruction: { id: "in-ex-2", text: "둘째 처음 지시" },
      }),
    );
    const expected = [
      {
        assignmentId: "as-ex-1",
        status: "running",
        startedAt: firstAt,
        lastSentAt: firstAt,
        instructionIds: ["as-ex-1-in-1"],
      },
      {
        assignmentId: "as-ex-2",
        status: "running",
        startedAt: f.clock.iso(),
        lastSentAt: f.clock.iso(),
        instructionIds: ["in-ex-2"],
      },
    ];
    assert.deepEqual(await f.runtime.sessions(), expected);
    await f.runtime.close();
    const reopened = openRuntime({ driver: f.driver, home: f.home });
    try {
      assert.deepEqual(await reopened.sessions(), expected);
    } finally {
      await reopened.close();
    }
  } finally {
    await f.cleanup();
  }
});

async function expectCode(promise: Promise<unknown>, code: string, target?: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RuntimeError, String(error));
    assert.equal(error.code, code, error.message);
    if (target !== undefined) {
      assert.equal(error.target, target, error.message);
    }
    return true;
  });
}

/** 범위에 폴더를 둘 수 있는 지원 표를 가진 가짜 구동기로 연 런타임. 개인 설정 폴더 하나를 보호한다. */
function folderFixture() {
  const base = fixture();
  const driver = fakeDriver({
    personalDirs: base.personal,
    supportTable: [{ commands: "none", network: "none", tools: false, folders: true }],
  });
  return { base, driver };
}

test("AR3 start를 부른 뒤 호출자가 범위의 폴더 목록을 바꿔도, 검사하고 보관하고 구동기에 넘기는 범위는 부른 때의 것이다", async () => {
  const { base: f, driver } = folderFixture();
  await f.runtime.close();
  const runtime = openRuntime({ driver, home: f.home, newId: sequentialIds("entry") });
  try {
    const allowed = f.scratch("allowed");
    const read = [allowed];
    const started = runtime.start(
      startInput("as-ex-1", makeWorkspace(f.home, "ws-1"), { scope: scopeWith({ read }) }),
    );
    read[0] = f.home;
    await started;
    assert.deepEqual(driver.launches[0]?.scope.read, [allowed]);
    // 보호하는 폴더로 부른 뒤 허용된 폴더로 바꿔도 거부된다. 구동기는 부르지 않는다.
    const write = [f.personal[0]];
    const refused = runtime.start(
      startInput("as-ex-2", makeWorkspace(f.home, "ws-2"), { scope: scopeWith({ write }) }),
    );
    write[0] = f.scratch("allowed-2");
    await expectCode(refused, "protected_path", f.personal[0]);
    assert.equal(driver.launches.length, 1);
    // 경로는 부른 자리에서 한 번만 푼다. 부른 뒤 링크가 보호하는 폴더를 가리키게 바꿔도, 검사하고 구동기에 넘기는 것은
    // 부른 때 푼 실제 경로다.
    const target = f.scratch("allowed-3");
    const link = join(f.scratch("links"), "to-allowed");
    symlinkSync(target, link);
    const linked = runtime.start(
      startInput("as-ex-3", makeWorkspace(f.home, "ws-3"), { scope: scopeWith({ read: [link] }) }),
    );
    rmSync(link);
    symlinkSync(f.personal[0], link);
    await linked;
    assert.deepEqual(driver.launches[1]?.scope.read, [target]);
  } finally {
    await runtime.close();
    await f.cleanup();
  }
});

test("AR1 start를 부른 뒤 호출자가 넘긴 팀원, 처음 지시, 실행 설정을 바꿔도 구동기와 보관에는 부른 때의 값이 간다", async () => {
  const f = fixture();
  try {
    const input = structuredClone(startInput("as-ex-1", makeWorkspace(f.home, "ws-1"))) as {
      teammate: { id: string; name: string; instructions: string };
      instruction: { id: string; text: string };
      execution: { agent: string; model: string; effort: string };
    };
    const started = f.runtime.start(input as unknown as StartInput);
    input.teammate.instructions = "바꾼 지침";
    input.teammate.id = "tm-바꿈";
    input.instruction.text = "바꾼 처음 지시";
    input.execution.model = "바꾼-모델";
    await started;
    const launch = f.driver.launches[0];
    assert.equal(launch?.teammate.instructions, "지어낸 지침");
    assert.equal(launch?.teammate.id, "tm-ex-1");
    assert.equal(launch?.instruction.text, "지어낸 처음 지시");
    assert.deepEqual(launch?.execution, EXECUTION);
    // 같은 값으로 다시 부르면 있던 세션이다(보관에도 부른 때의 값이 갔다).
    await f.runtime.start(startInput("as-ex-1", join(f.home, "workspaces", "ws-1")));
    assert.equal(f.driver.launches.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("AR1 구동기가 세션을 띄운 뒤 보관에 적다 실패하면, 다시 연 뒤 같은 배정을 다른 처음 지시로 부를 때 conflict이고 같은 지시로 부르면 처음 지시가 한 번만 간 세션이다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  let runtime = openRuntime({ driver, home });
  t.after(() => runtime.close());
  const workspace = makeWorkspace(home, "ws-1");
  const input = (text: string) =>
    startInput("as-ex-1", workspace, { instruction: { id: "in-1", text } });
  const raw = new DatabaseSync(storePath(home));
  raw.exec(
    "CREATE TRIGGER fixture_failure BEFORE INSERT ON instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
  );
  await assert.rejects(runtime.start(input("처음 글")), /지어낸 쓰기 실패/);
  raw.exec("DROP TRIGGER fixture_failure");
  raw.close();
  await runtime.close();
  runtime = openRuntime({ driver, home });
  // 띄우는 중으로 남은 세션은 sessions에 나오지 않는다.
  assert.deepEqual(await runtime.sessions(), []);
  await expectCode(runtime.start(input("고친 글")), "conflict");
  const session = await runtime.start(input("처음 글"));
  assert.deepEqual(session.instructionIds, ["in-1"]);
  assert.deepEqual(driver.session("as-ex-1")?.instructions, [{ id: "in-1", text: "처음 글" }]);
  assert.ok(driver.launches.every((launch) => launch.instruction.text === "처음 글"));
  assert.deepEqual(
    (await runtime.sessions()).map((item) => item.assignmentId),
    ["as-ex-1"],
  );
});

test("AR1 띄우기에서 실행 도구에 닿지 못하면 보관이 부르기 전과 같고, 다른 처음 지시로 다시 불러도 conflict가 아니다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const before = dbSnapshot(f.home);
    f.driver.setConnection("unreachable");
    await expectCode(f.runtime.start(startInput("as-ex-1", workspace)), "unreachable");
    assert.equal(dbSnapshot(f.home), before);
    f.driver.setConnection("version_mismatch");
    await expectCode(f.runtime.start(startInput("as-ex-1", workspace)), "version_mismatch");
    assert.equal(dbSnapshot(f.home), before);
    f.driver.setConnection("ok");
    const changed = startInput("as-ex-1", workspace, {
      instruction: { id: "as-ex-1-in-1", text: "고친 처음 지시" },
    });
    assert.equal((await f.runtime.start(changed)).assignmentId, "as-ex-1");
    assert.equal(f.driver.session("as-ex-1")?.instructions[0]?.text, "고친 처음 지시");
  } finally {
    await f.cleanup();
  }
});

test("AR1 띄우기에서 응답을 잃은 뒤 같은 배정을 다시 부르면, 다른 처음 지시는 conflict이고 같은 지시는 세션을 한 번만 띄운다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    f.driver.setConnection("lost_response");
    await expectCode(f.runtime.start(startInput("as-ex-1", workspace)), "unknown_outcome");
    f.driver.setConnection("ok");
    const changed = startInput("as-ex-1", workspace, {
      instruction: { id: "as-ex-1-in-1", text: "고친 처음 지시" },
    });
    await expectCode(f.runtime.start(changed), "conflict");
    const session = await f.runtime.start(startInput("as-ex-1", workspace));
    assert.deepEqual(session.instructionIds, ["as-ex-1-in-1"]);
    assert.deepEqual(f.driver.session("as-ex-1")?.instructions, [
      { id: "as-ex-1-in-1", text: "지어낸 처음 지시" },
    ]);
  } finally {
    await f.cleanup();
  }
});

test("AR5, AR13 sessions는 구동기가 주 실행이 멎었다고 하면 그 세션을 쉬는 중으로 돌려주고, 구동기에 닿지 못하면 보관한 상태를 오류 없이 돌려준다", async () => {
  const f = fixture();
  try {
    await f.runtime.start(startInput("as-ex-1", makeWorkspace(f.home, "ws-1")));
    await f.runtime.start(startInput("as-ex-2", makeWorkspace(f.home, "ws-2")));
    f.driver.finishMain("as-ex-1");
    assert.deepEqual(
      (await f.runtime.sessions()).map((item) => [item.assignmentId, item.status]),
      [
        ["as-ex-1", "idle"],
        ["as-ex-2", "running"],
      ],
    );
    f.driver.finishMain("as-ex-2");
    for (const connection of ["unreachable", "lost_response", "version_mismatch"] as const) {
      f.driver.setConnection(connection);
      assert.deepEqual(
        (await f.runtime.sessions()).map((item) => item.status),
        ["idle", "running"],
        connection,
      );
    }
    f.driver.setConnection("ok");
    assert.deepEqual(
      (await f.runtime.sessions()).map((item) => item.status),
      ["idle", "idle"],
    );
  } finally {
    await f.cleanup();
  }
});

test("AR1 띄우기가 세션을 남기지 못하고 끝나면(시도를 적다 실패, 닿지 않음, 버전이 다름, 작업 폴더 경합) 보관과 제출함이 부르기 전과 같다", async () => {
  const f = fixture();
  try {
    const workspace = makeWorkspace(f.home, "ws-1");
    const raw = new DatabaseSync(storePath(f.home));
    try {
      const cases = [
        {
          what: "시도를 적다 실패",
          arrange: () =>
            raw.exec(
              "CREATE TRIGGER fixture_failure BEFORE INSERT ON pending_instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
            ),
          undo: () => raw.exec("DROP TRIGGER fixture_failure"),
          expect: /지어낸 쓰기 실패/,
        },
        {
          what: "작업 폴더 경합",
          arrange: () =>
            raw.exec(
              "CREATE TRIGGER fixture_failure BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: sessions.workspace'); END",
            ),
          undo: () => raw.exec("DROP TRIGGER fixture_failure"),
          expect: (error: unknown) =>
            error instanceof RuntimeError && error.code === "invalid_workspace",
        },
        {
          what: "닿지 않음",
          arrange: () => f.driver.setConnection("unreachable"),
          undo: () => f.driver.setConnection("ok"),
          expect: (error: unknown) => error instanceof RuntimeError && error.code === "unreachable",
        },
        {
          what: "버전이 다름",
          arrange: () => f.driver.setConnection("version_mismatch"),
          undo: () => f.driver.setConnection("ok"),
          expect: (error: unknown) =>
            error instanceof RuntimeError && error.code === "version_mismatch",
        },
      ];
      for (const item of cases) {
        const before = snapshot(f.home);
        item.arrange();
        await assert.rejects(f.runtime.start(startInput("as-ex-1", workspace)), item.expect);
        item.undo();
        assert.equal(snapshot(f.home), before, item.what);
      }
    } finally {
      raw.close();
    }
    assert.equal((await f.runtime.start(startInput("as-ex-1", workspace))).assignmentId, "as-ex-1");
  } finally {
    await f.cleanup();
  }
});

test("AR1, AR13 띄운 뒤 보관에 적다 실패한 시도를 나중에 이어 가도, 띄운 시각은 시도를 적은 때이고 구동기에는 처음 받은 이름과 지침이 간다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const clock = manualClock();
  const driver = fakeDriver({ clock: clock.now });
  const open = () => openRuntime({ driver, home, clock: clock.now });
  let runtime = open();
  t.after(() => runtime.close());
  const workspace = makeWorkspace(home, "ws-1");
  const first = startInput("as-ex-1", workspace, {
    teammate: { id: "tm-ex-1", name: "처음 이름", instructions: "처음 지침" },
  });
  const raw = new DatabaseSync(storePath(home));
  raw.exec(
    "CREATE TRIGGER fixture_failure BEFORE INSERT ON instructions BEGIN SELECT RAISE(ABORT, '지어낸 쓰기 실패'); END",
  );
  const attemptedAt = clock.iso();
  await assert.rejects(runtime.start(first), /지어낸 쓰기 실패/);
  raw.exec("DROP TRIGGER fixture_failure");
  raw.close();
  await runtime.close();
  clock.advance(3_600_000);
  runtime = open();
  const session = await runtime.start({
    ...first,
    teammate: { id: "tm-ex-1", name: "바꾼 이름", instructions: "바꾼 지침" },
  });
  assert.equal(session.startedAt, attemptedAt);
  assert.equal(session.lastSentAt, attemptedAt);
  assert.deepEqual(
    driver.launches.map((launch) => [launch.teammate.name, launch.teammate.instructions]),
    [
      ["처음 이름", "처음 지침"],
      ["처음 이름", "처음 지침"],
    ],
  );
  assert.deepEqual(await runtime.sessions(), [session]);
});

test("AR1 띄우기를 부르다 세션이 생기기 전에 끊긴 시도를 다른 이름과 지침으로 이어 가도, 실제로 뜬 세션은 처음 받은 이름과 지침이다", async (t) => {
  const { home, cleanup } = makeHome();
  t.after(cleanup);
  const driver = fakeDriver();
  let runtime = openRuntime({ driver, home });
  t.after(() => runtime.close());
  const workspace = makeWorkspace(home, "ws-1");
  const input = (instructions: string) =>
    startInput("as-ex-1", workspace, {
      teammate: { id: "tm-ex-1", name: "같은 이름", instructions },
    });
  t.mock.method(driver, "launch", async () => {
    throw new Error("세션을 만들기 전에 끊겼다");
  });
  await assert.rejects(runtime.start(input("처음 지침")), /세션을 만들기 전에 끊겼다/);
  (driver.launch as unknown as { mock: { restore(): void } }).mock.restore();
  await runtime.close();
  runtime = openRuntime({ driver, home });
  await runtime.start(input("바꾼 지침"));
  assert.deepEqual(
    driver.launches.map((launch) => launch.teammate.instructions),
    ["처음 지침"],
  );
});

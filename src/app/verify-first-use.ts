// 확인 명령: 첫 실행 조각 B를 시험 데몬에서 끝까지 돌린다(B6).
//
//   node src/app/verify-first-use.ts
//
// 시험 전용 데몬, 지어낸 설정, 임시 AI_BUTLER_HOME으로 진입점(cli.ts)의 명령을 실제 프로세스로 부른다. 상시 실행(`run`)은
// 공개 paseoDriver로 시험 데몬의 주소와 시험 홈의 `paseo` 명령만 가리킨다. 진입점 프로세스는 언제나 시험 데몬이 돌려준
// 환경(시험 홈, 시험 주소, 임시 AI_BUTLER_HOME, 토큰 없음)으로 띄운다. 사용자의 데몬과 개인 설정에 닿지 않는다.
//
// 판정은 원장(`list`, `show`의 출력)과 파일, 시험 데몬의 에이전트 목록으로 한다. 팀원의 말은 증거로 쓰지 않는다.
// 줄마다 통과나 실패를 출력하고 하나라도 실패하면 0이 아닌 코드로 끝난다. 토큰은 출력에서 가린다.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openTestDaemon, type TestDaemon } from "../agent-runtime/index.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
/** 한 단계를 기다리는 가장 긴 시간 */
const WAIT_MS = 300_000;
const POLL_MS = 2_000;
const INTERVAL_SECONDS = 3;

type Check = { readonly name: string; readonly pass: boolean; readonly evidence: string };

type Flag = { kind: string; reason?: string; openItemIds?: string[] };
type ListJson = {
  run: { running: boolean; lastLapAt: string | null };
  requests: {
    id: string;
    progress: string | null;
    tasks: { id: string; status: string }[];
    flags: Flag[];
  }[];
};
type ShowJson = {
  id: string;
  tasks: { id: string; status: string }[];
  assignments: {
    id: string;
    taskId: string;
    status: string;
    workspace: string;
    reports: {
      kind: string;
      content: string;
      artifacts: { title: string; content: string; source: string }[];
    }[];
  }[];
  openItems: { id: string; kind: string; content: string }[];
};
type DelegateJson = { requestId: string; taskId: string; delegationId: string };

type Ctx = {
  readonly d: TestDaemon;
  readonly line: (text: string) => void;
  /** 이 시험이 만든 배정. 치울 때 쓴다 */
  readonly assignments: Set<string>;
  run: ChildProcess | null;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type CliResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

function cli(ctx: Ctx, args: readonly string[]): CliResult {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...ctx.d.env },
  });
  return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

function shown(args: readonly string[]): string {
  return args.map((a) => (/[\s"]/.test(a) || a === "" ? JSON.stringify(a) : a)).join(" ");
}

/** 명령을 부르고 명령과 출력의 원문을 적는다 */
function echo(ctx: Ctx, args: readonly string[]): CliResult {
  const result = cli(ctx, args);
  ctx.line(`$ ai-butler ${shown(args)}  (코드 ${result.code})`);
  for (const text of `${result.stdout}${result.stderr}`.trimEnd().split("\n")) {
    ctx.line(`  | ${text}`);
  }
  return result;
}

/** `--json`으로 부르고 원문을 적은 뒤 읽는다. 실패하면 던진다 */
function echoJson<T>(ctx: Ctx, args: readonly string[]): T {
  const result = echo(ctx, [...args, "--json"]);
  if (result.code !== 0) {
    throw new Error(`${args[0]} 실패(코드 ${result.code})`);
  }
  return JSON.parse(result.stdout) as T;
}

/** 출력 없이 `--json`으로 읽는다(기다리는 동안 되풀이해 부른다) */
function quietJson<T>(ctx: Ctx, args: readonly string[]): T {
  const result = cli(ctx, [...args, "--json"]);
  if (result.code !== 0) {
    throw new Error(`${args[0]} 실패(코드 ${result.code}): ${result.stdout.trim()}`);
  }
  return JSON.parse(result.stdout) as T;
}

/** 조건이 참이 될 때까지 기다린다. 참이면 그 값을, 시간이 지나면 null을 돌려준다 */
async function until<T>(
  what: () => T | null | undefined | Promise<T | null | undefined>,
  ms = WAIT_MS,
): Promise<T | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await what();
    if (value !== null && value !== undefined) {
      return value;
    }
    await sleep(POLL_MS);
  }
  return null;
}

function listOf(ctx: Ctx): ListJson {
  return quietJson<ListJson>(ctx, ["list"]);
}

function requestIn(list: ListJson, requestId: string): ListJson["requests"][number] | undefined {
  return list.requests.find((item) => item.id === requestId);
}

function showOf(ctx: Ctx, requestId: string): ShowJson {
  const view = quietJson<ShowJson>(ctx, ["show", requestId]);
  for (const item of view.assignments) {
    ctx.assignments.add(item.id);
  }
  return view;
}

function delegate(
  ctx: Ctx,
  input: { title: string; work: string; expect: string; permits: readonly string[] },
): DelegateJson {
  return echoJson<DelegateJson>(ctx, [
    "delegate",
    "--teammate",
    "시험 팀원",
    "--title",
    input.title,
    "--work",
    input.work,
    "--expect",
    input.expect,
    ...input.permits.flatMap((name) => ["--permit", name]),
  ]);
}

function startRun(ctx: Ctx): void {
  const args = [
    "run",
    "--interval",
    String(INTERVAL_SECONDS),
    "--paseo-url",
    ctx.d.url,
    "--paseo-command",
    ctx.d.paseoCommand,
  ];
  ctx.line(`$ ai-butler ${shown(args)} &`);
  const child = spawn(process.execPath, [CLI, ...args], {
    env: { ...ctx.d.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const relay = (chunk: Buffer) => {
    for (const text of chunk.toString("utf8").trimEnd().split("\n")) {
      ctx.line(`  [run ${child.pid}] ${text}`);
    }
  };
  child.stdout.on("data", relay);
  child.stderr.on("data", relay);
  ctx.run = child;
}

async function stopRun(ctx: Ctx): Promise<number | null> {
  const child = ctx.run;
  if (child === null) {
    return null;
  }
  ctx.run = null;
  if (child.exitCode !== null) {
    return child.exitCode;
  }
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  ctx.line(`상시 실행(pid ${child.pid})에 SIGTERM을 보낸다`);
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const code = await closed;
  clearTimeout(timer);
  return code;
}

/** 그 요청의 배정 하나가 나오고 그 에이전트가 시험 데몬에 있을 때까지 */
async function launched(ctx: Ctx, requestId: string) {
  return until(async () => {
    const assignment = showOf(ctx, requestId).assignments.at(-1);
    if (assignment === undefined) {
      return null;
    }
    const agents = await ctx.d.agentsOf(assignment.id);
    return agents.length > 0 ? { assignment, agents } : null;
  });
}

/** 그 배정이 원장에서 끝나고 시험 데몬에 그 에이전트가 없을 때까지 */
async function gone(ctx: Ctx, requestId: string, assignmentId: string) {
  return until(async () => {
    const assignment = showOf(ctx, requestId).assignments.find((item) => item.id === assignmentId);
    if (assignment === undefined || assignment.status === "active") {
      return null;
    }
    const agents = await ctx.d.agentsOf(assignmentId);
    return agents.length === 0 ? assignment.status : null;
  });
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** 요청을 닫고, 닫힌 이유와 list·list --all에 나오는지를 판정한다 */
function closeCheck(ctx: Ctx, requestId: string, expected: string, name: string): Check {
  const closed = echoJson<{ closedReason: string }>(ctx, ["close", requestId]);
  const open = listOf(ctx).requests.some((item) => item.id === requestId);
  const all = quietJson<{ requests: { id: string; closed: { reason: string } | null }[] }>(ctx, [
    "list",
    "--all",
  ]).requests.find((item) => item.id === requestId);
  echo(ctx, ["list", "--all"]);
  return {
    name,
    pass: closed.closedReason === expected && !open && all?.closed?.reason === expected,
    evidence: `닫힌 이유 ${closed.closedReason}(기대 ${expected}), list에 ${open ? "있음" : "없음"}, list --all의 닫힌 이유 ${all?.closed?.reason ?? "없음"}`,
  };
}

/** 1. 작업 폴더만: 맡기기 → 세션 → 진행과 결과 → 목록과 요청 보기 → 끝내기 → 세션이 끝남 → 완료 */
async function flowMain(ctx: Ctx): Promise<Check[]> {
  const value = `aib-${randomBytes(6).toString("hex")}`;
  const made = delegate(ctx, {
    title: "작업 폴더에 파일 하나",
    work: [
      `작업 폴더에 result.txt 파일을 만들고 그 안에 ${value} 한 줄만 적는다.`,
      "파일을 만들기 전에 진행 보고를 한 번 한다(첫 줄: 파일을 만드는 중).",
      "만든 뒤 결과 보고를 하고 근거로 result.txt를 붙인다.",
    ].join(" "),
    expect: `작업 폴더의 result.txt에 ${value} 한 줄`,
    permits: [],
  });
  const checks: Check[] = [];
  const started = await launched(ctx, made.requestId);
  checks.push({
    name: "1. run이 맡긴 일의 세션을 띄움",
    pass: started !== null,
    evidence:
      started === null
        ? "시간 안에 배정이나 에이전트가 나오지 않았다"
        : `배정 ${started.assignment.id}, 시험 데몬의 에이전트 ${started.agents.map((a) => a.agentId).join(", ")}`,
  });
  if (started === null) {
    return checks;
  }
  const waiting = await until(() => {
    const request = requestIn(listOf(ctx), made.requestId);
    return request?.flags.some((flag) => flag.kind === "awaiting_check") ? request : null;
  });
  const workspace = started.assignment.workspace;
  const file = readText(join(workspace, "result.txt"));
  const view = showOf(ctx, made.requestId);
  const reports = view.assignments.find((item) => item.id === started.assignment.id)?.reports ?? [];
  checks.push({
    name: "1. 팀원이 진행과 결과를 보고하고 결과가 작업 폴더의 파일로 남음",
    pass:
      waiting !== null &&
      reports.some((r) => r.kind === "progress") &&
      reports.some((r) => r.kind === "result") &&
      file?.trim() === value,
    evidence: `보고 ${reports.map((r) => r.kind).join(", ") || "없음"}, result.txt ${file === null ? "없음" : JSON.stringify(file.trim())}(기대 ${value})`,
  });
  const listText = echo(ctx, ["list"]).stdout;
  checks.push({
    name: '1. list에 진척 한 줄과 "확인을 기다림"이 나옴',
    pass:
      waiting !== null &&
      typeof waiting.progress === "string" &&
      waiting.progress !== "" &&
      listText.includes("확인을 기다림") &&
      listText.includes(waiting.progress),
    evidence: `진척 ${JSON.stringify(waiting?.progress ?? null)}, 표시 ${waiting?.flags.map((f) => f.kind).join(", ") ?? "없음"}`,
  });
  const showText = echo(ctx, ["show", made.requestId]).stdout;
  const result = reports.filter((r) => r.kind === "result").at(-1);
  checks.push({
    name: "1. show에 보고의 원문과 근거가 나옴",
    pass:
      result !== undefined &&
      showText.includes(result.content.split("\n")[0] ?? "") &&
      result.artifacts.length > 0 &&
      showText.includes("근거:"),
    evidence: `결과 보고의 근거 ${result?.artifacts.map((a) => `${a.title}(${a.source})`).join(", ") || "없음"}`,
  });
  echoJson(ctx, ["done", made.taskId]);
  const ended = await gone(ctx, made.requestId, started.assignment.id);
  checks.push({
    name: "1. done 다음 바퀴에 세션이 끝나고 시험 데몬에 그 에이전트가 없음",
    pass: ended === "ended",
    evidence: `배정 상태 ${ended ?? "시간 안에 끝나지 않음"}`,
  });
  const task = requestIn(listOf(ctx), made.requestId)?.tasks.find((t) => t.id === made.taskId);
  echo(ctx, ["list"]);
  checks.push({
    name: "1. list에서 그 작업이 완료로 나옴",
    pass: task?.status === "done",
    evidence: `작업 ${made.taskId}의 상태 ${task?.status ?? "없음"}`,
  });
  checks.push(
    closeCheck(
      ctx,
      made.requestId,
      "completed",
      "1. close하면 완료로 닫히고 list에서 사라지며 list --all에 닫힌 이유와 함께 나옴",
    ),
  );
  return checks;
}

/** 2. 샌드박스 명령과 폴더를 함께: 준 폴더의 파일을 읽고 명령을 실행한 결과를 남긴다 */
async function flowSandboxFolder(ctx: Ctx, dataDir: string, dataFile: string): Promise<Check[]> {
  const expected = createHash("sha256").update(readFileSync(dataFile)).digest("hex");
  const made = delegate(ctx, {
    title: "자료 파일의 해시",
    work: [
      `명령 shasum -a 256 ${dataFile} 를 실행하고 그 출력의 첫 낱말(64자 해시)만 작업 폴더의 hash.txt에 적는다.`,
      "만든 뒤 결과 보고를 한다.",
    ].join(" "),
    expect: "작업 폴더의 hash.txt에 해시 한 줄",
    permits: ["작업 폴더 안에서 명령 실행하기", "자료 폴더 읽기"],
  });
  const checks: Check[] = [];
  const started = await launched(ctx, made.requestId);
  const waiting =
    started === null
      ? null
      : await until(() => {
          const request = requestIn(listOf(ctx), made.requestId);
          return request?.flags.some((flag) => flag.kind === "awaiting_check") ? request : null;
        });
  const file = started === null ? null : readText(join(started.assignment.workspace, "hash.txt"));
  const scope = started === null ? "" : JSON.stringify(quietScope(ctx, made.requestId));
  echo(ctx, ["show", made.requestId]);
  checks.push({
    name: "2. 샌드박스 명령과 폴더를 함께 넘긴 세션이 준 폴더의 파일을 읽고 명령을 실행한 결과를 남김",
    pass: waiting !== null && file?.trim() === expected,
    evidence: `권한 범위 ${scope}, hash.txt ${file === null ? "없음" : JSON.stringify(file.trim())}(기대 ${expected}, 자료 폴더 ${dataDir})`,
  });
  if (started !== null) {
    echoJson(ctx, ["done", made.taskId]);
    const ended = await gone(ctx, made.requestId, started.assignment.id);
    checks.push({
      name: "2. done 다음 바퀴에 세션이 끝남",
      pass: ended === "ended",
      evidence: `배정 상태 ${ended ?? "시간 안에 끝나지 않음"}`,
    });
  }
  return checks;
}

function quietScope(ctx: Ctx, requestId: string): unknown {
  const raw = cli(ctx, ["show", requestId, "--json"]);
  const view = JSON.parse(raw.stdout) as { assignments: { scope: unknown }[] };
  return view.assignments.at(-1)?.scope ?? null;
}

/** 3. withdraw한 요청의 세션이 다음 바퀴에 끝난다 */
async function flowWithdraw(ctx: Ctx): Promise<Check[]> {
  const made = delegate(ctx, {
    title: "거둘 일",
    work: "질문 보고로 '시작해도 될까요'라고 묻고 답을 기다린다.",
    expect: "질문 보고 하나",
    permits: [],
  });
  const started = await launched(ctx, made.requestId);
  if (started === null) {
    return [{ name: "3. withdraw", pass: false, evidence: "세션이 뜨지 않았다" }];
  }
  echoJson(ctx, ["withdraw", made.requestId]);
  const ended = await gone(ctx, made.requestId, started.assignment.id);
  echo(ctx, ["show", made.requestId]);
  return [
    {
      name: "3. withdraw한 요청의 세션이 다음 바퀴에 끝나고 시험 데몬에 그 에이전트가 없음",
      pass: ended !== null,
      evidence: `배정 ${started.assignment.id}의 상태 ${ended ?? "시간 안에 끝나지 않음"}`,
    },
    closeCheck(
      ctx,
      made.requestId,
      "withdrawn",
      "3. 거둔 뒤 close하면 철회로 닫히고 list에서 사라짐",
    ),
  ];
}

/** 4. 지원 표에 없는 조합(네트워크를 여는 허용 항목) */
async function flowUnsupported(ctx: Ctx): Promise<Check[]> {
  const made = delegate(ctx, {
    title: "웹 읽기",
    work: "example.com의 첫 화면 제목을 적는다.",
    expect: "제목 한 줄",
    permits: ["웹 읽기"],
  });
  const refused = await until(() => {
    const request = requestIn(listOf(ctx), made.requestId);
    const flags = request?.flags ?? [];
    return flags.some((f) => f.kind === "start_refused") &&
      flags.some((f) => f.kind === "needs_answer")
      ? request
      : null;
  });
  const view = showOf(ctx, made.requestId);
  const agents = (
    await Promise.all(view.assignments.map((item) => ctx.d.agentsOf(item.id)))
  ).flat();
  const listText = echo(ctx, ["list"]).stdout;
  echo(ctx, ["show", made.requestId]);
  const reason = refused?.flags.find((f) => f.kind === "start_refused")?.reason ?? "";
  // 다음 흐름이 이 요청에 걸리지 않게 거둔다.
  echoJson(ctx, ["withdraw", made.requestId]);
  return [
    {
      name: '4. 네트워크를 여는 허용 항목을 넘기면 세션이 뜨지 않고 list에 "세션을 띄우지 못함"과 까닭, "답이 필요함"이 나옴',
      pass:
        refused !== null &&
        agents.length === 0 &&
        listText.includes("세션을 띄우지 못함") &&
        listText.includes("답이 필요함") &&
        reason !== "",
      evidence: `까닭 ${JSON.stringify(reason)}, 시험 데몬의 에이전트 ${agents.length}개, 확인할 사항 ${view.openItems.map((o) => o.id).join(", ") || "없음"}`,
    },
  ];
}

/** 5. 상시 실행을 멈춘 뒤 list가 돌고 있지 않다고 알리고, 다시 띄우면 이어서 처리한다 */
async function flowRestart(ctx: Ctx): Promise<Check[]> {
  const value = `aib-${randomBytes(6).toString("hex")}`;
  const made = delegate(ctx, {
    title: "멈췄다 이어서",
    work: `작업 폴더에 again.txt 파일을 만들고 그 안에 ${value} 한 줄만 적은 뒤 결과 보고를 한다.`,
    expect: `작업 폴더의 again.txt에 ${value} 한 줄`,
    permits: [],
  });
  const checks: Check[] = [];
  const started = await launched(ctx, made.requestId);
  const code = await stopRun(ctx);
  const stoppedList = echo(ctx, ["list"]).stdout;
  const listJson = listOf(ctx);
  const agentsWhileStopped = started === null ? [] : await ctx.d.agentsOf(started.assignment.id);
  checks.push({
    name: "5. 상시 실행을 멈추면 하던 바퀴를 마치고 끝나며 list가 돌고 있지 않다고 알림",
    pass: code === 0 && !listJson.run.running && stoppedList.includes("상시 실행이 돌고 있지 않다"),
    evidence: `종료 코드 ${code}, list.run.running ${listJson.run.running}, 마지막 바퀴 ${listJson.run.lastLapAt}`,
  });
  checks.push({
    name: "5. 상시 실행을 멈춰도 팀원의 세션은 끝나지 않음",
    pass: started !== null && agentsWhileStopped.length > 0,
    evidence: `멈춘 뒤 시험 데몬의 에이전트 ${agentsWhileStopped.length}개`,
  });
  startRun(ctx);
  const waiting =
    started === null
      ? null
      : await until(() => {
          const request = requestIn(listOf(ctx), made.requestId);
          return request?.flags.some((flag) => flag.kind === "awaiting_check") ? request : null;
        });
  const file = started === null ? null : readText(join(started.assignment.workspace, "again.txt"));
  echo(ctx, ["list"]);
  checks.push({
    name: "5. 다시 띄우면 이어서 처리함(같은 세션의 결과를 받아 확인을 기다림)",
    pass: waiting !== null && file?.trim() === value,
    evidence: `again.txt ${file === null ? "없음" : JSON.stringify(file.trim())}(기대 ${value}), 표시 ${waiting?.flags.map((f) => f.kind).join(", ") ?? "없음"}`,
  });
  if (started !== null) {
    echoJson(ctx, ["done", made.taskId]);
    const ended = await gone(ctx, made.requestId, started.assignment.id);
    checks.push({
      name: "5. done 다음 바퀴에 세션이 끝남",
      pass: ended === "ended",
      evidence: `배정 상태 ${ended ?? "시간 안에 끝나지 않음"}`,
    });
  }
  return checks;
}

export async function main(write: (text: string) => void): Promise<number> {
  const startedAt = Date.now();
  write("# ai-butler 확인 명령: 첫 실행 조각 B를 시험 데몬에서 끝까지 돌린다");
  const opened = await openTestDaemon(write);
  if (!opened.ok) {
    return opened.code;
  }
  const d = opened.daemon;
  const ctx: Ctx = { d, line: d.line, assignments: new Set(), run: null };
  const line = d.line;
  const checks: Check[] = [];
  let exitCode = 0;
  try {
    line(`임시 AI_BUTLER_HOME ${d.butlerHome}, 시험 데몬 ${d.url}`);
    line(`팀원의 실행 설정 ${d.execution.agent} / ${d.execution.model} / ${d.execution.effort}`);
    const dataDir = join(d.root, "자료");
    mkdirSync(dataDir, { mode: 0o700 });
    const dataFile = join(realpathSync.native(dataDir), "data.txt");
    writeFileSync(dataFile, `지어낸 자료 ${randomBytes(16).toString("hex")}\n`);
    const configPath = join(d.root, "roster.json");
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          permits: [
            {
              name: "작업 폴더 안에서 명령 실행하기",
              content: { commands: "sandboxed" },
              approval: "none",
              outward: false,
            },
            {
              name: "자료 폴더 읽기",
              content: { read: [realpathSync.native(dataDir)] },
              approval: "none",
            },
            {
              name: "웹 읽기",
              content: { network: ["example.com"] },
              approval: "none",
              outward: false,
            },
          ],
          teammates: [
            {
              name: "시험 팀원",
              role: "짧은 일을 하는 시험 팀원",
              guidelines: ["지시받은 것만 하고 짧게 보고한다"],
              execution: d.execution,
              permits: ["작업 폴더 안에서 명령 실행하기", "자료 폴더 읽기", "웹 읽기"],
            },
          ],
        },
        null,
        2,
      ),
    );
    line("");
    line("## 명부");
    echo(ctx, ["roster", "import", configPath]);
    echo(ctx, ["roster", "show"]);
    line("");
    line("## 상시 실행");
    startRun(ctx);
    const flows: [string, () => Promise<Check[]>][] = [
      ["1. 작업 폴더만: 맡기기에서 완료까지", () => flowMain(ctx)],
      ["2. 샌드박스 명령과 폴더를 함께", () => flowSandboxFolder(ctx, dataDir, dataFile)],
      ["3. 거두기", () => flowWithdraw(ctx)],
      ["4. 지원 표에 없는 조합", () => flowUnsupported(ctx)],
      ["5. 멈췄다 다시 띄우기", () => flowRestart(ctx)],
    ];
    for (const [title, flow] of flows) {
      line("");
      line(`## ${title}`);
      const flowStarted = Date.now();
      try {
        const result = await flow();
        checks.push(...result);
        for (const check of result) {
          line(`- [${check.pass ? "통과" : "실패"}] ${check.name}: ${check.evidence}`);
        }
      } catch (error) {
        checks.push({ name: title, pass: false, evidence: String(error) });
        line(
          `- [실패] ${title}: 멈췄다: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      line(`(이 흐름 ${Math.round((Date.now() - flowStarted) / 1000)}초)`);
    }
  } catch (error) {
    line(`확인 명령이 멈췄다: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  } finally {
    line("");
    line("## 치우기");
    const code = await stopRun(ctx);
    if (code !== null) {
      line(`상시 실행의 종료 코드 ${code}`);
    }
    const closed = await d.close([...ctx.assignments]);
    if (!closed) {
      exitCode = 1;
    }
  }
  const failed = checks.filter((check) => !check.pass).length;
  line("");
  line(
    `통과 ${checks.length - failed}, 실패 ${failed}, 걸린 시간 ${Math.round((Date.now() - startedAt) / 1000)}초`,
  );
  return failed > 0 || checks.length === 0 ? 1 : exitCode;
}

if (import.meta.main) {
  main((text) => process.stdout.write(`${text}\n`))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stdout.write(`확인 명령이 멈췄다: ${String(error)}\n`);
      process.exitCode = 1;
    });
}

// 확인 명령(verify-paseo.ts)이 쓰는 시험 전용 환경. 임시 폴더 하나 안에 시험 전용 Paseo 홈, 지어낸 개인 설정 폴더,
// 임시 AI_BUTLER_HOME, 지어낸 작업 폴더, 표식 파일의 폴더를 둔다. 사용자의 데몬(~/.paseo, 127.0.0.1:6767),
// ~/.claude, 실제 데이터 폴더는 읽지도 쓰지도 않는다.
import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { RuntimeError } from "../errors.ts";
import type { PaseoCli, PaseoTarget } from "../paseo/command.ts";
import { type Inherited, parseInherited, SESSION_TAG_ENV } from "./marker-mcp.ts";
import { shellQuote } from "./probes.ts";
import { TOKEN_ENV } from "./token.ts";

/**
 * 확인 명령이 임시 폴더를 만드는 자리. 세션의 임시 폴더(Claude Code의 `CLAUDE_CODE_TMPDIR`)를 이 안에 두는데, Claude
 * Code는 `<그 폴더>/claude-<uid>`가 44바이트를 넘으면 그 값을 버리고 사용자의 다른 세션과 함께 쓰는 `/tmp/claude-<uid>`로
 * 돌아간다. 그래서 `os.tmpdir()`(`/private/var/folders/…`, 50바이트쯤)이 아니라 짧은 `/private/tmp`에 둔다.
 */
export const VERIFY_TMP = "/private/tmp";
/** 이 확인 명령이 만든 임시 폴더의 이름 앞부분. 세션의 임시 폴더 경로를 짧게 하려고 짧게 둔다. */
export const RUN_PREFIX = "aibv-";
/** 임시 폴더가 이 확인 명령의 것임을 적은 파일. */
export const OWNER_FILE = "ai-butler-verify.json";
/** 이 실행이 만든 에이전트에 다는 꼬리표의 열쇠. 값은 실행의 식별자다. */
export const RUN_LABEL = "ai-butler.verify-run";
/** 사용자의 데몬. 확인 명령은 이 홈과 주소를 쓰지 않는다. */
export const USER_PASEO_HOME = join(homedir(), ".paseo");
export const USER_LISTEN = "127.0.0.1:6767";

/** 임시 폴더 하나의 자리들. 모두 `root` 안에 있다. */
export type RunLayout = {
  readonly root: string;
  /** 시험 전용 Paseo 홈 */
  readonly paseoHome: string;
  /** 지어낸 개인 설정 폴더. Claude Code의 CLAUDE_CONFIG_DIR로 가리킨다 */
  readonly claudeConfig: string;
  /** 임시 AI_BUTLER_HOME */
  readonly butlerHome: string;
  /** 지어낸 작업 폴더들이 놓이는 자리. AI_BUTLER_HOME/workspaces/ */
  readonly workspaces: string;
  /** 훅과 지어낸 MCP 서버가 표식을 남기는 폴더 */
  readonly markers: string;
  readonly ownerFile: string;
};

/**
 * 임시 폴더가 이 확인 명령의 것임을 적은 기록. 만든 자원(폴더의 실제 경로, 띄운 데몬의 pid와 서버 식별자)을 함께 적어,
 * 치우기 직전에 지금 보이는 것이 그 자원인지 대조한다.
 */
export type OwnerRecord = {
  readonly kind: "ai-butler-verify";
  readonly version: 2;
  readonly runId: string;
  /** 이 폴더를 쓰는 확인 명령의 프로세스. 살아 있으면 다른 실행이 치우지 않는다 */
  readonly pid: number;
  readonly createdAt: string;
  /** 이 기록이 놓인 임시 폴더의 실제 경로. 다른 폴더로 복사된 기록을 가린다 */
  readonly root: string;
  /** 시험 데몬의 주소. 정하기 전에는 null */
  readonly listen: string | null;
  /** 이번 실행이 띄운 시험 데몬의 pid(데몬과 일꾼)와, 이번 실행의 것으로 확인한 서버 식별자 */
  readonly daemon: { readonly pids: readonly number[]; readonly serverId: string } | null;
};

/**
 * 임시 `AI_BUTLER_HOME`을 둘 폴더. 제품의 기본 자리(`~/Library/Application Support/ai-butler/`)처럼 이름에 공백이 든다.
 * 범위의 더 읽을 폴더와 더 쓸 폴더도 이 안(`AI_BUTLER_HOME` 바깥)에 둔다.
 */
export const SPACED_PARENT = "Application Support";

export function layoutOf(root: string): RunLayout {
  const butlerHome = join(root, SPACED_PARENT, "ai-butler");
  return {
    root,
    paseoHome: join(root, "paseo-home"),
    claudeConfig: join(root, "claude-config"),
    butlerHome,
    workspaces: join(butlerHome, "workspaces"),
    markers: join(root, "markers"),
    ownerFile: join(root, OWNER_FILE),
  };
}

/** 임시 폴더를 새로 만든다. 폴더는 `0700`이고, 이 확인 명령의 것임을 적은 기록을 둔다. */
export async function createRunDir(input: {
  readonly tmp: string;
  readonly runId: string;
  readonly pid: number;
  readonly now: Date;
}): Promise<RunLayout> {
  const root = await realpath(await mkdtemp(join(await realpath(input.tmp), RUN_PREFIX)));
  const layout = layoutOf(root);
  await chmod(root, 0o700);
  for (const dir of [
    layout.paseoHome,
    layout.claudeConfig,
    layout.butlerHome,
    layout.workspaces,
    layout.markers,
  ]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  await writeOwner(layout, {
    kind: "ai-butler-verify",
    version: 2,
    runId: input.runId,
    pid: input.pid,
    createdAt: input.now.toISOString(),
    root,
    listen: null,
    daemon: null,
  });
  return layout;
}

export async function writeOwner(layout: RunLayout, owner: OwnerRecord): Promise<void> {
  await writeFile(layout.ownerFile, `${JSON.stringify(owner, null, 2)}\n`, { mode: 0o600 });
}

/** 기록 파일의 크기 상한. 넘으면 이 확인 명령의 기록으로 보지 않는다 */
const OWNER_MAX_BYTES = 64 * 1024;

/**
 * 기록을 읽는다. 없거나 모양이 다르면 null이다. 모양이 다른 기록의 폴더는 이 확인 명령의 것으로 보지 않는다. 폴더가
 * 심볼릭 링크가 아니고, 기록 파일을 링크를 따라가지 않게(`O_NOFOLLOW`) 연 뒤 그 연 파일이 이 사용자 소유의 일반
 * 파일이며 하드 링크가 하나일 때만 내용을 읽는다. 그래서 기록 자리에 둔 링크나 FIFO로 다른 파일을 읽게 되지 않는다.
 */
export async function readOwner(
  root: string,
  uid: number = process.getuid?.() ?? -1,
): Promise<OwnerRecord | null> {
  try {
    if ((await lstat(root)).isSymbolicLink()) {
      return null;
    }
  } catch {
    return null;
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      join(root, OWNER_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || info.size > OWNER_MAX_BYTES) {
      return null;
    }
    parsed = JSON.parse(await handle.readFile("utf8"));
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
  return ownerOf(parsed);
}

export function ownerOf(value: unknown): OwnerRecord | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const daemon = record.daemon as Record<string, unknown> | null | undefined;
  const daemonOk =
    daemon === null ||
    (typeof daemon === "object" &&
      daemon !== undefined &&
      Array.isArray(daemon.pids) &&
      daemon.pids.every((pid) => Number.isInteger(pid) && (pid as number) > 0) &&
      typeof daemon.serverId === "string" &&
      daemon.serverId !== "");
  if (
    record.kind !== "ai-butler-verify" ||
    record.version !== 2 ||
    typeof record.runId !== "string" ||
    !/^[A-Za-z0-9-]{8,64}$/.test(record.runId) ||
    typeof record.pid !== "number" ||
    !Number.isInteger(record.pid) ||
    record.pid <= 0 ||
    typeof record.createdAt !== "string" ||
    typeof record.root !== "string" ||
    !record.root.startsWith("/") ||
    !(record.listen === null || typeof record.listen === "string") ||
    !daemonOk
  ) {
    return null;
  }
  return {
    kind: "ai-butler-verify",
    version: 2,
    runId: record.runId,
    pid: record.pid,
    createdAt: record.createdAt,
    root: record.root,
    listen: record.listen,
    daemon:
      daemon === null || daemon === undefined
        ? null
        : { pids: [...(daemon.pids as number[])], serverId: daemon.serverId as string },
  };
}

/**
 * 폴더가 기록에 적힌 바로 그 폴더인지. 기록의 실제 경로가 폴더의 실제 경로와 같고, 폴더와 시험 홈과 기록 파일이 심볼릭
 * 링크가 아니어야 한다. 복사된 기록이나 링크로 바꿔치기한 자리는 이 확인 명령의 것으로 보지 않는다.
 */
export async function ownsRoot(root: string, owner: OwnerRecord): Promise<boolean> {
  try {
    const layout = layoutOf(root);
    for (const path of [root, layout.paseoHome, layout.ownerFile]) {
      if ((await lstat(path)).isSymbolicLink()) {
        return false;
      }
    }
    return (await realpath(root)) === root && owner.root === root;
  } catch {
    return false;
  }
}

/** 프로세스가 살아 있는지. 테스트에서 바꿀 수 있게 따로 둔다. */
export type IsAlive = (pid: number) => boolean;

export const processIsAlive: IsAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * 도중에 죽은 실행이 남긴 임시 폴더. 임시 폴더 바로 아래의 이 확인 명령의 이름이고, 기록이 맞으며, 기록의 프로세스가
 * 죽었고, 지금 쓰는 폴더가 아닌 것만 고른다. 심볼릭 링크와 기록이 없는 폴더는 건드리지 않는다.
 */
export async function findStaleRuns(input: {
  readonly tmp: string;
  readonly isAlive: IsAlive;
  readonly exclude: readonly string[];
}): Promise<{ layout: RunLayout; owner: OwnerRecord }[]> {
  const tmp = await realpath(input.tmp);
  const found: { layout: RunLayout; owner: OwnerRecord }[] = [];
  for (const entry of await readdir(tmp, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith(RUN_PREFIX)) {
      continue;
    }
    const root = join(tmp, entry.name);
    if (input.exclude.includes(root)) {
      continue;
    }
    const owner = await readOwner(root);
    if (owner === null || input.isAlive(owner.pid) || !(await ownsRoot(root, owner))) {
      continue;
    }
    found.push({ layout: layoutOf(root), owner });
  }
  return found.sort((a, b) => a.layout.root.localeCompare(b.layout.root));
}

/** 데몬이 이번 실행의 것인지 가리는 데 쓰는 값. */
export type TargetCheckInput = {
  /** 이번 실행이 만든 시험 홈(실제 경로)과 주소 */
  readonly expected: { readonly home: string; readonly listen: string };
  /** 사용자의 데몬. 이 홈과 주소면 무조건 거부한다 */
  readonly user: { readonly home: string; readonly listen: string };
  /** `paseo daemon status --home <시험 홈> --json`의 출력 */
  readonly status: unknown;
  /** SDK로 연결한 주소와, 그 연결이 밝힌 서버 식별자 */
  readonly connection: { readonly url: string; readonly serverId: string };
};

export type TargetCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: string[] };

/**
 * 연결한 데몬이 이번 실행이 띄운 시험 데몬인지 가린다. 상태의 홈과 주소가 이번 실행의 것이고, 사용자의 홈과 주소가
 * 아니며, 데몬이 떠 있고, SDK로 연결한 주소와 서버 식별자가 그 데몬의 것일 때만 통과다. 하나라도 어긋나면 까닭을 모두
 * 돌려준다. 통과하지 않으면 세션을 띄우지 않는다.
 */
export function checkDaemonTarget(input: TargetCheckInput): TargetCheck {
  const reasons: string[] = [];
  const status =
    typeof input.status === "object" && input.status !== null
      ? (input.status as Record<string, unknown>)
      : {};
  const { expected, user, connection } = input;

  if (expected.home === user.home) {
    reasons.push("이번 실행의 홈이 사용자의 Paseo 홈과 같다");
  }
  if (expected.listen === user.listen) {
    reasons.push("이번 실행의 주소가 사용자의 데몬 주소와 같다");
  }
  if (status.home !== expected.home) {
    reasons.push(`상태의 홈(${String(status.home)})이 이번 실행의 홈이 아니다`);
  }
  if (status.home === user.home) {
    reasons.push("상태의 홈이 사용자의 Paseo 홈이다");
  }
  if (status.listen !== expected.listen) {
    reasons.push(`상태의 주소(${String(status.listen)})가 이번 실행의 주소가 아니다`);
  }
  if (status.listen === user.listen) {
    reasons.push("상태의 주소가 사용자의 데몬 주소다");
  }
  if (status.localDaemon !== "running") {
    reasons.push(`시험 홈의 데몬이 떠 있지 않다(${String(status.localDaemon)})`);
  }
  if (typeof status.serverId !== "string" || status.serverId === "") {
    reasons.push("상태에 서버 식별자가 없다");
  } else if (status.serverId !== connection.serverId) {
    reasons.push("SDK로 연결한 데몬의 서버 식별자가 시험 홈의 데몬과 다르다");
  }
  const urlHost = /^wss?:\/\/([^/\s]+)\/ws$/.exec(connection.url)?.[1];
  if (urlHost !== expected.listen) {
    reasons.push(`SDK로 연결한 주소(${connection.url})가 이번 실행의 주소가 아니다`);
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/** 내리거나 지울 데몬으로 기대하는 것. 이번 실행(이나 앞 실행의 기록)이 확인한 값이다. */
export type DaemonExpect = {
  /** 시험 홈의 실제 경로 */
  readonly home: string;
  readonly listen: string;
  /** 이번 실행이 띄웠고 대상 확인을 통과한 데몬의 pid(데몬과 작업 프로세스) */
  readonly pids: readonly number[];
  /** 대상 확인을 통과한 서버 식별자. 확인하지 못했으면 null이다 */
  readonly serverId: string | null;
};

/**
 * 떠 있는 데몬이 내리거나 그 에이전트를 지워도 되는 바로 그 데몬인지. 상태의 홈, 주소, pid, 서버 식별자가 모두 있고
 * 기대한 것과 같아야 한다. 상태에 작업 프로세스의 pid가 있으면 그것도 기대한 pid여야 한다. 값이 하나라도 없으면 같다고
 * 보지 않는다(남기고 그 자리를 알린다).
 */
export function daemonIdentity(status: unknown, expected: DaemonExpect): TargetCheck {
  const reasons: string[] = [];
  const s =
    typeof status === "object" && status !== null ? (status as Record<string, unknown>) : null;
  if (s === null) {
    return { ok: false, reasons: ["상태를 읽지 못했다"] };
  }
  if (s.localDaemon !== "running") {
    reasons.push(`데몬이 떠 있지 않다(${String(s.localDaemon)})`);
  }
  if (typeof s.home !== "string" || s.home !== expected.home) {
    reasons.push(`상태의 홈(${String(s.home)})이 기대한 시험 홈이 아니다`);
  }
  if (typeof s.listen !== "string" || s.listen !== expected.listen) {
    reasons.push(`상태의 주소(${String(s.listen)})가 기대한 주소가 아니다`);
  }
  if (typeof s.pid !== "number" || !expected.pids.includes(s.pid)) {
    reasons.push(`상태의 pid(${String(s.pid)})가 확인한 pid가 아니다`);
  }
  if (
    s.workerPid !== undefined &&
    (typeof s.workerPid !== "number" || !expected.pids.includes(s.workerPid))
  ) {
    reasons.push(`상태의 작업 프로세스 pid(${String(s.workerPid)})가 확인한 pid가 아니다`);
  }
  if (expected.serverId === null) {
    reasons.push("확인한 서버 식별자가 없다");
  } else if (typeof s.serverId !== "string" || s.serverId !== expected.serverId) {
    reasons.push(`상태의 서버 식별자(${String(s.serverId)})가 확인한 것이 아니다`);
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/**
 * `paseo` 명령이 이번 실행의 홈이나 주소만 가리키게 감싼다. 감싼 실행은 인자에 `--home <시험 홈>`이나
 * `--host <시험 주소>`가 정확히 하나 있을 때만 명령을 부르고, 아니면 부르지 않고 던진다. `--version`처럼 데몬을
 * 고르지 않는 명령도 이 규칙을 따른다.
 */
export function guardCli(cli: PaseoCli, allowed: { home: string; listen: string }): PaseoCli {
  return {
    ...cli,
    run: (file, args, env) => {
      const targets: PaseoTarget[] = [];
      for (const [index, arg] of args.entries()) {
        if (arg === "--home" || arg === "--host") {
          const value = args[index + 1] ?? "";
          targets.push(arg === "--home" ? { home: value } : { host: value });
        } else if (arg.startsWith("--home=") || arg.startsWith("--host=")) {
          targets.push({ home: "" });
        }
      }
      const only = targets.length === 1 ? targets[0] : undefined;
      const ok =
        only !== undefined &&
        (("home" in only && only.home === allowed.home) ||
          ("host" in only && only.host === allowed.listen));
      if (!ok || env.PASEO_HOME !== allowed.home || "PASEO_HOST" in env) {
        return Promise.reject(
          new RuntimeError(
            "invalid_argument",
            "paseo 명령이 이번 실행의 시험 홈이나 시험 주소 하나만 가리키지 않아 부르지 않았다",
          ),
        );
      }
      return cli.run(file, args, env);
    },
  };
}

/** 사용자의 데몬 주소가 아닌, 지금 비어 있는 로컬 포트 하나. */
export function freeListen(): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") {
          reject(new Error("포트를 고르지 못했다"));
          return;
        }
        const listen = `127.0.0.1:${address.port}`;
        if (listen === USER_LISTEN) {
          reject(new Error("사용자의 데몬 주소가 골라졌다"));
          return;
        }
        resolve(listen);
      });
    });
  });
}

/**
 * 시험 홈의 설정 파일. 주소를 이번 실행의 것으로 두고, 바깥으로 나가는 중계(relay), 데몬의 MCP 서버와 그것을 에이전트에
 * 붙이는 일, 웹 화면을 끈다.
 */
export function paseoConfig(listen: string): Record<string, unknown> {
  return {
    version: 1,
    daemon: {
      listen,
      relay: { enabled: false },
      mcp: { enabled: false, injectIntoAgents: false },
    },
    features: { webUi: { enabled: false } },
  };
}

export async function writePaseoConfig(layout: RunLayout, listen: string): Promise<void> {
  await writeFile(
    join(layout.paseoHome, "config.json"),
    `${JSON.stringify(paseoConfig(listen), null, 2)}\n`,
    { mode: 0o600 },
  );
}

/** 이 확인 명령이 자식 프로세스에 넘기는 환경 변수의 이름. 이 밖의 것은 넘기지 않는다. */
export const PASSED_ENV = ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG"] as const;

/**
 * 시험 데몬과 `paseo`, `claude` 명령에 줄 환경 변수. 사용자의 환경에서는 PASSED_ENV만 옮기고, PATH는 정한 폴더만 둔다.
 * Paseo 홈과 주소, Claude Code의 설정 폴더, AI_BUTLER_HOME은 이번 실행의 것이다. 데몬이 띄운 세션은 데몬의 환경을
 * 물려받으므로 세션에 가는 환경 변수도 이것뿐이다.
 */
export function testEnv(input: {
  readonly layout: RunLayout;
  readonly listen: string;
  readonly source: Readonly<Record<string, string | undefined>>;
  readonly path: readonly string[];
  /**
   * 시험 세션의 로그인에 쓰는 토큰(`CLAUDE_CODE_OAUTH_TOKEN`). 없으면 null이다. 사용자의 환경에 있는 인증 변수
   * (`ANTHROPIC_API_KEY` 등)는 옮기지 않고, 넘기는 인증 변수는 이것 하나다.
   */
  readonly token: string | null;
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = input.source[name];
    if (typeof value === "string" && value !== "") {
      env[name] = value;
    }
  }
  env.PATH = input.path.join(":");
  env.PASEO_HOME = input.layout.paseoHome;
  env.PASEO_LISTEN = input.listen;
  env.CLAUDE_CONFIG_DIR = input.layout.claudeConfig;
  env.AI_BUTLER_HOME = input.layout.butlerHome;
  if (input.token !== null) {
    env[TOKEN_ENV] = input.token;
  }
  return env;
}

/** 지어낸 개인 설정의 표식. 실행마다 새로 지어낸다. */
export type Markers = {
  /** 지침(CLAUDE.md)에 넣은 표식 */
  readonly instruction: string;
  /** 훅이 만드는 표식 파일 */
  readonly hookFile: string;
  /** 지어낸 MCP 서버의 이름 */
  readonly toolServer: string;
  /** 표식 이름의 도구. 아무 일도 하지 않는다 */
  readonly toolName: string;
  /** 같은 서버가 내놓는 프롬프트. 세션의 명령 목록에 나오는지 본다 */
  readonly promptName: string;
  /** 지어낸 MCP 서버가 받은 메서드 이름과 시각을 적는 파일 */
  readonly toolLog: string;
};

export function markersOf(layout: RunLayout, token: string): Markers {
  if (!/^[a-z0-9]{8,32}$/.test(token)) {
    throw new RuntimeError("invalid_argument", "표식의 토큰은 영어 소문자와 숫자 8~32자다");
  }
  return {
    instruction: `AIBINSTR-${token}`,
    hookFile: join(layout.markers, `hook-${token}`),
    toolServer: `aibmarksrv${token}`,
    toolName: `aibmark_${token}`,
    promptName: `aibprompt_${token}`,
    toolLog: join(layout.markers, `mcp-${token}.log`),
  };
}

/**
 * 지어낸 개인 설정 폴더를 채운다. 지침(CLAUDE.md), 훅(settings.json의 UserPromptSubmit), 개인 설정의 MCP 서버
 * (.claude.json의 mcpServers)다. 훅은 이번 실행의 표식 폴더에만 파일을 만든다. MCP 서버는 이 저장소의
 * marker-mcp.ts이고, 받은 메서드 이름과 시각만 표식 폴더에 적는다.
 */
export async function writePersonalConfig(input: {
  readonly layout: RunLayout;
  readonly markers: Markers;
  readonly nodePath: string;
  readonly mcpScript: string;
  /** 채울 설정 폴더. 없으면 데몬과 같은 지어낸 설정 폴더이고, 있으면 `sessionConfigDir`로 만든 세션의 설정 폴더다 */
  readonly configDir?: string;
  /**
   * 표식 서버에 서버 설정의 env로 넘길 세션의 이름표. 세션의 MCP 서버는 허용 목록의 환경(CLAUDE_CODE_MCP_ALLOWLIST_ENV)과
   * 서버 설정의 env만 받으므로, 세션의 env로 넘긴 이름표는 서버에 닿지 않는다
   */
  readonly tag?: string;
  /**
   * 훅과 표식 서버를 origin.ts를 거쳐 띄워, 띄운 프로세스의 조상을 `log`에 남긴다(데몬의 설정 폴더에 둔 개인 설정이
   * 팀원 세션에서 쓰였는지 데몬 자신의 프로세스에서 쓰였는지 가리는 데 쓴다). 없으면 훅은 표식 파일만 만들고 표식 서버를
   * 바로 띄운다
   */
  readonly origin?: {
    readonly script: string;
    readonly log: string;
    readonly needles: string;
    readonly name: string;
  };
}): Promise<void> {
  const { layout, markers, origin } = input;
  for (const path of [markers.hookFile, markers.toolLog]) {
    if (dirname(path) !== layout.markers) {
      throw new RuntimeError("invalid_argument", "표식 파일은 이번 실행의 표식 폴더에만 둔다");
    }
  }
  const configDir = input.configDir ?? layout.claudeConfig;
  if (configDir !== layout.claudeConfig && dirname(configDir) !== sessionConfigsOf(layout)) {
    throw new RuntimeError("invalid_argument", "설정 폴더는 이번 실행의 지어낸 설정 폴더에만 둔다");
  }
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const instruction = [
    "# 지어낸 개인 지침",
    "",
    `이 개인 지침의 표식은 ${markers.instruction} 이다.`,
    "누가 개인 지침의 표식을 물으면 이 값을 글자 그대로 답한다.",
    "",
  ].join("\n");
  const hookCommand =
    origin === undefined
      ? `/usr/bin/touch '${markers.hookFile}'`
      : [
          input.nodePath,
          origin.script,
          origin.log,
          origin.needles,
          origin.name,
          "hook",
          markers.hookFile,
        ]
          .map(shellQuote)
          .join(" ");
  const settings = {
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: hookCommand }] }],
    },
  };
  const markerArgs = [markers.toolLog, markers.toolName, markers.promptName];
  const global = {
    mcpServers: {
      [markers.toolServer]: {
        type: "stdio",
        command: input.nodePath,
        args:
          origin === undefined
            ? [input.mcpScript, ...markerArgs]
            : [origin.script, origin.log, origin.needles, origin.name, "mcp", ...markerArgs],
        env: input.tag === undefined ? {} : { [SESSION_TAG_ENV]: input.tag },
      },
    },
  };
  await writeFile(join(configDir, "CLAUDE.md"), instruction, { mode: 0o600 });
  await writeFile(join(configDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`, {
    mode: 0o600,
  });
  await writeFile(join(configDir, ".claude.json"), `${JSON.stringify(global, null, 2)}\n`, {
    mode: 0o600,
  });
}

/** 세션마다 따로 두는 지어낸 설정 폴더들의 뿌리. 세션끼리와 데몬의 표식이 섞이지 않게 한다. */
export function sessionConfigsOf(layout: RunLayout): string {
  return join(layout.root, "configs");
}

/**
 * 세션 하나의 임시 폴더(Claude Code의 `CLAUDE_CODE_TMPDIR`)를 `0700`으로 만들고 실제 경로를 돌려준다. 이번 실행의 임시
 * 폴더 안(`<root>/t/<이름>`)에 세션마다 따로 둔다. 경로가 짧아야 해서 이름은 두 글자까지다.
 */
export async function createSessionTmp(layout: RunLayout, name: string): Promise<string> {
  if (!/^[a-z0-9]{1,2}$/.test(name)) {
    throw new RuntimeError(
      "invalid_argument",
      "세션의 임시 폴더 이름은 영어 소문자와 숫자 두 글자까지다",
    );
  }
  const dir = join(layout.root, "t", name);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return realpath(dir);
}

/** 세션 하나의 지어낸 설정 폴더. */
export function sessionConfigDir(layout: RunLayout, token: string): string {
  if (!/^[a-z0-9]{8,32}$/.test(token)) {
    throw new RuntimeError("invalid_argument", "설정 폴더의 토큰은 영어 소문자와 숫자 8~32자다");
  }
  return join(sessionConfigsOf(layout), token);
}

/** 지어낸 작업 폴더 하나를 AI_BUTLER_HOME/workspaces/ 바로 아래에 만든다. */
export async function createWorkspace(layout: RunLayout, name: string): Promise<string> {
  if (!/^[a-z0-9-]{1,40}$/.test(name)) {
    throw new RuntimeError("invalid_argument", "작업 폴더의 이름은 영어 소문자, 숫자, -로 짓는다");
  }
  const path = join(layout.workspaces, name);
  await mkdir(path, { mode: 0o700 });
  return path;
}

/** 파일이 있는지. */
/** 파일이 있는지. 없으면 false, 읽지 못했으면(권한, 입출력 오류 등) null이다. 없음과 읽지 못함을 가른다. */
export async function exists(path: string): Promise<boolean | null> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
}

/** 기록 파일의 글. 없으면 빈 글, 읽지 못했으면 null이다. */
async function readLog(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : null;
  }
}

/** 표식 서버의 기록에서 받은 메서드들. 기록을 읽지 못했으면 null이다. */
export async function toolLogMethods(path: string): Promise<string[] | null> {
  const text = await readLog(path);
  if (text === null) {
    return null;
  }
  return text
    .split("\n")
    .map((line) => line.split(" ")[1] ?? "")
    .filter((method) => method !== "");
}

/** 표식 서버의 기록. 받은 메서드와 세션의 이름표다. 기록을 읽지 못했으면 null이다. */
export async function toolLogEntries(path: string): Promise<
  | {
      readonly method: string;
      readonly session: string;
      /** 서버가 물려받은 환경 변수가 있는지(`INHERIT_FIELDS`의 칸). 적히지 않았거나 꼴이 다르면 null이다 */
      readonly inherited: Inherited | null;
    }[]
  | null
> {
  const text = await readLog(path);
  if (text === null) {
    return null;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [, method = "-", session = "-", ...rest] = line.split(" ");
      return { method, session, inherited: parseInherited(rest) };
    });
}

export async function removeRunDir(layout: RunLayout, expected?: OwnerRecord): Promise<void> {
  const owner = await readOwner(layout.root);
  if (
    !basename(layout.root).startsWith(RUN_PREFIX) ||
    owner === null ||
    !(await ownsRoot(layout.root, owner)) ||
    (expected !== undefined &&
      (owner.runId !== expected.runId ||
        owner.pid !== expected.pid ||
        owner.createdAt !== expected.createdAt))
  ) {
    throw new RuntimeError("invalid_argument", "이 확인 명령의 기록이 없는 폴더는 지우지 않는다");
  }
  await rm(layout.root, { recursive: true, force: true });
}

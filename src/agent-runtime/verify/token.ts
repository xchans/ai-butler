// 확인 명령이 시험 세션의 로그인에 쓰는 토큰을 받는 곳과, 출력에서 그 값을 가리는 곳.
//
// 토큰은 사용자가 자기 터미널에서 `claude setup-token`으로 만든 것이다. 확인 명령은 이 값을 두 곳에서만 받는다.
// 자기 환경 변수 CLAUDE_CODE_OAUTH_TOKEN, 없으면 ~/.config/ai-butler/verify.env의 `CLAUDE_CODE_OAUTH_TOKEN=<값>` 한
// 줄이다. 값은 시험 데몬의 환경에만 넣는다. 파일, 소유 기록, 꼬리표, 지시, 로그, 출력, 오류의 글에는 넣지 않는다.
import { constants } from "node:fs";
import { lstat, open, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

/** Claude Code가 로그인에 읽는 환경 변수. 시험 데몬에 넘기는 인증 변수는 이것 하나다. */
export const TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";

/** 토큰을 적어 두는 파일. 저장소 밖에 있다. */
export function defaultTokenFile(home: string = homedir()): string {
  return join(home, ".config", "ai-butler", "verify.env");
}

/** 팀원이 읽지 못하게 막을 폴더. 토큰 파일이 든 폴더다. */
export function tokenDir(home: string = homedir()): string {
  return join(home, ".config", "ai-butler");
}

/** 받은 곳. 출력에는 값이 아니라 이것만 적는다. */
export type TokenSource = "env" | "file";

export type TokenLookup =
  | { readonly found: true; readonly value: string; readonly source: TokenSource }
  | {
      readonly found: false;
      /** 파일을 읽지 않았거나 쓰지 않은 까닭. 값은 들어 있지 않다 */
      readonly reasons: readonly string[];
    };

/** 출력에 적는 토큰의 상태. 값은 적지 않는다. */
export function describeToken(lookup: TokenLookup, file: string): string {
  if (!lookup.found) {
    return "없음";
  }
  return lookup.source === "env" ? `있음 (환경 변수 ${TOKEN_ENV})` : `있음 (파일 ${file})`;
}

/** 토큰이 없을 때 출력하는 준비 방법 */
export function tokenHowTo(file: string): string[] {
  return [
    "시험 세션의 로그인에 쓸 토큰이 없어 시험 데몬도 세션도 띄우지 않고 끝낸다.",
    "준비하는 방법:",
    "  1. 자기 터미널에서 `claude setup-token`을 실행해 토큰을 만든다.",
    `  2. 폴더가 없으면 만든다: mkdir -p -m 700 ${dirname(file)}`,
    `  3. ${file}에 \`${TOKEN_ENV}=<토큰>\` 한 줄로 적는다. 저장소 안에 두지 않는다.`,
    `  4. 권한을 0600으로 둔다: chmod 600 ${file}`,
    `  또는 확인 명령을 띄울 때 환경 변수 ${TOKEN_ENV}에 넣어 넘긴다.`,
  ];
}

type FileCheck = {
  /** 파일. 저장소 밖이어야 한다 */
  readonly file: string;
  /** 저장소의 뿌리. 파일이 이 안이면 읽지 않는다 */
  readonly repoRoot: string;
  /** 지금 사용자의 uid. 파일의 소유자가 이 사람이어야 한다 */
  readonly uid: number;
};

/** `child`가 `parent`와 같거나 그 안인지. 둘 다 실제 경로로 푼 것이어야 한다. */
function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  // 첫 성분이 정확히 ..일 때만 밖이다. `..cfg`처럼 이름이 ..으로 시작하는 폴더는 안이다.
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

/**
 * 토큰 파일에서 `CLAUDE_CODE_OAUTH_TOKEN=<값>` 줄을 읽는다. 저장소 밖의 일반 파일(심볼릭 링크가 아님)이고 권한이 0600,
 * 소유자가 지금 사용자일 때만 읽는다. 다른 이름의 줄은 보지 않는다. 그 줄이 없거나 둘 이상이거나 값이 비었으면 쓰지
 * 않는다. 까닭에는 값을 넣지 않는다.
 */
async function readTokenFile(
  check: FileCheck,
): Promise<{ value: string } | { reason: string | null }> {
  let link: Awaited<ReturnType<typeof lstat>>;
  try {
    link = await lstat(check.file);
  } catch {
    return { reason: null };
  }
  if (link.isSymbolicLink()) {
    return { reason: `${check.file}가 심볼릭 링크여서 읽지 않았다` };
  }
  if (!link.isFile()) {
    return { reason: `${check.file}가 일반 파일이 아니어서 읽지 않았다` };
  }
  const [realFile, realRepo] = await Promise.all([
    realpath(check.file),
    realpath(check.repoRoot).catch(() => check.repoRoot),
  ]);
  if (within(realRepo, realFile)) {
    return { reason: `${check.file}가 저장소 안에 있어 읽지 않았다` };
  }
  // 확인과 읽기 사이에 바뀌지 않게, 심볼릭 링크를 따라가지 않고 연 파일 자체를 다시 본다.
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(check.file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return { reason: `${check.file}를 열지 못해 읽지 않았다` };
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== link.ino || opened.dev !== link.dev) {
      return { reason: `${check.file}가 확인하는 동안 바뀌어 읽지 않았다` };
    }
    if ((opened.mode & 0o777) !== 0o600) {
      return {
        reason: `${check.file}의 권한이 ${(opened.mode & 0o777).toString(8).padStart(4, "0")}이어서 읽지 않았다. 0600이어야 한다`,
      };
    }
    if (opened.uid !== check.uid) {
      return { reason: `${check.file}의 소유자가 지금 사용자가 아니어서 읽지 않았다` };
    }
    const text = await handle.readFile({ encoding: "utf8" });
    const prefix = `${TOKEN_ENV}=`;
    const lines = text.split(/\r?\n/).filter((line) => line.startsWith(prefix));
    if (lines.length === 0) {
      return { reason: `${check.file}에 ${TOKEN_ENV} 줄이 없다` };
    }
    if (lines.length > 1) {
      return { reason: `${check.file}에 ${TOKEN_ENV} 줄이 둘 이상이어서 쓰지 않았다` };
    }
    const value = (lines[0] ?? "").slice(prefix.length).trim();
    if (value === "") {
      return { reason: `${check.file}의 ${TOKEN_ENV} 값이 비어 있다` };
    }
    return { value };
  } finally {
    await handle.close();
  }
}

/**
 * 토큰의 모양. 영문자, 숫자와 `-._~+/=`만 쓰고 4096자까지다. 따옴표, 역슬래시, 공백, 줄바꿈, 제어 문자가 든 값은 쓰지 않는다
 * (출력과 덤프에서 이스케이프된 꼴로 가림을 비켜 가지 않게 한다).
 */
export function tokenShaped(value: string): boolean {
  return /^[A-Za-z0-9._~+/=-]{1,4096}$/.test(value);
}

/**
 * 토큰을 찾는다. 환경 변수가 있으면 그것을 쓰고 파일은 보지 않는다. 없으면 파일을 본다. 받은 값은 돌려주기만 하고
 * 어디에도 적지 않는다.
 */
export async function findToken(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly file: string;
  readonly repoRoot: string;
  readonly uid: number;
}): Promise<TokenLookup> {
  const fromEnv = input.env[TOKEN_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
    const value = fromEnv.trim();
    return tokenShaped(value)
      ? { found: true, value, source: "env" }
      : {
          found: false,
          reasons: [`환경 변수 ${TOKEN_ENV}의 값에 토큰에 쓰지 않는 문자가 있어 쓰지 않았다`],
        };
  }
  const read = await readTokenFile(input);
  if ("value" in read) {
    return tokenShaped(read.value)
      ? { found: true, value: read.value, source: "file" }
      : {
          found: false,
          reasons: [`${input.file}의 ${TOKEN_ENV} 값에 토큰에 쓰지 않는 문자가 있어 쓰지 않았다`],
        };
  }
  return { found: false, reasons: read.reason === null ? [] : [read.reason] };
}

/** 가린 자리에 넣는 글 */
export const REDACTED = "<가림>";

/**
 * 확인 명령의 출력이 모두 거쳐 나가는 곳. 숨길 값으로 등록한 글이 들어 있으면 `<가림>`으로 바꾼 뒤 내보낸다.
 * 팀원의 답, 타임라인에서 옮긴 것, 오류, 근거가 모두 여기를 지난다.
 */
export type Output = {
  readonly line: (text: string) => void;
  /** 이 값을 출력에서 가린다. 빈 글은 등록하지 않는다 */
  readonly hide: (secret: string) => void;
  /** 지금까지 가리기로 한 값. 덤프도 이 목록을 쓴다 */
  readonly hidden: () => readonly string[];
};

export function createOutput(write: (text: string) => void): Output {
  const secrets: string[] = [];
  const mask = (text: string): string => {
    let masked = text;
    for (const secret of secrets) {
      masked = masked.split(secret).join(REDACTED);
    }
    return masked;
  };
  return {
    line: (text) => write(mask(String(text))),
    hide: (secret) => {
      if (secret !== "" && !secrets.includes(secret)) {
        secrets.push(secret);
        // 긴 값을 먼저 가려, 한 값이 다른 값의 일부여도 남는 조각이 없게 한다.
        secrets.sort((a, b) => b.length - a.length);
      }
    },
    hidden: () => [...secrets],
  };
}

/**
 * 폴더 아래에서 비밀의 값이 든 파일을 찾는다. 찾은 파일(`found`)과 읽지 못한 파일이나 폴더(`unreadable`)를 폴더에서의
 * 상대 경로로 돌려준다. 읽지 못한 것이 있으면 값이 없다고 말할 수 없으므로 부르는 쪽은 검사 실패로 다룬다. 심볼릭
 * 링크는 따라가지 않는다(이번 실행이 만든 것이 아닌 곳을 읽지 않는다).
 */
export async function filesContaining(
  root: string,
  secret: string,
): Promise<{ readonly found: string[]; readonly unreadable: string[] }> {
  const found: string[] = [];
  const unreadable: string[] = [];
  if (secret === "") {
    return { found, unreadable };
  }
  const needle = Buffer.from(secret, "utf8");
  const walk = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      unreadable.push(relative(root, dir) || ".");
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile()) {
        let bytes: Buffer;
        try {
          bytes = await readFile(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            unreadable.push(relative(root, path));
          }
          continue;
        }
        if (bytes.includes(needle)) {
          found.push(relative(root, path));
        }
      }
    }
  };
  await walk(root);
  return { found: found.sort(), unreadable: unreadable.sort() };
}

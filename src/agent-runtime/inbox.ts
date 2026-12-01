// 세션의 제출함. 보고 도구가 받은 보고를 파일로 남기고, 런타임이 읽어 간다.
//
// 제출함은 세션마다 폴더 하나다(`$AI_BUTLER_HOME/agent-runtime/inbox/<세션>/`, 0700). 안에 있는 것:
//   turn.json                         지금 턴의 번호. 런타임이 `start`와 `send`에서 올려 적는다(writeTurn)
//   closed                            있으면 닫힌 제출함이다. 런타임이 세션을 끝낼 때 만든다(closeInbox)
//   report-<턴>-<차례>-<종류>.json      보고 하나. 보고 도구가 임시 이름으로 쓴 뒤 이름을 바꾼다
//   final-<턴>.json                   그 턴에 질문이나 결과를 받았다는 표식. 그 보고 파일과 같은 내용(하드 링크)이다
//   seq.json                          그 턴에서 다음에 줄 차례. 보고 파일이 치워져도 차례를 다시 쓰지 않는다
//   lock                              쓰기를 한 번에 하나로 줄 세우는 잠금(O_EXLOCK). 세션 하나에 보고 도구가 둘 떠도 겹치지 않는다
//   .tmp-*                            쓰는 중인 파일. 읽는 함수는 보지 않는다
//
// 표식은 보고 파일과 따로 남고 턴이 바뀔 때까지 지우지 않는다. 런타임이 보고 파일을 치운 뒤 보고 도구가 다시 떠도 같은
// 턴에 질문이나 결과를 두 번 받지 않는다. 보고 파일과 표식 가운데 하나만 남은 채 보고 도구가 죽었어도, 읽는 함수는 그
// 턴의 질문이나 결과를 많아야 하나 내놓고(남은 쪽에서 같은 키로), 보고 도구는 그것이 있으니 더 받지 않는다.
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  type FileHandle,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { RuntimeError } from "./errors.ts";
import type { Artifact, ReportKind } from "./types.ts";

export const REPORT_KINDS: readonly ReportKind[] = ["progress", "question", "result"];

/** 보고 도구가 받은 보고 하나. 글은 팀원이 보낸 그대로다. */
export type ReportInput = {
  readonly kind: ReportKind;
  readonly content: string;
  readonly artifacts: readonly Artifact[];
};

/** 제출함에서 읽은 보고 하나 */
export type InboxReport = ReportInput & {
  /** 파일 이름. 같은 보고는 몇 번 읽어도 같은 키다. 런타임은 이 키로 보관에 한 번만 옮긴다 */
  readonly key: string;
  readonly turn: number;
  /** 그 턴 안의 차례. 1부터 */
  readonly seq: number;
  /** 보고 도구가 받은 때. UTC ISO 8601 */
  readonly receivedAt: string;
};

/** 보고 도구의 쓰기 결과. 받지 않았으면 까닭이 있다. */
export type AcceptResult =
  | { readonly accepted: true; readonly key: string; readonly final: boolean }
  | {
      readonly accepted: false;
      readonly why: "closed" | "no_turn" | "turn_over" | "seq_exhausted";
    };

const TURN_FILE = "turn.json";
const CLOSED_FILE = "closed";
const SEQ_FILE = "seq.json";
const LOCK_FILE = "lock";
const TMP_PREFIX = ".tmp-";
/**
 * 차례는 여섯 자리까지 0으로 채우고 넘으면 그대로 적는다. 읽기·쓰기·치우기가 같은 패턴을 쓴다. 차례의 상한은 JS의
 * 안전 정수(`MAX_SEQ`, 16자리)이고, 쓰는 쪽은 그 상한을 넘는 차례를 주지 않는다.
 */
const REPORT_PATTERN = /^report-(\d{8})-(\d{6,16})-(progress|question|result)\.json$/;
/** 차례의 상한. 이보다 큰 차례는 주지 않고 보고를 받지 않는다(`seq_exhausted`). */
export const MAX_SEQ = Number.MAX_SAFE_INTEGER;
const FINAL_PATTERN = /^final-(\d{8})\.json$/;

const LOCK_WAIT_MS = 10_000;
const LOCK_RETRY_MS = 10;
/**
 * macOS의 `open(2)` 플래그 `O_EXLOCK`. 파일을 열면서 배타 잠금(flock)을 건다. 잠금은 그 파일을 닫거나 연 프로세스가
 * 죽으면 운영체제가 푼다. Node는 이 상수를 내보내지 않으므로 값을 적는다(`<sys/fcntl.h>`의 0x20).
 */
const O_EXLOCK = 0x20;

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** 보고 파일의 이름. 턴 번호와 그 턴 안의 차례, 종류가 들어 있다. */
export function reportKey(turn: number, seq: number, kind: ReportKind): string {
  return `report-${pad(turn, 8)}-${pad(seq, 6)}-${kind}.json`;
}

function finalName(turn: number): string {
  return `final-${pad(turn, 8)}.json`;
}

function isFinal(kind: ReportKind): boolean {
  return kind === "question" || kind === "result";
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: unknown }).code as string | undefined;
}

async function existsFile(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** 임시 이름으로 쓴 뒤 이름을 바꾼다. 읽는 쪽은 쓰다 만 내용을 보지 않는다. */
async function writeAtomic(dir: string, name: string, text: string): Promise<void> {
  const tmp = join(dir, `${TMP_PREFIX}${randomBytes(8).toString("hex")}`);
  const handle = await open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, join(dir, name));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 제출함의 쓰기를 한 번에 하나로 줄 세운다. 보고 도구가 둘 떠도, 런타임과 겹쳐도 같다. 잠금 파일을 `O_EXLOCK`으로 열어
 * 잡고, 닫아서 푼다. 잡은 프로세스가 죽으면 운영체제가 풀므로 버려진 잠금을 치우는 단계가 없다. 잠금 파일은 지우지
 * 않는다. 지우면 그사이에 같은 이름의 새 파일을 잡은 쪽과 옛 파일을 잡은 쪽이 함께 들어갈 수 있다.
 */
async function withLock<T>(dir: string, body: () => Promise<T>): Promise<T> {
  if (process.platform !== "darwin") {
    throw new Error("제출함의 잠금은 macOS의 O_EXLOCK을 쓴다");
  }
  const path = join(dir, LOCK_FILE);
  const deadline = Date.now() + LOCK_WAIT_MS;
  let handle: FileHandle;
  for (;;) {
    try {
      handle = await open(
        path,
        constants.O_RDWR |
          constants.O_CREAT |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK |
          O_EXLOCK,
        0o600,
      );
      break;
    } catch (error) {
      if (codeOf(error) !== "EAGAIN" && codeOf(error) !== "EWOULDBLOCK") {
        throw error;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`제출함의 잠금을 잡지 못했다: ${dir}`);
    }
    await sleep(LOCK_RETRY_MS);
  }
  try {
    return await body();
  } finally {
    await handle.close();
  }
}

async function readTurn(dir: string): Promise<number | null> {
  const value = (await readJson(join(dir, TURN_FILE))) as { turn?: unknown } | null;
  return value !== null && Number.isInteger(value.turn) ? (value.turn as number) : null;
}

/** 제출함을 만든다. 폴더는 0700이다. 이미 있으면 그대로 둔다. 런타임이 세션을 띄우기 전에 부른다. */
export async function createInbox(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/**
 * 지금 턴의 번호를 적는다. 런타임이 `start`와 `send`에서 부른다. 번호는 1 이상의 정수이고 앞 번호보다 커야 한다.
 * 올리기 전에 제출함에 남은 보고를 보관에 옮기는 것은 부르는 쪽의 일이다. 지나간 턴의 표식은 이때 치운다.
 */
export async function writeTurn(dir: string, turn: number): Promise<void> {
  if (!Number.isInteger(turn) || turn < 1 || turn > 99_999_999) {
    throw new RuntimeError("invalid_argument", `턴 번호는 1 이상의 정수여야 한다: ${turn}`);
  }
  await withLock(dir, async () => {
    const current = await readTurn(dir);
    if (current !== null && turn <= current) {
      throw new RuntimeError(
        "invalid_argument",
        `턴 번호는 앞 번호(${current})보다 커야 한다: ${turn}`,
      );
    }
    await writeAtomic(dir, TURN_FILE, JSON.stringify({ turn }));
    // 지나간 턴의 표식은 더 쓸 데가 없다. 그 턴에 두 번 받지 않게 막는 것이 표식의 일인데 턴이 바뀌었고, 부르는 쪽은
    // 턴을 올리기 전에 남은 보고를 보관에 옮겼다. 보고 파일이 아직 남아 있어도 그 파일에서 같은 키로 읽힌다.
    for (const name of await readdir(dir)) {
      const match = FINAL_PATTERN.exec(name);
      if (match !== null && Number(match[1]) < turn) {
        await unlink(join(dir, name)).catch((error: unknown) => {
          if (codeOf(error) !== "ENOENT") {
            throw error;
          }
        });
      }
    }
  });
}

/** 제출함을 닫는다. 그 뒤로는 보고를 받지 않는다. 런타임이 세션을 끝낼 때 부른다. 다시 불러도 된다. */
export async function closeInbox(dir: string): Promise<void> {
  await withLock(dir, async () => {
    await writeAtomic(dir, CLOSED_FILE, "");
  });
}

/** 그 턴에 질문이나 결과를 이미 받았는지. 표식이나, 그 턴의 질문·결과 보고 파일 가운데 하나라도 있으면 받은 것이다. */
function finalTaken(turn: number, names: readonly string[]): boolean {
  if (names.includes(finalName(turn))) {
    return true;
  }
  return names.some((name) => {
    const match = REPORT_PATTERN.exec(name);
    return match !== null && Number(match[1]) === turn && isFinal(match[3] as ReportKind);
  });
}

/** 그 턴에서 다음에 줄 차례. 적어 둔 차례와 남아 있는 파일의 차례 가운데 큰 것의 다음이다. */
async function nextSeq(dir: string, turn: number, names: readonly string[]): Promise<number> {
  const saved = (await readJson(join(dir, SEQ_FILE))) as { turn?: unknown; next?: unknown } | null;
  let next =
    saved !== null && saved.turn === turn && Number.isInteger(saved.next)
      ? (saved.next as number)
      : 1;
  for (const name of names) {
    const match = REPORT_PATTERN.exec(name);
    if (match !== null && Number(match[1]) === turn) {
      next = Math.max(next, Number(match[2]) + 1);
    }
  }
  const marker = (await readJson(join(dir, finalName(turn)))) as { seq?: unknown } | null;
  if (marker !== null && Number.isInteger(marker.seq)) {
    next = Math.max(next, (marker.seq as number) + 1);
  }
  return next;
}

/**
 * 보고 도구가 받은 보고를 제출함에 쓴다. 닫힌 제출함, 턴이 적히지 않은 제출함, 이번 턴에 질문이나 결과를 이미 받은
 * 제출함에는 쓰지 않고 까닭을 돌려준다. 글은 고치지 않는다. 질문이나 결과는 표식을 먼저 남긴 뒤 보고 파일을 남긴다.
 * 둘은 같은 내용의 하드 링크다. 모양의 검사는 부르는 쪽(보고 도구)이 한다.
 */
export async function acceptReport(
  dir: string,
  input: ReportInput,
  now: () => Date,
): Promise<AcceptResult> {
  return withLock(dir, async () => {
    if (await existsFile(join(dir, CLOSED_FILE))) {
      return { accepted: false, why: "closed" } as const;
    }
    const turn = await readTurn(dir);
    if (turn === null) {
      return { accepted: false, why: "no_turn" } as const;
    }
    const names = await readdir(dir);
    if (finalTaken(turn, names)) {
      return { accepted: false, why: "turn_over" } as const;
    }
    const seq = await nextSeq(dir, turn, names);
    // 패턴이 읽을 수 있는 차례만 준다. 넘으면 받지 않는다(받고 나서 읽거나 치우지 못하는 일이 없게).
    if (!Number.isSafeInteger(seq) || seq > MAX_SEQ) {
      return { accepted: false, why: "seq_exhausted" } as const;
    }
    // 차례를 먼저 적어 둔다. 보고 파일을 쓰다 죽어도, 런타임이 파일을 치운 뒤에도 같은 차례를 다시 주지 않는다.
    await writeAtomic(dir, SEQ_FILE, JSON.stringify({ turn, next: seq + 1 }));
    const key = reportKey(turn, seq, input.kind);
    const body = JSON.stringify({
      version: 1,
      turn,
      seq,
      kind: input.kind,
      content: input.content,
      artifacts: input.artifacts.map((artifact) => ({
        title: artifact.title,
        content: artifact.content,
        source: artifact.source,
      })),
      receivedAt: now().toISOString(),
    });
    const tmp = join(dir, `${TMP_PREFIX}${randomBytes(8).toString("hex")}`);
    const handle = await open(tmp, "wx", 0o600);
    try {
      await handle.writeFile(body, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      if (isFinal(input.kind)) {
        await link(tmp, join(dir, finalName(turn)));
      }
      await link(tmp, join(dir, key));
    } finally {
      await unlink(tmp).catch(() => {});
    }
    return { accepted: true, key, final: isFinal(input.kind) } as const;
  });
}

function parseReport(
  text: string,
  key: string,
  expect: { turn: number; seq: number; kind: string },
): InboxReport {
  const value = JSON.parse(text) as Record<string, unknown>;
  const artifacts = value.artifacts;
  if (
    value.version !== 1 ||
    value.turn !== expect.turn ||
    value.seq !== expect.seq ||
    value.kind !== expect.kind ||
    typeof value.content !== "string" ||
    typeof value.receivedAt !== "string" ||
    !Array.isArray(artifacts)
  ) {
    throw new Error(`제출함의 보고 파일 ${key}의 모양이 맞지 않는다`);
  }
  return {
    key,
    turn: expect.turn,
    seq: expect.seq,
    kind: expect.kind as ReportKind,
    content: value.content,
    artifacts: artifacts.map((artifact) => {
      const item = artifact as Record<string, unknown>;
      if (
        typeof item.title !== "string" ||
        typeof item.content !== "string" ||
        typeof item.source !== "string"
      ) {
        throw new Error(`제출함의 보고 파일 ${key}의 보고 근거 모양이 맞지 않는다`);
      }
      return { title: item.title, content: item.content, source: item.source };
    }),
    receivedAt: value.receivedAt,
  };
}

/**
 * 제출함의 보고를 쓴 순서(턴, 그 턴 안의 차례)대로 읽는다. 쓰다 만 파일은 나오지 않는다. 보고 파일이 없고 표식만 남은
 * 질문이나 결과는 표식에서 같은 키로 읽는다. 그래서 런타임이 치운 질문이나 결과도 그 턴이 바뀔 때까지 같은 키로
 * 다시 나오며, 런타임은 키로 한 번만 옮긴다.
 */
export async function readInbox(dir: string): Promise<InboxReport[]> {
  const names = await readdir(dir);
  const reports = new Map<string, InboxReport>();
  for (const name of names) {
    const match = REPORT_PATTERN.exec(name);
    if (match === null) {
      continue;
    }
    const text = await readFile(join(dir, name), "utf8").catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (text !== null) {
      reports.set(
        name,
        parseReport(text, name, {
          turn: Number(match[1]),
          seq: Number(match[2]),
          kind: match[3] ?? "",
        }),
      );
    }
  }
  for (const name of names) {
    const match = FINAL_PATTERN.exec(name);
    if (match === null) {
      continue;
    }
    const text = await readFile(join(dir, name), "utf8").catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (text === null) {
      continue;
    }
    const value = JSON.parse(text) as { turn?: unknown; seq?: unknown; kind?: unknown };
    const turn = Number(match[1]);
    if (value.turn !== turn || !Number.isInteger(value.seq) || typeof value.kind !== "string") {
      throw new Error(`제출함의 표식 ${name}의 모양이 맞지 않는다`);
    }
    const key = reportKey(turn, value.seq as number, value.kind as ReportKind);
    if (!reports.has(key)) {
      reports.set(
        key,
        parseReport(text, key, { turn, seq: value.seq as number, kind: value.kind }),
      );
    }
  }
  return [...reports.values()].sort((a, b) => a.turn - b.turn || a.seq - b.seq);
}

/**
 * 보관에 옮긴 보고 파일을 치운다. 런타임이 옮긴 것을 확인한 파일에만 부른다. 질문이나 결과의 표식이 없으면(표식을
 * 남기기 전에 보고 도구가 죽은 경우) 표식을 먼저 남긴 뒤 치운다. 그래서 치운 뒤에도 같은 턴에 두 번 받지 않는다.
 * 이미 없으면 아무것도 하지 않는다.
 */
export async function removeReport(dir: string, key: string): Promise<void> {
  const match = REPORT_PATTERN.exec(key);
  if (match === null) {
    throw new RuntimeError("invalid_argument", `보고 파일의 키가 아니다: ${key}`);
  }
  await withLock(dir, async () => {
    const path = join(dir, key);
    if (!(await existsFile(path))) {
      return;
    }
    if (isFinal(match[3] as ReportKind)) {
      await link(path, join(dir, finalName(Number(match[1])))).catch((error: unknown) => {
        if (codeOf(error) !== "EEXIST") {
          throw error;
        }
      });
    }
    await unlink(path);
  });
}

// 세션의 제출함. 보고 도구가 받은 보고를 파일로 남기고, 런타임이 읽어 간다.
//
// 제출함은 세션마다 폴더 하나다(`$AI_BUTLER_HOME/agent-runtime/inbox/<세션>/`, 0700). 안에 있는 것:
//   turn.json                         지금 턴의 번호. 런타임이 `start`와 `send`에서 올려 적는다(ensureTurn, openNextTurn).
//                                     지시를 전하지 못했으면 런타임의 맞추기가 앞 턴으로 되돌린다(reconcileInbox)
//   closed                            있으면 닫힌 제출함이다. 런타임이 세션을 끝낼 때 만든다(closeInbox)
//   report-<턴>-<차례>-<종류>.json      보고 하나. 보고 도구가 임시 이름으로 쓴 뒤 이름을 바꾼다
//   final-<턴>.json                   그 턴에 질문이나 결과를 받았다는 표식. 그 보고 파일과 같은 내용(하드 링크)이다
//   seq.json                          그 턴에서 다음에 줄 차례. 보고 파일이 치워져도 차례를 다시 쓰지 않는다
//   lock                              쓰기를 한 번에 하나로 줄 세우는 잠금(O_EXLOCK). 세션 하나에 보고 도구가 둘 떠도 겹치지 않는다
//   .tmp-*                            쓰는 중인 파일. 읽는 함수는 보지 않는다
//
// 표식은 보고 파일과 따로 남는다. 런타임이 턴 번호를 올릴 때는 지우지 않고, 지시가 전해진 것이 확정된 뒤에
// 치운다(clearFinalsBefore). 지시를 전하지 못해 앞 턴으로 되돌려도 그 턴에 두 번 받지 않는다. 런타임이 보고 파일을 치운 뒤 보고 도구가 다시 떠도 같은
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
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { RuntimeError } from "./errors.ts";
import { narrowPrivate } from "./private-path.ts";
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

/**
 * 임시 이름으로 쓴 뒤 이름을 바꾼다. 읽는 쪽은 쓰다 만 내용을 보지 않는다. 실패하면 임시 파일을 치운다(치우다 실패하는
 * 것은 잇단 실패라 그대로 둔다).
 */
async function writeAtomic(dir: string, name: string, text: string): Promise<void> {
  const tmp = join(dir, `${TMP_PREFIX}${randomBytes(8).toString("hex")}`);
  await writeTmp(tmp, text);
  try {
    await rename(tmp, join(dir, name));
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** 임시 파일을 만들어 쓰고 디스크에 내린다. 실패하면 그 임시 파일을 치우고 던진다. */
async function writeTmp(tmp: string, text: string): Promise<void> {
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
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
    // 잠금은 닫아서 푼다. 닫다 난 오류는 본문의 결과(받았다는 답이나 본문의 오류)를 바꾸지 않는다. 운영체제는 닫기가
    // 오류를 알려도 파일을 닫으므로 잠금은 풀린다.
    await handle.close().catch(() => {});
  }
}

async function readTurn(dir: string): Promise<number | null> {
  const value = (await readJson(join(dir, TURN_FILE))) as { turn?: unknown } | null;
  return value !== null && Number.isInteger(value.turn) ? (value.turn as number) : null;
}

/**
 * 제출함을 만든다. 폴더는 0700이다. 이미 있으면 그대로 두되 권한이 넓으면 0700으로 좁힌다(좁히지 못하거나 주인이
 * 다르면 오류다). 런타임이 세션을 띄우기 전에 부른다.
 */
export async function createInbox(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  narrowPrivate(dir, "dir");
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
    await setTurn(dir, turn);
    await removeFinalsBefore(dir, turn);
  });
}

/**
 * 턴 번호가 `turn`보다 작으면 `turn`으로 올린다. 이미 그 번호이거나 더 크면 그대로 둔다. 런타임이 `start`와 `send`에서
 * 실행 도구에 지시를 보내기 전에 부른다. 보내기가 실패해 다시 부를 때 같은 번호로 다시 불러도 된다.
 */
export async function ensureTurn(dir: string, turn: number): Promise<void> {
  if (!Number.isInteger(turn) || turn < 1 || turn > 99_999_999) {
    throw new RuntimeError("invalid_argument", `턴 번호는 1 이상의 정수여야 한다: ${turn}`);
  }
  await withLock(dir, async () => {
    const current = await readTurn(dir);
    if (current === null || current < turn) {
      await setTurn(dir, turn);
    }
  });
}

/** `openNextTurn`의 답. 막혔으면 아무것도 쓰지 않았다. `declined`이면 `record`가 적지 않아 턴을 올리지 않았다 */
export type OpenNextTurn = "opened" | "blocked" | "declined";

/**
 * 다음 턴을 연다. 제출함의 잠금을 잡은 채로 제출함의 보고를 읽어 `blocked`에 묻고, 막히면 아무것도 쓰지 않고
 * `blocked`다. 막히지 않으면 `record`(보관에 시도를 적는 일)를 부르고, 그것이 적었을 때만 턴 번호를 `turn`으로 올린다
 * (이미 그 번호 이상이면 그대로). `record`가 던지면 제출함은 건드리지 않은 채로 그 오류로 끝난다. 보고 도구도 같은
 * 잠금 안에서 턴 번호를 읽고 보고를 받아들이므로, 보고는 판정 앞에 앞 턴으로 들어와 판정에 보이거나, 올린 뒤에 다음
 * 턴의 것으로 들어온다. 그 사이에 끼는 보고가 없다.
 */
export async function openNextTurn(
  dir: string,
  turn: number,
  steps: {
    readonly blocked: (reports: readonly InboxReport[]) => boolean;
    readonly record: () => boolean;
  },
): Promise<OpenNextTurn> {
  if (!Number.isInteger(turn) || turn < 1 || turn > 99_999_999) {
    throw new RuntimeError("invalid_argument", `턴 번호는 1 이상의 정수여야 한다: ${turn}`);
  }
  return withLock(dir, async () => {
    const reports = await readReports(dir);
    if (steps.blocked(reports)) {
      return "blocked";
    }
    if (!steps.record()) {
      return "declined";
    }
    const current = await readTurn(dir);
    if (current === null || current < turn) {
      await setTurn(dir, turn);
    }
    return "opened";
  });
}

/** 맞추기가 잠금 안에서 보는 제출함: 지금 턴의 번호와, 턴마다 공개된 보고(보고 파일이나 질문·결과의 표식)가 있는지 */
export type InboxView = {
  readonly turn: number | null;
  readonly published: (turn: number) => boolean;
  /** `turn`보다 앞 턴의 표식이 남아 있는지 */
  readonly hasFinalBefore: (turn: number) => boolean;
};

/**
 * 맞추기가 제출함에 할 일. `revert`는 턴 번호를 `to`로 되돌린다. 그 턴의 차례는 이미 준 키와 겹치지 않게 보관에 옮긴
 * 차례(`storedMaxSeq`)와 파일의 차례 가운데 큰 것의 다음부터 다시 준다. `afterRevert`는 되돌린 뒤 잠금 안에서 부른다.
 * `clearFinalsBefore`는 그보다 앞 턴의 표식을 치운다.
 */
export type InboxFix =
  | { readonly kind: "none" }
  | {
      readonly kind: "revert";
      readonly to: number;
      readonly storedMaxSeq: number;
      readonly afterRevert?: () => void;
    }
  | { readonly kind: "clearFinalsBefore"; readonly turn: number };

/** 잠금 안에서 지금 턴의 번호와 파일 이름을 읽는다. */
async function readView(dir: string): Promise<InboxView> {
  const turn = await readTurn(dir);
  const names = await readdir(dir);
  return {
    turn,
    published: (target) =>
      names.includes(finalName(target)) ||
      names.some((name) => {
        const match = REPORT_PATTERN.exec(name);
        return match !== null && Number(match[1]) === target;
      }),
    hasFinalBefore: (target) =>
      names.some((name) => {
        const match = FINAL_PATTERN.exec(name);
        return match !== null && Number(match[1]) < target;
      }),
  };
}

/**
 * 런타임의 맞추기가 부른다. 제출함의 잠금을 잡은 채로 지금 턴과 공개된 보고를 읽어 `decide`에 넘기고(보관의 쓰기는
 * `decide`가 한다), 돌려받은 대로 제출함에 쓴다. 보고 도구도 같은 잠금 안에서 턴 번호를 읽고 보고를 받아들이므로,
 * 읽은 뒤부터 쓸 때까지 새로 받아들여지는 보고가 없다. 차례 파일은 예약일 뿐이어서 받아들인 증거로 보지 않는다.
 */
export async function reconcileInbox(
  dir: string,
  decide: (view: InboxView) => InboxFix,
): Promise<InboxFix["kind"]> {
  return withLock(dir, async () => {
    const view = await readView(dir);
    const fix = decide(view);
    if (fix.kind === "revert") {
      // 되돌린 턴에 지금까지 준 가장 큰 차례를 모든 근거(그 턴의 차례 파일, 남은 보고 파일, 표식, 보관에 옮긴 것)에서
      // 구하고, 차례 파일이 스스로 그다음을 말하게 한다. 남은 보고 파일과 표식은 collect가 곧 치우므로 그것에 기대어 쓰기를
      // 건너뛰지 않는다. 그 턴에 준 키가 하나도 없으면 쓰지 않는다: 아무것도 받지 않은 채 실패한 send 뒤에는 제출함이
      // 부르기 전과 같다.
      const names = await readdir(dir);
      const { saved, given } = await seqState(dir, fix.to, names);
      const last = Math.max(given, saved === null ? 0 : saved - 1, fix.storedMaxSeq);
      if (last > 0 && (saved === null || saved < last + 1)) {
        await writeAtomic(dir, SEQ_FILE, JSON.stringify({ turn: fix.to, next: last + 1 }));
      }
      await setTurn(dir, fix.to);
      fix.afterRevert?.();
    } else if (fix.kind === "clearFinalsBefore") {
      await removeFinalsBefore(dir, fix.turn);
    }
    return fix.kind;
  });
}

/** `turn`보다 앞 턴의 표식을 치운다. 런타임이 지시가 전해진 것을 확정한 뒤에 부른다. */
export async function clearFinalsBefore(dir: string, turn: number): Promise<void> {
  await withLock(dir, async () => {
    await removeFinalsBefore(dir, turn);
  });
}

/** 턴 번호를 적는다. 잠금 안에서 부른다. */
async function setTurn(dir: string, turn: number): Promise<void> {
  await writeAtomic(dir, TURN_FILE, JSON.stringify({ turn }));
}

/**
 * 지나간 턴의 표식을 치운다. 잠금 안에서 부른다. 그 턴에 두 번 받지 않게 막는 것이 표식의 일인데 턴이 바뀌었고, 부르는
 * 쪽은 남은 보고를 보관에 옮겼다. 보고 파일이 아직 남아 있어도 그 파일에서 같은 키로 읽힌다.
 */
async function removeFinalsBefore(dir: string, turn: number): Promise<void> {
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
}

/** 임자 없는 제출함을 통째로 치운다. 세션이 생긴 적이 없는 제출함에만 부른다(정당한 보고가 있을 수 없다). */
export async function removeInbox(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** 제출함을 닫는다. 그 뒤로는 보고를 받지 않는다. 런타임이 세션을 끝낼 때 부른다. 다시 불러도 된다. */
export async function closeInbox(dir: string): Promise<void> {
  await withLock(dir, async () => {
    await writeAtomic(dir, CLOSED_FILE, "");
  });
}

/**
 * 받아 둔 보고를 넘긴 뒤 제출함을 닫는다. 읽기, `take`, 닫기를 한 잠금 안에서 하므로 그 사이에 보고 도구가 받아들인
 * 보고는 없다. `take`가 던지면 닫지 않는다. 런타임이 세션을 끝낼 때 부른다. 다시 불러도 된다.
 */
export async function takeAndClose<T>(
  dir: string,
  take: (reports: readonly InboxReport[]) => T,
): Promise<T> {
  return withLock(dir, async () => {
    const taken = take(await readReports(dir));
    await writeAtomic(dir, CLOSED_FILE, "");
    return taken;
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
  const { saved, given } = await seqState(dir, turn, names);
  return Math.max(saved ?? 1, given + 1);
}

/**
 * `turn`의 차례의 근거. `saved`는 차례 파일이 그 턴의 것일 때 적힌 다음 차례(아니면 `null`), `given`은 남은 보고 파일과
 * 표식이 쓴 가장 큰 차례(없으면 0)다. 보고 파일과 표식은 collect가 치우면 사라진다.
 */
async function seqState(
  dir: string,
  turn: number,
  names: readonly string[],
): Promise<{ saved: number | null; given: number }> {
  const file = (await readJson(join(dir, SEQ_FILE))) as { turn?: unknown; next?: unknown } | null;
  const saved =
    file !== null && file.turn === turn && Number.isInteger(file.next)
      ? (file.next as number)
      : null;
  let given = 0;
  for (const name of names) {
    const match = REPORT_PATTERN.exec(name);
    if (match !== null && Number(match[1]) === turn) {
      given = Math.max(given, Number(match[2]));
    }
  }
  const marker = (await readJson(join(dir, finalName(turn)))) as { seq?: unknown } | null;
  if (marker !== null && Number.isInteger(marker.seq)) {
    given = Math.max(given, marker.seq as number);
  }
  return { saved, given };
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
    await writeTmp(tmp, body);
    try {
      if (isFinal(input.kind)) {
        await link(tmp, join(dir, finalName(turn)));
      }
      try {
        await link(tmp, join(dir, key));
      } catch (error) {
        // 받지 못했다고 답하므로 먼저 남긴 표식도 거둔다. 거두지 못하면(잇단 실패) 표식에서 그 보고가 읽힌다.
        if (isFinal(input.kind)) {
          await unlink(join(dir, finalName(turn))).catch(() => {});
        }
        throw error;
      }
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
  return readReports(dir);
}

/**
 * 런타임이 제출함의 보고를 보관에 옮길 때 부른다. 제출함의 잠금을 잡은 채로 보고를 읽어 `take`에 넘기고 그 값을 돌려준다.
 * 보고 도구는 같은 잠금 안에서 보고를 쓰므로, 쓰는 중인 상태(질문·결과의 표식만 걸리고 보고 파일은 아직인 순간)를 읽지
 * 않는다. 잠금이 풀려 있는데 표식만 있으면 쓰던 프로세스가 죽은 것이고, 그 보고는 표식에서 읽는다(1단계의 복구).
 */
export async function takeReports<T>(
  dir: string,
  take: (reports: readonly InboxReport[]) => T,
): Promise<T> {
  return withLock(dir, async () => take(await readReports(dir)));
}

/** `readInbox`의 본체. 잠금은 부르는 쪽이 정한다. */
async function readReports(dir: string): Promise<InboxReport[]> {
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

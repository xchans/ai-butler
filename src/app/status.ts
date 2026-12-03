// 상시 실행의 잠금과 바퀴마다 적는 상태 파일(`$AI_BUTLER_HOME/app/status.json`). 상태 파일은 목록 명령이 보이는 데만
// 쓰고 판단의 근거로 쓰지 않는다.
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type SessionStatusLine = {
  readonly assignmentId: string;
  readonly status: string;
  readonly lastSentAt: string;
  /** 세션이 쉬는데 그 턴에 질문도 결과도 받지 않았다 */
  readonly idleWithoutReport: boolean;
};

/** 상태 파일의 모양 */
export type RunStatus = {
  readonly version: 1;
  readonly pid: number;
  /** 바퀴를 마친 시각 */
  readonly lapFinishedAt: string;
  /** 이번 바퀴에 Paseo에 닿았는지. 닿지 못했으면 오류 코드와 까닭 */
  readonly paseo:
    | { readonly reachable: true }
    | { readonly reachable: false; readonly code: string; readonly reason: string };
  readonly sessions: readonly SessionStatusLine[];
  readonly skipped: readonly { readonly requestId: string; readonly reason: string }[];
  readonly runtimeIssues: readonly string[];
};

/** `AI_BUTLER_HOME`. 원장과 같은 규칙이다 */
export function butlerHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.AI_BUTLER_HOME || join(homedir(), "Library", "Application Support", "ai-butler");
}

export function appDir(home: string): string {
  return join(home, "app");
}

export function statusPath(home: string): string {
  return join(appDir(home), "status.json");
}

export function lockPath(home: string): string {
  return join(appDir(home), "run.lock");
}

export function writeStatus(home: string, status: RunStatus): void {
  mkdirSync(appDir(home), { recursive: true, mode: 0o700 });
  const target = statusPath(home);
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, target);
}

/** 상태 파일을 읽는다. 없거나 읽지 못하면 null이다 */
export function readStatus(home: string): RunStatus | null {
  try {
    return JSON.parse(readFileSync(statusPath(home), "utf8")) as RunStatus;
  } catch {
    return null;
  }
}

/** 그 pid의 프로세스가 살아 있는지 */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 잠금의 주인. 없거나 읽지 못하면 null이다 */
export function lockOwner(home: string): number | null {
  try {
    const pid = Number(JSON.parse(readFileSync(lockPath(home), "utf8")).pid);
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** 상시 실행이 돌고 있는지. 잠금의 주인이 살아 있으면 돈다 */
export function runningPid(home: string): number | null {
  const pid = lockOwner(home);
  return pid !== null && isAlive(pid) ? pid : null;
}

/** 잠금 파일을 주인을 적은 채로 한 번에 만든다. 임시 파일에 적고 `link`로 건다. 이미 있으면 false다 */
function linkOwned(path: string, content: string): boolean {
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** 잠금 파일에 적힌 주인. 파일이 없으면 "none", 읽었지만 주인을 알 수 없으면 "unknown"이다 */
function ownerAt(path: string): number | "none" | "unknown" {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "unknown";
  }
  try {
    const pid = Number(JSON.parse(raw).pid);
    return Number.isInteger(pid) && pid > 0 ? pid : "unknown";
  } catch {
    return "unknown";
  }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 잠금을 잡는다. 살아 있는 주인이 있으면 그 pid를 돌려주고 잡지 않는다. 잡았으면 null이다.
 * - 잠금 파일은 주인을 적은 채로 한 번에 생긴다(`link`). 빈 파일을 읽어 주인이 죽었다고 보는 일이 없다.
 * - 죽은 주인의 잠금은 넘겨받기 표식(`run.lock.takeover`, 이것도 `link`로 한 번에 생긴다)을 잡은 프로세스 하나만
 *   지우고 다시 건다. 표식을 잡지 못한 프로세스는 잠시 뒤 다시 본다.
 * - 주인을 알 수 없거나, 표식이 남아 넘겨받지 못하면 확실히 잡지 못한 것이므로 던진다(시작하지 않는다).
 */
export function acquireLock(home: string): number | null {
  mkdirSync(appDir(home), { recursive: true, mode: 0o700 });
  const path = lockPath(home);
  const takeover = `${path}.takeover`;
  const content = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (linkOwned(path, content)) {
      return null;
    }
    const owner = ownerAt(path);
    if (owner === "none") {
      continue;
    }
    if (owner === "unknown") {
      throw new Error(
        `상시 실행의 잠금(${path})의 주인을 알 수 없어 시작하지 않는다. 확인한 뒤 지운다`,
      );
    }
    if (owner === process.pid) {
      throw new Error("이 프로세스가 이미 상시 실행의 잠금을 잡고 있다");
    }
    if (isAlive(owner)) {
      return owner;
    }
    if (!linkOwned(takeover, content)) {
      const marker = ownerAt(takeover);
      if (typeof marker === "number" && !isAlive(marker)) {
        throw new Error(
          `죽은 프로세스(${marker})의 잠금 넘겨받기 표식(${takeover})이 남아 시작하지 않는다. 확인한 뒤 지운다`,
        );
      }
      pause(25);
      continue;
    }
    try {
      // 표식을 잡은 뒤 다시 본다. 그사이 다른 프로세스가 넘겨받았으면 그 주인을 돌려준다.
      const again = ownerAt(path);
      if (typeof again === "number" && again !== owner) {
        if (isAlive(again)) {
          return again;
        }
        continue;
      }
      if (again === owner) {
        rmSync(path, { force: true });
      }
      if (linkOwned(path, content)) {
        return null;
      }
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  throw new Error("상시 실행의 잠금을 확실히 잡지 못해 시작하지 않는다");
}

/** 이 프로세스가 잡은 잠금을 놓는다 */
export function releaseLock(home: string): void {
  if (lockOwner(home) === process.pid) {
    rmSync(lockPath(home), { force: true });
  }
}

// 확인 명령이 지어낸 개인 설정의 훅과 표식 서버를 띄운 프로세스가 누구인지 남긴다. 데몬의 설정 폴더에 둔 개인 설정은
// 데몬이 띄우는 모든 Claude Code가 함께 읽으므로, 기록이 팀원 세션에서 왔는지 데몬 자신의 프로세스에서 왔는지 가려야 한다.
//
// 시작할 때 자기의 조상 프로세스를 `ps`로 거슬러 올라가며, 조상마다 pid, 실행 파일의 이름, 명령 줄에 세션의 바늘(세션의
// Claude Code에만 넘긴 글. 확인 명령은 세션의 관측용 훅의 기록 파일 경로를 쓴다)이 든 이름표, 개인 설정을 끊는 옵션이
// 있는지만 한 줄로 적는다. 명령 줄의 글은 적지 않는다.
//
//   node origin.ts <기록 파일> <바늘 파일> <이름> hook [<만들 표식 파일>]
//   node origin.ts <기록 파일> <바늘 파일> <이름> mcp <표식 서버의 인자...>
//
// hook은 기록하고 표식 파일을 만든 뒤 끝난다(아무것도 막지 않고 표준 출력에 쓰지 않는다). mcp는 기록한 뒤 표식 서버
// (marker-mcp.ts)로 이어 간다.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { main as serveMarker } from "./marker-mcp.ts";

/** 조상 프로세스 하나의 기록. 명령 줄의 글은 없다 */
export type Ancestor = {
  readonly pid: number;
  /** 실행 파일의 이름(경로를 뺀 것) */
  readonly name: string;
  /** 명령 줄에 바늘이 든 이름표 */
  readonly matches: readonly string[];
  /** 명령 줄에 `--strict-mcp-config`가 있는지 */
  readonly strictMcp: boolean;
  /** 명령 줄에 `--setting-sources`가 있는지 */
  readonly settingSources: boolean;
};

export type OriginRecord = {
  readonly at: string;
  /** 무엇이 띄웠는지: 훅이나 표식 서버와 그 이름 */
  readonly kind: "hook" | "mcp";
  readonly name: string;
  readonly pid: number;
  /** 부모부터 차례로 */
  readonly chain: readonly Ancestor[];
};

/** 거슬러 올라가는 가장 많은 단계 */
const MAX_DEPTH = 16;

/** `ps -o ppid=,command=`의 한 줄을 읽는다. 읽지 못하면 null이다. */
export function parsePsLine(text: string): { ppid: number; command: string } | null {
  const match = /^\s*(\d+)\s+(.*)$/s.exec(text.replace(/\n+$/, ""));
  if (match === null) {
    return null;
  }
  return { ppid: Number(match[1]), command: match[2] ?? "" };
}

/** 명령 줄 하나를 조상의 기록으로 줄인다. 글은 남기지 않는다. */
export function ancestorOf(
  pid: number,
  command: string,
  needles: Readonly<Record<string, string>>,
): Ancestor {
  const first = command.split(/\s+/)[0] ?? "";
  return {
    pid,
    name: basename(first),
    matches: Object.entries(needles)
      .filter(([, needle]) => needle !== "" && command.includes(needle))
      .map(([label]) => label),
    strictMcp: command.includes("--strict-mcp-config"),
    settingSources: command.includes("--setting-sources"),
  };
}

/** 바늘 파일(이름표 → 바늘의 JSON)을 읽는다. 읽지 못하면 빈 것이다. */
export function readNeedles(file: string): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** 기록 파일을 읽는다. 읽지 못한 줄은 버린다. 파일이 없으면 빈 목록이다. */
export function readOrigins(text: string): OriginRecord[] {
  const out: OriginRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    try {
      out.push(JSON.parse(line) as OriginRecord);
    } catch {
      // 반쯤 쓴 줄은 버린다
    }
  }
  return out;
}

/** 지금 프로세스의 조상을 부모부터 거슬러 올라간다. */
function ancestry(needles: Readonly<Record<string, string>>): Ancestor[] {
  const chain: Ancestor[] = [];
  let pid = process.ppid;
  for (let depth = 0; depth < MAX_DEPTH && pid > 1; depth += 1) {
    let text: string;
    try {
      text = execFileSync("/bin/ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      break;
    }
    const line = parsePsLine(text);
    if (line === null) {
      break;
    }
    chain.push(ancestorOf(pid, line.command, needles));
    pid = line.ppid;
  }
  return chain;
}

function main(argv: readonly string[]): void {
  const [log, needleFile, name, kind, ...rest] = argv;
  if (!log || !needleFile || !name || (kind !== "hook" && kind !== "mcp")) {
    process.stderr.write("쓰는 법: node origin.ts <기록 파일> <바늘 파일> <이름> hook|mcp ...\n");
    process.exit(2);
  }
  try {
    const record: OriginRecord = {
      at: new Date().toISOString(),
      kind,
      name,
      pid: process.pid,
      chain: ancestry(readNeedles(needleFile)),
    };
    appendFileSync(log, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // 기록하지 못해도 훅과 서버는 막지 않는다. 기록이 없으면 확인 명령이 가리지 못함으로 본다
  }
  if (kind === "hook") {
    const [marker] = rest;
    if (marker) {
      writeFileSync(marker, "", { mode: 0o600 });
    }
    return;
  }
  serveMarker(rest);
}

if (import.meta.main) {
  main(process.argv.slice(2));
}

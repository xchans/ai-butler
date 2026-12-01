// `paseo` 명령을 부르는 부분. 공개 SDK에 없는 일(데몬의 버전 읽기, 에이전트 지우기, 턴 멈추기)에 쓴다.
// 명령마다 데몬의 홈이나 주소 가운데 하나를 반드시 명시한다. 명시하지 않으면 `paseo`가 사용자의 기본 홈(~/.paseo)을
// 고르므로, 그런 호출은 만들 수 없게 막는다. `paseo`는 둘을 함께 주면 거부하므로 하나만 준다.
import { spawn } from "node:child_process";
import { RuntimeError } from "../errors.ts";

/** 명령이 가리킬 데몬. 홈(로컬 데몬의 폴더)이나 주소(`host:port`) 가운데 하나다. */
export type PaseoTarget = { readonly home: string } | { readonly host: string };

export type CommandResult = {
  /** 끝난 코드. 신호로 끝났으면 null */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

/** 명령 하나를 실행하는 수단. 테스트에서는 가짜를 넣는다. 환경 변수는 넘긴 것만 쓴다. */
export type RunCommand = (
  file: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) => Promise<CommandResult>;

/** `paseo` 명령을 부르는 데 필요한 것. */
export type PaseoCli = {
  /** `paseo` 명령의 경로 */
  readonly command: string;
  /** 자식 프로세스의 환경 변수. 이것만 넘긴다 */
  readonly env: Readonly<Record<string, string>>;
  readonly run: RunCommand;
};

/**
 * 하위 명령의 인자 뒤에 데몬을 가리키는 인자를 붙인다. 홈도 주소도 없거나, 비었거나, 둘 다 있으면 던진다.
 * `args`에 `--home`이나 `--host`가 이미 있어도 던진다. 가리키는 곳이 둘이 되는 것을 막는다.
 */
export function paseoArgs(target: PaseoTarget | undefined, args: readonly string[]): string[] {
  if (target === undefined || target === null || typeof target !== "object") {
    throw new RuntimeError("invalid_argument", "paseo 명령에 데몬의 홈이나 주소를 주지 않았다");
  }
  const home = "home" in target ? target.home : undefined;
  const host = "host" in target ? target.host : undefined;
  if (home !== undefined && host !== undefined) {
    throw new RuntimeError("invalid_argument", "paseo 명령에 홈과 주소를 함께 줄 수 없다");
  }
  for (const arg of args) {
    if (
      arg === "--home" ||
      arg === "--host" ||
      arg.startsWith("--home=") ||
      arg.startsWith("--host=")
    ) {
      throw new RuntimeError("invalid_argument", "데몬을 가리키는 인자는 target으로만 준다");
    }
  }
  if (typeof home === "string" && home.trim() !== "") {
    return [...args, "--home", home];
  }
  if (typeof host === "string" && host.trim() !== "") {
    return [...args, "--host", host];
  }
  throw new RuntimeError("invalid_argument", "paseo 명령에 줄 데몬의 홈이나 주소가 비어 있다");
}

/** `paseo` 명령을 데몬을 가리켜 부른다. 명령이 0이 아닌 코드로 끝나도 던지지 않고 결과를 돌려준다. */
export function runPaseo(
  cli: PaseoCli,
  target: PaseoTarget | undefined,
  args: readonly string[],
): Promise<CommandResult> {
  return cli.run(cli.command, paseoArgs(target, args), cli.env);
}

/**
 * `paseo ... --json`을 부르고 표준 출력을 JSON으로 읽는다. 명령이 실패했거나 JSON이 아니면 `unreachable`을 던진다.
 * 오류의 글에는 명령의 출력을 넣지 않는다. 출력에 무엇이 섞여 있을지 모르기 때문이다.
 */
export async function runPaseoJson(
  cli: PaseoCli,
  target: PaseoTarget | undefined,
  args: readonly string[],
): Promise<unknown> {
  const result = await runPaseo(cli, target, [...args, "--json"]);
  if (result.exitCode !== 0) {
    throw new RuntimeError(
      "unreachable",
      `paseo ${args.join(" ")} 명령이 코드 ${result.exitCode}로 끝났다`,
    );
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new RuntimeError(
      "unreachable",
      `paseo ${args.join(" ")} 명령의 출력을 JSON으로 읽지 못했다`,
    );
  }
}

/** `ws://host:port/ws` 꼴의 주소에서 `paseo --host`에 줄 `host:port`를 꺼낸다. 그 꼴이 아니면 던진다. */
export function hostOfUrl(url: string): string {
  const match = /^wss?:\/\/([^/\s:]+:\d+)\/ws$/.exec(url);
  if (!match?.[1]) {
    throw new RuntimeError(
      "invalid_argument",
      `데몬의 주소가 ws://host:port/ws 꼴이 아니다: ${url}`,
    );
  }
  return match[1];
}

/** 실제로 명령을 실행한다. 셸을 거치지 않고, 넘긴 환경 변수만 준다. */
export const spawnCommand: RunCommand = (file, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { env: { ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        exitCode: code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });

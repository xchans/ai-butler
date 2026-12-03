// 진입점. `node src/app/cli.ts <명령> [인자] [--json] [--via skill]`
//
//   roster import <파일> | roster show
//   delegate --teammate <이름> --title <제목> --work <할 일> --expect <기대하는 결과> [--permit <이름>]...
//   list [--all] | show <요청> | done <작업> | withdraw <요청> | close <요청> [--reason <닫힌 이유>]
//   answer <확인할 사항> --text <답>
//   run [--interval <초>] [--paseo-url <주소>] [--paseo-command <경로>] [--once]
//
// 실패하면 종료 코드가 0이 아니고 까닭을 한 줄로 적는다(`--json`이면 {"error": 까닭}).
import { join } from "node:path";
import { paseoDriver } from "../agent-runtime/index.ts";
import { type Actor, openLedger } from "../request-ledger/index.ts";
import { openRoster } from "../teammates/index.ts";
import * as commands from "./commands.ts";
import { DEFAULT_INTERVAL_MS, runLoop } from "./run.ts";
import { butlerHome, readStatus, runningPid } from "./status.ts";

type Parsed = {
  readonly positional: string[];
  readonly flags: Map<string, string[]>;
  readonly switches: Set<string>;
};

const SWITCHES = new Set(["json", "once", "all"]);

/** 스위치를 받는 명령. `--json`은 모든 명령이 받는다 */
const SWITCH_OWNERS: Record<string, string> = { once: "run", all: "list" };

function parse(argv: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const switches = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (SWITCHES.has(name)) {
      switches.add(name);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) {
      throw new Error(`${arg}에 값이 없다`);
    }
    flags.set(name, [...(flags.get(name) ?? []), value]);
    index += 1;
  }
  return { positional, flags, switches };
}

function one(parsed: Parsed, name: string, required = true): string {
  const values = parsed.flags.get(name) ?? [];
  if (values.length > 1) {
    throw new Error(`--${name}은(는) 한 번만 적는다`);
  }
  const value = values[0];
  if (value === undefined) {
    if (required) {
      throw new Error(`--${name}을(를) 적는다`);
    }
    return "";
  }
  return value;
}

function arg(parsed: Parsed, index: number, what: string): string {
  const value = parsed.positional[index];
  if (value === undefined || value === "") {
    throw new Error(`${what}을(를) 적는다`);
  }
  return value;
}

const KNOWN_FLAGS: Record<string, readonly string[]> = {
  "roster import": [],
  "roster show": [],
  delegate: ["teammate", "title", "work", "expect", "permit", "via"],
  list: [],
  show: ["via"],
  done: ["via"],
  withdraw: ["via"],
  close: ["reason", "via"],
  answer: ["text", "via"],
  run: ["interval", "paseo-url", "paseo-command"],
};

function actorOf(parsed: Parsed): Actor {
  const via = one(parsed, "via", false);
  if (via === "" || via === "command") {
    return { kind: "user", via: "command" };
  }
  if (via === "skill") {
    return { kind: "user", via: "skill" };
  }
  throw new Error("--via는 skill만 받는다");
}

/** 명령 하나를 실행하고 종료 코드를 돌려준다 */
export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let parsed: Parsed;
  let json = argv.includes("--json");
  const out = (output: commands.Output) => {
    process.stdout.write(`${json ? JSON.stringify(output.json, null, 2) : output.text}\n`);
  };
  try {
    parsed = parse(argv);
    json = parsed.switches.has("json");
    const [first, second] = parsed.positional;
    const name = first === "roster" ? `roster ${second ?? ""}` : (first ?? "");
    const known = KNOWN_FLAGS[name];
    if (known === undefined) {
      throw new Error(
        `모르는 명령이다: ${name || "(없음)"}. roster import|show, delegate, list, show, done, withdraw, close, answer, run`,
      );
    }
    for (const flag of parsed.flags.keys()) {
      if (!known.includes(flag)) {
        throw new Error(`${name}은(는) --${flag}를 받지 않는다`);
      }
    }
    for (const flag of parsed.switches) {
      const owner = SWITCH_OWNERS[flag];
      if (owner !== undefined && owner !== name) {
        throw new Error(`${name}은(는) --${flag}를 받지 않는다`);
      }
    }
    const home = butlerHome(env);
    if (name === "run") {
      const interval = one(parsed, "interval", false);
      const seconds = interval === "" ? DEFAULT_INTERVAL_MS / 1000 : Number(interval);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error("--interval은 0보다 큰 초다");
      }
      const url = one(parsed, "paseo-url", false);
      const command = one(parsed, "paseo-command", false);
      const driver = paseoDriver({
        ...(url === "" ? {} : { url }),
        ...(command === "" ? {} : { command }),
      });
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        // --json이면 바퀴마다 그 바퀴의 결과와 상태 파일의 내용을 JSON 한 줄로 표준 출력에 낸다(--once면 한 줄이다).
        // 사람이 읽는 기록은 그대로 표준 오류로 간다.
        const code = await runLoop({
          home,
          driver,
          intervalMs: seconds * 1000,
          once: parsed.switches.has("once"),
          stop: controller.signal,
          log: (line) => process.stderr.write(`${line}\n`),
          ...(json
            ? {
                onLap: (result) =>
                  process.stdout.write(
                    `${JSON.stringify({ lap: result, status: readStatus(home) })}\n`,
                  ),
              }
            : {}),
        });
        if (code !== 0 && json) {
          const owner = runningPid(home);
          process.stdout.write(
            `${JSON.stringify({ error: `이미 상시 실행이 돌고 있다${owner === null ? "" : `(pid ${owner})`}` })}\n`,
          );
        }
        return code;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    }
    const ledger = openLedger({ path: join(home, "ledger.sqlite") });
    const roster = openRoster({ path: join(home, "teammates.sqlite") });
    try {
      const ctx: commands.Context = { home, ledger, roster, actor: actorOf(parsed) };
      switch (name) {
        case "roster import":
          out(commands.rosterImport(ctx, arg(parsed, 2, "설정 파일")));
          break;
        case "roster show":
          out(commands.rosterShow(ctx));
          break;
        case "delegate":
          out(
            commands.delegate(ctx, {
              teammate: one(parsed, "teammate"),
              title: one(parsed, "title"),
              work: one(parsed, "work"),
              expect: one(parsed, "expect"),
              permits: parsed.flags.get("permit") ?? [],
            }),
          );
          break;
        case "list":
          out(commands.list(ctx, { all: parsed.switches.has("all") }));
          break;
        case "show":
          out(commands.show(ctx, arg(parsed, 1, "요청")));
          break;
        case "done":
          out(commands.done(ctx, arg(parsed, 1, "작업")));
          break;
        case "withdraw":
          out(commands.withdraw(ctx, arg(parsed, 1, "요청")));
          break;
        case "close":
          out(commands.close(ctx, arg(parsed, 1, "요청"), one(parsed, "reason", false)));
          break;
        case "answer":
          out(commands.answer(ctx, arg(parsed, 1, "확인할 사항"), one(parsed, "text")));
          break;
      }
      return 0;
    } finally {
      ledger.close();
      roster.close();
    }
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
    if (json) {
      process.stdout.write(`${JSON.stringify({ error: reason })}\n`);
    } else {
      process.stderr.write(`오류: ${reason}\n`);
    }
    return 1;
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const code = await main(argv);
  process.exitCode = code;
  if (argv[0] === "run") {
    // 런타임을 닫아도 구동기가 맺은 Paseo 연결은 닫히지 않는다(구동기에 닫기가 없다). 상시 실행은 바퀴를 마치고 모두 닫은
    // 뒤이므로, 출력을 다 내보낸 다음 프로세스를 끝낸다.
    process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
  }
}

// 확인 명령의 시험 전용 데몬. 임시 폴더 하나에 시험 홈과 지어낸 개인 설정을 두고, 사용자의 데몬과 다른 주소에 데몬을
// 띄워 연결한다. 연결한 데몬이 이번 실행의 것인지 확인한 뒤에만 돌려준다. 끝나면 이번 실행의 꼬리표가 달린 에이전트를
// 지우고 데몬을 내린 뒤, 토큰의 값이 든 파일이 없는지 보고 임시 폴더를 지운다. 지우기와 내리기는 그 직전에 대상이 이번
// 실행이 만든 것(기록의 폴더, 확인한 서버 식별자, 띄운 pid)인지 다시 대조하고, 확인하지 못하면 남긴 채 그 자리를 알린다.
// 토큰은 데몬을 띄우는 호출(`paseo daemon start`)의 환경에만 넣는다. 다른 `paseo`, `claude` 호출에는 넘기지 않는다.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { PaseoClient } from "@getpaseo/client";
import { deleteAgent } from "../paseo/calls.ts";
import {
  type CommandResult,
  type PaseoCli,
  runPaseo,
  runPaseoJson,
  spawnCommand,
} from "../paseo/command.ts";
import {
  connectPaseo,
  describe,
  PASEO_VERSION,
  type PaseoConnection,
  paseoTransport,
} from "../paseo/connect.ts";
import {
  checkDaemonTarget,
  createRunDir,
  type DaemonExpect,
  daemonIdentity,
  findStaleRuns,
  freeListen,
  guardCli,
  type OwnerRecord,
  processIsAlive,
  RUN_LABEL,
  type RunLayout,
  removeRunDir,
  testEnv,
  USER_LISTEN,
  USER_PASEO_HOME,
  writeOwner,
  writePaseoConfig,
} from "./env.ts";
import { filesContaining } from "./token.ts";

export type Line = (text: string) => void;

/** 자식 프로세스의 PATH에 둘 폴더. `paseo`, `claude`, `node`가 있는 곳과 시스템 폴더뿐이다. */
export function searchPath(): string[] {
  const dirs = [
    "/opt/homebrew/bin",
    join(homedir(), ".local", "bin"),
    dirname(process.execPath),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  return [...new Set(dirs)];
}

export function findCommand(name: string, dirs: readonly string[]): string | null {
  for (const dir of dirs) {
    const path = join(dir, name);
    if (existsSync(path)) {
      return path;
    }
  }
  return null;
}

/** 명령 결과의 첫 줄. 버전 출력에만 쓴다. */
function firstLine(result: CommandResult): string {
  return result.stdout.split("\n")[0]?.trim() ?? "";
}

/** `paseo ... --json`이 실패했을 때 출력의 오류 코드만 꺼낸다. 글은 옮기지 않는다. */
function errorCodeOf(result: CommandResult): string {
  try {
    const parsed = JSON.parse(result.stdout) as { error?: { code?: unknown } };
    return typeof parsed.error?.code === "string" ? parsed.error.code : "알 수 없음";
  } catch {
    return "알 수 없음";
  }
}

/**
 * 시험 데몬에 묶인 명령 실행. 이번 실행의 홈이나 주소만 가리킬 수 있다. 토큰은 시험 데몬을 띄우는 실행에만 넘기고, 상태,
 * 버전, 지우기, 내리기에 쓰는 실행에는 넘기지 않는다(null).
 */
function cliFor(
  layout: RunLayout,
  listen: string,
  paseo: string,
  path: readonly string[],
  token: string | null,
  extra: Readonly<Record<string, string>> = {},
): PaseoCli {
  const env = { ...testEnv({ layout, listen, source: process.env, path, token }), ...extra };
  return guardCli({ command: paseo, env, run: spawnCommand }, { home: layout.paseoHome, listen });
}

/** 이 실행의 꼬리표가 달린 에이전트를 모두 지운다. 지운 수를 돌려준다. */
async function deleteRunAgents(
  connection: PaseoConnection<PaseoClient>,
  cli: PaseoCli,
  runId: string,
  line: Line,
): Promise<number> {
  const listed = await connection.client.agents.list({
    filter: { labels: { [RUN_LABEL]: runId }, includeArchived: true },
    includeBackground: true,
  });
  let count = 0;
  for (const entry of listed.entries) {
    const result = await deleteAgent(connection.client, cli, {
      url: connection.url,
      agentId: entry.agent.id,
    });
    count += 1;
    line(`  에이전트 ${entry.agent.id}: ${result.alreadyGone ? "이미 없음" : "지움"}`);
  }
  return count;
}

type DaemonStatus = {
  readonly localDaemon?: unknown;
  readonly pid?: unknown;
  readonly listen?: unknown;
  readonly home?: unknown;
  readonly serverId?: unknown;
};

/**
 * 시험 데몬을 내리고 프로세스가 남지 않았는지 본다. 내리기 직전의 상태가 `daemonIdentity`를 통과할 때만 내린다(홈,
 * 주소, pid, 서버 식별자가 모두 있고 확인한 것과 같다). 값이 하나라도 없거나 다르면 내리지 않고 그 자리를 알린 뒤
 * false다. 이미 내려가 있으면 확인한 pid가 모두 죽었는지만 본다. 내렸고 남은 것이 없으면 true다.
 */
export async function stopDaemon(
  home: string,
  cli: PaseoCli,
  expected: DaemonExpect,
  line: Line,
  isAlive: (pid: number) => boolean = processIsAlive,
): Promise<boolean> {
  const before = (await runPaseoJson(cli, { home }, ["daemon", "status"]).catch(
    () => null,
  )) as DaemonStatus | null;
  if (before === null) {
    line(`  paseo daemon status --home <시험 홈>: 읽지 못해 데몬을 내리지 않고 남긴다: ${home}`);
    return false;
  }
  if (before.localDaemon !== "stopped") {
    const identity = daemonIdentity(before, expected);
    if (!identity.ok) {
      line(
        `  시험 홈의 데몬이 이번 실행이 띄운 것인지 확인하지 못해 내리지 않고 남긴다(${home}, ${expected.listen}): ${identity.reasons.join("; ")}`,
      );
      return false;
    }
    const stop = await runPaseo(cli, { home }, ["daemon", "stop", "--json"]);
    line(`  paseo daemon stop --home <시험 홈>: 코드 ${stop.exitCode}`);
  }
  const status = (await runPaseoJson(cli, { home }, ["daemon", "status"]).catch(
    () => null,
  )) as DaemonStatus | null;
  line(
    `  paseo daemon status --home <시험 홈>: localDaemon=${String(status?.localDaemon)}, pid=${String(status?.pid)}`,
  );
  const alive = expected.pids.filter((pid) => isAlive(pid));
  line(
    `  시험 데몬 프로세스(${expected.pids.join(", ") || "없음"}) 가운데 살아 있는 것: ${alive.join(", ") || "없음"}`,
  );
  return status?.localDaemon === "stopped" && alive.length === 0;
}

/**
 * 도중에 죽은 실행이 남긴 것을 치운다. 그 실행의 기록에 적힌 데몬(홈, 주소, pid, 서버 식별자)과 상태가
 * `daemonIdentity`로 같을 때만 그 실행의 에이전트를 지우고 데몬을 내린다. 데몬이 멎은 것을 확인했을 때만 폴더를
 * 지우고, 아니면 남긴 채 자리를 알린다.
 */
async function cleanupStale(
  layout: RunLayout,
  owner: OwnerRecord,
  paseo: string,
  path: readonly string[],
  line: Line,
): Promise<void> {
  line(`앞 실행의 남은 것: ${layout.root} (실행 ${owner.runId})`);
  let stopped = owner.listen === null && owner.daemon === null;
  if (owner.listen !== null) {
    const cli = cliFor(layout, owner.listen, paseo, path, null);
    const status = (await runPaseoJson(cli, { home: layout.paseoHome }, ["daemon", "status"]).catch(
      () => null,
    )) as DaemonStatus | null;
    const expected: DaemonExpect = {
      home: layout.paseoHome,
      listen: owner.listen,
      pids: owner.daemon?.pids ?? [],
      serverId: owner.daemon?.serverId ?? null,
    };
    const identity = daemonIdentity(status, expected);
    if (identity.ok) {
      try {
        const connection = await connectPaseo(
          { url: `ws://${owner.listen}/ws`, version: PASEO_VERSION },
          paseoTransport(cli),
        );
        try {
          if (connection.serverId === expected.serverId) {
            await deleteRunAgents(connection, cli, owner.runId, line);
          } else {
            line("  연결한 데몬의 서버 식별자가 기록과 달라 에이전트를 지우지 않는다");
          }
        } finally {
          await connection.close();
        }
      } catch (error) {
        line(`  에이전트를 지우지 못했다: ${describe(error)}`);
      }
    }
    if (status === null) {
      line(`  데몬의 상태를 읽지 못했다: ${layout.paseoHome}`);
    } else if (status.localDaemon === "stopped") {
      stopped = expected.pids.length > 0 && expected.pids.every((pid) => !processIsAlive(pid));
      if (!stopped) {
        line(`  기록에 확인한 pid가 없거나 살아 있어 멎었다고 하지 않는다: ${layout.root}`);
      }
    } else if (identity.ok) {
      stopped = await stopDaemon(layout.paseoHome, cli, expected, line);
    } else {
      line(
        `  떠 있는 데몬이 그 실행이 띄운 것인지 확인하지 못했다(${layout.paseoHome}, ${owner.listen}): ${identity.reasons.join("; ")}`,
      );
    }
  }
  if (!stopped) {
    line(`  소유나 멎은 것을 확인하지 못해 지우지 않고 남긴다: ${layout.root}`);
    return;
  }
  await removeRunDir(layout, owner);
  line("  임시 폴더를 지웠다");
}

/**
 * 데몬이 남아 있을 수 있어 임시 폴더를 남길 때, 토큰의 값이 든 파일을 지우고 다시 찾아 확인한다. 지운 것을 확인했을
 * 때만 "지웠다"고 적고, 남은 파일, 지우지 못한 파일, 읽지 못한 것은 손으로 확인할 자리를 적는다. 지운 것을 확인했고
 * 읽지 못한 것이 없으면 true다.
 */
export async function scrubLeaks(input: {
  readonly root: string;
  /** 앞서 찾은 결과. 찾기에 실패했으면 null이다 */
  readonly leak: {
    readonly found: readonly string[];
    readonly unreadable: readonly string[];
  } | null;
  readonly find: () => Promise<{ readonly found: string[]; readonly unreadable: string[] }>;
  readonly remove: (path: string) => Promise<void>;
  readonly line: Line;
}): Promise<boolean> {
  const { root, leak, line } = input;
  const at = (files: readonly string[]) => files.map((f) => join(root, f)).join(", ");
  if (leak === null) {
    line(`  토큰의 값을 찾지 못해(찾기 실패) 손으로 확인할 자리: ${root}`);
    return false;
  }
  if (leak.found.length === 0) {
    if (leak.unreadable.length > 0) {
      line(`  읽지 못해 토큰이 없다고 할 수 없는 것(손으로 확인할 자리): ${at(leak.unreadable)}`);
      return false;
    }
    return true;
  }
  const failed: string[] = [];
  for (const file of leak.found) {
    await input.remove(join(root, file)).catch((error: unknown) => {
      failed.push(`${join(root, file)}(${describe(error)})`);
    });
  }
  const again = await input.find().catch(() => null);
  if (again === null) {
    line(
      `  토큰의 값이 든 파일을 지운 뒤 다시 찾지 못해 지워졌는지 확인하지 못했다. 손으로 확인할 자리: ${root}`,
    );
    return false;
  }
  let ok = true;
  if (again.found.length === 0 && failed.length === 0 && again.unreadable.length === 0) {
    line(`  토큰의 값이 든 파일 ${leak.found.length}개를 지웠고 다시 찾아 없음을 확인했다`);
  } else if (again.found.length === 0 && failed.length === 0) {
    ok = false;
    line(
      `  토큰의 값이 든 파일 ${leak.found.length}개를 지웠지만 다시 찾을 때 읽지 못한 것이 있다`,
    );
  } else {
    ok = false;
    line(
      `  토큰의 값이 든 파일이 남았다. 손으로 지울 자리: ${at(again.found) || "없음"}${failed.length > 0 ? `; 지우지 못한 것: ${failed.join(", ")}` : ""}`,
    );
  }
  if (again.unreadable.length > 0) {
    ok = false;
    line(`  읽지 못해 토큰이 없다고 할 수 없는 것(손으로 확인할 자리): ${at(again.unreadable)}`);
  }
  return ok;
}

/** 띄운 시험 데몬. 연결은 이번 실행의 것으로 확인한 것이다. */
export type Harness = {
  readonly runId: string;
  readonly layout: RunLayout;
  readonly listen: string;
  readonly cli: PaseoCli;
  readonly paseo: string;
  readonly claude: string;
  readonly versions: { readonly paseo: string; readonly claude: string };
  /** 지금 연결. 데몬을 다시 띄우면 바뀐다 */
  connection(): PaseoConnection<PaseoClient>;
  /** 시험 데몬을 내렸다 다시 띄우고 다시 연결한다. 이번 실행의 것인지 다시 확인한다 */
  restart(): Promise<void>;
  /** 에이전트를 지우고 데몬을 내린 뒤 토큰이 든 파일을 찾고 임시 폴더를 지운다. 모두 됐으면 true다 */
  close(options: { readonly keepDir: boolean }): Promise<boolean>;
};

export type OpenInput = {
  readonly tmp: string;
  readonly runId: string;
  readonly token: string;
  readonly line: Line;
  /** 데몬을 띄우기 전에 임시 폴더에 지어낸 것을 둔다 */
  readonly prepare: (layout: RunLayout) => Promise<void>;
  /**
   * 시험 데몬의 환경에만 더할 지어낸 환경 변수. 팀원의 명령과 MCP 서버가 데몬의 환경을 물려받는지 보는 데 쓴다. 값은
   * 지어낸 것이어야 한다
   */
  readonly daemonEnv?: Readonly<Record<string, string>>;
};

/**
 * 시험 데몬을 띄우고 이번 실행의 것인지 확인한 연결을 돌려준다. 확인하지 못하면 치우고 오류를 던진다. 실패하면
 * null과 까닭을 돌려준다.
 */
export async function openHarness(input: OpenInput): Promise<Harness> {
  const { line, runId } = input;
  const path = searchPath();
  const paseo = findCommand("paseo", path);
  const claude = findCommand("claude", path);
  if (paseo === null || claude === null) {
    throw new Error(`paseo 또는 claude 명령을 찾지 못했다 (찾은 폴더: ${path.join(":")})`);
  }
  for (const stale of await findStaleRuns({
    tmp: input.tmp,
    isAlive: processIsAlive,
    exclude: [],
  })) {
    await cleanupStale(stale.layout, stale.owner, paseo, path, line);
  }
  const createdAt = new Date();
  const layout = await createRunDir({ tmp: input.tmp, runId, pid: process.pid, now: createdAt });
  const listen = await freeListen();
  const owner: { record: OwnerRecord } = {
    record: {
      kind: "ai-butler-verify",
      version: 2,
      runId,
      pid: process.pid,
      createdAt: createdAt.toISOString(),
      root: layout.root,
      listen,
      daemon: null,
    },
  };
  await writeOwner(layout, owner.record);
  await writePaseoConfig(layout, listen);
  // 토큰 없는 실행(상태, 버전, 지우기, 내리기)과 데몬을 띄우는 실행을 나눈다.
  const cli = cliFor(layout, listen, paseo, path, null);
  const startCli = cliFor(layout, listen, paseo, path, input.token, input.daemonEnv ?? {});
  line(`실행 ${runId}, 임시 폴더 ${layout.root}`);
  line(
    `시험 홈 ${layout.paseoHome}, 시험 주소 ${listen} (사용자의 데몬: ${USER_PASEO_HOME}, ${USER_LISTEN})`,
  );
  const versions = {
    paseo: firstLine(await runPaseo(cli, { home: layout.paseoHome }, ["--version"])),
    claude: firstLine(await spawnCommand(claude, ["--version"], cli.env)),
  };
  line(
    `Paseo ${versions.paseo}, @getpaseo/client ${PASEO_VERSION}, Claude Code ${versions.claude}`,
  );
  await input.prepare(layout);

  const pids: number[] = [];
  // 연결은 이번 실행의 것으로 확인한 뒤에만 둔다. 확인한 서버 식별자를 함께 둔다.
  const state: { connection: PaseoConnection<PaseoClient> | null; serverId: string | null } = {
    connection: null,
    serverId: null,
  };

  const start = async (): Promise<void> => {
    const started = await runPaseo(startCli, { home: layout.paseoHome }, [
      "daemon",
      "start",
      "--timeout",
      "120",
      "--json",
    ]);
    if (started.exitCode !== 0) {
      throw new Error(
        `시험 데몬을 띄우지 못했다: 코드 ${started.exitCode}, 오류 ${errorCodeOf(started)}`,
      );
    }
    const info = JSON.parse(started.stdout) as { pid?: unknown; listen?: unknown };
    line(`시험 데몬을 띄웠다: pid ${String(info.pid)}, 주소 ${String(info.listen)}`);
    const status = await runPaseoJson(cli, { home: layout.paseoHome }, ["daemon", "status"]);
    const connection = await connectPaseo(
      { url: `ws://${listen}/ws`, version: PASEO_VERSION },
      paseoTransport(cli),
    );
    const target = checkDaemonTarget({
      expected: { home: layout.paseoHome, listen },
      user: { home: USER_PASEO_HOME, listen: USER_LISTEN },
      status,
      connection: { url: connection.url, serverId: connection.serverId },
    });
    if (!target.ok) {
      await connection.close().catch(() => {});
      throw new Error(
        `연결한 데몬이 이번 실행의 것이 아니어서 세션을 띄우지 않는다: ${target.reasons.join("; ")}`,
      );
    }
    // 대상 확인을 통과한 바로 그 상태에서 pid를 적는다. 확인 전의 값은 내리기의 근거로 쓰지 않는다. 상태의 pid는 띄운
    // 명령이 알린 pid와 같아야 한다.
    const checked = status as { pid?: unknown; workerPid?: unknown };
    if (typeof info.pid !== "number" || checked.pid !== info.pid) {
      await connection.close().catch(() => {});
      throw new Error(
        `시험 데몬의 상태의 pid(${String(checked.pid)})가 띄운 명령이 알린 pid(${String(info.pid)})와 달라 세션을 띄우지 않는다`,
      );
    }
    for (const pid of [checked.pid, checked.workerPid]) {
      if (typeof pid === "number" && !pids.includes(pid)) {
        pids.push(pid);
      }
    }
    state.connection = connection;
    state.serverId = connection.serverId;
    owner.record = { ...owner.record, daemon: { pids: [...pids], serverId: connection.serverId } };
    await writeOwner(layout, owner.record);
    line(
      `연결한 데몬이 이번 실행의 것이다: 홈과 주소가 맞고 서버 식별자 ${connection.serverId}가 같다`,
    );
  };

  const close = async (options: { readonly keepDir: boolean }): Promise<boolean> => {
    let ok = true;
    line("치우기:");
    const { connection } = state;
    if (connection !== null) {
      // 지우기 직전에 연결이 여전히 확인한 데몬의 것인지 다시 본다.
      const status = await runPaseoJson(cli, { home: layout.paseoHome }, [
        "daemon",
        "status",
      ]).catch(() => null);
      const again = checkDaemonTarget({
        expected: { home: layout.paseoHome, listen },
        user: { home: USER_PASEO_HOME, listen: USER_LISTEN },
        status,
        connection: { url: connection.url, serverId: connection.serverId },
      });
      if (again.ok && connection.serverId === state.serverId) {
        try {
          await deleteRunAgents(connection, cli, runId, line);
        } catch (error) {
          line(`  에이전트를 지우지 못했다: ${describe(error)}`);
          ok = false;
        }
      } else {
        line(
          `  연결한 데몬을 다시 확인하지 못해 에이전트를 지우지 않는다: ${again.ok ? "서버 식별자가 다르다" : again.reasons.join("; ")}`,
        );
        ok = false;
      }
      await connection.close().catch(() => {});
      state.connection = null;
    }
    const stopped = await stopDaemon(
      layout.paseoHome,
      cli,
      { home: layout.paseoHome, listen, pids, serverId: state.serverId },
      line,
    ).catch((error: unknown) => {
      line(`  시험 데몬을 내리지 못했다: ${describe(error)}`);
      return false;
    });
    ok = ok && stopped;
    // 토큰이 든 파일이 있거나 읽지 못한 파일이 있으면 검사 실패다. 그런 폴더는 --keep-dir이어도 남기지 않는다.
    const leak = await filesContaining(layout.root, input.token).catch(() => null);
    let clean = false;
    if (leak === null) {
      line("  임시 폴더에서 토큰의 값을 찾지 못했다(찾기 실패)");
    } else if (leak.unreadable.length > 0) {
      line(
        `  임시 폴더에서 읽지 못한 것이 있어 토큰이 없다고 할 수 없다: ${leak.unreadable.join(", ")}`,
      );
    } else if (leak.found.length > 0) {
      line(`  임시 폴더에 토큰의 값이 든 파일: ${leak.found.join(", ")}`);
    } else {
      line("  임시 폴더에 토큰의 값이 든 파일: 없음");
      clean = true;
    }
    ok = ok && clean;
    if (options.keepDir && clean) {
      line(`  임시 폴더를 남겼다: ${layout.root}`);
    } else if (stopped) {
      try {
        await removeRunDir(layout, owner.record);
        line(
          options.keepDir
            ? "  토큰을 확인하지 못해 --keep-dir이어도 임시 폴더를 지웠다"
            : "  임시 폴더를 지웠다",
        );
      } catch (error) {
        line(`  임시 폴더를 지우지 못했다: ${describe(error)} (${layout.root})`);
        ok = false;
      }
    } else {
      line(
        `  데몬이 남아 있을 수 있어 임시 폴더를 남겼다. 다음 실행이 확인한 뒤 치운다: ${layout.root}`,
      );
      await scrubLeaks({
        root: layout.root,
        leak,
        find: () => filesContaining(layout.root, input.token),
        remove: (path) => rm(path, { force: true }),
        line,
      });
    }
    return ok;
  };

  const restart = async (): Promise<void> => {
    const { connection } = state;
    if (connection !== null) {
      await connection.close().catch(() => {});
      state.connection = null;
    }
    const stopped = await stopDaemon(
      layout.paseoHome,
      cli,
      { home: layout.paseoHome, listen, pids, serverId: state.serverId },
      line,
    );
    if (!stopped) {
      throw new Error("시험 데몬을 내리지 못해 다시 띄우지 않는다");
    }
    await start();
  };

  try {
    await start();
  } catch (error) {
    await close({ keepDir: false });
    throw error;
  }
  return {
    runId,
    layout,
    listen,
    cli,
    paseo,
    claude,
    versions,
    connection: () => {
      if (state.connection === null) {
        throw new Error("시험 데몬에 연결돼 있지 않다");
      }
      return state.connection;
    },
    restart,
    close,
  };
}

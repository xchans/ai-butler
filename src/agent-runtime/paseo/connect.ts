// Paseo 데몬에 연결하는 부분. 연결한 데몬의 버전이 정해 둔 것과 같은지 확인한 뒤에만 연결을 내준다.
// 세션을 만들거나 지시를 보내는 일은 이 연결로만 하므로, 버전이 다른 데몬에는 그 일이 일어나지 않는다.
//
// `@getpaseo/client` 0.18.2의 패키지 루트에는 데몬의 버전을 읽는 기능이 없다(서버 정보는 internal의 DaemonClient에만
// 있다). 그래서 버전은 `paseo daemon status --host <주소> --json`의 daemonVersion으로 먼저 읽고, 버전이 같을 때만
// SDK로 연결한다. 명령이 본 데몬과 SDK가 연결한 데몬이 같은지는 서버 식별자로 확인한다(SDK는 hosts.list().self.serverId).
import { createPaseoClient, type PaseoClient } from "@getpaseo/client";
import { RuntimeError } from "../errors.ts";
import { hostOfUrl, type PaseoCli, runPaseoJson } from "./command.ts";

/** 이 모듈이 정해 둔 Paseo의 버전. `@getpaseo/client`의 버전과 같고, 데몬도 이 버전이어야 한다. */
export const PASEO_VERSION = "0.18.2";

/** 데몬이 스스로 밝힌 것. */
export type DaemonIdentity = {
  /** 데몬의 버전 */
  readonly version: string;
  /** 데몬의 서버 식별자. 같은 데몬인지 가리는 데 쓴다 */
  readonly serverId: string;
};

/** 열린 연결 하나. `client`는 SDK 클라이언트이고, 테스트에서는 가짜다. */
export type OpenedDaemon<Client> = {
  readonly client: Client;
  /** 연결한 데몬의 서버 식별자를 SDK로 읽는다. 읽지 못하면 던진다. */
  serverId(): Promise<string>;
  close(): Promise<void>;
};

/** 데몬에 닿는 수단. 실제로는 `paseo` 명령과 SDK이고, 테스트에서는 가짜 전송을 넣는다. */
export type PaseoTransport<Client> = {
  /** 연결하지 않고 데몬의 버전과 서버 식별자를 읽는다. 읽지 못하면 던진다. */
  readStatus(url: string): Promise<DaemonIdentity>;
  /** 주소의 데몬에 SDK로 연결한다. 닿지 못하면 던진다. */
  open(url: string): Promise<OpenedDaemon<Client>>;
};

export type ConnectInput = {
  /** 데몬의 주소. `ws://127.0.0.1:6767/ws` 꼴이다 */
  readonly url: string;
  /** 정해 둔 버전. 데몬의 버전이 이것과 다르면 연결하지 않는다 */
  readonly version: string;
};

/** 버전과 서버 식별자를 확인한 연결. 세션을 만들거나 지시를 보내는 일은 이것의 `client`로만 한다. */
export type PaseoConnection<Client> = {
  readonly url: string;
  readonly version: string;
  readonly serverId: string;
  readonly client: Client;
  close(): Promise<void>;
};

/**
 * 데몬에 연결하고 버전을 확인한다. 순서는 이렇다.
 *
 * 1. 연결하지 않고 데몬의 버전과 서버 식별자를 읽는다. 읽지 못하면 `unreachable`이다.
 * 2. 버전이 정해 둔 것과 다르면 SDK로 연결하지 않고 `version_mismatch`다.
 * 3. SDK로 연결한다. 닿지 못하면 `unreachable`이다.
 * 4. SDK가 연결한 데몬의 서버 식별자가 1에서 읽은 것과 다르면 같은 데몬이 아니므로 연결을 닫고 `unreachable`이다.
 *
 * 어느 거부든 연결을 돌려주지 않으므로, 부르는 쪽은 그 데몬에 세션을 만들거나 지시를 보낼 수 없다.
 */
export async function connectPaseo<Client>(
  input: ConnectInput,
  transport: PaseoTransport<Client>,
): Promise<PaseoConnection<Client>> {
  if (typeof input.url !== "string" || input.url.trim() === "") {
    throw new RuntimeError("invalid_argument", "데몬의 주소가 비어 있다");
  }
  if (typeof input.version !== "string" || input.version.trim() === "") {
    throw new RuntimeError("invalid_argument", "정해 둔 버전이 비어 있다");
  }

  let identity: DaemonIdentity;
  try {
    identity = await transport.readStatus(input.url);
  } catch (error) {
    throw new RuntimeError(
      "unreachable",
      `데몬(${input.url})의 버전을 읽지 못해 연결하지 않았다: ${describe(error)}`,
    );
  }
  if (identity.version !== input.version) {
    throw new RuntimeError(
      "version_mismatch",
      `데몬(${input.url})의 버전이 ${identity.version}이고 정해 둔 버전 ${input.version}과 달라 연결하지 않았다`,
    );
  }

  let opened: OpenedDaemon<Client>;
  try {
    opened = await transport.open(input.url);
  } catch (error) {
    throw new RuntimeError(
      "unreachable",
      `데몬(${input.url})에 연결하지 못했다: ${describe(error)}`,
    );
  }

  let serverId: string;
  try {
    serverId = await opened.serverId();
  } catch (error) {
    await closeQuietly(opened);
    throw new RuntimeError(
      "unreachable",
      `데몬(${input.url})의 서버 식별자를 읽지 못해 연결하지 않았다: ${describe(error)}`,
    );
  }
  if (serverId !== identity.serverId) {
    await closeQuietly(opened);
    throw new RuntimeError(
      "unreachable",
      `데몬(${input.url})에 연결한 SDK의 서버 식별자가 버전을 읽은 데몬과 달라 같은 데몬으로 볼 수 없다`,
    );
  }

  return {
    url: input.url,
    version: identity.version,
    serverId,
    client: opened.client,
    close: () => opened.close(),
  };
}

/** `paseo daemon status --json`의 출력에서 버전과 서버 식별자를 꺼낸다. 없거나 글자가 아니면 던진다. */
export function identityOfStatus(status: unknown): DaemonIdentity {
  const record =
    typeof status === "object" && status !== null ? (status as Record<string, unknown>) : {};
  const version = record.daemonVersion;
  const serverId = record.serverId;
  if (typeof version !== "string" || version === "") {
    throw new Error("상태에 데몬의 버전이 없다");
  }
  if (typeof serverId !== "string" || serverId === "") {
    throw new Error("상태에 서버 식별자가 없다");
  }
  return { version, serverId };
}

/** 로그를 남기지 않는 SDK 로거. SDK의 기본 로거는 콘솔에 쓴다. */
const quietLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** 실제 전송. 버전은 `paseo` 명령으로 읽고, 연결은 `@getpaseo/client`의 패키지 루트로 한다. */
export function paseoTransport(cli: PaseoCli): PaseoTransport<PaseoClient> {
  return {
    readStatus: async (url) =>
      identityOfStatus(await runPaseoJson(cli, { host: hostOfUrl(url) }, ["daemon", "status"])),
    open: async (url) => {
      const client = createPaseoClient({
        url,
        logger: quietLogger,
        connectTimeoutMs: 5_000,
        reconnect: { enabled: false },
      });
      try {
        await client.connect();
      } catch (error) {
        await client.close().catch(() => {});
        throw error;
      }
      return {
        client,
        serverId: async () => (await client.hosts.list()).self.serverId,
        close: () => client.close(),
      };
    },
  };
}

async function closeQuietly(opened: OpenedDaemon<unknown>): Promise<void> {
  try {
    await opened.close();
  } catch {
    // 연결하지 않기로 한 뒤의 정리다. 닫다가 난 오류는 앞의 판정을 바꾸지 않는다.
  }
}

/** 오류의 글. 사람이 읽는 설명에만 쓴다. */
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

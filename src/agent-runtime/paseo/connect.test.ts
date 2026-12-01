// 연결부가 주소와 정해 둔 버전을 인자로 받고, 버전이 다르거나 닿지 않는 데몬에는 연결을 내주지 않는 것을 본다.
// 실제 데몬 대신 주입한 가짜 전송과 가짜 명령 실행을 쓴다. 주소, 버전, 서버 식별자는 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeError } from "../errors.ts";
import type { CommandResult, PaseoCli } from "./command.ts";
import {
  connectPaseo,
  type DaemonIdentity,
  identityOfStatus,
  type OpenedDaemon,
  PASEO_VERSION,
  type PaseoTransport,
  paseoTransport,
} from "./connect.ts";

/** 가짜 클라이언트. 세션 만들기와 지시 보내기가 불렸는지 남긴다. */
type FakeClient = {
  createAgent(): void;
  sendInstruction(): void;
};

type FakeDaemon = {
  /** 명령으로 읽은 버전과 서버 식별자. 오류면 readStatus가 던진다 */
  readonly status: DaemonIdentity | Error;
  /** SDK로 연결이 되는지. false면 open이 던진다 */
  readonly reachable: boolean;
  /** SDK로 읽은 서버 식별자. 오류면 serverId가 던진다 */
  readonly sdkServerId: string | Error;
};

type Recorder = {
  readonly steps: string[];
  readonly clientCalls: string[];
};

function fakeTransport(daemon: FakeDaemon): {
  transport: PaseoTransport<FakeClient>;
  record: Recorder;
} {
  const record: Recorder = { steps: [], clientCalls: [] };
  const transport: PaseoTransport<FakeClient> = {
    readStatus: async (url) => {
      record.steps.push(`status ${url}`);
      if (daemon.status instanceof Error) {
        throw daemon.status;
      }
      return daemon.status;
    },
    open: async (url): Promise<OpenedDaemon<FakeClient>> => {
      record.steps.push(`open ${url}`);
      if (!daemon.reachable) {
        throw new Error("connect ECONNREFUSED 127.0.0.1:47001");
      }
      return {
        client: {
          createAgent: () => {
            record.clientCalls.push("createAgent");
          },
          sendInstruction: () => {
            record.clientCalls.push("sendInstruction");
          },
        },
        serverId: async () => {
          record.steps.push("serverId");
          if (daemon.sdkServerId instanceof Error) {
            throw daemon.sdkServerId;
          }
          return daemon.sdkServerId;
        },
        close: async () => {
          record.steps.push("close");
        },
      };
    },
  };
  return { transport, record };
}

/** 부르는 쪽의 흔한 쓰임. 연결한 뒤에만 세션을 만들고 지시를 보낸다. */
async function connectThenWork(
  transport: PaseoTransport<FakeClient>,
  url: string,
  version: string,
): Promise<void> {
  const connection = await connectPaseo({ url, version }, transport);
  connection.client.createAgent();
  connection.client.sendInstruction();
}

function isCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof RuntimeError && error.code === code;
}

const URL_A = "ws://127.0.0.1:47001/ws";
const SAME: FakeDaemon = {
  status: { version: "0.18.1", serverId: "srv-ex-0001" },
  reachable: true,
  sdkServerId: "srv-ex-0001",
};

test("정해 둔 버전은 @getpaseo/client의 고정 버전과 같은 0.18.1이다", () => {
  assert.equal(PASEO_VERSION, "0.18.1");
});

test("버전과 서버 식별자가 맞는 데몬에는 연결을 내주고, 그 연결로 세션을 만들고 지시를 보낼 수 있다", async () => {
  const { transport, record } = fakeTransport(SAME);
  const connection = await connectPaseo({ url: URL_A, version: "0.18.1" }, transport);
  assert.equal(connection.url, URL_A);
  assert.equal(connection.version, "0.18.1");
  assert.equal(connection.serverId, "srv-ex-0001");
  connection.client.createAgent();
  connection.client.sendInstruction();
  assert.deepEqual(record.clientCalls, ["createAgent", "sendInstruction"]);
  assert.deepEqual(record.steps, [`status ${URL_A}`, `open ${URL_A}`, "serverId"]);
  await connection.close();
  assert.equal(record.steps.at(-1), "close");
});

test("연결부는 인자로 받은 주소에 연결하고 인자로 받은 버전과 견준다", async () => {
  // 정해 둔 상수가 아니라 인자를 쓰는지 보려고, 상수와 다른 주소와 버전을 준다.
  const { transport, record } = fakeTransport({
    ...SAME,
    status: { version: "9.9.9-ex", serverId: "srv-ex-0001" },
  });
  const connection = await connectPaseo(
    { url: "ws://127.0.0.1:47002/ws", version: "9.9.9-ex" },
    transport,
  );
  assert.deepEqual(record.steps.slice(0, 2), [
    "status ws://127.0.0.1:47002/ws",
    "open ws://127.0.0.1:47002/ws",
  ]);
  assert.equal(connection.version, "9.9.9-ex");

  const other = fakeTransport(SAME);
  await assert.rejects(
    connectPaseo({ url: URL_A, version: "9.9.9-ex" }, other.transport),
    isCode("version_mismatch"),
  );
});

test("버전이 다른 데몬에는 SDK로 연결하지 않고, 세션을 만들거나 지시를 보내기 전에 version_mismatch를 낸다", async () => {
  const { transport, record } = fakeTransport({
    ...SAME,
    status: { version: "0.18.2", serverId: "srv-ex-0001" },
  });
  await assert.rejects(
    connectThenWork(transport, URL_A, "0.18.1"),
    (error: unknown) =>
      isCode("version_mismatch")(error) &&
      error instanceof Error &&
      error.message.includes("0.18.2") &&
      error.message.includes("0.18.1"),
  );
  assert.deepEqual(record.steps, [`status ${URL_A}`]);
  assert.deepEqual(record.clientCalls, []);
});

test("버전을 읽는 명령이 실패하면 unreachable을 내고 SDK로 연결하지 않는다", async () => {
  const { transport, record } = fakeTransport({
    ...SAME,
    status: new Error("paseo daemon status 명령이 코드 1로 끝났다"),
  });
  await assert.rejects(connectThenWork(transport, URL_A, "0.18.1"), isCode("unreachable"));
  assert.deepEqual(record.steps, [`status ${URL_A}`]);
  assert.deepEqual(record.clientCalls, []);
});

test("SDK로 닿지 않는 데몬에는 unreachable을 내고 세션을 만들거나 지시를 보내지 않는다", async () => {
  const { transport, record } = fakeTransport({ ...SAME, reachable: false });
  await assert.rejects(
    connectThenWork(transport, URL_A, "0.18.1"),
    (error: unknown) =>
      isCode("unreachable")(error) && error instanceof Error && error.message.includes(URL_A),
  );
  assert.deepEqual(record.steps, [`status ${URL_A}`, `open ${URL_A}`]);
  assert.deepEqual(record.clientCalls, []);
});

test("SDK가 연결한 데몬의 서버 식별자가 버전을 읽은 데몬과 다르면 unreachable을 내고 연결을 닫는다", async () => {
  const { transport, record } = fakeTransport({ ...SAME, sdkServerId: "srv-ex-other" });
  await assert.rejects(connectThenWork(transport, URL_A, "0.18.1"), isCode("unreachable"));
  assert.deepEqual(record.steps, [`status ${URL_A}`, `open ${URL_A}`, "serverId", "close"]);
  assert.deepEqual(record.clientCalls, []);
});

test("SDK로 서버 식별자를 읽지 못하면 unreachable을 내고 연결을 닫는다", async () => {
  const { transport, record } = fakeTransport({ ...SAME, sdkServerId: new Error("timeout") });
  await assert.rejects(connectThenWork(transport, URL_A, "0.18.1"), isCode("unreachable"));
  assert.equal(record.steps.at(-1), "close");
  assert.deepEqual(record.clientCalls, []);
});

test("주소나 정해 둔 버전이 비어 있으면 invalid_argument를 내고 데몬에 닿지 않는다", async () => {
  const { transport, record } = fakeTransport(SAME);
  for (const input of [
    { url: "", version: "0.18.1" },
    { url: "  ", version: "0.18.1" },
    { url: URL_A, version: "" },
  ]) {
    await assert.rejects(connectPaseo(input, transport), isCode("invalid_argument"));
  }
  assert.deepEqual(record.steps, []);
});

test("상태 출력에서 데몬의 버전과 서버 식별자를 꺼내고, 없으면 던진다", () => {
  assert.deepEqual(identityOfStatus({ daemonVersion: "0.18.1", serverId: "srv-ex-0001" }), {
    version: "0.18.1",
    serverId: "srv-ex-0001",
  });
  for (const status of [
    null,
    "text",
    {},
    { daemonVersion: "0.18.1" },
    { serverId: "srv-ex-0001" },
    { daemonVersion: 18, serverId: "srv-ex-0001" },
    { daemonVersion: "", serverId: "srv-ex-0001" },
  ]) {
    assert.throws(() => identityOfStatus(status), JSON.stringify(status));
  }
});

function fakeCli(result: CommandResult): { cli: PaseoCli; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    cli: {
      command: "/ex/bin/paseo",
      env: { PASEO_HOME: "/tmp/ex-home" },
      run: async (file, args) => {
        calls.push([file, ...args]);
        return result;
      },
    },
  };
}

test("실제 전송은 버전을 paseo daemon status --host <host:port> --json으로 읽는다", async () => {
  const { cli, calls } = fakeCli({
    exitCode: 0,
    stdout: JSON.stringify({ daemonVersion: "0.18.1", serverId: "srv-ex-0009", host: "x" }),
    stderr: "",
  });
  const identity = await paseoTransport(cli).readStatus("ws://127.0.0.1:47009/ws");
  assert.deepEqual(identity, { version: "0.18.1", serverId: "srv-ex-0009" });
  assert.deepEqual(calls, [
    ["/ex/bin/paseo", "daemon", "status", "--json", "--host", "127.0.0.1:47009"],
  ]);
});

test("버전을 읽는 명령이 0이 아닌 코드로 끝나거나 출력이 JSON이 아니면 연결부가 unreachable을 낸다", async () => {
  for (const result of [
    { exitCode: 1, stdout: '{"error":{"code":"DAEMON_UNREACHABLE"}}', stderr: "" },
    { exitCode: 0, stdout: "not json", stderr: "" },
    { exitCode: 0, stdout: "{}", stderr: "" },
    { exitCode: null, stdout: "", stderr: "" },
  ]) {
    const { cli } = fakeCli(result);
    await assert.rejects(
      connectPaseo({ url: URL_A, version: "0.18.1" }, paseoTransport(cli)),
      isCode("unreachable"),
      JSON.stringify(result),
    );
  }
});

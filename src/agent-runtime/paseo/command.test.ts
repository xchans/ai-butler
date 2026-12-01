// `paseo` 명령을 부르는 부분이 언제나 데몬의 홈이나 주소 가운데 하나를 명시하는지 본다.
// 실제 명령 대신 주입한 가짜 실행을 쓴다. 경로와 주소는 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RuntimeError } from "../errors.ts";
import { hostOfUrl, type PaseoCli, type PaseoTarget, paseoArgs, runPaseo } from "./command.ts";

function isInvalid(error: unknown): boolean {
  return error instanceof RuntimeError && error.code === "invalid_argument";
}

test("홈을 주면 --home을, 주소를 주면 --host를 하위 명령 뒤에 하나만 붙인다", () => {
  assert.deepEqual(paseoArgs({ home: "/tmp/ex-home" }, ["daemon", "status"]), [
    "daemon",
    "status",
    "--home",
    "/tmp/ex-home",
  ]);
  assert.deepEqual(paseoArgs({ host: "127.0.0.1:47001" }, ["delete", "ag-ex"]), [
    "delete",
    "ag-ex",
    "--host",
    "127.0.0.1:47001",
  ]);
});

test("홈도 주소도 없거나 비어 있거나 둘 다 있으면 명령을 만들지 않고 던진다", () => {
  const broken: unknown[] = [
    undefined,
    null,
    {},
    { home: "" },
    { home: "   " },
    { host: "" },
    { home: "/tmp/ex-home", host: "127.0.0.1:47001" },
  ];
  for (const target of broken) {
    assert.throws(
      () => paseoArgs(target as PaseoTarget | undefined, ["ls"]),
      isInvalid,
      JSON.stringify(target),
    );
  }
});

test("하위 명령의 인자에 --home이나 --host를 직접 넣으면 던진다", () => {
  for (const args of [
    ["ls", "--home", "/tmp/x"],
    ["ls", "--host", "127.0.0.1:6767"],
    ["ls", "--home=/tmp/x"],
    ["ls", "--host=127.0.0.1:6767"],
  ]) {
    assert.throws(() => paseoArgs({ home: "/tmp/ex-home" }, args), isInvalid, args.join(" "));
  }
});

test("runPaseo는 정한 명령 경로와 환경 변수만으로 부르고, 대상이 없으면 실행하지 않는다", async () => {
  const calls: { file: string; args: readonly string[]; env: Readonly<Record<string, string>> }[] =
    [];
  const cli: PaseoCli = {
    command: "/ex/bin/paseo",
    env: { PASEO_HOME: "/tmp/ex-home", PATH: "/usr/bin" },
    run: async (file, args, env) => {
      calls.push({ file, args, env });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  await runPaseo(cli, { home: "/tmp/ex-home" }, ["daemon", "stop"]);
  assert.deepEqual(calls, [
    {
      file: "/ex/bin/paseo",
      args: ["daemon", "stop", "--home", "/tmp/ex-home"],
      env: { PASEO_HOME: "/tmp/ex-home", PATH: "/usr/bin" },
    },
  ]);
  assert.throws(() => runPaseo(cli, undefined, ["daemon", "stop"]), isInvalid);
  assert.equal(calls.length, 1);
});

test("ws://host:port/ws 주소에서 host:port를 꺼내고, 그 꼴이 아니면 던진다", () => {
  assert.equal(hostOfUrl("ws://127.0.0.1:47001/ws"), "127.0.0.1:47001");
  for (const url of [
    "",
    "127.0.0.1:47001",
    "ws://127.0.0.1/ws",
    "http://127.0.0.1:1/ws",
    "ws://a:1/x",
  ]) {
    assert.throws(() => hostOfUrl(url), isInvalid, url);
  }
});

// 시험용 인증서. 실제 openssl을 부르지만 소켓은 열지 않는다.
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { createTestCa, issueLeaf, OPENSSL_ENV, retireCa, runOpenssl } from "./tls.ts";

async function scratch(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aib-tls-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("B15 openssl을 부르는 자식 프로세스는 부모의 환경을 받지 않고 정한 최소의 환경만 받는다", async (t) => {
  const names = ["CLAUDE_CODE_OAUTH_TOKEN", "AIB_TLS_TEST_SECRET", "GH_TOKEN"];
  const saved = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });
  for (const name of names) {
    process.env[name] = "aib-fake-value";
  }
  // 같은 실행기로 /usr/bin/env를 불러 자식이 받은 환경의 이름을 본다.
  const seen = (await runOpenssl("/usr/bin/env", []))
    .split("\n")
    .filter((row) => row !== "")
    .map((row) => row.slice(0, row.indexOf("=")))
    .sort();
  assert.deepEqual(seen, Object.keys(OPENSSL_ENV).sort());
  for (const name of names) {
    assert.equal(seen.includes(name), false, name);
  }
});

test("R04 세션의 개인 키는 읽은 뒤 바로 지우고, CA의 서명 키는 발급을 마치면 지워 시험 폴더에 개인 키가 남지 않는다", async (t) => {
  const dir = await scratch(t);
  const ca = await createTestCa(join(dir, "tls"));
  const leaf = await issueLeaf(ca, "s1", ["a9.localhost"]);
  assert.ok(leaf.key.includes("PRIVATE KEY"));
  assert.ok(new X509Certificate(leaf.cert).checkHost("a9.localhost"));
  let files = await readdir(ca.dir);
  assert.equal(files.includes("s1.key"), false);
  assert.equal(files.includes("s1.csr"), false);
  assert.ok(files.includes("s1.pem"));
  assert.ok(files.includes("ca.key"));
  await retireCa(ca);
  files = await readdir(ca.dir);
  assert.equal(files.includes("ca.key"), false);
  assert.ok(files.includes("ca.pem"));
  assert.equal(
    files.some((name) => name.endsWith(".key")),
    false,
  );
  // 서명 키를 지운 뒤에는 새로 발급하지 못한다. 두 번 지워도 된다.
  await assert.rejects(issueLeaf(ca, "s2", ["a9.localhost"]));
  await retireCa(ca);
});

test("R04 발급이 도중에 실패해도 그때까지 만든 개인 키와 요청 파일을 지운다", async (t) => {
  const dir = await scratch(t);
  /** 키 파일(-keyout)과 요청 파일(-out의 .csr)을 만든 뒤 `failAt`번째 호출에서 오류를 던지는 가짜 openssl */
  const fake = (failAt: number) => {
    let count = 0;
    return async (_file: string, args: readonly string[]) => {
      count += 1;
      for (const flag of ["-keyout", "-out"]) {
        const at = args.indexOf(flag);
        const path = at >= 0 ? args[at + 1] : undefined;
        if (path !== undefined) {
          await writeFile(path, flag === "-keyout" ? "-----BEGIN PRIVATE KEY-----\n" : "x\n");
        }
      }
      if (count === failAt) {
        throw new Error("openssl 실패(지어냄)");
      }
      return "";
    };
  };
  const keys = async (path: string) =>
    (await readdir(path)).filter((name) => name.endsWith(".key") || name.endsWith(".csr"));
  // CA를 만들다 실패
  await assert.rejects(createTestCa(join(dir, "ca1"), fake(1)));
  assert.deepEqual(await keys(join(dir, "ca1")), []);
  // 세션의 키를 만들다 실패, 서명하다 실패
  const ca = await createTestCa(join(dir, "ca2"), fake(0));
  for (const [name, failAt] of [
    ["s1", 1],
    ["s2", 2],
  ] as const) {
    await assert.rejects(issueLeaf(ca, name, ["a9.localhost"], fake(failAt)));
    assert.deepEqual(
      (await keys(ca.dir)).filter((file) => file.startsWith(name)),
      [],
      name,
    );
  }
  // 서명 키를 지운 뒤의 발급 실패도 세션 키를 남기지 않는다.
  await retireCa(ca);
  await assert.rejects(issueLeaf(ca, "s3", ["a9.localhost"]));
  assert.deepEqual(await keys(ca.dir), []);
});

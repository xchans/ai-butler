// 확인 명령의 수신점이 TLS로 온 요청(WebFetch는 http 주소를 https로 바꿔 보낸다)을 풀어 읽는 데 쓰는 시험용 인증서.
// 실행마다 이번 실행의 임시 폴더 안에 시험용 CA와 세션의 인증서를 macOS의 openssl로 만든다. 시험 세션에는 세션의 환경
// 변수(NODE_EXTRA_CA_CERTS)로만 이 CA를 믿게 한다. 키체인과 시스템의 신뢰 저장소는 건드리지 않는다.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

/** macOS에 딸린 openssl. 새 의존성을 더하지 않는다 */
export const OPENSSL = "/usr/bin/openssl";

export type TestCa = {
  readonly dir: string;
  /** 세션의 NODE_EXTRA_CA_CERTS로 넘길 CA 인증서의 경로 */
  readonly certPath: string;
  readonly keyPath: string;
};

export type Leaf = { readonly key: Buffer; readonly cert: Buffer };

/** 명령을 부르고 표준 출력을 돌려준다. */
export type Run = (file: string, args: readonly string[]) => Promise<string>;

/**
 * openssl에 주는 환경의 전부. 부모의 환경(확인 명령에 넘긴 토큰, 셸의 다른 자격 증명)을 물려주지 않는다. 설정 파일과
 * 입출력 경로는 모두 인자로 주므로 다른 값은 필요 없다.
 */
export const OPENSSL_ENV: Readonly<Record<string, string>> = { LC_ALL: "C" };

/** 셸을 거치지 않고 `OPENSSL_ENV`만 주어 부른다. */
export const runOpenssl: Run = async (file, args) => {
  const { stdout } = await promisify(execFile)(file, [...args], {
    timeout: 30_000,
    env: { ...OPENSSL_ENV },
  });
  return stdout;
};

/** 인증서에 넣을 이름. 시험이 지어낸 `*.localhost` 이름만 받는다. */
export function checkHosts(hosts: readonly string[]): void {
  if (hosts.length === 0) {
    throw new Error("인증서에 넣을 이름이 없다");
  }
  for (const host of hosts) {
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.localhost$/.test(host)
    ) {
      throw new Error(`인증서에는 지어낸 *.localhost 이름만 넣는다: ${host}`);
    }
  }
}

/** 시험용 CA의 파일 자리. 만들기 전에 정해, 만들다 실패하거나 CA를 받지 못한 쪽도 서명 키를 지울 수 있다. */
export function caPaths(dir: string): { readonly keyPath: string; readonly certPath: string } {
  return { keyPath: join(dir, "ca.key"), certPath: join(dir, "ca.pem") };
}

/** 이번 실행의 시험용 CA를 `dir`에 만든다. 하루만 유효하다. */
export async function createTestCa(dir: string, run: Run = runOpenssl): Promise<TestCa> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const config = join(dir, "ca.cnf");
  await writeFile(
    config,
    [
      "[req]",
      "distinguished_name=dn",
      "x509_extensions=v3_ca",
      "prompt=no",
      "[dn]",
      "CN=ai-butler verify test ca",
      "[v3_ca]",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "keyUsage=critical,keyCertSign,cRLSign",
      "subjectKeyIdentifier=hash",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const { keyPath, certPath } = caPaths(dir);
  try {
    await run(OPENSSL, [
      "req",
      "-x509",
      "-config",
      config,
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-sha256",
    ]);
  } catch (error) {
    // 만들다 실패해도 그때까지 쓴 서명 키를 남기지 않는다.
    await rm(keyPath, { force: true });
    throw error;
  }
  return { dir, certPath, keyPath };
}

/** 세션 하나의 인증서를 CA로 서명해 만든다. `name`은 파일 이름에 쓰는 세션의 이름이다. */
export async function issueLeaf(
  ca: TestCa,
  name: string,
  hosts: readonly string[],
  run: Run = runOpenssl,
): Promise<Leaf> {
  checkHosts(hosts);
  if (!/^[a-z0-9-]{1,60}$/.test(name)) {
    throw new Error("인증서 파일의 이름은 영어 소문자, 숫자, -로 60자까지다");
  }
  const base = join(ca.dir, name);
  const ext = `${base}.ext`;
  await writeFile(
    ext,
    [
      `subjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}`,
      "basicConstraints=critical,CA:FALSE",
      "extendedKeyUsage=serverAuth",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "authorityKeyIdentifier=keyid",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  // 키와 요청 파일은 만들기 전에 자리를 정하고, 만들기부터 읽기까지를 감싸 어디서 실패해도 지운다.
  try {
    await run(OPENSSL, [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      `${base}.key`,
      "-out",
      `${base}.csr`,
      "-subj",
      "/CN=ai-butler verify test",
    ]);
    await run(OPENSSL, [
      "x509",
      "-req",
      "-in",
      `${base}.csr`,
      "-CA",
      ca.certPath,
      "-CAkey",
      ca.keyPath,
      "-set_serial",
      `0x${randomBytes(8).toString("hex")}`,
      "-out",
      `${base}.pem`,
      "-days",
      "1",
      "-sha256",
      "-extfile",
      ext,
    ]);
    return { key: await readFile(`${base}.key`), cert: await readFile(`${base}.pem`) };
  } finally {
    // 세션의 개인 키는 메모리로 읽었으니 파일로 남기지 않는다(--keep-dir로 남긴 폴더에도).
    await rm(`${base}.key`, { force: true });
    await rm(`${base}.csr`, { force: true });
  }
}

/** 발급을 마친 뒤 CA의 서명 키를 지운다. 공개 인증서는 진단을 위해 남긴다. 이미 지웠거나 없으면 그대로다. */
export async function retireCa(ca: Pick<TestCa, "keyPath">): Promise<void> {
  await rm(ca.keyPath, { force: true });
}

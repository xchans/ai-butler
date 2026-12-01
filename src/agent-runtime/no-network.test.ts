// `npm test`의 agent-runtime 테스트가 소켓(루프백 포함)을 열지 않는지 소스에서 본다. 실제 포트를 쓰는 확인은 확인 명령
// (verify-paseo.ts)의 실행 안에서만 한다.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const SELF = fileURLToPath(import.meta.url);

/** 소켓을 여는 모듈과 호출. 이 파일 자신은 이 목록을 글로 가지므로 훑지 않는다. */
const FORBIDDEN: readonly [string, RegExp][] = [
  ["네트워크 모듈", /from\s+["']node:(net|http|https|http2|dgram)["']/],
  ["수신점 띄우기", /\bopenListener\s*\(/],
  ["서버 만들기", /\bcreateServer\s*\(/],
  ["포트 듣기", /\.listen\s*\(/],
  ["시험 데몬 띄우기", /\bopenHarness\s*\(/],
  ["HTTP 요청", /\bfetch\s*\(/],
  ["웹소켓", /\bnew\s+WebSocket\s*\(/],
];

async function testFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await testFiles(path)));
    } else if (entry.name.endsWith(".test.ts") && path !== SELF) {
      out.push(path);
    }
  }
  return out;
}

/** 소스에서 금지한 것을 찾는다. TLS 연결은 메모리 안의 스트림(`socket:`)에 붙일 때만 받는다. */
function socketUses(source: string): string[] {
  const found = FORBIDDEN.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
  for (const match of source.matchAll(/\btlsConnect\s*\(\s*\{/g)) {
    const body = source.slice(match.index, match.index + 300);
    if (!/\bsocket\s*:/.test(body) || /\b(host|port)\s*:/.test(body)) {
      found.push("소켓에 붙지 않은 TLS 연결");
    }
  }
  return found;
}

test("B20 기본 테스트는 소켓을 열지 않는다: 네트워크 모듈, 수신점, 서버, 포트 듣기, 시험 데몬, HTTP 요청을 쓰지 않는다", async () => {
  const files = await testFiles(ROOT);
  assert.ok(files.length > 10);
  const offenders = [];
  for (const file of files) {
    const uses = socketUses(await readFile(file, "utf8"));
    if (uses.length > 0) {
      offenders.push(`${relative(ROOT, file)}: ${uses.join(", ")}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("B20 소켓을 여는 테스트의 꼴은 모두 찾아낸다", () => {
  const cases: [string, string][] = [
    ["네트워크 모듈", 'import { get } from "node:https";'],
    ["수신점 띄우기", "const l = await openListener('x', leaf);"],
    ["서버 만들기", "const s = createServer(() => {});"],
    ["포트 듣기", "server.listen(0, '127.0.0.1');"],
    ["시험 데몬 띄우기", "await openHarness(input);"],
    ["HTTP 요청", "await fetch('http://127.0.0.1:1/');"],
    ["소켓에 붙지 않은 TLS 연결", "tlsConnect({ host: '127.0.0.1', port: 1 });"],
  ];
  for (const [what, source] of cases) {
    assert.ok(socketUses(source).includes(what), what);
  }
  assert.deepEqual(socketUses("tlsConnect({ socket: client, servername: 'a' });"), []);
});

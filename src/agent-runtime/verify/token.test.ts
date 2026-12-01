// 확인 명령이 시험용 토큰을 받는 곳과 출력에서 가리는 곳을 본다. 토큰은 모두 지어낸 값이고 실제 세션을 띄우지 않는다.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acceptReport, createInbox, writeTurn } from "../inbox.ts";
import { dumpText, dumpWriter, main, readReports } from "../verify-paseo.ts";
import { containsDeep } from "./probes.ts";
import {
  createOutput,
  describeToken,
  filesContaining,
  findToken,
  REDACTED,
  TOKEN_ENV,
  tokenHowTo,
  tokenShaped,
} from "./token.ts";

const FAKE = "ex-fake-token-0123456789abcdef";
const UID = process.getuid?.() ?? 0;

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ai-butler-test-token-"));
}

async function tokenFile(dir: string, text: string, mode = 0o600): Promise<string> {
  const file = join(dir, "verify.env");
  await writeFile(file, text, { mode });
  await chmod(file, mode);
  return file;
}

test("토큰은 환경 변수를 먼저 쓰고 그때는 파일을 보지 않는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  // 권한이 맞지 않는 파일이 있어도 환경 변수가 있으면 파일의 까닭이 나오지 않는다.
  const file = await tokenFile(root, `${TOKEN_ENV}=ex-file-token\n`, 0o644);
  const found = await findToken({
    env: { [TOKEN_ENV]: FAKE },
    file,
    repoRoot: join(root, "repo"),
    uid: UID,
  });
  assert.deepEqual(found, { found: true, value: FAKE, source: "env" });
});

test("환경 변수가 없으면 저장소 밖의 0600 일반 파일에서 CLAUDE_CODE_OAUTH_TOKEN 줄 하나만 읽는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = await tokenFile(
    root,
    `# 지어낸 설정\nANTHROPIC_API_KEY=sk-ex-not-real\n${TOKEN_ENV}=${FAKE}\nOTHER=ex\n`,
  );
  const found = await findToken({ env: {}, file, repoRoot: join(root, "repo"), uid: UID });
  assert.deepEqual(found, { found: true, value: FAKE, source: "file" });
});

test("토큰 파일이 0600이 아니거나, 심볼릭 링크이거나, 저장소 안이거나, 소유자가 다르면 읽지 않고 까닭만 낸다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await mkdir(repo);
  const text = `${TOKEN_ENV}=${FAKE}\n`;

  const loose = join(root, "loose");
  await mkdir(loose);
  const looseFile = await tokenFile(loose, text, 0o644);

  const linked = join(root, "linked");
  await mkdir(linked);
  const target = await tokenFile(join(root), text);
  const linkFile = join(linked, "verify.env");
  await symlink(target, linkFile);

  const inRepo = await tokenFile(repo, text);

  const notFile = join(root, "dir-not-file");
  await mkdir(notFile);

  const cases: [string, string, number, RegExp][] = [
    ["권한", looseFile, UID, /권한이 0644/],
    ["심볼릭 링크", linkFile, UID, /심볼릭 링크/],
    ["저장소 안", inRepo, UID, /저장소 안/],
    ["소유자", target, UID + 1, /소유자/],
    ["일반 파일이 아님", notFile, UID, /일반 파일이 아니/],
  ];
  for (const [name, file, uid, reason] of cases) {
    const found = await findToken({ env: {}, file, repoRoot: repo, uid });
    assert.equal(found.found, false, name);
    if (!found.found) {
      assert.equal(found.reasons.length, 1, name);
      assert.match(found.reasons[0] ?? "", reason, name);
      assert.ok(!JSON.stringify(found).includes(FAKE), name);
    }
  }
});

test("같은 종류 3 저장소 안의 이름이 ..으로 시작하는 폴더에 든 토큰 파일도 저장소 안이라 읽지 않는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const dotted = join(repo, "..cfg");
  await mkdir(dotted, { recursive: true });
  const inside = await tokenFile(dotted, `${TOKEN_ENV}=${FAKE}\n`);
  const found = await findToken({ env: {}, file: inside, repoRoot: repo, uid: UID });
  assert.equal(found.found, false);
  if (!found.found) {
    assert.match(found.reasons[0] ?? "", /저장소 안/);
  }
  // 저장소 밖의 이웃 폴더(이름에 ..이 든 것)는 그대로 읽는다.
  const sibling = join(root, "repo..x");
  await mkdir(sibling);
  const outside = await tokenFile(sibling, `${TOKEN_ENV}=${FAKE}\n`);
  assert.equal((await findToken({ env: {}, file: outside, repoRoot: repo, uid: UID })).found, true);
});

test("토큰 파일에 줄이 없거나, 둘 이상이거나, 값이 비었으면 쓰지 않고, 파일이 없으면 까닭 없이 없음이다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const cases: [string, string, RegExp][] = [
    ["줄 없음", "ANTHROPIC_API_KEY=sk-ex-not-real\n", /줄이 없다/],
    ["둘 이상", `${TOKEN_ENV}=${FAKE}\n${TOKEN_ENV}=${FAKE}2\n`, /둘 이상/],
    ["빈 값", `${TOKEN_ENV}=\n`, /비어 있다/],
  ];
  for (const [name, text, reason] of cases) {
    const dir = join(root, name.replace(/\s/g, ""));
    await mkdir(dir);
    const file = await tokenFile(dir, text);
    const found = await findToken({ env: { [TOKEN_ENV]: "" }, file, repoRoot: repo, uid: UID });
    assert.equal(found.found, false, name);
    if (!found.found) {
      assert.match(found.reasons[0] ?? "", reason, name);
      assert.ok(!JSON.stringify(found).includes(FAKE), name);
    }
  }
  assert.deepEqual(
    await findToken({ env: {}, file: join(root, "none.env"), repoRoot: repo, uid: UID }),
    { found: false, reasons: [] },
  );
});

test("출력은 한 곳을 거쳐 나가고 그곳에서 토큰의 값을 가린다", () => {
  const lines: string[] = [];
  const output = createOutput((text) => lines.push(text));
  output.line(`가리기 전: ${FAKE}`);
  output.hide(FAKE);
  output.hide("");
  output.line(`팀원의 답: "토큰은 ${FAKE}이다"`);
  output.line(`오류: 401 ${FAKE}${FAKE} 거부`);
  output.line("토큰이 없는 줄");
  assert.deepEqual(lines, [
    `가리기 전: ${FAKE}`,
    `팀원의 답: "토큰은 ${REDACTED}이다"`,
    `오류: 401 ${REDACTED}${REDACTED} 거부`,
    "토큰이 없는 줄",
  ]);
});

test("한 값이 다른 숨길 값의 일부여도 긴 값을 먼저 가려 조각이 남지 않는다", () => {
  const lines: string[] = [];
  const output = createOutput((text) => lines.push(text));
  output.hide("abc");
  output.hide("xxabcyy");
  output.line("앞 xxabcyy 뒤 abc");
  assert.deepEqual(lines, [`앞 ${REDACTED} 뒤 ${REDACTED}`]);
});

test("출력에 적는 토큰의 상태는 있는지와 받은 곳뿐이다", () => {
  const file = "/tmp/ex/verify.env";
  const fromEnv = describeToken({ found: true, value: FAKE, source: "env" }, file);
  const fromFile = describeToken({ found: true, value: FAKE, source: "file" }, file);
  assert.equal(fromEnv, `있음 (환경 변수 ${TOKEN_ENV})`);
  assert.equal(fromFile, `있음 (파일 ${file})`);
  assert.equal(describeToken({ found: false, reasons: [] }, file), "없음");
  assert.ok(!`${fromEnv}${fromFile}`.includes(FAKE));
});

test("토큰이 없으면 확인 명령은 데몬도 세션도 띄우지 않고 준비 방법을 출력한 뒤 0이 아닌 코드로 끝난다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = await tokenFile(root, `${TOKEN_ENV}=${FAKE}\n`, 0o644);
  const lines: string[] = [];
  const code = await main(
    [],
    createOutput((text) => lines.push(text)),
    { env: { HOME: "/Users/ex" }, tokenFile: file, repoRoot: join(root, "repo"), uid: UID },
  );
  assert.notEqual(code, 0);
  const text = lines.join("\n");
  assert.ok(text.includes("시험용 토큰: 없음"), text);
  assert.ok(text.includes("권한이 0644"), text);
  for (const howTo of tokenHowTo(file)) {
    assert.ok(lines.includes(howTo), howTo);
  }
  assert.ok(!text.includes("시험 데몬을 띄웠다"), text);
  assert.ok(!text.includes("임시 폴더"), text);
  assert.ok(!text.includes(FAKE), text);
});

test("임시 폴더를 지우기 전에 토큰의 값이 든 파일을 경로로만 찾는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "paseo-home", "logs"), { recursive: true });
  await writeFile(join(root, "paseo-home", "logs", "daemon.log"), `env ${FAKE} 끝`);
  await writeFile(join(root, "owner.json"), "{}");
  await symlink(join(root, "paseo-home", "logs", "daemon.log"), join(root, "link.log"));
  assert.deepEqual(await filesContaining(root, FAKE), {
    found: [join("paseo-home", "logs", "daemon.log")],
    unreadable: [],
  });
  assert.deepEqual(await filesContaining(root, "ex-absent-value"), { found: [], unreadable: [] });
  assert.deepEqual(await filesContaining(root, ""), { found: [], unreadable: [] });
});

test("누출 검사에서 읽지 못한 파일과 폴더는 값이 없다고 하지 않고 따로 돌려준다", async (t) => {
  const root = await tempRoot();
  t.after(async () => {
    await chmod(join(root, "closed"), 0o700).catch(() => {});
    await chmod(join(root, "secret.log"), 0o600).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "closed"));
  await writeFile(join(root, "closed", "inner.log"), FAKE);
  await writeFile(join(root, "secret.log"), FAKE);
  await chmod(join(root, "closed"), 0o000);
  await chmod(join(root, "secret.log"), 0o000);
  const result = await filesContaining(root, FAKE);
  assert.deepEqual(result, { found: [], unreadable: ["closed", "secret.log"] });
});

test("B16 실제 보고를 제출함에서 구조로 읽어 덤프 글로 만들면, 따옴표나 역슬래시가 든 지어낸 비밀도 어디에도 남지 않는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const inbox = join(root, "inbox");
  await createInbox(inbox);
  await writeTurn(inbox, 1);
  const secret = `ex"fake\\secret'0123`;
  const accepted = await acceptReport(
    inbox,
    {
      kind: "progress",
      content: `앞 ${secret} 뒤`,
      artifacts: [{ title: secret, content: `"${secret}"`, source: "ex" }],
    },
    () => new Date("2026-11-30T00:00:00Z"),
  );
  assert.equal(accepted.accepted, true);
  const reports = await readReports(inbox);
  assert.ok(reports !== null);
  const turn = { reports: [...reports.values()], answer: `팀원이 옮김: ${secret}` };
  const text = dumpText(turn, [secret]);
  assert.equal(text.includes(secret), false);
  // 이스케이프된 꼴(따옴표와 역슬래시 앞에 역슬래시)로도 남지 않는다.
  assert.equal(text.includes(JSON.stringify(secret).slice(1, -1)), false);
  // 두 번 풀어도 값이 돌아오지 않는다.
  const parsed = JSON.parse(text) as unknown;
  assert.equal(JSON.stringify(parsed).includes(JSON.stringify(secret).slice(1, -1)), false);
  assert.ok(text.includes(REDACTED));
  // 덤프 전의 관측에서는 구조 안의 값을 그대로 찾는다(직렬화한 글에서 찾지 않는다).
  assert.equal(containsDeep(turn.reports, secret), true);
});

test("R05 덤프는 출력과 같은 가림 목록을 쓴다: 덤프 쓰기를 정한 뒤에 출력에서 가린 지어낸 값도 덤프에 남지 않는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  const lines: string[] = [];
  const output = createOutput((text) => lines.push(text));
  output.hide(FAKE);
  const write = dumpWriter(root, output);
  // 데몬의 환경에 넣는 지어낸 값처럼 덤프를 정한 뒤에 가린다.
  const marker = "ghp_aibfake0123456789";
  output.hide(marker);
  await write("s1", { timeline: [`토큰 ${FAKE}`, `표식 ${marker}`], error: { message: marker } });
  const text = await readFile(join(root, "s1.json"), "utf8");
  assert.equal(text.includes(FAKE), false);
  assert.equal(text.includes(marker), false);
  output.line(`표식 ${marker}`);
  assert.equal(lines.join("\n").includes(marker), false);
  assert.deepEqual([...output.hidden()].sort(), [FAKE, marker].sort());
});

test("B16 토큰은 영문자, 숫자와 -._~+/=만 받고, 따옴표, 역슬래시, 공백, 제어 문자가 든 값은 환경 변수든 파일이든 쓰지 않는다", async (t) => {
  const root = await tempRoot();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(tokenShaped(FAKE), true);
  assert.equal(tokenShaped("sk-ant-oat01-AbC_9.~+/="), true);
  for (const bad of [
    `a"b`,
    "a\\b",
    "a b",
    "a\u0000b",
    "a\u001bb",
    "a'b",
    "가나",
    "x".repeat(4097),
  ]) {
    assert.equal(tokenShaped(bad), false, JSON.stringify(bad));
    const fromEnv = await findToken({
      env: { [TOKEN_ENV]: bad },
      file: join(root, "none.env"),
      repoRoot: join(root, "repo"),
      uid: UID,
    });
    assert.equal(fromEnv.found, false, JSON.stringify(bad));
    assert.equal(JSON.stringify(fromEnv).includes(bad), false);
  }
  const file = await tokenFile(root, `${TOKEN_ENV}=ex"bad\\token\n`);
  const fromFile = await findToken({ env: {}, file, repoRoot: join(root, "repo"), uid: UID });
  assert.equal(fromFile.found, false);
  assert.equal(JSON.stringify(fromFile).includes('ex"bad'), false);
});

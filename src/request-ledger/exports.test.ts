// 작업 31(공개 계약 점검)의 완료 조건을 확인한다. 공개 계약의 이름은 스펙 문서에서 읽어, 문서를 고치면 테스트가 따라간다.
// 완료 조건과 테스트의 대응표(tests/coverage.md)가 낡지 않았는지도 여기서 본다.
// 이름, 본문, 식별자, 경로는 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as ledgerModule from "./index.ts";

const { openLedger, LedgerError } = ledgerModule;
type Actor = ledgerModule.Actor;
type Party = ledgerModule.Party;
type Permit = ledgerModule.Permit;

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SPEC_PATH = join(repoRoot, "docs", "spec", "SPEC-request-ledger.md");
const COVERAGE_PATH = join(repoRoot, "tests", "coverage.md");

/** 문서에서 `## 제목` 절 하나의 본문을 돌려준다. 다음 `## ` 절 앞까지다. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  assert.notEqual(start, -1, `"## ${heading}" 절이 없다`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/**
 * 글에 든 마크다운 표 하나의 데이터 행을 칸의 목록으로 돌려준다. 머리 행이 `header`와 같아야 하고, 그 다음 줄은
 * 구분 행이어야 한다. 표는 머리 행부터 빈 줄 앞까지이고, 그 안의 줄은 모두 `|`로 시작하고 끝나며 칸 수가 머리 행과
 * 같아야 한다. 표 밖의 줄에 `|`가 있으면 표에서 떨어져 나간 행일 수 있으므로 실패한다. 읽지 못한 줄을 건너뛰지 않는다.
 */
function strictTable(text: string, header: readonly string[]): string[][] {
  const cellsOf = (line: string): string[] =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
  const lines = text.split("\n");
  // 칸 구분자가 처음 나오는 줄이 머리 행이다. 데이터 행처럼 양끝의 구분자와 칸의 글을 모두 확인한다.
  const start = lines.findIndex((line) => line.includes("|"));
  assert.notEqual(start, -1, `머리 행이 | ${header.join(" | ")} |인 표가 없다`);
  const head = lines[start]?.trim() ?? "";
  assert.ok(
    head.startsWith("|") && head.endsWith("|") && cellsOf(head).join("|") === header.join("|"),
    `머리 행이 | ${header.join(" | ")} |가 아니다: ${head}`,
  );
  const rest = lines.slice(start);
  const blank = rest.findIndex((line) => line.trim() === "");
  const block = blank === -1 ? rest : rest.slice(0, blank);
  for (const [index, line] of lines.entries()) {
    const inBlock = index >= start && index < start + block.length;
    if (!inBlock) {
      assert.ok(!line.includes("|"), `표 밖의 ${index + 1}번째 줄에 칸 구분자가 있다: ${line}`);
    }
  }
  const [, separator, ...data] = block;
  assert.ok(
    separator !== undefined &&
      /^\|(\s*:?-+:?\s*\|)+$/.test(separator.trim()) &&
      cellsOf(separator).length === header.length,
    `머리 행 다음 줄이 구분 행이 아니다: ${separator}`,
  );
  return data.map((line) => {
    const trimmed = line.trim();
    assert.ok(
      trimmed.startsWith("|") && trimmed.endsWith("|"),
      `칸 구분자로 시작하고 끝나지 않는 행: ${line}`,
    );
    const cells = cellsOf(trimmed);
    assert.equal(cells.length, header.length, `칸 수가 머리 행과 다른 행: ${line}`);
    return cells;
  });
}

/**
 * 코드 구간 하나에 적힌 함수 하나의 이름. 구간의 글은 식별자 하나이거나, 식별자 뒤에 괄호의 짝이 맞는 서명 하나가
 * 붙은 것이어야 한다. `openLedger({ path?, clock?, newId? })`는 `openLedger`다. 서명이 닫힌 뒤 같은 구간에 글자가
 * 남으면(`setProgress(), newMethod()`처럼 두 함수를 한 구간에 쓴 것) 실패한다.
 */
function signatureName(code: string, where: string): string {
  const name = /^[A-Za-z_$][\w$]*/.exec(code)?.[0];
  assert.ok(name, `${where}: 코드 구간이 함수 이름으로 시작하지 않는다: ${code}`);
  const rest = code.slice(name.length);
  if (rest.length > 0) {
    assert.ok(rest.startsWith("("), `${where}: 이름 뒤에 서명이 아닌 글자가 있다: ${code}`);
    let depth = 0;
    let end = -1;
    for (const [index, char] of [...rest].entries()) {
      depth += char === "(" ? 1 : char === ")" ? -1 : 0;
      if (depth === 0) {
        end = index;
        break;
      }
    }
    assert.ok(end !== -1, `${where}: 서명의 괄호가 닫히지 않는다: ${code}`);
    assert.equal(
      rest.slice(end + 1),
      "",
      `${where}: 서명이 끝난 뒤 같은 코드 구간에 글자가 남는다: ${code}`,
    );
  }
  return name;
}

/**
 * 스펙 "공개 계약" 표의 함수 이름. 두 칸 모두 읽는다. 첫 칸은 비어 있지 않은 묶음 이름이고, 둘째 칸은 `코드`를
 * 쉼표로 이어 적은 것이어야 한다. 코드 구간 하나가 함수 하나다(signatureName). 둘째 칸을 처음부터 끝까지 이 모양으로
 * 소비하고, 굵은 글씨나 코드 밖의 글자처럼 읽지 못한 토큰이 남으면 실패한다.
 */
function contractNames(spec: string): { group: string; names: string[] }[] {
  const rows = strictTable(section(spec, "공개 계약"), ["묶음", "함수"]);
  return rows.map(([group = "", functions = ""]) => {
    assert.ok(/^[^`*_]+$/.test(group), `묶음 칸을 읽지 못했다: "${group}"`);
    const names: string[] = [];
    let rest = functions;
    while (rest.length > 0) {
      const match = /^`([^`]+)`(?:, (?=`)|$)/.exec(rest);
      assert.ok(match, `"${group}" 묶음의 함수 칸에서 읽지 못한 부분이 있다: ${rest}`);
      names.push(signatureName(match[1] ?? "", `"${group}" 묶음`));
      rest = rest.slice(match[0].length);
    }
    return { group, names };
  });
}

/**
 * 객체에서 부를 수 있는 이름. 열거되지 않는 자기 속성과 기호 속성, `Object.prototype` 앞까지의 프로토타입에 있는
 * 속성까지 모두 모은다. 프로토타입의 `constructor`는 뺀다.
 */
function ownAndInheritedNames(value: object): string[] {
  const names = new Set<string>();
  for (
    let current: object | null = value;
    current !== null && current !== Object.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const key of Reflect.ownKeys(current)) {
      if (current !== value && key === "constructor") {
        continue;
      }
      names.add(typeof key === "symbol" ? key.toString() : key);
    }
  }
  return [...names].sort();
}

test("공개 계약: index.ts가 실행 시점에 내보내는 값은 openLedger와 LedgerError뿐이다", () => {
  // 타입은 실행 시점에 없으므로 모듈의 값에 나오지 않는다.
  assert.deepEqual(Object.keys(ledgerModule).sort(), ["LedgerError", "openLedger"]);
  assert.equal(typeof openLedger, "function");
  const error = new LedgerError("ledger_closed", "확인용");
  assert.ok(error instanceof Error);
  assert.equal(error.code, "ledger_closed");
});

test("공개 계약: 원장 객체의 메서드 이름 집합이 스펙 공개 계약 표의 함수 이름 집합과 같다", (t) => {
  // 표의 모든 행과 칸을 빠짐없이 읽고, 읽지 못한 부분이 있으면 contractNames가 실패한다. 아래 하한은 표를 통째로
  // 찾지 못하는 경우만 막는다. 일부를 놓치는 경우는 하한이 아니라 엄격한 해석이 막는다.
  const groups = contractNames(readFileSync(SPEC_PATH, "utf8"));
  assert.ok(groups.length >= 15, `표의 묶음이 ${groups.length}개만 읽혔다`);
  for (const { group, names } of groups) {
    assert.ok(names.length > 0, `"${group}" 묶음에서 함수 이름을 읽지 못했다`);
  }
  const names = groups.flatMap((group) => group.names);
  assert.ok(names.length >= 53, `표에서 함수 이름이 ${names.length}개만 읽혔다`);
  assert.equal(new Set(names).size, names.length, `표에 같은 이름이 두 번 있다: ${names}`);
  // openLedger는 모듈이 내보내는 함수이고, 나머지가 원장 객체의 메서드다.
  assert.ok(names.includes("openLedger"), "표에서 openLedger를 읽지 못했다");
  const expected = names.filter((name) => name !== "openLedger").sort();

  const ledger = openLedger({ path: ":memory:" });
  t.after(() => ledger.close());
  // 열거되는 자기 속성만 보면 열거되지 않게 붙인 메서드나 프로토타입의 메서드를 놓친다.
  const actual = ownAndInheritedNames(ledger);
  assert.deepEqual(
    {
      missing: expected.filter((name) => !actual.includes(name)),
      extra: actual.filter((name) => !expected.includes(name)),
    },
    { missing: [], extra: [] },
    "표에 있는데 원장 객체에 없거나(missing), 표에 없는데 원장 객체에 있는(extra) 이름",
  );
  for (const name of actual) {
    assert.equal(typeof (ledger as Record<string, unknown>)[name], "function", name);
  }
});

test("공개 계약: 표 해석은 읽지 못한 토큰, 떨어져 나간 행, 셋째 칸, 빈 묶음, 한 코드 구간의 두 함수, 깨진 머리 행을 건너뛰지 않고 실패한다", () => {
  const spec = (rows: string, head = "| 묶음 | 함수 |"): string =>
    `# 스펙\n\n## 공개 계약\n\n설명.\n\n${head}\n|---|---|\n${rows}\n\n## 다음 절\n`;
  assert.deepEqual(
    contractNames(
      spec("| 열기 | `openLedger({ path?, clock?, newId? })`, `close` |\n| 진척 | `setProgress` |"),
    ),
    [
      { group: "열기", names: ["openLedger", "close"] },
      { group: "진척", names: ["setProgress"] },
    ],
  );
  const broken = [
    "| 진척 | `setProgress`, **`newMethod`** |",
    "| 진척 | `setProgress`, newMethod |",
    "| 진척 | `setProgress` `newMethod` |",
    "| 진척 | `setProgress` | `newMethod` |",
    "|  | `newMethod` |",
    "| 진척 | `setProgress` |\n진척 | `newMethod` |",
    "| 진척 | `setProgress` |\n\n| 더 | `newMethod` |",
    "| 진척 | `setProgress(), newMethod()` |",
    "| 진척 | `setProgress() newMethod` |",
    "| 진척 | `setProgress(` |",
  ];
  for (const rows of broken) {
    assert.throws(() => contractNames(spec(rows)), assert.AssertionError, rows);
  }
  for (const head of [
    "| 묶음 | 함수 X",
    "묶음 | 함수 |",
    "| 묶음 | 함수 | 비고 |",
    "| 묶음 | 함수들 |",
  ]) {
    assert.throws(
      () => contractNames(spec("| 진척 | `setProgress` |", head)),
      assert.AssertionError,
      head,
    );
  }
});

const user: Actor = { kind: "user", via: "web" };
const triage: Actor = { kind: "assistant", module: "intake-triage" };
const coordination: Actor = { kind: "assistant", module: "coordination" };
const verifier: Actor = { kind: "assistant", module: "progress-verification" };
const connector: Actor = { kind: "assistant", module: "channel-connectors" };

const requester: Party = {
  kind: "person",
  name: "서하늘",
  source: "slack",
  externalId: "U0EX0001",
};
const receiver: Party = { kind: "team", name: "정산팀" };
const builder: Party = {
  kind: "agent",
  name: "구현 담당",
  source: "teammates",
  externalId: "tm-ex-builder",
};
const checker: Party = {
  kind: "agent",
  name: "점검 담당",
  source: "teammates",
  externalId: "tm-ex-checker",
};
const grant: Permit = {
  permitId: "permit-ex-read",
  version: 1,
  basis: { kind: "grant", id: "g-1" },
};

function at(hhmm: string): string {
  return `2026-06-01T${hhmm}:00Z`;
}

function stored(hhmm: string): string {
  return `2026-06-01T${hhmm}:00.000000Z`;
}

/**
 * 스펙 '요청 하나'의 항목 가운데 아래 테스트의 fixture로 재현하지 않고, 같은 계약을 값으로 직접 확인하는 기존 테스트에
 * 맡기는 것. 항목, 파일, 테스트 이름이다. 그 테스트가 이름을 바꾸거나 없어지면 아래 점검이 실패한다.
 */
const REQUEST_VIEW_ELSEWHERE: readonly (readonly [string, string, string])[] = [
  [
    "다른 요청에서 작업 하나만 옮겨 왔을 때 그 작업을 따라온 배정·지시·보고·확인 내용·작업 방향 변경과 옮기기 전의 변경 이력",
    "src/request-ledger/split.test.ts",
    "S40, S43, S47: 배정과 지시와 보고와 확인 내용과 방향 변경이 있는 작업 하나만 다른 요청으로 옮기거나 나누면, 그것들이 작업을 따라가고 그 변경 이력이 옮겨 간 요청의 조회에 나온다",
  ],
  [
    "한 조회가 한 시점의 값과 변경 이력을 돌려준다",
    "src/request-ledger/get-request.test.ts",
    "요청 조회 한 번은 한 시점의 값과 변경 이력을 돌려준다. 조회하는 사이에 다른 연결이 커밋해도 섞이지 않는다",
  ],
  [
    "대상을 적은 승인의 거절 답",
    "src/request-ledger/open-item-target.test.ts",
    "S46: 대상을 적은 승인의 답은 승인이나 거절로만 받고, 글 없이 거절해도 요청 조회와 그 답을 근거로 단 변경 이력에 거절로 나온다",
  ],
  [
    "사용자가 표시한 완료와 기록에서 확인한 완료의 구분",
    "src/request-ledger/task.test.ts",
    "S5: 사용자는 근거 없이 완료로 표시할 수 있고, 조회 결과에서 두 완료가 구분된다",
  ],
  [
    "근거로 단 판본이 판단할 때 본 내용으로 나옴",
    "src/request-ledger/task.test.ts",
    "S10: 완료 근거로 단 판본은 원본의 새 판본이 들어와도 바뀌지 않고, 판단할 때 본 내용으로 나온다",
  ],
];

test("공개 계약: '요청 하나' 가운데 다른 테스트에 맡긴 항목의 테스트가 그 이름으로 있다", () => {
  for (const [what, file, name] of REQUEST_VIEW_ELSEWHERE) {
    assert.ok(testNames(file).includes(name), `${what}: ${file}에 "${name}"이 없다`);
  }
});

test("공개 계약: 요청 조회가 스펙의 '요청 하나'에 적힌 것을 모두 값과 함께 돌려준다", (t) => {
  let now = new Date(at("08:00"));
  let count = 0;
  const ledger = openLedger({
    path: ":memory:",
    clock: () => now,
    newId: () => {
      count += 1;
      return `ex-${count}`;
    },
  });
  t.after(() => ledger.close());
  const setClock = (hhmm: string): void => {
    now = new Date(at(hhmm));
  };
  /** 바로 앞 쓰기의 쓰기 순번. 조회에 나오는 순번이 어느 쓰기의 것인지 이 값과 비교한다. */
  const lastSeq = (): number => {
    const last = ledger.changesSince(0).at(-1);
    assert.ok(last, "변경 이력이 없다");
    return last.writeSeq;
  };

  // 기록과 판본. 접수 원본은 판본이 둘이고, 끊을 기록과 연결하지 않을 기록이 따로 있다.
  const intake = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0EX/100",
    originalAt: at("07:50"),
    body: "6월 정산 자료가 두 번 반영됐습니다. 확인 부탁드립니다.",
    url: "https://slack.example.test/archives/C0EX/p100",
    author: requester,
  });
  setClock("08:05");
  const edited = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0EX/100",
    originalAt: at("08:02"),
    body: "6월 정산 자료가 두 번 반영됐습니다. 지점 셋에서요.",
    url: "https://slack.example.test/archives/C0EX/p100",
    author: requester,
  });
  const stray = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0EX/200",
    originalAt: at("07:55"),
    body: "다른 지점의 휴가 신청입니다.",
  });
  const outside = ledger.addRevision(connector, {
    source: "jira",
    sourceId: "EX-9",
    originalAt: at("08:03"),
    body: "정산 배치 재실행 기록",
    url: "https://jira.example.test/browse/EX-9",
  });

  // 요청 A. 제목, 요청자, 기한은 사용자가 정했고, 약속한 결과, 긴급도, 중요도는 비서가 정했다.
  setClock("08:10");
  const a = ledger.createRequest(user, {
    stated: { title: "6월 정산 중복 반영", requester, due: at("17:00") },
    decided: {
      promise: { work: "중복 반영을 바로잡고 정산팀에 넘긴다", notify: [requester] },
      urgency: "high",
      importance: "medium",
    },
    intake: [intake.recordId],
  }).id;
  const seqA = lastSeq();
  const strayLink = ledger.linkRecord(triage, {
    recordId: stray.recordId,
    requestId: a,
    role: "progress",
  }).id;
  const fix = ledger.addTask(triage, { requestId: a, work: "중복 반영 되돌리기" }).id;
  const seqFixAdded = lastSeq();
  const review = ledger.addTask(triage, { requestId: a, work: "지점별 금액 대조" }).id;
  const seqReviewAdded = lastSeq();
  const parked = ledger.addTask(triage, {
    requestId: a,
    work: "지점 안내",
    assignee: requester,
  }).id;
  const seqParkedAdded = lastSeq();
  const spun = ledger.addTask(triage, { requestId: a, work: "다른 달 점검" }).id;

  // 요청 B를 맡긴 뒤 사용자가 A에 합치고, B의 맡긴 범위를 거둔다. C는 사용자가 A에서 나눈다.
  const b = ledger.createRequest(triage, { decided: { title: "정산 중복 확인" } }).id;
  const seqB = lastSeq();
  const merged = ledger.addTask(triage, { requestId: b, work: "B의 지점 확인" }).id;
  const seqMergedAdded = lastSeq();
  const scopeB = ledger.setDelegation(user, {
    requestId: b,
    content: "B의 지점 확인을 맡긴다",
    whole: false,
    taskIds: [merged],
  }).id;
  setClock("08:20");
  const c = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [spun],
    stated: { title: "다른 달 정산 점검" },
  }).id;
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  ledger.clearDelegation(user, { delegationId: scopeB });
  ledger.unlinkRecord(user, { linkId: strayLink, reason: "다른 건이다" });

  // A를 맡기고, 방향 변경과 보류, 준비 자료, 진척을 남긴다.
  setClock("08:30");
  const scopeA = ledger.setDelegation(user, {
    requestId: a,
    content: "되돌리기와 대조를 맡긴다",
    whole: false,
    taskIds: [fix, review],
  }).id;
  const seqScopeA = lastSeq();
  const direction = ledger.addDirection(user, {
    requestId: a,
    content: "지점 안내는 금요일 뒤에",
  }).id;
  const seqDirection = lastSeq();
  const hold = ledger.placeHold(user, {
    requestId: a,
    taskId: parked,
    resumeCondition: "지점장 회의가 끝나면",
  }).id;
  const material = ledger.attachMaterial(triage, {
    requestId: a,
    title: "지점별 반영 내역",
    content: "지점 셋, 각각 두 번",
    source: "정산 시스템",
  }).id;
  ledger.setProgress(coordination, { requestId: a, progress: "되돌리기 진행 중" });

  const delegationSeq = () =>
    ledger.getRequest(a).delegations.find((scope) => scope.id === scopeA)?.contentSeq ?? 0;
  const assignmentInput = (taskId: string, teammate: Party, succeeds?: string) => ({
    taskId,
    teammate,
    work: "맡긴 일",
    expected: "결과와 근거",
    permits: [grant],
    scope: { tools: ["read"] },
    execution: { model: "fixture-model", effort: "high" },
    workspace: "/work/ex",
    delegationId: scopeA,
    delegationContentSeq: delegationSeq(),
    ...(succeeds === undefined ? {} : { succeeds }),
    instruction: { content: "시작해 주세요", directions: succeeds ? [] : [direction] },
  });

  // 되돌리기: 배정을 중단하고(전하지 못한 지시 하나), 같은 팀원과 범위로 이어받아 결과 보고로 완료한다.
  setClock("09:00");
  const firstAssigned = ledger.assignTask(coordination, assignmentInput(fix, builder));
  const first = firstAssigned.id;
  const seqFirst = lastSeq();
  const unsent = ledger.addInstruction(coordination, {
    assignmentId: first,
    kind: "status_check",
    content: "어디까지 됐나요?",
    cause: "ex-status-1",
  }).id;
  const seqUnsent = lastSeq();
  ledger.requestStop(coordination, {
    assignmentId: first,
    kind: "stop",
    reasons: ["session_failed"],
    note: "세션이 멈췄다",
  });
  const seqStopFirst = lastSeq();
  ledger.stopAssignment(coordination, { assignmentId: first, undelivered: [unsent] });
  const seqFirstStopped = lastSeq();
  setClock("09:10");
  const resumedAssigned = ledger.assignTask(coordination, assignmentInput(fix, builder, first));
  const resumed = resumedAssigned.id;
  const seqResumed = lastSeq();
  setClock("09:30");
  const result = ledger.addReport(coordination, {
    id: "rep-ex-1",
    assignmentId: resumed,
    kind: "result",
    content: "되돌렸습니다",
    artifacts: [
      { title: "되돌린 내역", content: "지점 셋의 두 번째 반영 취소", source: "정산 시스템" },
    ],
  });
  const seqResult = lastSeq();
  const artifact = { kind: "artifact", artifactId: result.artifactIds[0] ?? "" } as const;
  const fixCheck = ledger.recordCheck(verifier, {
    taskId: fix,
    verdict: "met",
    evidence: [artifact],
    resultReportId: result.id,
  }).id;
  const seqFixCheck = lastSeq();
  ledger.completeTask(verifier, { taskId: fix, evidence: [artifact] });
  const seqFixDone = lastSeq();

  // 대조: 질문 보고와 부족 판정, 승인과 질문, 거둔 질문. 배정을 중단하고 이어받지 않아 답 하나가 전달되지 않는다.
  setClock("10:00");
  const secondAssigned = ledger.assignTask(coordination, assignmentInput(review, checker));
  const second = secondAssigned.id;
  const seqSecond = lastSeq();
  const asked = ledger.addReport(coordination, {
    id: "rep-ex-2",
    assignmentId: second,
    kind: "question",
    content: "운영 정산표를 봐도 될까요?",
  }).id;
  const reviewCheck = ledger.recordCheck(verifier, {
    taskId: review,
    verdict: "unmet",
    shortfall: "지점 하나가 빠졌다",
    evidence: [{ kind: "revision", revisionId: edited.revisionId }],
  }).id;
  const seqReviewCheck = lastSeq();
  const approval = ledger.raiseOpenItem(coordination, {
    requestId: a,
    taskId: review,
    kind: "approval",
    content: "점검 담당에게 운영 정산표 조회를 허용할까요?",
    reportId: asked,
    teammate: checker,
    permits: [{ permitId: "permit-ex-ledger", version: 2 }],
    cause: "ex-approval-1",
  }).id;
  const seqApprovalRaised = lastSeq();
  setClock("10:10");
  ledger.resolveOpenItem(user, { openItemId: approval, answerKind: "approve" });
  const seqApproved = lastSeq();
  const question = ledger.raiseOpenItem(coordination, {
    requestId: a,
    taskId: review,
    kind: "question",
    content: "빠진 지점은 이번에 넣을까요?",
    assignmentId: second,
    checkId: reviewCheck,
    teammate: checker,
    permits: [{ permitId: "permit-ex-ledger", version: 2 }],
  }).id;
  const seqQuestionRaised = lastSeq();
  ledger.resolveOpenItem(user, { openItemId: question, answer: "이번에 넣어 주세요" });
  const seqAnswered = lastSeq();
  const voided = ledger.raiseOpenItem(coordination, {
    requestId: a,
    kind: "question",
    content: "정산팀 담당자는 누구인가요?",
  }).id;
  const seqVoidedRaised = lastSeq();
  ledger.voidOpenItem(coordination, { openItemId: voided, reason: "명부에서 찾았다" });
  const seqVoided = lastSeq();
  ledger.requestStop(coordination, {
    assignmentId: second,
    kind: "stop",
    reasons: ["interrupted"],
  });
  ledger.stopAssignment(coordination, { assignmentId: second });

  // 약속한 일은 연결하지 않은 기록의 판본을 보고 확인됨으로 판정한다. 다음 작업 판단을 남긴다.
  setClock("10:30");
  const promiseCheck = ledger.recordCheck(verifier, {
    requestId: a,
    verdict: "met",
    evidence: [{ kind: "revision", revisionId: outside.revisionId }],
  }).id;
  const seqPromiseCheck = lastSeq();
  // 판단 기준은 요청의 작업·맡긴 범위·약속한 결과가 바뀐 순번과 약속한 일에 대한 가장 나중 확인 내용의 순번 가운데
  // 가장 큰 값이다. 지금은 바로 앞의 약속한 일에 대한 확인 내용이다.
  assert.equal(ledger.getRequest(a).planBasisSeq, seqPromiseCheck);
  const planned = ledger.recordPlan(coordination, {
    requestId: a,
    basisSeq: seqPromiseCheck,
    answers: [question],
    cause: "ex-plan-1",
    tasks: [{ work: "빠진 지점 다시 대조" }],
    question: { content: "빠진 지점에 따로 안내할까요?" },
  });
  const plan = planned.id;
  const seqPlan = lastSeq();
  // 판단이 만든 작업과 질문의 식별자는 쓰기가 돌려준 묶음에서 받는다. 요청 조회의 행과 판단의 결과를 이 값과 비교한다.
  assert.deepEqual([planned.bundle.tasks.length, planned.bundle.openItems.length], [1, 1]);
  const [plannedTask = "", planQuestion = ""] = [
    planned.bundle.tasks[0],
    planned.bundle.openItems[0],
  ];

  // 사용자가 정산팀에 넘기기로 정한다. 끝나지 않은 맡긴 작업의 진행 중인 배정은 이어 갈 수 없게 된다.
  setClock("11:00");
  const ending = ledger.setEnding(user, {
    requestId: a,
    endingReason: "transferred",
    transferee: receiver,
  }).id;
  const view = ledger.getRequest(a);

  // 값마다 정한 주체와 사용자 지정, 걸린 시각.
  assert.deepEqual(view.title, {
    value: "6월 정산 중복 반영",
    setBy: "user",
    userSet: true,
    userSetAt: stored("08:10"),
  });
  assert.deepEqual(view.requester, {
    value: requester,
    setBy: "user",
    userSet: true,
    userSetAt: stored("08:10"),
  });
  assert.deepEqual(view.urgency, {
    value: "high",
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  assert.deepEqual(view.due, {
    value: stored("17:00"),
    setBy: "user",
    userSet: true,
    userSetAt: stored("08:10"),
  });
  assert.deepEqual(view.importance, {
    value: "medium",
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  // 약속한 결과도 값처럼 정한 주체와 사용자 지정이 나온다.
  assert.deepEqual(view.promise, {
    value: { work: "중복 반영을 바로잡고 정산팀에 넘긴다", notify: [requester] },
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  // 작업. 작업마다 사용자가 옮긴 작업인지, 맡긴 작업인지와 따르는 맡긴 범위, 순번.
  const taskRow = (id: string) => view.tasks.find((task) => task.id === id);
  assert.deepEqual(
    view.tasks.map((task) => [
      task.id,
      task.work,
      task.userPlaced,
      task.delegationId,
      task.workSeq,
      task.lastFinishedSeq,
    ]),
    [
      [fix, "중복 반영 되돌리기", false, scopeA, seqFixAdded, seqFixDone],
      [review, "지점별 금액 대조", false, scopeA, seqReviewAdded, null],
      [parked, "지점 안내", false, null, seqParkedAdded, null],
      [merged, "B의 지점 확인", true, null, seqMergedAdded, null],
      [plannedTask, "빠진 지점 다시 대조", false, null, seqPlan, null],
    ],
  );
  // 완료의 확인이 근거로 채웠는지 사용자가 확인했는지 구분되고, 근거가 종류와 함께 나온다.
  assert.equal(taskRow(fix)?.completion?.confirmed, "from_record");
  assert.deepEqual(
    taskRow(fix)?.completion?.evidence.map((evidence) =>
      evidence.kind === "artifact" ? [evidence.kind, evidence.artifact.content] : [evidence.kind],
    ),
    [["artifact", "지점 셋의 두 번째 반영 취소"]],
  );

  // 연결된 기록과 역할, 기록마다 판본들(본문, 원본 시각, 읽어 온 시각). 끊은 기록은 연결에서 빠진다.
  assert.deepEqual(
    view.links.map((link) => [link.recordId, link.role]),
    [[intake.recordId, "intake"]],
  );
  assert.deepEqual(
    view.records.map((record) => [
      record.id,
      record.revisions.map((revision) => [revision.body, revision.originalAt, revision.fetchedAt]),
    ]),
    [
      [
        intake.recordId,
        [
          [
            "6월 정산 자료가 두 번 반영됐습니다. 확인 부탁드립니다.",
            stored("07:50"),
            stored("08:00"),
          ],
          ["6월 정산 자료가 두 번 반영됐습니다. 지점 셋에서요.", stored("08:02"), stored("08:05")],
        ],
      ],
    ],
  );
  // 준비 자료.
  assert.deepEqual(
    view.materials.map((item) => [item.id, item.title, item.content, item.source, item.checkedAt]),
    [[material, "지점별 반영 내역", "지점 셋, 각각 두 번", "정산 시스템", stored("08:30")]],
  );
  // 걸려 있는 보류(식별자, 대상, 재개 조건, 건 시각).
  assert.deepEqual(
    view.holds.map((item) => [item.id, item.taskId, item.resumeCondition, item.placedAt]),
    [[hold, parked, "지점장 회의가 끝나면", stored("08:30")]],
  );
  // 요청의 상태, 끝내기로 한 사유(식별자, 사유, 넘겨받는 쪽, 정한 시각, 채운 확인과 남은 확인). 열린 요청이라 닫힘은 없다.
  assert.equal(view.state, "in_progress");
  assert.deepEqual(
    [
      view.ending?.id,
      view.ending?.reason,
      view.ending?.transferee,
      view.ending?.decidedAt,
      view.ending?.filled.map((item) => [item.confirmation, item.filledBy]),
      view.ending?.remaining.map((item) => item.confirmation),
    ],
    [
      ending,
      "transferred",
      receiver,
      stored("11:00"),
      [["user_decided", "user"]],
      ["decision_delivered", "handover_accepted"],
    ],
  );
  assert.equal(view.closure, null);
  // 합쳐 들어온 요청들, 사용자가 합친 요청인지, 사용자가 나눈 상대 요청들, 사용자가 끊은 기록들.
  assert.deepEqual(
    [view.mergedFrom, view.userMerged, view.userSplitFrom, view.severedRecordIds],
    [[b], true, [c], [stray.recordId]],
  );
  // 맡긴 범위, 진척, 방향 변경, 전달하지 않은 답.
  assert.deepEqual(
    [
      view.delegation?.id,
      view.delegation?.content,
      view.delegation?.whole,
      view.delegation?.createdSeq,
      view.delegation?.contentSeq,
    ],
    [scopeA, "되돌리기와 대조를 맡긴다", false, seqScopeA, seqScopeA],
  );
  assert.equal(view.progress, "되돌리기 진행 중");
  assert.deepEqual(
    view.directions.map((item) => [
      item.id,
      item.content,
      item.via,
      item.createdAt,
      item.createdSeq,
    ]),
    [[direction, "지점 안내는 금요일 뒤에", "web", stored("08:30"), seqDirection]],
  );
  assert.deepEqual(view.undeliveredAnswers, [question]);
  // 그 요청의 작업이 따르는 맡긴 범위들(식별자와 내용, 거뒀는지). 합쳐 온 B의 것은 거둔 채로 나온다.
  assert.deepEqual(
    view.delegations.map((scope) => [scope.id, scope.content, scope.cleared]),
    [
      [scopeB, "B의 지점 확인을 맡긴다", true],
      [scopeA, "되돌리기와 대조를 맡긴다", false],
    ],
  );

  // 배정(팀원, 할 일, 기대한 결과, 넘긴 허용 항목과 근거, 권한 범위, 실행 설정, 작업 폴더, 배정할 때의 맡긴 범위와
  // 그 내용의 순번, 상태, 이어받은 배정, 이어 갈 수 없는 사유, 멈추는 사유).
  const assignment = (id: string) => view.assignments.find((item) => item.id === id);
  assert.deepEqual(
    view.assignments.map((item) => [item.id, item.teammate, item.status, item.succeeds]),
    [
      [first, builder, "stopped", null],
      [resumed, builder, "active", first],
      [second, checker, "stopped", null],
    ],
  );
  const resumedView = assignment(resumed);
  assert.deepEqual(
    [
      resumedView?.work,
      resumedView?.expected,
      resumedView?.permits,
      resumedView?.scope,
      resumedView?.execution,
      resumedView?.workspace,
      resumedView?.delegationId,
      resumedView?.delegationContentSeq,
      resumedView?.createdSeq,
      resumedView?.succeeded,
    ],
    [
      "맡긴 일",
      "결과와 근거",
      [grant],
      { tools: ["read"] },
      { model: "fixture-model", effort: "high" },
      "/work/ex",
      scopeA,
      seqScopeA,
      seqResumed,
      { id: first, teammate: builder, scope: { tools: ["read"] } },
    ],
  );
  assert.deepEqual(resumedView?.unresumable, ["task_finished"]);
  const stoppedView = assignment(first);
  assert.deepEqual(
    [
      stoppedView?.stopRequest?.kind,
      stoppedView?.stopRequest?.reasons,
      stoppedView?.stopRequest?.note,
      stoppedView?.stopRequest?.requestedSeq,
      stoppedView?.createdSeq,
      stoppedView?.closedSeq,
    ],
    ["stop", ["session_failed"], "세션이 멈췄다", seqStopFirst, seqFirst, seqFirstStopped],
  );
  // 그 배정의 지시·보고·보고 근거, 지시마다 원인과 전하지 못한 것인지.
  assert.deepEqual(
    stoppedView?.instructions.map((item) => [item.kind, item.cause, item.undelivered]),
    [
      ["first", null, false],
      ["status_check", "ex-status-1", true],
    ],
  );
  assert.deepEqual(stoppedView?.instructions[0]?.refs, [
    { kind: "direction", directionId: direction },
  ]);
  // 지시마다 남긴 순번. 처음 지시는 배정을 만든 쓰기에서 남는다.
  assert.deepEqual(
    view.assignments.map((item) => [
      item.id,
      item.instructions.map((one) => [one.id, one.kind, one.createdSeq]),
    ]),
    [
      [
        first,
        [
          [firstAssigned.instructionId, "first", seqFirst],
          [unsent, "status_check", seqUnsent],
        ],
      ],
      [resumed, [[resumedAssigned.instructionId, "first", seqResumed]]],
      [second, [[secondAssigned.instructionId, "first", seqSecond]]],
    ],
  );
  assert.deepEqual(
    resumedView?.reports.map((item) => [
      item.id,
      item.kind,
      item.content,
      item.artifacts.map((one) => [one.title, one.content, one.source]),
    ]),
    [
      [
        "rep-ex-1",
        "result",
        "되돌렸습니다",
        [["되돌린 내역", "지점 셋의 두 번째 반영 취소", "정산 시스템"]],
      ],
    ],
  );
  assert.equal(resumedView?.reports[0]?.receivedSeq, seqResult);

  // 작업과 약속한 일에 대한 확인 내용과 대상으로 삼은 결과 보고.
  // 본 근거는 종류와 대상, 판단할 때 본 내용까지 비교한다.
  assert.deepEqual(
    view.checks.map((item) => [
      item.id,
      item.taskId,
      item.verdict,
      item.shortfall,
      item.resultReportId,
      item.evidence.map((evidence) =>
        evidence.kind === "artifact"
          ? [
              evidence.kind,
              evidence.artifact.reportId,
              evidence.artifact.id,
              evidence.artifact.content,
            ]
          : evidence.kind === "revision"
            ? [evidence.kind, evidence.revision.id, evidence.revision.body]
            : [evidence.kind],
      ),
      item.createdSeq,
    ]),
    [
      [
        fixCheck,
        fix,
        "met",
        null,
        result.id,
        [["artifact", result.id, artifact.artifactId, "지점 셋의 두 번째 반영 취소"]],
        seqFixCheck,
      ],
      [
        reviewCheck,
        review,
        "unmet",
        "지점 하나가 빠졌다",
        null,
        [["revision", edited.revisionId, "6월 정산 자료가 두 번 반영됐습니다. 지점 셋에서요."]],
        seqReviewCheck,
      ],
      [
        promiseCheck,
        null,
        "met",
        null,
        null,
        [["revision", outside.revisionId, "정산 배치 재실행 기록"]],
        seqPromiseCheck,
      ],
    ],
  );

  // 확인할 사항: 남긴 모듈, 원인, 가리키는 보고나 배정과 확인 내용, 승인의 대상과 답이 승인인지 거절인지,
  // 질문에 적은 팀원과 허용 항목, 거둔 시각과 사유, 순번.
  assert.deepEqual(
    view.openItems.map((item) => [
      item.id,
      item.kind,
      item.state,
      item.raisedBy,
      item.cause,
      item.reportId,
      item.assignmentId,
      item.checkId,
      item.teammate,
      item.permits,
      item.answerKind,
      item.answer,
      item.voidedAt,
      item.voidedReason,
    ]),
    [
      [
        approval,
        "approval",
        "answered",
        "coordination",
        "ex-approval-1",
        asked,
        null,
        null,
        checker,
        [{ permitId: "permit-ex-ledger", version: 2 }],
        "approve",
        null,
        null,
        null,
      ],
      [
        question,
        "question",
        "answered",
        "coordination",
        null,
        null,
        second,
        reviewCheck,
        checker,
        [{ permitId: "permit-ex-ledger", version: 2 }],
        null,
        "이번에 넣어 주세요",
        null,
        null,
      ],
      [
        voided,
        "question",
        "voided",
        "coordination",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        stored("10:10"),
        "명부에서 찾았다",
      ],
      // 다음 작업 판단의 결과로 남긴 질문. 판단의 원인을 함께 갖는다.
      [
        planQuestion,
        "question",
        "unresolved",
        "coordination",
        "ex-plan-1",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ],
    ],
  );
  // 확인할 사항을 남긴 순번, 답한 순번, 거둔 순번.
  assert.deepEqual(
    view.openItems.map((item) => [item.id, item.raisedSeq, item.resolvedSeq, item.voidedSeq]),
    [
      [approval, seqApprovalRaised, seqApproved, null],
      [question, seqQuestionRaised, seqAnswered, null],
      [voided, seqVoidedRaised, null, seqVoided],
      [planQuestion, seqPlan, null, null],
    ],
  );
  // 판단의 결과로 남긴 질문은 판단에 적은 내용 그대로다.
  assert.equal(
    view.openItems.find((item) => item.id === planQuestion)?.content,
    "빠진 지점에 따로 안내할까요?",
  );

  // 다음 작업 판단의 기록. 판단한 기준 순번, 넘긴 답, 더한 작업과 남긴 질문인 결과, 원인, 남긴 순번.
  assert.deepEqual(
    view.plans.map((item) => [
      item.id,
      item.requestId,
      item.basisSeq,
      item.answers,
      item.outcome,
      item.cause,
      item.createdAt,
      item.createdSeq,
    ]),
    [
      [
        plan,
        a,
        seqPromiseCheck,
        [question],
        { tasks: [plannedTask], openItemId: planQuestion },
        "ex-plan-1",
        stored("10:30"),
        seqPlan,
      ],
    ],
  );
  // 요청의 순번들. 작업은 판단으로 더한 작업, 맡긴 범위는 A의 범위, 약속한 결과는 등록이 마지막으로 바꿨다.
  // 지금의 판단 기준은 그 가운데 가장 큰 판단의 쓰기 순번이다.
  assert.deepEqual(
    [view.tasksSeq, view.delegationSeq, view.promiseSeq, view.promiseWorkSeq, view.planBasisSeq],
    [seqPlan, seqScopeA, seqA, seqA, seqPlan],
  );

  // 변경 이력. 대상마다 그 대상을 만들거나 바꾼 쓰기와 쓰기 순번, 쓸 때 속했던 요청이 나온다. 합쳐 온 B의 이력도 나온다.
  const historyOf = (kind: string, id: string) =>
    view.changes
      .filter((change) => change.target.kind === kind && change.target.id === id)
      .map((change) => [change.action, change.writeSeq, change.requestId]);
  assert.deepEqual(historyOf("request", b)[0], ["createRequest", seqB, b]);
  assert.deepEqual(historyOf("task", merged)[0], ["addTask", seqMergedAdded, b]);
  assert.deepEqual(historyOf("direction", direction), [["addDirection", seqDirection, a]]);
  assert.deepEqual(historyOf("assignment", first)[0], ["assignTask", seqFirst, a]);
  assert.deepEqual(historyOf("instruction", unsent)[0], ["addInstruction", seqUnsent, a]);
  assert.deepEqual(historyOf("report", result.id), [["addReport", seqResult, a]]);
  assert.deepEqual(historyOf("check", fixCheck), [["recordCheck", seqFixCheck, a]]);
  assert.deepEqual(historyOf("plan", plan), [["recordPlan", seqPlan, a]]);
  // 요청에 연결하지 않은 기록의 판본을 근거로 달았어도 그 판본의 내용이 함께 나온다.
  assert.deepEqual(
    view.evidenceRevisions
      .filter((revision) => revision.recordId === outside.recordId)
      .map((revision) => [revision.source, revision.sourceId, revision.body]),
    [["jira", "EX-9", "정산 배치 재실행 기록"]],
  );
  assert.ok(view.records.every((record) => record.id !== outside.recordId));

  // 닫으면 닫힌 이유와 채워진 확인이 나오고, 확인마다 근거로 채웠는지 사용자가 확인했는지 구분된다.
  setClock("12:00");
  ledger.confirmClosure(user, {
    requestId: a,
    endingId: ending,
    confirmation: "decision_delivered",
    evidence: [{ kind: "revision", revisionId: edited.revisionId }],
  });
  ledger.confirmClosure(user, {
    requestId: a,
    endingId: ending,
    confirmation: "handover_accepted",
    evidence: [{ kind: "user_confirmation" }],
  });
  const closed = ledger.getRequest(a);
  assert.deepEqual(
    [
      closed.state,
      closed.ending,
      closed.closure?.reason,
      closed.closure?.closedAt,
      closed.closure?.transferee,
      closed.closure?.confirmations.map((item) => [
        item.confirmation,
        item.filledBy,
        item.evidence.map((evidence) =>
          evidence.kind === "revision" ? evidence.revision.id : evidence.kind,
        ),
      ]),
    ],
    [
      "done",
      null,
      "transferred",
      stored("12:00"),
      receiver,
      [
        ["user_decided", "user", ["user_confirmation"]],
        ["decision_delivered", "evidence", [edited.revisionId]],
        ["handover_accepted", "user", ["user_confirmation"]],
      ],
    ],
  );
});

/** 저장소의 테스트 파일. `node_modules`와 숨은 폴더는 뺀다. */
function testFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.name.endsWith(".test.ts")) {
        found.push(relative(repoRoot, path));
      }
    }
  };
  walk(join(repoRoot, "src"));
  walk(join(repoRoot, "tests"));
  return found.sort();
}

/** 정규식 리터럴이 올 수 있는 자리인지. 바로 앞의 의미 있는 글자나 낱말로 가린다. */
const REGEX_AFTER_WORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "delete",
  "void",
  "throw",
  "new",
  "yield",
  "await",
]);

/**
 * 소스에서 주석과 문자열·템플릿·정규식 리터럴의 내용을 공백으로 지운 글. 길이와 줄바꿈은 원래대로여서 같은 위치로
 * 원래 소스를 읽을 수 있다. 템플릿의 `${ }` 안은 코드로 남긴다. 테스트 선언의 꼴을 볼 때 주석이나 문자열에 든
 * `test(` 같은 글을 호출로 보지 않으려고 쓴다.
 */
function codeOnly(source: string): string {
  const chars = source.split("");
  const n = chars.length;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < n; k += 1) {
      if (chars[k] !== "\n") {
        chars[k] = " ";
      }
    }
  };
  const templates: number[] = [];
  let braces = 0;
  let last = -1;
  /** 템플릿 내용을 지우고, 닫는 백틱 다음이나 `${` 다음 위치를 돌려준다. */
  const template = (from: number): number => {
    let j = from;
    while (j < n) {
      if (source[j] === "\\") {
        j += 2;
      } else if (source[j] === "`") {
        blank(from, j);
        return j + 1;
      } else if (source[j] === "$" && source[j + 1] === "{") {
        blank(from, j);
        templates.push(braces);
        braces += 1;
        return j + 2;
      } else {
        j += 1;
      }
    }
    blank(from, n);
    return n;
  };
  const regexAllowed = (): boolean => {
    if (last === -1) {
      return true;
    }
    const before = source[last] ?? "";
    if (/[\w$]/.test(before)) {
      const word = /[\w$]+$/.exec(source.slice(0, last + 1))?.[0] ?? "";
      return REGEX_AFTER_WORDS.has(word);
    }
    return !/[)\]]/.test(before);
  };
  let i = 0;
  while (i < n) {
    const c = source[i] ?? "";
    const d = source[i + 1] ?? "";
    if (c === "/" && d === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && d === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") {
        j += source[j] === "\\" ? 2 : 1;
      }
      blank(i + 1, j);
      last = j;
      i = j + 1;
    } else if (c === "`") {
      i = template(i + 1);
      last = i - 1;
    } else if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && source[j] !== "\n") {
        const r = source[j];
        if (r === "\\") {
          j += 2;
          continue;
        }
        if (r === "/" && !inClass) {
          break;
        }
        inClass = r === "[" ? true : r === "]" ? false : inClass;
        j += 1;
      }
      blank(i + 1, j);
      last = j;
      i = j + 1;
    } else {
      if (c === "{") {
        braces += 1;
      } else if (c === "}") {
        braces -= 1;
        if (templates.length > 0 && templates.at(-1) === braces) {
          templates.pop();
          i = template(i + 1);
          last = i - 1;
          continue;
        }
      }
      if (!/\s/.test(c)) {
        last = i;
      }
      i += 1;
    }
  }
  return chars.join("");
}

/** 테스트 문맥 인자(`t`)를 받아 쓰는 테스트 도우미 파일. 테스트 파일은 아니지만 문맥 인자가 흘러가므로 같은 규칙으로 본다. */
const SUPPORT_FILE = "src/request-ledger/test-support.ts";

/** `node:test`를 가져오는 줄로 받는 꼴. 다른 이름으로 받거나 다른 것을 가져오는 줄은 실패한다. */
const NODE_TEST_IMPORTS: ReadonlySet<string> = new Set([
  'import { test } from "node:test";',
  'import { type TestContext, test } from "node:test";',
  'import type { TestContext } from "node:test";',
]);

/**
 * 문맥 인자에서 부를 수 있는 멤버. 지금 저장소가 쓰는 것만 받는다. 하위 테스트(`t.test`), 건너뛰기(`t.skip`·`t.todo`),
 * 골라 돌리기(`t.runOnly`)를 포함해 그 밖의 멤버는 실패한다.
 */
const CONTEXT_MEMBERS = ["t.after(", "t.diagnostic(", "t.mock.method("];

/**
 * 테스트 파일에 든 테스트의 이름. 받는 꼴을 정하고 그 밖은 모두 실패한다. 받는 꼴은 declaredTests에 적었다.
 * 문맥 인자를 받는 도우미는 SUPPORT_FILE의 것과 그 테스트 파일에 선언한 것이다.
 */
function testNames(file: string): string[] {
  const supportHelpers = new Set<string>();
  declaredTests(readFileSync(join(repoRoot, SUPPORT_FILE), "utf8"), SUPPORT_FILE, supportHelpers);
  return declaredTests(readFileSync(join(repoRoot, file), "utf8"), file, supportHelpers);
}

/**
 * testNames의 본체. 소스와 오류에 적을 파일 이름을 받아 테스트의 이름을 돌려준다. 이 파일에 선언한, 문맥 인자를 받는 도우미의
 * 이름은 `helpers`에 더한다. 주석과 문자열 밖의 코드에서 받는 꼴은 다음뿐이다.
 *
 * - 테스트 선언: 줄 맨 앞의 `test(`, 이스케이프나 치환 없는 문자열 이름, 선택적인 옵션 객체, 본문 함수의 순서다.
 *   옵션 객체는 `{ timeout: <식별자나 숫자> }` 한 가지 꼴이다(끝의 쉼표와 줄바꿈은 받는다). 펼치기, 변수로 넘긴 옵션,
 *   다른 키, 따옴표로 감싼 키, 키가 둘 이상인 객체는 실패한다. 본문 함수는 `() =>`, `async () =>`, `(t) =>`,
 *   `async (t) =>` 넷이다.
 * - `node:test`: NODE_TEST_IMPORTS의 줄로만 가져온다. `test`·`TestContext` 식별자는 그 줄과, `test`는 위 선언에,
 *   `TestContext`는 `function 이름(t: TestContext` 꼴의 도우미 매개변수에만 나온다. 객체의 키 `test:`는 식별자가 아니어서 받는다.
 * - 문맥 인자 `t`: 본문 함수와 도우미의 매개변수 자리, CONTEXT_MEMBERS의 호출, 도우미에 첫 인자로 넘기는 `도우미(t`에만 나온다.
 *
 * 그 밖의 꼴은 이름을 놓치거나, 표에 없는 하위 테스트를 만들거나, 테스트가 실제로 돌지 않게 할 수 있다.
 */
function declaredTests(source: string, file: string, helpers = new Set<string>()): string[] {
  const code = codeOnly(source);
  const where = (index: number): string => `${file}:${source.slice(0, index).split("\n").length}`;
  const lineOf = (index: number): string => {
    const begin = source.lastIndexOf("\n", index - 1) + 1;
    const end = source.indexOf("\n", index);
    return source.slice(begin, end === -1 ? source.length : end);
  };
  const atLineStart = (index: number): boolean => index === 0 || code[index - 1] === "\n";
  const contextParams = new Set<number>();

  // `node:test`를 가리키는 문자열은 받는 import 줄에만 있다. 문자열 안의 문자열(예문)은 코드가 아니어서 따옴표가 지워져 있다.
  for (const literal of source.matchAll(/(["'])node:test\1/g)) {
    const at = literal.index ?? 0;
    if (code[at] === source[at]) {
      assert.ok(
        NODE_TEST_IMPORTS.has(lineOf(at)),
        `${where(at)}: node:test는 정한 import 줄로만 가져온다: ${JSON.stringify(lineOf(at))}`,
      );
    }
  }
  const onImportLine = (index: number): boolean => NODE_TEST_IMPORTS.has(lineOf(index));

  // 문맥 인자를 받는 도우미. 매개변수의 이름은 t이고 타입은 TestContext다.
  const helperTypes = new Set<number>();
  for (const helper of code.matchAll(/function\s+([\w$]+)\s*\(\s*t: TestContext(?![\w$])/g)) {
    helpers.add(helper[1] ?? "");
    const typeAt = (helper.index ?? 0) + helper[0].length - "TestContext".length;
    helperTypes.add(typeAt);
    contextParams.add(typeAt - "t: ".length);
  }
  for (const type of code.matchAll(/(?<![\w$.])TestContext(?![\w$])/g)) {
    const at = type.index ?? 0;
    assert.ok(
      onImportLine(at) || helperTypes.has(at),
      `${where(at)}: TestContext는 import 줄과 function 이름(t: TestContext 꼴의 매개변수에만 쓴다`,
    );
  }

  for (const skip of code.matchAll(/\.\s*(?:skip|todo|only)\s*\(/g)) {
    assert.fail(`${where(skip.index ?? 0)}: 테스트를 건너뛰거나 골라 돌리는 호출이 있다`);
  }
  for (const call of code.matchAll(
    /(?<![\w$.])(?:it|describe|suite)(?![\w$])\s*(?:\.\s*[\w$]+\s*)?\(/g,
  )) {
    assert.fail(
      `${where(call.index ?? 0)}: 테스트는 줄 맨 앞의 test(로만 선언한다: ${JSON.stringify(call[0])}`,
    );
  }

  const names: string[] = [];
  for (const word of code.matchAll(/(?<![\w$.])test(?![\w$])/g)) {
    const start = word.index ?? 0;
    if (onImportLine(start)) {
      continue;
    }
    // 객체의 키. 줄 맨 앞(들여 쓰기 뒤)에서 바로 쌍점이 붙는다.
    if (
      code[start + 4] === ":" &&
      /^[ \t]*$/.test(code.slice(code.lastIndexOf("\n", start) + 1, start))
    ) {
      continue;
    }
    assert.ok(
      atLineStart(start) && code[start + 4] === "(",
      `${where(start)}: test는 줄 맨 앞의 test( 선언과 node:test의 import 줄에만 쓴다: ${JSON.stringify(lineOf(start))}`,
    );
    const afterParen = start + "test(".length;
    const literal = /^\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$]*)`)\s*,\s*/.exec(
      source.slice(afterParen),
    );
    assert.ok(
      literal,
      `${where(start)}: test 호출의 이름을 이스케이프나 치환 없는 문자열로 읽지 못했다`,
    );
    let next = afterParen + literal[0].length;
    if (code[next] === "{") {
      const options = /^\{\s*timeout:\s*(?:[A-Za-z_$][\w$]*|\d[\d_]*)\s*,?\s*\}\s*,\s*/.exec(
        source.slice(next),
      );
      assert.ok(
        options,
        `${where(start)}: test 옵션은 { timeout: <식별자나 숫자> } 한 가지 꼴만 받는다`,
      );
      next += options[0].length;
    }
    const body = /^(?:async\s+)?\((t?)\)\s*=>/.exec(source.slice(next));
    assert.ok(
      body,
      `${where(start)}: test의 본문은 () =>, async () =>, (t) =>, async (t) => 가운데 하나다`,
    );
    if (body[1] === "t") {
      contextParams.add(next + body[0].indexOf("(t)") + 1);
    }
    names.push(literal[1] ?? literal[2] ?? literal[3] ?? "");
  }

  // 문맥 인자는 정한 자리에만 쓴다. 다른 이름에 담거나, 정하지 않은 멤버를 부르거나, 도우미가 아닌 함수에 넘기면 실패한다.
  for (const use of code.matchAll(/(?<![\w$.])t(?![\w$])/g)) {
    const at = use.index ?? 0;
    if (contextParams.has(at) || CONTEXT_MEMBERS.some((member) => code.startsWith(member, at))) {
      continue;
    }
    const callee = /(?<![\w$.])([\w$]+)\(\s*$/.exec(code.slice(Math.max(0, at - 200), at))?.[1];
    assert.ok(
      callee !== undefined && helpers.has(callee) && /^\s*[,)]/.test(code.slice(at + 1)),
      `${where(at)}: 문맥 인자 t는 ${CONTEXT_MEMBERS.join(", ")}와 도우미의 첫 인자로만 쓴다: ${JSON.stringify(lineOf(at))}`,
    );
  }
  return names;
}

/** 테스트 이름에 든 완료 조건 번호. 이름 맨 앞의 `S1, S2: ` 부분이다. */
function labelsOf(name: string): string[] {
  const head = /^(S\d+(?:, S\d+)*):/.exec(name)?.[1];
  return head === undefined ? [] : head.split(", ");
}

/** 스펙의 완료 조건 번호. `- **S1**`로 시작하는 줄이다. */
function specConditions(): string[] {
  const text = section(readFileSync(SPEC_PATH, "utf8"), "완료 조건");
  return [...text.matchAll(/^- \*\*(S\d+)\*\*/gm)].map((match) => match[1] ?? "");
}

type CoverageRow = { condition: string; file: string; name: string };

/**
 * 명령으로 확인하는 조건과 그 명령. 스펙의 S30은 `npm run check`의 결과가 곧 조건이어서 대응표에 테스트 대신 명령을 적는다.
 * 다른 조건은 명령 행으로 대신할 수 없다.
 */
const COMMAND_ROWS: ReadonlyMap<string, string> = new Map([["S30", "npm run check"]]);

/**
 * tests/coverage.md의 대응표. 칸은 조건, 파일, 테스트 이름이다. 테스트 행의 파일과 이름은 칸 전체가 `코드` 하나다.
 * 명령 행은 파일 칸이 `—`이고 테스트 칸이 `명령`으로 시작하며, 이름 자리에 그 명령을 돌려준다. 그 밖의 모양은 실패한다.
 */
function coverageRows(text: string): CoverageRow[] {
  return strictTable(text, ["조건", "파일", "테스트"]).map(
    ([condition = "", file = "", name = ""]) => {
      assert.match(condition, /^S\d+$/, `조건 칸을 읽지 못했다: ${condition}`);
      if (file === "—") {
        const command = /^`([^`]+)`/.exec(name)?.[1];
        assert.ok(command, `${condition}: 명령 행의 테스트 칸이 명령으로 시작하지 않는다: ${name}`);
        return { condition, file, name: command };
      }
      const code = (cell: string): string => {
        const match = /^`([^`]+)`$/.exec(cell);
        assert.ok(match, `${condition}: 칸 전체가 코드 하나가 아니다: ${cell}`);
        return match[1] ?? "";
      };
      return { condition, file: code(file), name: code(name) };
    },
  );
}

test("대응표: 테스트 선언과 node:test, 문맥 인자는 정한 꼴만 받고 그 밖의 꼴은 실패한다", () => {
  const ok = [
    'import { type TestContext, test } from "node:test";',
    'test("S1: 하나", (t) => {\n  t.after(() => {});\n  t.diagnostic("메모");\n});',
    'test(\n  "S2: 다음 줄의 이름",\n  async () => {},\n);',
    'test("S3: 옵션", { timeout: 10 }, () => {});',
    'test(\n  "S3: 여러 줄 옵션",\n  {\n    timeout: WORKER_TEST_TIMEOUT_MS,\n  },\n  async (t) => {\n    t.mock.method(console, "log");\n  },\n);',
    '// test.skip("주석 안")\nconst text = "test (문자열 안) t.test(";\nconst re = /x/.test(text);\ntest(\'S4: 작은따옴표\', () => {});',
    "const tpl = `$" + "{1 + 1} it(`;\ntest(`S5: 백틱`, () => {});",
    'function setup(t: TestContext) {\n  t.after(() => {});\n}\ntest("S6: 도우미", (t) => {\n  setup(t);\n  openTestLedger(t, "10:00");\n});',
    'const scripts = {\n  test: "node --test",\n};',
  ].join("\n");
  const helpers = new Set(["openTestLedger"]);
  assert.deepEqual(declaredTests(ok, "ok.test.ts", helpers), [
    "S1: 하나",
    "S2: 다음 줄의 이름",
    "S3: 옵션",
    "S3: 여러 줄 옵션",
    "S4: 작은따옴표",
    "S5: 백틱",
    "S6: 도우미",
  ]);
  // 이 파일에 선언한 도우미를 더한다.
  assert.deepEqual([...helpers], ["openTestLedger", "setup"]);

  // [소스, 실패 메시지에 들 글]. 다른 까닭으로 실패해 통과하는 일이 없게 까닭까지 본다.
  const declaration = "test는 줄 맨 앞의 test( 선언과";
  const skipping = "건너뛰거나 골라 돌리는 호출";
  const options = "옵션은 { timeout: <식별자나 숫자> } 한 가지 꼴만";
  const body = "본문은";
  const context = "문맥 인자 t는";
  const broken: [string, string][] = [
    ['test\n("S33: 다음 줄의 괄호", () => {});', declaration],
    ['test ("S33: 띄운 괄호", () => {});', declaration],
    ['test.skip("S33: 건너뜀", () => {});', skipping],
    ['test.only("S33: 골라 돌림", () => {});', skipping],
    ['test.todo("S33: 할 일");', skipping],
    ['  test("S33: 들여 씀", () => {});', declaration],
    ['it("S33: it", () => {});', "줄 맨 앞의 test(로만"],
    ['describe("S33: describe", () => {});', "줄 맨 앞의 test(로만"],
    ['suite("S33: suite", () => {});', "줄 맨 앞의 test(로만"],
    ["test(`S33: $" + '{"치환"}`, () => {});', "이름을"],
    // 옵션 객체는 { timeout: … } 한 가지 꼴뿐이다.
    ['test("S28: 옵션으로 건너뜀", { skip: true }, () => {});', options],
    ['test("S28: 옵션으로 할 일", { todo: "나중에" }, () => {});', options],
    [
      'const workerTestOptions = { timeout: 10, skip: true };\ntest("S28: 펼친 옵션", { ...workerTestOptions }, () => {});',
      options,
    ],
    ['test("S28: 따옴표로 감싼 키", { timeout: 10, "skip": true }, () => {});', options],
    ['test("S28: 키 둘", { timeout: 10, skip: true }, () => {});', options],
    ['test("S28: 따옴표로 감싼 timeout", { "timeout": 10 }, () => {});', options],
    ['test("S28: 다른 키", { concurrency: 2 }, () => {});', options],
    ['test("S28: 식이 든 값", { timeout: 10 * 60 }, () => {});', options],
    ['test("S28: 변수로 넘긴 옵션", workerTestOptions, () => {});', body],
    // 본문 함수는 화살표 함수 넷 가운데 하나다.
    ['test("S33: 함수가 아닌 본문", body);', body],
    ['test("S33: function 본문", function () {});', body],
    ['test("S33: 다른 이름의 문맥 인자", (ctx) => {\n  ctx.test("S33: 안", () => {});\n});', body],
    ['test("S33: 풀어 받은 문맥 인자", ({ test: sub }) => {});', body],
    // 문맥 인자로 하위 테스트를 만들거나 건너뛰거나, 다른 이름에 담거나 넘길 수 없다.
    [
      'test("S33: 하위 테스트", async (t) => {\n  await t.test("S33: 리포트 요청이 닫힌다", () => {});\n});',
      context,
    ],
    ['test("S33: 본문에서 건너뜀", (t) => {\n  t.skip("나중에");\n});', skipping],
    ['test("S33: 본문에서 할 일", (t) => {\n  t.todo();\n});', skipping],
    ['test("S33: 골라 돌림", (t) => {\n  t.runOnly(true);\n});', context],
    ['test("S33: 다른 멤버", (t) => {\n  t.plan(1);\n});', context],
    ['test("S33: 대괄호 멤버", (t) => {\n  t["test"]("S33: 안", () => {});\n});', context],
    [
      'test("S33: 다른 이름에 담음", (t) => {\n  const sub = t;\n  sub.test("S33: 안", () => {});\n});',
      context,
    ],
    ['test("S33: 도우미가 아닌 함수에 넘김", (t) => {\n  run(t);\n});', context],
    [
      'test("S33: 도우미에 둘째 인자로 넘김", (t) => {\n  openTestLedger("09:00", t);\n});',
      context,
    ],
    ['test("S33: 도우미의 멤버로 넘김", (t) => {\n  kit.openTestLedger(t);\n});', context],
    ['function setup(ctx: TestContext) {\n  ctx.test("S33: 안", () => {});\n}', "TestContext는"],
    ['const setup = (t: TestContext) => {\n  t.test("S33: 안", () => {});\n};', "TestContext는"],
    // test 식별자는 node:test의 import 줄과 선언에만 나온다.
    ['const run = test;\nrun("S33: 다른 이름", () => {});', declaration],
    ['import { test as x } from "node:test";', "node:test는"],
    ['import { it, describe } from "node:test";', "node:test는"],
    ['import test from "node:test";', "node:test는"],
    ['import * as nodeTest from "node:test";', "node:test는"],
    ['const { test: run } = await import("node:test");', "node:test는"],
  ];
  for (const [source, reason] of broken) {
    assert.throws(
      () => declaredTests(source, "broken.test.ts", new Set(["openTestLedger"])),
      (error: unknown) => error instanceof assert.AssertionError && error.message.includes(reason),
      `${source} → ${reason}`,
    );
  }
});

test("대응표: tests/coverage.md에 S1~S47이 모두 있고, 적힌 테스트가 실제 파일에 그 이름으로 있으며 이름에 그 번호가 든다", () => {
  const conditions = specConditions();
  // 스펙에서 번호를 읽지 못했는데 통과하는 일이 없게 한다.
  assert.equal(conditions.length, 47, `스펙의 완료 조건이 ${conditions.length}개 읽혔다`);
  assert.deepEqual(
    [...conditions].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))),
    Array.from({ length: 47 }, (_, index) => `S${index + 1}`),
  );

  const rows = coverageRows(readFileSync(COVERAGE_PATH, "utf8"));
  assert.ok(rows.length >= 47, `대응표의 행이 ${rows.length}개만 읽혔다`);
  const listed = new Set(rows.map((row) => row.condition));
  assert.deepEqual(
    conditions.filter((condition) => !listed.has(condition)),
    [],
    "대응표에 없는 완료 조건",
  );
  assert.deepEqual(
    [...listed].filter((condition) => !conditions.includes(condition)),
    [],
    "스펙에 없는 번호",
  );

  const files = new Set(testFiles());
  const namesByFile = new Map<string, string[]>();
  // 명령으로 확인하는 조건(S30)에는 테스트를 따로 두지 않는다. 이름에 그 번호가 든 테스트가 있으면 실패한다.
  assert.deepEqual(
    testFiles().flatMap((file) =>
      testNames(file)
        .filter((name) => labelsOf(name).some((label) => COMMAND_ROWS.has(label)))
        .map((name) => `${file}: ${name}`),
    ),
    [],
    "명령으로 확인하는 조건의 번호가 든 테스트",
  );
  // 명령 행은 명령으로 확인하는 조건에만 그 명령으로 한 행씩 있다. 나머지 조건에는 실제 테스트 행이 하나 이상 있다.
  assert.deepEqual(
    rows.filter((row) => row.file === "—").map((row) => [row.condition, row.name]),
    [...COMMAND_ROWS],
    "명령 행",
  );
  assert.deepEqual(
    conditions.filter(
      (condition) =>
        !COMMAND_ROWS.has(condition) &&
        !rows.some((row) => row.condition === condition && row.file !== "—"),
    ),
    [],
    "테스트 행이 없는 완료 조건",
  );
  for (const row of rows) {
    if (row.file === "—") {
      continue;
    }
    assert.ok(files.has(row.file), `${row.condition}: 없는 테스트 파일 ${row.file}`);
    const names = namesByFile.get(row.file) ?? testNames(row.file);
    namesByFile.set(row.file, names);
    assert.ok(
      names.includes(row.name),
      `${row.condition}: ${row.file}에 없는 테스트 "${row.name}"`,
    );
    assert.ok(
      labelsOf(row.name).includes(row.condition),
      `${row.condition}: 테스트 이름에 그 번호가 없다 "${row.name}"`,
    );
  }
});

test("대응표: 이름에 완료 조건 번호가 든 테스트는 모두 tests/coverage.md에 그 번호로 적혀 있다", () => {
  const rows = coverageRows(readFileSync(COVERAGE_PATH, "utf8"));
  const listed = new Set(rows.map((row) => `${row.condition}\t${row.file}\t${row.name}`));
  const missing: string[] = [];
  for (const file of testFiles()) {
    for (const name of testNames(file)) {
      for (const condition of labelsOf(name)) {
        if (!listed.has(`${condition}\t${file}\t${name}`)) {
          missing.push(`${condition} ${file}: ${name}`);
        }
      }
    }
  }
  assert.deepEqual(missing, [], "대응표에 빠진 테스트");
});

// 작업 1의 완료 조건 가운데 모듈의 겉모양을 본다. 실행 의존성, 그 패키지를 import하는 자리, 오류의 코드, 타입의 이름이다.
// 오류의 코드와 타입의 이름은 스펙 문서에서 읽어, 문서를 고치면 테스트가 따라간다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RUNTIME_ERROR_CODES } from "./errors.ts";
import {
  type Artifact,
  type Execution,
  type Report,
  RuntimeError,
  type Scope,
  type Signal,
} from "./index.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SPEC_PATH = join(repoRoot, "docs", "spec", "SPEC-agent-runtime.md");
const PACKAGE = "@getpaseo/client";
const MODULE_DIR = `src${sep}agent-runtime${sep}`;

/** 문서에서 머리 줄(`## 제목`이나 `### 제목`) 하나의 본문. 같은 깊이 이상의 다음 머리 줄 앞까지다. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.notEqual(start, -1, `"${heading}" 절이 없다`);
  const depth = heading.indexOf(" ");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => {
    const hashes = /^(#+) /.exec(line)?.[1];
    return hashes !== undefined && hashes.length <= depth;
  });
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** 글의 첫 마크다운 표. 머리 행이 `header`와 같아야 하고, 칸 수가 맞지 않는 행이 있으면 실패한다. */
function table(text: string, header: readonly string[]): string[][] {
  const cellsOf = (line: string): string[] =>
    line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim().startsWith("|"));
  assert.notEqual(start, -1, `머리 행이 | ${header.join(" | ")} |인 표가 없다`);
  assert.deepEqual(cellsOf(lines[start] ?? ""), [...header], "표의 머리 행");
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith("|")) {
      break;
    }
    const cells = cellsOf(line);
    assert.equal(cells.length, header.length, `칸 수가 머리 행과 다른 행: ${line}`);
    rows.push(cells);
  }
  return rows;
}

/** 칸 전체가 코드 구간 하나인 글의 코드. 아니면 실패한다. */
function codeCell(cell: string): string {
  const match = /^`([^`]+)`$/.exec(cell);
  assert.ok(match, `칸 전체가 코드 구간 하나가 아니다: ${cell}`);
  return match[1] ?? "";
}

/** 스펙 "오류" 표의 코드. 표에 적힌 순서다. */
function specErrorCodes(): string[] {
  const text = section(readFileSync(SPEC_PATH, "utf8"), "### 오류");
  return table(text, ["코드", "언제", "그 뒤"]).map(([code = ""]) => codeCell(code));
}

/** 스펙 "용어 대응" 표. 용어에서 코드로 간다. */
function specTerms(): Map<string, string> {
  const text = section(readFileSync(SPEC_PATH, "utf8"), "## 용어 대응");
  return new Map(
    table(text, ["용어", "코드", "뜻"]).map(([term = "", code = ""]) => [term, codeCell(code)]),
  );
}

/** 소스 하나가 import하거나 다시 내보내는 모듈의 이름. 정적 import, export from, 동적 import, require를 본다. */
function importedSpecifiers(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /(?:^|[\n;])\s*(?:import|export)\s[^;]*?\sfrom\s*["']([^"']+)["']/g,
    /(?:^|[\n;])\s*import\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.push(match[1] ?? "");
    }
  }
  return found;
}

/** 그 이름이 이 패키지나 그 아래 경로를 가리키는지. */
function isPackage(specifier: string): boolean {
  return specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`);
}

/** `src/`와 `tests/`의 TypeScript 파일. 저장소 루트 기준 경로다. */
function sourceFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.name.endsWith(".ts")) {
        found.push(relative(repoRoot, path));
      }
    }
  };
  walk(join(repoRoot, "src"));
  walk(join(repoRoot, "tests"));
  return found.sort();
}

/** 규칙을 어긴 import. 이 모듈 밖에서 패키지를 가져오거나, 패키지 루트가 아닌 경로를 가져온 것이다. */
function packageViolations(files: readonly { path: string; source: string }[]): string[] {
  const violations: string[] = [];
  for (const { path, source } of files) {
    for (const specifier of importedSpecifiers(source).filter(isPackage)) {
      if (!path.startsWith(MODULE_DIR)) {
        violations.push(`${path}: 모듈 밖에서 ${specifier}를 가져온다`);
      }
      if (specifier !== PACKAGE) {
        violations.push(`${path}: 패키지 루트가 아닌 ${specifier}를 가져온다`);
      }
    }
  }
  return violations;
}

test("package.json의 실행 의존성은 @getpaseo/client 하나이고 버전이 0.18.2로 고정돼 있다", () => {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  assert.deepEqual(manifest.dependencies, { [PACKAGE]: "0.18.2" });
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")) as {
    packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
  };
  assert.deepEqual(lock.packages[""]?.dependencies, { [PACKAGE]: "0.18.2" });
  assert.equal(lock.packages[`node_modules/${PACKAGE}`]?.version, "0.18.2");
});

test("src/에서 @getpaseo/client를 import하는 파일은 src/agent-runtime/ 안에만 있고 패키지 루트만 가져온다", () => {
  const files = sourceFiles().map((path) => ({
    path,
    source: readFileSync(join(repoRoot, path), "utf8"),
  }));
  assert.ok(files.length > 50, `소스 파일이 ${files.length}개만 읽혔다`);
  assert.deepEqual(packageViolations(files), []);
});

test("import 검사는 모듈 밖의 import, 다시 내보내기, 동적 import, 패키지 아래 경로를 놓치지 않는다", () => {
  const outside = `src${sep}request-ledger${sep}example.ts`;
  const inside = `src${sep}agent-runtime${sep}example.ts`;
  const internalPath = `${PACKAGE}/internal/daemon-client`;
  const cases: [string, string, number][] = [
    [outside, `import { createPaseoClient } from "${PACKAGE}";`, 1],
    [outside, `import type {\n  PaseoClient,\n} from '${PACKAGE}';`, 1],
    [outside, `export { createPaseoClient } from "${PACKAGE}";`, 1],
    [outside, `const sdk = await import("${PACKAGE}");`, 1],
    [inside, `import { DaemonClient } from "${internalPath}";`, 1],
    [inside, `import { x } from "${PACKAGE}/node";`, 1],
    [outside, `import { DaemonClient } from "${internalPath}";`, 2],
    [inside, `import { createPaseoClient } from "${PACKAGE}";`, 0],
    [outside, `import { thing } from "@getpaseo/clientele";`, 0],
  ];
  for (const [path, source, count] of cases) {
    assert.equal(packageViolations([{ path, source }]).length, count, `${path}: ${source}`);
  }
});

test("RuntimeError의 코드는 스펙 오류 표의 코드와 같고 invalid_argument를 포함한다", () => {
  const codes = specErrorCodes();
  assert.ok(codes.length >= 13, `표에서 코드가 ${codes.length}개만 읽혔다`);
  assert.deepEqual([...RUNTIME_ERROR_CODES], codes);
  assert.ok(codes.includes("invalid_argument"));
  assert.equal(new Set(codes).size, codes.length, "표에 같은 코드가 두 번 있다");
});

test("RuntimeError는 Error이고 코드와 대상을 갖는다", () => {
  const error = new RuntimeError("protected_path", "보호하는 폴더에 닿는다", "/Users/ex/.claude");
  assert.ok(error instanceof Error);
  assert.equal(error.name, "RuntimeError");
  assert.equal(error.code, "protected_path");
  assert.equal(error.target, "/Users/ex/.claude");
  assert.equal(new RuntimeError("busy", "실행 중이다").target, null);
});

test("권한 범위, 실행 설정, 보고, 보고 근거, 신호의 타입 이름은 스펙 용어 대응표의 코드와 같다", () => {
  const terms = specTerms();
  const expected: [string, string][] = [
    ["권한 범위", "Scope"],
    ["실행 설정", "Execution"],
    ["보고", "Report"],
    ["보고 근거", "Artifact"],
    ["신호", "Signal"],
  ];
  const types = readFileSync(join(repoRoot, "src", "agent-runtime", "types.ts"), "utf8");
  const index = readFileSync(join(repoRoot, "src", "agent-runtime", "index.ts"), "utf8");
  for (const [term, typeName] of expected) {
    const code = terms.get(term);
    assert.ok(code, `용어 대응표에 "${term}"이 없다`);
    assert.equal(`${code.charAt(0).toUpperCase()}${code.slice(1)}`, typeName, term);
    assert.match(
      types,
      new RegExp(`^export type ${typeName} =`, "m"),
      `types.ts에 ${typeName}이 없다`,
    );
    assert.match(
      index,
      new RegExp(`^  ${typeName},$`, "m"),
      `index.ts가 ${typeName}을 내보내지 않는다`,
    );
  }
  // 타입이 계약의 모양대로 쓰이는지는 타입 검사가 본다.
  const scope: Scope = { read: [], write: [], commands: "none", network: "none", tools: [] };
  const execution: Execution = { agent: "claude", model: "haiku", effort: "low" };
  const artifact: Artifact = { title: "지어낸 근거", content: "내용", source: "작업 폴더의 a.txt" };
  const report: Report = {
    id: "rp-ex-1",
    assignmentId: "as-ex-1",
    kind: "result",
    content: "지어낸 결과",
    artifacts: [artifact],
    receivedAt: "2026-11-29T00:00:00.000Z",
  };
  const signal: Signal = {
    id: "sg-ex-1",
    assignmentId: "as-ex-1",
    kind: "no_report",
    at: "2026-11-29T00:00:00.000Z",
    detail: "지어낸 마지막 말",
  };
  assert.equal([scope, execution, report, signal].length, 4);
});

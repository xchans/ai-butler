// 지원 표의 줄이 확인한 버전과 날짜를 갖고, 정해 둔 Paseo의 버전에서 확인한 것인지 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { matchSupport } from "../scope.ts";
import { PASEO_VERSION } from "./connect.ts";
import { SUPPORT_TABLE } from "./support-table.ts";

test("AR15 지원 표의 줄마다 확인한 Paseo와 Claude Code의 버전과 날짜가 있고, Paseo의 버전은 정해 둔 버전이다", () => {
  for (const row of SUPPORT_TABLE) {
    assert.equal(row.paseo, PASEO_VERSION, JSON.stringify(row));
    assert.match(row.claudeCode, /^\d+\.\d+\.\d+$/);
    assert.match(row.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(row.combos.length > 0);
  }
});

test("지원 표에 같은 모양의 줄이 둘 없다", () => {
  const shapes = SUPPORT_TABLE.map((r) => `${r.commands}/${r.network}/${r.tools}/${r.folders}`);
  assert.equal(new Set(shapes).size, shapes.length);
});

test("AR2 다섯 항목이 모두 빈 범위는 지원 표의 줄에 맞는다", () => {
  const empty = { read: [], write: [], commands: "none", network: "none", tools: [] } as const;
  assert.equal(matchSupport(empty, SUPPORT_TABLE).ok, true);
});

test("B07 지원 표에는 필수 조합(빈 범위, 추가 도구 하나, 샌드박스 명령)의 줄이 있다", () => {
  const has = (commands: string, tools: boolean) =>
    SUPPORT_TABLE.some(
      (r) => r.commands === commands && r.network === "none" && r.tools === tools && !r.folders,
    );
  assert.equal(has("none", false), true, "빈 범위");
  assert.equal(has("none", true), true, "추가 도구 하나");
  assert.equal(has("sandboxed", false), true, "샌드박스 명령");
});

/** 스펙의 지원 표(`| 명령 실행 | 네트워크 | 추가 도구 | 더 읽거나 쓸 폴더 |`)를 읽는다. */
function specRows(): string[] {
  const spec = readFileSync(
    new URL("../../../docs/spec/SPEC-agent-runtime.md", import.meta.url),
    "utf8",
  ).split("\n");
  const start = spec.findIndex((line) =>
    line.startsWith("| 명령 실행 | 네트워크 | 추가 도구 | 더 읽거나 쓸 폴더 |"),
  );
  assert.ok(start >= 0, "스펙에 지원 표가 없다");
  const rows: string[] = [];
  for (const line of spec.slice(start + 2)) {
    if (!line.startsWith("|")) {
      break;
    }
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const value = (cell: string) => (cell === "도메인 목록" ? "domains" : cell.replaceAll("`", ""));
    const yes = (cell: string) => {
      assert.ok(cell === "있음" || cell === "없음", cell);
      return cell === "있음";
    };
    rows.push(
      `${value(cells[0] ?? "")}/${value(cells[1] ?? "")}/${yes(cells[2] ?? "")}/${yes(cells[3] ?? "")}`,
    );
  }
  return rows;
}

test("B07 지원 표의 상수는 스펙의 지원 표와 같은 줄이다", () => {
  const constant = SUPPORT_TABLE.map((r) => `${r.commands}/${r.network}/${r.tools}/${r.folders}`);
  assert.deepEqual([...constant].sort(), specRows().sort());
});

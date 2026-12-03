// 맡긴 범위의 내용. 사람이 읽을 수 있는 정해진 꼴로 팀원, 이번 일에 넘길 허용 항목(맡길 때의 식별자와 판본),
// 기대하는 결과를 적는다. 짓는 것과 읽는 것이 이 파일 하나다.
//
//   [ai-butler 맡기기 1]
//   팀원: 민지 (식별자 tm-1)
//   허용 항목: 작업 폴더 안에서 명령 실행하기 (식별자 pm-1, 판본 1)
//   기대하는 결과:
//   결과를 표로 정리한 result.md
//
// 허용 항목을 고르지 않았으면 "허용 항목: 없음(작업 폴더만)" 한 줄이다. 기대하는 결과는 마지막 머리 뒤의 모든 줄이다.

export const CONTENT_MARK = "[ai-butler 맡기기 1]";
const NO_PERMITS = "허용 항목: 없음(작업 폴더만)";

export type DelegationPermit = {
  readonly id: string;
  readonly name: string;
  readonly version: number;
};

export type DelegationContent = {
  readonly teammate: { readonly id: string; readonly name: string };
  readonly permits: readonly DelegationPermit[];
  readonly expected: string;
};

function oneLine(value: string, what: string): string {
  if (value.trim() === "" || /[\r\n]/.test(value)) {
    throw new Error(`${what}은(는) 비어 있지 않은 한 줄이어야 한다`);
  }
  return value.trim();
}

/** 맡긴 범위의 내용을 짓는다 */
export function buildDelegationContent(content: DelegationContent): string {
  const lines = [
    CONTENT_MARK,
    `팀원: ${oneLine(content.teammate.name, "팀원의 이름")} (식별자 ${oneLine(content.teammate.id, "팀원의 식별자")})`,
  ];
  if (content.permits.length === 0) {
    lines.push(NO_PERMITS);
  }
  for (const permit of content.permits) {
    lines.push(
      `허용 항목: ${oneLine(permit.name, "허용 항목의 이름")} (식별자 ${oneLine(permit.id, "허용 항목의 식별자")}, 판본 ${permit.version})`,
    );
  }
  if (content.expected.trim() === "") {
    throw new Error("기대하는 결과가 비어 있다");
  }
  lines.push("기대하는 결과:", content.expected.trim());
  return lines.join("\n");
}

const TEAMMATE_LINE = /^팀원: (.+) \(식별자 ([^\s()]+)\)$/;
const PERMIT_LINE = /^허용 항목: (.+) \(식별자 ([^\s(),]+), 판본 (\d+)\)$/;

/** 맡긴 범위의 내용을 읽는다. 정해진 꼴이 아니면 null이다 */
export function parseDelegationContent(text: string): DelegationContent | null {
  const lines = text.split("\n");
  if (lines[0] !== CONTENT_MARK) {
    return null;
  }
  const teammate = TEAMMATE_LINE.exec(lines[1] ?? "");
  if (teammate === null) {
    return null;
  }
  const permits: DelegationPermit[] = [];
  let index = 2;
  if (lines[index] === NO_PERMITS) {
    index += 1;
  } else {
    for (; index < lines.length; index += 1) {
      const permit = PERMIT_LINE.exec(lines[index] ?? "");
      if (permit === null) {
        break;
      }
      permits.push({ name: permit[1] ?? "", id: permit[2] ?? "", version: Number(permit[3]) });
    }
    if (permits.length === 0) {
      return null;
    }
  }
  if (lines[index] !== "기대하는 결과:") {
    return null;
  }
  const expected = lines
    .slice(index + 1)
    .join("\n")
    .trim();
  if (expected === "") {
    return null;
  }
  return {
    teammate: { name: teammate[1] ?? "", id: teammate[2] ?? "" },
    permits,
    expected,
  };
}

// 처음 지시의 글. 할 일, 기대하는 결과, 보고하는 방법을 담는다(스펙의 "배정"의 적는 순서와 "진척").

/** 진행 보고의 첫 줄을 목록에 보일 한 줄로 쓰라는 것을 포함한 보고하는 방법 */
export const REPORTING_GUIDE = [
  "- 일하는 동안 보고 도구로 진행(progress)을 알린다. 진행 보고의 첫 줄은 목록에 그대로 보일 한 줄로 쓴다.",
  "- 끝나면 결과(result)를 보고한다. 무엇을 했는지와 확인할 수 있는 근거(파일 경로, 실행한 명령과 그 출력)를 붙인다.",
  "- 막혀서 더 할 수 없으면 질문(question)으로 보고한다.",
].join("\n");

/** 처음 지시의 글을 짓는다 */
export function firstInstruction(work: string, expected: string): string {
  return [
    "할 일:",
    work.trim(),
    "",
    "기대하는 결과:",
    expected.trim(),
    "",
    "보고하는 방법:",
    REPORTING_GUIDE,
  ].join("\n");
}

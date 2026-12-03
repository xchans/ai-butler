// 고정된 판단 함수. 모델을 부르지 않고 맡긴 범위의 내용에 적힌 것을 그대로 답한다.
// - 팀원 고르기: 내용에 적힌 팀원과 허용 항목(맡길 때의 판본)을 답한다. 내용을 읽을 수 없거나 팀원이 명부에 없으면 정할
//   수 없다고 답한다. 새 팀원은 답하지 않는다. 판본이 지금과 다르면 조율이 넘기지 않고 사용자에게 묻는다.
// - 지시 쓰기: 작업의 할 일과 내용에 적힌 기대하는 결과를 답한다.
import type { Judge } from "../coordination/index.ts";
import { parseDelegationContent } from "./delegation-content.ts";

export const fixedJudge: Judge = {
  pickTeammate(input) {
    const content = parseDelegationContent(input.delegationContent);
    if (content === null) {
      return {
        kind: "undecidable",
        question:
          "맡긴 내용을 정해진 꼴로 읽지 못해 팀원과 허용 항목을 정하지 못했다. 다시 맡겨 주세요",
      };
    }
    const teammate = input.teammates.find((item) => item.teammateId === content.teammate.id);
    if (teammate === undefined) {
      return {
        kind: "undecidable",
        question: `맡긴 내용의 팀원 ${content.teammate.name}이(가) 명부에 없거나 쉬는 중이다`,
      };
    }
    return {
      kind: "teammate",
      teammateId: teammate.teammateId,
      permits: content.permits.map((permit) => ({ permitId: permit.id, version: permit.version })),
    };
  },
  writeInstruction(input) {
    const content = parseDelegationContent(input.delegationContent);
    return {
      work: input.work,
      expected:
        content?.expected ??
        "맡긴 내용에서 기대하는 결과를 읽지 못했다. 할 일을 마친 결과를 보고한다",
    };
  },
};

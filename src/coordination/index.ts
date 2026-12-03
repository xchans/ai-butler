// coordination의 공개 계약. 다른 모듈은 이 파일만 import한다.
// 첫 실행 조각 B2의 최소: 받기, 맞추기, 이번 조각이 남기는 질문의 거두기, 배정, 진척.
import { coordinateWith } from "./coordinate.ts";
import type { CoordinateInput, CoordinateResult } from "./types.ts";

export { firstInstruction, REPORTING_GUIDE } from "./instruction.ts";
export { taskTitle } from "./progress.ts";
export type {
  ChosenPermit,
  CoordinateInput,
  CoordinateResult,
  Done,
  Execution,
  Judge,
  PickTeammateAnswer,
  PickTeammateInput,
  Settings,
  TeammateOption,
  WriteInstructionAnswer,
  WriteInstructionInput,
} from "./types.ts";

/**
 * 한 바퀴를 돈다. 원장, 명부, 런타임을 읽어 지금 할 일을 정하고 실행한 뒤, 새로 한 일의 수와 건너뛴 요청을 돌려준다.
 * 원장과 명부에 쓸 때의 주체는 비서이고 모듈 이름은 `coordination`이다.
 */
export function coordinate(input: CoordinateInput): Promise<CoordinateResult> {
  return coordinateWith(input);
}

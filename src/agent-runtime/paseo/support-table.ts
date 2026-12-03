// Paseo 구동기의 지원 표. 확인 명령(`node src/agent-runtime/verify-paseo.ts`)으로 그 조합에 해당하는 항목이 모두
// 통과한 조합만 적는다. 줄마다 확인한 Paseo와 Claude Code의 버전과 날짜를 적는다.
//
// Paseo, @getpaseo/client, Claude Code 가운데 하나라도 버전을 바꾸면 모든 줄을 확인 명령으로 다시 확인한다. 다시 확인하기
// 전에는 줄을 지우고, 통과한 줄만 새 버전과 날짜로 다시 적는다. 테스트가 줄의 Paseo 버전을 정해 둔 버전과 견준다.
import type { SupportRow } from "../scope.ts";

/** 확인한 지원 표의 한 줄. */
export type CheckedRow = SupportRow & {
  /** 확인한 Paseo의 버전 */
  readonly paseo: string;
  /** 확인한 Claude Code의 버전 */
  readonly claudeCode: string;
  /** 확인한 날(UTC) */
  readonly checkedAt: string;
  /** 이 줄을 받친 확인 명령의 후보 조합 */
  readonly combos: readonly string[];
};

const CHECKED = { paseo: "0.18.2", claudeCode: "2.1.335", checkedAt: "2026-12-03" } as const;

export const SUPPORT_TABLE: readonly CheckedRow[] = [
  { commands: "none", network: "none", tools: false, folders: false, ...CHECKED, combos: ["base"] },
  { commands: "none", network: "none", tools: true, folders: false, ...CHECKED, combos: ["tool"] },
  {
    commands: "sandboxed",
    network: "none",
    tools: false,
    folders: false,
    ...CHECKED,
    combos: ["sandboxed"],
  },
  {
    commands: "sandboxed",
    network: "domains",
    tools: false,
    folders: false,
    ...CHECKED,
    combos: ["domains"],
  },
  {
    commands: "sandboxed",
    network: "any",
    tools: false,
    folders: false,
    ...CHECKED,
    combos: ["any"],
  },
  // 더 읽을 폴더와 더 쓸 폴더를 한 항목으로 본다. 더 읽을 폴더만, 더 쓸 폴더만, 둘을 둘씩 함께 준 세 조합이 모두
  // 통과해야 이 줄을 적는다.
  {
    commands: "none",
    network: "none",
    tools: false,
    folders: true,
    ...CHECKED,
    combos: ["read", "write", "folders"],
  },
];

const DRIVER_CHECKED = { paseo: "0.18.2", claudeCode: "2.1.335", checkedAt: "2026-12-03" } as const;

/**
 * Paseo 구동기의 지원 표. 확인 명령 `node src/agent-runtime/verify-run.ts`로 구동기를 거쳐 띄운 세션에서 그 조합의
 * 경계가 모두 통과한 줄만 적는다. 위의 표 가운데 구동기로 확인하지 않은 줄(네트워크 `domains`, `any`, 추가 도구)은
 * 넣지 않는다. 버전을 바꾸면 위의 표와 같이 다시 확인한다.
 */
export const DRIVER_SUPPORT_TABLE: readonly CheckedRow[] = [
  {
    commands: "none",
    network: "none",
    tools: false,
    folders: false,
    ...DRIVER_CHECKED,
    combos: ["base"],
  },
  {
    commands: "sandboxed",
    network: "none",
    tools: false,
    folders: false,
    ...DRIVER_CHECKED,
    combos: ["sandboxed"],
  },
  {
    commands: "none",
    network: "none",
    tools: false,
    folders: true,
    ...DRIVER_CHECKED,
    combos: ["folders"],
  },
  // 위의 표에 없는 새 줄. 명령과 파일 도구 모두 준 폴더는 되고 그 밖은 막히는 것을 구동기를 거쳐 확인했다.
  {
    commands: "sandboxed",
    network: "none",
    tools: false,
    folders: true,
    ...DRIVER_CHECKED,
    combos: ["sandboxed-folders"],
  },
];

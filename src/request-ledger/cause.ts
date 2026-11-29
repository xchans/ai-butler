// 원인. 비서가 지시, 확인할 사항, 알릴 일, 다음 작업 판단의 기록을 남기게 한 까닭을 적은 글자열이다.
// 같은 일을 두 번 남기지 않는 데 쓴다. 원장은 원인의 뜻을 해석하지 않는다.
import type { Reader } from "./assignment-status.ts";
import type { WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { optionalText } from "./input.ts";

/** 원인으로 남긴 것의 종류. */
export type CauseTargetKind = "instruction" | "open_item" | "notice" | "task" | "plan";

/**
 * 한 쓰기가 같은 원인으로 남긴 것 전부. 종류마다 식별자이고, 남긴 순서다.
 * 원인 없이 남긴 쓰기에도 그 쓰기가 남긴 것을 같은 모양으로 돌려준다.
 */
export type CauseBundle = {
  /** 그 묶음을 남긴 쓰기 순번. */
  readonly writeSeq: number;
  readonly instructions: readonly string[];
  readonly openItems: readonly string[];
  readonly notices: readonly string[];
  readonly tasks: readonly string[];
  readonly plans: readonly string[];
};

/** 원인을 적을 수 있는 쓰기의 결과. */
export type CausedResult = {
  /**
   * 이 쓰기가 남긴 것의 식별자. 같은 원인의 묶음을 돌려줄 때는 그 묶음의 대표다. 대표는 다음 작업 판단의 기록,
   * 지시, 확인할 사항, 알릴 일의 순서로 묶음에 있는 첫 것이어서, 다른 함수로 남긴 묶음이면 그 함수가 남긴 것이다.
   */
  readonly id: string;
  /** 이 쓰기가 새로 만들었는지. 같은 원인의 묶음을 돌려주면 false다. */
  readonly created: boolean;
  /** 이 쓰기가 남긴 것, 또는 돌려준 같은 원인의 묶음. */
  readonly bundle: CauseBundle;
};

/** 원인을 확인한다. 비서만 적는다. 없으면 null. */
export function checkedCause(scope: WriteScope, value: unknown): string | null {
  const cause = optionalText(value, "원인(cause)");
  if (cause !== null && scope.actor.kind !== "assistant") {
    throw new LedgerError("requires_assistant", "원인은 비서의 쓰기에만 적는다");
  }
  return cause;
}

/**
 * 같은 원인으로 다시 부른 호출인지 가린다. 인자가 객체인지와 쓰는 주체, 원인만 확인하고 다른 항목은 모양도 보지 않는다.
 * 다른 함수로 남긴 것을 다시 부른 호출과 그사이 입력의 모양이 달라진 호출도 있던 묶음을 받게 하려는 것이다.
 * 있던 묶음이 있으면 그것을, 새로 써야 하면 undefined를 돌려준다. 새로 쓸 때는 부르는 쪽이 그 함수의 허용 키와 내용을 검사한다.
 * 쓰기 잠금 안에서 부른다.
 */
export function recalled(
  scope: WriteScope,
  input: unknown,
  what: string,
): { readonly cause: string | null; readonly existing: CauseBundle | undefined } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new LedgerError("invalid_argument", `${what}은(는) 객체여야 한다`);
  }
  const cause = checkedCause(scope, (input as { cause?: unknown }).cause);
  return { cause, existing: existingBundle(scope, cause) };
}

/** 쓰기 순번 하나가 그 원인으로 남긴 것들. */
function bundleAt(read: Reader, cause: string, writeSeq: number): CauseBundle {
  const rows = read.all(
    "SELECT target_kind, target_id FROM causes WHERE cause = ? AND write_seq = ? ORDER BY rowid",
    cause,
    writeSeq,
  );
  const of = (kind: CauseTargetKind): string[] =>
    rows.filter((row) => row.target_kind === kind).map((row) => String(row.target_id));
  return {
    writeSeq,
    instructions: of("instruction"),
    openItems: of("open_item"),
    notices: of("notice"),
    tasks: of("task"),
    plans: of("plan"),
  };
}

/**
 * 같은 원인으로 이미 남긴 묶음이 있으면 그 가운데 가장 나중 묶음을 돌려준다. 새로 만들어야 하면 undefined다.
 * 원인이 없거나, 처음 쓰는 원인이거나, 가장 나중 묶음에 다음 작업 판단의 기록이 없고 확인할 사항이 있으며
 * 그 확인할 사항이 모두 거둔 것이면 새로 만든다. 함께 남긴 알릴 일이 있어도 그렇다.
 */
export function existingBundle(scope: WriteScope, cause: string | null): CauseBundle | undefined {
  if (cause === null) {
    return undefined;
  }
  const latest = scope.get("SELECT max(write_seq) AS seq FROM causes WHERE cause = ?", cause);
  if (typeof latest?.seq !== "number") {
    return undefined;
  }
  const bundle = bundleAt(scope, cause, latest.seq);
  if (bundle.plans.length === 0 && bundle.openItems.length > 0) {
    const open = bundle.openItems.some(
      (id) =>
        scope.get("SELECT 1 FROM open_items WHERE id = ? AND voided_at IS NULL", id) !== undefined,
    );
    if (!open) {
      return undefined;
    }
  }
  return bundle;
}

/** 묶음의 대표. 다음 작업 판단의 기록, 지시, 확인할 사항, 알릴 일의 순서로 첫 것이다. */
export function bundleMain(bundle: CauseBundle): string {
  const main =
    bundle.plans[0] ?? bundle.instructions[0] ?? bundle.openItems[0] ?? bundle.notices[0];
  if (main === undefined) {
    throw new Error("원인의 묶음에 남긴 것이 없다");
  }
  return main;
}

/** 같은 원인의 묶음을 돌려주는 결과. */
export function existingResult(bundle: CauseBundle): CausedResult {
  return { id: bundleMain(bundle), created: false, bundle };
}

/** 이 쓰기가 남긴 것을 모은다. 원인이 있으면 원인과 함께 적는다. */
export type BundleBuilder = {
  add(kind: CauseTargetKind, id: string): void;
  result(main: string): CausedResult;
};

export function bundleBuilder(scope: WriteScope, cause: string | null): BundleBuilder {
  const items: Record<CauseTargetKind, string[]> = {
    instruction: [],
    open_item: [],
    notice: [],
    task: [],
    plan: [],
  };
  return {
    add(kind, id) {
      items[kind].push(id);
      if (cause !== null) {
        scope.run(
          "INSERT INTO causes (cause, write_seq, target_kind, target_id) VALUES (?, ?, ?, ?)",
          cause,
          scope.seq,
          kind,
          id,
        );
      }
    },
    result(main) {
      return {
        id: main,
        created: true,
        bundle: {
          writeSeq: scope.seq,
          instructions: items.instruction,
          openItems: items.open_item,
          notices: items.notice,
          tasks: items.task,
          plans: items.plan,
        },
      };
    },
  };
}

/** 남긴 것 하나의 원인. 원인 없이 남겼으면 null. */
export function causeOf(read: Reader, kind: CauseTargetKind, id: string): string | null {
  const row = read.get(
    "SELECT cause FROM causes WHERE target_kind = ? AND target_id = ? ORDER BY write_seq LIMIT 1",
    kind,
    id,
  );
  return typeof row?.cause === "string" ? row.cause : null;
}

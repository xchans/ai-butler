// 쓰기에 단 근거를 확인한다. 원장은 근거가 달렸는지, 근거로 달 수 있는 기록인지, 시각만 본다.
// 그 근거가 실제로 무엇을 뜻하는지는 판단 모듈이 정한다.
import type { WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, everyItem, requiredText } from "./input.ts";
import { latestOf } from "./ordering.ts";
import type { EvidenceRef, JsonValue } from "./types.ts";

/** 직접 맡긴 말의 출처. 이 출처의 기록은 접수 원본으로만 연결하고 어떤 쓰기의 근거로도 달 수 없다. */
export const CONVERSATION_SOURCE = "conversation";

/** 확인을 마친 근거. */
export type CheckedEvidence = {
  /** 변경 이력에 저장할 근거 참조. */
  readonly refs: readonly EvidenceRef[];
  /** 판본 근거마다 판본의 식별자와 원본 시각. 근거를 하나씩 가려 세는 규칙이 쓴다. */
  readonly revisions: readonly { readonly revisionId: string; readonly originalAt: string }[];
  /** 판본 근거들의 원본 시각. 근거의 시각을 따지는 규칙이 쓴다. */
  readonly revisionTimes: readonly string[];
  /**
   * 보고 근거마다 보고 근거의 식별자와 그 보고를 받은 시각. 시각을 따질 때는 받은 시각을 판본의 원본 시각처럼 쓴다.
   * 보고 근거를 달 수 있는 쓰기(작업의 완료와 "약속한 일이 이루어졌다"는 확인)에만 들어 있다.
   */
  readonly artifacts: readonly { readonly artifactId: string; readonly receivedAt: string }[];
  /** 판본과 보고 근거 가운데 가장 늦은 시각. 둘 다 없으면 null. */
  readonly latestAt: string | null;
};

export const NO_EVIDENCE: CheckedEvidence = {
  refs: [],
  revisions: [],
  revisionTimes: [],
  artifacts: [],
  latestAt: null,
};

/** 근거를 확인할 때 따로 허용하는 것. */
export type EvidenceOptions = {
  /**
   * 보고 근거를 받을지. 작업의 완료와 "약속한 일이 이루어졌다"는 확인만 받는다.
   * 받지 않는 쓰기에 달면 사용자의 쓰기여도 거부한다.
   */
  readonly artifacts?: boolean;
};

/** 판본 근거 하나를 확인한다. 직접 맡긴 말의 판본은 근거로 달 수 없다. */
function checkedRevision(scope: WriteScope, item: unknown): { id: string; originalAt: string } {
  const { revisionId } = checkedFields(item, "판본 근거", ["kind", "revisionId"]);
  const id = requiredText(revisionId, "근거의 revisionId");
  const revision = scope.get(
    `SELECT revisions.original_at, records.source
       FROM revisions JOIN records ON records.id = revisions.record_id
      WHERE revisions.id = ?`,
    id,
  );
  if (revision === undefined) {
    throw new LedgerError("evidence_not_found", `근거로 단 판본이 없다 (${id})`);
  }
  if (revision.source === CONVERSATION_SOURCE) {
    throw new LedgerError("evidence_not_allowed", "직접 맡긴 말은 근거로 달 수 없다");
  }
  return { id, originalAt: String(revision.original_at) };
}

/** 보고 근거 하나를 확인하고 그 보고를 받은 시각을 돌려준다. */
export function checkedArtifact(
  scope: WriteScope,
  item: unknown,
): { id: string; receivedAt: string } {
  const { artifactId } = checkedFields(item, "보고 근거", ["kind", "artifactId"]);
  const id = requiredText(artifactId, "근거의 artifactId");
  const artifact = scope.get(
    `SELECT reports.received_at
       FROM artifacts JOIN reports ON reports.id = artifacts.report_id
      WHERE artifacts.id = ?`,
    id,
  );
  if (artifact === undefined) {
    throw new LedgerError("evidence_not_found", `근거로 단 보고 근거가 없다 (${id})`);
  }
  return { id, receivedAt: String(artifact.received_at) };
}

/**
 * 쓰기에 단 근거의 형태와, 근거로 달 수 있는 것인지 확인한다.
 * 비서의 쓰기에는 판본(과 허용한 쓰기에서는 보고 근거)만 달 수 있고, 사용자 확인과 확인할 사항의 답은
 * 사용자의 쓰기에만 붙는다.
 */
export function checkedEvidence(
  scope: WriteScope,
  given: unknown,
  options: EvidenceOptions = {},
): CheckedEvidence {
  if (given === undefined) {
    return NO_EVIDENCE;
  }
  const refs: EvidenceRef[] = [];
  const revisions: { revisionId: string; originalAt: string }[] = [];
  const artifacts: { artifactId: string; receivedAt: string }[] = [];
  for (const item of everyItem(given, "근거(evidence)")) {
    const kind: unknown = (item as { kind?: unknown } | null)?.kind;
    if (kind === "revision") {
      const revision = checkedRevision(scope, item);
      refs.push({ kind, revisionId: revision.id });
      revisions.push({ revisionId: revision.id, originalAt: revision.originalAt });
    } else if (kind === "artifact") {
      if (options.artifacts !== true) {
        throw new LedgerError(
          "evidence_not_allowed",
          '보고 근거는 작업의 완료와 "약속한 일이 이루어졌다"는 확인에만 달 수 있다',
        );
      }
      const artifact = checkedArtifact(scope, item);
      refs.push({ kind, artifactId: artifact.id });
      artifacts.push({ artifactId: artifact.id, receivedAt: artifact.receivedAt });
    } else if (kind === "user_confirmation") {
      checkedFields(item, "사용자 확인 근거", ["kind"]);
      if (scope.actor.kind !== "user") {
        throw new LedgerError("evidence_not_allowed", "사용자 확인은 사용자의 쓰기에만 붙는다");
      }
      refs.push({ kind });
    } else if (kind === "answer") {
      const { openItemId } = checkedFields(item, "답 근거", ["kind", "openItemId"]);
      const id = requiredText(openItemId, "근거의 openItemId");
      if (scope.actor.kind !== "user") {
        throw new LedgerError(
          "evidence_not_allowed",
          "확인할 사항의 답은 사용자의 쓰기에만 붙는다",
        );
      }
      const openItem = scope.get("SELECT resolved_at, voided_at FROM open_items WHERE id = ?", id);
      if (openItem === undefined) {
        throw new LedgerError("evidence_not_found", `근거로 단 확인할 사항이 없다 (${id})`);
      }
      if (openItem.voided_at !== null) {
        throw new LedgerError(
          "evidence_not_allowed",
          "비서가 거둔 확인할 사항에는 답이 없어 근거가 아니다",
        );
      }
      if (openItem.resolved_at === null) {
        throw new LedgerError(
          "evidence_not_allowed",
          "아직 답하지 않은 확인할 사항은 근거가 아니다",
        );
      }
      refs.push({ kind, openItemId: id });
    } else {
      throw new LedgerError(
        "invalid_argument",
        "근거의 종류(kind)는 revision, artifact, user_confirmation, answer 가운데 하나다",
      );
    }
  }
  return evidenceFrom(refs, revisions, artifacts);
}

function evidenceFrom(
  refs: readonly EvidenceRef[],
  revisions: readonly { revisionId: string; originalAt: string }[],
  artifacts: readonly { artifactId: string; receivedAt: string }[],
): CheckedEvidence {
  const revisionTimes = revisions.map((revision) => revision.originalAt);
  return {
    refs,
    revisions,
    revisionTimes,
    artifacts,
    latestAt: latestOf([...revisionTimes, ...artifacts.map((artifact) => artifact.receivedAt)]),
  };
}

/**
 * 여러 곳에 단 근거를 하나로 모은다. 같은 근거는 한 번만 넣는다.
 * 쓰기 전체에 단 근거와 확인 하나에 단 근거를 그 확인의 근거로 합칠 때 쓴다.
 */
export function combinedEvidence(...parts: readonly CheckedEvidence[]): CheckedEvidence {
  const refs = new Map<string, EvidenceRef>();
  const revisions = new Map<string, { revisionId: string; originalAt: string }>();
  const artifacts = new Map<string, { artifactId: string; receivedAt: string }>();
  for (const part of parts) {
    for (const ref of part.refs) {
      refs.set(JSON.stringify(ref), ref);
    }
    for (const revision of part.revisions) {
      revisions.set(revision.revisionId, revision);
    }
    for (const artifact of part.artifacts) {
      artifacts.set(artifact.artifactId, artifact);
    }
  }
  return evidenceFrom([...refs.values()], [...revisions.values()], [...artifacts.values()]);
}

/** 그 근거 가운데 판본만 남긴 것. 쓰기 전체에 단 판본은 그 쓰기가 채우는 확인 모두의 근거가 된다. */
export function revisionEvidence(evidence: CheckedEvidence): CheckedEvidence {
  return evidenceFrom(
    evidence.refs.filter((ref) => ref.kind === "revision"),
    evidence.revisions,
    [],
  );
}

/** 답하면서 값을 바꾸는 쓰기이면 그 답을 근거로 돌려준다. 그 밖의 쓰기에서는 근거가 없다. */
export function answerEvidence(scope: WriteScope): CheckedEvidence {
  return scope.answer === null ? NO_EVIDENCE : { ...NO_EVIDENCE, refs: [scope.answer] };
}

/**
 * 시각을 따지는 근거 하나의 열쇠. 종류와 식별자를 함께 적어, 종류가 다른 근거의 식별자가 철자가 겹쳐도 섞이지 않게 한다.
 * 판본의 식별자 `artifact:x`와 보고 근거의 식별자 `x`도 다른 열쇠다.
 */
export function evidenceKey(kind: "revision" | "artifact", id: string): string {
  return JSON.stringify([kind, id]);
}

/**
 * 시각을 따질 수 있는 근거들. 근거마다 열쇠(`evidenceKey`)와 시각이다. 판본은 원본 시각, 보고 근거는 그 보고를 받은
 * 시각이다. `overruledIds`가 같은 열쇠로 꺼낸다.
 */
export function timedEvidence(
  evidence: CheckedEvidence,
): { readonly id: string; readonly at: string }[] {
  return [
    ...evidence.revisions.map((revision) => ({
      id: evidenceKey("revision", revision.revisionId),
      at: revision.originalAt,
    })),
    ...evidence.artifacts.map((artifact) => ({
      id: evidenceKey("artifact", artifact.artifactId),
      at: artifact.receivedAt,
    })),
  ];
}

/** 사용자가 되돌린 결정에 달았던 근거 참조들에서, 시각을 따질 수 있는 근거의 열쇠(`evidenceKey`)를 꺼낸다. */
export function overruledIds(refs: readonly EvidenceRef[]): Set<string> {
  return new Set(
    refs.flatMap((ref) =>
      ref.kind === "revision"
        ? [evidenceKey("revision", ref.revisionId)]
        : ref.kind === "artifact"
          ? [evidenceKey("artifact", ref.artifactId)]
          : [],
    ),
  );
}

/**
 * 작업의 지금 완료나 취소에 단 근거를 찾는 조회. 그 쓰기의 쓰기 순번, 대상인 작업, 쓰기 이름으로 찾는다.
 * 한 쓰기 안에서 대상과 쓰기 이름이 같은 건은 하나뿐이므로, 답하면서 같은 작업을 고치고 완료해도
 * 고칠 때 단 근거가 섞이지 않는다.
 */
export const FINISH_EVIDENCE_SQL = `
  SELECT evidence FROM changes
   WHERE write_seq = ? AND target_kind = 'task' AND target_id = ? AND action = ?
   ORDER BY seq`;

/** 그 상태를 쓴 쓰기의 이름. 완료는 `completeTask`, 취소는 `cancelTask`다. */
export function finishAction(status: unknown): "completeTask" | "cancelTask" {
  return status === "done" ? "completeTask" : "cancelTask";
}

/** 변경 이력에 저장할 형태. */
export function evidenceJson(evidence: CheckedEvidence): JsonValue[] {
  return evidence.refs.map((ref) => ({ ...ref }));
}

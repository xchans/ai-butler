// 보고와 보고 근거. 팀원이 배정에서 보낸 것을 더하기만 한다. 끝났거나 중단된 배정에 뒤늦게 온 보고도 남긴다.
import type { WriteScope } from "./changes.ts";
import { LedgerError } from "./errors.ts";
import { checkedFields, everyItem, oneOf, optionalText, requiredText } from "./input.ts";
import { existingAssignment, requestOfAssignment } from "./instruction.ts";

export const REPORT_KINDS = ["progress", "question", "result"] as const;

export type ArtifactInput = {
  readonly title: string;
  readonly content: string;
  /** 어디서 확인했는지. */
  readonly source?: string | null;
};

export type AddReportInput = {
  /** `agent-runtime`이 붙인 보고의 id. 원장 전체에서 유일하다. */
  readonly id: string;
  readonly assignmentId: string;
  readonly kind: (typeof REPORT_KINDS)[number];
  readonly content: string;
  /** 보고에 붙은 자료. 붙은 순서대로 저장한다. */
  readonly artifacts?: readonly ArtifactInput[];
};

export type AddReportResult = {
  readonly id: string;
  /** 이 쓰기가 새로 남겼는지. 같은 보고를 다시 받으면 false다. */
  readonly created: boolean;
  /** 보고 근거들의 식별자. 붙은 순서다. */
  readonly artifactIds: readonly string[];
};

type CheckedArtifact = { title: string; content: string; source: string | null };

function sameArtifacts(a: readonly CheckedArtifact[], b: readonly CheckedArtifact[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (one, index) =>
        one.title === b[index]?.title &&
        one.content === b[index]?.content &&
        one.source === b[index]?.source,
    )
  );
}

/**
 * 보고를 남긴다. 비서(보고를 받은 모듈)만 쓴다.
 * 같은 id의 보고를 다시 받으면 하나만 두고 받은 시각은 처음 것이다. 배정, 종류, 내용, 보고 근거(순서, 제목, 내용,
 * 출처)가 모두 같아야 같은 보고이고, 하나라도 다르면 거부하며 처음 보고가 남는다.
 */
export function addReport(scope: WriteScope, input: AddReportInput): AddReportResult {
  const fields = checkedFields(input, "addReport의 인자", [
    "id",
    "assignmentId",
    "kind",
    "content",
    "artifacts",
  ]);
  if (scope.actor.kind === "user") {
    throw new LedgerError("requires_assistant", "보고는 비서가 받아 남긴다");
  }
  const id = requiredText(fields.id, "보고의 id");
  const assignment = existingAssignment(scope, fields.assignmentId);
  const assignmentId = String(assignment.id);
  const kind = oneOf(fields.kind, "보고의 종류(kind)", REPORT_KINDS);
  const content = requiredText(fields.content, "보고의 내용(content)");
  const artifacts = everyItem(fields.artifacts, "보고 근거(artifacts)").map(
    (item): CheckedArtifact => {
      const artifact = checkedFields(item, "보고 근거", ["title", "content", "source"]);
      return {
        title: requiredText(artifact.title, "보고 근거의 제목(title)"),
        content: requiredText(artifact.content, "보고 근거의 내용(content)"),
        source: optionalText(artifact.source, "보고 근거의 출처(source)"),
      };
    },
  );

  const existing = scope.get("SELECT * FROM reports WHERE id = ?", id);
  if (existing !== undefined) {
    const stored = scope.all("SELECT * FROM artifacts WHERE report_id = ? ORDER BY position", id);
    const same =
      existing.assignment_id === assignmentId &&
      existing.kind === kind &&
      existing.content === content &&
      sameArtifacts(
        stored.map((artifact) => ({
          title: String(artifact.title),
          content: String(artifact.content),
          source: typeof artifact.source === "string" ? artifact.source : null,
        })),
        artifacts,
      );
    if (!same) {
      throw new LedgerError(
        "report_conflict",
        `같은 id의 보고가 이미 있는데 배정이나 내용이 다르다 (${id})`,
      );
    }
    return { id, created: false, artifactIds: stored.map((artifact) => String(artifact.id)) };
  }

  scope.run(
    `INSERT INTO reports (id, assignment_id, kind, content, received_at, received_seq)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    assignmentId,
    kind,
    content,
    scope.at,
    scope.seq,
  );
  const artifactIds = artifacts.map((artifact, position) => {
    const artifactId = scope.newId();
    scope.run(
      `INSERT INTO artifacts (id, report_id, position, title, content, source)
       VALUES (?, ?, ?, ?, ?, ?)`,
      artifactId,
      id,
      position,
      artifact.title,
      artifact.content,
      artifact.source,
    );
    return artifactId;
  });
  // 보고 근거는 보고의 건에 함께 적는다. 보고와 보고 근거의 내용은 "본문은 옮겨 적지 않는다"에 따라 적지 않고,
  // 종류와 배정, 보고 근거의 식별자를 붙은 순서대로 적는다. 내용은 `reports`와 `artifacts`의 줄에서 조회한다.
  scope.record({
    target: { kind: "report", id },
    requestId: requestOfAssignment(scope, assignment),
    before: null,
    after: { assignmentId, kind, artifactIds: [...artifactIds] },
  });
  return { id, created: true, artifactIds };
}

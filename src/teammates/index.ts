// teammates의 공개 계약. 다른 모듈은 이 파일만 import한다.
// 첫 실행 조각 B의 최소다. 쓰기는 사용자만 한다(비서의 쓰기는 모두 거부한다. 스펙보다 좁다). 변경 내역, 처리 경험,
// 쉬게 하기, 비서의 쓰기 규칙은 뒤에서 더한다.
import { randomUUID } from "node:crypto";
import { combineContents, normalizeContent, opensOutside } from "./content.ts";
import { inRead, inWrite, openRosterDb, type RosterDb, resolveRosterPath } from "./db.ts";
import { RosterError } from "./errors.ts";
import type {
  Actor,
  Approval,
  Clock,
  Execution,
  GrantView,
  GuidelineOrigin,
  GuidelineView,
  NewId,
  PermissionView,
  PermitView,
  Scope,
  TeammateSummary,
  TeammateView,
} from "./types.ts";

export { INITIAL_PERMIT_NAME } from "./db.ts";
export { RosterError, type RosterErrorCode } from "./errors.ts";
export type {
  Actor,
  Approval,
  Clock,
  Commands,
  EnvRef,
  Execution,
  GrantView,
  GuidelineOrigin,
  GuidelineView,
  Network,
  NewId,
  PermissionView,
  PermitContentInput,
  PermitTool,
  PermitView,
  Scope,
  TeammateSummary,
  TeammateView,
  ToolConnection,
  UserSurface,
} from "./types.ts";

export type OpenRosterOptions = {
  /** 명부 파일의 경로. 없으면 `$AI_BUTLER_HOME/teammates.sqlite`다 */
  readonly path?: string;
  readonly clock?: Clock;
  readonly newId?: NewId;
};

export type AddPermitInput = {
  readonly name: string;
  readonly description?: string;
  /** 이 항목이 여는 부분. 적지 않은 항목은 열지 않는다 */
  readonly content: unknown;
  readonly approval: Approval;
  /** 밖으로 쓰는 것인지. 네트워크를 열거나 추가 도구를 담은 항목은 꼭 밝힌다 */
  readonly outward?: boolean;
};

export type UpdatePermitInput = {
  readonly permitId: string;
  readonly name?: string;
  readonly description?: string;
  readonly content?: unknown;
  readonly approval?: Approval;
  readonly outward?: boolean;
};

export type AddTeammateInput = {
  readonly name: string;
  readonly role: string;
  readonly execution: Execution;
  /** 처음 정한 지침(`initial`) */
  readonly guidelines?: readonly string[];
  /** 부여할 허용 항목의 식별자 */
  readonly permits?: readonly string[];
};

export type UpdateTeammateInput = {
  readonly teammateId: string;
  readonly name?: string;
  readonly role?: string;
  readonly execution?: Execution;
};

export type GrantInput = { readonly teammateId: string; readonly permitId: string };

export type AddGuidelineInput = { readonly teammateId: string; readonly text: string };

/** 연 명부. 쓰는 함수는 첫 인자로 주체를 받고, 계약을 어기면 `RosterError`를 던지며 아무것도 바꾸지 않는다 */
export type Roster = {
  addPermit(actor: Actor, input: AddPermitInput): { id: string; version: number };
  /** 내용, 승인 조건, 밖으로 쓰는 것인지가 바뀌면 판본이 오른다. 지금의 판본을 돌려준다 */
  updatePermit(actor: Actor, input: UpdatePermitInput): { version: number };
  /** 지우면 그 항목의 부여가 함께 사라진다 */
  removePermit(actor: Actor, input: { readonly permitId: string }): void;
  listPermits(): PermitView[];
  addTeammate(actor: Actor, input: AddTeammateInput): { id: string };
  updateTeammate(actor: Actor, input: UpdateTeammateInput): void;
  /** 일하는 팀원. 만든 차례대로다 */
  listTeammates(filter?: { readonly includeRetired?: boolean }): TeammateSummary[];
  /** 없으면 null */
  getTeammate(teammateId: string): TeammateView | null;
  /** 이미 부여돼 있으면 그 부여의 식별자를 돌려준다 */
  grant(actor: Actor, input: GrantInput): { grantId: string };
  /** 부여가 없으면 아무것도 하지 않는다 */
  revoke(actor: Actor, input: GrantInput): void;
  addGuideline(actor: Actor, input: AddGuidelineInput): { id: string };
  retireGuideline(actor: Actor, input: { readonly guidelineId: string }): void;
  /** 역할과 지금의 지침을 세션에 줄 글 하나로 돌려준다. 같은 내용이면 같은 글이다 */
  brief(teammateId: string): string;
  /** 부여된 허용 항목. 부여한 차례대로다 */
  permissions(teammateId: string): PermissionView[];
  /** 허용 항목 여럿의 내용을 권한 범위 하나로 합친다 */
  combine(contents: readonly Scope[]): Scope;
  close(): void;
};

type Row = Record<string, unknown>;

function checkedActor(actor: unknown): Actor {
  if (typeof actor === "object" && actor !== null) {
    const { kind, via, module } = actor as Record<string, unknown>;
    if (kind === "user" && (via === "web" || via === "skill" || via === "command")) {
      return { kind, via };
    }
    if (kind === "assistant" && typeof module === "string" && module.trim() !== "") {
      throw new RosterError(
        "assistant_write_rejected",
        "이번 조각에서 명부에 쓰는 것은 사용자뿐이다. 비서의 쓰기는 거부한다",
      );
    }
  }
  throw new RosterError(
    "invalid_actor",
    "쓰기는 주체를 밝혀야 한다. 사용자는 창구(web, skill, command)를 적는다",
  );
}

function actorText(actor: Actor): string {
  return JSON.stringify(actor);
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new RosterError("invalid_argument", `${what}은(는) 비어 있지 않은 글이어야 한다`);
  }
  return value;
}

function approvalOf(value: unknown): Approval {
  if (value !== "none" && value !== "each_use") {
    throw new RosterError("invalid_argument", '승인 조건은 "none"이나 "each_use"여야 한다');
  }
  return value;
}

function executionOf(value: unknown): Execution {
  const given = (value ?? {}) as Record<string, unknown>;
  return {
    agent: text(given.agent, "실행 설정의 agent"),
    model: text(given.model, "실행 설정의 model"),
    effort: text(given.effort, "실행 설정의 effort"),
  };
}

function outwardOf(value: unknown): boolean | undefined {
  if (value === undefined || typeof value === "boolean") {
    return value;
  }
  throw new RosterError("invalid_argument", "밖으로 쓰는 것인지는 true나 false다");
}

/**
 * 허용 항목 하나의 모양을 명부의 더하기(`addPermit`)가 쓰기 전에 하는 검사와 같게 본다: 이름, 내용(폴더 목록, 명령,
 * 네트워크, 도구와 연결 설정의 비밀 자리), 승인 조건, 밖으로 쓰는 것인지와 그것을 밝혀야 하는지. 명부를 읽거나 쓰지
 * 않는다. 틀리면 RosterError를 던진다. 설정 파일처럼 여러 항목을 넣기 전에 모두 미리 검사하는 데 쓴다.
 */
export function checkPermitInput(input: {
  readonly name: unknown;
  readonly content: unknown;
  readonly approval: unknown;
  readonly outward?: unknown;
}): void {
  const name = text(input.name, "허용 항목의 이름");
  const content = normalizeContent(input.content);
  approvalOf(input.approval);
  if (opensOutside(content) && outwardOf(input.outward) === undefined) {
    throw new RosterError(
      "outward_undeclared",
      `허용 항목 ${name}은(는) 네트워크를 열거나 추가 도구를 담고 있어 밖으로 쓰는 것인지 밝혀야 한다`,
      name,
    );
  }
  outwardOf(input.outward);
}

/** 명부 파일을 열고 스키마를 올린다. 처음 만들면 처음 있는 허용 항목 하나가 들어간다 */
export function openRoster(options: OpenRosterOptions = {}): Roster {
  const clock: Clock = options.clock ?? (() => new Date());
  const newId: NewId = options.newId ?? randomUUID;
  const db: RosterDb = openRosterDb(options.path ?? resolveRosterPath(), clock, newId);

  const opened = (): RosterDb => {
    if (!db.isOpen) {
      throw new RosterError("roster_closed", "닫은 명부는 쓸 수 없다");
    }
    return db;
  };
  const now = () => clock().toISOString();
  const nextPosition = (table: string): number =>
    Number(db.prepare(`SELECT COALESCE(MAX(position), 0) + 1 AS next FROM ${table}`).get()?.next);

  const write =
    <Input, Result>(body: (actor: Actor, input: Input) => Result) =>
    (actor: Actor, input: Input): Result => {
      const checked = checkedActor(actor);
      const target = opened();
      if (typeof input !== "object" || input === null) {
        throw new RosterError("invalid_argument", "인자는 객체여야 한다");
      }
      return inWrite(target, () => body(checked, input));
    };

  function permitRow(permitId: unknown): Row {
    const row =
      typeof permitId === "string"
        ? db.prepare("SELECT * FROM permits WHERE id = ? AND removed_at IS NULL").get(permitId)
        : undefined;
    if (row === undefined) {
      throw new RosterError(
        "not_found",
        `허용 항목 ${String(permitId)}이(가) 없다`,
        String(permitId),
      );
    }
    return row;
  }

  function teammateRow(teammateId: unknown): Row {
    const row =
      typeof teammateId === "string"
        ? db.prepare("SELECT * FROM teammates WHERE id = ?").get(teammateId)
        : undefined;
    if (row === undefined) {
      throw new RosterError(
        "not_found",
        `팀원 ${String(teammateId)}이(가) 없다`,
        String(teammateId),
      );
    }
    return row;
  }

  const contentOf = (row: Row): Scope => JSON.parse(String(row.content)) as Scope;

  /** 부여할 수 있는 항목인지. 승인이 필요하거나 밖으로 쓰는 항목은 그 항목을 밝혀 거부한다 */
  function assertGrantable(permit: Row): void {
    if (permit.approval !== "none" || permit.outward === 1) {
      throw new RosterError(
        "approval_required",
        `허용 항목 ${String(permit.name)}은(는) ${permit.approval !== "none" ? "작업마다 승인이 필요해" : "밖으로 쓰는 것이라"} 부여할 수 없다`,
        String(permit.id),
      );
    }
  }

  /** 팀원에게 부여된 항목의 내용들. `replace`가 있으면 그 항목은 새 내용으로 본다 */
  function grantedContents(teammateId: string, replace?: { id: string; content: Scope }): Scope[] {
    return db
      .prepare(
        `SELECT permits.id, permits.content FROM grants JOIN permits ON permits.id = grants.permit_id
         WHERE grants.teammate_id = ? AND grants.revoked_at IS NULL ORDER BY grants.position`,
      )
      .all(teammateId)
      .map((row) =>
        replace !== undefined && row.id === replace.id ? replace.content : contentOf(row),
      );
  }

  function revokeAllOf(permitId: string, actor: Actor): void {
    db.prepare(
      "UPDATE grants SET revoked_at = ?, revoked_by = ? WHERE permit_id = ? AND revoked_at IS NULL",
    ).run(now(), actorText(actor), permitId);
  }

  function grantOne(actor: Actor, teammateId: string, permitId: string): string {
    const permit = permitRow(permitId);
    teammateRow(teammateId);
    assertGrantable(permit);
    const active = db
      .prepare(
        "SELECT id FROM grants WHERE teammate_id = ? AND permit_id = ? AND revoked_at IS NULL",
      )
      .get(teammateId, permitId);
    if (active !== undefined) {
      return String(active.id);
    }
    combineContents([...grantedContents(teammateId), contentOf(permit)]);
    const id = newId();
    db.prepare(
      `INSERT INTO grants (id, teammate_id, permit_id, granted_at, granted_by, position)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, teammateId, permitId, now(), actorText(actor), nextPosition("grants"));
    return id;
  }

  function addGuidelineRow(
    actor: Actor,
    teammateId: string,
    body: string,
    origin: GuidelineOrigin,
  ): string {
    const id = newId();
    db.prepare(
      `INSERT INTO guidelines (id, teammate_id, text, origin, correction, added_by, added_at, position)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(id, teammateId, body, origin, actorText(actor), now(), nextPosition("guidelines"));
    return id;
  }

  function grantsOf(teammateId: string): GrantView[] {
    return db
      .prepare(
        `SELECT grants.id, grants.permit_id, permits.name FROM grants
         JOIN permits ON permits.id = grants.permit_id
         WHERE grants.teammate_id = ? AND grants.revoked_at IS NULL ORDER BY grants.position`,
      )
      .all(teammateId)
      .map((row) => ({
        grantId: String(row.id),
        permitId: String(row.permit_id),
        permitName: String(row.name),
      }));
  }

  function summaryOf(row: Row): TeammateSummary {
    return {
      id: String(row.id),
      name: String(row.name),
      role: String(row.role),
      execution: JSON.parse(String(row.execution)) as Execution,
      retired: row.retired === 1,
      grants: grantsOf(String(row.id)),
    };
  }

  function guidelinesOf(teammateId: string): GuidelineView[] {
    return db
      .prepare("SELECT * FROM guidelines WHERE teammate_id = ? ORDER BY position")
      .all(teammateId)
      .map((row) => ({
        id: String(row.id),
        text: String(row.text),
        origin: row.origin as GuidelineOrigin,
        correction: typeof row.correction === "string" ? row.correction : null,
        addedAt: String(row.added_at),
        retiredAt: typeof row.retired_at === "string" ? row.retired_at : null,
      }));
  }

  return {
    addPermit: write((_actor, input: AddPermitInput) => {
      const name = text(input.name, "허용 항목의 이름");
      const content = normalizeContent(input.content);
      const approval = approvalOf(input.approval);
      const outward = outwardOf(input.outward);
      if (opensOutside(content) && outward === undefined) {
        throw new RosterError(
          "outward_undeclared",
          `허용 항목 ${name}은(는) 네트워크를 열거나 추가 도구를 담고 있어 밖으로 쓰는 것인지 밝혀야 한다`,
          name,
        );
      }
      if (db.prepare("SELECT 1 FROM permits WHERE name = ? AND removed_at IS NULL").get(name)) {
        throw new RosterError("duplicate_name", `허용 항목 ${name}이(가) 이미 있다`, name);
      }
      const id = newId();
      db.prepare(
        `INSERT INTO permits (id, name, description, content, version, approval, outward, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(
        id,
        name,
        input.description ?? "",
        JSON.stringify(content),
        approval,
        outward === undefined ? null : outward ? 1 : 0,
        now(),
      );
      return { id, version: 1 };
    }),

    updatePermit: write((actor, input: UpdatePermitInput) => {
      const row = permitRow(input.permitId);
      const id = String(row.id);
      const name =
        input.name === undefined ? String(row.name) : text(input.name, "허용 항목의 이름");
      const description = input.description ?? String(row.description);
      const before = contentOf(row);
      const content = input.content === undefined ? before : normalizeContent(input.content);
      const approval =
        input.approval === undefined ? (row.approval as Approval) : approvalOf(input.approval);
      const givenOutward = outwardOf(input.outward);
      const outward: boolean | null =
        givenOutward !== undefined ? givenOutward : row.outward === null ? null : row.outward === 1;
      if (opensOutside(content) && outward === null) {
        throw new RosterError(
          "outward_undeclared",
          `허용 항목 ${name}은(는) 네트워크를 열거나 추가 도구를 담고 있어 밖으로 쓰는 것인지 밝혀야 한다`,
          id,
        );
      }
      if (
        name !== row.name &&
        db
          .prepare("SELECT 1 FROM permits WHERE name = ? AND removed_at IS NULL AND id <> ?")
          .get(name, id)
      ) {
        throw new RosterError("duplicate_name", `허용 항목 ${name}이(가) 이미 있다`, name);
      }
      const contentChanged = JSON.stringify(content) !== JSON.stringify(before);
      const outwardBefore = row.outward === null ? null : row.outward === 1;
      const bump = contentChanged || approval !== row.approval || outward !== outwardBefore;
      const dropsGrants = approval === "each_use" || outward === true;
      if (contentChanged && !dropsGrants) {
        // 고친 내용이 부여받은 팀원의 다른 부여와 맞는지 본다. 맞지 않으면 거부하고 아무것도 바꾸지 않는다.
        const holders = db
          .prepare("SELECT teammate_id FROM grants WHERE permit_id = ? AND revoked_at IS NULL")
          .all(id);
        for (const holder of holders) {
          combineContents(grantedContents(String(holder.teammate_id), { id, content }));
        }
      }
      const version = Number(row.version) + (bump ? 1 : 0);
      db.prepare(
        "UPDATE permits SET name = ?, description = ?, content = ?, version = ?, approval = ?, outward = ? WHERE id = ?",
      ).run(
        name,
        description,
        JSON.stringify(content),
        version,
        approval,
        outward === null ? null : outward ? 1 : 0,
        id,
      );
      if (dropsGrants) {
        revokeAllOf(id, actor);
      }
      return { version };
    }),

    removePermit: write((actor, input: { readonly permitId: string }) => {
      const row = permitRow(input.permitId);
      revokeAllOf(String(row.id), actor);
      db.prepare("UPDATE permits SET removed_at = ? WHERE id = ?").run(now(), String(row.id));
    }),

    listPermits: () =>
      inRead(opened(), () =>
        db
          .prepare("SELECT * FROM permits WHERE removed_at IS NULL ORDER BY created_at, rowid")
          .all()
          .map(
            (row): PermitView => ({
              id: String(row.id),
              name: String(row.name),
              description: String(row.description),
              content: contentOf(row),
              version: Number(row.version),
              approval: row.approval as Approval,
              outward: row.outward === null ? null : row.outward === 1,
              grantees: db
                .prepare(
                  "SELECT teammate_id FROM grants WHERE permit_id = ? AND revoked_at IS NULL ORDER BY position",
                )
                .all(String(row.id))
                .map((grant) => String(grant.teammate_id)),
            }),
          ),
      ),

    addTeammate: write((actor, input: AddTeammateInput) => {
      const name = text(input.name, "팀원의 이름");
      const role = text(input.role, "팀원의 역할");
      const execution = executionOf(input.execution);
      if (db.prepare("SELECT 1 FROM teammates WHERE name = ?").get(name)) {
        throw new RosterError("duplicate_name", `팀원 ${name}이(가) 이미 있다`, name);
      }
      const id = newId();
      db.prepare(
        `INSERT INTO teammates (id, name, role, execution, created_by, created_at, position)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        name,
        role,
        JSON.stringify(execution),
        actorText(actor),
        now(),
        nextPosition("teammates"),
      );
      for (const guideline of input.guidelines ?? []) {
        addGuidelineRow(actor, id, text(guideline, "지침"), "initial");
      }
      for (const permitId of input.permits ?? []) {
        grantOne(actor, id, permitId);
      }
      return { id };
    }),

    updateTeammate: write((_actor, input: UpdateTeammateInput) => {
      const row = teammateRow(input.teammateId);
      const name = input.name === undefined ? String(row.name) : text(input.name, "팀원의 이름");
      if (name !== row.name && db.prepare("SELECT 1 FROM teammates WHERE name = ?").get(name)) {
        throw new RosterError("duplicate_name", `팀원 ${name}이(가) 이미 있다`, name);
      }
      const role = input.role === undefined ? String(row.role) : text(input.role, "팀원의 역할");
      const execution =
        input.execution === undefined
          ? String(row.execution)
          : JSON.stringify(executionOf(input.execution));
      db.prepare("UPDATE teammates SET name = ?, role = ?, execution = ? WHERE id = ?").run(
        name,
        role,
        execution,
        String(row.id),
      );
    }),

    listTeammates: (filter = {}) =>
      inRead(opened(), () =>
        db
          .prepare(
            `SELECT * FROM teammates ${filter.includeRetired ? "" : "WHERE retired = 0"} ORDER BY position`,
          )
          .all()
          .map(summaryOf),
      ),

    getTeammate: (teammateId) =>
      inRead(opened(), () => {
        const row = db.prepare("SELECT * FROM teammates WHERE id = ?").get(teammateId);
        if (row === undefined) {
          return null;
        }
        const guidelines = guidelinesOf(teammateId);
        return {
          ...summaryOf(row),
          guidelines: guidelines.filter((item) => item.retiredAt === null),
          retiredGuidelines: guidelines.filter((item) => item.retiredAt !== null),
        };
      }),

    grant: write((actor, input: GrantInput) => ({
      grantId: grantOne(actor, input.teammateId, input.permitId),
    })),

    revoke: write((actor, input: GrantInput) => {
      teammateRow(input.teammateId);
      db.prepare(
        "UPDATE grants SET revoked_at = ?, revoked_by = ? WHERE teammate_id = ? AND permit_id = ? AND revoked_at IS NULL",
      ).run(now(), actorText(actor), input.teammateId, input.permitId);
    }),

    addGuideline: write((actor, input: AddGuidelineInput) => {
      teammateRow(input.teammateId);
      return { id: addGuidelineRow(actor, input.teammateId, text(input.text, "지침"), "user") };
    }),

    retireGuideline: write((actor, input: { readonly guidelineId: string }) => {
      const changed = db
        .prepare(
          "UPDATE guidelines SET retired_at = ?, retired_by = ? WHERE id = ? AND retired_at IS NULL",
        )
        .run(now(), actorText(actor), String(input.guidelineId));
      if (
        Number(changed.changes) !== 1 &&
        !db.prepare("SELECT 1 FROM guidelines WHERE id = ?").get(String(input.guidelineId))
      ) {
        throw new RosterError("not_found", `지침 ${String(input.guidelineId)}이(가) 없다`);
      }
    }),

    brief: (teammateId) =>
      inRead(opened(), () => {
        const row = teammateRow(teammateId);
        const current = guidelinesOf(teammateId).filter((item) => item.retiredAt === null);
        const lines = [`역할: ${String(row.role)}`];
        if (current.length > 0) {
          lines.push("", "지침:", ...current.map((item) => `- ${item.text}`));
        }
        return lines.join("\n");
      }),

    permissions: (teammateId) =>
      inRead(opened(), () => {
        teammateRow(teammateId);
        return db
          .prepare(
            `SELECT grants.id AS grant_id, permits.id, permits.name, permits.version, permits.content
             FROM grants JOIN permits ON permits.id = grants.permit_id
             WHERE grants.teammate_id = ? AND grants.revoked_at IS NULL ORDER BY grants.position`,
          )
          .all(teammateId)
          .map(
            (row): PermissionView => ({
              grantId: String(row.grant_id),
              permitId: String(row.id),
              name: String(row.name),
              version: Number(row.version),
              content: contentOf(row),
            }),
          );
      }),

    combine: (contents) => combineContents(contents.map((content) => normalizeContent(content))),

    close: () => {
      if (db.isOpen) {
        db.close();
      }
    },
  };
}

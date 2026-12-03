// 설정 파일을 명부에 넣는다(`roster import`). JSON 하나에 허용 항목과 팀원을 적는다. 이름으로 맞춘다.
//
//   { "permits": [{ "name", "description"?, "content", "approval", "outward"? }],
//     "teammates": [{ "name", "role", "guidelines"?, "execution": { "agent", "model", "effort" }, "permits"?: [이름] }] }
//
// - 파일에 있는 허용 항목과 팀원은 파일대로 만들거나 고친다. 파일에 있는 팀원의 부여와 지침은 파일과 같게 맞춘다(파일에서
//   뺀 부여는 거두고, 파일에 없는 지금의 지침은 거두며, 없는 지침은 더한다).
// - 파일에 없는 허용 항목과 팀원은 건드리지 않고 알린다. 고친 허용 항목의 판본이 올라 파일에 없는 팀원이 영향을 받으면
//   그 팀원도 알린다.
// - 모양이 틀린 파일은 아무것도 쓰기 전에 거부한다(허용 항목마다 명부의 모양 검사를 미리 한다). 명부가 쓰기 하나를 거부하면 그 자리에서 멈추고 그때까지 한 것과
//   까닭을 알린다(명부의 쓰기는 하나씩이라 앞의 것은 남는다).
import { type Actor, checkPermitInput, type Roster } from "../teammates/index.ts";

export type PermitConfig = {
  readonly name: string;
  readonly description?: string;
  readonly content: Record<string, unknown>;
  readonly approval: "none" | "each_use";
  readonly outward?: boolean;
};

export type TeammateConfig = {
  readonly name: string;
  readonly role: string;
  readonly guidelines: readonly string[];
  readonly execution: { readonly agent: string; readonly model: string; readonly effort: string };
  readonly permits: readonly string[];
};

export type RosterConfig = {
  readonly permits: readonly PermitConfig[];
  readonly teammates: readonly TeammateConfig[];
};

export type ImportReport = {
  readonly created: { readonly permits: string[]; readonly teammates: string[] };
  readonly updated: { readonly permits: string[]; readonly teammates: string[] };
  /** 이번 넣기로 사라진 부여. 파일에서 빼서 거둔 것과 항목을 고쳐 명부가 같은 쓰기에서 거둔 것이다. "팀원 / 허용 항목" */
  readonly revoked: string[];
  /** 파일에 없어 건드리지 않은 것 */
  readonly untouched: { readonly permits: string[]; readonly teammates: string[] };
  /** 파일에 없는 팀원 가운데 판본이 오른 허용 항목을 부여받았거나 부여가 사라진 팀원 */
  readonly affected: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "" || /[\r\n]/.test(value)) {
    throw new Error(`${where}은(는) 비어 있지 않은 한 줄의 글이어야 한다`);
  }
  return value;
}

function only(value: Record<string, unknown>, keys: readonly string[], where: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      throw new Error(`${where}에 모르는 항목이 있다: ${key}`);
    }
  }
}

/** 목록 자리의 값. 항목을 아예 적지 않았을 때만 빈 목록이고, 적었는데 목록이 아니면(`null` 포함) 던진다 */
function listAt(value: Record<string, unknown>, key: string, where: string): unknown[] {
  if (!Object.hasOwn(value, key)) {
    return [];
  }
  const list = value[key];
  if (!Array.isArray(list)) {
    throw new Error(`${where}은(는) 목록이어야 한다`);
  }
  return list;
}

/** 설정 파일의 모양을 검사한다. 틀리면 무엇이 틀렸는지 밝혀 던진다 */
export function parseRosterConfig(raw: unknown, roster: Roster): RosterConfig {
  if (!isRecord(raw)) {
    throw new Error("설정 파일은 JSON 객체여야 한다");
  }
  only(raw, ["permits", "teammates"], "설정 파일");
  const permitsIn = listAt(raw, "permits", "permits");
  const teammatesIn = listAt(raw, "teammates", "teammates");
  const permits = permitsIn.map((item, index): PermitConfig => {
    const where = `permits[${index}]`;
    if (!isRecord(item)) {
      throw new Error(`${where}는 객체여야 한다`);
    }
    only(item, ["name", "description", "content", "approval", "outward"], where);
    if (!isRecord(item.content)) {
      throw new Error(`${where}.content는 객체여야 한다`);
    }
    if (item.approval !== "none" && item.approval !== "each_use") {
      throw new Error(`${where}.approval은 "none"이나 "each_use"여야 한다`);
    }
    if (item.outward !== undefined && typeof item.outward !== "boolean") {
      throw new Error(`${where}.outward는 true나 false여야 한다`);
    }
    // 명부가 쓰기에서 하는 모양 검사를 쓰기 전에 모든 항목에 한다. 하나라도 틀리면 아무것도 쓰지 않는다.
    try {
      checkPermitInput({
        name: item.name,
        content: item.content,
        approval: item.approval,
        outward: item.outward,
      });
    } catch (error) {
      throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (item.description !== undefined && typeof item.description !== "string") {
      throw new Error(`${where}.description은 글이어야 한다`);
    }
    return {
      name: text(item.name, `${where}.name`),
      ...(item.description === undefined ? {} : { description: item.description }),
      content: item.content,
      approval: item.approval,
      ...(item.outward === undefined ? {} : { outward: item.outward }),
    };
  });
  const permitNames = new Set<string>();
  for (const permit of permits) {
    if (permitNames.has(permit.name)) {
      throw new Error(`허용 항목 ${permit.name}이(가) 두 번 적혀 있다`);
    }
    permitNames.add(permit.name);
  }
  const existing = new Map(roster.listPermits().map((item) => [item.name, item]));
  const teammates = teammatesIn.map((item, index): TeammateConfig => {
    const where = `teammates[${index}]`;
    if (!isRecord(item)) {
      throw new Error(`${where}는 객체여야 한다`);
    }
    only(item, ["name", "role", "guidelines", "execution", "permits"], where);
    const execution = item.execution;
    if (!isRecord(execution)) {
      throw new Error(`${where}.execution은 객체여야 한다`);
    }
    only(execution, ["agent", "model", "effort"], `${where}.execution`);
    const guidelines = listAt(item, "guidelines", `${where}.guidelines`);
    const granted = listAt(item, "permits", `${where}.permits`);
    for (const name of granted) {
      const fromFile = permits.find((permit) => permit.name === name);
      const fromRoster = existing.get(String(name));
      if (fromFile === undefined && fromRoster === undefined) {
        throw new Error(`${where}가 부여할 허용 항목 ${String(name)}이(가) 파일에도 명부에도 없다`);
      }
      const approval = fromFile?.approval ?? fromRoster?.approval;
      const outward =
        fromFile !== undefined ? fromFile.outward === true : fromRoster?.outward === true;
      if (approval !== "none" || outward) {
        throw new Error(
          `${where}에 부여할 수 없는 허용 항목 ${String(name)}이(가) 있다(작업마다 승인이 필요하거나 밖으로 쓰는 것)`,
        );
      }
    }
    return {
      name: text(item.name, `${where}.name`),
      role: text(item.role, `${where}.role`),
      guidelines: guidelines.map((line, at) => text(line, `${where}.guidelines[${at}]`)),
      execution: {
        agent: text(execution.agent, `${where}.execution.agent`),
        model: text(execution.model, `${where}.execution.model`),
        effort: text(execution.effort, `${where}.execution.effort`),
      },
      permits: granted.map((name, at) => text(name, `${where}.permits[${at}]`)),
    };
  });
  const teammateNames = new Set<string>();
  for (const teammate of teammates) {
    if (teammateNames.has(teammate.name)) {
      throw new Error(`팀원 ${teammate.name}이(가) 두 번 적혀 있다`);
    }
    teammateNames.add(teammate.name);
  }
  return { permits, teammates };
}

/** 검사를 마친 설정을 명부에 넣는다. 두 번 넣어도 같은 명부다 */
export function importRoster(roster: Roster, actor: Actor, config: RosterConfig): ImportReport {
  const report: ImportReport = {
    created: { permits: [], teammates: [] },
    updated: { permits: [], teammates: [] },
    revoked: [],
    untouched: { permits: [], teammates: [] },
    affected: [],
  };
  const bumped = new Set<string>();
  // 넣기 전의 부여. 파일에서 빼서 거둔 것과 항목을 고쳐 명부가 같은 쓰기에서 거둔 것을 모두 찾는 데 쓴다.
  const grantsBefore = roster.listTeammates({ includeRetired: true }).flatMap((teammate) =>
    teammate.grants.map((grant) => ({
      teammate: teammate.name,
      grantId: grant.grantId,
      permit: grant.permitName,
    })),
  );
  for (const permit of config.permits) {
    const current = roster.listPermits().find((item) => item.name === permit.name);
    if (current === undefined) {
      roster.addPermit(actor, permit);
      report.created.permits.push(permit.name);
      continue;
    }
    const { version } = roster.updatePermit(actor, {
      permitId: current.id,
      description: permit.description ?? "",
      content: permit.content,
      approval: permit.approval,
      ...(permit.outward === undefined ? {} : { outward: permit.outward }),
    });
    const after = roster.listPermits().find((item) => item.id === current.id);
    if (version !== current.version || after?.description !== current.description) {
      report.updated.permits.push(permit.name);
    }
    if (version !== current.version) {
      bumped.add(current.id);
    }
  }
  const permitIdOf = (name: string): string => {
    const found = roster.listPermits().find((item) => item.name === name);
    if (found === undefined) {
      throw new Error(`허용 항목 ${name}이(가) 명부에 없다`);
    }
    return found.id;
  };
  for (const teammate of config.teammates) {
    const current = roster
      .listTeammates({ includeRetired: true })
      .find((item) => item.name === teammate.name);
    const wanted = teammate.permits.map(permitIdOf);
    if (current === undefined) {
      roster.addTeammate(actor, {
        name: teammate.name,
        role: teammate.role,
        execution: teammate.execution,
        guidelines: teammate.guidelines,
        permits: wanted,
      });
      report.created.teammates.push(teammate.name);
      continue;
    }
    let changed = false;
    if (
      current.role !== teammate.role ||
      JSON.stringify(current.execution) !== JSON.stringify(teammate.execution)
    ) {
      roster.updateTeammate(actor, {
        teammateId: current.id,
        role: teammate.role,
        execution: teammate.execution,
      });
      changed = true;
    }
    for (const grant of current.grants) {
      if (!wanted.includes(grant.permitId)) {
        roster.revoke(actor, { teammateId: current.id, permitId: grant.permitId });
        changed = true;
      }
    }
    for (const permitId of wanted) {
      if (!current.grants.some((grant) => grant.permitId === permitId)) {
        roster.grant(actor, { teammateId: current.id, permitId });
        changed = true;
      }
    }
    const view = roster.getTeammate(current.id);
    for (const guideline of view?.guidelines ?? []) {
      if (!teammate.guidelines.includes(guideline.text)) {
        roster.retireGuideline(actor, { guidelineId: guideline.id });
        changed = true;
      }
    }
    const kept = new Set((view?.guidelines ?? []).map((item) => item.text));
    for (const line of teammate.guidelines) {
      if (!kept.has(line)) {
        roster.addGuideline(actor, { teammateId: current.id, text: line });
        changed = true;
      }
    }
    if (changed) {
      report.updated.teammates.push(teammate.name);
    }
  }
  const filePermits = new Set(config.permits.map((item) => item.name));
  const fileTeammates = new Set(config.teammates.map((item) => item.name));
  const teammates = roster.listTeammates({ includeRetired: true });
  const alive = new Set(teammates.flatMap((item) => item.grants.map((grant) => grant.grantId)));
  for (const grant of grantsBefore) {
    if (alive.has(grant.grantId)) {
      continue;
    }
    report.revoked.push(`${grant.teammate} / ${grant.permit}`);
    if (!fileTeammates.has(grant.teammate) && !report.affected.includes(grant.teammate)) {
      report.affected.push(grant.teammate);
    }
  }
  for (const permit of roster.listPermits()) {
    if (!filePermits.has(permit.name)) {
      report.untouched.permits.push(permit.name);
    }
    if (bumped.has(permit.id)) {
      for (const teammateId of permit.grantees) {
        const name = teammates.find((item) => item.id === teammateId)?.name;
        if (name !== undefined && !fileTeammates.has(name) && !report.affected.includes(name)) {
          report.affected.push(name);
        }
      }
    }
  }
  for (const teammate of teammates) {
    if (!fileTeammates.has(teammate.name)) {
      report.untouched.teammates.push(teammate.name);
    }
  }
  return report;
}

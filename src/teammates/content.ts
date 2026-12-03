// 허용 항목의 내용을 검사해 정규 모양으로 바꾸고, 여러 내용을 권한 범위 하나로 합친다(스펙의 "합치기" 표).
import { isAbsolute } from "node:path";
import { RosterError } from "./errors.ts";
import type { EnvRef, PermitContentInput, PermitTool, Scope, ToolConnection } from "./types.ts";

/** 다섯 항목이 모두 빈 범위 */
export const EMPTY_SCOPE: Scope = {
  read: [],
  write: [],
  commands: "none",
  network: "none",
  tools: [],
};

function bad(message: string): RosterError {
  return new RosterError("invalid_argument", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function envRef(value: unknown, where: string): EnvRef {
  if (
    isRecord(value) &&
    Object.keys(value).length === 1 &&
    typeof value.env === "string" &&
    value.env.trim() !== ""
  ) {
    return { env: value.env };
  }
  throw new RosterError(
    "secret_literal",
    `${where}에는 값을 적지 않고 { "env": "이름" } 모양으로 환경 변수를 가리켜야 한다`,
    where,
  );
}

function envMap(value: unknown, where: string): Record<string, EnvRef> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw bad(`${where}는 이름에서 값으로 가는 객체여야 한다`);
  }
  const out: Record<string, EnvRef> = {};
  for (const key of Object.keys(value).sort()) {
    out[key] = envRef(value[key], `${where}.${key}`);
  }
  return out;
}

function connectionOf(value: unknown, where: string): ToolConnection {
  if (!isRecord(value)) {
    throw bad(`${where}의 연결 설정이 객체가 아니다`);
  }
  if (value.type === "stdio") {
    if (typeof value.command !== "string" || value.command.trim() === "") {
      throw bad(`${where}의 command가 비어 있다`);
    }
    const args = value.args ?? [];
    if (!Array.isArray(args)) {
      throw bad(`${where}의 args는 목록이어야 한다`);
    }
    const connection: ToolConnection = {
      type: "stdio",
      command: value.command,
      args: args.map((arg, index) => envRef(arg, `${where}.args[${index}]`)),
      env: envMap(value.env, `${where}.env`),
    };
    return connection;
  }
  if (value.type === "http") {
    if (typeof value.url !== "string" || value.url.trim() === "") {
      throw bad(`${where}의 url이 비어 있다`);
    }
    return { type: "http", url: value.url, headers: envMap(value.headers, `${where}.headers`) };
  }
  throw bad(`${where}의 연결 설정의 type은 stdio나 http여야 한다`);
}

function folders(value: unknown, where: string): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw bad(`${where}는 폴더의 목록이어야 한다`);
  }
  for (const folder of value) {
    if (typeof folder !== "string" || !isAbsolute(folder)) {
      throw bad(`${where}의 폴더는 절대 경로여야 한다: ${String(folder)}`);
    }
  }
  return [...new Set(value as string[])].sort();
}

function network(value: unknown): Scope["network"] {
  if (value === undefined || value === "none") {
    return "none";
  }
  if (value === "any") {
    return "any";
  }
  if (!Array.isArray(value)) {
    throw bad('network는 "none", "any", 도메인의 목록 가운데 하나여야 한다');
  }
  const domains = value.map((domain) => {
    if (typeof domain !== "string" || domain.trim() === "") {
      throw bad("network의 도메인이 비어 있다");
    }
    return domain.toLowerCase();
  });
  return domains.length === 0 ? "none" : [...new Set(domains)].sort();
}

/** 허용 항목의 내용을 검사해 정규 모양(다섯 항목, 정렬)으로 바꾼다. */
export function normalizeContent(input: unknown): Scope {
  if (!isRecord(input)) {
    throw bad("허용 항목의 내용은 객체여야 한다");
  }
  const known = new Set(["read", "write", "commands", "network", "tools"]);
  for (const key of Object.keys(input)) {
    if (!known.has(key)) {
      throw bad(`허용 항목의 내용에 모르는 항목이 있다: ${key}`);
    }
  }
  const given = input as PermitContentInput;
  const commands = given.commands ?? "none";
  if (commands !== "none" && commands !== "sandboxed") {
    throw bad('commands는 "none"이나 "sandboxed"여야 한다');
  }
  const toolsIn = (input.tools ?? []) as unknown;
  if (!Array.isArray(toolsIn)) {
    throw bad("tools는 목록이어야 한다");
  }
  const tools: PermitTool[] = toolsIn.map((tool, index) => {
    if (!isRecord(tool) || typeof tool.name !== "string" || tool.name.trim() === "") {
      throw bad(`tools[${index}]의 이름이 비어 있다`);
    }
    return { name: tool.name, connection: connectionOf(tool.connection, `tools.${tool.name}`) };
  });
  return {
    read: folders(input.read, "read"),
    write: folders(input.write, "write"),
    commands,
    network: network(input.network),
    tools: mergeTools([tools]),
  };
}

/** 네트워크를 열거나 추가 도구를 담은 내용인지. 이런 항목은 밖으로 쓰는 것인지 밝혀야 한다 */
export function opensOutside(content: Scope): boolean {
  return content.network !== "none" || content.tools.length > 0;
}

/** 도구를 이름으로 모은다. 이름이 같고 연결 설정이 다르면 거부한다. 이름 순이다 */
function mergeTools(groups: readonly (readonly PermitTool[])[]): PermitTool[] {
  const byName = new Map<string, PermitTool>();
  for (const group of groups) {
    for (const tool of group) {
      const seen = byName.get(tool.name);
      if (seen === undefined) {
        byName.set(tool.name, tool);
      } else if (JSON.stringify(seen.connection) !== JSON.stringify(tool.connection)) {
        throw new RosterError(
          "incompatible_tools",
          `이름이 같은 추가 도구 ${tool.name}의 연결 설정이 달라 합칠 수 없다`,
          tool.name,
        );
      }
    }
  }
  return [...byName.keys()].sort().map((name) => byName.get(name) as PermitTool);
}

/** 허용 항목 여럿의 내용을 권한 범위 하나로 합친다. 순서와 무관하다. 항목이 없으면 빈 범위다 */
export function combineContents(contents: readonly Scope[]): Scope {
  const read = new Set<string>();
  const write = new Set<string>();
  let sandboxed = false;
  let any = false;
  const domains = new Set<string>();
  for (const content of contents) {
    for (const folder of content.read) {
      read.add(folder);
    }
    for (const folder of content.write) {
      write.add(folder);
    }
    sandboxed ||= content.commands === "sandboxed";
    if (content.network === "any") {
      any = true;
    } else if (content.network !== "none") {
      for (const domain of content.network) {
        domains.add(domain.toLowerCase());
      }
    }
  }
  return {
    read: [...read].sort(),
    write: [...write].sort(),
    commands: sandboxed ? "sandboxed" : "none",
    network: any ? "any" : domains.size === 0 ? "none" : [...domains].sort(),
    tools: mergeTools(contents.map((content) => content.tools)),
  };
}

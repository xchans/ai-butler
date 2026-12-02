// 권한 범위의 정규 형태, 보호하는 폴더의 검사, 연결 설정의 환경 변수 채우기, 지원 표의 줄 찾기.
// 구동기와 무관한 규칙이다. 파일 시스템을 읽는 부분(실제 경로로 풀기)은 `realPathOf`에만 있고, 견주는 부분은 순수 함수다.
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { RuntimeError } from "./errors.ts";
import type { ConnectionValue, Scope, ScopeNetwork, ScopeTool, ToolConnection } from "./types.ts";

/** 심볼릭 링크를 따라가는 횟수의 한계. 넘으면 고리로 본다. */
const MAX_LINKS = 40;

function codeOf(error: unknown): string | undefined {
  return (error as { code?: unknown }).code as string | undefined;
}

/**
 * 절대 경로를 실제 경로로 푼다. 운영체제가 경로를 따라가는 차례 그대로, 앞에서부터 성분 하나씩 푼다. 심볼릭 링크를
 * 만나면 그 자리에서 링크가 가리키는 곳으로 옮겨 간 뒤 다음 성분을 잇는다. 그래서 `링크/..`는 링크가 가리키는 곳의
 * 부모다(글자로 먼저 접어 링크의 부모로 보지 않는다). 있는 성분은 운영체제가 아는 표기(대소문자 포함)로 바꾼다. 아직
 * 없는 끝부분은 적힌 그대로 붙인다. 가리키는 곳이 없는 심볼릭 링크도 그 링크가 가리키는 곳으로 푼다. 그래서 보호하는
 * 폴더 안을 가리키는 링크는 그 폴더가 아직 없어도 그 안으로 풀린다. 없는 성분 뒤의 `..`, 파일 뒤에 이어진 성분처럼
 * 운영체제가 풀 수 없는 경로는 `invalid_argument`로 거부한다.
 */
export function realPathOf(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new RuntimeError("invalid_argument", `범위의 경로는 절대 경로여야 한다: ${path}`, path);
  }
  if (path.includes("\0")) {
    throw new RuntimeError("invalid_argument", `경로에 NUL이 들어 있다: ${path}`, path);
  }
  return walk("/", path, { links: 0 }, path).path;
}

function componentsOf(path: string): string[] {
  return path.split("/").filter((part) => part !== "");
}

/**
 * `base`(실제 경로)에서 `rest`의 성분을 차례로 따라간다. 끝이 있는지와 폴더인지도 돌려준다. 있는 것이 폴더가 아닌데
 * 뒤에 성분(`.`, `..`, 이름)이나 끝 슬래시가 더 있으면, 운영체제가 ENOTDIR로 답할 경로이므로 거부한다. 파일을
 * 가리키는 링크 뒤도 같다.
 */
function walk(
  base: string,
  rest: string,
  count: { links: number },
  given: string,
): { readonly path: string; readonly exists: boolean; readonly isDir: boolean } {
  const fail = (why: string) =>
    new RuntimeError("invalid_argument", `경로를 풀지 못했다(${why}): ${given}`, given);
  let current = realpathSync.native(base);
  let exists = true;
  let isDir = true;
  const needDir = () => {
    if (exists && !isDir) {
      throw fail("ENOTDIR");
    }
  };
  for (const part of componentsOf(rest)) {
    needDir();
    if (part === ".") {
      continue;
    }
    if (part === "..") {
      if (!exists) {
        throw fail("없는 폴더의 부모");
      }
      current = dirname(current);
      isDir = true;
      continue;
    }
    const next = join(current, part);
    if (!exists) {
      current = next;
      continue;
    }
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(next);
    } catch (error) {
      const code = codeOf(error);
      if (code === "ENOENT") {
        exists = false;
        current = next;
        continue;
      }
      throw fail(code ?? "알 수 없음");
    }
    if (stats.isSymbolicLink()) {
      count.links += 1;
      if (count.links > MAX_LINKS) {
        throw new RuntimeError("invalid_argument", `심볼릭 링크가 고리를 이룬다: ${given}`, given);
      }
      const target = readlinkSync(next);
      const followed = walk(isAbsolute(target) ? "/" : current, target, count, given);
      current = followed.path;
      exists = followed.exists;
      isDir = followed.isDir;
      continue;
    }
    current = realpathSync.native(next);
    isDir = stats.isDirectory();
  }
  if (rest.length > 1 && rest.endsWith("/")) {
    needDir();
  }
  return { path: current, exists, isDir };
}

/** `child`가 `parent`와 같거나 그 안인지. 둘 다 실제 경로로 푼 것이다. */
export function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** 겹치는 경로를 지운다. 다른 경로 안에 있는 것과 같은 것은 바깥 하나만 남기고 정렬한다. */
function withoutOverlaps(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort();
  return sorted.filter((path) => !sorted.some((other) => other !== path && isWithin(other, path)));
}

function assertString(value: unknown, what: string): asserts value is string {
  if (typeof value !== "string" || value === "") {
    throw new RuntimeError("invalid_argument", `${what}은 빈 글이 아니어야 한다`);
  }
}

function normalizeValue(value: ConnectionValue, what: string): ConnectionValue {
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, "env") ||
    typeof value.env !== "string" ||
    value.env === ""
  ) {
    throw new RuntimeError(
      "invalid_argument",
      `${what}의 값은 글이거나 { "env": "이름" }이어야 한다`,
    );
  }
  return { env: value.env };
}

/** 이름순으로 다시 세운 값의 표. 표기만 다른 두 표가 같은 값이 되게 한다. */
function normalizeValues(
  values: { readonly [name: string]: ConnectionValue } | undefined,
  what: string,
): { [name: string]: ConnectionValue } | undefined {
  if (values === undefined) {
    return undefined;
  }
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new RuntimeError("invalid_argument", `${what}은 이름과 값의 표여야 한다`);
  }
  // 이름이 `__proto__`여도 그 이름의 칸으로 남도록 Object.fromEntries로 만든다.
  return Object.fromEntries(
    Object.keys(values)
      .sort()
      .map((name) => [name, normalizeValue(values[name] as ConnectionValue, `${what}의 ${name}`)]),
  );
}

function normalizeConnection(connection: ToolConnection, tool: string): ToolConnection {
  if (typeof connection !== "object" || connection === null) {
    throw new RuntimeError("invalid_argument", `도구 ${tool}의 연결 설정이 없다`);
  }
  if (connection.type === "stdio") {
    assertString(connection.command, `도구 ${tool}의 명령`);
    const args = connection.args;
    if (
      args !== undefined &&
      (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
    ) {
      throw new RuntimeError("invalid_argument", `도구 ${tool}의 인자는 글의 목록이어야 한다`);
    }
    const env = normalizeValues(connection.env, `도구 ${tool}의 환경 변수`);
    return {
      type: "stdio",
      command: connection.command,
      ...(args !== undefined ? { args: [...args] } : {}),
      ...(env !== undefined ? { env } : {}),
    };
  }
  if (connection.type === "http") {
    assertString(connection.url, `도구 ${tool}의 주소`);
    const headers = normalizeValues(connection.headers, `도구 ${tool}의 헤더`);
    return {
      type: "http",
      url: connection.url,
      ...(headers !== undefined ? { headers } : {}),
    };
  }
  throw new RuntimeError("invalid_argument", `도구 ${tool}의 연결 방식은 stdio나 http여야 한다`);
}

/**
 * 도메인으로 받는 꼴. 영어 소문자, 숫자, `-`로 된 이름을 `.`으로 이은 호스트 이름이다(RFC 1123). 별표 같은 패턴, 포트,
 * 끝의 점, 밑줄은 받지 않는다. 도메인은 적힌 이름 그대로만 허용하고 하위 도메인을 포함하지 않는다.
 */
const HOST_NAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * 권한 규칙과 샌드박스의 경로에서 패턴으로 읽히는 글자. 이 글자가 든 폴더는 글자 그대로 적을 수 없으므로 받지 않는다.
 */
const PATTERN_CHARS = /[*?[\]{}()!\\]/;

/** 경로에 권한 규칙의 패턴 글자나 제어 문자가 들어 있는지. */
export function hasPatternChars(path: string): boolean {
  return PATTERN_CHARS.test(path) || [...path].some((char) => char < " " || char === "\x7f");
}

function normalizeNetwork(network: ScopeNetwork): ScopeNetwork {
  if (network === "none" || network === "any") {
    return network;
  }
  if (!Array.isArray(network) || network.length === 0) {
    throw new RuntimeError(
      "invalid_argument",
      "범위의 네트워크는 none, any, 또는 도메인이 하나 이상인 목록이어야 한다",
      "network",
    );
  }
  const domains = network.map((domain) => {
    assertString(domain, "도메인");
    const lower = domain.toLowerCase();
    if (!HOST_NAME.test(lower)) {
      throw new RuntimeError(
        "invalid_argument",
        `도메인은 호스트 이름 꼴이어야 한다(별표, 포트, 경로를 넣지 않는다): ${domain}`,
        "network",
      );
    }
    return lower;
  });
  return [...new Set(domains)].sort();
}

function normalizePaths(
  paths: readonly string[],
  item: "read" | "write",
  resolve: (path: string) => string,
): string[] {
  if (!Array.isArray(paths)) {
    throw new RuntimeError(
      "invalid_argument",
      `범위의 ${item}은 폴더 경로의 목록이어야 한다`,
      item,
    );
  }
  return withoutOverlaps(
    paths.map((path) => {
      assertString(path, `범위의 ${item} 경로`);
      const real = resolve(path);
      if (hasPatternChars(path) || hasPatternChars(real)) {
        throw new RuntimeError(
          "invalid_argument",
          `범위의 ${item} 폴더 이름에 권한 규칙의 패턴 글자가 들어 있다: ${path}`,
          path,
        );
      }
      return real;
    }),
  );
}

/**
 * 범위의 정규 형태. 경로는 실제 경로로 풀어 정렬하고 겹치는 것을 지우며, 도메인은 소문자로 바꿔 정렬하고, 도구는
 * 이름으로 정렬한다. 순서와 표기만 다른 두 범위는 같은 값이 된다. 연결 설정의 `{ "env": "이름" }`은 그대로 두고 값을
 * 읽지 않는다. 그래서 그 환경 변수가 없는 곳에서도 범위를 견줄 수 있다. 모양이 계약과 다르면 `invalid_argument`다.
 */
export function normalizeScope(scope: Scope): Scope {
  return normalizeScopeWith(scope, realPathOf);
}

/**
 * `normalizeScope`와 같되 경로를 실제 경로로 푸는 함수를 받는다. 런타임은 경로마다 한 번만 풀어 그 결과를 검사와
 * 보관과 구동기에 함께 쓰려고 이것을 부른다. 공개 계약이 아니다.
 */
export function normalizeScopeWith(scope: Scope, resolve: (path: string) => string): Scope {
  if (typeof scope !== "object" || scope === null) {
    throw new RuntimeError("invalid_argument", "범위가 없다");
  }
  if (scope.commands !== "none" && scope.commands !== "sandboxed") {
    throw new RuntimeError(
      "invalid_argument",
      "범위의 명령 실행은 none이나 sandboxed여야 한다",
      "commands",
    );
  }
  if (!Array.isArray(scope.tools)) {
    throw new RuntimeError("invalid_argument", "범위의 도구는 목록이어야 한다", "tools");
  }
  const tools: ScopeTool[] = scope.tools.map((tool) => {
    assertString(tool?.name, "도구의 이름");
    return { name: tool.name, connection: normalizeConnection(tool.connection, tool.name) };
  });
  tools.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (let index = 1; index < tools.length; index += 1) {
    if (tools[index]?.name === tools[index - 1]?.name) {
      throw new RuntimeError(
        "invalid_argument",
        `범위에 같은 이름의 도구가 둘 있다: ${tools[index]?.name}`,
        "tools",
      );
    }
  }
  return {
    read: normalizePaths(scope.read, "read", resolve),
    write: normalizePaths(scope.write, "write", resolve),
    commands: scope.commands,
    network: normalizeNetwork(scope.network),
    tools,
  };
}

/**
 * 범위의 폴더가 보호하는 폴더에 닿는지 견준다. 보호하는 폴더와 같거나, 그 안에 있거나, 그것을 품고 있으면 닿는 것이다.
 * 경로는 모두 실제 경로로 푼 것이어야 한다. 대소문자만 다른 경로는 같은 것으로 본다. 대소문자를 가리지 않는 파일
 * 시스템에서 표기만 바꿔 빠져나가지 못하게 하려는 것이고, 그 탓에 더 거부하는 쪽으로만 틀린다.
 * 닿는 것이 없으면 null, 있으면 범위의 폴더와 보호하는 폴더를 돌려준다.
 */
export function findProtectedTouch(
  folders: readonly { readonly given: string; readonly real: string }[],
  protectedDirs: readonly string[],
): { readonly folder: string; readonly protectedDir: string } | null {
  for (const folder of folders) {
    const real = folder.real.toLowerCase();
    for (const dir of protectedDirs) {
      const guarded = dir.toLowerCase();
      if (isWithin(guarded, real) || isWithin(real, guarded)) {
        return { folder: folder.given, protectedDir: dir };
      }
    }
  }
  return null;
}

/**
 * 범위의 폴더가 보호하는 폴더에 닿으면 `protected_path`로 거부한다. 보호하는 폴더는 `AI_BUTLER_HOME`과 넘겨받은 개인
 * 설정 폴더들이고, 어느 것에 닿아도 거부한다. 다른 작업의 작업 폴더는 `AI_BUTLER_HOME` 안이므로 여기에 걸린다.
 * 범위의 폴더와 보호하는 폴더를 모두 실제 경로로 풀어(심볼릭 링크를 따라가) 견준다. `target`은 범위에 적힌 폴더다.
 */
export function checkProtectedPaths(input: {
  readonly scope: Pick<Scope, "read" | "write">;
  readonly butlerHome: string;
  readonly personalDirs: readonly string[];
}): void {
  const folders = [...input.scope.read, ...input.scope.write].map((given) => ({
    given,
    real: realPathOf(given),
  }));
  checkProtectedFolders({
    folders,
    butlerHome: input.butlerHome,
    personalDirs: input.personalDirs,
  });
}

/**
 * `checkProtectedPaths`와 같되 범위의 폴더를 이미 실제 경로로 푼 짝(적힌 폴더와 실제 경로)으로 받는다. 런타임은 범위를
 * 정규 형태로 바꿀 때 푼 그 실제 경로로 검사해, 검사한 값과 구동기에 넘기는 값이 같게 한다.
 */
export function checkProtectedFolders(input: {
  readonly folders: readonly { readonly given: string; readonly real: string }[];
  readonly butlerHome: string;
  readonly personalDirs: readonly string[];
}): void {
  const protectedDirs = [input.butlerHome, ...input.personalDirs].map((dir) => realPathOf(dir));
  const touch = findProtectedTouch(input.folders, protectedDirs);
  if (touch !== null) {
    throw new RuntimeError(
      "protected_path",
      `범위의 폴더 ${touch.folder}가 보호하는 폴더 ${touch.protectedDir}에 닿는다`,
      touch.folder,
    );
  }
}

function fillValue(
  value: ConnectionValue,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (typeof value === "string") {
    return value;
  }
  // 환경의 자기 칸에 든 글만 읽는다. `toString`처럼 물려받은 이름은 없는 것이다.
  const filled = Object.hasOwn(env, value.env) ? env[value.env] : undefined;
  if (typeof filled !== "string") {
    throw new RuntimeError(
      "missing_env",
      `연결 설정이 가리키는 환경 변수 ${value.env}가 없다`,
      value.env,
    );
  }
  return filled;
}

function fillValues(
  values: { readonly [name: string]: ConnectionValue } | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { [name: string]: string } | undefined {
  if (values === undefined) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, fillValue(value, env)]),
  );
}

/** 값을 채운 연결 설정. 세션을 띄울 때 넘기기만 하고 어디에도 저장하지 않는다. */
export type FilledConnection =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: { readonly [name: string]: string };
    }
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers?: { readonly [name: string]: string };
    };

/**
 * 도구의 연결 설정에서 `{ "env": "이름" }`을 환경에서 읽어 채운다. 없으면 `missing_env`이고 `target`은 그 이름이다.
 * 채운 값은 돌려주기만 하고 저장하지 않는다. 오류의 글에는 이름만 넣고 값은 넣지 않는다.
 */
export function fillToolEnv(
  tools: readonly ScopeTool[],
  env: Readonly<Record<string, string | undefined>>,
): { readonly name: string; readonly connection: FilledConnection }[] {
  return tools.map((tool) => {
    const connection = tool.connection;
    if (connection.type === "stdio") {
      const filled = fillValues(connection.env, env);
      return {
        name: tool.name,
        connection: {
          type: "stdio",
          command: connection.command,
          ...(connection.args !== undefined ? { args: [...connection.args] } : {}),
          ...(filled !== undefined ? { env: filled } : {}),
        },
      };
    }
    const headers = fillValues(connection.headers, env);
    return {
      name: tool.name,
      connection: {
        type: "http",
        url: connection.url,
        ...(headers !== undefined ? { headers } : {}),
      },
    };
  });
}

/** 지원 표의 한 줄. 명령 실행의 값, 네트워크의 종류, 추가 도구가 있는지, 더 읽거나 쓸 폴더가 있는지의 조합이다. */
export type SupportRow = {
  readonly commands: "none" | "sandboxed";
  readonly network: "none" | "domains" | "any";
  readonly tools: boolean;
  readonly folders: boolean;
};

/** 지원 표에 맞지 않을 때 밝히는 항목. 범위의 항목 이름이다. */
export type ScopeItem = "commands" | "network" | "tools" | "read" | "write";

/** 범위를 지원 표의 줄과 같은 꼴로 옮긴다. */
export function supportShapeOf(scope: Scope): SupportRow {
  return {
    commands: scope.commands,
    network: Array.isArray(scope.network) ? "domains" : (scope.network as "none" | "any"),
    tools: scope.tools.length > 0,
    folders: scope.read.length > 0 || scope.write.length > 0,
  };
}

/**
 * 범위에 맞는 지원 표의 줄을 찾는다. 맞는 줄이 없으면 어느 항목 때문인지 돌려준다. 항목을 명령 실행, 네트워크, 추가
 * 도구, 폴더의 차례로 보며 남은 줄을 좁혀 가고, 남은 줄이 처음으로 없어지게 한 항목을 밝힌다. 그래서 항목 하나하나는
 * 표에 있어도 그 조합이 없으면 마지막에 어긋난 항목으로 거부된다. 폴더 항목은 범위에 더 읽을 폴더가 있으면 `read`,
 * 그 밖에는 `write`로 밝힌다.
 */
export function matchSupport(
  scope: Scope,
  table: readonly SupportRow[],
):
  | { readonly ok: true; readonly row: SupportRow }
  | { readonly ok: false; readonly item: ScopeItem } {
  const shape = supportShapeOf(scope);
  const folderItem: ScopeItem = scope.read.length > 0 ? "read" : "write";
  const steps: [keyof SupportRow, ScopeItem][] = [
    ["commands", "commands"],
    ["network", "network"],
    ["tools", "tools"],
    ["folders", folderItem],
  ];
  let rows = [...table];
  for (const [key, item] of steps) {
    rows = rows.filter((row) => row[key] === shape[key]);
    if (rows.length === 0) {
      return { ok: false, item };
    }
  }
  return { ok: true, row: rows[0] as SupportRow };
}

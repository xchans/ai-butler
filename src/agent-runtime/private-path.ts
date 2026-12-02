// 보관과 제출함의 권한. 폴더는 0700, 파일은 0600이다. 새로 만들 때 주는 권한은 이미 있는 것에 닿지 않으므로, 열 때마다
// 이미 있는 것의 권한을 보고 넓으면 좁힌다. 좁힌 뒤에도 넓거나 주인이 지금 사용자가 아니면 쓰지 않는다.
import { chmodSync, lstatSync } from "node:fs";

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

function codeOf(error: unknown): string | undefined {
  return (error as { code?: unknown }).code as string | undefined;
}

/**
 * 이미 있는 폴더나 파일의 권한이 `mode`보다 넓으면 `mode`로 좁힌다. 없으면 아무것도 하지 않고 false다. 심볼릭 링크,
 * 기대한 종류가 아닌 것, 주인이 지금 사용자가 아닌 것, 좁힌 뒤에도 넓은 것은 오류다.
 */
export function narrowPrivate(path: string, kind: "dir" | "file"): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
  const mode = kind === "dir" ? PRIVATE_DIR_MODE : PRIVATE_FILE_MODE;
  if (kind === "dir" ? !stat.isDirectory() : !stat.isFile()) {
    throw new Error(
      `${path}가 ${kind === "dir" ? "폴더" : "파일"}가 아니다(심볼릭 링크도 받지 않는다)`,
    );
  }
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`${path}의 주인(${stat.uid})이 지금 사용자(${uid})가 아니어서 쓰지 않는다`);
  }
  if ((stat.mode & 0o777 & ~mode) !== 0) {
    chmodSync(path, mode);
    const after = lstatSync(path).mode & 0o777;
    if ((after & ~mode) !== 0) {
      throw new Error(
        `${path}의 권한(${after.toString(8)})을 ${mode.toString(8)}으로 좁히지 못해 쓰지 않는다`,
      );
    }
  }
  return true;
}

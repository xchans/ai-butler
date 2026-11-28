// "앞뒤"를 따지는 규칙이 쓰는 두 가지 비교를 한 곳에 둔다.
// 하나는 근거의 시각(판본은 원본 시각)이고, 다른 하나는 변경 이력의 순번(쓰기 순번)이다.
// 시각은 길이와 형태가 같은 문자열로 저장하므로 문자열 비교가 곧 시각 비교다.

/** 근거의 시각이 기준 시각보다 뒤인지. 같으면 뒤가 아니다. */
export function isAfter(evidenceAt: string, baseAt: string): boolean {
  return evidenceAt > baseAt;
}

/** 근거들 가운데 기준 시각보다 뒤인 것이 하나라도 있는지. */
export function anyAfter(evidenceTimes: readonly string[], baseAt: string): boolean {
  return evidenceTimes.some((time) => isAfter(time, baseAt));
}

/**
 * 판본 하나가 그 값의 나중 판본인지. 나중 판본은 원본 시각이 사용자의 정정보다 뒤이고,
 * 그 값에 마지막으로 반영된 근거 판본의 원본 시각보다 앞서지 않는 판본이다.
 * 사용자가 바로잡은 적 없는 값이면(`correctedAt`이 null) 뒤의 조건만 본다.
 */
export function isLaterRevision(
  revisionAt: string,
  correctedAt: string | null,
  reflectedAt: string | null,
): boolean {
  return (
    (correctedAt === null || isAfter(revisionAt, correctedAt)) &&
    (reflectedAt === null || revisionAt >= reflectedAt)
  );
}

/**
 * 나중 판본이 있는지. 판본이 늦게 도착해도 값이 예전으로 되돌아가지 않게 한다.
 */
export function hasLaterRevision(
  revisionTimes: readonly string[],
  correctedAt: string,
  reflectedAt: string | null,
): boolean {
  return revisionTimes.some((time) => isLaterRevision(time, correctedAt, reflectedAt));
}

/** 사용자가 되돌린 뒤에 비서가 같은 결정을 다시 세울 때, 단 근거가 그 조건을 채우는지. */
export type SinceRevert =
  /** 되돌린 시각보다 뒤이고, 사용자가 되돌린 결정에 달았던 것이 아닌 근거가 있다. */
  | "new_evidence"
  /** 되돌린 시각보다 뒤인 근거가 없다. */
  | "none_after"
  /** 되돌린 시각보다 뒤인 근거가 사용자가 되돌린 결정에 달았던 것뿐이다. */
  | "only_overruled";

/**
 * 사용자가 결정을 되돌린 뒤에 단 근거 가운데 적어도 하나가 되돌린 시각보다 뒤인지 가린다.
 * 사용자가 되돌린 결정에 달았던 근거(`overruled`)는 시각이 어떻게 적혀 있든 이 하나로 세지 않는다.
 * 작업의 완료(사용자가 상태를 바로잡은 시각)와 요청의 닫기·끝내기로 정하기(사용자가 되돌린 시각)가 함께 쓴다.
 */
export function evidenceSinceRevert(
  evidence: readonly { readonly id: string; readonly at: string }[],
  revertedAt: string,
  overruled: ReadonlySet<string>,
): SinceRevert {
  const later = evidence.filter((item) => isAfter(item.at, revertedAt));
  if (later.length === 0) {
    return "none_after";
  }
  return later.every((item) => overruled.has(item.id)) ? "only_overruled" : "new_evidence";
}

/** 근거들 가운데 가장 늦은 시각. 없으면 null. */
export function latestOf(times: readonly string[]): string | null {
  return times.reduce<string | null>(
    (latest, time) => (latest === null || time > latest ? time : latest),
    null,
  );
}

/** 쓰기 순번이 기준 쓰기보다 뒤인지. 시각이 같아도 순번이 뒤면 뒤다. 같은 쓰기에서 함께 들어온 것은 뒤가 아니다. */
export function wroteAfter(seq: number, baseSeq: number): boolean {
  return seq > baseSeq;
}

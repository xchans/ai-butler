// 작업 18(합치기)의 완료 조건을 확인한다. S21, S23의 끊은 기록, S20의 합친 요청, S32의 합치기,
// 합쳐진 요청에 대한 쓰기와 조회.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { type Ledger, LedgerError, openLedger, type PriorityLevel } from "./index.ts";
import {
  assignmentFor,
  at,
  connector,
  coordination,
  csTeam,
  jiwon,
  lastWriteSeq,
  me,
  minsu,
  openFileLedger,
  openTestLedger,
  type RevisionRef,
  rejectsWith,
  revisionMaker,
  stored,
  type TestClock,
  triage,
  user,
  verifier,
} from "./test-support.ts";

/** 요청 둘을 준비한다. B를 A에 합친다. */
function setup(t: TestContext): {
  ledger: Ledger;
  clock: TestClock;
  a: string;
  b: string;
  /** 새 기록을 더하고 그 식별자를 돌려준다. */
  record(sourceId: string): string;
  /** 그 원본 시각의 판본을 새 기록으로 더하고 근거로 달 수 있는 참조를 돌려준다. */
  revision(hhmm: string): RevisionRef;
} {
  const { ledger, clock } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "환불 지연 대응" } }).id;
  const b = ledger.createRequest(triage, { decided: { title: "환불 지연 문의" } }).id;
  return {
    ledger,
    clock,
    a,
    b,
    record(sourceId) {
      return ledger.addRevision(connector, {
        source: "jira",
        sourceId,
        originalAt: at("08:00"),
        body: `${sourceId}의 내용`,
      }).recordId;
    },
    revision: revisionMaker(ledger),
  };
}

function merge(ledger: Ledger, actor: typeof user | typeof triage, b: string, a: string): void {
  ledger.mergeRequests(actor, { fromRequestId: b, intoRequestId: a });
}

test("S21: 합치면 B의 작업, 연결, 보류, 확인할 사항, 알릴 일, 준비 자료가 A에서 조회되고, B를 찾으면 A가 나오며 B는 목록에 나오지 않는다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const aTask = ledger.addTask(triage, { requestId: a, work: "원인 조사", assignee: minsu }).id;
  const bTask = ledger.addTask(triage, { requestId: b, work: "고객에게 회신", assignee: me }).id;
  const requestLink = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: b,
    role: "intake",
  });
  const taskLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: b,
    taskId: bTask,
    role: "progress",
  });
  const hold = ledger.placeHold(user, {
    requestId: b,
    taskId: bTask,
    resumeCondition: "답이 오면",
  });
  const requestItem = ledger.raiseOpenItem(triage, {
    requestId: b,
    kind: "question",
    content: "환불 대상에 부분 취소도 넣을까요?",
  });
  const taskItem = ledger.raiseOpenItem(triage, {
    requestId: b,
    taskId: bTask,
    kind: "unverified",
    content: "회신 스레드에 접근할 수 없다",
  });
  const requestNotice = ledger.addNotice(triage, {
    requestId: b,
    kind: "new_request",
    content: "새 요청이 들어왔다",
  });
  const itemNotice = ledger.addNotice(triage, {
    requestId: b,
    openItemId: taskItem.id,
    kind: "open_item",
    content: "확인이 필요하다",
  });
  const requestMaterial = ledger.attachMaterial(triage, {
    requestId: b,
    title: "환불 정책",
    content: "7일 안에 처리한다",
  });
  const taskMaterial = ledger.attachMaterial(triage, {
    requestId: b,
    taskId: bTask,
    title: "회신 문안",
    content: "지연 사과와 처리 일정",
  });
  const bChanges = ledger.getRequest(b).changes.map((change) => change.seq);
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [a, b],
  );

  merge(ledger, triage, b, a);

  const view = ledger.getRequest(a);
  assert.deepEqual(
    view.tasks.map((task) => [task.id, task.onHold]),
    [
      [aTask, false],
      [bTask, true],
    ],
  );
  assert.deepEqual(
    view.links.map((link) => [link.id, link.taskId]),
    [
      [requestLink.id, null],
      [taskLink.id, bTask],
    ],
  );
  assert.equal(view.records.length, 2);
  assert.deepEqual(view.holds, [
    { id: hold.id, taskId: bTask, resumeCondition: "답이 오면", placedAt: stored("09:00") },
  ]);
  assert.deepEqual(
    view.openItems.map((item) => [item.id, item.taskId]),
    [
      [requestItem.id, null],
      [taskItem.id, bTask],
    ],
  );
  assert.deepEqual(
    view.materials.map((material) => [material.id, material.taskId]),
    [
      [requestMaterial.id, null],
      [taskMaterial.id, bTask],
    ],
  );
  // 알릴 일도 A로 옮겨진다.
  assert.deepEqual(
    ledger.listNotices().map((notice) => [notice.id, notice.requestId]),
    [
      [requestNotice.id, a],
      [itemNotice.id, a],
    ],
  );
  // B에서 온 질문과 사용자 담당의 작업 때문에 A가 내 차례인 요청이 된다.
  assert.equal(view.myTurn, true);
  assert.deepEqual(view.turn, [minsu, me]);

  // B를 찾으면 A가 나온다. B는 목록에 나오지 않는다.
  assert.deepEqual(view.mergedFrom, [b]);
  assert.deepEqual(ledger.getRequest(b), view);
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [a],
  );
  // A를 조회하면 B에 남아 있던 변경 이력도 함께 나온다.
  const seqs = new Set(view.changes.map((change) => change.seq));
  assert.equal(bChanges.length > 0, true);
  assert.deepEqual(
    bChanges.filter((seq) => !seqs.has(seq)),
    [],
  );
  assert.equal(
    view.changes.some((change) => change.action === "createRequest" && change.target.id === b),
    true,
  );
});

test("S21: B의 요청 보류는 B에서 온 작업에만 걸린다. B의 작업에 자기 보류가 있었으면 따로 남아 둘 다 풀려야 풀린다", (t) => {
  const { ledger, clock, a, b, revision } = setup(t);
  const aTask = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const first = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  const second = ledger.addTask(triage, { requestId: b, work: "고객에게 회신" }).id;
  clock.set("10:00");
  const requestHold = ledger.placeHold(user, {
    requestId: b,
    resumeCondition: "정산팀의 답이 오면 재개",
  });
  const ownHold = ledger.placeHold(user, { requestId: b, taskId: first });
  clock.set("12:00");
  const before = ledger.changesSince(0).length;

  merge(ledger, triage, b, a);

  const view = ledger.getRequest(a);
  // A에 원래 있던 작업으로 번지지 않는다.
  assert.deepEqual(
    view.tasks.map((task) => [task.id, task.onHold]),
    [
      [aTask, false],
      [first, true],
      [second, true],
    ],
  );
  // B의 요청 보류는 작업마다의 보류로 바뀌었다. 재개 조건과 건 시각은 원래 보류의 것이다.
  const inherited = view.holds.filter((hold) => hold.id !== ownHold.id);
  assert.deepEqual(
    inherited.map(({ taskId, resumeCondition, placedAt }) => ({
      taskId,
      resumeCondition,
      placedAt,
    })),
    [
      { taskId: first, resumeCondition: "정산팀의 답이 오면 재개", placedAt: stored("10:00") },
      { taskId: second, resumeCondition: "정산팀의 답이 오면 재개", placedAt: stored("10:00") },
    ],
  );
  assert.equal(view.holds.length, 3);
  assert.equal(
    view.holds.some((hold) => hold.id === requestHold.id),
    false,
  );
  // 지운 보류와 새 보류가 각각 변경 이력에 남고, 새 보류에 원래 보류의 식별자가 적힌다.
  const holdChanges = ledger
    .changesSince(before)
    .filter((change) => change.target.kind === "hold")
    .map((change) => [change.target.id, change.requestId, change.before, change.after]);
  assert.deepEqual(holdChanges, [
    [
      inherited[0]?.id,
      a,
      null,
      {
        requestId: a,
        taskId: first,
        resumeCondition: "정산팀의 답이 오면 재개",
        placedAt: stored("10:00"),
        inheritedFrom: requestHold.id,
      },
    ],
    [
      inherited[1]?.id,
      a,
      null,
      {
        requestId: a,
        taskId: second,
        resumeCondition: "정산팀의 답이 오면 재개",
        placedAt: stored("10:00"),
        inheritedFrom: requestHold.id,
      },
    ],
    [
      requestHold.id,
      b,
      {
        requestId: b,
        taskId: null,
        resumeCondition: "정산팀의 답이 오면 재개",
        placedAt: stored("10:00"),
      },
      null,
    ],
  ]);

  // 자기 보류와 물려받은 보류는 따로다. 하나만 풀면 보류로 남는다.
  const held = (taskId: string): boolean =>
    ledger.getRequest(a).tasks.find((task) => task.id === taskId)?.onHold === true;
  ledger.releaseHold(user, { holdId: ownHold.id });
  assert.equal(held(first), true);
  // 물려받은 보류는 원래 건 시각(10시)과 비교한다. 합친 시각(12시)이 아니다.
  assert.throws(
    () =>
      ledger.releaseHold(verifier, {
        holdId: String(inherited[0]?.id),
        evidence: [revision("10:00")],
      }),
    rejectsWith("evidence_too_early"),
  );
  ledger.releaseHold(verifier, { holdId: String(inherited[0]?.id), evidence: [revision("11:00")] });
  assert.equal(held(first), false);
  assert.equal(held(second), true);
});

test("S21: 진척은 A의 것을 쓰고 비어 있으면 B의 것을 가져온다", (t) => {
  const { ledger, a, b } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "환불 지연 문의(재문의)" } }).id;
  ledger.setProgress(triage, { requestId: b, progress: "환불 대상 12건 확인" });
  ledger.setProgress(triage, { requestId: c, progress: "재문의 접수" });

  merge(ledger, triage, b, a);
  assert.equal(ledger.getRequest(a).progress, "환불 대상 12건 확인");

  merge(ledger, triage, c, a);
  assert.equal(ledger.getRequest(a).progress, "환불 대상 12건 확인");
  assert.deepEqual(ledger.getRequest(a).mergedFrom, [b, c]);
});

type Side = { readonly value: boolean; readonly userSet: boolean };
type Outcome = "A" | "B" | "reject";

const HAS = { value: true, userSet: true } as const;
const EMPTIED = { value: false, userSet: true } as const;
const DECIDED = { value: true, userSet: false } as const;
const BLANK = { value: false, userSet: false } as const;

/**
 * 합칠 때 요청 단위의 값을 고르는 규칙. A와 B 각각의 값 있음·없음과 사용자 지정 있음·없음마다,
 * 사용자가 합칠 때와 비서가 합칠 때 어느 요청의 것이 되는지다.
 * 값이 있고 사용자 지정이 걸린 것은 사용자가 정한 값, 값이 없고 사용자 지정이 걸린 것은 사용자가 비워 둔 값,
 * 값이 있고 사용자 지정이 없는 것은 비서가 정한 값이다. 두 요청의 값은 서로 다르다.
 */
const MERGED_VALUE_TABLE: readonly (readonly [Side, Side, Outcome, Outcome, string])[] = [
  [HAS, HAS, "A", "reject", "양쪽 모두 사용자 지정이 걸려 있고 값이 다르다"],
  [HAS, EMPTIED, "A", "reject", "B는 사용자가 비워 둔 값이어서 A의 값과 다르다"],
  [HAS, DECIDED, "A", "A", "A에 사용자 지정이 걸려 있다"],
  [HAS, BLANK, "A", "A", "A에 사용자 지정이 걸려 있다"],
  [EMPTIED, HAS, "A", "reject", "사용자가 비워 둔 A의 값과 사용자가 정한 B의 값이 다르다"],
  [EMPTIED, EMPTIED, "A", "A", "양쪽 모두 사용자가 비워 두어 값이 같다"],
  [EMPTIED, DECIDED, "A", "A", "사용자가 비워 둔 값은 비어 있어도 A의 것이다"],
  [EMPTIED, BLANK, "A", "A", "사용자가 비워 둔 값은 비어 있어도 A의 것이다"],
  [DECIDED, HAS, "B", "B", "A에 사용자 지정이 없고 B에 걸려 있다"],
  [
    DECIDED,
    EMPTIED,
    "B",
    "B",
    "A에 사용자 지정이 없고 B에 걸려 있다. 사용자가 비워 둔 값이 넘어온다",
  ],
  [DECIDED, DECIDED, "A", "A", "A에 값이 있으면 넘어오지 않는다"],
  [DECIDED, BLANK, "A", "A", "A에 값이 있으면 넘어오지 않는다"],
  [BLANK, HAS, "B", "B", "A에 사용자 지정이 없고 B에 걸려 있다"],
  [BLANK, EMPTIED, "B", "B", "A에 사용자 지정이 없고 B에 걸려 있다"],
  [BLANK, DECIDED, "B", "B", "A의 값이 비어 있고 사용자 지정도 없다"],
  [BLANK, BLANK, "A", "A", "가져올 값이 없다"],
];

test("S21: 합칠 때 요청 단위의 값은 A와 B의 값 있음·없음, 사용자 지정 있음·없음, 합치는 주체의 조합마다 규칙대로 골라진다", (t) => {
  /** 기한을 그 칸의 상태로 만든다. */
  const prepare = (
    ledger: Ledger,
    clock: TestClock,
    requestId: string,
    side: Side,
    due: string,
    when: string,
  ): void => {
    clock.set(when);
    if (side.userSet) {
      ledger.updateRequest(user, { requestId, due: side.value ? due : null });
    } else if (side.value) {
      ledger.updateRequest(triage, { requestId, due });
    }
  };
  const label = (side: Side): string =>
    `${side.value ? "값 있음" : "값 없음"}·${side.userSet ? "사용자 지정 있음" : "사용자 지정 없음"}`;

  assert.equal(MERGED_VALUE_TABLE.length, 16);
  for (const [sideA, sideB, byUser, byAssistant, why] of MERGED_VALUE_TABLE) {
    for (const [actor, outcome] of [
      [user, byUser],
      [triage, byAssistant],
    ] as const) {
      const what = `A ${label(sideA)}, B ${label(sideB)}, ${actor.kind}: ${why}`;
      const { ledger, clock, a, b } = setup(t);
      prepare(ledger, clock, a, sideA, at("17:00"), "09:10");
      prepare(ledger, clock, b, sideB, at("18:00"), "09:20");
      clock.set("12:00");
      const dueA = ledger.getRequest(a).due;
      const dueB = ledger.getRequest(b).due;
      const before = ledger.changesSince(0).length;

      if (outcome === "reject") {
        assert.throws(
          () => merge(ledger, actor, b, a),
          rejectsWith("user_set_conflict", ["due"]),
          what,
        );
        // 거부된 합치기는 아무것도 바꾸지 않는다.
        assert.equal(ledger.changesSince(0).length, before, what);
        assert.deepEqual(ledger.getRequest(a).due, dueA, what);
        assert.equal(ledger.listRequests().length, 2, what);
        continue;
      }
      merge(ledger, actor, b, a);
      // 값, 정한 주체, 사용자 지정, 걸린 시각이 고른 쪽의 것 그대로다. 합친 시각(12시)으로 바뀌지 않는다.
      assert.deepEqual(ledger.getRequest(a).due, outcome === "A" ? dueA : dueB, what);
      // A의 것을 썼으면 값의 변경이 변경 이력에 없고, B의 것을 가져왔으면 이전 값과 새 값이 남는다.
      const entry = ledger
        .changesSince(before)
        .find((change) => change.target.kind === "request" && change.target.id === a);
      assert.equal(Object.hasOwn((entry?.after ?? {}) as object, "due"), outcome === "B", what);
    }
  }
});

test("S21: 제목, 요청자, 약속한 결과, 기한, 긴급도, 중요도 모두 같은 규칙으로 골라지고, 가져온 값의 정한 주체와 걸린 시각은 B의 것 그대로다", (t) => {
  const names = ["title", "requester", "promise", "due", "urgency", "importance"] as const;
  type Name = (typeof names)[number];
  const VALUES: Record<Name, readonly [unknown, unknown]> = {
    title: ["환불 지연 대응(A)", "환불 지연 문의(B)"],
    requester: [jiwon, csTeam],
    promise: [
      { work: "환불 지연 원인을 조사한다", notify: [jiwon] },
      { work: "환불을 처리하고 회신한다", notify: [csTeam] },
    ],
    due: [at("17:00"), at("18:00")],
    urgency: ["high", "low"],
    importance: ["low", "high"],
  };
  const write = (
    ledger: Ledger,
    actor: typeof user | typeof triage,
    requestId: string,
    name: Name,
    value: unknown,
  ): void => {
    if (name === "urgency" || name === "importance") {
      ledger.setPriority(actor, { requestId, [name]: value as PriorityLevel });
    } else {
      ledger.updateRequest(actor, { requestId, [name]: value } as never);
    }
  };

  for (const name of names) {
    const [valueA, valueB] = VALUES[name];

    // A는 비서가 정했고 B는 사용자가 정했다. B의 값이 넘어온다.
    {
      const { ledger, clock, a, b } = setup(t);
      write(ledger, triage, a, name, valueA);
      clock.set("10:00");
      write(ledger, user, b, name, valueB);
      const fromB = ledger.getRequest(b)[name];
      clock.set("12:00");
      merge(ledger, triage, b, a);
      const merged = ledger.getRequest(a)[name];
      assert.deepEqual(merged, fromB, name);
      assert.deepEqual(
        [merged.setBy, merged.userSet, merged.userSetAt],
        ["user", true, stored("10:00")],
        name,
      );
    }

    // 양쪽 모두 사용자가 정했고 값이 다르다. 비서의 합치기는 거부되고 사용자의 합치기는 A의 값을 쓴다.
    {
      const { ledger, clock, a, b } = setup(t);
      write(ledger, user, a, name, valueA);
      clock.set("10:00");
      write(ledger, user, b, name, valueB);
      const fromA = ledger.getRequest(a)[name];
      clock.set("12:00");
      assert.throws(
        () => merge(ledger, triage, b, a),
        rejectsWith("user_set_conflict", [name]),
        name,
      );
      merge(ledger, user, b, a);
      assert.deepEqual(ledger.getRequest(a)[name], fromA, name);
    }

    // 양쪽 모두 사용자가 같은 값으로 정했으면 부딪치지 않는다. A의 것을 쓴다.
    {
      const { ledger, clock, a, b } = setup(t);
      write(ledger, user, a, name, valueA);
      clock.set("10:00");
      write(ledger, user, b, name, valueA);
      const fromA = ledger.getRequest(a)[name];
      merge(ledger, triage, b, a);
      assert.deepEqual(ledger.getRequest(a)[name], fromA, name);
    }
  }
});

test("S21: 비서의 합치기가 여러 값에서 부딪치면 오류에 그 값들이 모두 나온다", (t) => {
  const { ledger, a, b } = setup(t);
  ledger.updateRequest(user, { requestId: a, due: at("17:00"), requester: jiwon });
  ledger.setPriority(user, { requestId: a, urgency: "high", importance: "high" });
  ledger.updateRequest(user, { requestId: b, due: at("18:00"), requester: jiwon });
  ledger.setPriority(user, { requestId: b, urgency: "low", importance: "high" });

  assert.throws(
    () => merge(ledger, triage, b, a),
    rejectsWith("user_set_conflict", ["due", "urgency"]),
  );
});

test("S21: B에서 10시에 정한 기한을 12시에 합친 뒤 원본 시각이 11시인 판본을 근거로 비서가 기한을 쓰면 반영된다. B에서 11시 30분 판본까지 반영했었다면 거부된다", (t) => {
  for (const reflected of [false, true]) {
    const { ledger, clock, a, b, revision } = setup(t);
    clock.set("10:00");
    ledger.updateRequest(user, { requestId: b, due: at("17:00") });
    if (reflected) {
      // 사용자 지정이 걸린 기한을 비서가 11시 30분 판본으로 바꿨다. 그 판본까지 반영된 것이다.
      ledger.updateRequest(triage, {
        requestId: b,
        due: at("17:30"),
        evidence: [revision("11:30")],
      });
    }
    clock.set("12:00");
    merge(ledger, triage, b, a);
    const due = ledger.getRequest(a).due;
    assert.deepEqual(
      [due.value, due.setBy, due.userSet, due.userSetAt],
      reflected
        ? [stored("17:30"), "assistant", true, stored("10:00")]
        : [stored("17:00"), "user", true, stored("10:00")],
    );

    const late = (): void =>
      ledger.updateRequest(triage, {
        requestId: a,
        due: at("19:00"),
        evidence: [revision("11:00")],
      });
    if (reflected) {
      // 마지막으로 반영된 근거 판본의 시각도 B의 것 그대로 넘어왔다. 그보다 앞선 판본으로는 되돌아가지 않는다.
      assert.throws(late, rejectsWith("user_set_protected", ["due"]));
      assert.equal(ledger.getRequest(a).due.value, stored("17:30"));
    } else {
      // 사용자 지정이 걸린 시각이 합친 시각(12시)으로 바뀌었다면 11시 판본은 거부됐을 것이다.
      late();
      const written = ledger.getRequest(a).due;
      assert.deepEqual(
        [written.value, written.setBy, written.userSet, written.userSetAt],
        [stored("19:00"), "assistant", true, stored("10:00")],
      );
    }
  }
});

test("S21: A의 기한을 사용자가 정한 뒤 비서가 나중 판본으로 바꿨어도 사용자 지정이 걸린 것으로 본다", (t) => {
  const { ledger, clock, a, b, revision } = setup(t);
  ledger.updateRequest(user, { requestId: a, due: at("17:00") });
  ledger.updateRequest(triage, { requestId: a, due: at("17:30"), evidence: [revision("09:30")] });
  assert.deepEqual(
    [ledger.getRequest(a).due.setBy, ledger.getRequest(a).due.userSet],
    ["assistant", true],
  );
  clock.set("10:00");
  ledger.updateRequest(user, { requestId: b, due: at("18:00") });

  assert.throws(() => merge(ledger, triage, b, a), rejectsWith("user_set_conflict", ["due"]));
  merge(ledger, user, b, a);
  const due = ledger.getRequest(a).due;
  assert.deepEqual(
    [due.value, due.setBy, due.userSet, due.userSetAt],
    [stored("17:30"), "assistant", true, stored("09:00")],
  );
});

test("S21: B에서 사용자 지정을 푼 값은 A에 값이 있으면 넘어오지 않고 합치기를 막지도 않는다. A의 값이 비어 있고 사용자 지정이 없으면 정한 주체와 함께 넘어온다", (t) => {
  for (const aHasValue of [true, false]) {
    const { ledger, a, b } = setup(t);
    if (aHasValue) {
      ledger.updateRequest(user, { requestId: a, due: at("17:00") });
    }
    ledger.updateRequest(user, { requestId: b, due: at("18:00") });
    ledger.updateRequest(user, { requestId: b, clearUserSet: ["due"] });
    const dueA = ledger.getRequest(a).due;

    merge(ledger, triage, b, a);

    assert.deepEqual(
      ledger.getRequest(a).due,
      aHasValue
        ? dueA
        : // 사용자 지정은 없는 것으로 조회되고, 정한 주체는 사용자다.
          { value: stored("18:00"), setBy: "user", userSet: false, userSetAt: null },
    );
  }
});

test("S21: A의 기한이 비어 있고 사용자 지정이 없으면 B에서 비서가 정한 기한이 정한 주체와 함께 넘어온다. 사용자가 A의 기한을 비워 두었으면 넘어오지 않는다", (t) => {
  for (const emptiedByUser of [false, true]) {
    const { ledger, a, b } = setup(t);
    if (emptiedByUser) {
      ledger.updateRequest(user, { requestId: a, due: null });
    }
    ledger.updateRequest(triage, { requestId: b, due: at("18:00") });

    merge(ledger, triage, b, a);

    assert.deepEqual(
      ledger.getRequest(a).due,
      emptiedByUser
        ? // 비어 있는 채 사용자 지정이 걸려 조회된다.
          { value: null, setBy: null, userSet: true, userSetAt: stored("09:00") }
        : { value: stored("18:00"), setBy: "assistant", userSet: false, userSetAt: null },
    );
  }
});

test("S23: 사용자가 A에서 끊은 기록이 B에 연결돼 있으면 비서는 B를 A에 합칠 수 없다. B에서 끊은 기록이 A에 연결돼 있어도 그렇다. 사용자가 직접 합치면 합쳐지고 그 표시가 지워진다", (t) => {
  for (const severedInA of [true, false]) {
    const what = severedInA ? "A에서 끊은 기록이 B에 있다" : "B에서 끊은 기록이 A에 있다";
    const { ledger, a, b, record } = setup(t);
    const [severedIn, linkedIn] = severedInA ? [a, b] : [b, a];
    const clash = record("VOC-1");
    const cut = ledger.linkRecord(triage, {
      recordId: clash,
      requestId: severedIn,
      role: "progress",
    });
    ledger.unlinkRecord(user, { linkId: cut.id });
    ledger.linkRecord(triage, { recordId: clash, requestId: linkedIn, role: "progress" });
    // 부딪치지 않는 표시. 두 요청 어디에도 연결돼 있지 않은 기록을 끊은 것이다.
    const quietA = record("VOC-2");
    const quietB = record("VOC-3");
    for (const [recordId, requestId] of [
      [quietA, a],
      [quietB, b],
    ] as const) {
      const link = ledger.linkRecord(triage, { recordId, requestId, role: "progress" });
      ledger.unlinkRecord(user, { linkId: link.id });
    }
    const before = ledger.changesSince(0).length;
    const viewA = ledger.getRequest(a);
    const viewB = ledger.getRequest(b);

    assert.throws(() => merge(ledger, triage, b, a), rejectsWith("link_severed_by_user"), what);
    // 거부된 합치기는 아무것도 옮기지 않는다.
    assert.equal(ledger.changesSince(0).length, before, what);
    assert.deepEqual(ledger.getRequest(a), viewA, what);
    assert.deepEqual(ledger.getRequest(b), viewB, what);

    merge(ledger, user, b, a);

    const merged = ledger.getRequest(a);
    assert.deepEqual(
      merged.links.map((link) => [link.recordId, link.userSet]),
      // B에서 옮겨 온 연결은 사용자가 정한 연결이 된다. A에 원래 있던 연결은 그대로다.
      [[clash, severedInA]],
      what,
    );
    // 부딪친 표시만 지워지고, 나머지 표시는 합쳐도 따라간다.
    assert.deepEqual(merged.severedRecordIds, [quietA, quietB], what);
    ledger.linkRecord(triage, { recordId: clash, requestId: a, role: "delivery" });
    for (const recordId of [quietA, quietB]) {
      assert.throws(
        () => ledger.linkRecord(triage, { recordId, requestId: a, role: "progress" }),
        rejectsWith("link_severed_by_user"),
        what,
      );
    }
  }
});

test("S21: 같은 기록이 두 요청에 같은 역할로 연결돼 있으면 합친 뒤 연결은 하나다. 어느 한쪽이라도 사용자가 정한 연결이었으면 남는 연결도 그렇다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const shared = record("VOC-1");
  const other = record("VOC-2");
  const kept = ledger.linkRecord(triage, { recordId: shared, requestId: a, role: "intake" });
  const gone = ledger.linkRecord(user, { recordId: shared, requestId: b, role: "intake" });
  // 역할이 다르면 겹치지 않는다.
  const different = ledger.linkRecord(triage, { recordId: shared, requestId: b, role: "progress" });
  const moved = ledger.linkRecord(triage, { recordId: other, requestId: b, role: "intake" });
  const before = ledger.changesSince(0).length;

  merge(ledger, triage, b, a);

  assert.deepEqual(
    ledger.getRequest(a).links.map((link) => [link.id, link.role, link.userSet]),
    [
      [kept.id, "intake", true],
      [different.id, "progress", false],
      [moved.id, "intake", false],
    ],
  );
  // 사라진 연결의 이전 값과 남은 연결의 식별자가 변경 이력에 남는다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .filter((change) => change.target.kind === "link")
      .map((change) => [change.target.id, change.requestId, change.before, change.after]),
    [
      [
        gone.id,
        b,
        { recordId: shared, requestId: b, taskId: null, role: "intake", userSet: true },
        { mergedInto: kept.id },
      ],
      [kept.id, a, { userSet: false }, { userSet: true }],
    ],
  );
});

test("S20: 사용자가 다시 연 요청 B를 약속한 결과가 빈 A에 합친 뒤, 비서가 B를 닫을 때 쓴 판본만으로 A를 닫으려 하면 거부된다", (t) => {
  // 닫을 때 쓴 판본의 원본 시각이 다시 연 시각보다 앞인 경우와, 뒤로 적혀 있는 경우.
  for (const usedAt of ["09:30", "11:30"]) {
    const { ledger, clock, a, b, revision } = setup(t);
    const used = revision(usedAt);
    clock.set("10:00");
    const close = (requestId: string, evidence: RevisionRef[]): void =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence }],
      });
    close(b, [used]);
    clock.set("11:00");
    ledger.reopenRequest(user, { requestId: b });
    clock.set("12:00");
    assert.equal(ledger.getRequest(a).promise.value, null);

    merge(ledger, triage, b, a);

    // 사용자가 되돌린 시각과 되돌린 근거가 합친 요청으로 넘어왔다.
    assert.throws(
      () => close(a, [used]),
      rejectsWith(usedAt === "09:30" ? "evidence_too_early" : "evidence_overruled"),
      usedAt,
    );
    assert.equal(ledger.getRequest(a).state, "open");
    // 다시 연 시각보다 원본 시각이 뒤인 새 판본을 함께 내면 닫힌다.
    close(a, [used, revision("11:45")]);
    assert.equal(ledger.getRequest(a).closure?.reason, "completed");
  }
});

test("S20: 합치면 두 요청 가운데 더 늦은 되돌린 시각과, 두 요청의 되돌린 근거를 합친 것을 합친 요청의 것으로 쓴다", (t) => {
  for (const laterInA of [true, false]) {
    const { ledger, clock, a, b, revision } = setup(t);
    const close = (requestId: string, evidence: RevisionRef[]): void =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence }],
      });
    const [early, late] = laterInA ? [b, a] : [a, b];
    const usedEarly = revision("09:10");
    const usedLate = revision("09:20");
    close(early, [usedEarly]);
    close(late, [usedLate]);
    clock.set("10:00");
    ledger.reopenRequest(user, { requestId: early });
    clock.set("11:00");
    ledger.reopenRequest(user, { requestId: late });
    clock.set("12:00");
    const before = ledger.changesSince(0).length;

    merge(ledger, triage, b, a);

    const entry = ledger
      .changesSince(before)
      .find((change) => change.target.kind === "request" && change.target.id === a);
    const after = entry?.after as { userRevertedAt?: string; overruledEvidence?: unknown[] };
    // A의 것이 더 늦으면 되돌린 시각은 바뀌지 않는다.
    assert.equal(after.userRevertedAt, laterInA ? undefined : stored("11:00"));
    assert.deepEqual(
      after.overruledEvidence,
      laterInA ? [usedLate, usedEarly] : [usedEarly, usedLate],
    );
    // 10시와 11시 사이의 판본으로는 닫을 수 없다. 더 늦은 되돌린 시각(11시)보다 뒤여야 한다.
    assert.throws(() => close(a, [revision("10:30")]), rejectsWith("evidence_too_early"));
    close(a, [revision("11:30")]);
  }
});

test("S6: 사용자가 합치면 합친 요청은 사용자가 합친 요청이 되고, 옮겨 온 작업과 연결은 사용자가 정한 것으로 표시된다. 비서가 합치면 표시는 그대로다", (t) => {
  for (const actor of [user, triage]) {
    const byUser = actor.kind === "user";
    const { ledger, a, b, record } = setup(t);
    const aTask = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
    const bTask = ledger.addTask(triage, { requestId: b, work: "고객에게 회신" }).id;
    ledger.linkRecord(triage, { recordId: record("VOC-1"), requestId: a, role: "intake" });
    ledger.linkRecord(triage, { recordId: record("VOC-2"), requestId: b, role: "intake" });
    ledger.linkRecord(triage, {
      recordId: record("VOC-3"),
      requestId: b,
      taskId: bTask,
      role: "progress",
    });

    merge(ledger, actor, b, a);

    const view = ledger.getRequest(a);
    assert.equal(view.userMerged, byUser);
    assert.deepEqual(
      view.tasks.map((task) => [task.id, task.userPlaced]),
      [
        [aTask, false],
        [bTask, byUser],
      ],
    );
    assert.deepEqual(
      view.links.map((link) => link.userSet),
      [false, byUser, byUser],
    );
    // 2회차 리뷰에서 더했다. 표시만이 아니라 보호 동작도 확인한다. 사용자가 합친 요청에서는 비서가 옮겨 온 작업을
    // 옮겨 내거나 그 요청을 나눌 수 없고, 아무것도 바뀌지 않는다. 비서가 합친 요청에서는 둘 다 된다.
    const other = ledger.createRequest(triage, { decided: { title: "다른 요청" } }).id;
    const moveOut = () => ledger.moveTask(triage, { taskId: bTask, toRequestId: other });
    const splitOff = () =>
      ledger.splitRequest(triage, {
        requestId: a,
        taskIds: [aTask],
        decided: { title: "나눈 요청" },
      });
    if (byUser) {
      const before = { view: ledger.getRequest(a), changes: ledger.changesSince(0) };
      assert.throws(moveOut, rejectsWith("user_placed_protected"));
      assert.throws(splitOff, rejectsWith("user_merged_protected"));
      assert.deepEqual({ view: ledger.getRequest(a), changes: ledger.changesSince(0) }, before);
    } else {
      moveOut();
      splitOff();
      assert.deepEqual(
        ledger.getRequest(a).tasks.map((task) => task.id),
        [],
      );
    }
  }
});

test("S6: 비서의 합치기는 B에 사용자가 옮긴 작업이나 사용자가 정한 연결이 있어도 막지 않고, 표시는 그대로 따라간다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "환불 지연 문의(재문의)" } }).id;
  const placed = ledger.addTask(triage, { requestId: c, work: "재문의 회신" }).id;
  ledger.moveTask(user, { taskId: placed, toRequestId: b });
  const own = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  ledger.linkRecord(user, { recordId: record("VOC-1"), requestId: b, role: "intake" });
  ledger.linkRecord(triage, { recordId: record("VOC-2"), requestId: b, role: "progress" });

  merge(ledger, triage, b, a);

  const view = ledger.getRequest(a);
  assert.equal(view.userMerged, false);
  assert.deepEqual(
    view.tasks.map((task) => [task.id, task.userPlaced]),
    [
      [placed, true],
      [own, false],
    ],
  );
  assert.deepEqual(
    view.links.map((link) => link.userSet),
    [true, false],
  );
  // 따라온 표시는 A에서도 지켜진다.
  assert.throws(
    () => ledger.moveTask(triage, { taskId: placed, toRequestId: c }),
    rejectsWith("user_placed_protected"),
  );
});

test("S6: 사용자가 다른 요청을 합쳐 넣은 요청이라는 표시는 그 요청이 다른 요청에 합쳐지면 따라간다", (t) => {
  const { ledger, a, b } = setup(t);
  const x = ledger.createRequest(triage, { decided: { title: "환불 지연 문의(재문의)" } }).id;
  const xTask = ledger.addTask(triage, { requestId: x, work: "재문의 회신" }).id;
  const bTask = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  merge(ledger, user, x, b);
  assert.equal(ledger.getRequest(b).userMerged, true);
  assert.equal(ledger.getRequest(a).userMerged, false);

  // 비서가 합쳐도 따라간다. 따라가지 않으면 비서가 새 요청에 합친 뒤 나눠서 사용자의 합치기를 풀 수 있다.
  merge(ledger, triage, b, a);

  const view = ledger.getRequest(a);
  assert.equal(view.userMerged, true);
  assert.deepEqual(view.mergedFrom, [b, x]);
  assert.throws(
    () =>
      ledger.splitRequest(triage, {
        requestId: a,
        taskIds: [bTask],
        decided: { title: "환불 처리만 따로" },
      }),
    rejectsWith("user_merged_protected"),
  );
  assert.deepEqual(
    view.tasks.map((task) => [task.id, task.userPlaced]),
    [
      [xTask, true],
      [bTask, false],
    ],
  );
});

test("S32: 사용자 지정이 걸린 A의 제목이 남은 합치기 뒤에는 옮겨 온 작업만으로 비서가 제목을 바꿀 수 있다. B의 사용자 지정 제목을 가져온 합치기 뒤에는 거부되고, 그 뒤 작업이 더해지면 바꿀 수 있다", (t) => {
  // A의 제목이 남는다.
  {
    const { ledger, a, b } = setup(t);
    ledger.addTask(triage, { requestId: b, work: "고객에게 회신" });
    ledger.updateRequest(user, { requestId: a, title: "환불 지연 대응(사용자가 고침)" });
    assert.throws(
      () => ledger.updateRequest(triage, { requestId: a, title: "환불 지연 대응과 회신" }),
      rejectsWith("user_set_protected", ["title"]),
    );
    merge(ledger, triage, b, a);
    ledger.updateRequest(triage, { requestId: a, title: "환불 지연 대응과 회신" });
    const title = ledger.getRequest(a).title;
    assert.deepEqual(
      [title.value, title.setBy, title.userSet],
      ["환불 지연 대응과 회신", "assistant", true],
    );
    // 더해진 것 없이 비서가 또 바꾸면 거부된다.
    assert.throws(
      () => ledger.updateRequest(triage, { requestId: a, title: "또 고친 제목" }),
      rejectsWith("user_set_protected", ["title"]),
    );
  }
  // 옮겨 온 연결만 있어도 센다.
  {
    const { ledger, a, b, record } = setup(t);
    ledger.linkRecord(triage, { recordId: record("VOC-1"), requestId: b, role: "intake" });
    ledger.updateRequest(user, { requestId: a, title: "환불 지연 대응(사용자가 고침)" });
    merge(ledger, triage, b, a);
    ledger.updateRequest(triage, { requestId: a, title: "환불 지연 대응과 문의" });
  }
  // 옮겨 온 작업도 연결도 없으면 세지 않는다.
  {
    const { ledger, a, b } = setup(t);
    ledger.updateRequest(user, { requestId: a, title: "환불 지연 대응(사용자가 고침)" });
    merge(ledger, triage, b, a);
    assert.throws(
      () => ledger.updateRequest(triage, { requestId: a, title: "비서가 고친 제목" }),
      rejectsWith("user_set_protected", ["title"]),
    );
  }
  // B의 사용자 지정 제목을 가져온다. 그때 함께 옮겨 온 것으로는 제목을 바꿀 수 없다.
  {
    const { ledger, a, b } = setup(t);
    ledger.addTask(triage, { requestId: b, work: "고객에게 회신" });
    ledger.updateRequest(user, { requestId: b, title: "환불 지연 문의(사용자가 고침)" });
    merge(ledger, triage, b, a);
    const title = ledger.getRequest(a).title;
    assert.deepEqual(
      [title.value, title.setBy, title.userSet],
      ["환불 지연 문의(사용자가 고침)", "user", true],
    );
    assert.throws(
      () => ledger.updateRequest(triage, { requestId: a, title: "비서가 고친 제목" }),
      rejectsWith("user_set_protected", ["title"]),
    );
    ledger.addTask(triage, { requestId: a, work: "환불 처리" });
    ledger.updateRequest(triage, { requestId: a, title: "환불 처리와 회신" });
    assert.equal(ledger.getRequest(a).title.value, "환불 처리와 회신");
  }
});

test("합쳐진 요청의 식별자로 부른 쓰기는 모두 거부되고, 오류에서 합쳐 들어간 요청을 알 수 있다. 조회는 합쳐 들어간 요청을 돌려준다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "환불 건 통합" } }).id;
  const bTask = ledger.addTask(triage, { requestId: b, work: "고객에게 회신" }).id;
  const aTask = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const recordId = record("VOC-1");
  const link = ledger.linkRecord(triage, { recordId, requestId: a, role: "intake" });
  const notice = ledger.addNotice(triage, {
    requestId: b,
    kind: "my_turn",
    content: "회신할 차례",
  });
  merge(ledger, triage, b, a);
  const before = ledger.changesSince(0).length;

  const requestId = b;
  const writes: [string, () => unknown][] = [
    ["updateRequest", () => ledger.updateRequest(user, { requestId, title: "합쳐진 요청의 제목" })],
    ["setPriority", () => ledger.setPriority(user, { requestId, urgency: "high" })],
    ["setOrder", () => ledger.setOrder(user, { requestId, order: 1 })],
    ["addTask", () => ledger.addTask(triage, { requestId, work: "합쳐진 요청의 작업" })],
    ["linkRecord", () => ledger.linkRecord(triage, { recordId, requestId, role: "progress" })],
    ["moveRecord", () => ledger.moveRecord(user, { linkId: link.id, toRequestId: requestId })],
    ["placeHold", () => ledger.placeHold(user, { requestId })],
    ["setEnding", () => ledger.setEnding(user, { requestId, endingReason: "withdrawn" })],
    [
      "confirmClosure",
      () =>
        ledger.confirmClosure(user, {
          requestId,
          endingId: "ending-none",
          confirmation: "decision_delivered",
        }),
    ],
    ["clearEnding", () => ledger.clearEnding(user, { requestId, endingId: "ending-none" })],
    ["closeRequest", () => ledger.closeRequest(user, { requestId, closedReason: "completed" })],
    ["reopenRequest", () => ledger.reopenRequest(user, { requestId })],
    [
      "raiseOpenItem",
      () => ledger.raiseOpenItem(triage, { requestId, kind: "question", content: "확인" }),
    ],
    ["addNotice", () => ledger.addNotice(triage, { requestId, kind: "closed", content: "닫힘" })],
    [
      "attachMaterial",
      () => ledger.attachMaterial(triage, { requestId, title: "자료", content: "내용" }),
    ],
    ["setProgress", () => ledger.setProgress(triage, { requestId, progress: "조사 중" })],
    [
      "mergeRequests(합쳐 넣을 요청)",
      () => ledger.mergeRequests(user, { fromRequestId: requestId, intoRequestId: c }),
    ],
    [
      "mergeRequests(합쳐 들어갈 요청)",
      () => ledger.mergeRequests(user, { fromRequestId: c, intoRequestId: requestId }),
    ],
    [
      "splitRequest",
      () =>
        ledger.splitRequest(user, { requestId, taskIds: [bTask], stated: { title: "새 요청" } }),
    ],
    ["moveTask", () => ledger.moveTask(user, { taskId: aTask, toRequestId: requestId })],
  ];
  for (const [name, attempt] of writes) {
    assert.throws(
      attempt,
      (error: unknown) =>
        error instanceof LedgerError && error.code === "request_merged" && error.mergedInto === a,
      name,
    );
  }
  assert.equal(ledger.changesSince(0).length, before);

  // 작업처럼 자기 식별자로 부르는 쓰기는 해당 없다. B에서 온 작업은 이미 A에 속한다.
  ledger.updateTask(triage, { taskId: bTask, status: "in_progress" });
  assert.equal(ledger.getRequest(a).tasks.find((task) => task.id === bTask)?.status, "in_progress");
  // 그 밖의 오류에는 합쳐 들어간 요청이 없다.
  assert.throws(
    () => ledger.updateRequest(user, { requestId: "request-none", title: "없는 요청" }),
    (error: unknown) =>
      error instanceof LedgerError &&
      error.code === "request_not_found" &&
      error.mergedInto === null,
  );

  // A가 다시 C에 합쳐지면 B를 찾아도 끝까지 따라간 C가 나온다.
  merge(ledger, triage, a, c);
  assert.equal(ledger.getRequest(b).id, c);
  assert.equal(ledger.getRequest(a).id, c);
  assert.deepEqual(ledger.getRequest(c).mergedFrom, [a, b]);
  assert.throws(
    () => ledger.addTask(triage, { requestId: b, work: "합쳐진 요청의 작업" }),
    (error: unknown) =>
      error instanceof LedgerError && error.code === "request_merged" && error.mergedInto === c,
  );
  // 합쳐진 요청으로 알릴 일을 걸러도 합쳐 들어간 요청의 알릴 일이 나온다.
  assert.deepEqual(
    ledger.listNotices({ requestId: b }).map((one) => [one.id, one.requestId]),
    [[notice.id, c]],
  );
  // C를 조회하면 A와 B의 변경 이력이 모두 나온다.
  const created = ledger
    .getRequest(c)
    .changes.filter((change) => change.action === "createRequest")
    .map((change) => change.target.id);
  assert.deepEqual(created, [a, b, c]);
});

test("mergeRequests: 두 요청에 걸친 쓰기는 떠나는 요청과 받는 요청에 한 건씩, 옮긴 작업마다 한 건을 같은 쓰기 순번으로 남긴다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const first = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  const second = ledger.addTask(triage, { requestId: b, work: "고객에게 회신" }).id;
  const link = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: b,
    role: "intake",
  });
  const taskLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: b,
    taskId: second,
    role: "progress",
  });
  const item = ledger.raiseOpenItem(triage, { requestId: b, kind: "question", content: "확인" });
  ledger.updateRequest(triage, { requestId: b, due: at("18:00") });
  const before = ledger.changesSince(0).length;

  ledger.mergeRequests(user, {
    fromRequestId: b,
    intoRequestId: a,
    reason: "같은 고객의 같은 문의다",
    appliesTo: "this_request",
  });

  const changes = ledger.changesSince(before);
  const moved = {
    tasks: [first, second],
    links: [taskLink.id, link.id],
    openItems: [item.id],
  };
  assert.deepEqual(
    changes.map((change) => [change.target, change.requestId, change.before, change.after]),
    [
      // 옮긴 작업마다 한 건. 이전 요청과 새 요청이 적히고, 속한 요청은 받는 요청이다.
      [
        { kind: "task", id: first },
        a,
        { requestId: b, userPlaced: false },
        { requestId: a, userPlaced: true },
      ],
      [
        { kind: "task", id: second },
        a,
        { requestId: b, userPlaced: false },
        { requestId: a, userPlaced: true },
      ],
      // 떠나는 요청과 받는 요청에 한 건씩. 상대 요청과 옮긴 것의 종류와 식별자가 적힌다.
      [{ kind: "request", id: b }, b, { mergedInto: null }, { mergedInto: a, movedTo: a, moved }],
      [
        { kind: "request", id: a },
        a,
        {
          due: { value: null, setBy: null, userSetAt: null, evidenceAt: null },
          userMerged: false,
        },
        {
          // 요청 단위의 값이 바뀌었으면 이전 값과 새 값도 적힌다.
          due: { value: stored("18:00"), setBy: "assistant", userSetAt: null, evidenceAt: null },
          userMerged: true,
          movedFrom: b,
          moved,
        },
      ],
    ],
  );
  for (const change of changes) {
    assert.equal(change.writeSeq, changes[0]?.seq);
    assert.equal(change.action, "mergeRequests");
    assert.equal(change.reason, "같은 고객의 같은 문의다");
    assert.deepEqual(change.appliesTo, { scope: "this_request", stated: true });
  }
  // 옮겨 온 작업의 예전 이력은 작업의 식별자로 찾는다.
  assert.deepEqual(
    ledger
      .getRequest(a)
      .changes.filter((change) => change.target.id === first)
      .map((change) => change.action),
    ["addTask", "mergeRequests"],
  );
});

test("mergeRequests: 자기 자신에게 합치거나 없는 요청을 가리키거나 틀린 인자를 넘기면 거부된다", (t) => {
  const { ledger, a, b } = setup(t);
  const before = ledger.changesSince(0).length;

  assert.throws(() => merge(ledger, user, a, a), rejectsWith("invalid_argument"));
  assert.throws(() => merge(ledger, user, "request-none", a), rejectsWith("request_not_found"));
  assert.throws(() => merge(ledger, user, b, "request-none"), rejectsWith("request_not_found"));
  assert.throws(
    // @ts-expect-error 합쳐 들어갈 요청을 적어야 한다.
    () => ledger.mergeRequests(user, { fromRequestId: b }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () =>
      // @ts-expect-error 합치기에는 근거를 달지 않는다.
      ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a, evidence: [] }),
    rejectsWith("invalid_argument"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.equal(ledger.listRequests().length, 2);
});

test("S21: 선후 관계가 있는 B의 작업들은 함께 옮겨져 선후 관계가 그대로 남고, 미정과 처리 순서는 A의 것이다", (t) => {
  const { ledger } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "환불 지연 대응" } }).id;
  const b = ledger.createRequest(triage, {
    decided: { title: "환불 지연 문의" },
    undecided: true,
  }).id;
  ledger.setOrder(user, { requestId: b, order: 1 });
  const first = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  const second = ledger.addTask(triage, {
    requestId: b,
    work: "고객에게 회신",
    dependsOn: [first],
  }).id;

  merge(ledger, triage, b, a);

  const view = ledger.getRequest(a);
  assert.deepEqual(
    view.tasks.map((task) => [task.id, task.dependsOn, task.display]),
    [
      [first, [], "actionable"],
      [second, [first], "predecessor_pending"],
    ],
  );
  assert.equal(view.undecided, false);
  assert.equal(view.order, null);
});

test("S21: A의 값이 비어 있고 사용자 지정이 없으면 B의 값이 비어 있어도 B의 묶음을 가져와, 빈 값에 반영됐던 근거의 시각을 잃지 않는다", (t) => {
  const values = {
    due: [at("17:00"), at("18:00")],
    promise: [{ work: "환불 지연의 원인을 알린다" }, { work: "환불을 처리하고 알린다" }],
  } as const;
  for (const name of ["due", "promise"] as const) {
    const { ledger, a, b, revision } = setup(t);
    const [set, changed] = values[name];
    // B의 값을 사용자가 12시 판본을 근거로 비운 뒤 사용자 지정을 풀었다. 값도 사용자 지정도 없지만
    // 그 빈 값에는 12시 판본까지 반영돼 있다.
    ledger.updateRequest(user, { requestId: b, [name]: null, evidence: [revision("12:00")] });
    ledger.updateRequest(user, { requestId: b, clearUserSet: [name] });
    const blank = { value: null, setBy: null, userSet: false, userSetAt: null };
    assert.deepEqual(ledger.getRequest(b)[name], blank, name);
    assert.deepEqual(ledger.getRequest(a)[name], blank, name);

    merge(ledger, triage, b, a);

    assert.deepEqual(ledger.getRequest(a)[name], blank, name);
    // 합친 뒤 사용자가 값을 다시 정한다. 시계는 9시에 멈춰 있다.
    ledger.updateRequest(user, { requestId: a, [name]: set } as never);
    // 11시 판본은 사용자가 정한 시각보다 뒤지만, 그 값에 마지막으로 반영된 12시 판본보다 앞선다.
    // 반영된 근거의 시각을 잃었다면 이 쓰기가 받아들여져 값이 예전으로 되돌아간다.
    assert.throws(
      () =>
        ledger.updateRequest(triage, {
          requestId: a,
          [name]: changed,
          evidence: [revision("11:00")],
        } as never),
      rejectsWith("user_set_protected", [name]),
      name,
    );
    assert.equal(ledger.getRequest(a)[name].setBy, "user", name);
    ledger.updateRequest(triage, {
      requestId: a,
      [name]: changed,
      evidence: [revision("12:30")],
    } as never);
    assert.equal(ledger.getRequest(a)[name].setBy, "assistant", name);
  }
});

test("S21: 두 요청의 값이 모두 비어 있고 사용자 지정이 없으면 더 늦게 반영된 근거의 시각이 남는다. A의 것이 더 늦으면 A의 것을 둔다", (t) => {
  for (const laterInA of [true, false]) {
    const { ledger, a, b, revision } = setup(t);
    const [early, late] = laterInA ? [b, a] : [a, b];
    for (const [requestId, hhmm] of [
      [early, "12:00"],
      [late, "13:00"],
    ] as const) {
      ledger.updateRequest(user, { requestId, due: null, evidence: [revision(hhmm)] });
      ledger.updateRequest(user, { requestId, clearUserSet: ["due"] });
    }
    const before = ledger.changesSince(0).length;

    merge(ledger, triage, b, a);

    // A의 것이 남았으면 값의 변경이 변경 이력에 없고, B의 것을 가져왔으면 반영된 근거의 시각이 바뀐 것이 남는다.
    const entry = ledger
      .changesSince(before)
      .find((change) => change.target.kind === "request" && change.target.id === a);
    assert.deepEqual(
      (entry?.after as { due?: unknown } | undefined)?.due,
      laterInA
        ? undefined
        : { value: null, setBy: null, userSetAt: null, evidenceAt: stored("13:00") },
    );
    ledger.updateRequest(user, { requestId: a, due: at("17:00") });
    assert.throws(
      () =>
        ledger.updateRequest(triage, {
          requestId: a,
          due: at("18:00"),
          evidence: [revision("12:30")],
        }),
      rejectsWith("user_set_protected", ["due"]),
    );
    ledger.updateRequest(triage, { requestId: a, due: at("18:00"), evidence: [revision("13:30")] });
  }
});

test("S21: B의 약속한 결과를 가져오면 해 주기로 한 일이 글자로 같아도 그 쓰기부터 다시 판정하게 하고, A의 것이 남으면 그대로 둔다", (t) => {
  const cases = [
    // B의 약속을 가져온다. 해 주기로 한 일은 같고 결과를 알릴 사람만 다르다.
    { what: "가져옴, 할 일이 같음", bByUser: true, sameWork: true, taken: true },
    { what: "가져옴, 할 일이 다름", bByUser: true, sameWork: false, taken: true },
    // A의 약속이 남는다.
    { what: "A의 것이 남음, 할 일이 같음", bByUser: false, sameWork: true, taken: false },
    { what: "A의 것이 남음, 할 일이 다름", bByUser: false, sameWork: false, taken: false },
  ];
  for (const { what, bByUser, sameWork, taken } of cases) {
    const { ledger, row } = openFileLedger(t);
    const a = ledger.createRequest(triage, {
      decided: { title: "환불 지연 대응", promise: { work: "환불 지연의 원인을 알린다" } },
    }).id;
    const b = ledger.createRequest(triage, { decided: { title: "환불 지연 문의" } }).id;
    ledger.updateRequest(bByUser ? user : triage, {
      requestId: b,
      promise: {
        work: sameWork ? "환불 지연의 원인을 알린다" : "환불을 처리하고 알린다",
        notify: [jiwon],
      },
    });
    const promiseSeq = (): unknown =>
      row("SELECT promise_work_seq AS seq FROM requests WHERE id = ?", a).seq;
    const before = promiseSeq();
    const lastSeq = ledger.changesSince(0).at(-1)?.seq ?? 0;

    merge(ledger, triage, b, a);

    const mergeSeq = ledger.changesSince(lastSeq)[0]?.writeSeq;
    assert.equal(typeof mergeSeq, "number", what);
    assert.equal(mergeSeq === before, false, what);
    assert.equal(promiseSeq(), taken ? mergeSeq : before, what);
    assert.deepEqual(ledger.getRequest(a).promise.value?.notify, taken ? [jiwon] : [], what);
  }
});

test("S22: 합치기가 여러 줄을 바꾸는 도중에 실패하면 두 요청, 목록, 변경 이력이 호출 전과 같다", (t) => {
  // B의 작업 둘이 B의 요청 보류를 물려받는 도중, 두 번째 물려받은 보류의 식별자를 만들 때 실패시킨다.
  let count = 0;
  let failAt = Number.POSITIVE_INFINITY;
  const ledger = openLedger({
    path: ":memory:",
    clock: () => new Date(at("09:00")),
    newId: () => {
      count += 1;
      if (count === failAt) {
        throw new Error("식별자를 만들지 못했다");
      }
      return `id-${count}`;
    },
  });
  t.after(() => ledger.close());
  const a = ledger.createRequest(triage, { decided: { title: "환불 지연 대응" } }).id;
  const b = ledger.createRequest(triage, { decided: { title: "환불 지연 문의" } }).id;
  const first = ledger.addTask(triage, { requestId: b, work: "환불 처리" }).id;
  const second = ledger.addTask(triage, { requestId: b, work: "고객에게 회신" }).id;
  ledger.placeHold(user, { requestId: b, resumeCondition: "정산팀의 답이 오면 재개" });
  ledger.addNotice(triage, { requestId: b, kind: "new_request", content: "새 요청" });
  const snapshot = (): unknown => [
    ledger.listRequests(),
    ledger.getRequest(a),
    ledger.getRequest(b),
    ledger.changesSince(0),
    ledger.listNotices(),
  ];
  const before = snapshot();

  // 첫 작업이 물려받은 보류의 식별자 다음이 두 번째 작업이 물려받은 보류의 식별자다.
  // 그때는 첫 작업의 속한 요청이 이미 A로 바뀌어 있고 첫 보류와 변경 이력도 쓰여 있다.
  failAt = count + 2;
  assert.throws(() => merge(ledger, triage, b, a), /식별자를 만들지 못했다/);

  assert.deepEqual(snapshot(), before);
  assert.deepEqual(
    ledger.getRequest(b).tasks.map((task) => task.id),
    [first, second],
  );
  assert.deepEqual(ledger.getRequest(a).tasks, []);
  // 실패한 쓰기가 순번을 쓰지 않았다. 다음 쓰기가 이어지는 순번을 받고, 이번에는 모두 옮겨진다.
  failAt = Number.POSITIVE_INFINITY;
  const lastSeq = ledger.changesSince(0).at(-1)?.seq ?? 0;
  merge(ledger, triage, b, a);
  assert.equal(ledger.changesSince(lastSeq)[0]?.seq, lastSeq + 1);
  assert.deepEqual(
    ledger.getRequest(a).tasks.map((task) => [task.id, task.onHold]),
    [
      [first, true],
      [second, true],
    ],
  );
});

test("조회하는 사이에 다른 연결이 요청을 합쳐도, 합쳐진 요청을 따라가는 조회는 한 시점의 내용을 돌려준다", (t) => {
  const { ledger, path } = openFileLedger(t);
  const writer = openLedger({ path });
  t.after(() => writer.close());
  const a = ledger.createRequest(triage, { decided: { title: "환불 지연 대응" } }).id;
  const b = ledger.createRequest(triage, { decided: { title: "환불 건 통합" } }).id;
  const c = ledger.createRequest(triage, { decided: { title: "환불 건 모음" } }).id;
  const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const notice = ledger.addNotice(triage, {
    requestId: a,
    kind: "new_request",
    content: "새 요청",
  });

  /**
   * 조회가 합쳐져 들어간 요청을 찾은 뒤, 그 요청의 것을 읽는 조회를 준비하는 순간에 다른 연결의 쓰기를 끼워 넣는다.
   * 시간을 기다리지 않고 두 조회 사이의 순서를 고정한다.
   */
  const during = <Result>(marker: string, write: () => void, read: () => Result): Result => {
    const prepare = DatabaseSync.prototype.prepare;
    let written = false;
    const mocked = t.mock.method(
      DatabaseSync.prototype,
      "prepare",
      function (this: DatabaseSync, ...args: Parameters<DatabaseSync["prepare"]>) {
        if (!written && args[0].includes(marker)) {
          written = true;
          write();
        }
        return prepare.apply(this, args);
      },
    );
    try {
      return read();
    } finally {
      mocked.mock.restore();
      assert.equal(written, true, `${marker}를 읽는 조회가 없었다`);
    }
  };
  const notices = (requestId: string): unknown =>
    ledger.listNotices({ requestId }).map((one) => [one.id, one.requestId]);

  // 알릴 일. 어느 시점에도 그 요청의 알릴 일이 없던 적은 없다.
  assert.deepEqual(notices(a), [[notice.id, a]]);
  const whileMerging = during(
    "FROM notices",
    () => writer.mergeRequests(triage, { fromRequestId: a, intoRequestId: b }),
    () => notices(a),
  );
  // 합치기 전의 시점이다. 합쳐 들어간 요청을 찾은 것과 알릴 일을 읽은 것이 같은 시점이다.
  assert.deepEqual(whileMerging, [[notice.id, a]]);
  assert.deepEqual(notices(a), [[notice.id, b]]);

  // 요청 조회도 같다. 합쳐져 들어간 요청을 찾은 뒤에 그 요청이 또 합쳐져도 한 시점의 내용이다.
  const view = during(
    "FROM tasks WHERE request_id",
    () => writer.mergeRequests(triage, { fromRequestId: b, intoRequestId: c }),
    () => ledger.getRequest(a),
  );
  assert.equal(view.id, b);
  assert.deepEqual(
    view.tasks.map((one) => one.id),
    [task],
  );
  assert.deepEqual(view.mergedFrom, [a]);
  const after = ledger.getRequest(a);
  assert.equal(after.id, c);
  assert.deepEqual(after.mergedFrom, [a, b]);
  assert.deepEqual(
    after.tasks.map((one) => one.id),
    [task],
  );
});

// 작업 30(묶음을 바꿀 때의 맡긴 범위). 합치기에서 확인 내용, 방향 변경, 다음 작업 판단의 기록. S38, S40, S47.

/** 요청 전체를 맡긴 A와 B. 둘 다 작업과 진행 중인 배정이 하나씩 있다. */
function mergeKit(t: TestContext) {
  const { ledger, row } = openFileLedger(t);
  const promise = { work: "중복 청구를 바로잡는다" };
  const { id: a } = ledger.createRequest(triage, { decided: { title: "A", promise } });
  const { id: b } = ledger.createRequest(triage, { decided: { title: "B", promise } });
  const { id: taskA } = ledger.addTask(triage, { requestId: a, work: "A의 작업" });
  const { id: taskB } = ledger.addTask(triage, { requestId: b, work: "B의 작업" });
  ledger.setDelegation(user, { requestId: a, content: "A 전체", whole: true });
  ledger.setDelegation(user, { requestId: b, content: "B 전체", whole: true });
  const { id: assignmentA } = ledger.assignTask(coordination, assignmentFor(ledger, a, taskA));
  const { id: assignmentB } = ledger.assignTask(coordination, assignmentFor(ledger, b, taskB));
  return { ledger, row, a, b, taskA, taskB, assignmentA, assignmentB };
}

test("S38: B의 약속한 일을 확인됨으로 판정한 뒤 B를 A에 합치면 그 확인 내용은 이력으로만 남고, 그 근거로 A를 닫을 수 없다", (t) => {
  const { ledger, row, a, b, assignmentB } = mergeKit(t);
  const { artifactIds } = ledger.addReport(coordination, {
    id: "report-b",
    assignmentId: assignmentB,
    kind: "result",
    content: "B를 끝냈다",
    artifacts: [{ title: "수정 내역", content: "B의 수정 내역" }],
  });
  const artifact = { kind: "artifact", artifactId: artifactIds[0] ?? "" } as const;
  const { id: checkId } = ledger.recordCheck(verifier, {
    requestId: b,
    verdict: "met",
    evidence: [artifact],
  });
  const basisBefore = ledger.getRequest(a).planBasisSeq;
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  // 확인 내용의 줄은 B의 것으로 남는다.
  assert.equal(row("SELECT request_id FROM checks WHERE id = ?", checkId).request_id, b);
  const view = ledger.getRequest(a);
  assert.ok(view.checks.some((check) => check.id === checkId));
  // 합쳐 온 요청의 판정은 기준 순번에 세지 않는다. 기준 순번은 합치면서 작업이 바뀐 순번이다.
  assert.equal(view.planBasisSeq, lastWriteSeq(ledger));
  assert.ok(view.planBasisSeq > basisBefore);
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId: a,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [artifact] }],
      }),
    rejectsWith("artifact_unchecked"),
  );
  assert.equal(ledger.getRequest(a).closure, null);
});

test("S40, S47: B를 A에 합치면 B에 준 방향 변경과 다음 작업 판단의 기록은 A에서 조회되지만, B에 준 방향 변경은 A에 원래 있던 배정에 전달할 것이 되지 않는다", (t) => {
  const { ledger, row, a, b, taskB, assignmentA, assignmentB } = mergeKit(t);
  const { id: toB } = ledger.addDirection(user, { requestId: b, content: "B에 준 것" });
  const { id: toTaskB } = ledger.addDirection(user, {
    requestId: b,
    taskId: taskB,
    content: "B의 작업에 준 것",
  });
  const { id: toA } = ledger.addDirection(user, { requestId: a, content: "A에 준 것" });
  const { id: planB } = ledger.recordPlan(coordination, {
    requestId: b,
    basisSeq: ledger.getRequest(b).planBasisSeq,
    answers: [],
  });
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  const mergeSeq = lastWriteSeq(ledger);
  // 원래 식별자의 줄을 보면 요청만 가리키는 방향 변경과 기록이 A로 옮겨졌다.
  for (const id of [toB, toTaskB]) {
    assert.equal(row("SELECT request_id FROM directions WHERE id = ?", id).request_id, a, id);
  }
  assert.equal(row("SELECT request_id FROM plans WHERE id = ?", planB).request_id, a);
  const view = ledger.getRequest(a);
  assert.deepEqual(
    view.directions.map((direction) => direction.id),
    [toB, toTaskB, toA],
  );
  assert.deepEqual(
    view.plans.map((plan) => plan.id),
    [planB],
  );
  const deliverable = (assignmentId: string) =>
    view.assignments
      .find((one) => one.id === assignmentId)
      ?.deliverables.directions.map((one) => one.directionId);
  assert.deepEqual(deliverable(assignmentA), [toA]);
  assert.deepEqual(deliverable(assignmentB), [toB, toTaskB]);
  // A에 원래 있던 배정에 B의 방향 변경을 전달하면 거부된다.
  assert.throws(
    () =>
      ledger.addInstruction(coordination, {
        assignmentId: assignmentA,
        kind: "relay",
        content: "전합니다",
        delivers: { kind: "direction", directionId: toB },
      }),
    rejectsWith("relay_not_deliverable"),
  );
  // 두 요청의 건에 옮긴 방향 변경과 기록이 적힌다. 내용은 적지 않는다.
  const sides = ledger
    .changesSince(0)
    .filter((change) => change.writeSeq === mergeSeq && change.target.kind === "request");
  assert.deepEqual(
    sides.map((change) => {
      const moved = (change.after as { moved: Record<string, unknown> }).moved;
      return [change.target.id, moved.directions, moved.plans];
    }),
    [
      [b, [toTaskB, toB], [planB]],
      [a, [toTaskB, toB], [planB]],
    ],
  );
  assert.equal(JSON.stringify(sides).includes("B에 준 것"), false);
  // B에 준 방향 변경의 변경 이력도 A의 조회에 나온다.
  assert.deepEqual(
    view.changes
      .filter((change) => change.action === "addDirection")
      .map((change) => change.target.id),
    [toB, toTaskB, toA],
  );
});

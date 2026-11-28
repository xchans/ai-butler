// 작업 17(묶음 보호)의 완료 조건을 확인한다. S6의 기록과 연결 부분, 묶음 행의 기록과 연결 칸,
// 답하면서 기록을 연결하고 옮기고 끊는 쓰기, S32의 옮겨 온 기록.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import type { Ledger, LinkRole } from "./index.ts";
import {
  at,
  connector,
  jiwon,
  openTestLedger,
  rejectsWith,
  stored,
  type TestClock,
  triage,
  user,
  verifier,
} from "./test-support.ts";

/** 요청 둘(A, B)과, 기록을 하나씩 더하는 도우미를 준비한다. */
function setup(t: TestContext): {
  ledger: Ledger;
  clock: TestClock;
  a: string;
  b: string;
  /** 새 기록을 더하고 그 식별자를 돌려준다. */
  record(sourceId: string): string;
} {
  const { ledger, clock } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "환불 지연 대응" } }).id;
  const b = ledger.createRequest(triage, { decided: { title: "정산 오류 확인" } }).id;
  return {
    ledger,
    clock,
    a,
    b,
    record(sourceId) {
      return ledger.addRevision(connector, {
        source: "slack",
        sourceId,
        originalAt: at("08:00"),
        body: `${sourceId}의 메시지`,
      }).recordId;
    },
  };
}

type LinkSummary = { recordId: string; role: LinkRole; taskId: string | null; userSet: boolean };

/** 그 요청의 연결들. 식별자를 뺀 내용이다. */
function linksOf(ledger: Ledger, requestId: string): LinkSummary[] {
  return ledger
    .getRequest(requestId)
    .links.map(({ recordId, role, taskId, userSet }) => ({ recordId, role, taskId, userSet }));
}

function severedOf(ledger: Ledger, requestId: string): readonly string[] {
  return ledger.getRequest(requestId).severedRecordIds;
}

test("S6: 묶음 행의 사용자 칸. 사용자는 기록을 옮기고 연결을 끊을 수 있고, 사용자가 정한 것으로 표시된다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const jira = record("msg-2");
  const moved = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const cut = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });
  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "intake", taskId: null, userSet: false },
    { recordId: jira, role: "progress", taskId: null, userSet: false },
  ]);

  // 기록을 옮긴다. 역할은 그대로이고 사용자가 정한 연결이 된다.
  assert.deepEqual(ledger.moveRecord(user, { linkId: moved.id, toRequestId: b }), {
    id: moved.id,
    merged: false,
  });
  assert.deepEqual(linksOf(ledger, b), [
    { recordId: slack, role: "intake", taskId: null, userSet: true },
  ]);

  // 연결을 끊는다. 끊은 연결은 지워지고, 끊었다는 표시가 기록과 요청의 쌍으로 남는다.
  ledger.unlinkRecord(user, { linkId: cut.id });
  assert.deepEqual(linksOf(ledger, a), []);
  // 사용자가 옮겨 낸 기록도 떠난 요청에서 끊은 것으로 남는다.
  assert.deepEqual(severedOf(ledger, a), [slack, jira]);
  assert.deepEqual(severedOf(ledger, b), []);
});

test("S6: 묶음 행의 비서 칸. 사용자가 옮긴 기록을 비서가 옮길 수 없고, 사용자가 정한 연결을 끊을 수 없다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "쿠폰 오발급 조사" } }).id;
  const slack = record("msg-1");
  const jira = record("msg-2");
  const memo = record("msg-3");
  // 사용자가 옮긴 연결, 사용자가 만든 연결, 비서가 만든 뒤 사용자가 다시 연결한 연결.
  const moved = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  ledger.moveRecord(user, { linkId: moved.id, toRequestId: b });
  const made = ledger.linkRecord(user, { recordId: jira, requestId: b, role: "progress" });
  const relinked = ledger.linkRecord(triage, { recordId: memo, requestId: b, role: "progress" });
  ledger.linkRecord(user, { recordId: memo, requestId: b, role: "progress" });
  const before = ledger.changesSince(0).length;

  for (const link of [moved, made, relinked]) {
    assert.throws(
      () => ledger.moveRecord(triage, { linkId: link.id, toRequestId: c }),
      rejectsWith("user_link_protected"),
    );
    assert.throws(
      () => ledger.unlinkRecord(verifier, { linkId: link.id }),
      rejectsWith("user_link_protected"),
    );
  }
  // 거부된 쓰기는 아무것도 바꾸지 않는다.
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(linksOf(ledger, b), [
    { recordId: slack, role: "intake", taskId: null, userSet: true },
    { recordId: jira, role: "progress", taskId: null, userSet: true },
    { recordId: memo, role: "progress", taskId: null, userSet: true },
  ]);
  assert.deepEqual(linksOf(ledger, c), []);

  // 사용자는 자기가 정한 연결을 다시 옮기고 끊을 수 있다.
  ledger.moveRecord(user, { linkId: moved.id, toRequestId: c });
  ledger.unlinkRecord(user, { linkId: made.id });
  assert.deepEqual(linksOf(ledger, c), [
    { recordId: slack, role: "intake", taskId: null, userSet: true },
  ]);
});

test("S6: 비서가 만든 연결은 비서가 옮기고 끊을 수 있고, 끊었다는 표시가 남지 않는다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const jira = record("msg-2");
  const first = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const second = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });

  ledger.moveRecord(verifier, { linkId: first.id, toRequestId: b });
  ledger.unlinkRecord(verifier, { linkId: second.id });

  // 비서가 옮긴 연결은 사용자가 정한 연결이 아니다.
  assert.deepEqual(linksOf(ledger, b), [
    { recordId: slack, role: "intake", taskId: null, userSet: false },
  ]);
  assert.deepEqual(linksOf(ledger, a), []);
  assert.deepEqual(severedOf(ledger, a), []);
  // 표시가 없으므로 비서가 다시 연결할 수 있다.
  ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });
  assert.equal(linksOf(ledger, a).length, 2);
});

test("S6: 사용자가 A에서 끊은 연결을 비서가 linkRecord로 A에 다시 만들 수 없다. 어느 역할로도, 어느 작업에도 그렇다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
  ledger.unlinkRecord(user, { linkId: link.id });
  const before = ledger.changesSince(0).length;

  const roles: LinkRole[] = ["intake", "progress", "completion_evidence", "delivery"];
  for (const role of roles) {
    for (const taskId of [null, task]) {
      assert.throws(
        () => ledger.linkRecord(triage, { recordId: slack, requestId: a, taskId, role }),
        rejectsWith("link_severed_by_user"),
        `${role}, 작업 ${taskId}`,
      );
    }
  }
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(linksOf(ledger, a), []);

  // 기록과 요청의 쌍으로 막는다. 같은 기록을 다른 요청에 연결하는 것과 다른 기록을 A에 연결하는 것은 막지 않는다.
  ledger.linkRecord(triage, { recordId: slack, requestId: b, role: "progress" });
  ledger.linkRecord(triage, { recordId: record("msg-2"), requestId: a, role: "progress" });

  // 사용자가 다시 연결하면 제한이 풀린다.
  ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  assert.deepEqual(severedOf(ledger, a), []);
  ledger.linkRecord(triage, { recordId: slack, requestId: a, taskId: task, role: "progress" });
  assert.deepEqual(
    linksOf(ledger, a).filter((one) => one.recordId === slack),
    [
      { recordId: slack, role: "intake", taskId: null, userSet: true },
      { recordId: slack, role: "progress", taskId: task, userSet: false },
    ],
  );
});

test("S6: 한 기록의 연결 가운데 일부만 끊어도 비서는 그 기록을 그 요청에 새로 연결할 수 없고, 남아 있는 연결은 그대로다", (t) => {
  const { ledger, a, record } = setup(t);
  const slack = record("msg-1");
  const intake = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const progress = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });

  ledger.unlinkRecord(user, { linkId: progress.id });

  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "intake", taskId: null, userSet: false },
  ]);
  assert.deepEqual(severedOf(ledger, a), [slack]);
  // 끊은 역할뿐 아니라 다른 역할로도 새로 연결할 수 없다.
  for (const role of ["progress", "delivery"] as const) {
    assert.throws(
      () => ledger.linkRecord(triage, { recordId: slack, requestId: a, role }),
      rejectsWith("link_severed_by_user"),
    );
  }
  // 남아 있는 연결을 비서가 다시 연결하는 것은 새로 연결하는 것이 아니어서, 있던 연결을 그대로 돌려준다.
  const before = ledger.changesSince(0).length;
  assert.deepEqual(ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" }), {
    id: intake.id,
    added: false,
  });
  assert.equal(ledger.changesSince(0).length, before);

  // 사용자가 남아 있는 연결을 다시 연결해도 새 지시다. 표시가 지워지고 사용자가 정한 연결이 된다.
  ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  assert.deepEqual(severedOf(ledger, a), []);
  // 연결의 건에는 사용자가 정한 연결이 된 것이, 요청의 건에는 사라진 끊었다는 표시가 남는다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [change.action, change.target, change.before, change.after]),
    [
      ["linkRecord", { kind: "link", id: intake.id }, { userSet: false }, { userSet: true }],
      [
        "linkRecord",
        { kind: "request", id: a },
        {},
        {
          linked: [{ linkId: intake.id, recordId: slack, reason: null }],
          severedRemoved: [slack],
        },
      ],
    ],
  );
  ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
});

test("사용자가 이미 정한 연결을 다시 연결해 끊었다는 표시만 지워도 변경 이력이 남는다", (t) => {
  const { ledger, a, record } = setup(t);
  const slack = record("msg-1");
  const intake = ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  const progress = ledger.linkRecord(user, { recordId: slack, requestId: a, role: "progress" });
  ledger.unlinkRecord(user, { linkId: progress.id });
  const before = ledger.changesSince(0).length;

  ledger.linkRecord(user, {
    recordId: slack,
    requestId: a,
    role: "intake",
    reason: "접수 원본이 맞다",
  });

  assert.deepEqual(severedOf(ledger, a), []);
  // 연결의 값은 바뀌지 않아 연결의 건이 없다. 요청의 건에서 어느 연결을 왜 다시 연결했는지 안다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [change.target, change.before, change.after, change.reason]),
    [
      [
        { kind: "request", id: a },
        {},
        {
          linked: [{ linkId: intake.id, recordId: slack, reason: "접수 원본이 맞다" }],
          severedRemoved: [slack],
        },
        "접수 원본이 맞다",
      ],
    ],
  );
  // 지울 표시도 없으면 아무것도 바뀌지 않는다.
  const after = ledger.changesSince(0).length;
  ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  assert.equal(ledger.changesSince(0).length, after);
});

test("S6: 사용자가 moveRecord로 A에서 옮겨 낸 기록은 비서가 A에 다시 연결하거나 옮겨 올 수 없고, 사용자가 옮겨 오면 표시가 지워진다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  ledger.moveRecord(user, { linkId: link.id, toRequestId: b });
  assert.deepEqual(severedOf(ledger, a), [slack]);

  assert.throws(
    () => ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" }),
    rejectsWith("link_severed_by_user"),
  );
  // 비서가 B에 따로 만든 연결도 A로 옮길 수 없다. 사용자가 끊은 요청으로 옮기는 것이기 때문이다.
  const own = ledger.linkRecord(triage, { recordId: slack, requestId: b, role: "progress" });
  assert.throws(
    () => ledger.moveRecord(triage, { linkId: own.id, toRequestId: a }),
    rejectsWith("link_severed_by_user"),
  );
  assert.deepEqual(linksOf(ledger, a), []);

  // 사용자가 옮겨 오면 새 지시다. A의 표시는 지워지고, 이번에는 떠난 B에 표시가 남는다.
  ledger.moveRecord(user, { linkId: own.id, toRequestId: a });
  assert.deepEqual(severedOf(ledger, a), []);
  assert.deepEqual(severedOf(ledger, b), [slack]);
  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "progress", taskId: null, userSet: true },
  ]);
  // B에는 사용자가 앞서 옮겨 온 연결이 남아 있다.
  assert.deepEqual(linksOf(ledger, b), [
    { recordId: slack, role: "intake", taskId: null, userSet: true },
  ]);
});

test("moveRecord: 같은 요청 안에서 작업만 바꿀 수 있고, 옮겨 갈 작업은 옮겨 갈 요청의 작업이어야 한다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const investigate = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const other = ledger.addTask(triage, { requestId: b, work: "정산 내역 대조" }).id;
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
  const before = ledger.changesSince(0).length;

  ledger.moveRecord(triage, { linkId: link.id, toRequestId: a, toTaskId: investigate });

  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "progress", taskId: investigate, userSet: false },
  ]);
  // 한 요청 안에서 옮긴 것은 두 요청에 걸친 쓰기가 아니다. 연결의 건 하나만 남고 끊었다는 표시도 남지 않는다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [
        change.action,
        change.target,
        change.requestId,
        change.before,
        change.after,
      ]),
    [
      [
        "moveRecord",
        { kind: "link", id: link.id },
        a,
        { requestId: a, taskId: null, userSet: false },
        { requestId: a, taskId: investigate, userSet: false },
      ],
    ],
  );
  ledger.moveRecord(user, { linkId: link.id, toRequestId: a });
  assert.deepEqual(severedOf(ledger, a), []);
  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "progress", taskId: null, userSet: true },
  ]);

  // 다른 요청의 작업으로 옮길 때는 그 요청과 함께 가리킨다.
  assert.throws(
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: a, toTaskId: other }),
    rejectsWith("task_not_in_request"),
  );
  ledger.moveRecord(user, { linkId: link.id, toRequestId: b, toTaskId: other });
  assert.deepEqual(linksOf(ledger, b), [
    { recordId: slack, role: "progress", taskId: other, userSet: true },
  ]);
});

test("moveRecord와 unlinkRecord: 없는 연결, 지금 있는 곳과 같은 곳, 틀린 인자는 거부된다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const link = ledger.linkRecord(triage, {
    recordId: record("msg-1"),
    requestId: a,
    role: "intake",
  });
  const before = ledger.changesSince(0).length;

  assert.throws(
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: a }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () => ledger.moveRecord(user, { linkId: "link-none", toRequestId: b }),
    rejectsWith("link_not_found"),
  );
  assert.throws(
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: "request-none" }),
    rejectsWith("request_not_found"),
  );
  assert.throws(
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: b, toTaskId: "task-none" }),
    rejectsWith("task_not_found"),
  );
  assert.throws(
    // @ts-expect-error 모르는 항목은 받지 않는다.
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: b, role: "progress" }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () => ledger.unlinkRecord(user, { linkId: "link-none" }),
    rejectsWith("link_not_found"),
  );
  // @ts-expect-error 연결은 식별자로 가리킨다.
  assert.throws(() => ledger.unlinkRecord(user, {}), rejectsWith("invalid_argument"));
  assert.equal(ledger.changesSince(0).length, before);

  // 끊은 연결은 없는 연결이다.
  ledger.unlinkRecord(user, { linkId: link.id });
  assert.throws(
    () => ledger.unlinkRecord(user, { linkId: link.id }),
    rejectsWith("link_not_found"),
  );
  assert.throws(
    () => ledger.moveRecord(user, { linkId: link.id, toRequestId: b }),
    rejectsWith("link_not_found"),
  );
});

test("moveRecord: 옮겨 간 곳에 같은 기록의 같은 역할 연결이 이미 있으면 하나로 합치고, 어느 한쪽이라도 사용자가 정한 연결이었으면 남는 연결도 그렇다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const jira = record("msg-2");

  // 사용자가 정한 연결을 사용자가 옮겨 비서가 만든 연결과 겹친다.
  const mine = ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  const theirs = ledger.linkRecord(triage, { recordId: slack, requestId: b, role: "intake" });
  const before = ledger.changesSince(0).length;
  assert.deepEqual(ledger.moveRecord(user, { linkId: mine.id, toRequestId: b }), {
    id: theirs.id,
    merged: true,
  });
  assert.deepEqual(linksOf(ledger, a), []);
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => [link.id, link.userSet]),
    [[theirs.id, true]],
  );
  // 사라진 연결의 이전 값과 남은 연결의 식별자가 남고, 두 요청에 한 건씩 남는다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [change.target, change.requestId, change.before, change.after]),
    [
      [
        { kind: "link", id: mine.id },
        a,
        { recordId: slack, requestId: a, taskId: null, role: "intake", userSet: true },
        { mergedInto: theirs.id },
      ],
      [{ kind: "link", id: theirs.id }, b, { userSet: false }, { userSet: true }],
      [
        { kind: "request", id: a },
        a,
        {},
        {
          movedOut: [
            {
              linkId: mine.id,
              recordId: slack,
              toRequestId: b,
              reason: null,
              mergedInto: theirs.id,
            },
          ],
          severedAdded: [slack],
        },
      ],
      [
        { kind: "request", id: b },
        b,
        {},
        {
          movedIn: [
            {
              linkId: mine.id,
              recordId: slack,
              fromRequestId: a,
              reason: null,
              mergedInto: theirs.id,
            },
          ],
        },
      ],
    ],
  );

  // 비서가 만든 연결을 비서가 옮겨 사용자가 정한 연결과 겹쳐도 남는 연결은 사용자가 정한 연결이다.
  const kept = ledger.linkRecord(user, { recordId: jira, requestId: b, role: "progress" });
  const extra = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });
  assert.deepEqual(ledger.moveRecord(triage, { linkId: extra.id, toRequestId: b }), {
    id: kept.id,
    merged: true,
  });
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => [link.id, link.userSet]),
    [
      [theirs.id, true],
      [kept.id, true],
    ],
  );
  // 겹쳐 합쳐진 것은 받는 요청에 새로 더해진 것이 아니다. 사용자 지정이 걸린 제목을 그것만으로는 바꿀 수 없다.
  ledger.updateRequest(user, { requestId: b, title: "정산 오류 확인(사용자가 고침)" });
  const memo = record("msg-3");
  const again = ledger.linkRecord(triage, { recordId: memo, requestId: a, role: "delivery" });
  ledger.linkRecord(triage, { recordId: memo, requestId: b, role: "delivery" });
  ledger.updateRequest(user, { requestId: b, title: "정산 오류 확인(다시 고침)" });
  ledger.moveRecord(triage, { linkId: again.id, toRequestId: b });
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: b, title: "비서가 고친 제목" }),
    rejectsWith("user_set_protected", ["title"]),
  );
});

test("moveRecord: 두 요청에 걸친 쓰기는 연결의 건과, 떠나는 요청과 받는 요청에 한 건씩을 같은 쓰기 순번으로 남긴다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const before = ledger.changesSince(0).length;

  ledger.moveRecord(user, { linkId: link.id, toRequestId: b, reason: "정산 건의 접수 원본이다" });

  const changes = ledger.changesSince(before);
  assert.deepEqual(
    changes.map((change) => [change.target, change.requestId, change.before, change.after]),
    [
      [
        { kind: "link", id: link.id },
        b,
        { requestId: a, taskId: null, userSet: false },
        { requestId: b, taskId: null, userSet: true },
      ],
      // 떠나는 요청의 건에는 나간 연결과 상대 요청, 사유, 새로 생긴 끊었다는 표시가 남는다.
      [
        { kind: "request", id: a },
        a,
        {},
        {
          movedOut: [
            {
              linkId: link.id,
              recordId: slack,
              toRequestId: b,
              reason: "정산 건의 접수 원본이다",
            },
          ],
          severedAdded: [slack],
        },
      ],
      [
        { kind: "request", id: b },
        b,
        {},
        {
          movedIn: [
            {
              linkId: link.id,
              recordId: slack,
              fromRequestId: a,
              reason: "정산 건의 접수 원본이다",
            },
          ],
        },
      ],
    ],
  );
  for (const change of changes) {
    assert.equal(change.writeSeq, changes[0]?.seq);
    assert.equal(change.action, "moveRecord");
    assert.deepEqual(change.actor, user);
    assert.equal(change.reason, "정산 건의 접수 원본이다");
    // 묶음을 바로잡은 것은 다음 유사 업무에도 적용할 정정이다.
    assert.deepEqual(change.appliesTo, { scope: "similar_future", stated: false });
  }
  // 옮겨 온 연결의 예전 이력은 연결의 식별자로 찾아, 받는 요청의 조회에 나온다.
  assert.deepEqual(
    ledger
      .getRequest(b)
      .changes.filter((change) => change.target.id === link.id)
      .map((change) => change.action),
    ["linkRecord", "moveRecord"],
  );
});

test("unlinkRecord: 끊은 연결의 내용이 변경 이력의 이전 값에 모두 남는다", (t) => {
  const { ledger, a, record } = setup(t);
  const slack = record("msg-1");
  const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const link = ledger.linkRecord(user, {
    recordId: slack,
    requestId: a,
    taskId: task,
    role: "completion_evidence",
  });
  const before = ledger.changesSince(0).length;

  ledger.unlinkRecord(user, { linkId: link.id, appliesTo: "this_request" });

  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [
        change.action,
        change.target,
        change.requestId,
        change.before,
        change.after,
        change.appliesTo,
      ]),
    [
      [
        "unlinkRecord",
        { kind: "link", id: link.id },
        a,
        { recordId: slack, requestId: a, taskId: task, role: "completion_evidence", userSet: true },
        null,
        { scope: "this_request", stated: true },
      ],
      // 새로 생긴 끊었다는 표시는 요청의 건에 남는다.
      [
        "unlinkRecord",
        { kind: "request", id: a },
        a,
        {},
        {
          unlinked: [{ linkId: link.id, recordId: slack, reason: null }],
          severedAdded: [slack],
        },
        { scope: "this_request", stated: true },
      ],
    ],
  );
  // 같은 기록의 다른 연결을 또 끊어도 표시는 이미 있다. 바뀌지 않은 표시는 적지 않는다.
  const other = ledger.linkRecord(user, { recordId: slack, requestId: a, role: "progress" });
  assert.deepEqual(severedOf(ledger, a), []);
  const first = ledger.linkRecord(user, { recordId: slack, requestId: a, role: "intake" });
  ledger.unlinkRecord(user, { linkId: other.id });
  const again = ledger.changesSince(0).length;
  ledger.unlinkRecord(user, { linkId: first.id });
  assert.deepEqual(
    ledger.changesSince(again).map((change) => change.target.kind),
    ["link"],
  );
  assert.deepEqual(severedOf(ledger, a), [slack]);
  // 끊은 연결의 이력은 그 요청에 속해 있을 때 남은 건으로 조회된다.
  assert.deepEqual(
    ledger
      .getRequest(a)
      .changes.filter((change) => change.target.id === link.id)
      .map((change) => change.action),
    ["linkRecord", "unlinkRecord"],
  );
});

test("S22: 닫혔거나 끝내기로 정한 요청에도 기록을 연결하고 옮기고 끊을 수 있다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const jira = record("msg-2");
  const stay = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const leave = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });
  ledger.updateRequest(triage, { requestId: b, requester: jiwon });

  // A는 닫혔고 B는 끝내기로 정했다.
  ledger.closeRequest(user, { requestId: a, closedReason: "completed" });
  ledger.setEnding(user, { requestId: b, endingReason: "declined" });
  assert.equal(ledger.getRequest(a).state, "done");
  assert.notEqual(ledger.getRequest(b).ending, null);

  ledger.moveRecord(triage, { linkId: leave.id, toRequestId: b });
  ledger.unlinkRecord(triage, { linkId: stay.id });
  ledger.linkRecord(triage, { recordId: record("msg-3"), requestId: a, role: "delivery" });
  const back = ledger.linkRecord(triage, { recordId: slack, requestId: b, role: "progress" });
  ledger.moveRecord(triage, { linkId: back.id, toRequestId: a });

  assert.deepEqual(
    linksOf(ledger, a).map((link) => link.role),
    // 연결은 만든 순서대로 나온다. 옮겨 온 연결도 만든 때의 자리다.
    ["delivery", "progress"],
  );
  assert.deepEqual(
    linksOf(ledger, b).map((link) => link.recordId),
    [jira],
  );
});

test("S32: 사용자가 제목을 고친 뒤 다른 요청에서 기록이 옮겨 오면 비서가 근거 없이 제목을 바꿀 수 있다. 떠난 요청은 그렇지 않다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const link = ledger.linkRecord(triage, {
    recordId: record("msg-1"),
    requestId: a,
    role: "intake",
  });
  ledger.updateRequest(user, { requestId: a, title: "환불 지연 대응(사용자가 고침)" });
  ledger.updateRequest(user, { requestId: b, title: "정산 오류 확인(사용자가 고침)" });
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: b, title: "정산 오류와 환불 지연" }),
    rejectsWith("user_set_protected", ["title"]),
  );

  // 시계가 멈춰 시각이 같아도 제목을 쓴 뒤의 쓰기면 센다.
  ledger.moveRecord(triage, { linkId: link.id, toRequestId: b });

  ledger.updateRequest(triage, { requestId: b, title: "정산 오류와 환불 지연" });
  const title = ledger.getRequest(b).title;
  assert.deepEqual(
    [title.value, title.setBy, title.userSet],
    ["정산 오류와 환불 지연", "assistant", true],
  );
  // 기록이 떠난 요청에는 더해진 것이 없다.
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: a, title: "비서가 고친 제목" }),
    rejectsWith("user_set_protected", ["title"]),
  );
  // 더해진 것 없이 비서가 또 바꾸면 거부된다.
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: b, title: "또 고친 제목" }),
    rejectsWith("user_set_protected", ["title"]),
  );
});

test("확인할 사항에 답하면서 끊었던 기록을 다시 연결하면, 답과 연결이 함께 저장되고 연결의 변경 이력에 그 답이 근거로 남는다", (t) => {
  const { ledger, a, record } = setup(t);
  const slack = record("msg-1");
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
  ledger.unlinkRecord(user, { linkId: link.id });
  // 비서는 다시 연결할 수 없으므로 확인할 사항으로 묻는다.
  assert.throws(
    () => ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" }),
    rejectsWith("link_severed_by_user"),
  );
  const item = ledger.raiseOpenItem(triage, {
    requestId: a,
    kind: "question",
    content: "이 메시지를 이 요청의 진행 기록으로 연결해도 될까요?",
  });
  const before = ledger.changesSince(0).length;

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "연결해 주세요",
    changes: [
      {
        action: "linkRecord",
        input: { recordId: slack, requestId: a, role: "progress", reason: "후속 문의였다" },
      },
    ],
  });

  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "progress", taskId: null, userSet: true },
  ]);
  assert.deepEqual(severedOf(ledger, a), []);
  const changes = ledger.changesSince(before);
  assert.deepEqual(
    changes.map((change) => [change.action, change.target.kind, change.evidence, change.reason]),
    [
      ["resolveOpenItem", "open_item", [], null],
      ["linkRecord", "link", [{ kind: "answer", openItemId: item.id }], "후속 문의였다"],
      // 사라진 끊었다는 표시는 요청의 건에 남고, 그 건에도 답이 근거로 붙는다.
      ["linkRecord", "request", [{ kind: "answer", openItemId: item.id }], "후속 문의였다"],
    ],
  );
  assert.deepEqual(changes[2]?.after, {
    linked: [
      { linkId: ledger.getRequest(a).links[0]?.id, recordId: slack, reason: "후속 문의였다" },
    ],
    severedRemoved: [slack],
  });
  for (const change of changes) {
    assert.equal(change.writeSeq, changes[0]?.seq);
  }
  // 사용자가 다시 연결했으므로 비서도 그 기록을 그 요청에 연결할 수 있다.
  ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "delivery" });
});

test("확인할 사항에 답하면서 기록을 옮기고 끊을 수 있다. 옮기는 쓰기는 옮기기 전의 요청과 옮겨 갈 요청 가운데 하나가 그 요청이면 된다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "쿠폰 오발급 조사" } }).id;
  const out = ledger.linkRecord(triage, {
    recordId: record("msg-1"),
    requestId: a,
    role: "intake",
  });
  const inward = ledger.linkRecord(triage, {
    recordId: record("msg-2"),
    requestId: b,
    role: "progress",
  });
  const cut = ledger.linkRecord(triage, {
    recordId: record("msg-3"),
    requestId: a,
    role: "progress",
  });
  const item = ledger.raiseOpenItem(triage, {
    requestId: a,
    kind: "question",
    content: "기록 셋이 어느 요청의 것인지 확인해 주세요",
  });
  const before = ledger.changesSince(0).length;

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "첫째는 정산 건으로, 둘째는 이 건으로 옮기고 셋째는 빼 주세요",
    changes: [
      // 그 요청의 기록을 옮겨 낸다.
      { action: "moveRecord", input: { linkId: out.id, toRequestId: b, reason: "정산 건이다" } },
      // 다른 요청의 기록을 그 요청으로 옮겨 온다.
      { action: "moveRecord", input: { linkId: inward.id, toRequestId: a, reason: "환불 건이다" } },
      { action: "unlinkRecord", input: { linkId: cut.id } },
    ],
  });

  assert.deepEqual(
    ledger.getRequest(a).links.map((link) => link.id),
    [inward.id],
  );
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => link.id),
    [out.id],
  );
  const changes = ledger.changesSince(before);
  // 옮긴 연결마다 한 건이고, 요청의 건은 쓰기 이름마다 요청에 하나다. 기록 둘을 옮겼어도 그렇다.
  assert.deepEqual(
    changes.map((change) => [change.action, change.target.kind, change.target.id]),
    [
      ["resolveOpenItem", "open_item", item.id],
      ["moveRecord", "link", out.id],
      ["moveRecord", "link", inward.id],
      ["unlinkRecord", "link", cut.id],
      ["moveRecord", "request", a],
      ["moveRecord", "request", b],
      ["unlinkRecord", "request", a],
    ],
  );
  const keys = changes.map((change) =>
    JSON.stringify([change.writeSeq, change.action, change.target]),
  );
  assert.equal(
    new Set(keys).size,
    keys.length,
    "한 쓰기 안에서 대상과 쓰기 이름이 같은 건은 하나뿐이다",
  );
  // 요청의 건 하나에서 나간 것과 들어온 것, 상대 요청, 옮기기마다의 사유를 알 수 있다.
  const [recordA, recordB, recordC] = ["msg-1", "msg-2", "msg-3"].map(
    (sourceId) =>
      ledger
        .changesSince(0)
        .find(
          (change) =>
            change.target.kind === "record" &&
            (change.after as { sourceId?: string }).sourceId === sourceId,
        )?.target.id,
  );
  assert.deepEqual(
    changes.slice(4).map((change) => [change.target.id, change.after, change.reason]),
    [
      [
        a,
        {
          movedOut: [{ linkId: out.id, recordId: recordA, toRequestId: b, reason: "정산 건이다" }],
          movedIn: [
            { linkId: inward.id, recordId: recordB, fromRequestId: b, reason: "환불 건이다" },
          ],
          severedAdded: [recordA],
        },
        // 옮기기마다 사유가 달라 건의 사유는 비우고, 옮기기마다의 사유로 안다.
        null,
      ],
      [
        b,
        {
          movedOut: [
            { linkId: inward.id, recordId: recordB, toRequestId: a, reason: "환불 건이다" },
          ],
          movedIn: [{ linkId: out.id, recordId: recordA, fromRequestId: a, reason: "정산 건이다" }],
          severedAdded: [recordB],
        },
        null,
      ],
      [
        a,
        {
          unlinked: [{ linkId: cut.id, recordId: recordC, reason: null }],
          severedAdded: [recordC],
        },
        null,
      ],
    ],
  );
  for (const change of changes.slice(1)) {
    assert.deepEqual(change.evidence, [{ kind: "answer", openItemId: item.id }]);
    assert.equal(change.writeSeq, changes[0]?.seq);
  }

  // 두 요청 모두 그 확인할 사항의 요청이 아니면 거부되고 답도 저장되지 않는다.
  const elsewhere = ledger.linkRecord(triage, {
    recordId: record("msg-4"),
    requestId: b,
    role: "progress",
  });
  const second = ledger.raiseOpenItem(triage, {
    requestId: a,
    kind: "question",
    content: "또 확인",
  });
  const beforeRejected = ledger.changesSince(0).length;
  const outside: Parameters<Ledger["resolveOpenItem"]>[1]["changes"][] = [
    [{ action: "moveRecord", input: { linkId: elsewhere.id, toRequestId: c } }],
    // 연결하고 끊는 쓰기는 그 요청의 연결만 받는다.
    [{ action: "unlinkRecord", input: { linkId: elsewhere.id } }],
    [
      {
        action: "linkRecord",
        input: { recordId: elsewhere.id, requestId: b, role: "progress" },
      },
    ],
  ];
  for (const changesOutside of outside) {
    assert.throws(
      () =>
        ledger.resolveOpenItem(user, {
          openItemId: second.id,
          answer: "그렇게 해 주세요",
          ...(changesOutside === undefined ? {} : { changes: changesOutside }),
        }),
      rejectsWith("change_outside_request"),
    );
  }
  assert.equal(ledger.changesSince(0).length, beforeRejected);
  assert.equal(ledger.getRequest(a).openItems.find((one) => one.id === second.id)?.resolved, false);
});

test("확인할 사항에 답하면서 한 연결에 같은 쓰기를 두 번 넣을 수 없고, 요청을 합치거나 나누거나 작업을 옮기는 쓰기는 함께 넣을 수 없다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const slack = record("msg-1");
  const link = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  const before = ledger.changesSince(0).length;
  const answer = (changes: readonly unknown[]): void => {
    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "그렇게 해 주세요",
      changes: changes as never,
    });
  };

  assert.throws(
    () =>
      answer([
        { action: "moveRecord", input: { linkId: link.id, toRequestId: b } },
        { action: "moveRecord", input: { linkId: link.id, toRequestId: a } },
      ]),
    rejectsWith("duplicate_change"),
  );
  assert.throws(
    () =>
      answer([
        { action: "linkRecord", input: { recordId: slack, requestId: a, role: "progress" } },
        { action: "linkRecord", input: { recordId: slack, requestId: a, role: "progress" } },
      ]),
    rejectsWith("duplicate_change"),
  );
  for (const change of [
    { action: "mergeRequests", input: { fromRequestId: b, intoRequestId: a } },
    {
      action: "splitRequest",
      input: { requestId: a, taskIds: [task], stated: { title: "새 요청" } },
    },
    { action: "moveTask", input: { taskId: task, toRequestId: b } },
  ]) {
    assert.throws(() => answer([change]), rejectsWith("invalid_argument"), change.action);
  }
  assert.equal(ledger.changesSince(0).length, before);

  // 같은 기록을 역할만 달리해 둘 연결하는 것은 서로 다른 연결이다. 뒤의 쓰기가 거부되면 앞의 것도 저장되지 않는다.
  assert.throws(
    () =>
      answer([
        { action: "linkRecord", input: { recordId: slack, requestId: a, role: "progress" } },
        { action: "unlinkRecord", input: { linkId: "link-none" } },
      ]),
    rejectsWith("link_not_found"),
  );
  assert.equal(linksOf(ledger, a).length, 1);
  answer([
    { action: "linkRecord", input: { recordId: slack, requestId: a, role: "progress" } },
    { action: "linkRecord", input: { recordId: slack, requestId: a, role: "delivery" } },
  ]);
  assert.deepEqual(
    linksOf(ledger, a).map((one) => [one.role, one.userSet]),
    [
      ["intake", false],
      ["progress", true],
      ["delivery", true],
    ],
  );
});

test("직접 맡긴 말의 연결도 옮길 수 있고, 역할은 접수 원본 그대로다", (t) => {
  const { ledger, a, b } = setup(t);
  const said = ledger.addRevision(user, {
    source: "conversation",
    sourceId: "turn-1",
    originalAt: at("08:30"),
    body: "정산 오류도 같이 봐 줘",
  }).recordId;
  const link = ledger.linkRecord(user, { recordId: said, requestId: a, role: "intake" });

  ledger.moveRecord(user, { linkId: link.id, toRequestId: b });

  assert.deepEqual(linksOf(ledger, b), [
    { recordId: said, role: "intake", taskId: null, userSet: true },
  ]);
  assert.equal(ledger.getRequest(b).records[0]?.source, "conversation");
});

test("S6: 같은 요청의 다른 작업으로 옮길 때도 사용자가 그 요청에서 끊은 기록이면 비서는 옮길 수 없다. 사용자가 옮기면 받고 표시를 지운다", (t) => {
  // 작업의 연결을 끊은 뒤 남은 요청 단위 연결을 그 작업으로 옮기는 경우와, 그 반대.
  for (const cutTaskLink of [true, false]) {
    const what = cutTaskLink ? "작업의 연결을 끊음" : "요청 단위의 연결을 끊음";
    const { ledger, a, record } = setup(t);
    const slack = record("msg-1");
    const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
    const other = ledger.addTask(triage, { requestId: a, work: "고객에게 회신" }).id;
    const onTask = ledger.linkRecord(triage, {
      recordId: slack,
      requestId: a,
      taskId: task,
      role: "progress",
    });
    const onRequest = ledger.linkRecord(triage, {
      recordId: slack,
      requestId: a,
      role: "progress",
    });
    const [cut, kept] = cutTaskLink ? [onTask, onRequest] : [onRequest, onTask];
    const cutTaskId = cutTaskLink ? task : null;
    ledger.unlinkRecord(user, { linkId: cut.id });
    const before = ledger.changesSince(0).length;
    const view = ledger.getRequest(a);

    // 남은 연결을 끊은 자리로 옮기면 끊은 연결이 그대로 다시 생긴다. 다른 작업으로 옮기는 것도 새로 연결하는 것이다.
    for (const toTaskId of [cutTaskId, other]) {
      assert.throws(
        () => ledger.moveRecord(triage, { linkId: kept.id, toRequestId: a, toTaskId }),
        rejectsWith("link_severed_by_user"),
        `${what}, 작업 ${toTaskId}`,
      );
    }
    assert.equal(ledger.changesSince(0).length, before, what);
    assert.deepEqual(ledger.getRequest(a), view, what);

    // 사용자가 옮기면 새 지시다. 옮겨지고 끊었다는 표시가 지워진다.
    ledger.moveRecord(user, { linkId: kept.id, toRequestId: a, toTaskId: cutTaskId });
    assert.deepEqual(
      linksOf(ledger, a),
      [{ recordId: slack, role: "progress", taskId: cutTaskId, userSet: true }],
      what,
    );
    assert.deepEqual(severedOf(ledger, a), [], what);
    // 한 요청 안에서 옮긴 것이어서 연결의 건만 남는데, 사라진 표시가 있어 요청의 건에 그것을 적는다.
    assert.deepEqual(
      ledger
        .changesSince(before)
        .map((change) => [change.action, change.target, change.before, change.after]),
      [
        [
          "moveRecord",
          { kind: "link", id: kept.id },
          { requestId: a, taskId: cutTaskLink ? null : task, userSet: false },
          { requestId: a, taskId: cutTaskId, userSet: true },
        ],
        [
          "moveRecord",
          { kind: "request", id: a },
          {},
          {
            movedWithin: [{ linkId: kept.id, recordId: slack, reason: null }],
            severedRemoved: [slack],
          },
        ],
      ],
      what,
    );
    // 표시가 지워졌으므로 비서도 그 기록을 그 요청에 연결할 수 있다.
    ledger.linkRecord(triage, { recordId: slack, requestId: a, taskId: other, role: "progress" });
  }
});

test("S6: 답하면서 같은 요청의 다른 작업으로 기록을 옮기면 사용자가 옮긴 것이어서, 끊었던 기록이어도 옮겨지고 표시가 지워진다", (t) => {
  const { ledger, a, record } = setup(t);
  const slack = record("msg-1");
  const task = ledger.addTask(triage, { requestId: a, work: "원인 조사" }).id;
  const onTask = ledger.linkRecord(triage, {
    recordId: slack,
    requestId: a,
    taskId: task,
    role: "progress",
  });
  const onRequest = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
  ledger.unlinkRecord(user, { linkId: onTask.id });
  // 비서는 옮길 수 없으므로 확인할 사항으로 묻는다.
  assert.throws(
    () => ledger.moveRecord(triage, { linkId: onRequest.id, toRequestId: a, toTaskId: task }),
    rejectsWith("link_severed_by_user"),
  );
  const item = ledger.raiseOpenItem(triage, {
    requestId: a,
    kind: "question",
    content: "이 메시지를 원인 조사의 진행 기록으로 붙여도 될까요?",
  });
  const before = ledger.changesSince(0).length;

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "붙여 주세요",
    changes: [
      { action: "moveRecord", input: { linkId: onRequest.id, toRequestId: a, toTaskId: task } },
    ],
  });

  assert.deepEqual(linksOf(ledger, a), [
    { recordId: slack, role: "progress", taskId: task, userSet: true },
  ]);
  assert.deepEqual(severedOf(ledger, a), []);
  const answered = [{ kind: "answer", openItemId: item.id }];
  assert.deepEqual(
    ledger
      .changesSince(before)
      .map((change) => [change.action, change.target.kind, change.after, change.evidence]),
    [
      ["resolveOpenItem", "open_item", { answer: "붙여 주세요", resolvedAt: stored("09:00") }, []],
      ["moveRecord", "link", { requestId: a, taskId: task, userSet: true }, answered],
      [
        "moveRecord",
        "request",
        {
          movedWithin: [{ linkId: onRequest.id, recordId: slack, reason: null }],
          severedRemoved: [slack],
        },
        answered,
      ],
    ],
  );
});

test("확인할 사항에 답하면서 기록 여럿을 옮겨도 한 요청에 moveRecord 건은 하나다. 겹친 연결을 흡수하면서 건을 남긴 연결을 같은 답에서 또 옮기면 거부된다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const c = ledger.createRequest(triage, { decided: { title: "쿠폰 오발급 조사" } }).id;
  const shared = record("msg-1");
  const [two, three, four] = ["msg-2", "msg-3", "msg-4"].map((sourceId) => record(sourceId));
  assert.ok(two && three && four);
  const first = ledger.linkRecord(triage, { recordId: shared, requestId: a, role: "intake" });
  const kept = ledger.linkRecord(triage, { recordId: shared, requestId: b, role: "intake" });
  const second = ledger.linkRecord(triage, { recordId: two, requestId: a, role: "progress" });
  const third = ledger.linkRecord(triage, { recordId: three, requestId: a, role: "progress" });
  const fromC = ledger.linkRecord(triage, { recordId: four, requestId: c, role: "progress" });
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  const before = ledger.changesSince(0).length;
  const answer = (changes: readonly unknown[]): void => {
    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "그렇게 해 주세요",
      changes: changes as never,
    });
  };

  // 첫 옮기기가 B의 같은 연결과 겹쳐 하나로 합쳐지고, 비서가 만들었던 그 연결은 사용자가 정한 연결이 된다.
  // 그 연결에 moveRecord 건이 남았으므로, 같은 답에서 또 옮기면 그 연결의 건이 둘이 된다.
  assert.throws(
    () =>
      answer([
        { action: "moveRecord", input: { linkId: first.id, toRequestId: b } },
        { action: "moveRecord", input: { linkId: kept.id, toRequestId: a } },
      ]),
    rejectsWith("duplicate_change"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(
    ledger.getRequest(a).links.map((link) => link.id),
    [first.id, second.id, third.id],
  );

  // 서로 다른 연결 넷을 옮긴다. A는 넷 모두에, B는 셋에, C는 하나에 걸린다.
  answer([
    { action: "moveRecord", input: { linkId: first.id, toRequestId: b } },
    { action: "moveRecord", input: { linkId: second.id, toRequestId: b } },
    { action: "moveRecord", input: { linkId: third.id, toRequestId: b, reason: "정산 건이다" } },
    { action: "moveRecord", input: { linkId: fromC.id, toRequestId: a } },
  ]);

  const changes = ledger.changesSince(before);
  const requestChanges = changes.filter((change) => change.target.kind === "request");
  assert.deepEqual(
    requestChanges.map((change) => [change.action, change.target.id]),
    [
      ["moveRecord", a],
      ["moveRecord", b],
      ["moveRecord", c],
    ],
  );
  const keys = changes.map((change) =>
    JSON.stringify([change.writeSeq, change.action, change.target]),
  );
  assert.equal(new Set(keys).size, keys.length);
  const [forA, forB, forC] = requestChanges.map(
    (change) => change.after as { movedOut?: unknown[]; movedIn?: unknown[] },
  );
  assert.deepEqual(forA?.movedOut, [
    { linkId: first.id, recordId: shared, toRequestId: b, reason: null, mergedInto: kept.id },
    { linkId: second.id, recordId: two, toRequestId: b, reason: null },
    { linkId: third.id, recordId: three, toRequestId: b, reason: "정산 건이다" },
  ]);
  assert.deepEqual(forA?.movedIn, [
    { linkId: fromC.id, recordId: four, fromRequestId: c, reason: null },
  ]);
  assert.deepEqual(forB?.movedIn, [
    { linkId: first.id, recordId: shared, fromRequestId: a, reason: null, mergedInto: kept.id },
    { linkId: second.id, recordId: two, fromRequestId: a, reason: null },
    { linkId: third.id, recordId: three, fromRequestId: a, reason: "정산 건이다" },
  ]);
  assert.deepEqual(forC?.movedOut, [
    { linkId: fromC.id, recordId: four, toRequestId: a, reason: null },
  ]);
  // 옮긴 연결마다의 건은 연결마다 하나다. 겹쳐 남은 연결에는 사용자가 정한 연결이 된 것이 한 건 남는다.
  assert.deepEqual(
    changes.filter((change) => change.target.kind === "link").map((change) => change.target.id),
    [first.id, kept.id, second.id, third.id, fromC.id],
  );
});

test("확인할 사항에 답하면서 겹친 연결을 흡수했어도 값이 바뀌지 않아 건을 남기지 않은 연결은 같은 답에서 옮길 수 있다", (t) => {
  // 한 답에 넣은 경우와 답을 둘로 나눈 경우의 연결의 건이 같다.
  for (const oneAnswer of [true, false]) {
    const { ledger, a, b, record } = setup(t);
    const c = ledger.createRequest(triage, { decided: { title: "쿠폰 오발급 조사" } }).id;
    const shared = record("msg-1");
    // A에는 사용자가 정한 연결 K, B에는 같은 기록·같은 역할의 비서 연결 L이 있다.
    const kept = ledger.linkRecord(user, { recordId: shared, requestId: a, role: "intake" });
    const gone = ledger.linkRecord(triage, { recordId: shared, requestId: b, role: "intake" });
    const before = ledger.changesSince(0).length;
    const answer = (changes: readonly unknown[]): void => {
      const item = ledger.raiseOpenItem(triage, {
        requestId: a,
        kind: "question",
        content: "확인",
      });
      ledger.resolveOpenItem(user, {
        openItemId: item.id,
        answer: "그렇게 해 주세요",
        changes: changes as never,
      });
    };
    // L을 A로 옮기면 K에 합쳐진다. K는 이미 사용자가 정한 연결이어서 값이 바뀌지 않는다. 이어서 K를 C로 옮긴다.
    const absorb = { action: "moveRecord", input: { linkId: gone.id, toRequestId: a } };
    const moveOn = { action: "moveRecord", input: { linkId: kept.id, toRequestId: c } };

    if (oneAnswer) {
      answer([absorb, moveOn]);
    } else {
      answer([absorb]);
      answer([moveOn]);
    }

    assert.deepEqual(
      ledger.getRequest(c).links.map((link) => [link.id, link.userSet]),
      [[kept.id, true]],
      String(oneAnswer),
    );
    assert.deepEqual(ledger.getRequest(a).links, [], String(oneAnswer));
    assert.deepEqual(ledger.getRequest(b).links, [], String(oneAnswer));
    const changes = ledger.changesSince(before);
    // 연결을 대상으로 한 moveRecord 건은 L 한 건, K 한 건이다.
    assert.deepEqual(
      changes
        .filter((change) => change.action === "moveRecord" && change.target.kind === "link")
        .map((change) => change.target.id),
      [gone.id, kept.id],
      String(oneAnswer),
    );
    const keys = changes.map((change) =>
      JSON.stringify([change.writeSeq, change.action, change.target]),
    );
    assert.equal(new Set(keys).size, keys.length, String(oneAnswer));
  }
});

test("확인할 사항에 답하면서 기록 여럿을 연결하거나 끊어도 끊었다는 표시의 변화는 요청의 건 하나에 모이고, 기록마다의 사유가 남는다", (t) => {
  const { ledger, a, record } = setup(t);
  const [one, two, three] = ["msg-1", "msg-2", "msg-3"].map((sourceId) => record(sourceId));
  assert.ok(one && two && three);
  // 앞의 두 기록은 사용자가 정한 접수 원본 연결을 남긴 채 다른 역할의 연결을 끊어 표시가 걸려 있다.
  const keptLinks = [one, two].map((recordId) => {
    const kept = ledger.linkRecord(user, { recordId, requestId: a, role: "intake" });
    const cut = ledger.linkRecord(triage, { recordId, requestId: a, role: "progress" });
    ledger.unlinkRecord(user, { linkId: cut.id });
    return kept.id;
  });
  const cutA = ledger.linkRecord(triage, { recordId: three, requestId: a, role: "progress" });
  const cutB = ledger.linkRecord(triage, { recordId: three, requestId: a, role: "delivery" });
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  const before = ledger.changesSince(0).length;

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "앞의 둘은 이 건이 맞고 셋째는 빼 주세요",
    changes: [
      // 이미 사용자가 정한 연결을 다시 연결한다. 연결의 값은 바뀌지 않고 끊었다는 표시만 지워진다.
      {
        action: "linkRecord",
        input: { recordId: one, requestId: a, role: "intake", reason: "환불 문의가 맞다" },
      },
      {
        action: "linkRecord",
        input: { recordId: two, requestId: a, role: "intake", reason: "같은 고객이다" },
      },
      { action: "unlinkRecord", input: { linkId: cutA.id, reason: "다른 건이다" } },
      { action: "unlinkRecord", input: { linkId: cutB.id, reason: "다른 건이다" } },
    ],
  });

  assert.deepEqual(severedOf(ledger, a), [three]);
  const changes = ledger.changesSince(before);
  // 다시 연결한 두 연결은 연결의 건이 남지 않는다.
  assert.deepEqual(
    changes.filter((change) => change.action === "linkRecord").map((change) => change.target.kind),
    ["request"],
  );
  assert.deepEqual(
    changes
      .filter((change) => change.target.kind === "request")
      .map((change) => [change.action, change.target.id, change.after, change.reason]),
    [
      [
        "linkRecord",
        a,
        {
          // 사유가 서로 달라 건의 사유는 비우고, 기록마다의 사유는 대상과 함께 남는다.
          linked: [
            { linkId: keptLinks[0], recordId: one, reason: "환불 문의가 맞다" },
            { linkId: keptLinks[1], recordId: two, reason: "같은 고객이다" },
          ],
          severedRemoved: [one, two],
        },
        null,
      ],
      [
        "unlinkRecord",
        a,
        {
          // 같은 기록의 연결 둘을 끊어도 생긴 표시는 하나다. 표시를 만든 것은 먼저 끊은 연결이다.
          unlinked: [{ linkId: cutA.id, recordId: three, reason: "다른 건이다" }],
          severedAdded: [three],
        },
        // 모은 것들의 사유가 같으면 건의 사유로도 적는다.
        "다른 건이다",
      ],
    ],
  );
  for (const change of changes.slice(1)) {
    assert.deepEqual(change.evidence, [{ kind: "answer", openItemId: item.id }]);
  }
});

test("확인할 사항에 답하면서 서로 다른 기록 둘의 끊었다는 표시를 같은 사유로 바꾸면, 요청의 건 하나에 항목 둘과 항목마다의 사유, 건의 사유가 모두 남는다", (t) => {
  const { ledger, a, b, record } = setup(t);
  const [one, two, three, four, five, six] = [1, 2, 3, 4, 5, 6].map((n) => record(`msg-${n}`));
  assert.ok(one && two && three && four && five && six);
  // 끊을 연결 둘. 서로 다른 기록이어서 끊을 때마다 표시가 새로 생긴다.
  const cutOne = ledger.linkRecord(triage, { recordId: one, requestId: a, role: "progress" });
  const cutTwo = ledger.linkRecord(triage, { recordId: two, requestId: a, role: "progress" });
  // 다시 연결할 기록 둘. 사용자가 정한 연결을 남긴 채 다른 연결을 끊어 표시가 걸려 있다.
  const keptLinks = [three, four].map((recordId) => {
    const kept = ledger.linkRecord(user, { recordId, requestId: a, role: "intake" });
    const cut = ledger.linkRecord(triage, { recordId, requestId: a, role: "progress" });
    ledger.unlinkRecord(user, { linkId: cut.id });
    return kept.id;
  });
  // 옮겨 낼 연결 둘.
  const moveFive = ledger.linkRecord(triage, { recordId: five, requestId: a, role: "progress" });
  const moveSix = ledger.linkRecord(triage, { recordId: six, requestId: a, role: "progress" });
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  const before = ledger.changesSince(0).length;

  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "둘은 빼고, 둘은 이 건이 맞고, 둘은 정산 건으로 옮겨 주세요",
    changes: [
      { action: "unlinkRecord", input: { linkId: cutOne.id, reason: "다른 고객의 문의다" } },
      { action: "unlinkRecord", input: { linkId: cutTwo.id, reason: "다른 고객의 문의다" } },
      {
        action: "linkRecord",
        input: { recordId: three, requestId: a, role: "intake", reason: "같은 문의다" },
      },
      {
        action: "linkRecord",
        input: { recordId: four, requestId: a, role: "intake", reason: "같은 문의다" },
      },
      {
        action: "moveRecord",
        input: { linkId: moveFive.id, toRequestId: b, reason: "정산 건이다" },
      },
      {
        action: "moveRecord",
        input: { linkId: moveSix.id, toRequestId: b, reason: "정산 건이다" },
      },
    ],
  });

  assert.deepEqual(severedOf(ledger, a), [one, two, five, six]);
  // 쓰기 이름마다 요청에 한 건이다. 건마다 항목이 둘이고, 항목마다의 사유와 건의 사유가 모두 그 사유다.
  // 모은 것이 여럿이어도 사유가 같으면 건의 사유를 비우지 않는다.
  assert.deepEqual(
    ledger
      .changesSince(before)
      .filter((change) => change.target.kind === "request")
      .map((change) => [change.action, change.target.id, change.after, change.reason]),
    [
      [
        "unlinkRecord",
        a,
        {
          unlinked: [
            { linkId: cutOne.id, recordId: one, reason: "다른 고객의 문의다" },
            { linkId: cutTwo.id, recordId: two, reason: "다른 고객의 문의다" },
          ],
          severedAdded: [one, two],
        },
        "다른 고객의 문의다",
      ],
      [
        "linkRecord",
        a,
        {
          linked: [
            { linkId: keptLinks[0], recordId: three, reason: "같은 문의다" },
            { linkId: keptLinks[1], recordId: four, reason: "같은 문의다" },
          ],
          severedRemoved: [three, four],
        },
        "같은 문의다",
      ],
      [
        "moveRecord",
        a,
        {
          movedOut: [
            { linkId: moveFive.id, recordId: five, toRequestId: b, reason: "정산 건이다" },
            { linkId: moveSix.id, recordId: six, toRequestId: b, reason: "정산 건이다" },
          ],
          severedAdded: [five, six],
        },
        "정산 건이다",
      ],
      [
        "moveRecord",
        b,
        {
          movedIn: [
            { linkId: moveFive.id, recordId: five, fromRequestId: a, reason: "정산 건이다" },
            { linkId: moveSix.id, recordId: six, fromRequestId: a, reason: "정산 건이다" },
          ],
        },
        "정산 건이다",
      ],
    ],
  );
});

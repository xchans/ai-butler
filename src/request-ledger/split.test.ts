// 작업 19(나누기와 작업 옮기기)의 완료 조건을 확인한다. S22, S18의 작업 옮기기, S6의 작업·나누기·합치기 부분,
// S23의 나눈 요청, S32의 나누기와 옮겨 온 작업.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { type Change, type Ledger, type LedgerErrorCode, openLedger } from "./index.ts";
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

/** 요청 A 하나와, 요청과 기록을 더하는 도우미를 준비한다. */
function setup(t: TestContext): {
  ledger: Ledger;
  clock: TestClock;
  a: string;
  /** 비서가 그 제목으로 요청을 등록한다. */
  request(title: string): string;
  /** 그 요청에 작업을 더한다. */
  task(requestId: string, work: string, dependsOn?: readonly string[]): string;
  /** 새 기록을 더하고 그 식별자를 돌려준다. */
  record(sourceId: string): string;
  /** 그 원본 시각의 판본을 새 기록으로 더하고 근거로 달 수 있는 참조를 돌려준다. */
  revision(hhmm: string): RevisionRef;
} {
  const { ledger, clock } = openTestLedger(t);
  const request = (title: string): string =>
    ledger.createRequest(triage, { decided: { title } }).id;
  return {
    ledger,
    clock,
    a: request("환불 지연 대응"),
    request,
    task: (requestId, work, dependsOn) =>
      ledger.addTask(triage, { requestId, work, ...(dependsOn ? { dependsOn } : {}) }).id,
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

function taskIds(ledger: Ledger, requestId: string): string[] {
  return ledger.getRequest(requestId).tasks.map((task) => task.id);
}

function taskOf(ledger: Ledger, requestId: string, taskId: string) {
  const task = ledger.getRequest(requestId).tasks.find((candidate) => candidate.id === taskId);
  assert.ok(task, `작업 ${taskId}가 요청 ${requestId}에서 조회되지 않는다`);
  return task;
}

test("S22: 나누면 고른 작업과 거기 딸린 것만 새 요청으로 가고 A의 요청 단위 값은 남는다. 그 작업을 가리키는 연결, 확인할 사항, 그 확인할 사항에 대한 알릴 일이 새 요청에서 조회된다", (t) => {
  const { ledger, clock, a, task, record } = setup(t);
  ledger.updateRequest(triage, {
    requestId: a,
    promise: { work: "환불 지연의 원인을 찾아 알린다", notify: [jiwon] },
  });
  ledger.setOrder(user, { requestId: a, order: 2 });
  ledger.setProgress(triage, { requestId: a, progress: "원인 조사 중" });
  const stay = task(a, "원인 조사");
  const go = task(a, "고객에게 회신");
  const requestLink = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "intake",
  });
  const chosenLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: a,
    role: "progress",
  });
  const taskLink = ledger.linkRecord(triage, {
    recordId: record("VOC-3"),
    requestId: a,
    taskId: go,
    role: "progress",
  });
  const stayLink = ledger.linkRecord(triage, {
    recordId: record("VOC-4"),
    requestId: a,
    taskId: stay,
    role: "progress",
  });
  const hold = ledger.placeHold(user, { requestId: a, taskId: go, resumeCondition: "답이 오면" });
  const stayHold = ledger.placeHold(user, { requestId: a, taskId: stay });
  const requestItem = ledger.raiseOpenItem(triage, {
    requestId: a,
    kind: "question",
    content: "부분 취소도 대상인가요?",
  });
  const goItem = ledger.raiseOpenItem(triage, {
    requestId: a,
    taskId: go,
    kind: "approval",
    content: "회신 문안을 승인해 주세요",
  });
  const requestNotice = ledger.addNotice(triage, {
    requestId: a,
    kind: "new_request",
    content: "새 요청",
  });
  const taskNotice = ledger.addNotice(triage, {
    requestId: a,
    taskId: go,
    kind: "my_turn",
    content: "회신할 차례",
  });
  const itemNotice = ledger.addNotice(triage, {
    requestId: a,
    openItemId: goItem.id,
    kind: "open_item",
    content: "승인이 필요하다",
  });
  const requestMaterial = ledger.attachMaterial(triage, {
    requestId: a,
    title: "환불 정책",
    content: "7일 안에 처리한다",
  });
  const goMaterial = ledger.attachMaterial(triage, {
    requestId: a,
    taskId: go,
    title: "회신 문안",
    content: "지연 사과와 처리 일정",
  });
  const before = ledger.getRequest(a);
  clock.set("12:00");

  const { id: c, createdAt } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [go],
    linkIds: [chosenLink.id],
    decided: { title: "고객 회신", promise: { work: "고객에게 처리 일정을 알린다" } },
  });

  assert.equal(createdAt, stored("12:00"));
  const split = ledger.getRequest(c);
  assert.deepEqual(taskIds(ledger, c), [go]);
  assert.deepEqual(
    split.links.map((link) => [link.id, link.taskId]),
    [
      [chosenLink.id, null],
      [taskLink.id, go],
    ],
  );
  assert.deepEqual(
    split.holds.map((one) => one.id),
    [hold.id],
  );
  assert.deepEqual(
    split.openItems.map((item) => item.id),
    [goItem.id],
  );
  assert.deepEqual(
    split.materials.map((material) => material.id),
    [goMaterial.id],
  );
  // 그 작업에 대한 알릴 일과, 그 작업에 달린 확인할 사항에 대한 알릴 일이 함께 간다.
  assert.deepEqual(
    ledger.listNotices({ requestId: c }).map((notice) => notice.id),
    [taskNotice.id, itemNotice.id],
  );
  // 새 요청의 제목과 약속한 결과는 나눌 때 정한 것이다. 진척과 처리 순서는 비어 있고 미정이 아니다.
  assert.deepEqual(split.title, {
    value: "고객 회신",
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  assert.deepEqual(split.promise.value, { work: "고객에게 처리 일정을 알린다", notify: [] });
  assert.deepEqual(
    [split.progress, split.order, split.undecided, split.createdAt, split.state],
    [null, null, false, stored("12:00"), "open"],
  );
  // 승인이 딸려 왔으므로 새 요청이 내 차례가 된다.
  assert.equal(split.myTurn, true);

  // 요청만 가리키는 것은 고른 연결 말고는 A에 남는다. A의 요청 단위 값도 남는다.
  const rest = ledger.getRequest(a);
  assert.deepEqual(taskIds(ledger, a), [stay]);
  assert.deepEqual(
    rest.links.map((link) => link.id),
    [requestLink.id, stayLink.id],
  );
  assert.deepEqual(
    rest.holds.map((one) => one.id),
    [stayHold.id],
  );
  assert.deepEqual(
    rest.openItems.map((item) => item.id),
    [requestItem.id],
  );
  assert.deepEqual(
    rest.materials.map((material) => material.id),
    [requestMaterial.id],
  );
  assert.deepEqual(
    ledger.listNotices({ requestId: a }).map((notice) => notice.id),
    [requestNotice.id],
  );
  for (const name of ["title", "requester", "promise", "due", "urgency", "importance"] as const) {
    assert.deepEqual(rest[name], before[name], name);
  }
  assert.deepEqual([rest.order, rest.progress], [2, "원인 조사 중"]);
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [a, c],
  );
  // 옮겨 온 작업의 예전 이력은 작업의 식별자로 찾아 새 요청의 조회에 나온다.
  assert.deepEqual(
    split.changes.filter((change) => change.target.id === go).map((change) => change.action),
    ["addTask", "splitRequest"],
  );
});

test("S22: 새 요청의 요청자, 기한, 긴급도, 중요도는 따로 정하지 않으면 A의 값과 정한 주체, 사용자 지정, 걸린 시각, 반영된 근거의 시각이 그대로 복사된다", (t) => {
  const { ledger, clock, a, task, revision } = setup(t);
  const go = task(a, "고객에게 회신");
  clock.set("09:10");
  ledger.updateRequest(user, { requestId: a, requester: jiwon, due: at("17:00") });
  // 사용자 지정이 걸린 기한을 비서가 9시 40분 판본으로 바꿨다.
  ledger.updateRequest(triage, { requestId: a, due: at("17:30"), evidence: [revision("09:40")] });
  ledger.setPriority(triage, { requestId: a, urgency: "high" });
  ledger.setPriority(user, { requestId: a, importance: "low" });
  ledger.setPriority(user, { requestId: a, clearUserSet: ["importance"] });
  const before = ledger.getRequest(a);
  clock.set("12:00");

  const { id: c } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [go],
    decided: { title: "고객 회신" },
  });

  const split = ledger.getRequest(c);
  assert.deepEqual(split.requester, {
    value: jiwon,
    setBy: "user",
    userSet: true,
    userSetAt: stored("09:10"),
  });
  assert.deepEqual(split.due, {
    value: stored("17:30"),
    setBy: "assistant",
    userSet: true,
    userSetAt: stored("09:10"),
  });
  assert.deepEqual(split.urgency, {
    value: "high",
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  // 사용자 지정을 푼 값은 정한 주체가 사용자인 채 사용자 지정 없이 복사된다.
  assert.deepEqual(split.importance, {
    value: "low",
    setBy: "user",
    userSet: false,
    userSetAt: null,
  });
  // 약속한 결과는 나눌 때 정하지 않았으면 비어 있다. A의 것을 복사하지 않는다.
  assert.deepEqual(split.promise, { value: null, setBy: null, userSet: false, userSetAt: null });
  for (const name of ["requester", "due", "urgency", "importance"] as const) {
    assert.deepEqual(ledger.getRequest(a)[name], before[name], name);
  }
  // 사용자 지정이 그대로이므로 비서는 새 요청에서도 요청자를 바꿀 수 없다.
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: c, requester: csTeam }),
    rejectsWith("user_set_protected", ["requester"]),
  );
  // 반영된 근거의 시각(9시 40분)도 복사됐다. 그보다 앞선 판본으로는 기한이 되돌아가지 않는다.
  assert.throws(
    () =>
      ledger.updateRequest(triage, {
        requestId: c,
        due: at("16:00"),
        evidence: [revision("09:30")],
      }),
    rejectsWith("user_set_protected", ["due"]),
  );
  ledger.updateRequest(triage, { requestId: c, due: at("18:00"), evidence: [revision("09:50")] });
  assert.equal(ledger.getRequest(c).due.value, stored("18:00"));
});

test("S22: 나누면서 따로 정한 값은 그 값이 되고, 사용자가 명시한 값에만 사용자 지정이 걸린다. 제목은 꼭 정한다", (t) => {
  const { ledger, clock, a, task } = setup(t);
  const first = task(a, "고객에게 회신");
  const second = task(a, "환불 처리");
  ledger.updateRequest(user, { requestId: a, requester: jiwon, due: at("17:00") });
  ledger.setPriority(user, { requestId: a, urgency: "high", importance: "high" });
  clock.set("12:00");

  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [first],
    stated: { title: "고객 회신", due: at("15:00") },
    decided: {
      promise: { work: "고객에게 처리 일정을 알린다", notify: [jiwon] },
      urgency: "low",
      // null로 적으면 A의 값을 복사하지 않고 비운다.
      requester: null,
    },
  });

  const split = ledger.getRequest(c);
  assert.deepEqual(split.title, {
    value: "고객 회신",
    setBy: "user",
    userSet: true,
    userSetAt: stored("12:00"),
  });
  assert.deepEqual(split.due, {
    value: stored("15:00"),
    setBy: "user",
    userSet: true,
    userSetAt: stored("12:00"),
  });
  assert.deepEqual(
    [split.promise.value, split.promise.setBy, split.promise.userSet],
    [{ work: "고객에게 처리 일정을 알린다", notify: [jiwon] }, "assistant", false],
  );
  assert.deepEqual(split.urgency, {
    value: "low",
    setBy: "assistant",
    userSet: false,
    userSetAt: null,
  });
  assert.deepEqual(split.requester, { value: null, setBy: null, userSet: false, userSetAt: null });
  // 따로 정하지 않은 중요도는 A의 것 그대로다.
  assert.deepEqual(split.importance, {
    value: "high",
    setBy: "user",
    userSet: true,
    userSetAt: stored("09:00"),
  });

  const before = ledger.changesSince(0).length;
  // 제목 없이 나눌 수 없다.
  assert.throws(
    () => ledger.splitRequest(user, { requestId: a, taskIds: [second] }),
    rejectsWith("title_required"),
  );
  assert.throws(
    () =>
      ledger.splitRequest(user, {
        requestId: a,
        taskIds: [second],
        decided: { promise: { work: "환불을 처리한다" } },
      }),
    rejectsWith("title_required"),
  );
  // 사용자가 명시한 값은 사용자의 쓰기에만 넘길 수 있다.
  assert.throws(
    () =>
      ledger.splitRequest(triage, {
        requestId: a,
        taskIds: [second],
        stated: { title: "환불 처리" },
      }),
    rejectsWith("requires_user"),
  );
  assert.throws(
    () =>
      ledger.splitRequest(user, {
        requestId: a,
        taskIds: [second],
        stated: { title: "환불 처리" },
        decided: { title: "환불 처리(비서)" },
      }),
    rejectsWith("invalid_argument"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(taskIds(ledger, a), [second]);
});

test("S22: 남는 작업과 선후 관계가 있는 작업만 골라 나누면 거부된다. 함께 옮기면 선후 관계가 그대로 간다", (t) => {
  const { ledger, a, task } = setup(t);
  const investigate = task(a, "원인 조사");
  const fix = task(a, "데이터 변경", [investigate]);
  const reply = task(a, "고객에게 회신", [fix]);
  const alone = task(a, "재발 방지안 정리");
  const before = ledger.changesSince(0).length;
  const split = (ids: readonly string[]): string =>
    ledger.splitRequest(triage, { requestId: a, taskIds: ids, decided: { title: "새 요청" } }).id;

  // 고른 작업이 남는 작업을 기다리든, 남는 작업이 고른 작업을 기다리든 거부한다.
  for (const chosen of [[reply], [investigate], [fix], [investigate, reply], [fix, alone]]) {
    assert.throws(() => split(chosen), rejectsWith("dependency_blocks_move"), chosen.join(", "));
  }
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(taskIds(ledger, a), [investigate, fix, reply, alone]);
  assert.equal(ledger.listRequests().length, 1);

  const c = split([fix, investigate, reply]);
  assert.deepEqual(
    ledger.getRequest(c).tasks.map((one) => [one.id, one.dependsOn, one.display]),
    [
      [investigate, [], "actionable"],
      [fix, [investigate], "predecessor_pending"],
      [reply, [fix], "predecessor_pending"],
    ],
  );
  assert.deepEqual(taskIds(ledger, a), [alone]);
});

test("S22: 선후 관계가 걸린 작업 하나를 다른 요청으로 옮기면 거부된다. 선후 관계를 지우면 옮길 수 있다", (t) => {
  const { ledger, a, request, task } = setup(t);
  const b = request("정산 오류 확인");
  const investigate = task(a, "원인 조사");
  const reply = task(a, "고객에게 회신", [investigate]);
  const before = ledger.changesSince(0).length;

  // 기다리는 작업도, 누가 기다리고 있는 작업도 옮길 수 없다.
  for (const taskId of [reply, investigate]) {
    assert.throws(
      () => ledger.moveTask(user, { taskId, toRequestId: b }),
      rejectsWith("dependency_blocks_move"),
    );
  }
  assert.equal(ledger.changesSince(0).length, before);

  ledger.updateTask(triage, { taskId: reply, dependsOn: [] });
  ledger.moveTask(user, { taskId: reply, toRequestId: b });
  assert.deepEqual(taskIds(ledger, b), [reply]);
  assert.deepEqual(taskIds(ledger, a), [investigate]);
});

test("S22: 보류된 요청에서 나누거나 옮긴 작업은 새 요청에서도 보류로 조회되고 재개 조건이 같다. 물려받은 보류는 원래 요청의 보류를 풀어도 남고, 건 시각은 원래 것이다", (t) => {
  for (const how of ["splitRequest", "moveTask"] as const) {
    const { ledger, clock, a, request, task, revision } = setup(t);
    const stay = task(a, "원인 조사");
    const go = task(a, "고객에게 회신");
    clock.set("10:00");
    const hold = ledger.placeHold(user, {
      requestId: a,
      resumeCondition: "정산팀의 답이 오면 재개",
    });
    clock.set("12:00");
    const before = ledger.changesSince(0).length;

    const c =
      how === "splitRequest"
        ? ledger.splitRequest(triage, {
            requestId: a,
            taskIds: [go],
            decided: { title: "고객 회신" },
          }).id
        : request("고객 회신");
    if (how === "moveTask") {
      ledger.moveTask(triage, { taskId: go, toRequestId: c });
    }

    // 10시에 보류한 요청에서 12시에 옮긴 작업의 보류는 건 시각이 10시로 조회된다.
    const moved = ledger.getRequest(c);
    assert.equal(taskOf(ledger, c, go).onHold, true, how);
    assert.equal(taskOf(ledger, c, go).display, "on_hold", how);
    assert.equal(moved.holds.length, 1, how);
    const inherited = moved.holds[0];
    assert.deepEqual(
      [inherited?.taskId, inherited?.resumeCondition, inherited?.placedAt],
      [go, "정산팀의 답이 오면 재개", stored("10:00")],
      how,
    );
    assert.notEqual(inherited?.id, hold.id);
    // 새 보류의 새 값에 원래 보류의 식별자가 적힌다.
    assert.deepEqual(
      ledger
        .changesSince(before)
        .filter((change) => change.target.kind === "hold")
        .map((change) => [change.target.id, change.requestId, change.before, change.after]),
      [
        [
          inherited?.id,
          c,
          null,
          {
            requestId: c,
            taskId: go,
            resumeCondition: "정산팀의 답이 오면 재개",
            placedAt: stored("10:00"),
            inheritedFrom: hold.id,
          },
        ],
      ],
      how,
    );
    // A의 보류는 A에 그대로 걸려 있다.
    assert.deepEqual(
      ledger.getRequest(a).holds.map((one) => one.id),
      [hold.id],
      how,
    );
    assert.equal(taskOf(ledger, a, stay).onHold, true, how);

    // 원래 요청의 보류를 풀어도 물려받은 보류는 남는다.
    ledger.releaseHold(user, { holdId: hold.id });
    assert.equal(taskOf(ledger, a, stay).onHold, false, how);
    assert.equal(taskOf(ledger, c, go).onHold, true, how);
    // 비서는 원본 시각이 11시인 판본을 근거로 풀 수 있다. 옮긴 시각(12시)이 아니라 원래 건 시각(10시)과 비교한다.
    assert.throws(
      () =>
        ledger.releaseHold(verifier, {
          holdId: String(inherited?.id),
          evidence: [revision("10:00")],
        }),
      rejectsWith("evidence_too_early"),
      how,
    );
    ledger.releaseHold(verifier, { holdId: String(inherited?.id), evidence: [revision("11:00")] });
    assert.equal(taskOf(ledger, c, go).onHold, false, how);
  }
});

test("S22: 요청에 건 보류가 여럿이면 옮겨 가는 작업이 보류마다 물려받고, 그 작업에 직접 건 보류는 그대로 따라간다", (t) => {
  const { ledger, a, request, task } = setup(t);
  const b = request("고객 회신");
  const go = task(a, "고객에게 회신");
  const own = ledger.placeHold(user, { requestId: a, taskId: go });
  ledger.placeHold(user, { requestId: a, resumeCondition: "정산팀의 답이 오면 재개" });
  ledger.placeHold(user, { requestId: a });

  ledger.moveTask(user, { taskId: go, toRequestId: b });

  assert.deepEqual(
    ledger
      .getRequest(b)
      .holds.map((hold) => [hold.id === own.id, hold.taskId, hold.resumeCondition]),
    [
      [true, go, null],
      [false, go, "정산팀의 답이 오면 재개"],
      [false, go, null],
    ],
  );
  assert.equal(ledger.getRequest(a).holds.length, 2);
});

test("S18, S22: 닫혔거나 끝내기로 정한 요청은 합치거나 나눌 수 없고, 그 요청에서 작업을 옮겨 내거나 그 요청으로 옮겨 올 수 없다", (t) => {
  const states: readonly ["closed" | "ending", LedgerErrorCode][] = [
    ["closed", "request_closed"],
    ["ending", "ending_in_effect"],
  ];
  const writes = [
    "합쳐 넣기",
    "합쳐 들어가기",
    "나누기",
    "작업을 옮겨 내기",
    "작업을 옮겨 오기",
  ] as const;
  for (const [state, code] of states) {
    for (const write of writes) {
      const what = `${state}, ${write}`;
      const { ledger, a: x, request, task } = setup(t);
      const y = request("정산 오류 확인");
      const xTask = task(x, "원인 조사");
      const yTask = task(y, "정산 내역 대조");
      ledger.updateRequest(triage, { requestId: x, requester: jiwon });
      let endingId = "";
      if (state === "closed") {
        // 닫힌 요청의 남은 작업도 다른 요청으로 옮길 수 없다.
        ledger.closeRequest(user, { requestId: x, closedReason: "completed" });
        assert.equal(taskOf(ledger, x, xTask).display, "closed_remaining");
      } else {
        endingId = ledger.setEnding(user, { requestId: x, endingReason: "declined" }).id;
      }
      const before = ledger.changesSince(0).length;
      const attempt = (actor: typeof user | typeof triage): void => {
        if (write === "합쳐 넣기") {
          ledger.mergeRequests(actor, { fromRequestId: x, intoRequestId: y });
        } else if (write === "합쳐 들어가기") {
          ledger.mergeRequests(actor, { fromRequestId: y, intoRequestId: x });
        } else if (write === "나누기") {
          ledger.splitRequest(actor, {
            requestId: x,
            taskIds: [xTask],
            decided: { title: "새 요청" },
          });
        } else if (write === "작업을 옮겨 내기") {
          ledger.moveTask(actor, { taskId: xTask, toRequestId: y });
        } else {
          ledger.moveTask(actor, { taskId: yTask, toRequestId: x });
        }
      };

      // 사용자가 해도 거부된다.
      assert.throws(() => attempt(user), rejectsWith(code), what);
      assert.throws(() => attempt(triage), rejectsWith(code), what);
      assert.equal(ledger.changesSince(0).length, before, what);
      assert.deepEqual(taskIds(ledger, x), [xTask], what);
      assert.deepEqual(taskIds(ledger, y), [yTask], what);
      assert.equal(ledger.listRequests({ state: "done" }).length, state === "closed" ? 1 : 0);

      // 먼저 다시 열거나 사유를 거두면 된다.
      if (state === "closed") {
        ledger.reopenRequest(user, { requestId: x });
      } else {
        ledger.clearEnding(user, { requestId: x, endingId });
      }
      attempt(user);
    }
  }
});

test("moveTask: 작업을 옮기면 그 작업을 가리키는 연결, 확인할 사항, 준비 자료, 보류, 알릴 일이 함께 가고, 그 작업의 확인할 사항에 대한 알릴 일도 함께 간다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const b = request("고객 회신");
  const stay = task(a, "원인 조사");
  const go = task(a, "고객에게 회신");
  const kept = task(b, "회신 문안 검토");
  ledger.updateTask(triage, { taskId: go, status: "in_progress", assignee: minsu });
  const link = ledger.linkRecord(user, {
    recordId: record("VOC-1"),
    requestId: a,
    taskId: go,
    role: "progress",
  });
  const requestLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: a,
    role: "intake",
  });
  const hold = ledger.placeHold(user, { requestId: a, taskId: go });
  const item = ledger.raiseOpenItem(triage, {
    requestId: a,
    taskId: go,
    kind: "question",
    content: "회신 채널은 어디인가요?",
  });
  const material = ledger.attachMaterial(triage, {
    requestId: a,
    taskId: go,
    title: "회신 문안",
    content: "지연 사과와 처리 일정",
  });
  const taskNotice = ledger.addNotice(triage, {
    requestId: a,
    taskId: go,
    kind: "my_turn",
    content: "회신할 차례",
  });
  const itemNotice = ledger.addNotice(triage, {
    requestId: a,
    openItemId: item.id,
    kind: "open_item",
    content: "질문이 있다",
  });
  const before = ledger.changesSince(0).length;

  ledger.moveTask(triage, { taskId: go, toRequestId: b });

  const to = ledger.getRequest(b);
  // 작업은 더한 순서대로 나온다. 옮겨도 더한 쓰기 순번은 그대로다.
  assert.deepEqual(taskIds(ledger, b), [go, kept]);
  const movedTask = taskOf(ledger, b, go);
  assert.deepEqual(
    [movedTask.status, movedTask.assignee, movedTask.onHold, movedTask.userPlaced],
    ["in_progress", minsu, true, false],
  );
  assert.deepEqual(
    to.links.map((one) => [one.id, one.taskId, one.userSet]),
    [[link.id, go, true]],
  );
  assert.deepEqual(
    to.holds.map((one) => one.id),
    [hold.id],
  );
  assert.deepEqual(
    to.openItems.map((one) => one.id),
    [item.id],
  );
  assert.deepEqual(
    to.materials.map((one) => one.id),
    [material.id],
  );
  assert.deepEqual(
    ledger.listNotices({ requestId: b }).map((one) => one.id),
    [taskNotice.id, itemNotice.id],
  );
  // 질문이 따라갔으므로 내 차례인 요청이 바뀐다.
  assert.equal(to.myTurn, true);
  const from = ledger.getRequest(a);
  assert.equal(from.myTurn, false);
  assert.deepEqual(taskIds(ledger, a), [stay]);
  assert.deepEqual(
    from.links.map((one) => one.id),
    [requestLink.id],
  );
  assert.deepEqual([from.holds, from.openItems, from.materials], [[], [], []]);

  // 옮긴 작업의 건 하나와, 떠나는 요청과 받는 요청에 한 건씩이 같은 쓰기 순번으로 남는다.
  const changes = ledger.changesSince(before);
  const moved = {
    tasks: [go],
    links: [link.id],
    holds: [hold.id],
    openItems: [item.id],
    notices: [taskNotice.id, itemNotice.id],
    materials: [material.id],
  };
  assert.deepEqual(
    changes.map((change) => [change.target, change.requestId, change.before, change.after]),
    [
      [
        { kind: "task", id: go },
        b,
        { requestId: a, userPlaced: false },
        { requestId: b, userPlaced: false },
      ],
      [{ kind: "request", id: a }, a, {}, { movedTo: b, moved }],
      [{ kind: "request", id: b }, b, {}, { movedFrom: a, moved }],
    ],
  );
  for (const change of changes) {
    assert.equal(change.writeSeq, changes[0]?.seq);
    assert.equal(change.action, "moveTask");
  }
  // 옮겨 온 것들의 예전 이력은 대상의 식별자로 찾아 받는 요청의 조회에 나온다.
  const actionsOn = (id: string): string[] =>
    to.changes.filter((change) => change.target.id === id).map((change) => change.action);
  assert.deepEqual(actionsOn(go), ["addTask", "updateTask", "moveTask"]);
  assert.deepEqual(actionsOn(link.id), ["linkRecord"]);
  assert.deepEqual(actionsOn(hold.id), ["placeHold"]);
  assert.deepEqual(actionsOn(item.id), ["raiseOpenItem"]);
  assert.deepEqual(actionsOn(material.id), ["attachMaterial"]);
  assert.deepEqual(actionsOn(taskNotice.id), ["addNotice"]);
});

test("S22: 나누기가 중간에 실패하면 아무것도 옮겨지지 않는다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const b = request("정산 오류 확인");
  const first = task(a, "원인 조사");
  const second = task(a, "고객에게 회신");
  const elsewhere = task(b, "정산 내역 대조");
  const link = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "intake",
  });
  const taskLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: a,
    taskId: second,
    role: "progress",
  });
  const otherLink = ledger.linkRecord(triage, {
    recordId: record("VOC-3"),
    requestId: b,
    role: "intake",
  });
  ledger.placeHold(user, { requestId: a });
  const before = ledger.changesSince(0).length;
  const views = [ledger.getRequest(a), ledger.getRequest(b)];
  const split = (input: { taskIds?: string[]; linkIds?: string[] }): void => {
    ledger.splitRequest(user, { requestId: a, ...input, stated: { title: "새 요청" } });
  };

  // 앞의 작업은 옮길 수 있어도 뒤의 것이 어긋나면 전체가 거부된다.
  assert.throws(() => split({ taskIds: [first, elsewhere] }), rejectsWith("task_not_in_request"));
  assert.throws(() => split({ taskIds: [first, "task-none"] }), rejectsWith("task_not_found"));
  assert.throws(
    () => split({ taskIds: [first], linkIds: [link.id, "link-none"] }),
    rejectsWith("link_not_found"),
  );
  // 다른 요청의 연결과, 옮기지 않는 작업을 가리키는 연결은 고를 수 없다.
  assert.throws(
    () => split({ taskIds: [first], linkIds: [otherLink.id] }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () => split({ taskIds: [first], linkIds: [taskLink.id] }),
    rejectsWith("invalid_argument"),
  );
  // 옮길 것을 하나는 골라야 하고, 같은 것을 두 번 고를 수 없다.
  assert.throws(() => split({}), rejectsWith("invalid_argument"));
  assert.throws(() => split({ taskIds: [], linkIds: [] }), rejectsWith("invalid_argument"));
  assert.throws(() => split({ taskIds: [first, first] }), rejectsWith("invalid_argument"));
  assert.throws(
    () =>
      ledger.splitRequest(user, {
        requestId: "request-none",
        taskIds: [first],
        stated: { title: "새 요청" },
      }),
    rejectsWith("request_not_found"),
  );

  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual([ledger.getRequest(a), ledger.getRequest(b)], views);
  assert.equal(ledger.listRequests().length, 2);

  // 작업을 가리키는 연결은 그 작업을 함께 골라도 따로 고를 수 없다. 작업을 따라간다.
  assert.throws(
    () => split({ taskIds: [second], linkIds: [taskLink.id, link.id] }),
    rejectsWith("invalid_argument"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual([ledger.getRequest(a), ledger.getRequest(b)], views);

  split({ taskIds: [second], linkIds: [link.id] });
  assert.equal(ledger.listRequests().length, 3);
});

test("S6: 나누면서 따로 고를 수 있는 연결은 요청만 가리키는 연결뿐이다. 작업을 가리키는 연결은 그 작업을 함께 골라도 거부되고, 작업을 따라가면 표시가 바뀌지 않는다", (t) => {
  // 사용자가 비서의 연결을 고르는 경우와, 비서가 사용자의 연결을 고르는 경우.
  for (const actor of [user, triage]) {
    const { ledger, a, task, record } = setup(t);
    const go = task(a, "고객에게 회신");
    task(a, "원인 조사");
    const slack = record("VOC-1");
    const onTask = ledger.linkRecord(actor.kind === "user" ? triage : user, {
      recordId: slack,
      requestId: a,
      taskId: go,
      role: "progress",
    });
    const userSet = actor.kind !== "user";
    const before = ledger.changesSince(0).length;
    const split = (linkIds: string[]): string =>
      ledger.splitRequest(actor, {
        requestId: a,
        taskIds: [go],
        linkIds,
        decided: { title: "고객 회신" },
      }).id;

    // 직접 고른 연결과 작업을 따라간 연결은 효과가 다르다. 둘 다 적는 것은 받지 않는다.
    assert.throws(() => split([onTask.id]), rejectsWith("invalid_argument"), actor.kind);
    assert.equal(ledger.changesSince(0).length, before, actor.kind);
    assert.equal(ledger.listRequests().length, 1, actor.kind);

    const c = split([]);
    // 작업을 따라간 연결이다. 사용자가 정한 연결이라는 표시가 그대로이고, 떠난 요청에 끊은 표시가 남지 않는다.
    assert.deepEqual(
      ledger.getRequest(c).links.map((link) => [link.id, link.taskId, link.userSet]),
      [[onTask.id, go, userSet]],
      actor.kind,
    );
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, [], actor.kind);
  }
});

test("moveTask: 같은 요청으로 옮기거나 없는 작업이나 요청을 가리키면 거부된다", (t) => {
  const { ledger, a, task } = setup(t);
  const go = task(a, "고객에게 회신");
  const before = ledger.changesSince(0).length;

  assert.throws(
    () => ledger.moveTask(user, { taskId: go, toRequestId: a }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () => ledger.moveTask(user, { taskId: "task-none", toRequestId: a }),
    rejectsWith("task_not_found"),
  );
  assert.throws(
    () => ledger.moveTask(user, { taskId: go, toRequestId: "request-none" }),
    rejectsWith("request_not_found"),
  );
  // @ts-expect-error 옮겨 갈 요청을 적어야 한다.
  assert.throws(() => ledger.moveTask(user, { taskId: go }), rejectsWith("invalid_argument"));
  assert.equal(ledger.changesSince(0).length, before);
});

test("S6: 묶음 행의 작업 칸. 사용자가 옮긴 작업을 비서가 옮길 수 없다. 사용자가 나누거나 합치면서 옮긴 작업도 그렇다", (t) => {
  const { ledger, a, request, task } = setup(t);
  const b = request("고객 회신");
  const c = request("정산 오류 확인");
  const moved = task(a, "고객에게 회신");
  const free = task(a, "원인 조사");

  // 비서가 옮긴 작업은 비서가 다시 옮길 수 있다.
  ledger.moveTask(triage, { taskId: free, toRequestId: b });
  ledger.moveTask(verifier, { taskId: free, toRequestId: a });
  assert.equal(taskOf(ledger, a, free).userPlaced, false);

  ledger.moveTask(user, { taskId: moved, toRequestId: b });
  assert.equal(taskOf(ledger, b, moved).userPlaced, true);
  const before = ledger.changesSince(0).length;
  assert.throws(
    () => ledger.moveTask(triage, { taskId: moved, toRequestId: c }),
    rejectsWith("user_placed_protected"),
  );
  // 비서가 나누면서 고를 수도 없다.
  assert.throws(
    () =>
      ledger.splitRequest(triage, {
        requestId: b,
        taskIds: [moved],
        decided: { title: "새 요청" },
      }),
    rejectsWith("user_placed_protected"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(taskIds(ledger, b), [moved]);

  // 사용자는 다시 옮길 수 있다.
  ledger.moveTask(user, { taskId: moved, toRequestId: c });
  assert.deepEqual(taskIds(ledger, c), [moved]);

  // 사용자가 나누면서 옮긴 작업도 사용자가 옮긴 작업이다.
  const { id: d } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [free],
    stated: { title: "원인 조사만 따로" },
  });
  assert.equal(taskOf(ledger, d, free).userPlaced, true);
  assert.throws(
    () => ledger.moveTask(triage, { taskId: free, toRequestId: b }),
    rejectsWith("user_placed_protected"),
  );
});

test("S6, S23: 사용자가 나눈 두 요청을 비서가 합칠 수 없다. 사용자가 직접 합치면 합쳐지고 그 표시가 지워진다", (t) => {
  for (const cIntoA of [true, false]) {
    const { ledger, a, task } = setup(t);
    const stay = task(a, "원인 조사");
    const go = task(a, "고객에게 회신");
    const { id: c } = ledger.splitRequest(user, {
      requestId: a,
      taskIds: [go],
      stated: { title: "고객 회신" },
    });
    assert.deepEqual(ledger.getRequest(a).userSplitFrom, [c]);
    assert.deepEqual(ledger.getRequest(c).userSplitFrom, [a]);
    const [from, into] = cIntoA ? [c, a] : [a, c];
    const before = ledger.changesSince(0).length;

    // 어느 쪽을 어느 쪽에 합치든 거부된다.
    assert.throws(
      () => ledger.mergeRequests(triage, { fromRequestId: from, intoRequestId: into }),
      rejectsWith("user_split_protected"),
    );
    assert.equal(ledger.changesSince(0).length, before);
    assert.deepEqual(taskIds(ledger, a), [stay]);
    assert.deepEqual(taskIds(ledger, c), [go]);

    ledger.mergeRequests(user, { fromRequestId: from, intoRequestId: into });

    const merged = ledger.getRequest(into);
    assert.deepEqual(
      merged.tasks.map((one) => one.id),
      [stay, go],
    );
    assert.deepEqual(merged.userSplitFrom, []);
    assert.deepEqual(merged.mergedFrom, [from]);
  }
});

test("S23: 사용자가 A에서 나눈 C를 비서가 다른 요청을 거쳐 A와 한 요청에 모을 수 없다. C를 다시 나눈 요청도 그렇다", (t) => {
  // C를 다른 요청 E에 합친 뒤 E를 A와 모은다.
  {
    const { ledger, a, request, task } = setup(t);
    const go = task(a, "고객에게 회신");
    const { id: c } = ledger.splitRequest(user, {
      requestId: a,
      taskIds: [go],
      stated: { title: "고객 회신" },
    });
    const e = request("회신 건 모음");
    ledger.mergeRequests(triage, { fromRequestId: c, intoRequestId: e });
    // 표시가 따라가 E와 A가 사용자가 나눈 요청이 된다.
    assert.deepEqual(ledger.getRequest(e).userSplitFrom, [a]);
    for (const [from, into] of [
      [e, a],
      [a, e],
    ] as const) {
      assert.throws(
        () => ledger.mergeRequests(triage, { fromRequestId: from, intoRequestId: into }),
        rejectsWith("user_split_protected"),
      );
    }
    // A를 다른 요청 F에 합쳐 거쳐 가도 모을 수 없다.
    const f = request("환불 건 모음");
    ledger.mergeRequests(triage, { fromRequestId: a, intoRequestId: f });
    assert.throws(
      () => ledger.mergeRequests(triage, { fromRequestId: e, intoRequestId: f }),
      rejectsWith("user_split_protected"),
    );
    ledger.mergeRequests(user, { fromRequestId: e, intoRequestId: f });
    assert.deepEqual(ledger.getRequest(f).userSplitFrom, []);
    assert.deepEqual(taskIds(ledger, f), [go]);
  }
  // C를 비서가 다시 나눈 D도 A와 모을 수 없다.
  {
    const { ledger, a, task } = setup(t);
    const first = task(a, "고객에게 회신");
    const second = task(a, "회신 문안 검토");
    const third = task(a, "원인 조사");
    const { id: c } = ledger.splitRequest(user, {
      requestId: a,
      linkIds: [],
      taskIds: [first],
      stated: { title: "고객 회신" },
    });
    // 사용자가 옮긴 작업은 비서가 고를 수 없으므로, 비서가 C에 더한 작업을 다시 나눈다.
    const extra = ledger.addTask(triage, { requestId: c, work: "회신 결과 기록" }).id;
    const { id: d } = ledger.splitRequest(triage, {
      requestId: c,
      taskIds: [extra],
      decided: { title: "회신 결과 기록" },
    });
    assert.deepEqual(ledger.getRequest(d).userSplitFrom, [a]);
    // 비서가 나눈 C와 D는 사용자가 나눈 요청이 아니다.
    assert.deepEqual(ledger.getRequest(c).userSplitFrom, [a]);
    assert.throws(
      () => ledger.mergeRequests(triage, { fromRequestId: d, intoRequestId: a }),
      rejectsWith("user_split_protected"),
    );
    ledger.mergeRequests(triage, { fromRequestId: d, intoRequestId: c });
    // A에서 비서가 나눈 요청도 C와 모을 수 없다.
    const { id: g } = ledger.splitRequest(triage, {
      requestId: a,
      taskIds: [second],
      decided: { title: "회신 문안 검토" },
    });
    assert.deepEqual(ledger.getRequest(g).userSplitFrom, [c]);
    assert.throws(
      () => ledger.mergeRequests(triage, { fromRequestId: g, intoRequestId: c }),
      rejectsWith("user_split_protected"),
    );
    // 사용자가 직접 합치면 그 두 요청의 표시만 지워진다.
    ledger.mergeRequests(user, { fromRequestId: g, intoRequestId: c });
    assert.deepEqual(ledger.getRequest(c).userSplitFrom, [a]);
    assert.deepEqual(taskIds(ledger, a), [third]);
  }
});

test("S6: 비서는 사용자가 나눈 요청에서 작업과 기록을 어느 요청으로든 옮겨 낼 수 없다. 다른 요청을 거쳐 상대 요청으로 옮기는 길도 막힌다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const stay = task(a, "원인 조사");
  const go = task(a, "고객에게 회신");
  const stayLink = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "intake",
  });
  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [go],
    stated: { title: "고객 회신" },
  });
  const cTask = ledger.addTask(triage, { requestId: c, work: "회신 결과 기록" }).id;
  const cLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: c,
    role: "progress",
  });
  // 나눈 요청이 아닌 제3의 요청.
  const b = request("정산 오류 확인");
  const bTask = task(b, "정산 내역 대조");
  const bLink = ledger.linkRecord(triage, {
    recordId: record("VOC-3"),
    requestId: b,
    role: "progress",
  });
  const before = ledger.changesSince(0).length;

  // A→B→C와 C→B→A. 작업도 기록도, 사용자가 옮긴 것이 아니어도, 첫 걸음부터 거부된다.
  const firstHops: [string, () => unknown][] = [
    ["A의 작업을 B로", () => ledger.moveTask(triage, { taskId: stay, toRequestId: b })],
    ["A의 기록을 B로", () => ledger.moveRecord(triage, { linkId: stayLink.id, toRequestId: b })],
    ["C의 작업을 B로", () => ledger.moveTask(triage, { taskId: cTask, toRequestId: b })],
    ["C의 기록을 B로", () => ledger.moveRecord(triage, { linkId: cLink.id, toRequestId: b })],
    // 상대 요청으로 바로 옮기는 것도 물론 거부된다.
    ["A의 작업을 C로", () => ledger.moveTask(triage, { taskId: stay, toRequestId: c })],
    ["A의 기록을 C로", () => ledger.moveRecord(triage, { linkId: stayLink.id, toRequestId: c })],
    ["C의 작업을 A로", () => ledger.moveTask(triage, { taskId: cTask, toRequestId: a })],
    ["C의 기록을 A로", () => ledger.moveRecord(triage, { linkId: cLink.id, toRequestId: a })],
  ];
  for (const [what, attempt] of firstHops) {
    assert.throws(attempt, rejectsWith("user_split_protected"), what);
  }
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(taskIds(ledger, b), [bTask]);
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => link.id),
    [bLink.id],
  );
  // 나눈 두 요청의 내용물은 한 요청에 모이지 않았다.
  assert.deepEqual(taskIds(ledger, a), [stay]);
  assert.deepEqual(taskIds(ledger, c), [go, cTask]);

  // 그 요청으로 옮겨 오는 것은 막지 않는다. 옮겨 온 것도 다시 옮겨 낼 수는 없다.
  ledger.moveTask(triage, { taskId: bTask, toRequestId: a });
  ledger.moveRecord(triage, { linkId: bLink.id, toRequestId: c });
  assert.throws(
    () => ledger.moveTask(triage, { taskId: bTask, toRequestId: b }),
    rejectsWith("user_split_protected"),
  );
  assert.throws(
    () => ledger.moveRecord(triage, { linkId: bLink.id, toRequestId: b }),
    rejectsWith("user_split_protected"),
  );
  // 같은 요청 안에서 기록을 다른 작업으로 옮기는 것은 옮겨 내는 것이 아니다.
  ledger.moveRecord(triage, { linkId: stayLink.id, toRequestId: a, toTaskId: stay });
  // 같은 기록을 다른 쪽 요청에 더 연결하는 것은 끊은 표시가 없으면 막지 않는다.
  ledger.linkRecord(triage, { recordId: record("VOC-1"), requestId: c, role: "intake" });

  // 사용자가 옮기는 것은 모두 받는다. 두 요청을 합치는 것이 아니므로 나눈 요청이라는 표시는 남는다.
  ledger.moveTask(user, { taskId: stay, toRequestId: b });
  ledger.moveTask(user, { taskId: stay, toRequestId: c });
  assert.deepEqual(taskIds(ledger, c), [stay, go, cTask]);
  assert.deepEqual(ledger.getRequest(a).userSplitFrom, [c]);
  assert.throws(
    () => ledger.mergeRequests(triage, { fromRequestId: c, intoRequestId: a }),
    rejectsWith("user_split_protected"),
  );
  ledger.moveRecord(user, { linkId: cLink.id, toRequestId: a });
  assert.deepEqual(ledger.getRequest(a).userSplitFrom, [c]);
  assert.deepEqual(ledger.getRequest(c).userSplitFrom, [a]);
});

test("S6: 비서가 나눈 요청을 다시 나눈 요청에서도 옮겨 낼 수 없다. 사용자가 직접 합쳐 나눈 표시가 사라지면 옮겨 낼 수 있다", (t) => {
  const { ledger, a, request, task } = setup(t);
  const stay = task(a, "원인 조사");
  const go = task(a, "고객에게 회신");
  const again = task(a, "재발 방지안 정리");
  const b = request("정산 오류 확인");
  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [go],
    stated: { title: "고객 회신" },
  });
  // 비서의 나누기는 나눈 표시를 새 요청에 넘긴다. 새 요청도 C와 나눈 요청이 된다.
  const { id: d } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [again],
    decided: { title: "재발 방지" },
  });
  assert.deepEqual(ledger.getRequest(d).userSplitFrom, [c]);

  assert.throws(
    () => ledger.moveTask(triage, { taskId: again, toRequestId: b }),
    rejectsWith("user_split_protected"),
  );

  // 사용자가 A와 D를 C에 직접 합치면 그 표시들이 사라진다.
  ledger.mergeRequests(user, { fromRequestId: d, intoRequestId: c });
  ledger.mergeRequests(user, { fromRequestId: a, intoRequestId: c });
  assert.deepEqual(ledger.getRequest(c).userSplitFrom, []);
  // 사용자가 합친 요청이 됐으므로 이번에는 그 때문에 옮겨 낼 수 없다.
  const extra = task(c, "회신 결과 기록");
  assert.throws(
    () => ledger.moveTask(triage, { taskId: extra, toRequestId: b }),
    rejectsWith("user_merged_protected"),
  );
  assert.deepEqual(taskIds(ledger, c), [stay, go, again, extra]);
});

test("S6: 사용자가 합친 요청을 비서가 나눌 수 없고, 그 요청에서 작업과 기록을 옮겨 낼 수도 없다. 그 요청으로 옮겨 오는 것은 막지 않는다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const b = request("환불 지연 문의");
  const other = request("정산 오류 확인");
  const own = task(a, "원인 조사");
  const came = task(b, "고객에게 회신");
  const incoming = task(other, "정산 내역 대조");
  const link = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "intake",
  });
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  const before = ledger.changesSince(0).length;

  // A에 원래 있던 작업이나 연결만 골라도 나눌 수 없다.
  for (const chosen of [{ taskIds: [own] }, { taskIds: [came] }, { linkIds: [link.id] }]) {
    assert.throws(
      () => ledger.splitRequest(triage, { requestId: a, ...chosen, decided: { title: "새 요청" } }),
      rejectsWith("user_merged_protected"),
    );
  }
  assert.throws(
    () => ledger.moveTask(triage, { taskId: own, toRequestId: other }),
    rejectsWith("user_merged_protected"),
  );
  // 기록도 옮겨 낼 수 없다. 사용자가 정한 연결이 아니어도 그렇다.
  assert.throws(
    () => ledger.moveRecord(triage, { linkId: link.id, toRequestId: other }),
    rejectsWith("user_merged_protected"),
  );
  assert.equal(ledger.changesSince(0).length, before);

  const incomingLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: other,
    role: "progress",
  });
  ledger.moveRecord(triage, { linkId: incomingLink.id, toRequestId: a });
  ledger.moveTask(triage, { taskId: incoming, toRequestId: a });
  assert.deepEqual(taskIds(ledger, a), [own, came, incoming]);
  // 방금 옮겨 온 작업도 옮겨 낼 수 없다. 사용자가 합친 요청에서 옮겨 내는 것이기 때문이다.
  assert.throws(
    () => ledger.moveTask(triage, { taskId: incoming, toRequestId: other }),
    rejectsWith("user_merged_protected"),
  );

  // 사용자는 나눌 수 있다. 사용자가 나눠도 사용자가 합친 요청이라는 표시는 남고, 새 요청에는 없다.
  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [came],
    stated: { title: "고객 회신" },
  });
  assert.equal(ledger.getRequest(a).userMerged, true);
  assert.equal(ledger.getRequest(c).userMerged, false);
  ledger.moveTask(user, { taskId: own, toRequestId: other });
  assert.deepEqual(taskIds(ledger, a), [incoming]);
});

test("S6: 비서는 사용자가 정한 연결을 골라 나눌 수 없다. 작업을 따라가는 연결은 사용자가 정한 것이어도 작업과 함께 간다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const b = request("정산 오류 확인");
  const go = task(a, "고객에게 회신");
  const alone = task(a, "회신 결과 기록");
  const userLink = ledger.linkRecord(user, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "intake",
  });
  const ownLink = ledger.linkRecord(triage, {
    recordId: record("VOC-2"),
    requestId: a,
    role: "progress",
  });
  const followingLink = ledger.linkRecord(user, {
    recordId: record("VOC-3"),
    requestId: a,
    taskId: go,
    role: "progress",
  });
  const aloneLink = ledger.linkRecord(user, {
    recordId: record("VOC-4"),
    requestId: a,
    taskId: alone,
    role: "progress",
  });
  const before = ledger.changesSince(0).length;

  assert.throws(
    () =>
      ledger.splitRequest(triage, {
        requestId: a,
        taskIds: [go],
        linkIds: [ownLink.id, userLink.id],
        decided: { title: "고객 회신" },
      }),
    rejectsWith("user_link_protected"),
  );
  assert.equal(ledger.changesSince(0).length, before);

  const { id: c } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [go],
    linkIds: [ownLink.id],
    decided: { title: "고객 회신" },
  });
  // 비서가 옮긴 연결의 표시는 그대로다.
  assert.deepEqual(
    ledger.getRequest(c).links.map((link) => [link.id, link.userSet]),
    [
      [ownLink.id, false],
      [followingLink.id, true],
    ],
  );
  // 비서가 나누면서 옮긴 연결은 A에서 끊은 것으로 남지 않는다.
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, []);
  // 작업 하나를 옮길 때도 사용자가 정한 연결이 작업을 따라간다.
  ledger.moveTask(triage, { taskId: alone, toRequestId: b });
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => [link.id, link.userSet]),
    [[aloneLink.id, true]],
  );
});

test("S6: 사용자가 나누면서 고른 연결은 사용자가 정한 연결이 되고, 그 기록은 A에서 끊은 것으로 남는다. 작업을 따라간 연결에는 남지 않는다", (t) => {
  const { ledger, a, task, record } = setup(t);
  const go = task(a, "고객에게 회신");
  const chosenRecord = record("VOC-1");
  const followingRecord = record("VOC-2");
  const chosen = ledger.linkRecord(triage, {
    recordId: chosenRecord,
    requestId: a,
    role: "intake",
  });
  const following = ledger.linkRecord(triage, {
    recordId: followingRecord,
    requestId: a,
    taskId: go,
    role: "progress",
  });
  const before = ledger.changesSince(0).length;

  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [go],
    linkIds: [chosen.id],
    stated: { title: "고객 회신" },
  });

  assert.deepEqual(
    ledger.getRequest(c).links.map((link) => [link.id, link.userSet]),
    [
      [chosen.id, true],
      [following.id, false],
    ],
  );
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, [chosenRecord]);
  assert.deepEqual(ledger.getRequest(c).severedRecordIds, []);
  // 비서는 사용자가 옮겨 낸 기록을 A에 다시 연결할 수 없다. 작업을 따라간 기록은 연결할 수 있다.
  assert.throws(
    () => ledger.linkRecord(triage, { recordId: chosenRecord, requestId: a, role: "progress" }),
    rejectsWith("link_severed_by_user"),
  );
  ledger.linkRecord(triage, { recordId: followingRecord, requestId: a, role: "progress" });

  // 떠나는 요청과 새 요청에 한 건씩 남는다. 새 요청의 건은 이전 값이 없다.
  const requestChanges = ledger
    .changesSince(before)
    .filter((change) => change.target.kind === "request")
    .map((change) => [change.target.id, change.requestId, change.before, change.after]);
  const moved = { tasks: [go], links: [following.id, chosen.id] };
  assert.deepEqual(requestChanges, [
    // 그 쓰기에서 생긴 끊었다는 표시와 나눴다는 표시가 요청마다 남는다.
    [a, a, {}, { movedTo: c, moved, severedAdded: [chosenRecord], userSplitAdded: [c] }],
    [
      c,
      c,
      null,
      {
        undecided: false,
        title: { value: "고객 회신", setBy: "user", userSetAt: stored("09:00") },
        movedFrom: a,
        moved,
        userSplitAdded: [a],
      },
    ],
  ]);
});

test("S23: 사용자가 끊은 연결이라는 표시는 나눠도 따라간다. 비서는 A에서 끊은 기록을 새 요청에도 연결할 수 없다", (t) => {
  const { ledger, a, task, record } = setup(t);
  const go = task(a, "고객에게 회신");
  const severed = record("VOC-1");
  const link = ledger.linkRecord(triage, { recordId: severed, requestId: a, role: "progress" });
  ledger.unlinkRecord(user, { linkId: link.id });

  const { id: c } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [go],
    decided: { title: "고객 회신" },
  });

  assert.deepEqual(ledger.getRequest(c).severedRecordIds, [severed]);
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, [severed]);
  assert.throws(
    () => ledger.linkRecord(triage, { recordId: severed, requestId: c, role: "progress" }),
    rejectsWith("link_severed_by_user"),
  );
  // 사용자가 새 요청에 연결하면 새 요청의 표시만 지워진다.
  ledger.linkRecord(user, { recordId: severed, requestId: c, role: "progress" });
  assert.deepEqual(ledger.getRequest(c).severedRecordIds, []);
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, [severed]);
});

test("S6: 비서는 작업에 연결된 기록을 사용자가 끊은 요청으로 그 작업을 옮길 수 없다. 사용자가 옮기면 그 표시가 지워진다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const b = request("정산 오류 확인");
  const go = task(a, "고객에게 회신");
  const slack = record("VOC-1");
  ledger.linkRecord(triage, { recordId: slack, requestId: a, taskId: go, role: "progress" });
  const cut = ledger.linkRecord(triage, { recordId: slack, requestId: b, role: "progress" });
  ledger.unlinkRecord(user, { linkId: cut.id });
  const before = ledger.changesSince(0).length;

  assert.throws(
    () => ledger.moveTask(triage, { taskId: go, toRequestId: b }),
    rejectsWith("link_severed_by_user"),
  );
  assert.equal(ledger.changesSince(0).length, before);
  assert.deepEqual(taskIds(ledger, a), [go]);

  ledger.moveTask(user, { taskId: go, toRequestId: b });

  assert.deepEqual(ledger.getRequest(b).severedRecordIds, []);
  assert.deepEqual(
    ledger.getRequest(b).links.map((link) => [link.recordId, link.taskId]),
    [[slack, go]],
  );
  // 작업을 따라간 연결에는 떠난 요청에 끊은 표시를 남기지 않는다.
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, []);
  const received = ledger
    .changesSince(before)
    .find((change) => change.target.kind === "request" && change.target.id === b);
  // 받는 요청에서 사라진 끊었다는 표시가 그 요청의 건에 남는다.
  assert.ok(received);
  assert.deepEqual((received.after as { severedRemoved?: unknown }).severedRemoved, [slack]);
});

test("S32: 나누면서 새 요청의 제목을 정했으면 그때 함께 옮겨 온 것으로는 제목을 바꿀 수 없고, 그 뒤에 더해진 것이 있어야 한다", (t) => {
  const { ledger, a, task, record } = setup(t);
  const go = task(a, "고객에게 회신");
  const link = ledger.linkRecord(triage, {
    recordId: record("VOC-1"),
    requestId: a,
    role: "progress",
  });

  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [go],
    linkIds: [link.id],
    stated: { title: "고객 회신" },
  });

  assert.throws(
    () => ledger.updateRequest(triage, { requestId: c, title: "고객 회신과 결과 기록" }),
    rejectsWith("user_set_protected", ["title"]),
  );
  ledger.addTask(triage, { requestId: c, work: "회신 결과 기록" });
  ledger.updateRequest(triage, { requestId: c, title: "고객 회신과 결과 기록" });
  const title = ledger.getRequest(c).title;
  assert.deepEqual(
    [title.value, title.setBy, title.userSet],
    ["고객 회신과 결과 기록", "assistant", true],
  );
});

test("S32: 사용자가 제목을 고친 뒤 다른 요청에서 작업이 옮겨 오면 비서가 근거 없이 제목을 바꿀 수 있다. 작업이 떠난 요청은 그렇지 않다", (t) => {
  const { ledger, a, request, task } = setup(t);
  const b = request("정산 오류 확인");
  const go = task(a, "고객에게 회신");
  ledger.updateRequest(user, { requestId: a, title: "환불 지연 대응(사용자가 고침)" });
  ledger.updateRequest(user, { requestId: b, title: "정산 오류 확인(사용자가 고침)" });
  assert.throws(
    () => ledger.updateRequest(triage, { requestId: b, title: "정산 오류 확인과 회신" }),
    rejectsWith("user_set_protected", ["title"]),
  );

  // 시계가 멈춰 시각이 같아도 제목을 쓴 뒤의 쓰기면 센다.
  ledger.moveTask(triage, { taskId: go, toRequestId: b });

  ledger.updateRequest(triage, { requestId: b, title: "정산 오류 확인과 회신" });
  const title = ledger.getRequest(b).title;
  assert.deepEqual(
    [title.value, title.setBy, title.userSet],
    ["정산 오류 확인과 회신", "assistant", true],
  );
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

test("S22: 나누면서 새 요청의 값에 단 근거는 그 값에 반영된 근거가 되고, 새 요청의 변경 이력에 남는다", (t) => {
  const { ledger, a, task, revision } = setup(t);
  const go = task(a, "고객에게 회신");
  const basis = revision("09:30");
  const before = ledger.changesSince(0).length;

  const { id: c } = ledger.splitRequest(user, {
    requestId: a,
    taskIds: [go],
    stated: { title: "고객 회신", due: at("15:00") },
    evidence: [basis],
  });

  const created = ledger
    .changesSince(before)
    .find((change) => change.target.kind === "request" && change.target.id === c);
  assert.deepEqual(created?.evidence, [basis]);
  // 9시 30분 판본까지 반영된 기한이다. 사용자 지정이 걸린 시각(9시)보다 뒤여도 그보다 앞선 판본으로는 못 바꾼다.
  assert.throws(
    () =>
      ledger.updateRequest(triage, {
        requestId: c,
        due: at("16:00"),
        evidence: [revision("09:20")],
      }),
    rejectsWith("user_set_protected", ["due"]),
  );
  ledger.updateRequest(triage, { requestId: c, due: at("16:00"), evidence: [revision("09:40")] });
  // 직접 맡긴 말은 여기서도 근거로 달 수 없다.
  const said = ledger.addRevision(user, {
    source: "conversation",
    sourceId: "turn-1",
    originalAt: at("09:50"),
    body: "회신은 따로 챙겨 줘",
  });
  assert.throws(
    () =>
      ledger.splitRequest(user, {
        requestId: c,
        taskIds: [go],
        stated: { title: "회신만 따로" },
        evidence: [{ kind: "revision", revisionId: said.revisionId }],
      }),
    rejectsWith("evidence_not_allowed"),
  );
});

test("S22: 요청의 차례와 상태는 나눈 뒤 두 요청에서 따로 계산된다", (t) => {
  const { ledger, a } = setup(t);
  const mine = ledger.addTask(triage, { requestId: a, work: "고객에게 회신", assignee: me }).id;
  const theirs = ledger.addTask(triage, {
    requestId: a,
    work: "원인 조사",
    assignee: minsu,
    status: "in_progress",
  }).id;
  assert.deepEqual(
    [ledger.getRequest(a).state, ledger.getRequest(a).myTurn],
    ["in_progress", true],
  );

  const { id: c } = ledger.splitRequest(triage, {
    requestId: a,
    taskIds: [mine],
    decided: { title: "고객 회신" },
  });

  const rest = ledger.getRequest(a);
  const split = ledger.getRequest(c);
  assert.deepEqual([rest.state, rest.myTurn, rest.turn], ["in_progress", false, [minsu]]);
  assert.deepEqual([split.state, split.myTurn, split.turn], ["open", true, [me]]);
  assert.deepEqual(taskIds(ledger, a), [theirs]);
  // 남은 작업을 모두 옮겨 내면 다음 작업 미정이 된다.
  ledger.moveTask(triage, { taskId: theirs, toRequestId: c });
  assert.equal(ledger.getRequest(a).nextTaskUndecided, true);
});

test("S23: R을 두 역할로 연결하고 하나를 끊은 뒤 나누면, 남은 연결을 사용자가 직접 골랐을 때는 새 요청에 따라온 표시가 지워지고 작업만 따라갔을 때는 양쪽에 남는다", (t) => {
  for (const chosenDirectly of [true, false]) {
    const what = chosenDirectly ? "남은 요청 연결을 직접 고름" : "남은 연결이 작업을 따라감";
    const { ledger, a, task, record } = setup(t);
    const go = task(a, "고객에게 회신");
    task(a, "원인 조사");
    const slack = record("VOC-1");
    const cut = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
    const kept = ledger.linkRecord(triage, {
      recordId: slack,
      requestId: a,
      taskId: chosenDirectly ? null : go,
      role: "intake",
    });
    ledger.unlinkRecord(user, { linkId: cut.id });
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, [slack], what);
    const before = ledger.changesSince(0).length;

    const { id: c } = ledger.splitRequest(user, {
      requestId: a,
      taskIds: [go],
      linkIds: chosenDirectly ? [kept.id] : [],
      stated: { title: "고객 회신" },
    });

    assert.deepEqual(
      ledger.getRequest(c).links.map((link) => link.id),
      [kept.id],
      what,
    );
    // A의 표시는 어느 쪽이든 남는다. 직접 고른 연결이면 사용자가 옮겨 낸 것이어서도 그렇다.
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, [slack], what);
    // 새 요청에 따라온 표시는 사용자가 직접 고른 연결의 기록이면 지우고, 작업을 따라간 연결의 기록이면 남긴다.
    assert.deepEqual(ledger.getRequest(c).severedRecordIds, chosenDirectly ? [] : [slack], what);
    const link = (): unknown =>
      ledger.linkRecord(triage, { recordId: slack, requestId: c, role: "delivery" });
    if (chosenDirectly) {
      link();
    } else {
      assert.throws(link, rejectsWith("link_severed_by_user"), what);
    }
    // 변경 이력에는 그 쓰기에서 실제로 생긴 표시만 남는다. A의 표시는 이미 있었고, 지운 표시는 생긴 적이 없다.
    const marks = ledger
      .changesSince(before)
      .filter((change) => change.target.kind === "request")
      .map((change) => {
        const after = change.after as { severedAdded?: unknown; severedRemoved?: unknown };
        return [change.target.id, after.severedAdded, after.severedRemoved];
      });
    assert.deepEqual(
      marks,
      [
        [a, undefined, undefined],
        [c, chosenDirectly ? undefined : [slack], undefined],
      ],
      what,
    );
  }
});

test("S22: 나누기가 여러 줄을 바꾸는 도중에 실패하면 요청, 목록, 변경 이력이 호출 전과 같다", (t) => {
  // 작업 둘이 요청 보류를 물려받는 도중, 두 번째 물려받은 보류의 식별자를 만들 때 실패시킨다.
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
  const first = ledger.addTask(triage, { requestId: a, work: "환불 처리" }).id;
  const second = ledger.addTask(triage, { requestId: a, work: "고객에게 회신" }).id;
  ledger.placeHold(user, { requestId: a, resumeCondition: "정산팀의 답이 오면 재개" });
  const snapshot = (): unknown => [
    ledger.listRequests(),
    ledger.getRequest(a),
    ledger.changesSince(0),
    ledger.listNotices(),
  ];
  const before = snapshot();
  const split = (): string =>
    ledger.splitRequest(triage, {
      requestId: a,
      taskIds: [first, second],
      decided: { title: "환불 처리와 회신" },
    }).id;

  // 새 요청의 식별자, 첫 작업이 물려받은 보류의 식별자 다음이 두 번째 작업이 물려받은 보류의 식별자다.
  // 그때는 새 요청의 줄과 첫 작업의 속한 요청, 첫 보류가 이미 쓰여 있다.
  failAt = count + 3;
  assert.throws(split, /식별자를 만들지 못했다/);

  assert.deepEqual(snapshot(), before);
  assert.deepEqual(taskIds(ledger, a), [first, second]);
  // 실패한 쓰기가 순번을 쓰지 않았다. 다음 쓰기가 이어지는 순번을 받는다.
  failAt = Number.POSITIVE_INFINITY;
  const lastSeq = ledger.changesSince(0).at(-1)?.seq ?? 0;
  const c = split();
  assert.equal(ledger.changesSince(lastSeq)[0]?.seq, lastSeq + 1);
  assert.deepEqual(taskIds(ledger, c), [first, second]);
  assert.equal(ledger.getRequest(c).holds.length, 2);
});

/**
 * 변경 이력만으로 끊었다는 표시와 나눴다는 표시를 다시 만든다. 요청의 건에 적힌, 그 쓰기에서 생긴 쌍과 사라진 쌍을
 * 순번 순서로 따라간다. 나눴다는 표시는 두 요청의 쌍이어서 어느 쪽 건에 적혀 있든 같은 쌍이다.
 */
function replayMarkers(changes: readonly Change[]): { severed: string[]; splits: string[] } {
  const severed = new Set<string>();
  const splits = new Set<string>();
  const pair = (one: string, other: string): string => JSON.stringify([one, other].sort());
  for (const change of changes) {
    if (change.target.kind !== "request" || change.after === null) {
      continue;
    }
    const requestId = change.target.id;
    const after = change.after as Record<string, readonly string[] | undefined>;
    for (const recordId of after.severedAdded ?? []) {
      severed.add(JSON.stringify([recordId, requestId]));
    }
    for (const recordId of after.severedRemoved ?? []) {
      assert.equal(
        severed.delete(JSON.stringify([recordId, requestId])),
        true,
        "없던 표시가 사라졌다",
      );
    }
    for (const other of after.userSplitAdded ?? []) {
      splits.add(pair(requestId, other));
    }
    for (const other of after.userSplitRemoved ?? []) {
      splits.delete(pair(requestId, other));
    }
  }
  return { severed: [...severed].sort(), splits: [...splits].sort() };
}

/** 조회로 읽은 지금의 표시. 합쳐진 요청에는 표시가 남아 있지 않고, 합쳐 들어간 요청의 것으로 나온다. */
function actualMarkers(
  ledger: Ledger,
  requestIds: readonly string[],
): { severed: string[]; splits: string[] } {
  const severed = new Set<string>();
  const splits = new Set<string>();
  for (const requestId of requestIds) {
    const view = ledger.getRequest(requestId);
    for (const recordId of view.severedRecordIds) {
      severed.add(JSON.stringify([recordId, view.id]));
    }
    for (const other of view.userSplitFrom) {
      splits.add(JSON.stringify([view.id, other].sort()));
    }
  }
  return { severed: [...severed].sort(), splits: [...splits].sort() };
}

test("S23: 끊었다는 표시와 나눴다는 표시가 생기고 사라진 것이 모두 요청의 건에 남아, 변경 이력만으로 지금의 표시를 다시 만들 수 있다", (t) => {
  const { ledger, a, request, task, record } = setup(t);
  const requests = [a];
  const made = (id: string): string => {
    requests.push(id);
    return id;
  };
  const b = made(request("정산 오류 확인"));
  /** 쓰기마다 이력으로 다시 만든 표시와 조회한 표시를 대조한다. */
  const reconcile = (step: string): { severed: string[]; splits: string[] } => {
    const actual = actualMarkers(ledger, requests);
    assert.deepEqual(replayMarkers(ledger.changesSince(0)), actual, step);
    return actual;
  };
  const link = (
    actor: typeof user | typeof triage,
    recordId: string,
    requestId: string,
    role: "intake" | "progress" | "delivery" = "progress",
    taskId: string | null = null,
  ): string => ledger.linkRecord(actor, { recordId, requestId, role, taskId }).id;
  const [r1, r2, r3, r4, r5] = ["VOC-1", "VOC-2", "VOC-3", "VOC-4", "VOC-5"].map((sourceId) =>
    record(sourceId),
  );
  assert.ok(r1 && r2 && r3 && r4 && r5);
  const stay = task(a, "원인 조사");
  const go = task(a, "고객에게 회신");
  const extra = task(a, "재발 방지안 정리");

  // 끊기. 같은 기록의 연결을 또 끊어도 표시는 하나다.
  const r1Progress = link(triage, r1, a);
  const r1Intake = link(triage, r1, a, "intake");
  ledger.unlinkRecord(user, { linkId: r1Progress });
  reconcile("사용자가 끊음");
  ledger.unlinkRecord(user, { linkId: r1Intake });
  reconcile("같은 기록의 다른 연결을 또 끊음");
  // 비서가 끊으면 표시가 생기지 않는다.
  ledger.unlinkRecord(triage, { linkId: link(triage, r2, a) });
  reconcile("비서가 끊음");
  // 사용자가 다시 연결하면 사라진다.
  const r1Again = link(user, r1, a);
  assert.deepEqual(reconcile("사용자가 다시 연결함").severed, []);

  // 기록 옮기기. 떠나는 요청에 생기고, 옮겨 간 요청에 있던 것은 사라진다.
  ledger.unlinkRecord(user, { linkId: link(triage, r1, b) });
  reconcile("B에서 끊음");
  ledger.moveRecord(user, { linkId: r1Again, toRequestId: b });
  assert.deepEqual(reconcile("사용자가 A에서 B로 옮김").severed, [JSON.stringify([r1, a])]);
  // 같은 요청 안에서 옮겨도 그 요청의 표시가 사라진다.
  const r3OnTask = link(triage, r3, a, "progress", stay);
  ledger.unlinkRecord(user, { linkId: link(triage, r3, a, "intake") });
  ledger.moveRecord(user, { linkId: r3OnTask, toRequestId: a });
  reconcile("같은 요청 안에서 옮김");

  // 나누기. A의 표시가 새 요청에 따라가고, 사용자가 고른 연결의 기록은 A에 생기며, 나눴다는 표시가 생긴다.
  ledger.unlinkRecord(user, { linkId: link(triage, r4, a) });
  const chosen = link(triage, r5, a, "intake");
  const c = made(
    ledger.splitRequest(user, {
      requestId: a,
      taskIds: [go],
      linkIds: [chosen],
      stated: { title: "고객 회신" },
    }).id,
  );
  const afterSplit = reconcile("사용자가 나눔");
  assert.deepEqual(afterSplit.splits, [JSON.stringify([a, c].sort())]);
  assert.equal(afterSplit.severed.includes(JSON.stringify([r4, c])), true);
  assert.equal(afterSplit.severed.includes(JSON.stringify([r5, a])), true);
  // 비서가 다시 나누면 끊었다는 표시와 나눴다는 표시가 새 요청에 따라간다.
  const d = made(
    ledger.splitRequest(triage, {
      requestId: a,
      taskIds: [extra],
      decided: { title: "재발 방지" },
    }).id,
  );
  assert.equal(reconcile("비서가 다시 나눔").splits.includes(JSON.stringify([c, d].sort())), true);

  // 작업 옮기기. 사용자가 옮기면 받는 요청에서 그 작업에 딸린 기록의 표시가 사라진다.
  const e = made(request("회신 건 모음"));
  ledger.unlinkRecord(user, { linkId: link(triage, r2, e) });
  const cTask = task(c, "회신 결과 기록");
  link(triage, r2, c, "progress", cTask);
  reconcile("E에서 끊고 C의 작업에 연결함");
  ledger.moveTask(user, { taskId: cTask, toRequestId: e });
  reconcile("사용자가 작업을 E로 옮김");

  // 합치기. 비서가 합치면 표시가 따라가고, 이미 있던 표시는 바뀌지 않는다.
  const f = made(request("환불 건 모음"));
  ledger.unlinkRecord(user, { linkId: link(triage, r4, f) });
  ledger.mergeRequests(triage, { fromRequestId: d, intoRequestId: f });
  const afterMerge = reconcile("비서가 D를 F에 합침");
  assert.equal(afterMerge.splits.includes(JSON.stringify([c, f].sort())), true);
  assert.equal(afterMerge.splits.includes(JSON.stringify([c, d].sort())), false);
  // 사용자가 합치면 부딪친 끊었다는 표시와 두 요청의 나눴다는 표시가 사라지고, 나머지는 따라간다.
  link(triage, r5, c, "delivery");
  ledger.mergeRequests(user, { fromRequestId: c, intoRequestId: a });
  const afterUserMerge = reconcile("사용자가 C를 A에 합침");
  assert.equal(afterUserMerge.severed.includes(JSON.stringify([r5, a])), false);
  assert.equal(afterUserMerge.splits.includes(JSON.stringify([a, c].sort())), false);
  assert.equal(afterUserMerge.splits.includes(JSON.stringify([a, f].sort())), true);

  // 답하면서 여럿을 한 번에 바꿔도 같다.
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "정리해 주세요",
    changes: [
      { action: "linkRecord", input: { recordId: r4, requestId: a, role: "progress" } },
      { action: "moveRecord", input: { linkId: r3OnTask, toRequestId: b } },
      { action: "unlinkRecord", input: { linkId: chosen } },
    ],
  });
  const last = reconcile("답하면서 연결하고 옮기고 끊음");
  // 표시가 하나도 없는 상태와 대조한 것이 아니다.
  assert.equal(last.severed.length > 3, true);
  assert.equal(last.splits.length > 0, true);
  assert.deepEqual(taskIds(ledger, a).includes(stay), true);
});

test("S6: 비서는 사용자가 나눈 요청과 사용자가 합친 요청에서 어떤 기록의 마지막 남은 연결을 끊을 수 없다. 다른 요청에 먼저 연결한 뒤 끊어 옮기는 길이 막힌다", (t) => {
  const cases: readonly ["split" | "merged", LedgerErrorCode][] = [
    ["split", "user_split_protected"],
    ["merged", "user_merged_protected"],
  ];
  for (const [protection, code] of cases) {
    const { ledger, a, request, task, record } = setup(t);
    const slack = record("VOC-1");
    const jira = record("VOC-2");
    const only = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
    const one = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "intake" });
    const two = ledger.linkRecord(triage, { recordId: jira, requestId: a, role: "progress" });
    // 사용자가 A를 나눴거나 A에 다른 요청을 합쳤다. 옮겨 낼 곳은 나눈 상대이거나 관계없는 요청이다.
    let to: string;
    if (protection === "split") {
      task(a, "원인 조사");
      to = ledger.splitRequest(user, {
        requestId: a,
        taskIds: [task(a, "고객에게 회신")],
        stated: { title: "고객 회신" },
      }).id;
    } else {
      ledger.mergeRequests(user, { fromRequestId: request("환불 지연 문의"), intoRequestId: a });
      to = request("정산 오류 확인");
    }
    // 바로 옮겨 내는 것은 거부된다.
    assert.throws(
      () => ledger.moveRecord(triage, { linkId: only.id, toRequestId: to }),
      rejectsWith(code),
      protection,
    );
    // 같은 기록을 다른 요청에 더 연결하는 것은 막지 않는다.
    ledger.linkRecord(triage, { recordId: slack, requestId: to, role: "intake" });
    const before = ledger.changesSince(0).length;

    // 그런 뒤 원래 요청의 마지막 연결을 끊으면 기록이 옮겨 간 것과 같다. 옮겨 내기와 같은 오류로 거부된다.
    assert.throws(
      () => ledger.unlinkRecord(triage, { linkId: only.id }),
      rejectsWith(code),
      protection,
    );
    assert.equal(ledger.changesSince(0).length, before, protection);
    assert.deepEqual(
      ledger.getRequest(a).links.map((link) => link.id),
      [only.id, one.id, two.id],
      protection,
    );

    // 그 기록의 다른 연결이 그 요청에 남으면 끊을 수 있다. 차례로 끊어 마지막 것까지 없애려 하면 마지막에서 거부된다.
    ledger.unlinkRecord(triage, { linkId: one.id });
    assert.throws(
      () => ledger.unlinkRecord(verifier, { linkId: two.id }),
      rejectsWith(code),
      protection,
    );
    assert.deepEqual(
      ledger.getRequest(a).links.map((link) => link.id),
      [only.id, two.id],
      protection,
    );
    // 같은 요청 안에서 다른 작업으로 옮기는 것은 연결을 없애는 것이 아니다.
    const stay = task(a, "재발 방지안 정리");
    ledger.moveRecord(triage, { linkId: two.id, toRequestId: a, toTaskId: stay });

    // 사용자는 끊을 수 있다. 직접 끊어도, 답하면서 끊어도 그렇다.
    ledger.unlinkRecord(user, { linkId: only.id });
    const item = ledger.raiseOpenItem(triage, {
      requestId: a,
      kind: "question",
      content: "이 티켓은 이 요청의 것이 아닌 것 같습니다. 빼도 될까요?",
    });
    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "빼 주세요",
      changes: [{ action: "unlinkRecord", input: { linkId: two.id } }],
    });
    assert.deepEqual(ledger.getRequest(a).links, [], protection);
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, [slack, jira], protection);
  }
});

test("S6: 마지막 남은 연결은 요청의 연결과 작업의 연결을 통틀어 센다. 작업에 붙은 연결이 남아 있으면 요청의 연결을 끊을 수 있고, 작업에 붙은 마지막 연결은 끊을 수 없다", (t) => {
  const cases: readonly ["split" | "merged", LedgerErrorCode][] = [
    ["split", "user_split_protected"],
    ["merged", "user_merged_protected"],
  ];
  for (const [protection, code] of cases) {
    // 요청의 연결을 먼저 끊고 작업의 연결을 끊는 순서와, 그 반대 순서.
    for (const requestLinkFirst of [true, false]) {
      const what = `${protection}, ${requestLinkFirst ? "요청의 연결부터" : "작업의 연결부터"}`;
      const { ledger, a, request, task, record } = setup(t);
      const slack = record("VOC-1");
      const stay = task(a, "원인 조사");
      // 같은 기록을 요청과 작업에 하나씩 연결한다. 역할도 같다.
      const onRequest = ledger.linkRecord(triage, {
        recordId: slack,
        requestId: a,
        role: "progress",
      });
      const onTask = ledger.linkRecord(triage, {
        recordId: slack,
        requestId: a,
        taskId: stay,
        role: "progress",
      });
      let other: string;
      if (protection === "split") {
        other = ledger.splitRequest(user, {
          requestId: a,
          taskIds: [task(a, "고객에게 회신")],
          stated: { title: "고객 회신" },
        }).id;
      } else {
        ledger.mergeRequests(user, { fromRequestId: request("환불 지연 문의"), intoRequestId: a });
        other = request("정산 오류 확인");
      }
      // 다른 요청에 같은 기록을 먼저 연결해 둔다. 여기서 마지막 연결까지 끊기면 기록이 그 요청으로 옮겨 간 것이 된다.
      ledger.linkRecord(triage, { recordId: slack, requestId: other, role: "progress" });
      const [first, last] = requestLinkFirst ? [onRequest, onTask] : [onTask, onRequest];

      // 그 기록의 다른 연결이 그 요청에 남아 있으면 끊을 수 있다. 남은 연결이 작업에 붙은 것이어도 그렇다.
      ledger.unlinkRecord(triage, { linkId: first.id });
      assert.deepEqual(
        ledger.getRequest(a).links.map((link) => [link.id, link.taskId]),
        [[last.id, requestLinkFirst ? stay : null]],
        what,
      );
      const before = ledger.changesSince(0).length;

      // 남은 하나는 마지막 연결이다. 작업에 붙은 연결이어도 끊을 수 없다.
      assert.throws(
        () => ledger.unlinkRecord(triage, { linkId: last.id }),
        rejectsWith(code),
        what,
      );
      assert.throws(
        () => ledger.unlinkRecord(verifier, { linkId: last.id }),
        rejectsWith(code),
        what,
      );

      // 거부된 뒤 그 연결은 그대로이고 변경 이력이 늘지 않았다. 기록은 두 요청 모두에 남아 있다.
      assert.equal(ledger.changesSince(0).length, before, what);
      assert.deepEqual(
        ledger.getRequest(a).links.map((link) => [link.id, link.recordId, link.taskId, link.role]),
        [[last.id, slack, requestLinkFirst ? stay : null, "progress"]],
        what,
      );
      assert.deepEqual(
        ledger.getRequest(other).links.map((link) => link.recordId),
        [slack],
        what,
      );
      // 비서가 끊은 것이어서 끊었다는 표시는 없다.
      assert.deepEqual(ledger.getRequest(a).severedRecordIds, [], what);
    }
  }
});

test("S6: 사용자가 나누지도 합치지도 않은 요청에서는 비서가 자기가 만든 마지막 연결을 끊을 수 있고, 답하면서 연결 둘을 차례로 끊어 마지막 것까지 없애는 것은 사용자의 쓰기여서 받는다", (t) => {
  const { ledger, a, task, record } = setup(t);
  const slack = record("VOC-1");
  const wrong = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  // 보호된 요청이 아니면 비서가 잘못 붙인 연결을 스스로 정리할 수 있다.
  ledger.unlinkRecord(triage, { linkId: wrong.id });
  assert.deepEqual(ledger.getRequest(a).links, []);

  // 사용자가 나눈 요청에서, 한 기록의 연결 둘을 한 답에서 모두 끊는다.
  const one = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" });
  const two = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" });
  task(a, "원인 조사");
  ledger.splitRequest(user, {
    requestId: a,
    taskIds: [task(a, "고객에게 회신")],
    stated: { title: "고객 회신" },
  });
  const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
  ledger.resolveOpenItem(user, {
    openItemId: item.id,
    answer: "둘 다 빼 주세요",
    changes: [
      { action: "unlinkRecord", input: { linkId: one.id } },
      { action: "unlinkRecord", input: { linkId: two.id } },
    ],
  });
  assert.deepEqual(ledger.getRequest(a).links, []);
  assert.deepEqual(ledger.getRequest(a).severedRecordIds, [slack]);
});

test("S23: 한 답에서 같은 기록의 끊었다는 표시가 여러 번 바뀌면 쓰기 전과 뒤를 비교해 실제로 달라진 것만 한 번 남는다. 변경 이력을 순번대로 적용하면 지금의 표시가 나온다", (t) => {
  type Step =
    | readonly ["unlink", "intake" | "progress"]
    | readonly ["link", "delivery" | "completion_evidence"]
    | readonly ["move", "intake"];
  const cases: readonly {
    what: string;
    /** 답하기 전에 그 기록의 끊었다는 표시가 걸려 있는지. */
    markedBefore: boolean;
    steps: readonly Step[];
    markedAfter: boolean;
    /** 표시의 변화가 적히는 요청의 건. 그 쌍을 마지막으로 바꾼 쓰기의 건이다. */
    recordedIn: [string, "severedAdded" | "severedRemoved"] | null;
  }[] = [
    {
      what: "생겼다 사라졌다 생김",
      markedBefore: false,
      steps: [
        ["unlink", "intake"],
        ["link", "delivery"],
        ["unlink", "progress"],
      ],
      markedAfter: true,
      recordedIn: ["unlinkRecord", "severedAdded"],
    },
    {
      what: "사라졌다 생겼다 사라짐",
      markedBefore: true,
      steps: [
        ["link", "delivery"],
        ["unlink", "progress"],
        ["link", "completion_evidence"],
      ],
      markedAfter: false,
      recordedIn: ["linkRecord", "severedRemoved"],
    },
    {
      what: "생겼다 사라짐",
      markedBefore: false,
      steps: [
        ["unlink", "intake"],
        ["link", "delivery"],
      ],
      markedAfter: false,
      recordedIn: null,
    },
    {
      what: "사라졌다 생김",
      markedBefore: true,
      steps: [
        ["link", "delivery"],
        ["unlink", "progress"],
      ],
      markedAfter: true,
      recordedIn: null,
    },
    {
      // 쓰기 이름이 셋인 답. 옮겨 내서 생기고, 다시 연결해 사라지고, 끊어서 다시 생긴다.
      what: "옮겨 내서 생겼다 연결해 사라졌다 끊어서 생김",
      markedBefore: false,
      steps: [
        ["move", "intake"],
        ["link", "delivery"],
        ["unlink", "progress"],
      ],
      markedAfter: true,
      recordedIn: ["unlinkRecord", "severedAdded"],
    },
    {
      what: "연결해 사라졌다 끊어서 생겼다 옮겨 내서 그대로",
      markedBefore: true,
      steps: [
        ["link", "delivery"],
        ["unlink", "progress"],
        ["move", "intake"],
      ],
      markedAfter: true,
      recordedIn: null,
    },
  ];
  for (const { what, markedBefore, steps, markedAfter, recordedIn } of cases) {
    const { ledger, a, request, record } = setup(t);
    const b = request("정산 오류 확인");
    const slack = record("VOC-1");
    const links = {
      intake: ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "intake" }).id,
      progress: ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "progress" }).id,
    };
    if (markedBefore) {
      const cut = ledger.linkRecord(triage, { recordId: slack, requestId: a, role: "delivery" });
      ledger.unlinkRecord(user, { linkId: cut.id });
    }
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, markedBefore ? [slack] : [], what);
    const item = ledger.raiseOpenItem(triage, { requestId: a, kind: "question", content: "확인" });
    const before = ledger.changesSince(0).length;

    ledger.resolveOpenItem(user, {
      openItemId: item.id,
      answer: "그렇게 해 주세요",
      changes: steps.map(([kind, role], index) => {
        const reason = `${index + 1}번째`;
        if (kind === "unlink") {
          return { action: "unlinkRecord", input: { linkId: links[role], reason } };
        }
        if (kind === "move") {
          return { action: "moveRecord", input: { linkId: links[role], toRequestId: b, reason } };
        }
        return { action: "linkRecord", input: { recordId: slack, requestId: a, role, reason } };
      }) as never,
    });

    // 테이블의 지금 상태.
    assert.deepEqual(ledger.getRequest(a).severedRecordIds, markedAfter ? [slack] : [], what);
    // 변경 이력을 처음부터 순번대로 적용한 결과가 테이블의 상태와 같다.
    assert.deepEqual(replayMarkers(ledger.changesSince(0)), actualMarkers(ledger, [a, b]), what);
    // 그 쌍은 A의 건들 가운데 많아야 한 곳에, 한 번만 적힌다.
    const recorded = ledger
      .changesSince(before)
      .filter((change) => change.target.kind === "request" && change.target.id === a)
      .flatMap((change) => {
        const after = change.after as Record<string, unknown>;
        return (["severedAdded", "severedRemoved"] as const)
          .filter((key) => after[key] !== undefined)
          .map((key) => [change.action, key, after[key]]);
      });
    assert.deepEqual(recorded, recordedIn === null ? [] : [[...recordedIn, [slack]]], what);
    // 표시가 결국 달라지지 않았어도, 그때마다 표시를 바꾼 쓰기의 대상과 사유는 요청의 건에 남는다.
    const reasons = ledger
      .changesSince(before)
      .filter((change) => change.target.kind === "request" && change.target.id === a)
      .flatMap((change) =>
        Object.values(change.after as Record<string, unknown>).flatMap((value) =>
          Array.isArray(value)
            ? value.flatMap((entry) =>
                typeof entry === "object" && entry !== null && "reason" in entry
                  ? [String(entry.reason)]
                  : [],
              )
            : [],
        ),
      )
      .sort();
    assert.deepEqual(
      reasons,
      steps.map((_, index) => `${index + 1}번째`),
      what,
    );
  }
});

// 작업 30(묶음을 바꿀 때의 맡긴 범위). 옮기기와 나누기에서 확인 내용과 방향 변경. S40, S43, S47.

test("S40, S43, S47: 배정과 지시와 보고와 확인 내용과 방향 변경이 있는 작업 하나만 다른 요청으로 옮기거나 나누면, 그것들이 작업을 따라가고 그 변경 이력이 옮겨 간 요청의 조회에 나온다", (t) => {
  for (const how of ["moveTask", "splitRequest"] as const) {
    const { ledger, clock } = openTestLedger(t);
    const { id: from } = ledger.createRequest(triage, { decided: { title: "원래 요청" } });
    const { id: to } = ledger.createRequest(triage, { decided: { title: "받는 요청" } });
    const { id: taskId } = ledger.addTask(triage, { requestId: from, work: "결제 내역 수정" });
    ledger.addTask(triage, { requestId: from, work: "남는 작업" });
    ledger.setDelegation(user, { requestId: from, content: "전체", whole: true });
    const { id: assignmentId, instructionId } = ledger.assignTask(
      coordination,
      assignmentFor(ledger, from, taskId),
    );
    ledger.addReport(coordination, {
      id: "report-result",
      assignmentId,
      kind: "result",
      content: "끝냈다",
      artifacts: [{ title: "수정 내역", content: "건 1~3" }],
    });
    // 시계가 뒤로 간 뒤에 남긴 확인 내용과 방향 변경이다.
    clock.set("08:00");
    const { id: checkId } = ledger.recordCheck(verifier, {
      taskId,
      verdict: "unmet",
      evidence: [revisionMaker(ledger)("07:50")],
    });
    const { id: toTask } = ledger.addDirection(user, {
      requestId: from,
      taskId,
      content: "이름을 가린다",
    });
    const { id: toRequest } = ledger.addDirection(user, {
      requestId: from,
      content: "요청에 준 것",
    });
    const fromSeqBefore = ledger.getRequest(from).tasksSeq;
    let target = to;
    if (how === "moveTask") {
      ledger.moveTask(user, { taskId, toRequestId: to });
    } else {
      target = ledger.splitRequest(user, {
        requestId: from,
        taskIds: [taskId],
        decided: { title: "나눈 요청" },
      }).id;
    }
    const seq = lastWriteSeq(ledger);
    const view = ledger.getRequest(target);
    assert.deepEqual(
      view.directions.map((direction) => [direction.id, direction.requestId, direction.taskId]),
      [[toTask, target, taskId]],
      how,
    );
    assert.deepEqual(
      ledger.getRequest(from).directions.map((direction) => direction.id),
      [toRequest],
      how,
    );
    assert.deepEqual(
      view.checks.map((check) => check.id),
      [checkId],
      how,
    );
    // 옮겨 오기 전에 쌓인 배정, 지시, 보고, 확인 내용, 방향 변경의 이력이 옮겨 간 요청에 나온다.
    const kinds = new Set(
      view.changes
        .filter((change) => change.writeSeq < seq)
        .map((change) => `${change.target.kind}:${change.target.id}`),
    );
    for (const key of [
      `assignment:${assignmentId}`,
      `instruction:${instructionId}`,
      "report:report-result",
      `check:${checkId}`,
      `direction:${toTask}`,
    ]) {
      assert.ok(kinds.has(key), `${how}: ${key}`);
    }
    assert.equal(kinds.has(`direction:${toRequest}`), false, how);
    // 두 요청의 건에 함께 옮긴 확인 내용과 방향 변경이 적힌다.
    const sides = ledger
      .changesSince(0)
      .filter((change) => change.writeSeq === seq && change.target.kind === "request");
    for (const side of sides) {
      const moved = (side.after as { moved?: Record<string, unknown> }).moved;
      assert.deepEqual(
        [moved?.checks, moved?.directions],
        [[checkId], [toTask]],
        `${how}: ${side.target.id}`,
      );
    }
    assert.ok(sides.length >= 2, how);
    // 두 요청의 작업이 바뀐 순번이 이 쓰기가 된다.
    assert.deepEqual([ledger.getRequest(from).tasksSeq, view.tasksSeq], [seq, seq], how);
    assert.ok(fromSeqBefore < seq, how);
    // 작업에 준 방향 변경은 그 배정에 그대로 전달할 것이다.
    assert.deepEqual(
      view.assignments[0]?.deliverables.directions.map((one) => one.directionId),
      [toTask, toRequest],
      how,
    );
  }
});

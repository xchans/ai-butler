// 작업 21(맡긴 범위와 맡긴 작업)의 완료 조건을 확인한다.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { type Ledger, type LedgerErrorCode, openLedger, type Party } from "./index.ts";
import {
  assignmentFor,
  coordination,
  copyToOldSchema,
  csTeam,
  jiwon,
  lastWriteSeq,
  makeTempDir,
  me,
  minsu,
  openFileLedger,
  openTestLedger,
  rejectsWith,
  revisionMaker,
  triage,
  user,
} from "./test-support.ts";

/** 이름 표기만 다른 같은 사람. */
const jiwonRenamed: Party = {
  kind: "person",
  name: "지원",
  source: "slack",
  externalId: "U0000001",
};

/** 요청 하나와 작업 몇 개. 작업은 담당이 민수, 끝난 것, 취소한 것, 담당이 사용자인 것, 대기인 것이다. */
function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구", promise: { work: "중복 청구를 바로잡는다" } },
  });
  const open = ledger.addTask(triage, { requestId, work: "원인 조사", assignee: minsu });
  const done = ledger.addTask(triage, { requestId, work: "결제 내역 추출" });
  ledger.completeTask(user, { taskId: done.id });
  const cancelled = ledger.addTask(triage, { requestId, work: "환불 문의" });
  ledger.cancelTask(user, { taskId: cancelled.id });
  const mine = ledger.addTask(triage, { requestId, work: "요청자에게 회신", assignee: me });
  const waiting = ledger.addTask(triage, {
    requestId,
    work: "데이터 변경",
    status: "waiting",
    waitingFor: { party: csTeam, what: "변경 대상 목록" },
  });
  return { ledger, clock, requestId, open, done, cancelled, mine, waiting };
}

function taskOf(ledger: Ledger, requestId: string, taskId: string) {
  const task = ledger.getRequest(requestId).tasks.find((candidate) => candidate.id === taskId);
  assert.ok(task, `작업 ${taskId}가 조회되지 않는다`);
  return task;
}

function delegatedIds(ledger: Ledger, requestId: string): string[] {
  return ledger
    .getRequest(requestId)
    .tasks.filter((task) => task.delegationId !== null)
    .map((task) => task.id);
}

test("S34: 맡긴 범위는 사용자만 정하고 바꾸고 거둔다. 비서가 쓰려 하면 거부된다", (t) => {
  const { ledger, requestId, open } = setup(t);
  const before = ledger.changesSince(0).length;
  for (const actor of [coordination, triage]) {
    assert.throws(
      () => ledger.setDelegation(actor, { requestId, content: "결제 수정까지", whole: true }),
      rejectsWith("requires_user"),
    );
  }
  assert.equal(ledger.changesSince(0).length, before);

  const { id } = ledger.setDelegation(user, {
    requestId,
    content: "결제 수정까지",
    whole: false,
    taskIds: [open.id],
  });
  // 쓰기마다 사용자는 받아들여지고 비서는 거부된다.
  const writes: [string, (actor: typeof user) => unknown][] = [
    [
      "setDelegation(바꾸기)",
      (actor) => ledger.setDelegation(actor, { delegationId: id, content: "환불까지" }),
    ],
    ["clearDelegation", (actor) => ledger.clearDelegation(actor, { delegationId: id })],
  ];
  for (const [name, attempt] of writes) {
    assert.throws(() => attempt(coordination), rejectsWith("requires_user"), name);
  }
  for (const [name, attempt] of writes) {
    assert.doesNotThrow(() => attempt(user), name);
  }
  const delegation = ledger.getRequest(requestId).delegations[0];
  assert.deepEqual(
    [delegation?.id, delegation?.content, delegation?.cleared],
    [id, "환불까지", true],
  );
});

test("S34: 요청 전체를 맡기면 그때 끝나지 않았고 담당이 사용자가 아닌 작업만 맡긴 작업이 된다", (t) => {
  const { ledger, requestId, open, waiting } = setup(t);
  const { id } = ledger.setDelegation(user, { requestId, content: "결제 수정까지", whole: true });
  // 끝난 작업, 취소한 작업, 담당이 사용자인 작업은 맡긴 작업이 아니다.
  assert.deepEqual(delegatedIds(ledger, requestId), [open.id, waiting.id]);
  assert.equal(taskOf(ledger, requestId, open.id).delegationId, id);
  const view = ledger.getRequest(requestId);
  assert.deepEqual(view.delegation, view.delegations[0]);
  assert.deepEqual(
    [view.delegation?.id, view.delegation?.whole, view.delegation?.content],
    [id, true, "결제 수정까지"],
  );
  // 맡긴 범위와 맡긴 작업이 된 것이 변경 이력에 남는다.
  const written = view.changes.filter((change) => change.action === "setDelegation");
  assert.deepEqual(
    written.map((change) => [change.target.kind, change.target.id]),
    [
      ["delegation", id],
      ["task", open.id],
      ["task", waiting.id],
    ],
  );
  assert.deepEqual(written[1]?.after, { delegationId: id });
  // 목록에 맡긴 작업이 있는지 나온다.
  assert.equal(ledger.listRequests()[0]?.hasDelegatedTasks, true);
});

test("S34: 요청 전체를 맡긴 요청에서만 비서가 맡긴 범위 안이라고 밝혀 작업을 더할 수 있고, 담당이 사용자인 작업은 그렇게 더할 수 없다", (t) => {
  const { ledger, requestId, open } = setup(t);
  const other = ledger.createRequest(triage, { decided: { title: "고른 작업만 맡긴 요청" } });
  const picked = ledger.addTask(triage, { requestId: other.id, work: "원인 조사" });
  ledger.setDelegation(user, {
    requestId: other.id,
    content: "조사까지",
    whole: false,
    taskIds: [picked.id],
  });
  const plain = ledger.createRequest(triage, { decided: { title: "맡기지 않은 요청" } });
  const { id: wholeId } = ledger.setDelegation(user, {
    requestId,
    content: "결제 수정까지",
    whole: true,
  });

  const cases: [string, Parameters<Ledger["addTask"]>, LedgerErrorCode | null][] = [
    // [경우, 호출, 거부 코드(없으면 받아들여짐)]
    [
      "맡기지 않은 요청",
      [coordination, { requestId: plain.id, work: "새 작업", delegated: true }],
      "delegation_not_whole",
    ],
    [
      "고른 작업만 맡긴 요청",
      [coordination, { requestId: other.id, work: "새 작업", delegated: true }],
      "delegation_not_whole",
    ],
    [
      "담당이 사용자인 작업",
      [coordination, { requestId, work: "새 작업", assignee: me, delegated: true }],
      "delegated_task_user_assigned",
    ],
    [
      "사용자의 쓰기",
      [user, { requestId, work: "새 작업", delegated: true }],
      "requires_assistant",
    ],
    [
      "요청 전체를 맡긴 요청",
      [coordination, { requestId, work: "맡긴 범위 안의 작업", delegated: true }],
      null,
    ],
  ];
  for (const [label, args, code] of cases) {
    if (code === null) {
      const { id } = ledger.addTask(...args);
      assert.equal(taskOf(ledger, requestId, id).delegationId, wholeId, label);
    } else {
      assert.throws(() => ledger.addTask(...args), rejectsWith(code), label);
    }
  }
  // 밝히지 않고 더한 작업은 요청 전체를 맡긴 요청에서도 맡긴 작업이 아니다.
  const unstated = ledger.addTask(coordination, { requestId, work: "요청자가 새로 요구한 일" });
  assert.equal(taskOf(ledger, requestId, unstated.id).delegationId, null);
  assert.equal(taskOf(ledger, requestId, open.id).delegationId, wholeId);
  // 거둔 뒤에는 맡긴 범위 안이라고 밝혀 더할 수 없다.
  ledger.clearDelegation(user, { delegationId: wholeId });
  assert.throws(
    () => ledger.addTask(coordination, { requestId, work: "새 작업", delegated: true }),
    rejectsWith("delegation_not_whole"),
  );
});

test("S35: 사용자가 담당을 바로잡으면 맡긴 작업에서 빠진다. 같은 담당을 다시 적어도 그렇다", (t) => {
  const { ledger, requestId, open, waiting } = setup(t);
  ledger.setDelegation(user, { requestId, content: "결제 수정까지", whole: true });
  ledger.updateTask(user, { taskId: open.id, assignee: minsu });
  ledger.updateTask(user, { taskId: waiting.id, assignee: csTeam });
  assert.deepEqual(delegatedIds(ledger, requestId), []);
  // 비서가 담당을 바꾸는 것으로는 빠지지 않는다.
  const added = ledger.addTask(coordination, { requestId, work: "새 작업", delegated: true });
  ledger.updateTask(coordination, { taskId: added.id, assignee: csTeam });
  assert.deepEqual(delegatedIds(ledger, requestId), [added.id]);
  // 사용자가 상태만 바로잡는 것으로는 빠지지 않는다.
  ledger.updateTask(user, { taskId: added.id, status: "in_progress" });
  assert.deepEqual(delegatedIds(ledger, requestId), [added.id]);
});

test("S35: 맡기기 전에 바로잡은 담당과 대기 대상, 할 일·진행 중·대기 사이의 상태는 맡긴 뒤 비서가 근거 없이 바꿀 수 있고, 맡긴 뒤에 바로잡은 값은 다시 지켜진다", (t) => {
  // [값, 바로잡는 쓰기, 비서가 바꾸는 쓰기]
  const facts: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["담당", { assignee: csTeam }, { assignee: minsu }],
    ["상태", { status: "todo" }, { status: "in_progress" }],
    [
      "대기 대상",
      { status: "waiting", waitingFor: { party: csTeam, what: "목록" } },
      { waitingFor: { party: minsu, what: "다른 목록" } },
    ],
  ];
  for (const [label, correction, change] of facts) {
    const { ledger, requestId } = setupBare(t);
    const { id: taskId } = ledger.addTask(triage, { requestId, work: "원인 조사" });
    ledger.updateTask(user, { taskId, ...correction });
    // 맡기기 전에는 비서가 근거 없이 바꿀 수 없다.
    assert.throws(
      () => ledger.updateTask(coordination, { taskId, ...change }),
      rejectsWith("user_corrected_protected"),
      label,
    );
    ledger.setDelegation(user, {
      requestId,
      content: "맡긴 범위",
      whole: false,
      taskIds: [taskId],
    });
    // 맡긴 뒤에는 근거 없이 바뀐다. 바로잡은 시각은 그대로 남는다.
    ledger.updateTask(coordination, { taskId, ...change });
    const changed = taskOf(ledger, requestId, taskId);
    assert.deepEqual(
      [changed.status, changed.assignee, changed.waitingFor],
      label === "담당"
        ? ["todo", minsu, null]
        : label === "상태"
          ? ["in_progress", null, null]
          : ["waiting", null, { party: minsu, what: "다른 목록" }],
      label,
    );
    // 맡긴 뒤에 다시 바로잡은 값은 다시 지켜진다. 담당은 바로잡으면 맡긴 작업에서 빠지므로 상태와 대기 대상을 본다.
    if (label !== "담당") {
      ledger.updateTask(user, { taskId, ...correction });
      assert.throws(
        () => ledger.updateTask(coordination, { taskId, ...change }),
        rejectsWith("user_corrected_protected"),
        label,
      );
    }
  }
});

/** 작업이 없는 요청 하나. */
function setupBare(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, { decided: { title: "맡길 요청" } });
  return { ledger, clock, requestId };
}

test("S35: 맡기기 전인지 뒤인지는 시각이 같아도 쓰기 순번으로 가린다", (t) => {
  const { ledger, requestId } = setupBare(t);
  // 시계가 움직이지 않아 모든 쓰기가 같은 시각이다.
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "원인 조사" });
  ledger.updateTask(user, { taskId, status: "waiting", waitingFor: { party: csTeam } });
  ledger.setDelegation(user, { requestId, content: "맡긴 범위", whole: true });
  ledger.updateTask(coordination, { taskId, status: "in_progress" });
  assert.equal(taskOf(ledger, requestId, taskId).status, "in_progress");
  // 같은 시각이어도 맡긴 뒤의 쓰기로 바로잡은 상태는 지켜진다.
  ledger.updateTask(user, { taskId, status: "todo" });
  assert.throws(
    () => ledger.updateTask(coordination, { taskId, status: "in_progress" }),
    rejectsWith("user_corrected_protected", ["status"]),
  );
});

test("S35: 완료와 취소의 조건은 맡겨도 그대로다. 사용자가 상태를 바로잡은 작업을 비서가 그 뒤의 근거 없이 취소하거나 완료하면 거부된다", (t) => {
  const { ledger, clock, requestId } = setupBare(t);
  const revision = revisionMaker(ledger);
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "원인 조사" });
  clock.set("10:00");
  ledger.updateTask(user, { taskId, status: "in_progress" });
  ledger.setDelegation(user, { requestId, content: "맡긴 범위", whole: true });
  // 상태를 할 일과 진행 중, 대기 사이에서 옮기는 것은 근거 없이 된다.
  ledger.updateTask(coordination, { taskId, status: "todo" });
  assert.throws(
    () => ledger.cancelTask(coordination, { taskId, reason: "필요 없어짐" }),
    rejectsWith("user_corrected_protected", ["status"]),
  );
  assert.throws(
    () => ledger.completeTask(coordination, { taskId, evidence: [revision("09:30")] }),
    rejectsWith("evidence_too_early"),
  );
  ledger.cancelTask(coordination, {
    taskId,
    reason: "필요 없어짐",
    evidence: [revision("10:30")],
  });
  assert.equal(taskOf(ledger, requestId, taskId).status, "cancelled");
});

test("setDelegation의 인자 규칙: 새로 정할 때와 바꿀 때, 고른 작업의 범위", (t) => {
  const { ledger, requestId, open, waiting } = setup(t);
  const elsewhere = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  const outside = ledger.addTask(triage, { requestId: elsewhere.id, work: "다른 요청의 작업" });
  const merged = ledger.createRequest(triage, { decided: { title: "합쳐진 요청" } });
  ledger.mergeRequests(user, { fromRequestId: merged.id, intoRequestId: elsewhere.id });

  const cases: [string, Parameters<Ledger["setDelegation"]>[1], LedgerErrorCode][] = [
    [
      "요청 전체에 작업을 고름",
      { requestId, content: "범위", whole: true, taskIds: [open.id] },
      "invalid_argument",
    ],
    [
      "고른 작업만인데 작업이 없음",
      { requestId, content: "범위", whole: false },
      "invalid_argument",
    ],
    ["전체인지 적지 않음", { requestId, content: "범위" }, "invalid_argument"],
    ["내용이 빔", { requestId, content: " ", whole: true }, "invalid_argument"],
    [
      "다른 요청의 작업을 고름",
      { requestId, content: "범위", whole: false, taskIds: [outside.id] },
      "task_not_selectable",
    ],
    [
      "없는 작업을 고름",
      { requestId, content: "범위", whole: false, taskIds: ["task-none"] },
      "task_not_found",
    ],
    [
      "요청과 맡긴 범위를 함께 적음",
      { requestId, delegationId: "d", content: "범위" },
      "invalid_argument",
    ],
    [
      "없는 맡긴 범위",
      { delegationId: "delegation-none", content: "범위" },
      "delegation_not_found",
    ],
    ["합쳐진 요청", { requestId: merged.id, content: "범위", whole: true }, "request_merged"],
  ];
  for (const [label, input, code] of cases) {
    assert.throws(() => ledger.setDelegation(user, input), rejectsWith(code), label);
  }
  const { id } = ledger.setDelegation(user, {
    requestId,
    content: "범위",
    whole: false,
    taskIds: [open.id],
  });
  const afterCreate: [string, Parameters<Ledger["setDelegation"]>[1], LedgerErrorCode][] = [
    [
      "유효한 맡긴 범위가 이미 있음",
      { requestId, content: "범위", whole: true },
      "delegation_exists",
    ],
    [
      "고른 작업만을 전체로 바꾸며 작업을 고름",
      { delegationId: id, whole: true, taskIds: [open.id] },
      "invalid_argument",
    ],
  ];
  for (const [label, input, code] of afterCreate) {
    assert.throws(() => ledger.setDelegation(user, input), rejectsWith(code), label);
  }
  ledger.setDelegation(user, { delegationId: id, whole: true });
  assert.throws(
    () => ledger.setDelegation(user, { delegationId: id, whole: false }),
    rejectsWith("invalid_argument"),
    "전체를 고른 작업만으로 바꾸며 작업을 적지 않음",
  );
  assert.throws(
    () => ledger.setDelegation(user, { delegationId: id, taskIds: [open.id] }),
    rejectsWith("invalid_argument"),
    "전체를 맡긴 범위에 작업을 고름",
  );
  ledger.clearDelegation(user, { delegationId: id });
  assert.throws(
    () => ledger.setDelegation(user, { delegationId: id, content: "다시" }),
    rejectsWith("delegation_cleared"),
  );
  assert.throws(
    () => ledger.clearDelegation(user, { delegationId: id }),
    rejectsWith("delegation_cleared"),
  );
  // 거둔 뒤에는 새로 정할 수 있다.
  const again = ledger.setDelegation(user, {
    requestId,
    content: "다시 맡김",
    whole: false,
    taskIds: [waiting.id],
  });
  assert.notEqual(again.id, id);
  assert.deepEqual(delegatedIds(ledger, requestId), [waiting.id]);
});

test("S47: 맡긴 범위의 내용을 바꾸면 내용이 바뀐 순번이 바뀌고, 고른 작업이나 전체인지만 바꾸면 그대로다", (t) => {
  const { ledger, requestId, open, waiting, mine, done } = setup(t);
  const { id } = ledger.setDelegation(user, {
    requestId,
    content: "조사까지",
    whole: false,
    taskIds: [open.id],
  });
  const created = lastWriteSeq(ledger);
  const contentSeq = () => ledger.getRequest(requestId).delegation?.contentSeq;
  const delegationSeq = () => ledger.getRequest(requestId).delegationSeq;
  assert.deepEqual([contentSeq(), delegationSeq()], [created, created]);

  // 고른 작업만 바꾼다. 담당이 사용자인 작업과 끝난 작업도 사용자가 고르면 맡긴 작업이 된다.
  ledger.setDelegation(user, { delegationId: id, taskIds: [waiting.id, mine.id, done.id] });
  const picked = lastWriteSeq(ledger);
  assert.deepEqual([contentSeq(), delegationSeq()], [created, picked]);
  assert.deepEqual(delegatedIds(ledger, requestId), [done.id, mine.id, waiting.id]);

  // 내용을 바꾼다.
  ledger.setDelegation(user, { delegationId: id, content: "수정까지" });
  const rewritten = lastWriteSeq(ledger);
  assert.deepEqual([contentSeq(), delegationSeq()], [rewritten, rewritten]);

  // 같은 내용을 다시 적으면 아무것도 바뀌지 않아 변경 이력도 남지 않는다.
  const count = ledger.changesSince(0).length;
  ledger.setDelegation(user, { delegationId: id, content: "수정까지" });
  assert.equal(ledger.changesSince(0).length, count);

  // 전체로 바꾼다. 따르던 작업은 그대로 따르고, 어느 범위도 따르지 않는 끝나지 않은 작업이 더해진다.
  ledger.setDelegation(user, { delegationId: id, whole: true });
  const widened = lastWriteSeq(ledger);
  assert.deepEqual([contentSeq(), delegationSeq()], [rewritten, widened]);
  assert.deepEqual(delegatedIds(ledger, requestId), [open.id, done.id, mine.id, waiting.id]);

  // 고른 작업만으로 바꾼다. 고른 데서 빠진 작업은 맡긴 작업에서 빠진다.
  ledger.setDelegation(user, { delegationId: id, whole: false, taskIds: [open.id] });
  assert.deepEqual(delegatedIds(ledger, requestId), [open.id]);
  assert.equal(contentSeq(), rewritten);
  assert.equal(ledger.getRequest(requestId).delegation?.whole, false);
});

test("요청 전체를 맡길 때 다른 맡긴 범위를 따르며 옮겨 온 작업은 원래 범위를 따르고, 사용자가 직접 고르면 새 범위로 옮긴다", (t) => {
  const { ledger } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "A" } });
  const b = ledger.createRequest(triage, { decided: { title: "B" } });
  const moved = ledger.addTask(triage, { requestId: b.id, work: "B에서 맡긴 작업" });
  const { id: fromB } = ledger.setDelegation(user, {
    requestId: b.id,
    content: "B의 범위",
    whole: false,
    taskIds: [moved.id],
  });
  ledger.moveTask(user, { taskId: moved.id, toRequestId: a.id });
  // 옮겨도 원래 범위를 따르고, A의 맡긴 범위가 생기지 않는다.
  assert.equal(taskOf(ledger, a.id, moved.id).delegationId, fromB);
  assert.equal(ledger.getRequest(a.id).delegation, null);
  assert.deepEqual(
    ledger.getRequest(a.id).delegations.map((delegation) => delegation.id),
    [fromB],
  );

  const { id: wholeA } = ledger.setDelegation(user, {
    requestId: a.id,
    content: "A 전체",
    whole: true,
  });
  assert.equal(taskOf(ledger, a.id, moved.id).delegationId, fromB);

  // 고른 작업만 맡기는 쓰기에서 직접 고르면 새 범위로 옮기고, 두 범위의 요청 모두 맡긴 범위가 바뀐 순번이 바뀐다.
  ledger.setDelegation(user, { delegationId: wholeA, whole: false, taskIds: [moved.id] });
  const seq = lastWriteSeq(ledger);
  assert.equal(taskOf(ledger, a.id, moved.id).delegationId, wholeA);
  assert.deepEqual(
    [ledger.getRequest(a.id).delegationSeq, ledger.getRequest(b.id).delegationSeq],
    [seq, seq],
  );
});

test("S47: 거둔 맡긴 범위는 거뒀다는 표시와 함께 조회되고, 그 범위를 따르던 작업은 어느 요청에 있든 빠진다", (t) => {
  const { ledger, clock } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "A" } });
  const b = ledger.createRequest(triage, { decided: { title: "B" } });
  const stays = ledger.addTask(triage, { requestId: a.id, work: "남는 작업" });
  const leaves = ledger.addTask(triage, { requestId: a.id, work: "옮겨 갈 작업" });
  const { id } = ledger.setDelegation(user, { requestId: a.id, content: "A 전체", whole: true });
  ledger.moveTask(user, { taskId: leaves.id, toRequestId: b.id });
  const moved = lastWriteSeq(ledger);
  const basisSeqs = () => [
    ledger.getRequest(a.id).planBasisSeq,
    ledger.getRequest(b.id).planBasisSeq,
  ];
  assert.deepEqual(basisSeqs(), [moved, moved]);
  // 한 맡긴 범위를 따르는 작업이 다른 요청으로 옮겨 가 있으면 그 범위의 내용을 바꿀 때 두 요청이 모두 바뀐다.
  ledger.setDelegation(user, { delegationId: id, content: "A 전체, 수정까지" });
  const changed = lastWriteSeq(ledger);
  assert.deepEqual(
    [ledger.getRequest(a.id).delegationSeq, ledger.getRequest(b.id).delegationSeq],
    [changed, changed],
  );
  // 다음 작업 판단의 기준도 두 요청 모두 그 쓰기의 순번으로 바뀐다(1회차 리뷰에서 더한 단언).
  assert.deepEqual(basisSeqs(), [changed, changed]);
  clock.set("11:00");
  ledger.clearDelegation(user, { delegationId: id });
  const cleared = lastWriteSeq(ledger);
  assert.equal(taskOf(ledger, a.id, stays.id).delegationId, null);
  assert.equal(taskOf(ledger, b.id, leaves.id).delegationId, null);
  const view = ledger.getRequest(a.id);
  assert.equal(view.delegation, null);
  assert.deepEqual(
    view.delegations.map((delegation) => [
      delegation.id,
      delegation.cleared,
      delegation.clearedAt,
      delegation.clearedSeq,
    ]),
    [[id, true, "2026-03-02T11:00:00.000000Z", cleared]],
  );
  assert.deepEqual(
    [ledger.getRequest(a.id).delegationSeq, ledger.getRequest(b.id).delegationSeq],
    [cleared, cleared],
  );
});

test("S47: 요청 조회에 작업, 맡긴 범위, 약속한 결과가 바뀐 순번과 작업이 마지막으로 끝난 순번이 나오고, 완료를 되돌려도 남는다", (t) => {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "순번을 보는 요청", promise: { work: "중복 청구를 바로잡는다" } },
  });
  const created = lastWriteSeq(ledger);
  const view = () => ledger.getRequest(requestId);
  assert.deepEqual(
    [view().tasksSeq, view().delegationSeq, view().promiseSeq, view().promiseWorkSeq],
    [created, null, created, created],
  );

  const { id: taskId } = ledger.addTask(triage, { requestId, work: "원인 조사" });
  const added = lastWriteSeq(ledger);
  assert.equal(view().tasksSeq, added);
  ledger.completeTask(user, { taskId });
  const finished = lastWriteSeq(ledger);
  assert.deepEqual(
    [view().tasksSeq, taskOf(ledger, requestId, taskId).lastFinishedSeq],
    [finished, finished],
  );
  ledger.updateTask(user, { taskId, status: "in_progress" });
  const reverted = lastWriteSeq(ledger);
  // 되돌려도 마지막으로 끝난 순번이 남고, 요청의 작업이 바뀐 순번은 되돌린 쓰기다.
  assert.deepEqual(
    [view().tasksSeq, taskOf(ledger, requestId, taskId).lastFinishedSeq],
    [reverted, finished],
  );

  // 작업의 다른 값을 바꾸거나 기록을 연결하는 것은 작업이 바뀐 것이 아니다.
  ledger.updateTask(triage, { taskId, work: "원인과 범위 조사" });
  assert.equal(taskOf(ledger, requestId, taskId).workSeq, lastWriteSeq(ledger));
  const { recordId } = ledger.addRevision(triage, {
    source: "jira",
    sourceId: "VOC-7",
    originalAt: "2026-03-02T08:00:00Z",
    body: "티켓",
  });
  ledger.linkRecord(triage, { recordId, requestId, role: "progress" });
  assert.equal(view().tasksSeq, reverted);

  // 결과를 알릴 사람만 바꾸면 약속한 결과가 바뀐 순번만 바뀐다.
  clock.set("10:00");
  ledger.updateRequest(triage, {
    requestId,
    promise: { work: "중복 청구를 바로잡는다", notify: [minsu] },
  });
  const notified = lastWriteSeq(ledger);
  assert.deepEqual([view().promiseSeq, view().promiseWorkSeq], [notified, created]);
  // 해 주기로 한 일을 바꾸면 둘 다 바뀐다.
  ledger.updateRequest(triage, {
    requestId,
    promise: { work: "중복 청구를 환불한다", notify: [minsu] },
  });
  const reworked = lastWriteSeq(ledger);
  assert.deepEqual([view().promiseSeq, view().promiseWorkSeq], [reworked, reworked]);
  // 같은 값을 사용자가 다시 적으면 사용자 지정만 걸리고 약속한 결과는 바뀌지 않는다.
  ledger.updateRequest(user, {
    requestId,
    promise: { work: "중복 청구를 환불한다", notify: [minsu] },
  });
  assert.equal(view().promiseSeq, reworked);

  // 작업이 하나도 없는 요청의 맡긴 범위를 바꿔도 맡긴 범위가 바뀐 순번이 바뀐다.
  const empty = ledger.createRequest(triage, { decided: { title: "작업이 없는 요청" } });
  const { id } = ledger.setDelegation(user, {
    requestId: empty.id,
    content: "알아서",
    whole: true,
  });
  assert.equal(ledger.getRequest(empty.id).delegationSeq, lastWriteSeq(ledger));
  ledger.setDelegation(user, { delegationId: id, content: "알아서, 보고만" });
  assert.equal(ledger.getRequest(empty.id).delegationSeq, lastWriteSeq(ledger));
  // 다음 작업 판단의 기준도 그 쓰기의 순번으로 바뀐다(1회차 리뷰에서 더한 단언).
  assert.equal(ledger.getRequest(empty.id).planBasisSeq, lastWriteSeq(ledger));
});

test("S47: 작업이 실제로 옮겨 간 옮기기·합치기·나누기에서만 두 요청의 작업이 바뀐 순번이 바뀌고, 기록 연결만 나누면 원래 요청은 그대로다", (t) => {
  const { ledger } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "A" } });
  const b = ledger.createRequest(triage, {
    decided: { title: "B", promise: { work: "B의 약속" } },
  });
  const task = ledger.addTask(triage, { requestId: a.id, work: "옮길 작업" });
  const tasksSeq = (id: string) => ledger.getRequest(id).tasksSeq;

  ledger.moveTask(user, { taskId: task.id, toRequestId: b.id });
  const moved = lastWriteSeq(ledger);
  assert.deepEqual([tasksSeq(a.id), tasksSeq(b.id)], [moved, moved]);

  // 기록 연결만 골라 나누면 원래 요청의 순번은 그대로이고 새 요청은 만든 순번에서 시작한다.
  const { recordId } = ledger.addRevision(triage, {
    source: "jira",
    sourceId: "VOC-9",
    originalAt: "2026-03-02T08:00:00Z",
    body: "티켓",
  });
  const { id: linkId } = ledger.linkRecord(triage, { recordId, requestId: b.id, role: "progress" });
  const split = ledger.splitRequest(user, {
    requestId: b.id,
    linkIds: [linkId],
    stated: { title: "기록만 나눈 요청" },
  });
  assert.deepEqual([tasksSeq(b.id), tasksSeq(split.id)], [moved, lastWriteSeq(ledger)]);

  // 작업을 골라 나누면 두 요청 모두 바뀐다.
  const splitWithTask = ledger.splitRequest(user, {
    requestId: b.id,
    taskIds: [task.id],
    stated: { title: "작업을 나눈 요청" },
  });
  const splitSeq = lastWriteSeq(ledger);
  assert.deepEqual([tasksSeq(b.id), tasksSeq(splitWithTask.id)], [splitSeq, splitSeq]);

  // 합치면 두 요청의 작업이 바뀐 순번이 바뀌고, 약속한 결과를 가져오면 약속한 결과가 바뀐 순번도 바뀐다.
  ledger.mergeRequests(user, { fromRequestId: b.id, intoRequestId: a.id });
  const mergedNothing = lastWriteSeq(ledger);
  // B에는 작업이 남아 있지 않아 옮겨 간 작업이 없다. A가 가져온 약속한 결과만 바뀐다.
  assert.deepEqual([tasksSeq(a.id), ledger.getRequest(a.id).promiseSeq], [moved, mergedNothing]);
  ledger.mergeRequests(user, { fromRequestId: splitWithTask.id, intoRequestId: a.id });
  assert.equal(tasksSeq(a.id), lastWriteSeq(ledger));
});

test("S47: 스키마 버전 10의 파일을 올리면 순번들이 변경 이력에서 복원되고, 올린 뒤의 쓰기도 같은 뜻의 값을 쓴다", (t) => {
  const dir = makeTempDir(t);
  const current = join(dir, "current.sqlite");
  const path = join(dir, "ledger.sqlite");
  let count = 0;
  let now = new Date("2026-03-02T09:00:00Z");
  const options = {
    clock: () => now,
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  };
  const source = openLedger({ path: current, ...options });
  // 5단계까지 있던 쓰기로 이력을 쌓는다.
  const a = source.createRequest(triage, {
    decided: { title: "완료했다가 되돌린 작업이 있는 요청", promise: { work: "고친다" } },
  });
  const reverted = source.addTask(triage, { requestId: a.id, work: "되돌린 작업" });
  source.completeTask(user, { taskId: reverted.id });
  source.updateTask(user, { taskId: reverted.id, status: "todo" });
  source.updateRequest(triage, { requestId: a.id, promise: { work: "고친다", notify: [minsu] } });
  const b = source.createRequest(triage, {
    decided: { title: "작업을 끝낸 뒤 기록만 연결한 요청" },
  });
  const finished = source.addTask(triage, { requestId: b.id, work: "끝낸 작업" });
  source.cancelTask(user, { taskId: finished.id });
  now = new Date("2026-03-02T10:00:00Z");
  const { recordId } = source.addRevision(triage, {
    source: "jira",
    sourceId: "VOC-10",
    originalAt: "2026-03-02T08:00:00Z",
    body: "티켓",
  });
  source.linkRecord(triage, { recordId, requestId: b.id, role: "progress" });
  const c = source.createRequest(triage, { decided: { title: "옮겨 받은 요청" } });
  const moving = source.addTask(triage, { requestId: c.id, work: "옮길 작업" });
  source.moveTask(user, { taskId: moving.id, toRequestId: b.id });
  const d = source.createRequest(triage, {
    decided: { title: "합칠 요청", promise: { work: "D의 약속" } },
  });
  const e = source.createRequest(triage, { decided: { title: "합쳐 받을 요청" } });
  source.mergeRequests(user, { fromRequestId: d.id, intoRequestId: e.id });
  const split = source.splitRequest(user, {
    requestId: b.id,
    taskIds: [moving.id],
    stated: { title: "나눈 요청", promise: { work: "나눈 약속" } },
  });
  const requests = [a.id, b.id, c.id, e.id, split.id];
  const seqs = (ledger: Ledger) =>
    requests.map((id) => {
      const view = ledger.getRequest(id);
      return {
        id,
        tasksSeq: view.tasksSeq,
        promiseSeq: view.promiseSeq,
        delegationSeq: view.delegationSeq,
        tasks: view.tasks.map((task) => [task.id, task.lastFinishedSeq]),
      };
    });
  const expected = seqs(source);
  source.close();

  copyToOldSchema(current, path, 10);
  const ledger = openLedger({ path, ...options });
  t.after(() => ledger.close());
  // 맡긴 범위가 바뀐 순번은 비워 둔다. 나머지는 지금의 쓰기가 적은 것과 같은 값이다.
  assert.deepEqual(seqs(ledger), expected);
  assert.equal(
    ledger.getRequest(a.id).tasks[0]?.lastFinishedSeq,
    ledger.getRequest(a.id).changes.find((change) => change.action === "completeTask")?.writeSeq,
  );
  // 작업을 끝낸 뒤 기록만 연결한 요청의 작업이 바뀐 순번은 그 뒤에 작업이 옮겨 온 쓰기다.
  assert.equal(ledger.getRequest(c.id).tasksSeq, expected[2]?.tasksSeq);

  // 6단계 전에 바로잡은 값은 바로잡은 순번이 비어 있어 맡기기 전에 바로잡은 것으로 본다.
  ledger.setDelegation(user, { requestId: a.id, content: "A 전체", whole: true });
  ledger.updateTask(coordination, { taskId: reverted.id, status: "in_progress" });
  assert.equal(ledger.getRequest(a.id).tasks[0]?.status, "in_progress");
  // 올린 뒤의 쓰기도 같은 뜻의 값을 쓴다.
  ledger.completeTask(user, { taskId: reverted.id });
  const after = lastWriteSeq(ledger);
  assert.deepEqual(
    [ledger.getRequest(a.id).tasksSeq, ledger.getRequest(a.id).tasks[0]?.lastFinishedSeq],
    [after, after],
  );
});

test("S43: 다른 요청에 합쳐진 요청의 맡긴 범위는 내용을 바꾸거나 거두고 이미 따르는 작업 안에서 고른 작업을 줄일 수 있지만, 전체로 바꾸거나 따르지 않던 작업을 새로 고를 수는 없다", (t) => {
  const { ledger } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "합친 요청" } });
  const own = ledger.addTask(triage, { requestId: a.id, work: "A의 작업" });
  const b = ledger.createRequest(triage, { decided: { title: "합쳐진 요청" } });
  const first = ledger.addTask(triage, { requestId: b.id, work: "B의 첫 작업" });
  const second = ledger.addTask(triage, { requestId: b.id, work: "B의 둘째 작업" });
  const third = ledger.addTask(triage, { requestId: b.id, work: "B의 맡기지 않은 작업" });
  const { id } = ledger.setDelegation(user, {
    requestId: b.id,
    content: "B의 두 작업",
    whole: false,
    taskIds: [first.id, second.id],
  });
  ledger.mergeRequests(user, { fromRequestId: b.id, intoRequestId: a.id });
  const following = () =>
    ledger
      .getRequest(a.id)
      .tasks.filter((task) => task.delegationId === id)
      .map((task) => task.id);
  assert.deepEqual(following(), [first.id, second.id]);

  const count = ledger.changesSince(0).length;
  const rejected: [string, Parameters<Ledger["setDelegation"]>[1], LedgerErrorCode][] = [
    ["전체로 바꿈", { delegationId: id, whole: true }, "request_merged"],
    [
      "합친 요청의 작업을 새로 고름",
      { delegationId: id, taskIds: [first.id, second.id, own.id] },
      "task_not_selectable",
    ],
    [
      "합쳐진 요청에 있던, 따르지 않던 작업을 새로 고름",
      { delegationId: id, taskIds: [first.id, third.id] },
      "task_not_selectable",
    ],
  ];
  for (const [label, input, code] of rejected) {
    assert.throws(() => ledger.setDelegation(user, input), rejectsWith(code), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
  assert.deepEqual(following(), [first.id, second.id]);

  // 이미 따르는 작업 안에서 줄이고, 내용을 바꾸고, 거둘 수 있다.
  ledger.setDelegation(user, { delegationId: id, taskIds: [first.id] });
  assert.deepEqual(following(), [first.id]);
  ledger.setDelegation(user, { delegationId: id, content: "B의 첫 작업만" });
  assert.equal(
    ledger.getRequest(a.id).delegations.find((one) => one.id === id)?.content,
    "B의 첫 작업만",
  );
  ledger.clearDelegation(user, { delegationId: id });
  assert.deepEqual(following(), []);
});

test("S43: 요청 전체를 맡긴 채 합쳐진 요청의 맡긴 범위는 이미 따르는 작업 안에서 고른 작업만으로 바꿀 수 있다", (t) => {
  const { ledger } = openTestLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "합친 요청" } });
  const own = ledger.addTask(triage, { requestId: a.id, work: "A의 작업" });
  const b = ledger.createRequest(triage, { decided: { title: "합쳐진 요청" } });
  const first = ledger.addTask(triage, { requestId: b.id, work: "B의 첫 작업" });
  const second = ledger.addTask(triage, { requestId: b.id, work: "B의 둘째 작업" });
  const { id } = ledger.setDelegation(user, { requestId: b.id, content: "B 전체", whole: true });
  ledger.mergeRequests(user, { fromRequestId: b.id, intoRequestId: a.id });
  assert.throws(
    () =>
      ledger.setDelegation(user, { delegationId: id, whole: false, taskIds: [first.id, own.id] }),
    rejectsWith("task_not_selectable"),
  );
  ledger.setDelegation(user, { delegationId: id, whole: false, taskIds: [second.id] });
  const view = ledger.getRequest(a.id);
  assert.deepEqual(
    [
      view.delegations.find((one) => one.id === id)?.whole,
      view.tasks.filter((task) => task.delegationId === id).map((task) => task.id),
    ],
    [false, [second.id]],
  );
  // 다시 전체로 바꾸는 것은 거부된다.
  assert.throws(
    () => ledger.setDelegation(user, { delegationId: id, whole: true }),
    rejectsWith("request_merged"),
  );
});

test("S47: 합쳐 들어온 요청의 맡긴 범위를 바꾸거나 거두면 그 범위를 따르는 작업이 있는 요청과 그 범위의 요청만 맡긴 범위가 바뀐 순번이 바뀐다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const a = ledger.createRequest(triage, { decided: { title: "작업이 없는 합친 요청" } });
  const b = ledger.createRequest(triage, { decided: { title: "작업이 없는 합쳐진 요청" } });
  const { id } = ledger.setDelegation(user, { requestId: b.id, content: "B 전체", whole: true });
  ledger.mergeRequests(user, { fromRequestId: b.id, intoRequestId: a.id });
  const seqOf = (requestId: string) =>
    row("SELECT delegation_seq FROM requests WHERE id = ?", requestId).delegation_seq;
  const before = seqOf(a.id);
  assert.equal(before, null);

  ledger.setDelegation(user, { delegationId: id, content: "B 전체, 바꿈" });
  const changed = lastWriteSeq(ledger);
  assert.deepEqual([seqOf(a.id), seqOf(b.id)], [null, changed]);
  assert.equal(ledger.getRequest(a.id).delegationSeq, null);
  ledger.clearDelegation(user, { delegationId: id });
  const cleared = lastWriteSeq(ledger);
  assert.deepEqual([seqOf(a.id), seqOf(b.id)], [null, cleared]);

  // 그 범위를 따르는 작업이 합친 요청에 있으면 합친 요청도 바뀐다.
  const c = ledger.createRequest(triage, { decided: { title: "작업이 있는 합친 요청" } });
  const d = ledger.createRequest(triage, { decided: { title: "작업이 있는 합쳐진 요청" } });
  ledger.addTask(triage, { requestId: d.id, work: "D의 작업" });
  const { id: withTask } = ledger.setDelegation(user, {
    requestId: d.id,
    content: "D 전체",
    whole: true,
  });
  ledger.mergeRequests(user, { fromRequestId: d.id, intoRequestId: c.id });
  ledger.setDelegation(user, { delegationId: withTask, content: "D 전체, 바꿈" });
  const touched = lastWriteSeq(ledger);
  assert.deepEqual([seqOf(c.id), seqOf(d.id)], [touched, touched]);
});

test("S47: 합쳐진 요청의 범위를 따르던 작업을 나눈 요청의 범위가 가져오면 원래 범위의 요청과 가져온 요청만 맡긴 범위가 바뀐 순번이 바뀌고, 합치기로만 닿는 요청은 그대로다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const b = ledger.createRequest(triage, { decided: { title: "맡긴 범위의 요청" } });
  const first = ledger.addTask(triage, { requestId: b.id, work: "B의 첫 작업" });
  const second = ledger.addTask(triage, { requestId: b.id, work: "B의 둘째 작업" });
  const { id: fromB } = ledger.setDelegation(user, {
    requestId: b.id,
    content: "B의 두 작업",
    whole: false,
    taskIds: [first.id, second.id],
  });
  const a = ledger.createRequest(triage, { decided: { title: "B를 합친 요청" } });
  const c = ledger.createRequest(triage, { decided: { title: "A를 합친 요청" } });
  ledger.mergeRequests(user, { fromRequestId: b.id, intoRequestId: a.id });
  ledger.mergeRequests(user, { fromRequestId: a.id, intoRequestId: c.id });
  const d = ledger.splitRequest(user, {
    requestId: c.id,
    taskIds: [first.id, second.id],
    stated: { title: "두 작업을 나눈 요청" },
  });
  const seqOf = (requestId: string) =>
    row("SELECT delegation_seq FROM requests WHERE id = ?", requestId).delegation_seq;
  const followed = (taskId: string) =>
    row("SELECT delegation_id FROM tasks WHERE id = ?", taskId).delegation_id;
  assert.deepEqual([followed(first.id), followed(second.id)], [fromB, fromB]);
  const before = [seqOf(a.id), seqOf(c.id)];

  const { id: fromD } = ledger.setDelegation(user, {
    requestId: d.id,
    content: "D의 첫 작업",
    whole: false,
    taskIds: [first.id],
  });
  const pulled = lastWriteSeq(ledger);
  assert.deepEqual([followed(first.id), followed(second.id)], [fromD, fromB]);
  assert.deepEqual([seqOf(b.id), seqOf(d.id)], [pulled, pulled]);
  assert.deepEqual([seqOf(a.id), seqOf(c.id)], before);
});

test("S47: 약속한 결과가 바뀐 순번은 해 주기로 한 일이나 결과를 알릴 사람의 주체가 달라진 쓰기에서만 바뀌고, 이름 표기나 순서만 다른 쓰기로는 그대로다", (t) => {
  const { ledger } = openTestLedger(t);
  const seoyeon = {
    kind: "person" as const,
    name: "이서연",
    source: "slack",
    externalId: "U0000002",
  };
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "알릴 사람이 둘인 요청",
      promise: { work: "중복 청구를 바로잡는다", notify: [jiwon, seoyeon] },
    },
  });
  const created = lastWriteSeq(ledger);
  const promiseSeq = () => ledger.getRequest(requestId).promiseSeq;
  const seoyeonRenamed: Party = { ...seoyeon, name: "서연" };
  // 출처와 식별자는 지원과 같고 종류만 에이전트인 주체, 식별자가 없는 팀의 다른 이름
  const jiwonAgent: Party = {
    kind: "agent",
    name: "김지원",
    source: "slack",
    externalId: "U0000001",
  };
  const csTeamRenamed: Party = { kind: "team", name: "고객지원팀" };
  const writes: [string, { work: string; notify: Party[] }, boolean][] = [
    [
      "이름 표기만 바꿈",
      { work: "중복 청구를 바로잡는다", notify: [jiwonRenamed, seoyeon] },
      false,
    ],
    ["순서만 바꿈", { work: "중복 청구를 바로잡는다", notify: [seoyeon, jiwonRenamed] }, false],
    [
      "이름 표기와 순서를 함께 바꿈",
      { work: "중복 청구를 바로잡는다", notify: [seoyeonRenamed, jiwon] },
      false,
    ],
    ["알릴 사람을 뺌", { work: "중복 청구를 바로잡는다", notify: [jiwon] }, true],
    ["알릴 사람을 다른 사람으로 바꿈", { work: "중복 청구를 바로잡는다", notify: [minsu] }, true],
    ["해 주기로 한 일을 바꿈", { work: "중복 청구를 바로잡고 환불한다", notify: [minsu] }, true],
    [
      "식별자가 있는 사람과 팀을 알릴 사람으로 넣음",
      { work: "중복 청구를 바로잡고 환불한다", notify: [jiwon, csTeam] },
      true,
    ],
    [
      "식별자가 있는 사람을 출처와 식별자가 같은 에이전트로 바꿈",
      { work: "중복 청구를 바로잡고 환불한다", notify: [jiwonAgent, csTeam] },
      true,
    ],
    [
      "식별자가 없는 팀의 이름을 바꿈",
      { work: "중복 청구를 바로잡고 환불한다", notify: [jiwonAgent, csTeamRenamed] },
      true,
    ],
  ];
  let expected = created;
  for (const [label, promise, counts] of writes) {
    ledger.updateRequest(user, { requestId, promise });
    if (counts) {
      expected = lastWriteSeq(ledger);
    }
    assert.equal(promiseSeq(), expected, label);
  }
});

test("S47: 스키마 버전 10의 파일에서 작업을 끝낸 뒤 기록만 연결한 요청, 합쳐 들어간 요청, 약속한 결과의 순번을 그때 적어 둔 쓰기 순번으로 복원한다. 이름 표기나 순서만 바꾼 쓰기는 세지 않고, 종류만 바꾼 주체나 식별자 없는 주체의 이름 바꿈은 센다", (t) => {
  const dir = makeTempDir(t);
  const current = join(dir, "current.sqlite");
  const path = join(dir, "ledger.sqlite");
  let count = 0;
  let now = new Date("2026-03-02T09:00:00Z");
  const options = {
    clock: () => now,
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  };
  const source = openLedger({ path: current, ...options });
  const seq = () => lastWriteSeq(source);
  const seoyeon = { kind: "person" as const, name: "이서연", source: "slack", externalId: "U2" };
  const seoyeonRenamed: Party = { ...seoyeon, name: "서연" };

  // 작업을 완료한 뒤 기록만 연결한 요청. 그 뒤로 작업이 바뀐 쓰기는 없다.
  const linked = source.createRequest(triage, { decided: { title: "기록만 연결한 요청" } });
  const linkedTask = source.addTask(triage, { requestId: linked.id, work: "끝낼 작업" });
  source.completeTask(user, { taskId: linkedTask.id });
  const completedSeq = seq();
  now = new Date("2026-03-02T10:00:00Z");
  const { recordId } = source.addRevision(triage, {
    source: "jira",
    sourceId: "VOC-11",
    originalAt: "2026-03-02T08:00:00Z",
    body: "티켓",
  });
  source.linkRecord(triage, { recordId, requestId: linked.id, role: "progress" });
  assert.ok(seq() > completedSeq);

  // 작업이 있는 요청을 합친다. 합쳐 들어간 요청과 합친 요청의 작업이 바뀐 순번이 그 합치기다.
  const into = source.createRequest(triage, { decided: { title: "합친 요청" } });
  const from = source.createRequest(triage, { decided: { title: "합쳐 들어간 요청" } });
  source.addTask(triage, { requestId: from.id, work: "합쳐 들어갈 작업" });
  source.mergeRequests(user, { fromRequestId: from.id, intoRequestId: into.id });
  const mergedSeq = seq();

  // 약속한 결과를 정하고, 이름 표기와 순서만 바꾼다.
  const promised = source.createRequest(triage, {
    decided: { title: "약속한 요청", promise: { work: "고친다", notify: [jiwon, seoyeon] } },
  });
  const promisedSeq = seq();
  source.updateRequest(user, {
    requestId: promised.id,
    promise: { work: "고친다", notify: [seoyeonRenamed, jiwonRenamed] },
  });
  source.updateRequest(user, {
    requestId: promised.id,
    promise: { work: "고친다", notify: [jiwonRenamed, seoyeonRenamed] },
  });
  assert.ok(seq() > promisedSeq);

  // 출처와 식별자가 같은 사람을 종류만 다른 주체(에이전트)로 바꾼다. 이 쓰기가 약속한 결과를 바꾼 순번이다.
  const jiwonAgent: Party = {
    kind: "agent",
    name: "김지원",
    source: "slack",
    externalId: "U0000001",
  };
  const kindChanged = source.createRequest(triage, {
    decided: { title: "종류를 바꾼 요청", promise: { work: "고친다", notify: [jiwon] } },
  });
  const kindBefore = seq();
  source.updateRequest(user, {
    requestId: kindChanged.id,
    promise: { work: "고친다", notify: [jiwonAgent] },
  });
  const kindAfter = seq();
  assert.ok(kindAfter > kindBefore);

  // 식별자가 없는 팀의 이름을 바꾼다. 이름이 곧 주체이므로 이 쓰기가 약속한 결과를 바꾼 순번이다.
  const csTeamRenamed: Party = { kind: "team", name: "고객지원팀" };
  const teamRenamed = source.createRequest(triage, {
    decided: { title: "팀 이름을 바꾼 요청", promise: { work: "고친다", notify: [csTeam] } },
  });
  const teamBefore = seq();
  source.updateRequest(user, {
    requestId: teamRenamed.id,
    promise: { work: "고친다", notify: [csTeamRenamed] },
  });
  const teamAfter = seq();
  assert.ok(teamAfter > teamBefore);
  source.close();

  copyToOldSchema(current, path, 10);
  const ledger = openLedger({ path, ...options });
  t.after(() => ledger.close());
  const raw = (id: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return { ...db.prepare("SELECT tasks_seq, promise_seq FROM requests WHERE id = ?").get(id) };
    } finally {
      db.close();
    }
  };
  assert.deepEqual(raw(linked.id).tasks_seq, completedSeq);
  assert.equal(ledger.getRequest(linked.id).tasksSeq, completedSeq);
  // 합쳐 들어간 요청은 조회가 합친 요청으로 따라가므로 원래 식별자의 줄을 본다.
  assert.deepEqual([raw(from.id).tasks_seq, raw(into.id).tasks_seq], [mergedSeq, mergedSeq]);
  assert.equal(raw(promised.id).promise_seq, promisedSeq);
  assert.equal(ledger.getRequest(promised.id).promiseSeq, promisedSeq);
  assert.deepEqual(
    [raw(kindChanged.id).promise_seq, raw(teamRenamed.id).promise_seq],
    [kindAfter, teamAfter],
  );
  assert.deepEqual(
    [ledger.getRequest(kindChanged.id).promiseSeq, ledger.getRequest(teamRenamed.id).promiseSeq],
    [kindAfter, teamAfter],
  );
});

test("S47: 합치면 합쳐 들어간 요청과 합친 요청 모두 작업이 바뀐 순번이 그 합치기의 순번이 된다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const into = ledger.createRequest(triage, { decided: { title: "합친 요청" } });
  const from = ledger.createRequest(triage, { decided: { title: "합쳐 들어간 요청" } });
  ledger.addTask(triage, { requestId: from.id, work: "합쳐 들어갈 작업" });
  ledger.mergeRequests(user, { fromRequestId: from.id, intoRequestId: into.id });
  const mergedSeq = lastWriteSeq(ledger);
  const tasksSeqOf = (id: string) =>
    row("SELECT tasks_seq FROM requests WHERE id = ?", id).tasks_seq;
  assert.deepEqual([tasksSeqOf(from.id), tasksSeqOf(into.id)], [mergedSeq, mergedSeq]);
});

// 작업 30(묶음을 바꿀 때의 맡긴 범위). S43.

/** 서로 다른 내용으로 요청 전체를 맡긴 A와 B. A의 작업 하나에는 진행 중인 배정이 있다. */
function delegatedPair(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: a } = ledger.createRequest(triage, { decided: { title: "A" } });
  const { id: b } = ledger.createRequest(triage, { decided: { title: "B" } });
  const { id: taskA } = ledger.addTask(triage, { requestId: a, work: "A의 작업" });
  const { id: stayA } = ledger.addTask(triage, { requestId: a, work: "A에 남는 작업" });
  const { id: taskB } = ledger.addTask(triage, { requestId: b, work: "B의 작업" });
  const { id: delegationA } = ledger.setDelegation(user, {
    requestId: a,
    content: "A의 범위",
    whole: true,
  });
  const { id: delegationB } = ledger.setDelegation(user, {
    requestId: b,
    content: "B의 범위",
    whole: true,
  });
  const { id: assignmentId } = ledger.assignTask(coordination, assignmentFor(ledger, a, taskA));
  return { ledger, clock, a, b, taskA, stayA, taskB, delegationA, delegationB, assignmentId };
}

test("S43: 맡긴 작업을 다른 요청으로 옮기거나 나누면 맡긴 작업 표시와 진행 중인 배정이 따라가고, 작업이 따르는 맡긴 범위는 원래 것 그대로다. 그 범위를 거두면 어디에 있든 맡긴 작업에서 빠진다", (t) => {
  for (const how of ["moveTask", "splitRequest"] as const) {
    const { ledger, a, b, taskA, delegationA, delegationB, assignmentId } = delegatedPair(t);
    const ownB = ledger.getRequest(b).delegation;
    let target = b;
    if (how === "moveTask") {
      ledger.moveTask(user, { taskId: taskA, toRequestId: b });
    } else {
      target = ledger.splitRequest(user, {
        requestId: a,
        taskIds: [taskA],
        decided: { title: "나눈 요청" },
      }).id;
    }
    const view = ledger.getRequest(target);
    const moved = view.tasks.find((task) => task.id === taskA);
    assert.equal(moved?.delegationId, delegationA, how);
    assert.ok(
      view.delegations.some((delegation) => delegation.id === delegationA),
      how,
    );
    // 받는 요청의 맡긴 범위는 바뀌지 않는다.
    assert.deepEqual(ledger.getRequest(b).delegation, ownB, how);
    const assignment = view.assignments.find((one) => one.id === assignmentId);
    assert.deepEqual(
      [assignment?.status, assignment?.requestId, assignment?.unresumable],
      ["active", target, []],
      how,
    );
    // A의 범위를 거두면 옮겨 간 작업도 맡긴 작업에서 빠지고, 그 배정은 이어 갈 수 없다.
    ledger.clearDelegation(user, { delegationId: delegationA });
    const after = ledger.getRequest(target);
    assert.equal(after.tasks.find((task) => task.id === taskA)?.delegationId, null, how);
    assert.deepEqual(
      after.assignments.find((one) => one.id === assignmentId)?.unresumable,
      ["out_of_scope"],
      how,
    );
    // B에 원래 있던 작업은 B의 범위를 그대로 따른다.
    assert.ok(
      ledger
        .getRequest(b)
        .tasks.every((task) => task.id === taskA || task.delegationId === delegationB),
      how,
    );
  }
});

test("S43: 둘 다 맡기지 않은 요청 사이에서 작업을 옮기면 맡긴 범위가 생기지 않는다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: a } = ledger.createRequest(triage, { decided: { title: "A" } });
  const { id: b } = ledger.createRequest(triage, { decided: { title: "B" } });
  const { id: taskId } = ledger.addTask(triage, { requestId: a, work: "작업" });
  ledger.moveTask(user, { taskId, toRequestId: b });
  const view = ledger.getRequest(b);
  assert.deepEqual(
    [view.delegation, view.delegations, view.tasks[0]?.delegationId],
    [null, [], null],
  );
  assert.deepEqual(ledger.getRequest(a).delegations, []);
});

test("S43: 요청 전체를 맡긴 A에 맡기지 않은 B를 합치면 B에서 온 작업은 맡긴 작업이 아니어서 배정을 만들 수 없다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: a } = ledger.createRequest(triage, { decided: { title: "A" } });
  const { id: b } = ledger.createRequest(triage, { decided: { title: "B" } });
  ledger.addTask(triage, { requestId: a, work: "A의 작업" });
  const { id: fromB } = ledger.addTask(triage, { requestId: b, work: "B의 작업" });
  ledger.setDelegation(user, { requestId: a, content: "A 전체", whole: true });
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  const view = ledger.getRequest(a);
  assert.equal(view.tasks.find((task) => task.id === fromB)?.delegationId, null);
  const before = ledger.changesSince(0).length;
  assert.throws(
    () => ledger.assignTask(coordination, assignmentFor(ledger, a, fromB)),
    rejectsWith("assignment_blocked", ["out_of_scope"]),
  );
  assert.equal(ledger.changesSince(0).length, before);
});

test("S43: 맡긴 B를 A에 합친 뒤 A를 조회하면 B의 맡긴 범위가 식별자와 함께 나오고, 그 식별자로 거두면 B에서 온 맡긴 작업만 빠진다", (t) => {
  const { ledger, a, b, taskA, taskB, delegationA, delegationB } = delegatedPair(t);
  ledger.mergeRequests(user, { fromRequestId: b, intoRequestId: a });
  const view = ledger.getRequest(a);
  assert.deepEqual(
    view.delegations.map((delegation) => [delegation.id, delegation.content, delegation.cleared]),
    [
      [delegationA, "A의 범위", false],
      [delegationB, "B의 범위", false],
    ],
  );
  assert.equal(view.tasks.find((task) => task.id === taskB)?.delegationId, delegationB);
  // 합쳐진 B의 맡긴 범위의 식별자로 거둔다.
  ledger.clearDelegation(user, { delegationId: delegationB });
  const after = ledger.getRequest(a);
  assert.deepEqual(
    [
      after.tasks.find((task) => task.id === taskB)?.delegationId,
      after.tasks.find((task) => task.id === taskA)?.delegationId,
    ],
    [null, delegationA],
  );
  assert.equal(ledger.getRequest(b).id, a);
});

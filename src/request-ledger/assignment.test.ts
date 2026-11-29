// 작업 22(배정과 처음 지시, 이어 갈 수 없는 배정)의 완료 조건을 확인한다.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { AssignTaskInput, Ledger, LedgerErrorCode } from "./index.ts";
import {
  assignmentFor,
  builder,
  coordination,
  lastWriteSeq,
  me,
  minsu,
  openFileLedger,
  openTestLedger,
  rejectsWith,
  stored,
  tester,
  triage,
  user,
  verifier,
} from "./test-support.ts";

/** 요청 전체를 맡긴 요청 하나와 맡긴 작업 하나. */
function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구" },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  const { id: delegationId } = ledger.setDelegation(user, {
    requestId,
    content: "결제 내역 수정까지",
    whole: true,
  });
  const assign = (input: Partial<AssignTaskInput> = {}, id = taskId) =>
    ledger.assignTask(coordination, assignmentFor(ledger, requestId, id, input));
  return { ledger, clock, requestId, taskId, delegationId, assign };
}

function taskOf(ledger: Ledger, requestId: string, taskId: string) {
  const task = ledger.getRequest(requestId).tasks.find((candidate) => candidate.id === taskId);
  assert.ok(task, `작업 ${taskId}가 조회되지 않는다`);
  return task;
}

test("S35: 배정을 만들면 팀원, 할 일, 기대한 결과, 허용 항목과 근거, 권한 범위, 실행 설정, 작업 폴더, 맡긴 범위와 그 순번, 처음 지시가 조회되고 담당이 그 팀원이 된다", (t) => {
  const { ledger, requestId, taskId, delegationId, assign } = setup(t);
  const contentSeq = ledger.getRequest(requestId).delegation?.contentSeq;
  const { id, created, instructionId } = assign({
    // 권한 범위는 키를 정렬해 저장한다. 넘긴 순서와 상관없이 같은 범위다.
    scope: { tools: ["sql"], paths: ["/srv/billing"] },
  });
  const seq = lastWriteSeq(ledger);
  assert.equal(created, true);
  const fields = {
    id,
    requestId,
    taskId,
    teammate: builder,
    work: "결제 내역 수정",
    expected: "수정한 내역과 시험 결과",
    permits: [{ permitId: "permit-db-write", version: 3, basis: { kind: "grant", id: "grant-1" } }],
    scope: { paths: ["/srv/billing"], tools: ["sql"] },
    execution: { model: "fixture-model", effort: "high" },
    workspace: "/work/billing",
    delegationId,
    delegationContentSeq: contentSeq,
    status: "active",
    succeeds: null,
    succeeded: null,
    createdAt: stored("09:00"),
    createdSeq: seq,
    unresumable: [],
    stopRequest: null,
    closedAt: null,
    closedSeq: null,
    lastInstruction: { kind: "first", at: stored("09:00") },
    lastReport: null,
    // 7단계: 전달할 것. 답도 방향 변경도 없는 배정은 비어 있다.
    deliverables: { answers: [], directions: [] },
  };
  // 배정 조회는 지시의 식별자와 종류, 남긴 순번만 돌려준다.
  assert.deepEqual(ledger.listAssignments(), [
    {
      ...fields,
      instructions: [{ id: instructionId, kind: "first", cause: null, createdSeq: seq }],
    },
  ]);
  // 요청 조회는 지시의 내용과 보고까지 돌려준다. 진행할 수 있음인 작업의 차례에 그 팀원이 나온다. 상태는 바뀌지 않는다.
  const view = ledger.getRequest(requestId);
  assert.deepEqual(view.assignments, [
    {
      ...fields,
      instructions: [
        {
          id: instructionId,
          kind: "first",
          content: "3월 결제 내역에서 중복 청구를 찾아 바로잡아 주세요",
          reportId: null,
          cited: [],
          refs: [],
          cause: null,
          createdAt: stored("09:00"),
          createdSeq: seq,
          undelivered: false,
        },
      ],
      reports: [],
    },
  ]);
  const task = taskOf(ledger, requestId, taskId);
  assert.deepEqual(
    [task.assignee, task.status, task.display, task.turn],
    [builder, "todo", "actionable", builder],
  );
  // 배정, 처음 지시, 담당이 한 쓰기의 변경 이력으로 남는다.
  assert.deepEqual(
    view.changes
      .filter((change) => change.writeSeq === seq)
      .map((change) => [change.action, change.target.kind]),
    [
      ["assignTask", "assignment"],
      ["assignTask", "instruction"],
      ["assignTask", "task"],
    ],
  );
});

test("S34: 고른 작업만 맡긴 요청의 맡기지 않은 작업, 맡긴 범위 안이라고 밝히지 않고 더한 작업, 요청 전체를 맡길 때 담당이 사용자였던 작업에는 배정을 만들 수 없다", (t) => {
  const { ledger } = openTestLedger(t);
  const picked = ledger.createRequest(triage, { decided: { title: "고른 작업만 맡긴 요청" } });
  const chosen = ledger.addTask(triage, { requestId: picked.id, work: "맡긴 작업" });
  const left = ledger.addTask(triage, { requestId: picked.id, work: "맡기지 않은 작업" });
  ledger.setDelegation(user, {
    requestId: picked.id,
    content: "조사까지",
    whole: false,
    taskIds: [chosen.id],
  });
  const whole = ledger.createRequest(triage, { decided: { title: "전체를 맡긴 요청" } });
  const mine = ledger.addTask(triage, { requestId: whole.id, work: "내 작업", assignee: me });
  ledger.setDelegation(user, { requestId: whole.id, content: "전체", whole: true });
  const stated = ledger.addTask(coordination, {
    requestId: whole.id,
    work: "밝혀 더한 작업",
    delegated: true,
  });
  const unstated = ledger.addTask(coordination, { requestId: whole.id, work: "밝히지 않은 작업" });

  const cases: [string, string, string, LedgerErrorCode | null][] = [
    ["고른 작업", picked.id, chosen.id, null],
    ["고르지 않은 작업", picked.id, left.id, "assignment_blocked"],
    ["담당이 사용자였던 작업", whole.id, mine.id, "assignment_blocked"],
    ["밝혀 더한 작업", whole.id, stated.id, null],
    ["밝히지 않고 더한 작업", whole.id, unstated.id, "assignment_blocked"],
  ];
  for (const [label, requestId, taskId, code] of cases) {
    const attempt = () => ledger.assignTask(coordination, assignmentFor(ledger, requestId, taskId));
    if (code === null) {
      assert.equal(attempt().created, true, label);
    } else {
      assert.throws(attempt, rejectsWith(code, ["out_of_scope"]), label);
    }
  }
});

test("S34: 완료나 취소인 작업, 닫힌 요청의 작업에는 배정을 만들 수 없고, 사용자가 직접 완료한 작업은 되돌리기 전까지 만들 수 없다", (t) => {
  const { ledger, requestId, taskId, assign } = setup(t);
  const cancelled = ledger.addTask(coordination, {
    requestId,
    work: "취소할 작업",
    delegated: true,
  });
  ledger.cancelTask(user, { taskId: cancelled.id });
  assert.throws(
    () => assign({}, cancelled.id),
    rejectsWith("assignment_blocked", ["task_finished"]),
  );

  ledger.completeTask(user, { taskId });
  assert.throws(() => assign(), rejectsWith("assignment_blocked", ["task_finished"]));
  ledger.updateTask(user, { taskId, status: "todo" });
  assert.equal(assign().created, true);

  const closed = ledger.createRequest(triage, { decided: { title: "닫을 요청" } });
  const remaining = ledger.addTask(triage, { requestId: closed.id, work: "남은 작업" });
  ledger.setDelegation(user, { requestId: closed.id, content: "전체", whole: true });
  ledger.closeRequest(user, { requestId: closed.id, closedReason: "completed" });
  assert.throws(
    () => ledger.assignTask(coordination, assignmentFor(ledger, closed.id, remaining.id)),
    rejectsWith("assignment_blocked", ["request_closed"]),
  );
  assert.equal(ledger.listAssignments().length, 1);
});

test("S35: 사용자가 담당을 바로잡아 둔 작업도 그 뒤에 맡기면 근거 없이 배정되고, 맡긴 뒤에 바로잡은 작업은 맡긴 작업에서 빠져 거부된다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "담당을 바로잡은 요청" },
  });
  const before = ledger.addTask(triage, { requestId, work: "맡기기 전에 바로잡은 작업" });
  const after = ledger.addTask(triage, { requestId, work: "맡긴 뒤에 바로잡은 작업" });
  ledger.updateTask(user, { taskId: before.id, assignee: minsu });
  ledger.setDelegation(user, { requestId, content: "전체", whole: true });
  ledger.updateTask(user, { taskId: after.id, assignee: minsu });

  ledger.assignTask(coordination, assignmentFor(ledger, requestId, before.id));
  assert.deepEqual(taskOf(ledger, requestId, before.id).assignee, builder);
  assert.throws(
    () => ledger.assignTask(coordination, assignmentFor(ledger, requestId, after.id)),
    rejectsWith("assignment_blocked", ["out_of_scope"]),
  );
});

test("S35: 진행 중인 배정이 있는 작업, 보류했거나 멈춰야 함인 작업에는 배정을 만들 수 없고, 선행 작업을 기다리는 작업에는 만들 수 있다", (t) => {
  const { ledger, requestId, taskId, assign } = setup(t);
  assign();
  assert.throws(() => assign({ teammate: tester }), rejectsWith("assignment_active"));

  const held = ledger.addTask(coordination, { requestId, work: "보류할 작업", delegated: true });
  ledger.placeHold(user, { requestId, taskId: held.id });
  assert.throws(() => assign({}, held.id), rejectsWith("assignment_blocked", ["on_hold"]));

  const waiting = ledger.addTask(coordination, {
    requestId,
    work: "선행 작업을 기다리는 작업",
    delegated: true,
    dependsOn: [taskId],
  });
  assert.equal(taskOf(ledger, requestId, waiting.id).display, "predecessor_pending");
  assert.equal(assign({}, waiting.id).created, true);

  const stopping = ledger.createRequest(triage, { decided: { title: "끝내기로 정할 요청" } });
  const old = ledger.addTask(triage, { requestId: stopping.id, work: "정하기 전의 작업" });
  ledger.setDelegation(user, { requestId: stopping.id, content: "전체", whole: true });
  ledger.setEnding(user, { requestId: stopping.id, endingReason: "withdrawn" });
  assert.throws(
    () => ledger.assignTask(coordination, assignmentFor(ledger, stopping.id, old.id)),
    rejectsWith("assignment_blocked", ["must_stop"]),
  );
  // 계속하라는 지시가 걸리면 멈춰야 함이 아니다.
  ledger.setContinue(user, { taskId: old.id, keepGoing: true });
  assert.equal(
    ledger.assignTask(coordination, assignmentFor(ledger, stopping.id, old.id)).created,
    true,
  );
});

test("S35: 처음 지시 없이 배정을 만들면 거부되고 배정도 생기지 않는다", (t) => {
  const { ledger, assign } = setup(t);
  const count = ledger.changesSince(0).length;
  assert.throws(
    () => assign({ instruction: undefined as never }),
    rejectsWith("first_instruction_required"),
  );
  assert.throws(() => assign({ instruction: { content: " " } }), rejectsWith("invalid_argument"));
  assert.deepEqual(ledger.listAssignments(), []);
  assert.equal(ledger.changesSince(0).length, count);
});

test("S35: 판단할 때 본 맡긴 범위나 그 내용 순번이 지금 것과 다르면 배정도 처음 지시도 생기지 않고, 지금 것을 넘기면 만들어진다", (t) => {
  const { ledger, requestId, delegationId, assign } = setup(t);
  const seen = assignmentFor(ledger, requestId, ledger.getRequest(requestId).tasks[0]?.id ?? "");
  ledger.setDelegation(user, { delegationId, content: "결제 내역 수정과 환불까지" });
  const count = ledger.changesSince(0).length;
  assert.throws(() => ledger.assignTask(coordination, seen), rejectsWith("delegation_mismatch"));
  assert.throws(
    () => assign({ delegationId: "delegation-other" }),
    rejectsWith("delegation_mismatch"),
  );
  assert.equal(ledger.changesSince(0).length, count);
  const now = ledger.getRequest(requestId).delegation?.contentSeq;
  const { id } = assign();
  assert.equal(ledger.listAssignments({ assignmentId: id })[0]?.delegationContentSeq, now);
});

test("S35: 같은 식별자로 다시 부르면 그사이 맡긴 범위가 바뀌었어도 배정과 처음 지시가 늘지 않고, 다른 작업의 식별자면 거부된다", (t) => {
  const { ledger, requestId, taskId, delegationId, assign } = setup(t);
  // 처음 보낸 입력을 그대로 두었다가 다시 보낸다. 그 안의 맡긴 범위 내용 순번은 이제 예전 것이다.
  const input = assignmentFor(ledger, requestId, taskId, { assignmentId: "asg-1" });
  const first = ledger.assignTask(coordination, input);
  assert.deepEqual([first.id, first.created], ["asg-1", true]);
  ledger.setDelegation(user, { delegationId, content: "바뀐 범위" });
  assert.notEqual(ledger.getRequest(requestId).delegation?.contentSeq, input.delegationContentSeq);
  const count = ledger.changesSince(0).length;
  // 새로 만들 때의 검사를 하지 않는다. 맡긴 범위가 달라졌어도, 처음 지시가 없어도 있던 것이 돌아온다.
  const expected = { id: "asg-1", created: false, instructionId: first.instructionId };
  assert.deepEqual(ledger.assignTask(coordination, input), expected);
  assert.deepEqual(assign({ assignmentId: "asg-1", instruction: undefined as never }), expected);
  assert.equal(ledger.changesSince(0).length, count);
  assert.equal(ledger.listAssignments()[0]?.instructions.length, 1);

  const other = ledger.addTask(coordination, { requestId, work: "다른 작업", delegated: true });
  assert.throws(
    () => assign({ assignmentId: "asg-1" }, other.id),
    rejectsWith("assignment_conflict"),
  );
});

test("S35: 다른 작업의 배정이나 진행 중인 배정을 이어받으려 하면 거부된다", (t) => {
  const { ledger, requestId, assign } = setup(t);
  const other = ledger.addTask(coordination, { requestId, work: "다른 작업", delegated: true });
  const { id: otherAssignment } = assign({}, other.id);
  const { id: active } = assign();
  const next = ledger.addTask(coordination, { requestId, work: "세 번째 작업", delegated: true });
  assert.throws(
    () => assign({ succeeds: otherAssignment }, next.id),
    rejectsWith("succession_invalid"),
  );
  // 진행 중인 배정은 같은 작업의 것이어도 이어받을 수 없다.
  assert.throws(
    () => assign({ succeeds: active, teammate: tester }),
    rejectsWith("succession_invalid"),
  );
  assert.throws(
    () => assign({ succeeds: "assignment-none" }, next.id),
    rejectsWith("assignment_not_found"),
  );
  // 다른 작업의 배정은 완전히 끝났어도 이어받을 수 없다. 같은 작업의 끝난 배정은 이어받을 수 있다.
  ledger.requestStop(coordination, {
    assignmentId: otherAssignment,
    kind: "end",
    reasons: ["task_finished"],
  });
  ledger.endAssignment(coordination, { assignmentId: otherAssignment });
  assert.equal(ledger.listAssignments({ assignmentId: otherAssignment })[0]?.status, "ended");
  const count = ledger.changesSince(0).length;
  assert.throws(
    () => assign({ succeeds: otherAssignment }, next.id),
    rejectsWith("succession_invalid"),
  );
  assert.equal(ledger.changesSince(0).length, count);
  assert.equal(assign({ succeeds: otherAssignment }, other.id).created, true);
});

test("S35: 권한 범위는 중첩된 객체까지 키를 정렬한 JSON으로 저장되고, 넘긴 순서가 달라도 같은 범위로 조회된다", (t) => {
  const { ledger, row } = openFileLedger(t);
  const { id: requestId } = ledger.createRequest(triage, { decided: { title: "권한 범위" } });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  ledger.setDelegation(user, { requestId, content: "전체", whole: true });
  const scope = {
    tools: ["sql", { name: "psql", flags: { write: true, analyze: false } }],
    paths: { write: ["/srv/billing"], read: ["/srv"] },
  };
  const { id } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId, { scope }),
  );
  const stored = row("SELECT scope FROM assignments WHERE id = ?", id).scope;
  assert.equal(
    stored,
    '{"paths":{"read":["/srv"],"write":["/srv/billing"]},"tools":["sql",{"flags":{"analyze":false,"write":true},"name":"psql"}]}',
  );
  assert.deepEqual(ledger.listAssignments({ assignmentId: id })[0]?.scope, scope);
});

test("S35: 실행 설정이나 권한 범위에 순환하는 값이 오면 거부되고 배정도 처음 지시도 남지 않는다. 같은 하위 객체를 두 곳에서 가리키는 것은 받는다", (t) => {
  const { ledger, assign } = setup(t);
  const cyclicObject: Record<string, unknown> = { model: "fixture-model" };
  cyclicObject.self = cyclicObject;
  const cyclicArray: unknown[] = ["sql"];
  cyclicArray.push(cyclicArray);
  const deep: Record<string, unknown> = { inner: {} };
  (deep.inner as Record<string, unknown>).back = deep;
  const count = ledger.changesSince(0).length;
  const cases: [string, Partial<AssignTaskInput>][] = [
    ["자기를 품는 실행 설정", { execution: cyclicObject as never }],
    ["자기를 품는 배열의 권한 범위", { scope: { tools: cyclicArray } as never }],
    ["깊은 곳에서 위로 돌아오는 실행 설정", { execution: deep as never }],
  ];
  for (const [label, input] of cases) {
    assert.throws(() => assign(input), rejectsWith("invalid_argument"), label);
  }
  assert.equal(ledger.changesSince(0).length, count);
  assert.deepEqual(ledger.listAssignments(), []);

  const shared = { effort: "high" };
  const { id } = assign({ execution: { main: shared, fallback: shared }, scope: [shared, shared] });
  assert.deepEqual(ledger.listAssignments({ assignmentId: id })[0]?.execution, {
    main: { effort: "high" },
    fallback: { effort: "high" },
  });
});

test("assignTask의 인자 규칙: 사용자는 배정을 만들 수 없고, 팀원은 명부의 에이전트이며, 승인을 근거로 든 허용 항목은 승인을 가리킨다", (t) => {
  const { ledger, requestId, taskId, assign } = setup(t);
  const question = ledger.raiseOpenItem(triage, {
    requestId,
    kind: "question",
    content: "어디까지?",
  });
  // 근거로 적는 승인은 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답이다. 7단계 리뷰 1차에서 정했다.
  const approval = ledger.raiseOpenItem(coordination, {
    requestId,
    taskId,
    kind: "approval",
    content: "DB 쓰기를 허용할까요?",
    teammate: builder,
    permits: [{ permitId: "permit-db-write", version: 3 }],
  });
  ledger.resolveOpenItem(user, { openItemId: approval.id, answerKind: "approve" });
  const permit = (kind: "grant" | "approval", id: string) => [
    { permitId: "permit-db-write", version: 3, basis: { kind, id } },
  ];
  const cases: [string, () => unknown, LedgerErrorCode][] = [
    [
      "사용자의 쓰기",
      () => ledger.assignTask(user, assignmentFor(ledger, requestId, taskId)),
      "requires_assistant",
    ],
    ["사람인 팀원", () => assign({ teammate: minsu }), "invalid_party"],
    [
      "명부가 아닌 출처",
      () =>
        assign({ teammate: { kind: "agent", name: "외부", source: "slack", externalId: "U1" } }),
      "invalid_party",
    ],
    [
      "없는 승인",
      () => assign({ permits: permit("approval", "item-none") }),
      "open_item_not_found",
    ],
    [
      "승인이 아닌 확인할 사항",
      () => assign({ permits: permit("approval", question.id) }),
      "invalid_argument",
    ],
    [
      "판본이 정수가 아님",
      () =>
        assign({ permits: [{ permitId: "p", version: 1.5, basis: { kind: "grant", id: "g" } }] }),
      "invalid_argument",
    ],
    ["JSON이 아닌 실행 설정", () => assign({ execution: (() => 1) as never }), "invalid_argument"],
    ["없는 작업", () => assign({}, "task-none"), "task_not_found"],
  ];
  for (const [label, attempt, code] of cases) {
    assert.throws(attempt, rejectsWith(code), label);
  }
  const { id } = assign({
    permits: permit("approval", approval.id),
    instruction: { content: "DB 쓰기까지 해 주세요", approvals: [approval.id] },
  });
  assert.deepEqual(
    ledger.listAssignments({ assignmentId: id })[0]?.permits,
    permit("approval", approval.id),
  );
});

test("S42: 범위에서 빠지거나, 끝나거나, 보류되거나, 멈춰야 함이거나, 요청이 닫힌 작업의 진행 중인 배정은 지워지지 않고 사유와 함께 조회된다", (t) => {
  type Case = [
    string,
    (ledger: Ledger, requestId: string, taskId: string, delegationId: string) => void,
    string[],
  ];
  const cases: Case[] = [
    [
      "범위에서 뺌",
      (ledger, _r, _t, delegationId) => ledger.clearDelegation(user, { delegationId }),
      ["out_of_scope"],
    ],
    [
      "담당을 바로잡음",
      (ledger, _r, taskId) => ledger.updateTask(user, { taskId, assignee: minsu }),
      ["out_of_scope"],
    ],
    ["완료", (ledger, _r, taskId) => ledger.completeTask(user, { taskId }), ["task_finished"]],
    ["취소", (ledger, _r, taskId) => ledger.cancelTask(user, { taskId }), ["task_finished"]],
    [
      "작업 보류",
      (ledger, requestId, taskId) => void ledger.placeHold(user, { requestId, taskId }),
      ["on_hold"],
    ],
    ["요청 보류", (ledger, requestId) => void ledger.placeHold(user, { requestId }), ["on_hold"]],
    [
      "끝내기로 정함",
      (ledger, requestId) => void ledger.setEnding(user, { requestId, endingReason: "withdrawn" }),
      ["must_stop"],
    ],
    [
      "요청을 닫음",
      (ledger, requestId) => ledger.closeRequest(user, { requestId, closedReason: "completed" }),
      ["request_closed", "task_finished"].slice(0, 1),
    ],
    [
      "맡긴 범위의 내용을 바꿈",
      (ledger, _r, _t, delegationId) =>
        void ledger.setDelegation(user, { delegationId, content: "바뀐 범위" }),
      ["delegation_changed"],
    ],
    [
      "거뒀다가 다시 맡김",
      (ledger, requestId, _t, delegationId) => {
        ledger.clearDelegation(user, { delegationId });
        ledger.setDelegation(user, { requestId, content: "다시 맡김", whole: true });
      },
      ["delegation_changed"],
    ],
  ];
  for (const [label, act, reasons] of cases) {
    const { ledger, requestId, taskId, delegationId, assign } = setup(t);
    const { id } = assign();
    act(ledger, requestId, taskId, delegationId);
    const [found] = ledger.listAssignments({ assignmentId: id });
    assert.deepEqual([found?.status, found?.unresumable], ["active", reasons], label);
    // 요청 조회와 진행 중인 배정 목록에도 그대로 나온다.
    assert.deepEqual(ledger.getRequest(requestId).assignments[0]?.unresumable, reasons, label);
    assert.deepEqual(
      ledger.listAssignments({ requestId }).map((one) => one.id),
      [id],
      label,
    );
  }
});

test("S42: 멈춰야 함은 끝나지 않은 작업에만 나온다. 완료나 취소한 작업은 끝남만, 되돌린 작업은 다시 멈춰야 함이 나오고, 보류는 따로 함께 나온다", (t) => {
  const { ledger, requestId, taskId, assign } = setup(t);
  const cancelled = ledger.addTask(coordination, {
    requestId,
    work: "취소할 작업",
    delegated: true,
  });
  const { id: doneAssignment } = assign();
  const { id: cancelledAssignment } = assign({}, cancelled.id);
  ledger.completeTask(user, { taskId });
  ledger.cancelTask(user, { taskId: cancelled.id });
  ledger.setEnding(user, { requestId, endingReason: "withdrawn" });
  const reasonsOf = (id: string) => ledger.listAssignments({ assignmentId: id })[0]?.unresumable;
  assert.deepEqual(reasonsOf(doneAssignment), ["task_finished"]);
  assert.deepEqual(reasonsOf(cancelledAssignment), ["task_finished"]);
  // 작업의 표시와 같다. 끝난 작업에는 표시가 없다.
  assert.equal(taskOf(ledger, requestId, taskId).display, null);

  ledger.placeHold(user, { requestId, taskId });
  assert.deepEqual(reasonsOf(doneAssignment), ["task_finished", "on_hold"]);
  ledger.updateTask(user, { taskId, status: "todo" });
  assert.deepEqual(reasonsOf(doneAssignment), ["on_hold", "must_stop"]);
  assert.equal(taskOf(ledger, requestId, taskId).display, "must_stop");
});

test("S42: 사유가 여럿이면 모두 나오고, 보류만 풀면 범위 밖이 남아 여전히 이어 갈 수 없다. 고른 작업만 바꾼 쓰기로는 남은 작업의 배정이 바뀌지 않는다", (t) => {
  const { ledger } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "고른 작업만 맡긴 요청" },
  });
  const kept = ledger.addTask(triage, { requestId, work: "남는 작업" });
  const dropped = ledger.addTask(triage, { requestId, work: "빠질 작업" });
  const { id: delegationId } = ledger.setDelegation(user, {
    requestId,
    content: "두 작업",
    whole: false,
    taskIds: [kept.id, dropped.id],
  });
  const keptAssignment = ledger.assignTask(coordination, assignmentFor(ledger, requestId, kept.id));
  const droppedAssignment = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, dropped.id),
  );
  const { id: holdId } = ledger.placeHold(user, { requestId, taskId: dropped.id });
  ledger.setDelegation(user, { delegationId, taskIds: [kept.id] });
  const reasonsOf = (id: string) => ledger.listAssignments({ assignmentId: id })[0]?.unresumable;
  assert.deepEqual(reasonsOf(droppedAssignment.id), ["out_of_scope", "on_hold"]);
  assert.deepEqual(reasonsOf(keptAssignment.id), []);
  ledger.releaseHold(user, { holdId });
  assert.deepEqual(reasonsOf(droppedAssignment.id), ["out_of_scope"]);
});

test("S42: 작업을 다른 요청으로 옮기거나 합친 뒤 떠난 요청에서 물려받은 보류는 그 작업의 배정만 막고, 원래 요청의 보류를 풀어도 남는다", (t) => {
  const { ledger } = openTestLedger(t);
  const make = (title: string) => {
    const { id: requestId } = ledger.createRequest(triage, { decided: { title } });
    const { id: taskId } = ledger.addTask(triage, { requestId, work: `${title}의 작업` });
    ledger.setDelegation(user, { requestId, content: "전체", whole: true });
    const { id: assignmentId } = ledger.assignTask(
      coordination,
      assignmentFor(ledger, requestId, taskId),
    );
    return { requestId, taskId, assignmentId };
  };
  const source = make("옮길 작업의 요청");
  const sourceStays = ledger.addTask(coordination, {
    requestId: source.requestId,
    work: "남는 작업",
    delegated: true,
  });
  const staysAssignment = ledger.assignTask(
    coordination,
    assignmentFor(ledger, source.requestId, sourceStays.id),
  );
  const target = make("받는 요청");
  const merged = make("합쳐질 요청");
  const reasonsOf = (id: string) => ledger.listAssignments({ assignmentId: id })[0]?.unresumable;

  // 원래 요청에 건 보류를 작업이 옮길 때 물려받는다.
  const { id: sourceHold } = ledger.placeHold(user, { requestId: source.requestId });
  ledger.moveTask(user, { taskId: source.taskId, toRequestId: target.requestId });
  const { id: mergedHold } = ledger.placeHold(user, { requestId: merged.requestId });
  ledger.mergeRequests(user, { fromRequestId: merged.requestId, intoRequestId: target.requestId });
  assert.deepEqual(
    [source, target, merged].map((one) => reasonsOf(one.assignmentId)),
    [["on_hold"], [], ["on_hold"]],
  );
  assert.deepEqual(reasonsOf(staysAssignment.id), ["on_hold"]);

  // 원래 요청의 보류를 풀면 남은 작업만 풀린다. 옮긴 작업이 물려받은 보류는 그대로다.
  ledger.releaseHold(user, { holdId: sourceHold });
  assert.deepEqual(reasonsOf(staysAssignment.id), []);
  assert.deepEqual(reasonsOf(source.assignmentId), ["on_hold"]);
  const holds = ledger.getRequest(target.requestId).holds;
  const holdOf = (taskId: string) => holds.find((hold) => hold.taskId === taskId)?.id;
  assert.ok(holdOf(source.taskId) !== undefined && holdOf(merged.taskId) !== undefined);
  assert.notEqual(holdOf(merged.taskId), mergedHold);
  // 물려받은 보류를 하나씩 풀면 그 보류가 막던 배정만 풀린다.
  ledger.releaseHold(user, { holdId: holdOf(source.taskId) ?? "", taskId: source.taskId });
  assert.deepEqual(
    [source, target, merged].map((one) => reasonsOf(one.assignmentId)),
    [[], [], ["on_hold"]],
  );
  ledger.releaseHold(user, { holdId: holdOf(merged.taskId) ?? "", taskId: merged.taskId });
  assert.deepEqual(reasonsOf(merged.assignmentId), []);
});

test("listAssignments는 진행 중인 배정을 만든 순서로 돌려주고, 요청과 작업으로 거를 수 있다", (t) => {
  const { ledger, requestId, taskId, assign } = setup(t);
  const other = ledger.addTask(coordination, { requestId, work: "다른 작업", delegated: true });
  const first = assign();
  const second = assign({ teammate: tester }, other.id);
  const elsewhere = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  assert.deepEqual(
    ledger.listAssignments().map((one) => one.id),
    [first.id, second.id],
  );
  assert.deepEqual(
    ledger.listAssignments({ taskId }).map((one) => one.id),
    [first.id],
  );
  assert.deepEqual(ledger.listAssignments({ requestId: elsewhere.id }), []);
  assert.deepEqual(ledger.listAssignments({ assignmentId: "assignment-none" }), []);
  // 옮기기 전에 그 배정에 지시와 보고, 그 작업에 확인 내용을 남긴다.
  const { id: supplement } = ledger.addInstruction(coordination, {
    assignmentId: second.id,
    kind: "supplement",
    content: "영수증도 봐 주세요",
  });
  const {
    artifactIds: [artifactId = ""],
  } = ledger.addReport(coordination, {
    id: "report-moved",
    assignmentId: second.id,
    kind: "result",
    content: "끝냈다",
    artifacts: [{ title: "결과", content: "건 1~3" }],
  });
  const { id: checkId } = ledger.recordCheck(verifier, {
    taskId: other.id,
    verdict: "met",
    evidence: [{ kind: "artifact", artifactId }],
  });
  // 작업을 옮기면 배정이 따라가 옮겨 간 요청으로 조회되고, 예전 요청에서 쌓인 배정·지시·보고·확인 내용의 이력도 나온다.
  ledger.moveTask(user, { taskId: other.id, toRequestId: elsewhere.id });
  assert.deepEqual(
    ledger.listAssignments({ requestId: elsewhere.id }).map((one) => one.id),
    [second.id],
  );
  const history = (requestId: string) =>
    ledger
      .getRequest(requestId)
      .changes.filter((change) =>
        ["assignment", "instruction", "report", "check"].includes(change.target.kind),
      )
      .map((change) => [change.target.kind, change.target.id]);
  assert.deepEqual(history(elsewhere.id), [
    ["assignment", second.id],
    ["instruction", second.instructionId],
    ["instruction", supplement],
    ["report", "report-moved"],
    ["check", checkId],
  ]);
});

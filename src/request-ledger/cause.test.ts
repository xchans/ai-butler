// 작업 28(원인과 함께 남기는 쓰기)의 완료 조건을 확인한다. S45.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { Actor, Ledger, LedgerErrorCode } from "./index.ts";
import {
  assignmentDetail,
  assignmentFor,
  coordination,
  givenDirection,
  lastWriteSeq,
  me,
  openTestLedger,
  rejectsWith,
  triage,
  user,
  verifier,
} from "./test-support.ts";

function setup(t: TestContext) {
  const { ledger, clock } = openTestLedger(t);
  const { id: requestId } = ledger.createRequest(triage, {
    decided: { title: "3월 결제 중복 청구" },
  });
  const { id: taskId } = ledger.addTask(triage, { requestId, work: "결제 내역 수정" });
  ledger.setDelegation(user, { requestId, content: "결제 내역 수정", whole: true });
  const { id: assignmentId } = ledger.assignTask(
    coordination,
    assignmentFor(ledger, requestId, taskId),
  );
  return { ledger, clock, requestId, taskId, assignmentId };
}

/** 원장에 쌓인 지시, 확인할 사항, 알릴 일의 수. */
function counts(ledger: Ledger, requestId: string) {
  const view = ledger.getRequest(requestId);
  return {
    instructions: view.assignments.flatMap((assignment) => assignment.instructions).length,
    openItems: view.openItems.length,
    notices: ledger.listNotices({ requestId }).length,
    changes: ledger.changesSince(0).length,
  };
}

test("S45: 같은 원인으로 addInstruction을 두 번 부르면 지시는 하나이고, 두 번째는 내용이 달라도 있던 것이 새로 만든 것이 아니라는 표시와 함께 돌아온다", (t) => {
  const { ledger, requestId, assignmentId } = setup(t);
  const first = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "status_check",
    content: "어디까지 했나요?",
    cause: "check:9:30",
  });
  const seq = lastWriteSeq(ledger);
  assert.deepEqual(first, {
    id: first.id,
    created: true,
    bundle: {
      writeSeq: seq,
      instructions: [first.id],
      openItems: [],
      notices: [],
      tasks: [],
      plans: [],
    },
  });
  const before = counts(ledger, requestId);
  const again = ledger.addInstruction(coordination, {
    assignmentId,
    kind: "supplement",
    content: "다른 내용",
    cause: "check:9:30",
  });
  assert.deepEqual(again, { ...first, created: false });
  assert.deepEqual(counts(ledger, requestId), before);
  // 원인은 지시와 함께 조회된다.
  assert.equal(assignmentDetail(ledger, assignmentId).instructions.at(-1)?.cause, "check:9:30");
  assert.equal(
    ledger.listAssignments({ assignmentId })[0]?.instructions.at(-1)?.cause,
    "check:9:30",
  );
  const entry = ledger
    .getRequest(requestId)
    .changes.find((change) => change.target.id === first.id);
  assert.deepEqual(entry?.after, {
    assignmentId,
    kind: "status_check",
    reportId: null,
    cited: [],
    cause: "check:9:30",
  });

  // 지시를 남긴 배정이 끝난 뒤에 다시 불러도 거부되지 않고 있던 지시가 돌아온다.
  ledger.requestStop(coordination, { assignmentId, kind: "stop", reasons: ["scope_change"] });
  ledger.stopAssignment(coordination, { assignmentId });
  const afterStop = counts(ledger, requestId);
  assert.deepEqual(
    ledger.addInstruction(coordination, {
      assignmentId,
      kind: "status_check",
      content: "어디까지 했나요?",
      cause: "check:9:30",
    }),
    { ...first, created: false },
  );
  assert.deepEqual(counts(ledger, requestId), afterStop);
  // 원인이 없으면 새로 쓸 때의 검사를 해서 거부된다.
  assert.throws(
    () => ledger.addInstruction(coordination, { assignmentId, kind: "status_check", content: "x" }),
    rejectsWith("assignment_not_active"),
  );
});

// 1회차 리뷰에서 더했다. 앞 테스트는 중단만 다뤄서, 끝낸 배정에서만 다시 부르기를 거부하는 구현을 잡지 못했다.
test("S45: 지시를 남긴 배정을 끝낸 뒤에도 중단한 뒤에도 같은 원인으로 다시 부르면 있던 지시가 새로 만든 것이 아니라는 표시와 함께 돌아온다", (t) => {
  for (const how of ["endAssignment", "stopAssignment"] as const) {
    const { ledger, requestId, assignmentId } = setup(t);
    const first = ledger.addInstruction(coordination, {
      assignmentId,
      kind: "status_check",
      content: "어디까지 했나요?",
      cause: "check:9:30",
    });
    assert.equal(first.created, true, how);
    ledger.requestStop(coordination, {
      assignmentId,
      kind: how === "endAssignment" ? "end" : "stop",
      reasons: ["scope_change"],
    });
    ledger[how](coordination, { assignmentId });
    assert.equal(
      ledger.listAssignments({ assignmentId })[0]?.status,
      how === "endAssignment" ? "ended" : "stopped",
      how,
    );
    const before = counts(ledger, requestId);
    assert.deepEqual(
      ledger.addInstruction(coordination, {
        assignmentId,
        kind: "supplement",
        content: "다른 내용",
        cause: "check:9:30",
      }),
      { ...first, created: false },
      how,
    );
    assert.deepEqual(counts(ledger, requestId), before, how);
  }
});

// 1회차 리뷰에서 더했다. 원인을 받는 네 함수 가운데 recordPlan이 아래 테스트에서 빠져 있었다.
test("S45: 원인을 적지 않은 recordPlan은 같은 기준과 답, 빈 결과로 다시 불러도 부를 때마다 새 기록을 만든다", (t) => {
  const { ledger, requestId } = setup(t);
  const basisSeq = ledger.getRequest(requestId).planBasisSeq;
  const one = ledger.recordPlan(coordination, { requestId, basisSeq, answers: [] });
  const two = ledger.recordPlan(coordination, { requestId, basisSeq, answers: [] });
  assert.notEqual(one.id, two.id);
  assert.deepEqual([one.created, two.created], [true, true]);
  assert.deepEqual(
    ledger.getRequest(requestId).plans.map((plan) => [plan.id, plan.basisSeq, plan.outcome]),
    [
      [one.id, basisSeq, { tasks: [], openItemId: null }],
      [two.id, basisSeq, { tasks: [], openItemId: null }],
    ],
  );
});

test("S45: 원인을 적지 않은 쓰기는 부를 때마다 새로 만든다", (t) => {
  const { ledger, requestId, assignmentId } = setup(t);
  const calls: [string, () => { id: string; created: boolean }][] = [
    [
      "addInstruction",
      () =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind: "status_check",
          content: "어디까지?",
        }),
    ],
    [
      "raiseOpenItem",
      () => ledger.raiseOpenItem(coordination, { requestId, kind: "question", content: "물음" }),
    ],
    [
      "addNotice",
      () => ledger.addNotice(coordination, { requestId, kind: "my_turn", content: "차례" }),
    ],
  ];
  for (const [label, call] of calls) {
    const one = call();
    const two = call();
    assert.notEqual(one.id, two.id, label);
    assert.deepEqual([one.created, two.created], [true, true], label);
  }
});

test("S45: 한 원인으로 남긴 묶음은 어느 함수로 다시 불러도 새로 만들지 않고 그 묶음이 돌아온다", (t) => {
  type Call = (
    ledger: Ledger,
    kit: { requestId: string; assignmentId: string },
  ) => {
    id: string;
    created: boolean;
  };
  const calls: [string, Call][] = [
    [
      "addInstruction",
      (ledger, { assignmentId }) =>
        ledger.addInstruction(coordination, {
          assignmentId,
          kind: "status_check",
          content: "어디까지?",
          cause: "c",
        }),
    ],
    [
      "raiseOpenItem",
      (ledger, { requestId }) =>
        ledger.raiseOpenItem(coordination, {
          requestId,
          kind: "question",
          content: "물음",
          cause: "c",
        }),
    ],
    [
      "addNotice",
      (ledger, { requestId }) =>
        ledger.addNotice(coordination, { requestId, kind: "my_turn", content: "차례", cause: "c" }),
    ],
  ];
  for (const [firstLabel, firstCall] of calls) {
    for (const [againLabel, againCall] of calls) {
      const label = `${firstLabel} 뒤 ${againLabel}`;
      const kit = setup(t);
      const made = firstCall(kit.ledger, kit);
      const before = counts(kit.ledger, kit.requestId);
      const again = againCall(kit.ledger, kit);
      assert.deepEqual([again.id, again.created], [made.id, false], label);
      assert.deepEqual(counts(kit.ledger, kit.requestId), before, label);
    }
  }
});

test("S45: 확인할 사항과 알릴 일을 한 쓰기로 남기고, 같은 원인으로 다시 부르면 둘 다 늘지 않으며, 알릴 일이 어긋나면 확인할 사항도 남지 않는다", (t) => {
  const { ledger, requestId, taskId } = setup(t);
  const input = {
    requestId,
    taskId,
    kind: "question",
    content: "환불까지 할까요?",
    cause: "report:q1",
    notice: { kind: "open_item", content: "물어볼 것이 생겼어요" },
  } as const;
  const before = counts(ledger, requestId);
  assert.throws(
    () =>
      ledger.raiseOpenItem(coordination, {
        ...input,
        notice: { kind: "letter" as never, content: "x" },
      }),
    rejectsWith("invalid_argument"),
  );
  assert.throws(
    () =>
      ledger.raiseOpenItem(coordination, { ...input, notice: { kind: "open_item", content: " " } }),
    rejectsWith("invalid_argument"),
  );
  // 확인할 사항이 어긋나도 알릴 일은 남지 않는다.
  assert.throws(
    () =>
      ledger.raiseOpenItem(coordination, {
        ...input,
        kind: "mismatch",
        teammate: { kind: "agent" } as never,
      }),
    rejectsWith("invalid_argument"),
  );
  assert.deepEqual(counts(ledger, requestId), before);

  const made = ledger.raiseOpenItem(coordination, input);
  const seq = lastWriteSeq(ledger);
  const [notice] = ledger.listNotices({ requestId });
  assert.deepEqual(made.bundle, {
    writeSeq: seq,
    instructions: [],
    openItems: [made.id],
    notices: [notice?.id],
    tasks: [],
    plans: [],
  });
  assert.deepEqual(
    [notice?.openItemId, notice?.taskId, notice?.kind, notice?.content],
    [made.id, taskId, "open_item", "물어볼 것이 생겼어요"],
  );
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .changes.filter((change) => change.writeSeq === seq)
      .map((change) => change.target.kind),
    ["open_item", "notice"],
  );
  assert.equal(ledger.getRequest(requestId).openItems[0]?.cause, "report:q1");
  const after = counts(ledger, requestId);
  assert.deepEqual(ledger.raiseOpenItem(coordination, input), { ...made, created: false });
  assert.deepEqual(counts(ledger, requestId), after);
});

test("S45: 같은 원인의 묶음이 있으면 네 함수 모두 쓰는 주체와 원인만 확인하고 다른 항목은 모양도 보지 않는다. 그 묶음을 거둔 뒤 같은 입력으로 다시 부르면 거부된다", (t) => {
  type Kit = ReturnType<typeof setup>;
  type Name = "addInstruction" | "raiseOpenItem" | "addNotice" | "recordPlan";
  // 없어진 항목과 모양이 어긋난 항목이 함께 든 입력. 새로 쓸 때라면 모두 거부된다.
  const malformed = (kit: Kit, name: Name, cause: unknown, actor: Actor = coordination) => {
    const { ledger, requestId, assignmentId } = kit;
    const extra = { cause, obsolete: true };
    switch (name) {
      case "addInstruction":
        return ledger.addInstruction(actor, { assignmentId, kind: "nope", ...extra } as never);
      case "raiseOpenItem":
        return ledger.raiseOpenItem(actor, { requestId, kind: "nope", ...extra } as never);
      case "addNotice":
        return ledger.addNotice(actor, { requestId, content: 5, ...extra } as never);
      case "recordPlan":
        return ledger.recordPlan(actor, { requestId, basisSeq: "x", ...extra } as never);
    }
  };
  const raise = ({ ledger, requestId }: Kit, cause: string) =>
    ledger.raiseOpenItem(coordination, { requestId, kind: "question", content: "물음", cause });
  const names: Name[] = ["addInstruction", "raiseOpenItem", "addNotice", "recordPlan"];
  for (const name of names) {
    const kit = setup(t);
    const { ledger, requestId } = kit;
    const live = raise(kit, "report:live");
    const before = counts(ledger, requestId);
    const again = malformed(kit, name, "report:live");
    assert.deepEqual([again.id, again.created], [live.id, false], name);
    assert.deepEqual(counts(ledger, requestId), before, name);
    // 쓰는 주체와 원인은 다시 부를 때도 확인한다.
    const misuse: [string, () => unknown, LedgerErrorCode][] = [
      ["원인의 모양이 어긋남", () => malformed(kit, name, 5), "invalid_argument"],
      [
        "인자가 객체가 아님",
        () => (ledger[name] as (a: Actor, i: unknown) => unknown)(coordination, []),
        "invalid_argument",
      ],
    ];
    if (name !== "addNotice") {
      misuse.push([
        "사용자의 쓰기",
        () => malformed(kit, name, "report:live", user),
        "requires_assistant",
      ]);
    }
    for (const [label, call, code] of misuse) {
      assert.throws(call, rejectsWith(code), `${name}: ${label}`);
    }
    assert.deepEqual(counts(ledger, requestId), before, name);

    // 묶음의 확인할 사항을 모두 거두면 새로 쓰는 것이고, 같은 입력은 새로 쓸 때의 검사로 거부된다.
    const gone = raise(kit, "report:gone");
    ledger.voidOpenItem(coordination, { openItemId: gone.id, reason: "보고가 철회됐다" });
    const voided = counts(ledger, requestId);
    assert.throws(() => malformed(kit, name, "report:gone"), rejectsWith("invalid_argument"), name);
    assert.deepEqual(counts(ledger, requestId), voided, name);
  }
});

test("S45: 묶음의 확인할 사항을 모두 거둔 뒤 같은 원인으로 다시 부르면 새로 만들어지고 거둔 것은 이력으로 남는다. 사용자가 답해 풀린 것이면 새로 만들지 않는다", (t) => {
  type Settle = "voided" | "answered" | "voided_then_reraised";
  type Again = "raiseOpenItem" | "addNotice" | "addInstruction";
  const cases: [Settle, Again, boolean][] = [
    ["voided", "raiseOpenItem", true],
    ["voided", "addNotice", true],
    ["voided", "addInstruction", true],
    ["answered", "raiseOpenItem", false],
    ["answered", "addNotice", false],
    ["answered", "addInstruction", false],
    ["voided_then_reraised", "raiseOpenItem", false],
  ];
  for (const [settle, againWith, recreated] of cases) {
    const label = `${settle}, ${againWith}`;
    const { ledger, clock, requestId, assignmentId } = setup(t);
    const raise = () =>
      ledger.raiseOpenItem(coordination, {
        requestId,
        kind: "question",
        content: "환불까지 할까요?",
        cause: "report:q1",
        notice: { kind: "open_item", content: "물어볼 것이 생겼어요" },
      });
    const first = raise();
    if (settle === "answered") {
      ledger.resolveOpenItem(user, { openItemId: first.id, answer: "아니요" });
    } else {
      ledger.voidOpenItem(coordination, { openItemId: first.id, reason: "보고가 철회됐다" });
    }
    if (settle === "voided_then_reraised") {
      // 거둔 뒤 새로 만든 묶음이 풀리지 않은 채 있으면 다시 만들지 않는다.
      raise();
    }
    const before = counts(ledger, requestId);
    // 시계가 뒤로 간 뒤에 다시 부른다.
    clock.set("08:00");
    const again =
      againWith === "raiseOpenItem"
        ? raise()
        : againWith === "addNotice"
          ? ledger.addNotice(coordination, {
              requestId,
              kind: "my_turn",
              content: "차례",
              cause: "report:q1",
            })
          : ledger.addInstruction(coordination, {
              assignmentId,
              kind: "status_check",
              content: "어디까지?",
              cause: "report:q1",
            });
    assert.equal(again.created, recreated, label);
    const after = counts(ledger, requestId);
    if (recreated) {
      assert.notEqual(again.id, first.id, label);
      assert.equal(again.bundle.writeSeq, lastWriteSeq(ledger), label);
      // 거둔 것은 이력으로 남는다.
      assert.equal(
        ledger.getRequest(requestId).openItems.find((item) => item.id === first.id)?.state,
        "voided",
        label,
      );
      assert.ok(after.changes > before.changes, label);
      // 새로 만든 묶음이 그 원인의 가장 나중 묶음이다. 쓰기 순번으로 가리고 시각으로 가리지 않는다.
      const third = ledger.addNotice(coordination, {
        requestId,
        kind: "my_turn",
        content: "x",
        cause: "report:q1",
      });
      assert.deepEqual(
        [third.id, third.created, third.bundle.writeSeq],
        [again.id, false, again.bundle.writeSeq],
        label,
      );
    } else {
      assert.deepEqual(after, before, label);
    }
  }
});

test("S45: 원인을 적을 수 있는 쓰기와 적는 주체", (t) => {
  const { ledger, requestId, assignmentId } = setup(t);
  const calls: [string, Actor, () => unknown, LedgerErrorCode | null][] = [
    [
      "사용자가 알릴 일에 원인",
      user,
      () => ledger.addNotice(user, { requestId, kind: "my_turn", content: "x", cause: "c" }),
      "requires_assistant",
    ],
    [
      "사용자가 확인할 사항에 원인",
      user,
      () => ledger.raiseOpenItem(user, { requestId, kind: "question", content: "x", cause: "c" }),
      "requires_assistant",
    ],
    [
      "사용자가 지시에 원인",
      user,
      () =>
        ledger.addInstruction(user, {
          assignmentId,
          kind: "status_check",
          content: "x",
          cause: "c",
        }),
      "requires_assistant",
    ],
    [
      "빈 원인",
      coordination,
      () =>
        ledger.addNotice(coordination, { requestId, kind: "my_turn", content: "x", cause: " " }),
      "invalid_argument",
    ],
    [
      "글자열이 아닌 원인",
      coordination,
      () =>
        ledger.addNotice(coordination, {
          requestId,
          kind: "my_turn",
          content: "x",
          cause: 3 as never,
        }),
      "invalid_argument",
    ],
    [
      "다른 모듈의 원인",
      verifier,
      () => ledger.addNotice(verifier, { requestId, kind: "my_turn", content: "x", cause: "c" }),
      null,
    ],
  ];
  for (const [label, , call, code] of calls) {
    const before = ledger.changesSince(0).length;
    if (code === null) {
      assert.doesNotThrow(call, label);
    } else {
      assert.throws(call, rejectsWith(code), label);
      assert.equal(ledger.changesSince(0).length, before, label);
    }
  }
  // 원인은 글자열 전체가 열쇠다. 모듈이 달라도 같은 원인이면 같은 묶음이다.
  const again = ledger.addNotice(coordination, {
    requestId,
    kind: "my_turn",
    content: "y",
    cause: "c",
  });
  assert.equal(again.created, false);
  const other = ledger.addNotice(coordination, {
    requestId,
    kind: "my_turn",
    content: "y",
    cause: "c ",
  });
  assert.equal(other.created, true);
});

test("S45: 확인할 사항과 알릴 일의 내용과 선택지는 단독으로 남기든 다른 쓰기와 함께 남기든 변경 이력의 어느 건에도 옮겨 적지 않고, 원래 줄에서 조회된다", (t) => {
  const { ledger, requestId, taskId } = setup(t);
  const words = {
    alone: "단독 질문-고유문구-가",
    optionA: "선택지-고유문구-나",
    optionB: "선택지-고유문구-다",
    notice: "단독 알릴 일-고유문구-라",
    withNotice: "알릴 일과 함께 남긴 질문-고유문구-마",
    attached: "질문과 함께 남긴 알릴 일-고유문구-바",
    planQuestion: "판단의 질문-고유문구-사",
    planNotice: "판단의 알릴 일-고유문구-아",
    holdNotice: "보류 풀기의 알릴 일-고유문구-자",
    doneNotice: "완료의 알릴 일-고유문구-차",
  };
  const alone = ledger.raiseOpenItem(coordination, {
    requestId,
    kind: "question",
    content: words.alone,
    options: [words.optionA, words.optionB],
  });
  ledger.addNotice(coordination, { requestId, kind: "my_turn", content: words.notice });
  ledger.raiseOpenItem(coordination, {
    requestId,
    taskId,
    kind: "question",
    content: words.withNotice,
    notice: { kind: "open_item", content: words.attached },
  });
  ledger.recordPlan(coordination, {
    requestId,
    basisSeq: ledger.getRequest(requestId).planBasisSeq,
    answers: [],
    question: { content: words.planQuestion, options: [words.optionA] },
    notice: { kind: "open_item", content: words.planNotice },
  });
  const { id: holdId } = ledger.placeHold(user, { requestId, taskId });
  ledger.releaseHold(user, { holdId, notice: { kind: "my_turn", content: words.holdNotice } });
  ledger.completeTask(user, {
    taskId,
    notice: { kind: "verified_result", content: words.doneNotice },
  });

  const changes = ledger.changesSince(0);
  const written = JSON.stringify(changes);
  for (const [label, text] of Object.entries(words)) {
    assert.equal(written.includes(text), false, label);
  }
  // 건에는 종류와 대상, 가리키는 것만 남는다.
  const raised = changes.find((change) => change.target.id === alone.id);
  assert.deepEqual(Object.keys(raised?.after ?? {}).sort(), [
    "kind",
    "raisedAt",
    "requestId",
    "taskId",
  ]);
  for (const change of changes.filter((one) => one.target.kind === "notice")) {
    assert.deepEqual(
      Object.keys(change.after ?? {}).filter((key) => key === "content" || key === "options"),
      [],
    );
  }
  // 내용과 선택지는 원래 줄에서 조회된다.
  const view = ledger.getRequest(requestId);
  assert.deepEqual(
    view.openItems.map((item) => [item.content, item.options]),
    [
      [words.alone, [words.optionA, words.optionB]],
      [words.withNotice, null],
      [words.planQuestion, [words.optionA]],
    ],
  );
  assert.deepEqual(
    ledger.listNotices({ requestId }).map((notice) => notice.content),
    [words.notice, words.attached, words.planNotice, words.holdNotice, words.doneNotice],
  );
});

test("S45: 작업을 완료로 쓰면서 알릴 일을 함께 남기면 한 쓰기로 저장되고, 완료가 거부되거나 알릴 일만 어긋나도 둘 다 남지 않는다", (t) => {
  const { ledger, requestId, taskId } = setup(t);
  const notice = { kind: "verified_result", content: "수정이 끝났어요" } as const;
  const before = counts(ledger, requestId);
  const rejected: [string, () => unknown, LedgerErrorCode][] = [
    [
      "알릴 일의 종류가 어긋남",
      () => ledger.completeTask(user, { taskId, notice: { kind: "x" as never, content: "y" } }),
      "invalid_argument",
    ],
    [
      "알릴 일의 내용이 없음",
      () => ledger.completeTask(user, { taskId, notice: { kind: "closed", content: "" } }),
      "invalid_argument",
    ],
    [
      "알릴 일에 항목이 더 있음",
      () =>
        ledger.completeTask(user, { taskId, notice: { ...notice, openItemId: "item-1" } as never }),
      "invalid_argument",
    ],
    [
      "비서가 근거 없이 완료",
      () => ledger.completeTask(coordination, { taskId, notice }),
      "evidence_required",
    ],
  ];
  for (const [label, call, code] of rejected) {
    assert.throws(call, rejectsWith(code), label);
  }
  assert.deepEqual(counts(ledger, requestId), before);
  assert.equal(ledger.getRequest(requestId).tasks[0]?.status, "todo");

  ledger.completeTask(user, { taskId, notice });
  const seq = lastWriteSeq(ledger);
  const [stored] = ledger.listNotices({ requestId });
  assert.deepEqual(
    [stored?.taskId, stored?.openItemId, stored?.kind, stored?.content],
    [taskId, null, "verified_result", "수정이 끝났어요"],
  );
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .changes.filter((change) => change.writeSeq === seq)
      .map((change) => [change.action, change.target.kind]),
    [
      ["completeTask", "task"],
      ["completeTask", "notice"],
    ],
  );
  // 이미 끝난 작업을 다시 완료로 쓰면 거부되고 알릴 일도 남지 않는다.
  const after = counts(ledger, requestId);
  assert.throws(() => ledger.completeTask(user, { taskId, notice }));
  assert.deepEqual(counts(ledger, requestId), after);
});

test("S45: 보류를 풀면서 알릴 일을 함께 남기면 한 쓰기로 저장되고, 풀기가 거부되거나 알릴 일만 어긋나도 둘 다 남지 않는다", (t) => {
  const { ledger, requestId, taskId } = setup(t);
  const { id: onRequest } = ledger.placeHold(user, { requestId });
  const { id: onTask } = ledger.placeHold(user, { requestId, taskId });
  const notice = { kind: "my_turn", content: "다시 진행해요" } as const;
  const before = counts(ledger, requestId);
  const rejected: [string, () => unknown, LedgerErrorCode][] = [
    [
      "알릴 일만 어긋남",
      () =>
        ledger.releaseHold(user, { holdId: onTask, notice: { kind: "x" as never, content: "y" } }),
      "invalid_argument",
    ],
    [
      "요청의 보류를 작업에서 풂",
      () => ledger.releaseHold(user, { holdId: onRequest, taskId, notice }),
      "hold_not_on_task",
    ],
    [
      "재개 조건이 없는 보류를 비서가 풂",
      () => ledger.releaseHold(coordination, { holdId: onTask, notice }),
      "hold_without_resume_condition",
    ],
  ];
  for (const [label, call, code] of rejected) {
    assert.throws(call, rejectsWith(code), label);
  }
  assert.deepEqual(counts(ledger, requestId), before);
  assert.equal(ledger.getRequest(requestId).holds.length, 2);

  ledger.releaseHold(user, { holdId: onTask, notice });
  const taskSeq = lastWriteSeq(ledger);
  ledger.releaseHold(user, {
    holdId: onRequest,
    notice: { kind: "my_turn", content: "요청을 다시 진행해요" },
  });
  const requestSeq = lastWriteSeq(ledger);
  assert.deepEqual(
    ledger.listNotices({ requestId }).map((one) => [one.taskId, one.content]),
    [
      [taskId, "다시 진행해요"],
      [null, "요청을 다시 진행해요"],
    ],
  );
  const changes = ledger.getRequest(requestId).changes;
  for (const seq of [taskSeq, requestSeq]) {
    assert.deepEqual(
      changes
        .filter((change) => change.writeSeq === seq)
        .map((change) => [change.action, change.target.kind]),
      [
        ["releaseHold", "hold"],
        ["releaseHold", "notice"],
      ],
    );
  }
});

test("S45: 완료나 보류 풀기와 함께 남기는 알릴 일은 같은 요청의 다른 작업을 대상으로 적을 수 있고, 다른 요청의 작업이나 없는 작업이면 둘 다 남지 않는다", (t) => {
  const { ledger, requestId, taskId: prerequisite } = setup(t);
  // 사용자의 작업은 선행 작업이 끝나야 진행할 수 있다.
  const { id: mine } = ledger.addTask(triage, {
    requestId,
    work: "환불 승인 서명",
    assignee: me,
    dependsOn: [prerequisite],
  });
  const { id: otherRequest } = ledger.createRequest(triage, { decided: { title: "다른 요청" } });
  const { id: foreign } = ledger.addTask(triage, { requestId: otherRequest, work: "다른 일" });
  const notice = { kind: "my_turn", content: "이제 서명할 수 있어요" } as const;
  const { id: holdOnPrerequisite } = ledger.placeHold(user, { requestId, taskId: prerequisite });
  const before = counts(ledger, requestId);
  const rejected: [string, () => unknown, LedgerErrorCode][] = [
    [
      "완료: 다른 요청의 작업",
      () =>
        ledger.completeTask(user, { taskId: prerequisite, notice: { ...notice, taskId: foreign } }),
      "task_not_in_request",
    ],
    [
      "완료: 없는 작업",
      () =>
        ledger.completeTask(user, {
          taskId: prerequisite,
          notice: { ...notice, taskId: "task-none" },
        }),
      "task_not_found",
    ],
    [
      "보류 풀기: 다른 요청의 작업",
      () =>
        ledger.releaseHold(user, {
          holdId: holdOnPrerequisite,
          notice: { ...notice, taskId: foreign },
        }),
      "task_not_in_request",
    ],
    [
      "확인할 사항과 함께 남기는 알릴 일에는 대상 작업을 적지 않는다",
      () =>
        ledger.raiseOpenItem(coordination, {
          requestId,
          kind: "question",
          content: "물음",
          notice: { kind: "open_item", content: "물어요", taskId: mine } as never,
        }),
      "invalid_argument",
    ],
  ];
  for (const [label, call, code] of rejected) {
    assert.throws(call, rejectsWith(code), label);
  }
  assert.deepEqual(counts(ledger, requestId), before);
  assert.equal(ledger.getRequest(requestId).holds.length, 1);

  ledger.releaseHold(user, { holdId: holdOnPrerequisite, notice: { ...notice, taskId: mine } });
  ledger.completeTask(user, { taskId: prerequisite, notice: { ...notice, taskId: mine } });
  const seq = lastWriteSeq(ledger);
  // 대상 작업을 적지 않으면 완료한 작업이나 보류의 대상에 단다. null로 적어도 같다.
  const { id: holdOnMine } = ledger.placeHold(user, { requestId, taskId: mine });
  ledger.releaseHold(user, { holdId: holdOnMine, notice: { ...notice, taskId: null } });
  assert.deepEqual(
    ledger.listNotices({ requestId }).map((one) => [one.taskId, one.openItemId, one.kind]),
    [
      [mine, null, "my_turn"],
      [mine, null, "my_turn"],
      [mine, null, "my_turn"],
    ],
  );
  const view = ledger.getRequest(requestId);
  assert.equal(view.tasks.find((task) => task.id === prerequisite)?.status, "done");
  assert.deepEqual(
    view.changes
      .filter((change) => change.writeSeq === seq)
      .map((change) => [
        change.action,
        change.target.kind,
        (change.after as { taskId?: string } | null)?.taskId,
      ]),
    [
      ["completeTask", "task", undefined],
      ["completeTask", "notice", mine],
    ],
  );
});

test("S45: 원인으로 남긴 전달 지시를 같은 원인으로 다시 부르면 이미 전달했어도 거부하지 않고 있던 지시가 돌아온다", (t) => {
  const { ledger, requestId, taskId, assignmentId } = setup(t);
  const delivers = givenDirection(ledger, requestId, taskId);
  const input = {
    assignmentId,
    kind: "relay",
    content: "전합니다",
    delivers,
    cause: "direction:1",
  } as const;
  const first = ledger.addInstruction(coordination, input);
  const again = ledger.addInstruction(coordination, input);
  assert.deepEqual(again, { ...first, created: false });
  // 원인 없이 다시 전달하면 이미 전달한 것이라 거부된다.
  assert.throws(
    () => ledger.addInstruction(coordination, { ...input, cause: null }),
    rejectsWith("relay_not_deliverable"),
  );
});

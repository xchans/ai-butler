// 작업 31(첫 버전 시나리오). 한 대화에서 맡긴 두 요청을 팀원들이 병렬로 처리하는 첫 버전 사례를 원장의 공개 계약만으로
// 처음부터 끝까지 재현한다(S33). 사례 문서의 "한 대화에서 맡긴 두 가지 일"이 원문이고, 어긋나면 S33의 문장을 따른다.
// 이름, 본문, 식별자, 경로는 모두 지어낸 것이다.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Actor,
  type AssignTaskInput,
  type EvidenceInput,
  type Ledger,
  LedgerError,
  openLedger,
  type Party,
  type Permit,
  type RequestView,
} from "../src/request-ledger/index.ts";

const user: Actor = { kind: "user", via: "skill" };
const triage: Actor = { kind: "assistant", module: "intake-triage" };
const coordination: Actor = { kind: "assistant", module: "coordination" };
const verifier: Actor = { kind: "assistant", module: "progress-verification" };
const connector: Actor = { kind: "assistant", module: "channel-connectors" };

const me: Party = { kind: "user" };
/** 결제 오류를 Jira에 올린 CS팀 담당자. 첫 요청의 결과를 알릴 사람이다. */
const csAgent: Party = { kind: "person", name: "윤가람", source: "slack", externalId: "U0FV0001" };
/** 조사를 맡는 팀원과 리포트를 맡는 팀원. 명부의 에이전트다. */
const investigator: Party = {
  kind: "agent",
  name: "조사 담당",
  source: "teammates",
  externalId: "tm-fv-investigator",
};
const writer: Party = {
  kind: "agent",
  name: "리포트 담당",
  source: "teammates",
  externalId: "tm-fv-writer",
};

/** 조사 팀원이 승인을 받아야 하는 허용 항목. */
const PROD_DB_READ = { permitId: "permit-fv-prod-db-read", version: 2 } as const;
const LOG_READ: Permit = {
  permitId: "permit-fv-log-read",
  version: 1,
  basis: { kind: "grant", id: "grant-fv-1" },
};
const SHEET_WRITE: Permit = {
  permitId: "permit-fv-sheet-write",
  version: 4,
  basis: { kind: "grant", id: "grant-fv-2" },
};

function at(hhmm: string): string {
  return `2026-05-11T${hhmm}:00Z`;
}

function rejectedWith(code: string, fields?: readonly string[]): (error: unknown) => boolean {
  return (error) => {
    if (!(error instanceof LedgerError) || error.code !== code) {
      return false;
    }
    if (fields !== undefined) {
      assert.deepEqual([...error.fields].sort(), [...fields].sort());
    }
    return true;
  };
}

function taskOf(view: RequestView, taskId: string) {
  const task = view.tasks.find((candidate) => candidate.id === taskId);
  assert.ok(task, `작업 ${taskId}가 요청 조회에 없다`);
  return task;
}

function assignmentOf(view: RequestView, assignmentId: string) {
  const assignment = view.assignments.find((candidate) => candidate.id === assignmentId);
  assert.ok(assignment, `배정 ${assignmentId}가 요청 조회에 없다`);
  return assignment;
}

/** 그 작업이 지금 따르는 맡긴 범위를 보고 배정의 인자를 짓는다. `coordination`이 배정하기 전에 하는 일이다. */
function assignmentInput(
  ledger: Ledger,
  requestId: string,
  taskId: string,
  rest: Omit<AssignTaskInput, "taskId" | "delegationId" | "delegationContentSeq">,
): AssignTaskInput {
  const view = ledger.getRequest(requestId);
  const delegation = view.delegations.find(
    (candidate) => candidate.id === taskOf(view, taskId).delegationId,
  );
  return {
    taskId,
    delegationId: delegation?.id ?? "delegation-fv-none",
    delegationContentSeq: delegation?.contentSeq ?? 0,
    ...rest,
  };
}

test("S33: 한 대화에서 맡긴 두 요청을 서로 다른 팀원이 병렬로 처리하고, 승인과 보완을 거쳐 리포트는 닫히고 결제 오류는 회신 뒤에 닫힌다", (t) => {
  let now = new Date(at("09:00"));
  let count = 0;
  const ledger = openLedger({
    path: ":memory:",
    clock: () => now,
    newId: () => {
      count += 1;
      return `fv-${count}`;
    },
  });
  t.after(() => ledger.close());
  const setClock = (hhmm: string): void => {
    now = new Date(at(hhmm));
  };
  const assignmentsOf = (requestId: string): string[] =>
    ledger.listAssignments({ requestId }).map((assignment) => assignment.id);

  // ── 사용자가 한 대화에서 두 일을 맡겨 요청 둘이 등록된다.
  const utterance = ledger.addRevision(user, {
    source: "conversation",
    sourceId: "fv-chat-1/turn-1",
    originalAt: at("08:58"),
    body: "CS팀 윤가람 님이 Jira FV-PAY-77로 올린 결제 오류 원인 좀 조사해 줘. 윤가람 님 회신은 내가 할게. 그리고 주간 지표 리포트 초안은 전부 맡길게.",
    author: me,
  });
  // 사용자가 대화에서 맡겼으므로 등록은 사용자의 쓰기다. 요청자는 사용자가 이 말에서 짚은 CS팀 담당자이고,
  // 제목과 약속한 결과는 `intake-triage`가 정한 값이다.
  const payment = ledger.createRequest(user, {
    stated: { requester: csAgent },
    decided: {
      title: "결제 오류 원인 조사",
      promise: { work: "결제 오류의 원인을 조사해 CS팀에 회신한다", notify: [csAgent] },
    },
    intake: [utterance.recordId],
  }).id;
  const report = ledger.createRequest(user, {
    stated: { requester: me },
    decided: {
      title: "주간 지표 리포트 초안",
      promise: { work: "주간 지표 리포트 초안을 작성한다", notify: [] },
    },
    intake: [utterance.recordId],
  }).id;
  assert.deepEqual(
    ledger
      .listRequests()
      .map((request) => request.id)
      .sort(),
    [payment, report].sort(),
  );
  for (const requestId of [payment, report]) {
    assert.deepEqual(
      ledger.getRequest(requestId).links.map((link) => [link.recordId, link.role]),
      [[utterance.recordId, "intake"]],
    );
  }

  // ── 첫 요청에는 조사 작업과, 조사 작업을 기다리는 사용자 담당의 회신 작업이 있고 Jira 기록이 연결된다.
  const investigate = ledger.addTask(triage, {
    requestId: payment,
    work: "결제 오류 원인 조사",
  }).id;
  const reply = ledger.addTask(triage, {
    requestId: payment,
    work: "CS팀에 조사 결과 회신",
    assignee: me,
    dependsOn: [investigate],
  }).id;
  const draft = ledger.addTask(triage, {
    requestId: report,
    work: "주간 지표 리포트 초안 작성",
  }).id;
  const ticket = ledger.addRevision(connector, {
    source: "jira",
    sourceId: "FV-PAY-77",
    originalAt: at("08:30"),
    body: "카드 결제 승인 뒤 주문이 결제 대기로 남는다는 고객 문의가 이어짐. 원인 확인 요청.",
    url: "https://jira.example.test/browse/FV-PAY-77",
    author: csAgent,
  });
  ledger.linkRecord(triage, { recordId: ticket.recordId, requestId: payment, role: "intake" });
  {
    const view = ledger.getRequest(payment);
    assert.deepEqual(
      view.tasks.map((task) => [task.id, task.assignee, task.dependsOn, task.display]),
      [
        [investigate, null, [], "actionable"],
        [reply, me, [investigate], "predecessor_pending"],
      ],
    );
    assert.deepEqual(
      view.records.map((record) => [record.source, record.sourceId]),
      [
        ["conversation", "fv-chat-1/turn-1"],
        ["jira", "FV-PAY-77"],
      ],
    );
    // 회신 작업은 조사 작업을 기다리므로 아직 내 차례가 아니다.
    assert.equal(view.myTurn, false);
  }

  // ── 사용자가 첫 요청은 조사 작업만, 둘째 요청은 전체를 맡긴다.
  setClock("09:05");
  const paymentScope = ledger.setDelegation(user, {
    requestId: payment,
    content: "원인 조사만 맡긴다. CS팀 회신은 내가 한다",
    whole: false,
    taskIds: [investigate],
  }).id;
  const reportScope = ledger.setDelegation(user, {
    requestId: report,
    content: "리포트 초안 작성을 모두 맡긴다",
    whole: true,
  }).id;
  // 첫 요청은 고른 작업만 맡긴 범위이고 둘째 요청은 요청 전체를 맡긴 범위다. 둘째 요청에는 작업이 하나뿐이어서
  // 작업의 소속만으로는 둘을 가를 수 없으므로 범위의 `whole`까지 함께 비교한다.
  const delegationOf = (requestId: string) => {
    const view = ledger.getRequest(requestId);
    return {
      delegation: view.delegation && [
        view.delegation.id,
        view.delegation.requestId,
        view.delegation.whole,
        view.delegation.content,
        view.delegation.cleared,
      ],
      tasks: view.tasks.map((task) => [task.id, task.delegationId]),
    };
  };
  assert.deepEqual(delegationOf(payment), {
    delegation: [paymentScope, payment, false, "원인 조사만 맡긴다. CS팀 회신은 내가 한다", false],
    tasks: [
      [investigate, paymentScope],
      [reply, null],
    ],
  });
  assert.deepEqual(delegationOf(report), {
    delegation: [reportScope, report, true, "리포트 초안 작성을 모두 맡긴다", false],
    tasks: [[draft, reportScope]],
  });

  /**
   * 거부된 쓰기는 아무것도 바꾸지 않는다. 거부 직전과 직후에 관련 요청의 조회, 전역 변경 이력, 알릴 일, 진행 중인
   * 배정을 통째로 떠서 비교한다. 거부와 비교 사이에 시계는 움직이지 않는다.
   */
  const snapshot = (...requestIds: string[]) => ({
    requests: requestIds.map((requestId) => ledger.getRequest(requestId)),
    lists: [ledger.listRequests(), ledger.listRequests({ state: "done" })],
    changes: ledger.changesSince(0),
    notices: ledger.listNotices(),
    assignments: ledger.listAssignments(),
  });

  // ── 회신 작업에 배정을 만들면 거부된다. 맡긴 작업이 아니어서이고, 배정도 처음 지시도 생기지 않는다.
  const beforeRefused = snapshot(payment, report);
  assert.throws(
    () =>
      ledger.assignTask(
        coordination,
        assignmentInput(ledger, payment, reply, {
          teammate: investigator,
          work: "CS팀 회신 작성",
          expected: "회신 문안",
          permits: [LOG_READ],
          scope: { tools: ["read"] },
          execution: { model: "fixture-model" },
          workspace: "/work/fv-payment",
          instruction: { content: "CS팀에 회신해 주세요" },
        }),
      ),
    rejectedWith("assignment_blocked", ["out_of_scope"]),
  );
  assert.deepEqual(snapshot(payment, report), beforeRefused);
  assert.deepEqual(assignmentsOf(payment), []);

  // ── 두 요청의 작업을 서로 다른 팀원에게 배정한다.
  setClock("09:10");
  const investigatorScope = { tools: ["log-read"], paths: ["/srv/fv-payments"] };
  const firstAssignment = ledger.assignTask(
    coordination,
    assignmentInput(ledger, payment, investigate, {
      teammate: investigator,
      work: "결제 승인 뒤 주문이 결제 대기로 남는 원인 조사",
      expected: "원인과 근거",
      permits: [LOG_READ],
      scope: investigatorScope,
      execution: { model: "fixture-model", effort: "high" },
      workspace: "/work/fv-payment",
      instruction: { content: "FV-PAY-77의 원인을 결제 로그에서 찾아 주세요" },
    }),
  ).id;
  const reportAssignment = ledger.assignTask(
    coordination,
    assignmentInput(ledger, report, draft, {
      teammate: writer,
      work: "주간 지표 리포트 초안 작성",
      expected: "지표마다 출처를 단 초안",
      permits: [SHEET_WRITE],
      scope: { tools: ["sheet-write"] },
      execution: { model: "fixture-model", effort: "high" },
      workspace: "/work/fv-report",
      instruction: { content: "지난주 지표로 리포트 초안을 써 주세요" },
    }),
  ).id;
  assert.deepEqual(assignmentsOf(payment), [firstAssignment]);
  assert.deepEqual(assignmentsOf(report), [reportAssignment]);
  assert.deepEqual(
    [
      taskOf(ledger.getRequest(payment), investigate).assignee,
      taskOf(ledger.getRequest(report), draft).assignee,
    ],
    [investigator, writer],
  );

  // ── Jira 기록의 판본이 바뀌면 새 판본이 첫 요청 조회에 나온다.
  setClock("09:40");
  const reproduced = ledger.addRevision(connector, {
    source: "jira",
    sourceId: "FV-PAY-77",
    originalAt: at("09:35"),
    body: "재현 조건 추가: 간편결제로 결제하고 3초 안에 새로고침하면 결제 대기로 남음.",
    url: "https://jira.example.test/browse/FV-PAY-77",
    author: csAgent,
  });
  assert.equal(reproduced.recordId, ticket.recordId);
  assert.deepEqual(
    ledger
      .getRequest(payment)
      .records.find((record) => record.id === ticket.recordId)
      ?.revisions.map((revision) => [revision.id, revision.originalAt, revision.body]),
    [
      [
        ticket.revisionId,
        "2026-05-11T08:30:00.000000Z",
        "카드 결제 승인 뒤 주문이 결제 대기로 남는다는 고객 문의가 이어짐. 원인 확인 요청.",
      ],
      [
        reproduced.revisionId,
        "2026-05-11T09:35:00.000000Z",
        "재현 조건 추가: 간편결제로 결제하고 3초 안에 새로고침하면 결제 대기로 남음.",
      ],
    ],
  );
  assert.ok(
    ledger.getRequest(report).records.every((record) => record.id !== ticket.recordId),
    "둘째 요청에는 Jira 기록이 없다",
  );

  // ── 첫 요청의 팀원이 진행을 보고한 뒤 질문을 보고하고, 비서가 그 보고를 가리키고 대상 팀원과 허용 항목을 적은
  //    승인을 알릴 일과 함께 남기면 첫 요청은 내 차례인 요청으로 조회된다.
  setClock("10:00");
  ledger.addReport(coordination, {
    id: "rep-fv-1",
    assignmentId: firstAssignment,
    kind: "progress",
    content: "결제 로그에서 결제 대기로 남은 주문 12건을 찾았습니다",
  });
  setClock("10:10");
  const question = ledger.addReport(coordination, {
    id: "rep-fv-2",
    assignmentId: firstAssignment,
    kind: "question",
    content: "주문 상태를 대조하려면 운영 DB 조회 권한이 필요합니다",
  }).id;
  // 질문을 받았을 뿐 아직 승인을 남기지 않았으므로 내 차례가 아니다.
  assert.equal(ledger.getRequest(payment).myTurn, false);
  const approval = ledger.raiseOpenItem(coordination, {
    requestId: payment,
    taskId: investigate,
    kind: "approval",
    content: "조사 담당에게 운영 DB 조회를 허용할까요?",
    reportId: question,
    teammate: investigator,
    permits: [PROD_DB_READ],
    notice: { kind: "open_item", content: "내 승인 필요 · 운영 DB 조회" },
  }).id;
  {
    const view = ledger.getRequest(payment);
    assert.equal(view.myTurn, true);
    assert.ok(view.turn.some((party) => party.kind === "user"));
    assert.deepEqual(
      view.openItems.map((item) => [
        item.id,
        item.kind,
        item.state,
        item.reportId,
        item.teammate,
        item.permits,
      ]),
      [[approval, "approval", "unresolved", question, investigator, [PROD_DB_READ]]],
    );
    assert.deepEqual(
      ledger.listRequests({ myTurn: true }).map((request) => request.id),
      [payment],
    );
    assert.deepEqual(
      ledger
        .listNotices({ requestId: payment })
        .map((notice) => [notice.kind, notice.openItemId, notice.content]),
      [["open_item", approval, "내 승인 필요 · 운영 DB 조회"]],
    );
  }

  // ── 그동안 둘째 요청의 팀원이 보낸 진행 보고는 둘째 요청에만 기록되고 그 진척이 바뀐다.
  setClock("10:15");
  ledger.addReport(coordination, {
    id: "rep-fv-3",
    assignmentId: reportAssignment,
    kind: "progress",
    content: "지표 여섯 개 가운데 넷을 정리했습니다",
  });
  ledger.setProgress(coordination, { requestId: report, progress: "초안 작성 중" });
  {
    const reportView = ledger.getRequest(report);
    const paymentView = ledger.getRequest(payment);
    // 배정마다 받은 보고를 받은 순서대로 종류와 함께 비교한다. 첫 팀원은 진행 뒤 질문, 둘째 팀원은 진행이다.
    const reportsByAssignment = (view: RequestView) =>
      view.assignments.map((assignment) => [
        assignment.id,
        assignment.reports.map((item) => [item.id, item.kind]),
      ]);
    assert.deepEqual(reportsByAssignment(paymentView), [
      [
        firstAssignment,
        [
          ["rep-fv-1", "progress"],
          ["rep-fv-2", "question"],
        ],
      ],
    ]);
    assert.deepEqual(reportsByAssignment(reportView), [
      [reportAssignment, [["rep-fv-3", "progress"]]],
    ]);
    assert.deepEqual([reportView.progress, paymentView.progress], ["초안 작성 중", null]);
    // 목록에서도 아는 두 요청이 각자의 진척으로 나온다. 한쪽이 빠지면 실패한다.
    assert.deepEqual(
      Object.fromEntries(ledger.listRequests().map((request) => [request.id, request.progress])),
      { [payment]: null, [report]: "초안 작성 중" },
    );
    // 리포트는 승인을 기다리지 않으므로 내 차례가 아니다.
    assert.equal(reportView.myTurn, false);
  }

  // ── 사용자가 승인하면 첫 요청은 내 차례에서 빠지고, 그 답은 어느 배정에도 전달할 것으로 나오지 않는다.
  setClock("10:30");
  ledger.resolveOpenItem(user, { openItemId: approval, answerKind: "approve" });
  {
    const view = ledger.getRequest(payment);
    assert.equal(view.myTurn, false);
    assert.deepEqual(ledger.listRequests({ myTurn: true }), []);
    assert.deepEqual(
      view.openItems.map((item) => [item.id, item.state, item.answerKind]),
      [[approval, "answered", "approve"]],
    );
    // 진행 중인 두 배정이 모두 나오고, 어느 쪽에도 전달할 답이 없다.
    assert.deepEqual(
      Object.fromEntries(
        ledger
          .listAssignments()
          .map((assignment) => [
            assignment.id,
            assignment.deliverables.answers.map((answer) => answer.openItemId),
          ]),
      ),
      { [firstAssignment]: [], [reportAssignment]: [] },
    );
    assert.deepEqual(view.undeliveredAnswers, []);
  }

  // ── 비서가 그 배정에 멈추는 사유를 적어 중단하고, 승인받은 허용 항목을 더한 범위로 이어받는 배정을 처음 지시와
  //    함께 만들면, 새 배정에서 그 허용 항목의 근거인 승인과 처음 지시가 가리키는 승인의 답이 조회된다.
  setClock("10:35");
  const approvedPermit: Permit = { ...PROD_DB_READ, basis: { kind: "approval", id: approval } };
  ledger.requestStop(coordination, {
    assignmentId: firstAssignment,
    kind: "stop",
    reasons: ["scope_change"],
    note: "운영 DB 조회를 더한 범위로 다시 맡긴다",
    addPermits: [approvedPermit],
  });
  ledger.stopAssignment(coordination, { assignmentId: firstAssignment });
  setClock("10:40");
  const secondAssignment = ledger.assignTask(
    coordination,
    assignmentInput(ledger, payment, investigate, {
      teammate: investigator,
      work: "결제 승인 뒤 주문이 결제 대기로 남는 원인 조사",
      expected: "원인과 근거",
      permits: [LOG_READ, approvedPermit],
      scope: { ...investigatorScope, tools: ["log-read", "prod-db-read"] },
      execution: { model: "fixture-model", effort: "high" },
      workspace: "/work/fv-payment",
      succeeds: firstAssignment,
      instruction: {
        content: "운영 DB 조회가 승인됐습니다. 주문 상태를 대조해 원인을 마저 찾아 주세요",
        approvals: [approval],
      },
    }),
  ).id;
  {
    const view = ledger.getRequest(payment);
    const stopped = assignmentOf(view, firstAssignment);
    assert.deepEqual(
      [stopped.status, stopped.stopRequest?.kind, stopped.stopRequest?.reasons],
      ["stopped", "stop", ["scope_change"]],
    );
    const resumed = assignmentOf(view, secondAssignment);
    assert.deepEqual(
      [resumed.status, resumed.succeeds, resumed.teammate],
      ["active", firstAssignment, investigator],
    );
    // 허용 항목의 근거와 실제 권한 범위는 따로 저장된다. 중단한 배정은 예전 범위를, 이어받은 배정은 승인받은 도구를
    // 더한 범위를 갖고, 이어받은 배정에서 이전 배정의 팀원과 그때 넘긴 범위가 조회된다.
    assert.deepEqual(stopped.scope, { tools: ["log-read"], paths: ["/srv/fv-payments"] });
    assert.deepEqual(resumed.scope, {
      tools: ["log-read", "prod-db-read"],
      paths: ["/srv/fv-payments"],
    });
    assert.deepEqual(resumed.succeeded, {
      id: firstAssignment,
      teammate: investigator,
      scope: { tools: ["log-read"], paths: ["/srv/fv-payments"] },
    });
    assert.deepEqual(resumed.permits, [LOG_READ, approvedPermit]);
    assert.deepEqual(
      resumed.permits.filter((permit) => permit.basis.kind === "approval"),
      [{ ...PROD_DB_READ, basis: { kind: "approval", id: approval } }],
    );
    assert.deepEqual(
      resumed.instructions.map((instruction) => [instruction.kind, instruction.refs]),
      [["first", [{ kind: "answer", openItemId: approval }]]],
    );
    assert.deepEqual(assignmentsOf(payment), [secondAssignment]);
  }

  // ── 둘째 요청의 결과 보고를 작업에 대해 부족으로 판정하면 그 근거로 작업을 완료로 쓸 수 없다.
  setClock("11:00");
  const firstDraft = ledger.addReport(coordination, {
    id: "rep-fv-4",
    assignmentId: reportAssignment,
    kind: "result",
    content: "리포트 초안을 보냅니다",
    artifacts: [{ title: "초안 v1", content: "지표 여섯 개. 거래액의 출처 없음", source: "sheet" }],
  });
  const [firstDraftArtifact] = firstDraft.artifactIds;
  assert.ok(firstDraftArtifact);
  const firstDraftEvidence: EvidenceInput = { kind: "artifact", artifactId: firstDraftArtifact };
  ledger.recordCheck(verifier, {
    taskId: draft,
    verdict: "unmet",
    shortfall: "거래액 지표의 출처가 빠졌다",
    evidence: [firstDraftEvidence],
    resultReportId: firstDraft.id,
  });
  // 부족 판정이 그 작업의 판정으로 세어져 있다. 완료가 거부되는 까닭이 판정이 없어서가 아니라 부족이어서다.
  // 판정마다 대상 작업, 판정, 세는지, 대상으로 삼은 결과 보고, 본 근거(그 보고의 근거)를 함께 비교한다.
  const checksOf = (requestId: string) =>
    ledger
      .getRequest(requestId)
      .checks.map((check) => [
        check.taskId,
        check.verdict,
        check.counted,
        check.resultReportId,
        check.evidence.map((evidence) =>
          evidence.kind === "artifact"
            ? [evidence.artifact.reportId, evidence.artifact.id]
            : [evidence.kind],
        ),
      ]);
  assert.deepEqual(checksOf(report), [
    [draft, "unmet", true, firstDraft.id, [[firstDraft.id, firstDraftArtifact]]],
  ]);
  const beforeUnmet = snapshot(payment, report);
  assert.throws(
    () => ledger.completeTask(verifier, { taskId: draft, evidence: [firstDraftEvidence] }),
    rejectedWith("artifact_unchecked", []),
  );
  assert.deepEqual(snapshot(payment, report), beforeUnmet);
  assert.equal(taskOf(ledger.getRequest(report), draft).status, "todo");

  // ── 보완 요청 지시를 더한 뒤 새로 온 결과 보고를 확인됨으로 판정하면 그 근거로 작업이 완료된다.
  setClock("11:05");
  ledger.addInstruction(coordination, {
    assignmentId: reportAssignment,
    kind: "supplement",
    content: "거래액 지표의 출처를 달아 다시 보내 주세요",
    cited: [firstDraftEvidence],
  });
  setClock("11:30");
  const secondDraft = ledger.addReport(coordination, {
    id: "rep-fv-5",
    assignmentId: reportAssignment,
    kind: "result",
    content: "출처를 단 초안을 보냅니다",
    artifacts: [
      { title: "초안 v2", content: "지표 여섯 개. 거래액은 결제 집계표 5월 2주", source: "sheet" },
    ],
  });
  const [secondDraftArtifact] = secondDraft.artifactIds;
  assert.ok(secondDraftArtifact);
  const secondDraftEvidence: EvidenceInput = { kind: "artifact", artifactId: secondDraftArtifact };
  ledger.recordCheck(verifier, {
    taskId: draft,
    verdict: "met",
    evidence: [secondDraftEvidence],
    resultReportId: secondDraft.id,
  });
  ledger.completeTask(verifier, { taskId: draft, evidence: [secondDraftEvidence] });
  // 앞의 부족 판정은 남고, 새 결과 보고를 대상으로 삼은 확인됨 판정이 그 보고의 근거를 본 것으로 더해진다.
  assert.deepEqual(checksOf(report), [
    [draft, "unmet", true, firstDraft.id, [[firstDraft.id, firstDraftArtifact]]],
    [draft, "met", true, secondDraft.id, [[secondDraft.id, secondDraftArtifact]]],
  ]);
  {
    const view = ledger.getRequest(report);
    assert.deepEqual(
      assignmentOf(view, reportAssignment).instructions.map((instruction) => instruction.kind),
      ["first", "supplement"],
    );
    const completed = taskOf(view, draft);
    assert.equal(completed.status, "done");
    assert.equal(completed.completion?.confirmed, "from_record");
    assert.deepEqual(
      completed.completion?.evidence.map((evidence) =>
        evidence.kind === "artifact" ? evidence.artifact.id : evidence.kind,
      ),
      [secondDraftArtifact],
    );
  }

  // ── 약속한 일에 대해서도 확인됨으로 판정하면 알릴 사람이 없는 둘째 요청은 그 근거로 닫히고,
  //    확인된 결과를 알릴 일로 남길 수 있다.
  const closeReport = () =>
    ledger.closeRequest(verifier, {
      requestId: report,
      closedReason: "completed",
      confirmations: [{ confirmation: "outcome_achieved", evidence: [secondDraftEvidence] }],
    });
  // 약속한 일에 대한 판정이 아직 없으면 작업의 확인됨만으로는 닫히지 않고, 아무것도 바뀌지 않는다.
  const beforePromiseCheck = snapshot(payment, report);
  assert.throws(closeReport, rejectedWith("artifact_unchecked", []));
  assert.deepEqual(snapshot(payment, report), beforePromiseCheck);
  setClock("11:35");
  ledger.recordCheck(verifier, {
    requestId: report,
    verdict: "met",
    evidence: [secondDraftEvidence],
  });
  closeReport();
  ledger.addNotice(verifier, {
    requestId: report,
    kind: "verified_result",
    content: "주간 지표 리포트 초안을 확인했다. 지표마다 출처가 있다",
  });
  {
    const view = ledger.getRequest(report);
    assert.equal(view.state, "done");
    assert.deepEqual(
      view.closure?.confirmations.map((confirmation) => [
        confirmation.confirmation,
        confirmation.filledBy,
        confirmation.evidence.map((evidence) =>
          evidence.kind === "artifact" ? evidence.artifact.id : evidence.kind,
        ),
      ]),
      [["outcome_achieved", "evidence", [secondDraftArtifact]]],
    );
    assert.deepEqual(
      ledger.listRequests({ state: "done" }).map((request) => request.id),
      [report],
    );
    assert.deepEqual(
      ledger.listNotices({ requestId: report }).map((notice) => notice.kind),
      ["verified_result"],
    );
  }
  // 그동안 첫 요청은 그대로 열려 있다.
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [payment],
  );

  // ── 첫 요청은 조사 작업이 보고 근거로 완료되면 회신 작업이 진행할 수 있음이 되어 다시 내 차례인 요청으로 조회되고,
  //    닫히지 않은 채 확인된 결과와 남은 회신을 알릴 일로 남길 수 있다.
  setClock("12:00");
  const finding = ledger.addReport(coordination, {
    id: "rep-fv-6",
    assignmentId: secondAssignment,
    kind: "result",
    content: "원인을 찾았습니다",
    artifacts: [
      {
        title: "원인과 근거",
        content:
          "간편결제 승인 콜백이 새로고침 요청과 겹치면 주문 상태 갱신이 빠진다. 운영 DB 대조 12건 일치",
        source: "운영 DB 조회",
      },
    ],
  });
  const [findingArtifact] = finding.artifactIds;
  assert.ok(findingArtifact);
  const findingEvidence: EvidenceInput = { kind: "artifact", artifactId: findingArtifact };
  ledger.recordCheck(verifier, {
    taskId: investigate,
    verdict: "met",
    evidence: [findingEvidence],
    resultReportId: finding.id,
  });
  assert.equal(ledger.getRequest(payment).myTurn, false);
  ledger.completeTask(verifier, {
    taskId: investigate,
    evidence: [findingEvidence],
    notice: { taskId: reply, kind: "my_turn", content: "조사 완료 · CS팀 회신은 내 차례" },
  });
  ledger.addNotice(verifier, {
    requestId: payment,
    taskId: investigate,
    kind: "verified_result",
    content: "결제 오류의 원인을 확인했다. 간편결제 승인 콜백과 새로고침이 겹친 경우다",
  });
  {
    const view = ledger.getRequest(payment);
    assert.deepEqual(
      view.tasks.map((task) => [task.id, task.status, task.display, task.turn]),
      [
        [investigate, "done", null, null],
        [reply, "todo", "actionable", me],
      ],
    );
    // 조사 작업은 조사 보고의 근거로 완료됐다. Jira 판본도 기록에서 확인한 완료의 근거가 될 수 있으므로 실제 근거를 비교한다.
    const investigated = taskOf(view, investigate);
    assert.equal(investigated.completion?.confirmed, "from_record");
    assert.deepEqual(
      investigated.completion?.evidence.map((evidence) =>
        evidence.kind === "artifact"
          ? [evidence.artifact.reportId, evidence.artifact.id]
          : [evidence.kind],
      ),
      [[finding.id, findingArtifact]],
    );
    assert.deepEqual(checksOf(payment), [
      [investigate, "met", true, finding.id, [[finding.id, findingArtifact]]],
    ]);
    assert.equal(view.myTurn, true);
    assert.deepEqual(
      ledger.listRequests({ myTurn: true }).map((request) => request.id),
      [payment],
    );
    assert.deepEqual([view.state, view.closure], ["in_progress", null]);
    assert.deepEqual(
      ledger
        .listNotices({ requestId: payment })
        .map((notice) => [notice.kind, notice.taskId, notice.content]),
      [
        ["open_item", investigate, "내 승인 필요 · 운영 DB 조회"],
        ["my_turn", reply, "조사 완료 · CS팀 회신은 내 차례"],
        [
          "verified_result",
          investigate,
          "결제 오류의 원인을 확인했다. 간편결제 승인 콜백과 새로고침이 겹친 경우다",
        ],
      ],
    );
  }

  // ── 전달 확인만 내면 닫히지 않는다.
  setClock("13:10");
  const slackReply = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0FVCS/2000/reply-1",
    originalAt: at("13:05"),
    body: "간편결제 승인 콜백과 새로고침이 겹치면 주문 상태가 갱신되지 않는 것이 원인입니다. 수정 일정은 따로 공유드리겠습니다.",
    url: "https://slack.example.test/archives/C0FVCS/p2000?thread_ts=2000",
    author: me,
  });
  ledger.linkRecord(triage, {
    recordId: slackReply.recordId,
    requestId: payment,
    role: "delivery",
  });
  const delivered: EvidenceInput = { kind: "revision", revisionId: slackReply.revisionId };
  ledger.recordCheck(verifier, {
    requestId: payment,
    verdict: "met",
    evidence: [findingEvidence],
  });
  const beforeDeliveryOnly = snapshot(payment, report);
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId: payment,
        closedReason: "completed",
        confirmations: [
          { confirmation: "result_delivered", party: csAgent, evidence: [delivered] },
        ],
      }),
    rejectedWith("confirmation_missing", ["outcome_achieved"]),
  );
  assert.deepEqual(snapshot(payment, report), beforeDeliveryOnly);
  assert.deepEqual(
    [ledger.getRequest(payment).state, ledger.getRequest(payment).closure],
    ["in_progress", null],
  );

  // ── 약속한 일에 대해 확인됨으로 판정한 조사 보고의 근거와, 사용자가 회신한 Slack 기록의 판본을 한 번에 내면 닫힌다.
  setClock("13:15");
  ledger.closeRequest(verifier, {
    requestId: payment,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [findingEvidence] },
      { confirmation: "result_delivered", party: csAgent, evidence: [delivered] },
    ],
  });
  {
    const view = ledger.getRequest(payment);
    assert.equal(view.state, "done");
    assert.deepEqual(
      view.closure?.confirmations.map((confirmation) => [
        confirmation.confirmation,
        confirmation.party,
        confirmation.filledBy,
        confirmation.evidence.map((evidence) =>
          evidence.kind === "artifact"
            ? evidence.artifact.id
            : evidence.kind === "revision"
              ? evidence.revision.id
              : evidence.kind,
        ),
      ]),
      [
        ["outcome_achieved", null, "evidence", [findingArtifact]],
        ["result_delivered", csAgent, "evidence", [slackReply.revisionId]],
      ],
    );
    assert.deepEqual(ledger.listRequests(), []);
    assert.deepEqual(
      ledger
        .listRequests({ state: "done" })
        .map((request) => request.id)
        .sort(),
      [payment, report].sort(),
    );
  }
});

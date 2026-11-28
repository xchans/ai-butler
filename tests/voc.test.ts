// 작업 20(VOC 시나리오). 슬랙과 Jira에 걸친 CS팀 VOC 요청을 원장의 공개 계약만으로 처음부터 끝까지 재현한다(S1).
// 이름과 본문은 모두 지어낸 것이다.
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import {
  type Actor,
  type ConfirmationView,
  type EvidenceInput,
  type Ledger,
  LedgerError,
  openLedger,
  type Party,
} from "../src/request-ledger/index.ts";

const user: Actor = { kind: "user", via: "web" };
const triage: Actor = { kind: "assistant", module: "intake-triage" };
const verifier: Actor = { kind: "assistant", module: "progress-verification" };
const connector: Actor = { kind: "assistant", module: "channel-connectors" };

/** CS팀에서 확인을 요청한 사람. 결과를 알릴 사람이기도 하다. */
const seoyun: Party = { kind: "person", name: "한서윤", source: "slack", externalId: "U0VOC001" };
const me: Party = { kind: "user" };

const SLACK_THREAD = "https://slack.example.test/archives/C0CS/p1000";
const JIRA_TICKET = "https://jira.example.test/browse/VOC-482";

function at(hhmm: string): string {
  return `2026-04-06T${hhmm}:00Z`;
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

/** 근거로 달 수 있는 판본 참조. 조회된 확인의 판본과 식별자로 대조한다. */
type RevisionRef = Extract<EvidenceInput, { kind: "revision" }>;

/** 조회된 확인들이 어느 판본으로 채워졌는지. 확인마다 판본의 식별자다. */
function confirmedBy(
  confirmations: readonly ConfirmationView[] | undefined,
): [string, (string | null)[]][] {
  return (confirmations ?? []).map((confirmation) => [
    confirmation.confirmation,
    confirmation.evidence.map((evidence) =>
      evidence.kind === "revision" ? evidence.revision.id : null,
    ),
  ]);
}

type Voc = {
  ledger: Ledger;
  setClock(hhmm: string): void;
  requestId: string;
  tasks: { investigate: string; fix: string; reply: string };
  records: { slack: string; jira: string };
  /** Jira 티켓의 새 판본을 읽어 온다. */
  jiraRevision(hhmm: string, body: string): RevisionRef;
  /** 원래 Slack 스레드에 달린 회신을 읽어 와 결과 전달 기록으로 연결한다. */
  slackReply(hhmm: string, body: string): RevisionRef;
};

/**
 * CS팀이 슬랙으로 확인을 요청했고 상세 내용은 Jira 티켓에 있다. 비서가 두 기록을 한 요청에 묶고
 * 조사, 데이터 변경, 회신 작업을 단다. 세 작업은 사용자의 일이다.
 */
function receiveVoc(t: TestContext): Voc {
  let now = new Date(at("09:00"));
  let count = 0;
  const ledger = openLedger({
    path: ":memory:",
    clock: () => now,
    newId: () => {
      count += 1;
      return `id-${count}`;
    },
  });
  t.after(() => ledger.close());
  const setClock = (hhmm: string): void => {
    now = new Date(at(hhmm));
  };

  const slack = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0CS/1000",
    originalAt: at("08:40"),
    body: "안녕하세요, 구독 결제가 두 번 빠져나갔다는 고객 문의가 있어 확인 부탁드립니다. 상세는 VOC-482에 적었습니다.",
    url: SLACK_THREAD,
    author: seoyun,
  });
  const jira = ledger.addRevision(connector, {
    source: "jira",
    sourceId: "VOC-482",
    originalAt: at("08:35"),
    body: "고객 K-1029, 4월 3일 구독 결제 9,900원이 두 건 승인됨. 한 건 환불과 원인 확인 요청.",
    url: JIRA_TICKET,
    author: seoyun,
  });
  // Slack 기록과 Jira 기록을 한 요청에 연결한다. 결과를 알릴 사람은 요청한 사람이다.
  const { id: requestId } = ledger.createRequest(triage, {
    decided: {
      title: "구독 중복 결제 VOC 확인",
      requester: seoyun,
      promise: {
        work: "중복 결제의 원인을 조사하고 데이터를 바로잡은 뒤 결과를 알린다",
        notify: [seoyun],
      },
      urgency: "high",
    },
    intake: [slack.recordId],
  });
  ledger.linkRecord(triage, { recordId: jira.recordId, requestId, role: "intake" });
  const investigate = ledger.addTask(triage, {
    requestId,
    work: "중복 결제 원인 조사",
    assignee: me,
  });
  const fix = ledger.addTask(triage, {
    requestId,
    work: "중복 승인 건 환불과 결제 데이터 변경",
    assignee: me,
    dependsOn: [investigate.id],
  });
  const reply = ledger.addTask(triage, {
    requestId,
    work: "원래 Slack 스레드에 원인과 조치 결과 회신",
    assignee: me,
    dependsOn: [fix.id],
  });
  ledger.addNotice(triage, { requestId, kind: "new_request", content: "CS팀의 VOC 확인 요청" });

  return {
    ledger,
    setClock,
    requestId,
    tasks: { investigate: investigate.id, fix: fix.id, reply: reply.id },
    records: { slack: slack.recordId, jira: jira.recordId },
    jiraRevision(hhmm, body) {
      const { revisionId } = ledger.addRevision(connector, {
        source: "jira",
        sourceId: "VOC-482",
        originalAt: at(hhmm),
        body,
        url: JIRA_TICKET,
        author: me,
      });
      return { kind: "revision", revisionId };
    },
    slackReply(hhmm, body) {
      const { recordId, revisionId } = ledger.addRevision(connector, {
        source: "slack",
        sourceId: "C0CS/1000/reply-1",
        originalAt: at(hhmm),
        body,
        url: `${SLACK_THREAD}?thread_ts=1000`,
        author: me,
      });
      ledger.linkRecord(triage, { recordId, requestId, role: "delivery" });
      return { kind: "revision", revisionId };
    },
  };
}

test("S1: 슬랙과 Jira에 걸친 VOC 요청을 접수해 조사, 데이터 변경, 회신을 거쳐 닫는다. 약속한 일의 확인과 전달 확인을 둘 다 채워야 닫힌다", (t) => {
  const { ledger, setClock, requestId, tasks, records, jiraRevision, slackReply } = receiveVoc(t);

  // 접수한 직후. 두 기록이 한 요청에 묶여 있고 사용자의 차례다.
  const received = ledger.getRequest(requestId);
  assert.deepEqual(
    received.records.map((record) => [record.source, record.sourceId]),
    [
      ["slack", "C0CS/1000"],
      ["jira", "VOC-482"],
    ],
  );
  assert.deepEqual(
    received.tasks.map((task) => [task.work, task.display]),
    [
      ["중복 결제 원인 조사", "actionable"],
      ["중복 승인 건 환불과 결제 데이터 변경", "predecessor_pending"],
      ["원래 Slack 스레드에 원인과 조치 결과 회신", "predecessor_pending"],
    ],
  );
  assert.deepEqual([received.state, received.myTurn], ["open", true]);
  assert.deepEqual(
    ledger.listRequests({ myTurn: true }).map((request) => request.id),
    [requestId],
  );

  // 사용자가 원인을 조사했다고 직접 표시한다.
  setClock("10:30");
  ledger.completeTask(user, { taskId: tasks.investigate });
  assert.equal(ledger.getRequest(requestId).state, "in_progress");

  // 사용자가 데이터를 변경하고 Jira 티켓에 남겼다. 비서가 그 판본을 근거로 데이터 변경을 완료로 쓴다.
  setClock("11:20");
  const fixed = jiraRevision(
    "11:15",
    "원인: 결제 재시도 작업이 타임아웃 뒤 같은 주문을 다시 승인함. 조치: 중복 승인 1건 환불, 결제 상태 보정 완료.",
  );
  ledger.linkRecord(triage, {
    recordId: records.jira,
    requestId,
    taskId: tasks.fix,
    role: "completion_evidence",
  });
  ledger.completeTask(verifier, { taskId: tasks.fix, evidence: [fixed] });
  ledger.setProgress(verifier, { requestId, progress: "기술 작업 2/2 완료 · Slack 회신 대기" });
  assert.deepEqual(
    ledger.getRequest(requestId).tasks.map((task) => [task.status, task.display]),
    [
      ["done", null],
      ["done", null],
      ["todo", "actionable"],
    ],
  );

  // 사용자가 원래 Slack 스레드에 원인과 조치 결과를 답했다. 그 기록이 연결되고 회신 작업이 끝난다.
  setClock("11:40");
  const replied = slackReply(
    "11:35",
    "확인했습니다. 결제 재시도 작업이 같은 주문을 두 번 승인한 것이 원인이고, 중복 1건은 환불했습니다.",
  );
  ledger.completeTask(verifier, { taskId: tasks.reply, evidence: [replied] });
  const allDone = ledger.getRequest(requestId);
  assert.deepEqual(
    allDone.tasks.map((task) => task.status),
    ["done", "done", "done"],
  );
  // 작업이 모두 끝나도 요청은 닫히지 않는다. 다음 작업이 정해지지 않은 열린 요청으로 보인다.
  assert.deepEqual(
    [allDone.state, allDone.closure, allDone.nextTaskUndecided],
    ["in_progress", null, true],
  );

  // 결과를 알릴 사람이 있는 요청은 전달 확인 없이는 닫히지 않는다.
  const before = ledger.changesSince(0).length;
  const delivered = `result_delivered:${JSON.stringify(["person", "id", "slack", "U0VOC001"])}`;
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "outcome_achieved", evidence: [fixed] }],
      }),
    rejectedWith("confirmation_missing", [delivered]),
  );
  // 전달 근거만 달고 약속한 일이 이루어졌다는 확인을 채우지 않아도 닫히지 않는다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [{ confirmation: "result_delivered", party: seoyun, evidence: [replied] }],
      }),
    rejectedWith("confirmation_missing", ["outcome_achieved"]),
  );
  // 근거 없이는 비서가 확인을 채울 수 없다.
  assert.throws(
    () =>
      ledger.closeRequest(verifier, {
        requestId,
        closedReason: "completed",
        confirmations: [
          { confirmation: "outcome_achieved" },
          { confirmation: "result_delivered", party: seoyun, evidence: [replied] },
        ],
      }),
    rejectedWith("evidence_required"),
  );
  // 거부된 닫기는 아무것도 저장하지 않는다.
  assert.equal(ledger.changesSince(0).length, before);
  assert.equal(ledger.getRequest(requestId).state, "in_progress");
  assert.deepEqual(ledger.listRequests({ state: "done" }), []);

  // 약속한 일의 확인은 데이터 변경이 끝난 Jira 판본으로, 전달 확인은 사용자가 회신한 Slack 판본으로 채워 닫는다.
  setClock("11:45");
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved", evidence: [fixed] },
      { confirmation: "result_delivered", party: seoyun, evidence: [replied] },
    ],
  });
  ledger.addNotice(verifier, { requestId, kind: "closed", content: "VOC 확인 요청을 닫았다" });

  // 닫힌 목록에서 요청과 작업, 채워진 확인이 조회된다.
  assert.deepEqual(ledger.listRequests(), []);
  const [closed, ...others] = ledger.listRequests({ state: "done" });
  assert.deepEqual(others, []);
  assert.ok(closed);
  assert.deepEqual(
    [closed.id, closed.title.value, closed.state, closed.progress],
    [requestId, "구독 중복 결제 VOC 확인", "done", "기술 작업 2/2 완료 · Slack 회신 대기"],
  );
  assert.deepEqual([closed.taskCount, closed.finishedTaskCount, closed.myTurn], [3, 3, false]);
  assert.deepEqual(
    closed.tasks.map((task) => [task.work, task.status]),
    [
      ["중복 결제 원인 조사", "done"],
      ["중복 승인 건 환불과 결제 데이터 변경", "done"],
      ["원래 Slack 스레드에 원인과 조치 결과 회신", "done"],
    ],
  );
  assert.deepEqual(closed.closure?.reason, "completed");
  assert.deepEqual(
    closed.closure?.confirmations.map((confirmation) => [
      confirmation.confirmation,
      confirmation.party,
      confirmation.filledBy,
      confirmation.evidence.map((evidence) =>
        evidence.kind === "revision" ? evidence.revision.url : evidence.kind,
      ),
    ]),
    [
      ["outcome_achieved", null, "evidence", [JIRA_TICKET]],
      ["result_delivered", seoyun, "evidence", [`${SLACK_THREAD}?thread_ts=1000`]],
    ],
  );
  // 확인마다 판단할 때 본 판본이 나온다. 약속한 일의 확인은 접수할 때의 판본이 아니라 조치 뒤의 Jira 판본이고,
  // 전달 확인은 사용자가 회신한 Slack 판본이다. 두 Jira 판본은 주소가 같아 식별자와 본문으로 대조한다.
  const confirmedByRevisions: [string, (string | null)[]][] = [
    ["outcome_achieved", [fixed.revisionId]],
    ["result_delivered", [replied.revisionId]],
  ];
  assert.deepEqual(confirmedBy(closed.closure?.confirmations), confirmedByRevisions);
  assert.deepEqual(
    closed.closure?.confirmations.map((confirmation) =>
      confirmation.evidence.map((evidence) =>
        evidence.kind === "revision" ? evidence.revision.body.slice(0, 6) : evidence.kind,
      ),
    ),
    [["원인: 결제"], ["확인했습니다"]],
  );
  assert.deepEqual(
    ledger.listRequests({ closedReason: "completed" }).map((request) => request.id),
    [requestId],
  );

  // 나중에도 요청 조회에서 문제와 조치 내용을 함께 볼 수 있다. 기록과 판본이 본문과 함께 나온다.
  const view = ledger.getRequest(requestId);
  assert.deepEqual(
    view.links.map((link) => [link.role, link.taskId]),
    [
      ["intake", null],
      ["intake", null],
      ["completion_evidence", tasks.fix],
      ["delivery", null],
    ],
  );
  assert.deepEqual(
    view.records.map((record) => [
      record.source,
      record.revisions.map((revision) => revision.body.slice(0, 6)),
    ]),
    [
      ["slack", ["안녕하세요,"]],
      ["jira", ["고객 K-1", "원인: 결제"]],
      ["slack", ["확인했습니다"]],
    ],
  );
  // 완료를 확인한 방식이 작업마다 구분된다. 조사는 사용자가 표시했고 나머지는 기록에서 확인했다.
  assert.deepEqual(
    view.tasks.map((task) => task.completion?.confirmed),
    ["user_marked", "from_record", "from_record"],
  );
  assert.deepEqual(view.closure, closed.closure);
  assert.deepEqual(confirmedBy(view.closure?.confirmations), confirmedByRevisions);
  // 작업의 완료 근거도 판단할 때 본 판본이다.
  assert.deepEqual(
    view.tasks.map((task) =>
      task.completion?.evidence.map((evidence) =>
        evidence.kind === "revision" ? evidence.revision.id : null,
      ),
    ),
    [[], [fixed.revisionId], [replied.revisionId]],
  );
  // 모든 쓰기가 변경 이력에 남아 있다. 닫은 쓰기의 근거는 두 판본이다.
  const closing = view.changes.find((change) => change.action === "closeRequest");
  assert.deepEqual(closing?.actor, verifier);
  assert.deepEqual(closing?.evidence, [fixed, replied]);
  assert.deepEqual(
    view.evidenceRevisions.map((revision) => [revision.source, revision.originalAt]),
    [
      ["jira", "2026-04-06T11:15:00.000000Z"],
      ["slack", "2026-04-06T11:35:00.000000Z"],
    ],
  );
  assert.deepEqual(
    ledger.listNotices({ requestId }).map((notice) => notice.kind),
    ["new_request", "closed"],
  );
});

test("S1: Jira에 완료 기록이 없으면, 원인과 조치 결과를 적어 회신한 Slack 판본 하나로 두 확인을 모두 채워 닫을 수 있다", (t) => {
  const { ledger, setClock, requestId, tasks, slackReply } = receiveVoc(t);
  // 사용자가 조사와 데이터 변경을 마쳤다고 직접 표시했다. Jira 티켓은 처음 판본 그대로다.
  setClock("10:30");
  ledger.completeTask(user, { taskId: tasks.investigate });
  ledger.completeTask(user, { taskId: tasks.fix });
  // 사용자가 먼저 짧게 답한 뒤 그 메시지를 고쳐 원인과 조치 결과를 적었다. 회신 기록의 판본이 둘이다.
  setClock("11:00");
  const acknowledged = slackReply("10:55", "확인하고 있습니다. 조금만 기다려 주세요.");
  setClock("11:40");
  const replied = slackReply(
    "11:35",
    "원인은 결제 재시도 작업의 중복 승인이었고, 중복 1건을 환불하고 결제 상태를 보정했습니다.",
  );
  assert.notEqual(replied.revisionId, acknowledged.revisionId);
  ledger.completeTask(verifier, { taskId: tasks.reply, evidence: [replied] });

  // 판본 하나를 쓰기 전체의 근거로 달면 두 확인 모두의 근거가 된다.
  ledger.closeRequest(verifier, {
    requestId,
    closedReason: "completed",
    confirmations: [
      { confirmation: "outcome_achieved" },
      { confirmation: "result_delivered", party: seoyun },
    ],
    evidence: [replied],
  });

  const [closed] = ledger.listRequests({ state: "done" });
  assert.equal(closed?.id, requestId);
  const confirmations = closed?.closure?.confirmations ?? [];
  assert.deepEqual(
    confirmations.map((confirmation) => [confirmation.confirmation, confirmation.filledBy]),
    [
      ["outcome_achieved", "evidence"],
      ["result_delivered", "evidence"],
    ],
  );
  // 두 확인의 근거가 같은 Slack 판본이다. 먼저 답한 판본이 아니라 원인과 조치 결과를 적은 판본이다.
  const bothByReply: [string, (string | null)[]][] = [
    ["outcome_achieved", [replied.revisionId]],
    ["result_delivered", [replied.revisionId]],
  ];
  assert.deepEqual(confirmedBy(confirmations), bothByReply);
  assert.deepEqual(confirmedBy(ledger.getRequest(requestId).closure?.confirmations), bothByReply);
  for (const confirmation of confirmations) {
    assert.deepEqual(
      confirmation.evidence.map((evidence) =>
        evidence.kind === "revision" ? evidence.revision.body.slice(0, 10) : evidence.kind,
      ),
      ["원인은 결제 재시도"],
    );
  }
  // Jira 기록의 판본은 접수할 때의 하나뿐이고, 회신 기록의 판본은 둘이다.
  assert.deepEqual(
    ledger.getRequest(requestId).records.map((record) => [record.source, record.revisions.length]),
    [
      ["slack", 1],
      ["jira", 1],
      ["slack", 2],
    ],
  );
});

test("S1: Jira 티켓이 먼저 따로 접수돼 있었으면 합쳐서 한 요청으로 묶고, 사용자가 관계없는 기록을 끊으면 비서가 다시 붙이지 못한다", (t) => {
  const { ledger, setClock, requestId, records, slackReply, tasks } = receiveVoc(t);
  // 같은 티켓을 가리키는 요청이 미정으로 따로 접수돼 있었다.
  const duplicate = ledger.createRequest(triage, {
    decided: { title: "VOC-482 확인" },
    undecided: true,
    intake: [records.jira],
  }).id;
  const extra = ledger.addTask(triage, {
    requestId: duplicate,
    work: "고객에게 환불 안내",
    assignee: seoyun,
  });
  // 다른 고객의 문의 메시지가 잘못 묶였다.
  const stray = ledger.addRevision(connector, {
    source: "slack",
    sourceId: "C0CS/2000",
    originalAt: at("09:10"),
    body: "쿠폰이 적용되지 않는다는 다른 고객 문의입니다.",
    author: seoyun,
  });
  const strayLink = ledger.linkRecord(triage, {
    recordId: stray.recordId,
    requestId,
    role: "progress",
  });
  assert.equal(ledger.listRequests().length, 2);

  setClock("09:30");
  ledger.mergeRequests(triage, { fromRequestId: duplicate, intoRequestId: requestId });
  ledger.unlinkRecord(user, { linkId: strayLink.id, reason: "다른 고객의 문의다" });

  // 한 요청으로 묶였다. 같은 Jira 기록의 접수 원본 연결은 하나이고, 따로 접수됐던 요청을 찾아도 이 요청이 나온다.
  assert.deepEqual(
    ledger.listRequests().map((request) => request.id),
    [requestId],
  );
  const merged = ledger.getRequest(duplicate);
  assert.equal(merged.id, requestId);
  assert.deepEqual(
    merged.links.map((link) => [link.recordId, link.role]),
    [
      [records.slack, "intake"],
      [records.jira, "intake"],
    ],
  );
  assert.deepEqual(
    merged.tasks.map((task) => task.id),
    [tasks.investigate, tasks.fix, tasks.reply, extra.id],
  );
  assert.equal(merged.title.value, "구독 중복 결제 VOC 확인");
  assert.throws(
    () => ledger.linkRecord(triage, { recordId: stray.recordId, requestId, role: "intake" }),
    rejectedWith("link_severed_by_user"),
  );
  assert.throws(
    () => ledger.addTask(triage, { requestId: duplicate, work: "합쳐진 요청에 더하는 작업" }),
    (error: unknown) =>
      error instanceof LedgerError &&
      error.code === "request_merged" &&
      error.mergedInto === requestId,
  );

  // 묶은 뒤에도 같은 길로 닫힌다. 사용자가 끝났다고 직접 표시하면 확인을 모두 직접 확인한 것으로 채운다.
  setClock("11:40");
  slackReply("11:35", "원인과 조치 결과를 정리해 답했습니다.");
  ledger.closeRequest(user, { requestId, closedReason: "completed" });
  assert.deepEqual(
    ledger
      .getRequest(requestId)
      .closure?.confirmations.map((confirmation) => confirmation.filledBy),
    ["user", "user"],
  );
});

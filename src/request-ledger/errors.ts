/** 어떤 규칙을 어겼는지 알려 주는 코드. 규칙이 늘면 여기에 더한다. */
export type LedgerErrorCode =
  /** 파일의 스키마 버전이 이 코드가 아는 것보다 높다 */
  | "schema_version_too_new"
  /** 파일의 스키마 버전이 음수처럼 이 코드가 만든 적 없는 값이다 */
  | "schema_version_invalid"
  /** 예전 버전의 파일에 새 형태로 옮길 수 없는 시각이 있다. 파일은 그대로 두고 열지 않는다 */
  | "unmigratable_time"
  /** 여는 동안 다른 프로그램이 파일의 저널 모드를 계속 바꿔, 정해진 횟수 안에 WAL 모드로 열지 못했다 */
  | "journal_mode_unstable"
  /** 쓰기 콜백이 동기로 끝나지 않고 Promise를 돌려줬다 */
  | "async_write"
  /** 이미 끝난 쓰기로 값이나 변경 이력을 쓰려 했다 */
  | "write_ended"
  /** 닫은 원장을 불렀다 */
  | "ledger_closed"
  /** 쓰기에 주체를 밝히지 않았거나 주체의 형태가 틀렸다 */
  | "invalid_actor"
  /** 인자의 형태가 틀렸다 */
  | "invalid_argument"
  /** 시각으로 읽을 수 없거나, 시간대가 없거나, 마이크로초보다 잘게 적혔다 */
  | "invalid_time"
  /** 주체(party)의 형태가 틀렸다 */
  | "invalid_party"
  /** 제목이 비어 있다 */
  | "title_required"
  /** 사용자만 할 수 있는 쓰기를 비서가 했다 */
  | "requires_user"
  /** 비서만 할 수 있는 쓰기를 사용자가 했다 */
  | "requires_assistant"
  /** 가리킨 요청이 없다 */
  | "request_not_found"
  /** 가리킨 작업이 없다 */
  | "task_not_found"
  /** 가리킨 기록이 없다 */
  | "record_not_found"
  /** 가리킨 확인할 사항이 없다 */
  | "open_item_not_found"
  /** 가리킨 알릴 일이 없다 */
  | "notice_not_found"
  /** 가리킨 준비 자료가 없다 */
  | "material_not_found"
  /** 사용자 지정이 걸린 값을 비서가 조건을 채우지 않고 바꾸려 했다. 어긋난 값은 `fields`에 있다 */
  | "user_set_protected"
  /** 사용자가 바로잡은 작업의 값을 비서가 나중 판본 없이 바꾸려 했다. 어긋난 값은 `fields`에 있다 */
  | "user_corrected_protected"
  /** 미정은 등록할 때만 붙일 수 있다 */
  | "undecided_only_at_creation"
  /** 근거로 가리킨 판본이나 확인할 사항이 없다 */
  | "evidence_not_found"
  /** 근거로 달 수 없는 것을 달았다. 직접 맡긴 말, 비서가 단 사용자 확인이나 답이 그렇다 */
  | "evidence_not_allowed"
  /** 사유가 있어야 하는 쓰기에 사유가 없다. 비서의 취소가 그렇다 */
  | "reason_required"
  /** 근거가 있어야 하는 쓰기에 근거가 없다 */
  | "evidence_required"
  /** 단 근거의 시각이 조건보다 이르다 */
  | "evidence_too_early"
  /**
   * 사용자의 정정보다 뒤인 근거가 사용자가 되돌린 결정에 달았던 것뿐이다.
   * 작업이면 되돌린 완료나 취소, 요청이면 거둔 사유나 다시 연 닫힘이다
   */
  | "evidence_overruled"
  /** 답하면서 바꾸려는 값이 그 확인할 사항이 달린 요청이나 그 요청의 작업의 것이 아니다 */
  | "change_outside_request"
  /** 답하면서 한 대상에 같은 쓰기를 두 번 넣었다 */
  | "duplicate_change"
  /** 원본 시각이 같은데 본문이 다른 판본이다 */
  | "revision_conflict"
  /** 직접 맡긴 말은 접수 원본으로만 연결한다 */
  | "conversation_record_intake_only"
  /** 같은 기록이 같은 요청(과 작업)에 같은 역할로 이미 연결돼 있다 */
  | "link_exists"
  /** 작업이 가리킨 요청에 속하지 않는다 */
  | "task_not_in_request"
  /** 대기 대상 없이 상태를 대기로 쓰려 했거나, 대기가 아닌 작업에 대기 대상을 적으려 했다 */
  | "waiting_target_mismatch"
  /** 완료와 취소는 `updateTask`로 쓸 수 없다 */
  | "finish_with_dedicated_write"
  /** 이미 완료했거나 취소한 작업이다 */
  | "task_already_finished"
  /** 사용자가 표시한 완료나 사용자가 취소한 작업을 비서가 되돌리려 했다 */
  | "user_finished_protected"
  /** 먼저 끝나야 하는 작업이 같은 요청에 없거나, 자기 자신이거나, 따라가면 자기에게 돌아온다 */
  | "invalid_dependency"
  /** 이미 푼 확인할 사항에 다시 답하려 했다 */
  | "open_item_already_resolved"
  /** 확인할 사항이 가리킨 작업에 달린 것이 아니다 */
  | "open_item_not_on_task"
  /** 아직 전하지 않은 알릴 일을 봤다고 표시하려 했다 */
  | "notice_not_delivered"
  /** 가리킨 보류가 없다. 이미 푼 보류도 없는 보류다 */
  | "hold_not_found"
  /** 요청에 건 보류를 작업 하나에서만 풀려 했거나, 가리킨 작업에 건 보류가 아니다 */
  | "hold_not_on_task"
  /** 재개 조건이 없는 보류를 비서가 풀려 했다 */
  | "hold_without_resume_condition"
  /** 닫힌 요청에는 할 수 없는 쓰기다. 먼저 다시 연다 */
  | "request_closed"
  /** 닫히지 않은 요청을 다시 열려 했다 */
  | "request_not_closed"
  /**
   * 끝내기로 정한 요청에 다른 이유로 닫거나 다시 끝내기로 정하려 했거나, 그 결정을 가리키지 않고 닫으려 했거나,
   * 요청자나 넘겨받는 쪽을 바꾸려 했다. 먼저 사유를 거둔다. 어긋난 값이 있으면 `fields`에 있다
   */
  | "ending_in_effect"
  /** 가리킨 끝내기로 한 사유가 그 요청의 지금 결정이 아니다. 거뒀거나, 다시 정했거나, 끝내기로 정한 적이 없다 */
  | "ending_not_current"
  /** 끝내기로 정한 요청의 작업에만 할 수 있는 쓰기다 */
  | "ending_required"
  /** 철회는 한 번에 닫을 수 없다. 끝내기로 정한 뒤에 닫는다 */
  | "withdrawal_requires_ending"
  /** 요청 아님은 미정인 요청에만 쓴다 */
  | "not_a_request_requires_undecided"
  /** 맡지 않음과 이관은 요청자가 정해져 있어야 한다 */
  | "requester_required"
  /** 닫는 데 필요한 확인이 빠졌다. 빠진 확인은 `fields`에 있다 */
  | "confirmation_missing"
  /** 그 이유에 필요하지 않거나 이미 채운 확인을 채우려 했다. 그 확인은 `fields`에 있다 */
  | "confirmation_not_needed"
  /** 사용자의 결정이나 직접 확인이 든 사유나 닫힘을 비서가 거두거나 다시 열려 했다 */
  | "user_decision_protected"
  /**
   * 다른 요청에 합쳐진 요청의 식별자로 쓰려 했거나, 합쳐진 요청의 맡긴 범위를 요청 전체로 바꾸려 했다
   * (요청 식별자를 보내지 않아도 생긴다). 합쳐진 요청에는 쓸 수 없다.
   * 지금의 요청(끝까지 따라간 것)은 오류의 `mergedInto`에 있다
   */
  | "request_merged"
  /** 가리킨 연결이 없다. 끊은 연결도 없는 연결이다 */
  | "link_not_found"
  /** 사용자가 만들었거나 옮긴 연결을 비서가 끊거나 옮기려 했다 */
  | "user_link_protected"
  /**
   * 사용자가 끊은 기록을 비서가 그 요청에 다시 연결하게 되는 쓰기다.
   * 새로 연결하거나, 그 요청으로 옮기거나, 그 기록이 연결된 요청을 합치는 쓰기가 그렇다
   */
  | "link_severed_by_user"
  /** 사용자가 옮긴 작업을 비서가 옮기려 했다 */
  | "user_placed_protected"
  /**
   * 사용자가 나눈 두 요청을 비서가 한 요청에 모으려 했거나, 사용자가 나눈 요청에서 비서가 작업이나 기록을
   * 빼내려 했다. 어느 요청으로든 옮겨 내는 것과, 어떤 기록의 마지막 남은 연결을 끊는 것이 그렇다.
   * 나가는 쪽 요청의 상태가 기준이고, 받는 쪽이라는 이유로는 거부하지 않는다
   */
  | "user_split_protected"
  /**
   * 사용자가 합친 요청을 비서가 나누려 했거나, 그 요청에서 비서가 작업이나 기록을 빼내려 했다.
   * 어느 요청으로든 옮겨 내는 것과, 어떤 기록의 마지막 남은 연결을 끊는 것이 그렇다.
   * 나가는 쪽 요청의 상태가 기준이고, 받는 쪽이라는 이유로는 거부하지 않는다
   */
  | "user_merged_protected"
  /** 합치려는 두 요청 양쪽에 사용자 지정이 걸려 있고 값이 다르다. 그 값은 `fields`에 있다 */
  | "user_set_conflict"
  /** 옮기려는 작업과 남는 작업 사이에 선후 관계가 있다. 선후 관계를 지우거나 함께 옮긴다 */
  | "dependency_blocks_move"
  /** 가리킨 맡긴 범위가 없다 */
  | "delegation_not_found"
  /** 가리킨 맡긴 범위를 이미 거뒀다 */
  | "delegation_cleared"
  /** 요청이 스스로 갖는 유효한 맡긴 범위가 이미 있다. 식별자로 가리켜 바꾼다 */
  | "delegation_exists"
  /** 요청 전체를 맡긴 요청이 아닌데 맡긴 범위 안의 작업이라고 밝혀 작업을 더하려 했다 */
  | "delegation_not_whole"
  /** 담당이 사용자인 작업을 맡긴 범위 안의 작업이라고 밝혀 더하려 했다 */
  | "delegated_task_user_assigned"
  /** 맡긴 범위에 고를 수 없는 작업이다. 그 범위의 요청에 있지도, 그 범위를 따르지도 않는다 */
  | "task_not_selectable"
  /** 판단할 때 본 맡긴 범위나 그 내용의 순번이 그 작업이 지금 따르는 것과 다르다 */
  | "delegation_mismatch"
  /** 배정을 만들 수 없는 작업이다. 이어 갈 수 없는 사유는 `fields`에 있다 */
  | "assignment_blocked"
  /** 그 작업에 진행 중인 배정이 이미 있다 */
  | "assignment_active"
  /** 가리킨 배정이 없다 */
  | "assignment_not_found"
  /** 같은 식별자의 배정이 다른 작업의 것이다 */
  | "assignment_conflict"
  /** 이어받을 수 없는 배정이다. 다른 작업의 배정, 진행 중인 배정, 이미 다른 배정이 이어받은 배정이 그렇다 */
  | "succession_invalid"
  /** 배정에 처음 지시가 없다 */
  | "first_instruction_required"
  /** 진행 중이 아닌(끝났거나 중단된) 배정이다 */
  | "assignment_not_active"
  /** 멈추는 사유가 적힌 배정에는 지시를 더할 수 없다 */
  | "stop_requested"
  /** 이어 갈 수 없는 배정에는 지시를 더할 수 없다. 사유는 `fields`에 있다 */
  | "assignment_unresumable"
  /** 가리킨 보고가 없다 */
  | "report_not_found"
  /** 같은 id의 보고가 이미 있는데 배정이나 내용이 다르다 */
  | "report_conflict"
  /** 가리킨 보고가 그 배정이나 그 배정이 이어받은 배정의 보고가 아니다 */
  | "report_unrelated"
  /** 멈추는 사유가 적히지 않은 배정을 끝내거나 중단하려 했다 */
  | "stop_not_requested"
  /** 적힌 멈추는 사유의 종류와 다르게 끝내거나 중단하려 했다 */
  | "stop_kind_mismatch"
  /** 그 배정의 지시가 아니다 */
  | "instruction_not_in_assignment"
  /** 대상으로 삼은 결과 보고가 그 작업의 배정에 온 결과 보고가 아니거나, 약속한 일에 대한 확인 내용에 적었다 */
  | "result_report_invalid"
  /** 보고 근거를 달 수 있는 조건을 채우지 않았다. 그 대상의 가장 나중 판정이 확인됨이고 그 확인 내용이 본 근거여야 한다 */
  | "artifact_unchecked"
  /** 가장 나중 판정이 부족인데 그 확인 내용이 본 근거만 달았다 */
  | "check_unmet"
  /** 비서가 거둔 확인할 사항이다. 답하거나 다시 거둘 수 없다 */
  | "open_item_voided"
  /** 거둘 수 없는 종류의 확인할 사항이다. 비서가 거둘 수 있는 것은 질문과 승인뿐이다 */
  | "open_item_not_voidable"
  /** 다른 모듈이 남긴 확인할 사항을 거두려 했다 */
  | "open_item_not_own"
  /**
   * 대상을 적은 승인의 규칙에 어긋났다. 작업에 달지 않았거나, 가리킨 보고의 배정의 팀원이 대상 팀원과 다르다
   */
  | "approval_target_invalid"
  /** 출발 배정이 있는 확인할 사항을 그 배정이 속한 작업이 아닌 대상에 달려 했다 */
  | "origin_task_mismatch"
  /** 가리킨 확인 내용이 없다 */
  | "check_not_found"
  /** 가리킨 방향 변경이 없다 */
  | "direction_not_found"
  /**
   * 전달 지시가 가리킨 답이나 방향 변경이 지금 그 배정에 전달할 것이 아니다. 출발 배정과 팀원이나 범위가 다른 배정,
   * 대상을 적은 승인에 대한 승인이라는 답, 이미 전달한 것, 대상 배정이 아닌 배정이 그렇다
   */
  | "relay_not_deliverable"
  /**
   * 처음 지시가 가리킬 수 없는 것을 가리켰다. 방향 변경은 그 작업이 지금 속한 요청이나 그 작업에 준 것이어야 하고,
   * 승인의 답은 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답이어야 한다
   */
  | "first_instruction_ref_invalid"
  /** 넘긴 판단의 기준이 그 요청의 지금 기준 순번과 다르다. 다시 판단한다 */
  | "plan_basis_stale"
  /** 다음 작업 판단에 넘긴 답이 그 요청에 있고 사용자가 답한 확인할 사항이 아니다 */
  | "plan_answer_invalid"
  /** 요청 전체에 보류가 걸린 요청에는 할 수 없는 쓰기다 */
  | "request_on_hold"
  /**
   * 배정의 허용 항목에 근거로 적은 승인이 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답이 아니거나,
   * 그 승인의 대상 허용 항목 가운데 식별자와 판본이 같은 것이 없다
   */
  | "permit_basis_invalid";

/** 계약을 어긴 호출에 던지는 오류. 거부된 쓰기는 아무것도 바꾸지 않는다. */
export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  /** 한 쓰기에 든 값 가운데 규칙에 어긋난 값의 이름. 값 때문에 거부된 것이 아니면 비어 있다. */
  readonly fields: readonly string[];
  /** `request_merged` 오류이면 그 요청이 합쳐져 들어간 지금의 요청. 그 밖의 오류에는 없다(null). */
  readonly mergedInto: string | null;

  constructor(
    code: LedgerErrorCode,
    message: string,
    fields: readonly string[] = [],
    mergedInto: string | null = null,
  ) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.fields = [...fields];
    this.mergedInto = mergedInto;
  }
}

# 데이터 모델: request-ledger

[request-ledger 스펙](SPEC-request-ledger.md)이 정한 "저장하는 것"을 SQLite 테이블과 컬럼으로 옮긴 문서다. 규칙은 스펙이 정하고, 이 문서는 그 규칙을 지키는 데 필요한 값을 어디에 두는지만 정한다. 둘이 어긋나면 스펙이 맞고 이 문서를 고친다. 테이블을 바꿀 때는 이 문서를 먼저 고치고 `src/request-ledger/migrations.ts`에 마이그레이션을 더한다.

1~5단계의 테이블은 구현돼 있다. 6단계(맡긴 일과 팀원의 작업)의 테이블은 `coordination`과 `agent-runtime` 스펙을 쓴 뒤에 "6단계의 테이블"에 정했다.

## 공통 규칙

- **테이블** — 모두 `STRICT`다. 연결을 열 때마다 `PRAGMA foreign_keys = ON`을 켠다.
- **식별자** — 원장을 열 때 받은 `newId`로 만든 `TEXT`다. 변경 이력만 자동으로 늘어나는 순번을 쓴다.
- **예/아니오** — `INTEGER`에 `0`과 `1`만 쓰고 `CHECK`로 막는다.
- **정해진 값** — 상태나 종류처럼 값이 정해진 컬럼은 스펙의 코드를 `TEXT`로 저장하고 `CHECK`로 막는다. `changes`의 `target_kind`와 `action`만 예외다. 작업이 늘 때마다 값이 늘고 마이그레이션 1이 만든 테이블이라 `CHECK`를 걸지 않으며, 쓰기 함수가 정해진 값만 쓴다.
- **지금 유효한 것만 둔다** — 푼 보류, 끊은 연결, 거둔 사유와 그때까지 채운 확인은 테이블에서 지우고 변경 이력에만 남긴다. 요청, 작업, 기록, 판본, 확인할 사항, 알릴 일, 준비 자료는 지우지 않는다. 6단계의 테이블도 지우지 않는다. 거둔 맡긴 범위와 거둔 확인할 사항은 거뒀다는 값을 적어 남긴다. 배정이 그것들을 식별자로 가리키기 때문이다.
- **보호에 쓰는 값은 처음부터 적는다** — 사용자가 만든 연결, 사용자가 바로잡은 시각처럼 뒤 작업의 검사가 읽는 값은, 그 일이 처음 일어날 수 있는 작업부터 기록한다. 검사를 더하는 작업이 뒤에 있어도 그 전에 생긴 사용자의 지시를 잊지 않는다. 아래 표의 "처음 쓰는 작업"이 이 기준이다.
- **기존 줄이 있는 테이블에 컬럼을 더할 때** — 비울 수 없는 컬럼은 상수 기본값으로 더한 뒤 실제 값으로 채운다. 마이그레이션 1과 2는 고치지 않는다.
- **색인** — 아래에 적은 것만 만든다. 나머지는 조회가 느려질 때 더한다.

### 시각

모든 시각은 UTC이고 소수점 아래 여섯 자리(마이크로초)까지 적은 한 가지 형태로만 저장한다.

```
2026-11-28T03:04:05.678000Z
```

- 길이와 형태가 같아 문자열 비교가 곧 시각 비교다. 연도는 0000부터 9999까지만 받는다.
- 원장의 시계는 밀리초까지 주므로 뒤 세 자리를 `000`으로 채운다.
- 원본 시각과 기한처럼 밖에서 받은 시각은 `Date`이거나 시간대가 붙은 ISO 8601 문자열이어야 하고, 쓰기 함수가 위 형태로 바꿔 저장한다. 시간대가 없거나, 시각으로 읽을 수 없거나, 소수점 아래 일곱째 자리부터 0이 아닌 숫자가 있는 값은 줄이지 않고 거부한다. 일곱째 자리부터가 모두 0이면 잃는 것이 없으므로 받는다. 더 잘게 주는 출처의 시각을 어떻게 줄일지는 커넥터가 정한다.
- 기한도 시각으로 저장하며, 날짜만 있는 기한을 몇 시로 볼지는 값을 쓰는 쪽이 정한다.
- 버전 2까지의 파일에 밀리초 형태로 저장된 `changes.at`과 `requests.created_at`은 작업 4의 마이그레이션에서 위 형태로 바꾼다. 뜻은 바뀌지 않는다. 연도가 네 자리가 아닌 시각처럼 위 형태로 옮길 수 없는 값이 있으면 올리지 않고 오류를 내며 파일은 그대로 둔다.

### 주체

주체(`party`)는 JSON 문자열로 저장한다. 사용자는 `{"kind":"user"}`이고, 나머지는 종류와 이름을 담으며 채널에서의 식별자를 알면 출처와 함께 담는다.

```json
{"kind":"person","name":"김지원","source":"slack","externalId":"U0000001"}
{"kind":"team","name":"CS팀"}
```

`source`와 `externalId`는 둘 다 있거나 둘 다 없다. 두 주체가 같은지는 **주체 키**로 가린다. 주체 키는 종류와, 식별자가 있으면 출처와 식별자, 없으면 이름을 JSON 배열로 적은 문자열이다(`["person","id","slack","U0000001"]`, `["team","name","CS팀"]`, `["user"]`). 주체 키가 같으면 같은 주체다. 주체 키를 저장하는 컬럼은 같은 쓰기에서 주체로부터 만든다. 쓰려는 값이 지금 값과 같은지도 JSON 문자열이 아니라 주체 키로 가린다.

### 근거 참조

쓰기에 단 근거는 JSON 배열로 저장한다. 한 건은 아래 넷 가운데 하나다.

```json
{"kind":"revision","revisionId":"…"}
{"kind":"artifact","artifactId":"…"}
{"kind":"user_confirmation","confirmation":"result_delivered","partyKey":"…"}
{"kind":"answer","openItemId":"…"}
```

판본과 보고 근거는 지워지지 않으므로 식별자만 적는다. `artifact`는 6단계에서 쓴다. `user_confirmation`의 `confirmation`과 `partyKey`는 닫힘의 확인을 직접 채울 때만 적는다. 근거의 시각은 판본이면 원본 시각, 보고 근거면 보고를 받은 시각이고, 그 쓰기 안에서 판본이나 보고를 읽어 구한다.

### 쓰기 순번

스펙에서 "앞뒤는 변경 이력의 순번으로 가린다"는 규칙은 **쓰기 순번**으로 확인한다. 쓰기 순번은 그 쓰기가 남긴 변경 이력 가운데 첫 건의 순번이다. 한 쓰기가 변경 이력을 여러 건 남겨도 쓰기 순번은 하나이므로, 두 값의 쓰기 순번이 같으면 같은 쓰기에서 함께 들어온 것이다. 아래 표에서 이름이 `_seq`로 끝나는 컬럼은 모두 쓰기 순번이다.

- 쓰기 순번은 쓰기 잠금을 잡은 뒤 `changes`의 다음 순번을 읽어 정한다. 그 쓰기의 첫 건은 이 순번으로 저장하고, 같은 쓰기의 다음 건과 상태 컬럼에 같은 값을 쓴다. 변경 이력을 남기기 전에도 쓰기 순번을 알 수 있다.
- 값을 바꾼 쓰기는 변경 이력을 한 건 이상 남긴다. 거부된 쓰기와 아무것도 바꾸지 않은 쓰기는 순번을 쓰지 않는다.

## 테이블 한눈에

| 테이블 | 저장하는 것 | 만드는 작업 |
|---|---|---|
| `changes` | 변경 이력 | 작업 2 (있음), 작업 4에서 컬럼 추가 |
| `requests` | 요청과 요청 단위의 값, 닫힘 | 작업 2 (있음), 작업 4에서 컬럼 추가 |
| `records` | 근거 기록 | 작업 6 |
| `revisions` | 판본 | 작업 6 |
| `tasks` | 작업 | 작업 6 (테이블), 작업 7 (쓰는 함수) |
| `links` | 기록과 요청의 연결 | 작업 6 |
| `task_dependencies` | 먼저 끝나야 하는 작업 | 작업 7 |
| `open_items` | 확인할 사항 | 작업 8 |
| `notices` | 알릴 일 | 작업 10 |
| `materials` | 준비 자료 | 작업 10 |
| `holds` | 보류 | 작업 11 |
| `endings` | 끝내기로 한 사유 | 작업 14 |
| `confirmations` | 닫는 데 채운 확인 | 작업 14 (끝내기로 정할 때 채우는 확인), 작업 15 (나머지) |
| `severed_links` | 사용자가 끊은 연결이라는 표시 | 작업 17 |
| `user_splits` | 사용자가 나눈 요청이라는 표시 | 작업 17 |

`requests`와 `tasks`는 처음 컬럼을 더하거나 만들 때 5단계까지 쓰는 컬럼을 모두 넣는다. 나머지 테이블은 표에 적은 작업에서 마이그레이션 하나로 만든다. `links`가 `tasks`를 가리키고, 가리키는 테이블이 없으면 `links`에 줄을 넣을 수 없으므로 `tasks` 테이블은 작업 6의 마이그레이션에서 만들고 쓰는 함수는 작업 7에서 만든다.

```
requests ─┬─ tasks ── task_dependencies
          ├─ links ── records ── revisions
          ├─ open_items
          ├─ notices
          ├─ materials
          ├─ holds
          ├─ endings
          ├─ confirmations
          ├─ severed_links
          └─ user_splits
changes (모든 쓰기)
```

요청에 딸린 테이블(`links`, `open_items`, `notices`, `materials`, `holds`)은 모양이 같다. `request_id`는 항상 있고, 작업 하나를 가리킬 때만 `task_id`가 있다. `task_id`가 있으면 `request_id`는 그 작업이 속한 요청과 같아야 한다. 작업을 다른 요청으로 옮길 때 함께 바꾸는 줄은 "합치기와 나누기에서 함께 바뀌는 것"에 적는다.

## 변경 이력

### `changes`

작업 2에서 만든 테이블에 작업 4에서 컬럼 넷을 더한다.

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `seq` | INTEGER, 자동 증가 기본 키 | 순번 |
| `at` | TEXT | 쓰기 잠금을 잡은 뒤 읽은 시각 |
| `actor` | TEXT (JSON) | 쓴 주체. 사용자와 창구, 또는 비서와 모듈 이름 |
| `target_kind` | TEXT | 대상의 종류. `request`, `task`, `record`, `link`, `hold`, `open_item`, `notice`, `material` |
| `target_id` | TEXT | 대상의 식별자 |
| `before_value` | TEXT (JSON) | 바뀐 항목의 이전 값. 새로 만든 것이면 `null` |
| `after_value` | TEXT (JSON) | 바뀐 항목의 새 값. 지운 것이면 `null` |
| `evidence` | TEXT (JSON) | 근거 참조의 배열 |
| `reason` | TEXT, 비어 있을 수 있음 | 사유 |
| `write_seq` | INTEGER (추가) | 쓰기 순번. 같은 쓰기가 남긴 건은 값이 같다 |
| `action` | TEXT (추가) | 이 건을 만든 쓰기. 공개 계약의 함수 이름으로 적는다. 예: `updateRequest` |
| `request_id` | TEXT, 비어 있을 수 있음 (추가) | 쓸 때 대상이 속해 있던 요청. 요청에 속하지 않는 대상(기록과 판본)은 비운다. 외래 키를 걸지 않는다 |
| `applies_to` | TEXT, 비어 있을 수 있음 (추가) | 사용자가 밝힌 정정의 적용 범위. `this_request` 또는 `similar_future`. 밝히지 않았거나 비서의 쓰기면 비운다 |

색인: `(request_id, seq)`, `(target_kind, target_id, seq)`.

- **한 건의 단위** — 쓰기 하나가 대상 하나에 `action`마다 한 건을 남긴다. `updateRequest`가 값 셋을 바꾸면 한 건이고, 이전 값과 새 값에는 바뀐 항목만 들어간다. 값뿐 아니라 정한 주체와 사용자 지정, 반영된 근거의 시각이 바뀐 것도 적는다. 준비 자료처럼 값이 여럿인 줄을 고칠 때도 바뀐 항목만 적는다.
- **답하면서 값을 바꾸는 쓰기** — 답은 `resolveOpenItem`으로, 값 변경은 그 값을 쓰는 함수의 이름(`updateRequest`, `confirmClosure` 등)으로 `action`을 적는다. 쓰기 순번이 같아 한 쓰기임을 알 수 있다. 한 대상에 같은 `action`을 두 번 넣을 수 없으므로, 한 쓰기 안에서 대상과 `action`이 같은 건은 하나뿐이다.
- **기록을 옮기는 쓰기** — 옮긴 연결마다 한 건을 남기고, 떠나는 요청과 받는 요청의 건은 한 쓰기 안에서 요청마다 하나로 모은다. 답하면서 기록 여럿을 옮겨도 한 요청에 `moveRecord` 건은 하나이고, 그 건에 나간 것과 들어온 것을 함께 적는다. 같은 요청 안에서 작업만 바꾸는 옮기기는 연결의 건만 남기되, 그 옮기기로 끊었다는 표시가 사라지면 요청의 건도 남긴다. 한 답에서 기록 여럿을 연결하거나 끊으면서 표시가 바뀔 때의 요청의 건도 쓰기 이름마다 요청에 하나로 모은다.
- **끊었다는 표시와 나눴다는 표시** — 따로 대상으로 삼지 않고 요청의 건에 적는다. 그 쓰기에서 생긴 쌍과 사라진 쌍을 각각 적고, 이미 있어 바뀌지 않은 쌍은 적지 않는다. 한 쓰기 안에서 같은 쌍이 여러 번 바뀌면 쓰기 전과 쓰기 뒤를 비교해 실제로 달라진 것만 한 번 적는다. 변경 이력을 순번대로 적용하면 테이블의 지금 상태가 나와야 한다.
- **요청마다 모은 건의 사유** — 모은 것들의 사유가 같으면 그 사유를 건의 사유로 적고, 다르면 건의 사유는 비운다. 어느 경우든 옮기거나 연결하거나 끊은 것마다의 사유를 건의 새 값에 대상과 함께 적는다.
- **끝내기로 한 사유, 닫힘, 확인** — 대상은 요청이다. 거두거나 다시 열 때 지운 사유와 확인은 이전 값에 모두 적는다. 사유에는 정한 쓰기 순번도 적는다.
- **지우거나 새로 만든 줄** — 풀어서 지운 보류, 끊어서 지운 연결은 대상마다 한 건을 남기고 이전 값에 줄의 내용을 모두 적는다.
- **본문은 옮겨 적지 않는다** — 판본의 본문처럼 다른 테이블에 지워지지 않고 남는 내용은 식별자만 적는다. 바꾸면 사라지는 값(준비 자료의 이전 내용, 요청의 이전 값)은 그대로 적는다.
- **적용 범위** — 사용자가 밝힌 값만 저장하고, 밝힌 값은 그 쓰기가 남긴 모든 건에 적는다. 밝히지 않은 건은 조회할 때 스펙의 "정정의 적용 범위"가 정한 기본값을 `action`으로 골라 채우고, 밝힌 것인지 기본값인지를 함께 돌려준다.
- **두 요청에 걸친 쓰기** — 합치기, 나누기, 작업이나 기록 옮기기는 아래를 모두 남긴다.
  - 떠나는 요청과 받는 요청에 한 건씩. 상대 요청과, 옮긴 것의 종류와 식별자를 적는다. 요청 단위의 값이 바뀌었으면 이전 값과 새 값도 적는다.
  - 옮긴 작업마다 한 건. 이전 요청과 새 요청을 적는다. `request_id`는 받는 요청이다.
  - 그 쓰기에서 지우거나 새로 만든 줄마다 한 건. 요청의 보류가 작업의 보류로 바뀌면 지운 보류와 새 보류를 각각 남기고, 새 보류의 새 값에 원래 보류의 식별자를 적는다. 같은 연결이 겹쳐 하나로 합쳐지면 사라진 연결의 이전 값과 남은 연결의 식별자를 적는다.
- **요청 조회의 변경 이력** — `request_id`가 그 요청이거나 그 요청으로 합쳐진 요청인 건과, 지금 그 요청에 있는 것(작업, 연결, 보류, 확인할 사항, 알릴 일, 준비 자료)을 대상으로 한 건이다. 그래서 여러 번 옮겨 온 작업의 예전 이력도 작업의 식별자로 찾는다.
- **버전 2까지의 파일** — 있던 줄은 `write_seq`를 `seq`로, `action`을 `createRequest`로, 대상이 요청인 줄의 `request_id`를 `target_id`로 채운다. `requests`에 줄이 없는 요청의 이력도 그대로 남긴다.
- `changesSince`와 요청 조회는 더한 컬럼을 함께 돌려준다.

## 요청

### `requests`

작업 2에서 만든 테이블(`id`, `title`, `created_at`)에 작업 4에서 나머지 컬럼을 더한다.

**기본**

| 컬럼 | 타입 | 내용 | 처음 쓰는 작업 |
|---|---|---|---|
| `id` | TEXT, 기본 키 | 요청의 식별자 | 2 |
| `created_at` | TEXT | 접수 시각 | 2 |
| `created_seq` | INTEGER | 등록한 쓰기 순번. 접수 시각이 같을 때 등록한 순서를 가린다 | 4 |
| `undecided` | INTEGER 0/1 | 미정. 처리할 요청인지 아직 정해지지 않았다 | 4 |
| `user_order` | INTEGER, 비어 있을 수 있음 | 사용자가 정한 처리 순서 | 13 |
| `progress` | TEXT, 비어 있을 수 있음 | 진척 | 10 |
| `added_seq` | INTEGER | 이 요청에 기록이 연결됐거나 작업이 더해진 마지막 쓰기 순번. 옮겨 온 것과 합쳐 온 것도 센다 | 6 |

**값** — 값마다 값, 정한 주체, 사용자 지정이 걸린 시각을 나란히 둔다. 정한 주체는 `user`, `assistant`이고 빈 값에는 없다. 사용자 지정이 걸린 시각이 비어 있으면 사용자 지정이 없는 것이다. 모두 작업 4부터 쓴다.

| 값 | 값 컬럼 | 정한 주체 | 사용자 지정이 걸린 시각 | 그 밖 |
|---|---|---|---|---|
| 제목 | `title` TEXT, 비울 수 없음 | `title_set_by` | `title_user_set_at` | `title_written_seq` |
| 요청자 | `requester` TEXT (주체) | `requester_set_by` | `requester_user_set_at` | |
| 약속한 결과 | `promise` TEXT (JSON) | `promise_set_by` | `promise_user_set_at` | `promise_evidence_at`, `promise_work_seq` |
| 기한 | `due` TEXT (시각) | `due_set_by` | `due_user_set_at` | `due_evidence_at` |
| 긴급도 | `urgency` TEXT (`high`, `medium`, `low`) | `urgency_set_by` | `urgency_user_set_at` | |
| 중요도 | `importance` TEXT (`high`, `medium`, `low`) | `importance_set_by` | `importance_user_set_at` | |

- `promise`는 `{"work":"…","notify":[주체, …]}`다. `work`는 해 주기로 한 일, `notify`는 결과를 알릴 사람들이다.
- `title_written_seq`는 제목의 값이 바뀌었거나 제목에 사용자 지정이 걸린 마지막 쓰기 순번이다. 사용자 지정이 걸린 제목을 비서가 바꿀 수 있는지는 `added_seq > title_written_seq`로 가린다. 제목과 같은 쓰기에서 함께 들어온 것은 두 값이 같아 세지 않는다.
- `promise_evidence_at`과 `due_evidence_at`은 그 값에 마지막으로 반영된 근거 판본의 원본 시각이고, 근거를 단 쓰기가 생기는 작업 6부터 적는다. 나중 판본인지는 원본 시각이 사용자 지정이 걸린 시각보다 뒤이고 이 시각보다 앞서지 않는지로 가린다. 사용자 지정이 걸려 있을 때만 검사하고, 사용자 지정을 풀면 이 시각 때문에 거부하지 않는다.
- `promise_work_seq`는 해 주기로 한 일이 마지막으로 바뀌었거나, 합치면서 다른 요청의 약속한 결과를 가져온 쓰기 순번이다. 가져온 약속의 해 주기로 한 일이 글자로 같아도 바꾼다. 6단계에서 그 전에 남긴 확인 내용을 판정으로 세지 않는 데 쓴다.
- **버전 2까지의 파일** — 있던 요청은 그 요청을 등록한 변경 이력에서 채운다. `created_seq`, `title_written_seq`, `added_seq`는 그 건의 순번이고, `title_set_by`는 그 건의 주체다. 사용자가 등록한 요청이면 제목에 사용자 지정을 걸어 `title_user_set_at`을 접수 시각으로 채운다.

**닫힘과 묶음**

| 컬럼 | 타입 | 내용 | 처음 쓰는 작업 |
|---|---|---|---|
| `closed_reason` | TEXT, 비어 있을 수 있음 | 닫힌 이유. `completed`, `withdrawn`, `transferred`, `declined`, `not_a_request`. 비어 있으면 열린 요청이다 | 15 |
| `closed_at` | TEXT, 비어 있을 수 있음 | 닫힌 시각 | 15 |
| `closed_transferee` | TEXT (주체), 비어 있을 수 있음 | 이관으로 닫혔을 때 넘겨받은 쪽 | 15 |
| `user_reverted_at` | TEXT, 비어 있을 수 있음 | 사용자가 마지막으로 사유를 거뒀거나 다시 연 시각. 사용자가 사유를 거두는 작업 14부터 적고, 검사는 작업 16에서 더한다 | 14 |
| `overruled_evidence` | TEXT (JSON) | 사용자가 거둔 사유나 다시 연 닫힘에 달았던 근거 참조의 배열. 확인을 채운 근거와, 그 결정을 세우거나 닫은 쓰기에 단 근거를 모두 넣는다. 되돌릴 때마다 더한다. 비서가 다시 결정을 세울 때 여기에 든 근거는 사용자가 되돌린 뒤의 근거로 세지 않는다. 검사는 작업 16에서 더한다 | 14 |
| `merged_into` | TEXT, 비어 있을 수 있음, `requests(id)` 참조 | 합쳐져 들어간 요청. 값이 있으면 목록에 나오지 않는다. 이 요청을 조회하면 `merged_into`를 끝까지 따라간 요청을 돌려주고, 이 요청의 식별자로 부른 쓰기는 거부한다 | 18 |
| `user_merged` | INTEGER 0/1 | 사용자가 다른 요청을 이 요청에 합쳤다. 비서가 나눌 수 없고 작업과 기록을 다른 요청으로 옮겨 낼 수도 없다. 이 요청이 다른 요청에 합쳐지면 그 요청의 값도 `1`이 된다 | 18 |

다시 열면 `closed_reason`, `closed_at`, `closed_transferee`를 비우고 `confirmations`의 줄을 지운다.

## 작업

### `tasks`

| 컬럼 | 타입 | 내용 | 처음 쓰는 작업 |
|---|---|---|---|
| `id` | TEXT, 기본 키 | 작업의 식별자 | 7 |
| `request_id` | TEXT, `requests(id)` 참조 | 속한 요청 | 7 |
| `created_at` | TEXT | 더한 시각 | 7 |
| `added_seq` | INTEGER | 더한 쓰기 순번. 요청 안에서 작업의 순서이고, 끝내기로 정하기 전에 더한 작업인지 가리는 기준이다. 옮겨도 바뀌지 않는다 | 7 |
| `work` | TEXT | 할 일 | 7 |
| `work_seq` | INTEGER | 할 일이 마지막으로 바뀐 쓰기 순번 | 7 |
| `status` | TEXT | `todo`, `in_progress`, `waiting`, `done`, `cancelled` | 7 |
| `assignee` | TEXT (주체), 비어 있을 수 있음 | 담당 | 7 |
| `waiting_for` | TEXT (주체), 비어 있을 수 있음 | 대기 대상의 주체. 상태가 대기이면 있어야 한다 | 7 |
| `waiting_what` | TEXT, 비어 있을 수 있음 | 대기 대상에게 요청한 내용 | 7 |
| `status_corrected_at` | TEXT, 비어 있을 수 있음 | 사용자가 상태를 마지막으로 바로잡은 시각. 완료를 되돌린 것도 포함한다. 검사는 작업 9에서 더한다 | 7 |
| `status_evidence_at` | TEXT, 비어 있을 수 있음 | 상태에 마지막으로 반영된 근거의 시각 | 7 |
| `assignee_corrected_at`, `assignee_evidence_at` | TEXT, 비어 있을 수 있음 | 담당에 대한 같은 두 값 | 7 |
| `waiting_corrected_at`, `waiting_evidence_at` | TEXT, 비어 있을 수 있음 | 대기 대상에 대한 같은 두 값 | 7 |
| `finished_by` | TEXT, 비어 있을 수 있음 | 완료나 취소를 쓴 쪽. `user`, `assistant`. 끝나지 않은 작업은 비어 있다 | 7 |
| `finished_at` | TEXT, 비어 있을 수 있음 | 완료나 취소를 쓴 시각 | 7 |
| `finished_evidence_at` | TEXT, 비어 있을 수 있음 | 그 쓰기에 단 근거 가운데 가장 늦은 시각. 근거 없이 썼으면 비어 있다 | 7 |
| `finished_seq` | INTEGER, 비어 있을 수 있음 | 그 쓰기의 쓰기 순번. 완료에 단 근거는 변경 이력에서 `write_seq`가 이 값이고 대상이 이 작업이며 `action`이 지금 상태에 맞는 것(완료면 `completeTask`, 취소면 `cancelTask`)인 건에서 찾는다 | 7 |
| `overruled_evidence` | TEXT (JSON) | 사용자가 되돌린 완료나 취소에 달았던 근거 참조의 배열. 되돌릴 때마다 더한다. 비서가 다시 완료로 쓸 때 여기에 든 근거는 사용자의 정정보다 뒤인 근거로 세지 않는다 | 7 |
| `cancel_reason` | TEXT, 비어 있을 수 있음 | 취소한 사유 | 7 |
| `turn` | TEXT (주체), 비어 있을 수 있음 | 사용자가 정한 차례 | 13 |
| `turn_set_at` | TEXT, 비어 있을 수 있음 | 차례를 정한 시각 | 13 |
| `keep_going` | INTEGER 0/1 | 계속하라는 지시. 사유를 거두거나 요청을 닫으면 `0`으로 돌린다 | 14 |
| `user_placed` | INTEGER 0/1 | 사용자가 이 요청으로 옮겼다. 사용자가 합치거나 나누면서 옮긴 작업도 같다. 비서가 옮길 수 없다 | 18 |

색인: `(request_id)`.

- **완료를 확인한 방식**은 따로 저장하지 않는다. 사용자의 완료는 언제나 사용자가 표시한 완료이고 비서의 완료는 언제나 근거가 있어야 하므로, 상태가 완료이고 `finished_by`가 `user`이면 사용자가 표시한 완료, `assistant`이면 기록에서 확인한 완료다.
- 완료나 취소를 되돌리면 `finished_`로 시작하는 컬럼과 `cancel_reason`을 비운다. 비서가 되돌릴 때는 근거 판본의 원본 시각을 `finished_evidence_at`과 비교하고, 그것이 비어 있으면 `finished_at`과 비교한다.
- 작업은 지우지 않는다. 취소는 상태다.

### `task_dependencies`

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `task_id` | TEXT, `tasks(id)` 참조 | 기다리는 작업 |
| `depends_on` | TEXT, `tasks(id)` 참조 | 먼저 끝나야 하는 작업 |

기본 키는 `(task_id, depends_on)`이다. 두 작업이 같은 요청에 있는지와 자기에게 돌아오지 않는지는 쓰기 함수가 검사한다.

## 기록과 연결

### `records`

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 기록의 식별자 |
| `source` | TEXT | 출처. 예: `slack`, `jira`, `conversation` |
| `source_id` | TEXT | 출처 안의 id |

`(source, source_id)`는 유일하다. 출처가 `conversation`인 기록이 직접 맡긴 말이다.

### `revisions`

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 판본의 식별자 |
| `record_id` | TEXT, `records(id)` 참조 | 어느 기록의 판본인지 |
| `original_at` | TEXT | 원본 시각. 원본에서 생기거나 바뀐 시각 |
| `body` | TEXT | 원본 그대로의 본문 |
| `url` | TEXT, 비어 있을 수 있음 | 주소. 직접 맡긴 말에는 없다 |
| `author` | TEXT (주체), 비어 있을 수 있음 | 작성자 |
| `fetched_at` | TEXT | 읽어 온 시각 |

`(record_id, original_at)`은 유일하다. 원본 시각이 같은 판본이 다시 들어오면 본문이 같을 때는 있던 줄을 그대로 돌려주고 아무것도 바꾸지 않으며, 본문이 다르면 거부한다. 판본은 고치거나 지우지 않는다.

### `links`

| 컬럼 | 타입 | 내용 | 처음 쓰는 작업 |
|---|---|---|---|
| `id` | TEXT, 기본 키 | 연결의 식별자 | 6 |
| `record_id` | TEXT, `records(id)` 참조 | 연결한 기록 | 6 |
| `request_id` | TEXT, `requests(id)` 참조 | 속한 요청 | 6 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업 하나에 속하면 그 작업 | 7 |
| `role` | TEXT | 역할. `intake`(접수 원본), `progress`(진행 기록), `completion_evidence`(완료 근거), `delivery`(결과 전달) | 6 |
| `user_set` | INTEGER 0/1 | 사용자가 만들었거나 옮긴 연결. 비서가 끊거나 옮길 수 없다. 사용자가 연결을 만들 수 있는 작업 6부터 적고, 검사는 작업 17에서 더한다 | 6 |

같은 기록을 같은 요청(과 작업)에 같은 역할로 두 번 연결할 수 없다. 유일 색인 둘로 막는다. `task_id`가 빈 줄은 `(record_id, request_id, role)`, `task_id`가 있는 줄은 `(record_id, request_id, role, task_id)`다. 색인: `(request_id)`.

연결을 끊으면 줄을 지운다. 사용자가 끊었으면 `severed_links`에 표시를 남긴다.

### `severed_links` (작업 17)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `record_id` | TEXT, `records(id)` 참조 | 끊은 기록 |
| `request_id` | TEXT, `requests(id)` 참조 | 그 기록을 끊어 낸 요청 |

기본 키는 `(record_id, request_id)`다. 이 줄이 있으면 비서는 그 기록을 그 요청에 어느 역할로도, 어느 작업에도 새로 연결할 수 없다. 한 기록의 연결 가운데 일부만 끊어도 그렇다. 끊은 역할과 작업만 막지 않는 것은, 비서가 역할만 바꿔 같은 기록을 다시 붙이는 일을 막으려는 것이다. 그 기록의 다른 연결이 그 요청에 남아 있으면 그 연결은 그대로다. 사용자가 그 기록을 그 요청에 다시 연결하거나 옮겨 오면 줄을 지운다. 사용자가 `unlinkRecord`로 끊을 때뿐 아니라 `moveRecord`로 옮겨 낼 때와 나누면서 고른 연결을 새 요청으로 옮길 때도 떠나는 요청에 줄을 남긴다. 작업을 따라간 연결에는 남기지 않는다.

### `user_splits` (작업 17)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `request_id` | TEXT, `requests(id)` 참조 | 사용자가 나눈 두 요청 가운데 하나 |
| `other_request_id` | TEXT, `requests(id)` 참조 | 다른 하나 |

기본 키는 `(request_id, other_request_id)`이고 두 식별자 가운데 작은 쪽을 `request_id`에 둔다. 이 줄이 있으면 비서는 두 요청을 한 요청에 모을 수 없고, 두 요청 어느 쪽에서도 작업과 기록을 다른 요청으로 옮겨 낼 수 없다. 상대 요청으로 바로 옮기는 것뿐 아니라 다른 요청을 거쳐 옮기는 것도 막으려는 것이다. 사용자가 작업이나 기록을 옮겨도 줄은 남는다.

## 요청에 딸린 것

### `open_items` (작업 8)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 확인할 사항의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 속한 요청 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업에 달렸으면 그 작업 |
| `kind` | TEXT | `question`(질문), `approval`(승인), `unverified`(미확인), `mismatch`(어긋남) |
| `content` | TEXT | 내용 |
| `options` | TEXT (JSON), 비어 있을 수 있음 | 선택지. 문자열의 배열 |
| `raised_at` | TEXT | 남긴 시각 |
| `answer` | TEXT, 비어 있을 수 있음 | 사용자의 답 |
| `resolved_at` | TEXT, 비어 있을 수 있음 | 푼 시각. 비어 있으면 풀리지 않은 것이다 |

색인: `(request_id)`. 푼 뒤에도 지우지 않는다. 답을 근거로 단 쓰기가 이 줄을 가리킨다. 남긴 모듈은 변경 이력의 주체에 있다.

### `notices` (작업 10)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 알릴 일의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 어느 요청에 대한 것인지 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업에 대한 것이면 그 작업 |
| `open_item_id` | TEXT, 비어 있을 수 있음, `open_items(id)` 참조 | 확인할 사항에 대한 것이면 그 확인할 사항 |
| `kind` | TEXT | `new_request`(새 요청), `my_turn`(내 차례), `open_item`(확인할 사항), `verified_result`(확인된 결과), `closed`(닫힘) |
| `content` | TEXT | 전할 내용 |
| `created_at` | TEXT | 만든 시각 |
| `delivered_at` | TEXT, 비어 있을 수 있음 | 전한 시각 |
| `seen_at` | TEXT, 비어 있을 수 있음 | 사용자가 본 시각 |

색인: `(request_id)`. 전하지 않은 것은 `delivered_at`이 빈 줄, 전했지만 보지 않은 것은 `delivered_at`이 있고 `seen_at`이 빈 줄이다. `task_id`와 `open_item_id`가 둘 다 있으면 그 확인할 사항은 그 작업에 달린 것이어야 한다.

### `materials` (작업 10)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 준비 자료의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 속한 요청 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업에 붙였으면 그 작업 |
| `title` | TEXT | 제목 |
| `content` | TEXT | 내용 |
| `source` | TEXT, 비어 있을 수 있음 | 출처 |
| `checked_at` | TEXT | 마지막으로 확인한 시각 |

색인: `(request_id)`. `replaceMaterial`은 줄을 고치고 이전 내용을 변경 이력에 남긴다.

### `holds` (작업 11)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 보류의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 속한 요청 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 비어 있으면 요청에 건 보류, 있으면 그 작업에 건 보류다 |
| `resume_condition` | TEXT, 비어 있을 수 있음 | 재개 조건 |
| `placed_at` | TEXT | 건 시각. 물려받은 보류는 원래 보류의 건 시각이다 |

색인: `(request_id)`. 풀면 줄을 지운다. 물려받은 보류가 어느 보류에서 왔는지는 변경 이력에 남는다.

## 닫기

### `endings` (작업 14)

열린 요청에 지금 걸려 있는 끝내기로 한 사유다. 요청마다 많아야 한 줄이다.

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 이 결정의 식별자. `confirmClosure`, `closeRequest`, `clearEnding`이 가리킨다 |
| `request_id` | TEXT, 유일, `requests(id)` 참조 | 끝내기로 정한 요청 |
| `reason` | TEXT | `withdrawn`, `declined`, `transferred` |
| `transferee` | TEXT (주체), 비어 있을 수 있음 | 이관이면 넘겨받는 쪽 |
| `decided_at` | TEXT | 정한 시각 |
| `decided_seq` | INTEGER | 정한 쓰기 순번. `tasks.added_seq`가 이보다 작은 끝나지 않은 작업이 멈춰야 하는 작업이다 |

사유를 거두면 줄과 그 요청의 `confirmations`를 지운다. 요청을 닫으면 사유와 넘겨받는 쪽을 `requests`의 닫힘 컬럼으로 옮기고 줄을 지우며, `confirmations`는 남긴다. 거뒀다가 다시 정하면 새 식별자가 붙으므로 예전 식별자를 가리키는 쓰기는 거부된다.

### `confirmations` (작업 14, 15)

끝내기로 정한 요청에 지금까지 채운 확인과, 닫힌 요청을 닫는 데 채운 확인이다. `setEnding`이 정하면서 채우는 확인(철회 확인, "정했다"는 확인)을 여기에 저장하고 `clearEnding`이 읽으므로 테이블은 작업 14에서 만든다.

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `request_id` | TEXT, `requests(id)` 참조 | 어느 요청의 확인인지 |
| `kind` | TEXT | 어느 확인인지. 아래 표의 코드 |
| `party_key` | TEXT | 사람마다 채우는 확인이면 그 사람의 주체 키, 아니면 빈 문자열 |
| `party` | TEXT (주체), 비어 있을 수 있음 | 그 사람 |
| `filled_by` | TEXT | `evidence`(근거 판본이나 보고 근거로 채움), `user`(사용자가 직접 확인했거나 확인할 사항의 답으로 채움). 쓴 주체가 아니라 채운 방식이다. 사용자가 판본을 내어 채운 확인은 `evidence`다 |
| `evidence` | TEXT (JSON) | 채운 근거 참조의 배열 |
| `evidence_at` | TEXT, 비어 있을 수 있음 | 채운 근거 가운데 가장 늦은 시각. `filled_by`가 `user`이면 비어 있다 |
| `filled_at` | TEXT | 채운 시각 |

기본 키는 `(request_id, kind, party_key)`다.

| 확인 | 코드 | 쓰는 닫힌 이유 |
|---|---|---|
| 약속한 일이 이루어졌다 | `outcome_achieved` | 완료 |
| 결과가 전달됐다 (알릴 사람마다) | `result_delivered` | 완료 |
| 요청자가 철회했다 | `withdrawn_by_requester` | 철회 |
| 사용자가 정했다 | `user_decided` | 맡지 않음, 이관, 요청 아님 |
| 그 결정이 요청자에게 전달됐다 | `decision_delivered` | 맡지 않음, 이관 |
| 넘겨받는 쪽이 인수했다 | `handover_accepted` | 이관 |

- 비서가 다시 열거나 사유를 거둘 수 있는지는 이 테이블로 가린다. `filled_by`가 `user`인 줄이 하나라도 있거나 닫힌 이유(또는 사유)가 맡지 않음, 이관, 요청 아님이면 비서는 되돌릴 수 없다.
- 비서가 철회의 사유를 거둘 때는 근거 판본의 원본 시각을 `withdrawn_by_requester` 줄의 `evidence_at`과 비교한다.

## 합치기와 나누기에서 함께 바뀌는 것

규칙은 스펙의 "합치기와 나누기"가 정한다. 여기에는 그때 어느 줄과 컬럼을 함께 바꾸는지 적는다.

**작업을 다른 요청으로 옮길 때** (합치기, 나누기, `moveTask`에 공통)

- `tasks.request_id`를 바꾼다. `added_seq`는 그대로 둔다. 사용자가 옮겼으면 `user_placed`를 `1`로 한다.
- 그 작업을 가리키는 `links`, `open_items`, `materials`, `holds`, `notices`의 `request_id`를 바꾼다. `notices`는 `task_id`가 그 작업인 줄과, `open_item_id`가 그 작업에 달린 확인할 사항인 줄을 모두 바꾼다.
- 떠나는 요청에 요청 보류가 있으면 옮겨 가는 작업마다 `holds`에 새 줄을 만들고 재개 조건과 건 시각을 그대로 옮긴다.
- 받는 요청의 `added_seq`를 이 쓰기 순번으로 바꾼다.

**합치기** (B를 A에 합침)

- 값마다 A의 것을 쓰면 아무 컬럼도 바꾸지 않는다. A의 값이 비어 있고 사용자 지정이 없으면 B의 값이 비어 있어도 B의 묶음을 가져온다. B의 빈 값에 반영된 근거의 시각을 잃지 않으려는 것이다. 두 요청의 값이 모두 비어 있고 둘 다 사용자 지정이 없으면 반영된 근거의 시각이 더 늦은 쪽의 묶음을 남긴다. B의 것을 가져오면 값, 정한 주체, 사용자 지정이 걸린 시각, 마지막으로 반영된 근거 판본의 시각을 묶음으로 그대로 복사한다. B의 제목을 가져왔으면 `title_written_seq`를 이 쓰기 순번으로 바꾸고, A의 제목이 남았으면 그대로 둔다.
- `added_seq`는 옮겨 온 연결이나 작업이 하나라도 있을 때만 이 쓰기 순번으로 바꾼다.
- 값이 비어 있어도 A에 사용자 지정이 걸려 있으면 A의 것이다. 사용자가 비워 둔 값이기 때문이다.
- `user_reverted_at`은 두 요청 가운데 늦은 값, `overruled_evidence`는 두 요청의 것을 합친 것, `progress`는 A의 값이고 비어 있으면 B의 값이다. `created_at`, `created_seq`, `undecided`, `user_order`는 A의 것이다.
- B의 작업을 위와 같이 옮기고, 요청만 가리키는 B의 줄(`links`, `open_items`, `notices`, `materials`)도 `request_id`를 A로 바꾼다. B의 요청 보류 줄은 작업의 보류로 바꾼 뒤 지운다.
- 같은 기록이 두 요청에 같은 역할로 연결돼 있어 연결이 겹치면 하나로 합친다. 어느 한쪽에라도 `user_set`이 걸려 있었으면 남는 줄에 건다.
- B의 `merged_into`를 A로 한다. 사용자가 합쳤으면 A의 `user_merged`, 옮겨 온 작업의 `user_placed`, 옮겨 온 연결의 `user_set`을 `1`로 한다.
- `severed_links`에서 B의 줄을 A로 옮기고 겹치면 한 줄로 둔다. 옮기기 전에, 합친 뒤의 연결과 표시가 부딪치는지 양쪽 방향으로 본다. A에서 끊은 기록이 B에 연결돼 있거나 B에서 끊은 기록이 A에 연결돼 있으면 부딪치는 것이다. 비서의 합치기는 거부하고, 사용자의 합치기는 부딪친 표시만 지운다.
- `user_splits`에서 B가 든 줄의 식별자를 A로 바꾸고 작은 쪽을 앞에 두도록 다시 맞추며, 겹치면 한 줄로 둔다. 바꾼 뒤 두 식별자가 같아지는 줄이 있으면 사용자가 나눈 두 요청을 모으는 합치기다. 비서의 합치기는 거부하고, 사용자의 합치기는 그 줄을 지운다.

**나누기** (A에서 새 요청 C를 만듦)

- C의 제목과 약속한 결과는 새로 정하고, 사용자가 명시한 값에만 사용자 지정을 건다. `title_written_seq`와 `added_seq`는 둘 다 이 쓰기 순번이다. 요청자, 기한, 긴급도, 중요도는 따로 정하지 않으면 A의 묶음(값, 정한 주체, 사용자 지정이 걸린 시각, 마지막으로 반영된 근거 판본의 시각)을 그대로 복사한다. `user_order`, `progress`, `user_reverted_at`은 비우고 `overruled_evidence`는 빈 배열, `undecided`는 `0`이다.
- 고른 작업을 위와 같이 옮기고, 고른 연결의 `request_id`를 C로 바꾼다. 따로 고를 수 있는 연결은 `task_id`가 빈 연결뿐이다. 작업을 가리키는 연결을 고르면 거부한다.
- `severed_links`에서 A의 줄을 C에도 복사한다.
- `user_splits`에서 A가 든 줄마다 A 자리에 C를 넣은 줄을 더한다. 사용자가 나눈 요청에서 다시 갈라져 나온 요청도 원래 상대와 모을 수 없게 된다. 사용자가 나눴으면 A와 C의 줄도 더한다.

## 저장하지 않고 계산하는 것

| 값 | 무엇으로 계산하는지 |
|---|---|
| 요청의 상태 | `closed_reason`이 있으면 닫힘. 없으면 작업들의 `status`와 `endings`에 줄이 있는지로 접수와 진행 중을 가린다 |
| 작업의 표시 | 스펙의 표를 위에서부터 본다. 요청의 닫힘, `endings.decided_seq`와 `tasks.added_seq`와 `keep_going`, `holds`, `task_dependencies`와 선행 작업의 `status`, 작업의 `status` |
| 작업의 차례 | 표시가 닫힌 요청의 남은 작업, 멈춰야 함, 보류이면 `turn`이 있어도 없다. 나머지 표시에서는 `turn`이 있으면 그 값, 없으면 표시에 따라 `waiting_for`나 `assignee` |
| 요청의 차례, 내 차례인 요청 | 끝나지 않은 작업들의 차례. 열린 요청이면 풀리지 않은 질문과 승인(`open_items`)이 있을 때 사용자를 더한다. 닫힌 요청에는 더하지 않는다. 6단계부터 거둔 것(`voided_seq`가 있는 줄)은 풀리지 않은 것으로 세지 않는다 |
| 다음 작업 미정 | 열린 요청에 끝나지 않은 작업이 없고 `endings`에 줄이 없다 |
| 완료를 확인한 방식 | `tasks.finished_by` |
| 남은 확인 | 사유(또는 닫힌 이유)에 필요한 확인에서 `confirmations`에 있는 것을 뺀 것 |
| 목록의 순서 | `user_order`, `urgency`, `importance`, `due`, `created_at`, `created_seq` |
| 밝히지 않은 적용 범위 | `changes.action`과 스펙의 기본값 |

## 6단계의 테이블

스펙의 "맡긴 일과 팀원의 작업"을 옮긴 것이다. 1~5단계의 마이그레이션은 고치지 않고, 6단계의 작업마다 마이그레이션을 더한다. "만드는 작업"은 [todo.md](../tasks/todo.md)의 작업 번호다.

| 테이블 | 저장하는 것 | 만드는 작업 |
|---|---|---|
| `delegations` | 맡긴 범위 | 21 |
| `assignments` | 배정과 멈추는 사유 | 22 (배정), 24 (멈추는 사유) |
| `instructions`, `instruction_refs` | 지시와 지시가 가리키는 답·방향 변경 | 22 (처음 지시), 23 (나머지) |
| `reports`, `artifacts` | 보고와 보고 근거 | 23 |
| `checks`, `check_evidence` | 확인 내용과 본 근거 | 25 |
| `directions`, `direction_targets` | 방향 변경과 그때 있던 배정 | 27 |
| `causes` | 원인과 그 원인으로 남긴 것 | 28 |
| `plans` | 다음 작업 판단의 기록 | 29 |

```
requests ─┬─ delegations
          ├─ tasks ─┬─ assignments ─┬─ instructions ── instruction_refs
          │         │               └─ reports ── artifacts
          │         └─ checks ── check_evidence
          ├─ directions ── direction_targets
          └─ plans
causes (원인마다 남긴 것)
```

`changes.target_kind`에는 `delegation`, `assignment`, `instruction`, `report`, `check`, `direction`, `plan`이 더해진다. 보고 근거는 보고의 건에 함께 적고, 멈추는 사유는 배정의 건에 적는다. 지시와 보고, 보고 근거, 방향 변경의 내용은 "본문은 옮겨 적지 않는다"에 따라 건에 적지 않고 식별자와 종류, 가리키는 것만 적는다. 확인할 사항을 남긴 건과 알릴 일을 남긴 건도 내용과 선택지를 적지 않고 종류와 대상, 가리키는 것만 적는다. 단독으로 남기든 다른 쓰기와 함께 남기든 같다. 버전 15까지 남긴 건에는 내용이 들어 있고 그대로 둔다.

### 있던 테이블에 더하는 컬럼

**`requests`**

| 컬럼 | 타입 | 내용 | 작업 |
|---|---|---|---|
| `tasks_seq` | INTEGER | 이 요청의 작업이 마지막으로 바뀐 쓰기 순번. 작업이 더해지거나, 옮겨 오거나 나가거나, 완료·취소되거나 되돌려진 것을 센다. 기록 연결은 세지 않는다 | 21 |
| `delegation_seq` | INTEGER, 비어 있을 수 있음 | 맡긴 범위가 마지막으로 바뀐 쓰기 순번. 이 요청의 맡긴 범위(`request_id`가 이 요청인 줄)를 정하거나 바꾸거나 거둔 쓰기, 이 요청에 있는 작업이 따르는 맡긴 범위(다른 요청에서 정한 것 포함)를 바꾸거나 거둔 쓰기, 이 요청의 맡긴 작업이 늘거나 준 쓰기를 센다. 작업이 하나도 없는 요청의 맡긴 범위를 바꿔도 바뀐다. 이 요청으로 합쳐진 요청의 맡긴 범위는 그 범위를 따르는 작업이 이 요청에 있을 때만 센다 | 21 |
| `promise_seq` | INTEGER, 비어 있을 수 있음 | 약속한 결과가 마지막으로 바뀐 쓰기 순번. 해 주기로 한 일이든 결과를 알릴 사람이든 센다. 값이 달라졌는지는 해 주기로 한 일과 결과를 알릴 사람의 주체로 가려, 이름 표기나 순서만 다른 쓰기는 세지 않는다. 올릴 때 복원하는 값도 같다. 합치면서 다른 요청의 약속한 결과를 가져온 것도 센다 | 21 |

- `promise_work_seq`는 그대로 두고 확인 내용을 판정으로 세는 데만 쓴다. 결과를 알릴 사람만 바뀌면 `promise_seq`만 바뀐다.
- **있던 줄** — `added_seq`나 `finished_seq`를 옮겨 적지 않고 변경 이력에서 복원한다. `tasks_seq`는 그 요청에서 작업을 더하거나, 옮겨 오거나 내보내거나(합치기와 나누기 포함), 완료·취소하거나 되돌린 건 가운데 가장 큰 쓰기 순번이고, 없으면 `created_seq`다. `promise_seq`는 약속한 결과가 바뀐 건 가운데 가장 큰 쓰기 순번이다. `delegation_seq`는 비워 둔다.
- **다음 작업 판단의 기준 순번**은 저장하지 않는다. `tasks_seq`, `delegation_seq`, `promise_seq`와, `request_id`가 이 요청이고 `task_id`가 빈 `checks`의 가장 큰 `created_seq` 가운데 가장 큰 값이다.

**`tasks`**

| 컬럼 | 타입 | 내용 | 작업 |
|---|---|---|---|
| `delegation_id` | TEXT, 비어 있을 수 있음, `delegations(id)` 참조 | 맡긴 작업이라는 표시와 따르는 맡긴 범위. 비어 있으면 맡긴 작업이 아니다 | 21 |
| `delegated_seq` | INTEGER, 비어 있을 수 있음 | 맡긴 작업이 된 쓰기 순번. 맡긴 작업에서 빠지면 비운다 | 21 |
| `status_corrected_seq`, `assignee_corrected_seq`, `waiting_corrected_seq` | INTEGER, 비어 있을 수 있음 | 사용자가 그 값을 마지막으로 바로잡은 쓰기 순번. 사용자의 쓰기가 `_corrected_at`을 새로 적을 때만 함께 적는다. 비서의 쓰기가 있던 `_corrected_at`을 그대로 다시 적는 경우에는 바꾸지 않는다. 있던 줄은 비워 둔다 | 21 |
| `last_finished_seq` | INTEGER, 비어 있을 수 있음 | 마지막으로 완료나 취소로 끝난 쓰기 순번. 되돌려도 비우지 않는다. 있던 줄은 변경 이력에서 그 작업을 완료하거나 취소한 건 가운데 가장 큰 쓰기 순번으로 채운다. 지금은 되돌려져 `finished_seq`가 빈 작업도 채운다 | 21 |

- **맡기기 전에 바로잡은 값** — 맡긴 작업이고 그 값의 `_corrected_seq`가 비어 있거나 `delegated_seq`보다 앞이면, 비서가 근거 없이 담당과 대기 대상을 바꾸고 상태를 `todo`, `in_progress`, `waiting` 사이에서 옮길 수 있다(`updateTask`). 시각이 같은 쓰기를 가리려고 순번으로 비교한다. 6단계 전에 바로잡은 값은 순번이 비어 있어 맡기기 전의 것으로 본다. `completeTask`와 `cancelTask`의 검사는 달라지지 않고 그대로 `_corrected_at`을 쓴다. 사용자가 상태를 바로잡은 작업은 맡긴 뒤에도 비서가 그 뒤의 근거 없이 완료하거나 취소할 수 없다.

**`open_items`**

| 컬럼 | 타입 | 내용 | 작업 |
|---|---|---|---|
| `raised_by` | TEXT | 남긴 모듈. 있던 줄은 남긴 변경 이력의 주체에서 채운다 | 26 |
| `raised_seq` | INTEGER | 남긴 쓰기 순번. 있던 줄은 남긴 변경 이력에서 채운다 | 26 |
| `resolved_seq` | INTEGER, 비어 있을 수 있음 | 답한 쓰기 순번. 있던 줄은 답한 변경 이력에서 채운다 | 26 |
| `report_id` | TEXT, 비어 있을 수 있음, `reports(id)` 참조 | 어느 보고에서 나왔는지 | 26 |
| `assignment_id` | TEXT, 비어 있을 수 있음, `assignments(id)` 참조 | 질문이 보고 대신 가리키는 배정 | 26 |
| `check_id` | TEXT, 비어 있을 수 있음, `checks(id)` 참조 | 질문이 배정과 함께 가리키는 확인 내용 | 26 |
| `teammate` | TEXT (주체), 비어 있을 수 있음 | 승인의 대상 팀원, 또는 질문에 적은 팀원 | 26 |
| `permits` | TEXT (JSON), 비어 있을 수 있음 | 승인의 대상 허용 항목들, 또는 질문에 적은 필요한 허용 항목들. `[{"permitId":"…","version":3}]` | 26 |
| `answer_kind` | TEXT, 비어 있을 수 있음 | 대상을 적은 승인의 답. `approve`, `deny` | 26 |
| `voided_at`, `voided_seq`, `voided_reason` | TEXT, INTEGER, TEXT, 비어 있을 수 있음 | 거둔 시각, 쓰기 순번, 사유 | 26 |

- `report_id`와 `assignment_id`는 함께 적지 않는다. `check_id`는 `assignment_id`가 있을 때만 적고, 그 배정의 작업에 대한 확인 내용이어야 한다. 출발 배정은 `report_id`가 있으면 그 보고의 배정, 없으면 `assignment_id`다.
- 대상을 적은 승인은 `kind`가 `approval`이고 `teammate`와 `permits`가 있는 줄이다. `task_id`가 있어야 한다.
- 풀리지 않은 것은 `resolved_at`과 `voided_at`이 모두 빈 줄이다. 둘이 함께 있는 줄은 없다. 목록, 차례, 작업에 달린 풀리지 않은 확인할 사항, 답하기가 모두 이 정의를 쓴다. 답을 근거로 받는 쓰기와 `plans.answers`는 `resolved_at`이 있는 줄만 받는다.
- `kind`가 `approval`인 줄은 `teammate`와 `permits`가 둘 다 있거나 둘 다 없다. `question`인 줄은 둘을 따로 적을 수 있어, 명부에 없는 것만 필요한 질문은 `teammate`만 적는다. `permits`는 있으면 한 건 이상이다. 대상을 적은 승인의 답은 `answer_kind`에 적고 덧붙인 글은 `answer`에 적는다. 글이 없으면 `answer`는 비운다. 답 근거를 조회할 때는 `answer_kind`를 함께 돌려준다.

`notices`에는 컬럼을 더하지 않는다. 전하지 않은 것과 보지 않은 것을 조회할 때 `open_item_id`가 가리키는 줄의 `voided_at`을 본다.

### `delegations` (작업 21)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 맡긴 범위의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 맡긴 요청. 요청이 합쳐져도 바꾸지 않는다 |
| `content` | TEXT | 무엇까지 맡겼는지 적은 내용 |
| `whole` | INTEGER 0/1 | 요청 전체를 맡겼는지. 맡긴 범위를 바꾸는 쓰기로 바꿀 수 있고, 이것만 바뀐 쓰기로는 `content_seq`가 바뀌지 않는다 |
| `created_at`, `created_seq` | TEXT, INTEGER | 맡긴 시각과 쓰기 순번 |
| `content_seq` | INTEGER | 내용이 마지막으로 바뀐 쓰기 순번. 처음에는 `created_seq`와 같다 |
| `cleared_at`, `cleared_seq` | TEXT, INTEGER, 비어 있을 수 있음 | 거둔 시각과 쓰기 순번. 비어 있으면 유효하다 |

색인: `(request_id)`. 한 요청에 유효한 줄은 하나다(`cleared_at`이 빈 줄에 대한 `request_id`의 부분 유일 색인). 합쳐진 요청의 줄은 `request_id`가 그대로여서 합친 요청의 줄과 함께 유효할 수 있다. A를 조회하면 A의 줄과, A로 합쳐진 요청들의 줄, A의 작업이 `delegation_id`로 가리키는 줄을 함께 돌려준다.

### `assignments` (작업 22, 24)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 배정의 식별자. 부르는 쪽이 줄 수 있다 |
| `task_id` | TEXT, `tasks(id)` 참조 | 작업. 요청은 작업으로 찾는다 |
| `teammate` | TEXT (주체) | 팀원 |
| `teammate_key` | TEXT | 팀원의 주체 키. 같은 팀원인지 가리는 데 쓴다 |
| `work`, `expected` | TEXT | 할 일과 기대한 결과 |
| `permits` | TEXT (JSON) | 넘긴 허용 항목들. `[{"permitId":"…","version":3,"basis":{"kind":"grant","id":"…"}}]`. 근거의 `kind`는 `grant`나 `approval`이고, `approval`의 `id`는 확인할 사항의 식별자다 |
| `scope` | TEXT (JSON) | 권한 범위. 넘겨받은 정규 형태를 키를 정렬한 JSON으로 저장한다. 같은 범위인지는 이 문자열이 같은지로 가린다 |
| `execution` | TEXT (JSON) | 실행 설정 |
| `workspace` | TEXT | 작업 폴더 |
| `delegation_id` | TEXT, `delegations(id)` 참조 | 배정할 때 그 작업이 따르던 맡긴 범위 |
| `delegation_content_seq` | INTEGER | 그때 그 맡긴 범위의 `content_seq` |
| `status` | TEXT | `active`, `ended`, `stopped` |
| `succeeds` | TEXT, 비어 있을 수 있음, 유일, `assignments(id)` 참조 | 이어받은 배정 |
| `created_at`, `created_seq` | TEXT, INTEGER | 만든 시각과 쓰기 순번 |
| `stop_kind` | TEXT, 비어 있을 수 있음 | 멈추는 사유를 적었으면 `end`나 `stop`. 비어 있으면 적지 않은 것이다 |
| `stop_reasons` | TEXT (JSON), 비어 있을 수 있음 | 사유 코드의 배열 |
| `stop_note` | TEXT, 비어 있을 수 있음 | 덧붙인 글 |
| `stop_add_permits` | TEXT (JSON), 비어 있을 수 있음 | 다음 배정에 더할 허용 항목들. `permits`와 같은 모양이다 |
| `stop_requested_at`, `stop_requested_seq` | TEXT, INTEGER, 비어 있을 수 있음 | 멈추는 사유를 적은 시각과 쓰기 순번 |
| `closed_at`, `closed_seq` | TEXT, INTEGER, 비어 있을 수 있음 | 끝내거나 중단한 시각과 쓰기 순번 |

색인: `(task_id)`. 한 작업에 `active`인 줄은 하나다(부분 유일 색인). 이어 갈 수 없는 사유는 저장하지 않고 조회할 때 계산한다. `delegation_changed`는 `tasks.delegation_id`가 있는데 `delegation_id`와 다르거나, 같은데 그 맡긴 범위의 `content_seq`가 `delegation_content_seq`와 다를 때다. `tasks.delegation_id`가 비어 있으면 맡긴 범위에 대해서는 `delegation_changed`를 내지 않고 `out_of_scope`를 낸다. 보류, 멈춰야 함 같은 다른 사유는 이와 따로 모두 모은다. `assignTask`는 넘겨받은 맡긴 범위의 식별자와 내용 순번을 `tasks.delegation_id`와 그 줄의 `content_seq`에 대조하고, 다르면 거부한다.

### `instructions`, `instruction_refs` (작업 22, 23)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 지시의 식별자. `agent-runtime`에 넘기는 지시의 식별자로도 쓴다 |
| `assignment_id` | TEXT, `assignments(id)` 참조 | 배정 |
| `kind` | TEXT | `first`(처음 지시), `answer`(질문에 대한 답), `relay`(사용자의 결정 전달), `supplement`(보완 요청), `status_check`(상황 확인) |
| `content` | TEXT | 내용 |
| `report_id` | TEXT, 비어 있을 수 있음, `reports(id)` 참조 | 답이면 어느 보고에 대한 답인지 |
| `cited` | TEXT (JSON) | 인용한 근거 참조의 배열 |
| `created_at`, `created_seq` | TEXT, INTEGER | 적은 시각과 쓰기 순번 |
| `undelivered` | INTEGER 0/1 | 세션에 전하지 못했다는 표시. 끝내거나 중단하는 쓰기가 적는다 |

색인: `(assignment_id, created_seq)`. 한 배정에 `first`는 하나다(`kind`가 `first`인 줄에 대한 `assignment_id`의 부분 유일 색인).

`instruction_refs`는 지시가 가리키는 답과 방향 변경을 한 줄씩 담는다. 컬럼은 `instruction_id`(`instructions(id)` 참조), `kind`(`answer`, `direction`), `ref_id`(확인할 사항이나 방향 변경의 식별자)이고 기본 키는 셋 모두다. 전달 지시는 한 줄, 처음 지시는 여러 줄을 가질 수 있다. 어느 배정에 전달했는지는 이 줄에서 `undelivered`가 `1`인 지시를 빼고 센다.

### `reports`, `artifacts` (작업 23)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | `agent-runtime`이 붙인 식별자 |
| `assignment_id` | TEXT, `assignments(id)` 참조 | 배정 |
| `kind` | TEXT | `progress`, `question`, `result` |
| `content` | TEXT | 내용 |
| `received_at`, `received_seq` | TEXT, INTEGER | 받은 시각과 쓰기 순번. 다시 받아도 처음 것이다 |

색인: `(assignment_id, received_seq)`. `artifacts`의 컬럼은 `id`, `report_id`(`reports(id)` 참조), `position`(보고 안에서의 순서), `title`, `content`, `source`(어디서 확인했는지, 비어 있을 수 있음)다. `(report_id, position)`은 유일하다. 같은 시각에 더한 지시와 보고, 한 보고의 여러 근거는 쓰기 순번과 `position`으로 정렬해 더한 순서대로 돌려준다.

### `checks`, `check_evidence` (작업 25)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 확인 내용의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 요청 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업. 비어 있으면 약속한 일에 대한 것이다 |
| `verdict` | TEXT | `met`, `unmet` |
| `shortfall` | TEXT, 비어 있을 수 있음 | 부족한 점 |
| `result_report_id` | TEXT, 비어 있을 수 있음, `reports(id)` 참조 | 대상으로 삼은 결과 보고. `task_id`가 있을 때만 적는다 |
| `created_at`, `created_seq` | TEXT, INTEGER | 남긴 시각과 쓰기 순번 |

색인: `(request_id)`, `(task_id)`. `check_evidence`는 확인 내용이 본 근거를 한 줄씩 담는다(`check_id`는 `checks(id)` 참조, `position`, `kind`는 `revision`이나 `artifact`, `ref_id`). 기본 키는 `(check_id, position)`이다. 판정으로 세는지는 `created_seq`를 작업의 `work_seq`나 요청의 `promise_work_seq`와 비교한다.

### `directions`, `direction_targets` (작업 27)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 방향 변경의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 요청 |
| `task_id` | TEXT, 비어 있을 수 있음, `tasks(id)` 참조 | 작업에 준 것이면 그 작업 |
| `content` | TEXT | 내용 |
| `via` | TEXT | 창구. 쓴 주체의 창구와 같은 값이다(`web`은 웹 화면, `skill`은 스킬) |
| `applies_to` | TEXT, 비어 있을 수 있음 | 밝힌 적용 범위 |
| `created_at`, `created_seq` | TEXT, INTEGER | 준 시각과 쓰기 순번 |

`direction_targets`는 방향 변경을 준 때 대상 요청이나 작업에 있던 진행 중인 배정을 한 줄씩 적는다(`direction_id`는 `directions(id)` 참조, `assignment_id`는 `assignments(id)` 참조, 기본 키는 둘 모두). 그 뒤 다른 요청에서 옮겨 온 배정을 가려내려고 이력에서 다시 구하지 않고 적어 둔다. 전달할 배정은 이 줄의 배정 가운데 진행 중인 것뿐이고, 이어받은 배정으로 넘어가지 않는다. 그 배정의 작업이 다른 요청으로 옮겨져도 줄은 그대로다.

### `causes` (작업 28)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `cause` | TEXT | 원인 |
| `write_seq` | INTEGER | 남긴 쓰기 순번 |
| `target_kind` | TEXT | `instruction`, `open_item`, `notice`, `task`, `plan` |
| `target_id` | TEXT | 남긴 것의 식별자 |

기본 키는 `(cause, write_seq, target_kind, target_id)`다. 한 원인의 가장 나중 묶음은 그 원인에서 `write_seq`가 가장 큰 줄들이다. 그 묶음에 `plan`이 없고 `open_item`이 있으며 그것이 모두 `voided_at`이 있으면 같은 원인의 쓰기를 새로 받아 더 큰 `write_seq`의 줄을 더한다. 그 밖에는 새로 쓸 때의 검사를 하지 않고 묶음을 그대로 돌려준다. 조회에서 지시와 확인할 사항의 원인은 이 테이블에서 찾는다.

### `plans` (작업 29)

| 컬럼 | 타입 | 내용 |
|---|---|---|
| `id` | TEXT, 기본 키 | 기록의 식별자 |
| `request_id` | TEXT, `requests(id)` 참조 | 요청 |
| `basis_seq` | INTEGER | 판단한 기준. 넘겨받은 값이 그때 요청의 기준 순번과 같을 때만 저장한다 |
| `answers` | TEXT (JSON) | 그때 넘긴 답들. 확인할 사항 식별자의 배열 |
| `outcome` | TEXT (JSON) | 결과. `{"tasks":["…"],"openItemId":"…"}`. 둘 다 없으면 더한 것이 없는 기록이다 |
| `created_at`, `created_seq` | TEXT, INTEGER | 남긴 시각과 쓰기 순번 |

색인: `(request_id, created_seq)`.

### 합치기와 나누기에서 함께 바뀌는 것 (작업 21, 30)

순번 컬럼(`tasks_seq`, `delegation_seq`, `promise_seq`, `last_finished_seq`)은 작업 21에서 컬럼을 더하면서 있던 쓰기(작업 더하기, 완료와 취소와 되돌리기, 옮기기, 합치기, 나누기, 약속한 결과 쓰기)가 모두 유지하게 한다. 컬럼을 더한 뒤에 한 쓰기가 순번을 빠뜨리지 않게 하려는 것이다. 새 테이블의 줄을 옮기는 일은 작업 30에서 더한다.

- 작업을 다른 요청으로 옮기면 그 작업의 `checks`, 그 작업에 준 `directions`의 `request_id`를 바꾼다. 함께 옮긴 확인 내용과 방향 변경의 식별자는 연결이나 확인할 사항처럼 두 요청의 건에 옮긴 것으로 적는다. `assignments`와 그 아래의 줄은 작업을 따라가므로 바꿀 것이 없다. `tasks.delegation_id`와 `delegated_seq`는 그대로 둔다.
- 작업이 옮겨간 쓰기에서만 떠나는 요청과 받는 요청의 `tasks_seq`를 그 쓰기의 순번으로 바꾼다. 작업은 두고 기록 연결만 골라 나눈 쓰기에서는 원래 요청의 `tasks_seq`를 바꾸지 않고, 새 요청의 `tasks_seq`는 `created_seq`에서 시작한다. 맡긴 작업이 옮겨졌으면 두 요청의 `delegation_seq`도 바꾼다. 합치면서 다른 요청의 약속한 결과를 가져오면 `promise_seq`도 바꾼다.
- 요청 조회의 변경 이력에는 지금 그 요청에 있는 작업의 `assignments`, `instructions`, `reports`, `checks`와 그 작업에 준 `directions`를 대상으로 한 건도 넣는다. 작업 하나만 옮겨 온 경우에도 예전 요청에서 쌓인 이력이 나오게 하려는 것이다.
- B를 A에 합치면 요청만 가리키는 B의 `directions`와 `plans`의 `request_id`를 A로 바꾼다. B에 준 방향 변경의 `direction_targets`는 그대로여서 A에 원래 있던 배정에 전달할 것이 되지 않는다. B의 약속한 일에 대한 `checks`와 `delegations`의 줄은 `request_id`를 바꾸지 않는다. A를 조회할 때 A로 합쳐진 요청의 것을 함께 돌려주되, 약속한 일의 판정에는 `request_id`가 A인 확인 내용만 센다.

## 정해야 할 것

없음.

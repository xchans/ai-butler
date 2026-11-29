# 완료 조건과 테스트의 대응표: request-ledger

[request-ledger 스펙](../docs/spec/SPEC-request-ledger.md)의 완료 조건 S1~S47마다 그 조건을 확인하는 테스트를 적는다. 테스트는 이름 맨 앞에 확인하는 조건의 번호를 `S12, S39:`처럼 적어 두므로, 번호로 찾을 수 있다. 번호는 그 조건의 문장 가운데 적어도 한 구절을 실제로 실행하고 단언하는 테스트에만 붙인다.

- S1과 S33은 `tests/`의 시나리오 테스트가 처음부터 끝까지 재현하고, 문장 일부는 `src/request-ledger/`의 단위 테스트가 더 확인한다. 나머지는 `src/request-ledger/`의 단위 테스트로 확인한다.
- S30은 `npm run check`의 결과가 곧 조건이어서 테스트를 따로 두지 않는다. 테스트 대신 명령을 적는 행은 S30의 이 행 하나뿐이고, 다른 조건에는 실제 테스트가 한 줄 이상 있어야 하고, 이름에 S30이 든 테스트는 두지 않는다.
- 한 테스트가 여러 조건을 확인하면 조건마다 한 줄씩 적는다. 한 조건의 줄은 시나리오 테스트, 파일 이름, 파일 안의 순서로 놓는다.
- 이 표는 `src/request-ledger/exports.test.ts`의 "대응표" 테스트들이 확인한다. S1~S47이 모두 있는지, 명령 행이 S30에만 있는지, 적힌 테스트가 그 파일에 그 이름으로 있고 이름에 그 번호가 드는지, 이름에 번호가 든 테스트가 빠짐없이 적혀 있는지 본다. 테스트 선언은 받는 꼴을 정해 두고 그 밖은 모두 실패한다. 선언은 줄 맨 앞의 `test(`, 문자열 이름(다음 줄에 있어도 읽는다), 선택적인 옵션 `{ timeout: <식별자나 숫자> }`, 화살표 본문 함수(`() =>` 또는 문맥 인자 하나를 받는 `(t) =>`)의 순서다. 옵션은 이 한 가지 꼴뿐이어서 펼치기, 변수로 넘긴 옵션, 다른 키나 따옴표로 감싼 키는 실패한다. 문맥 인자 `t`는 `t.after(`, `t.diagnostic(`, `t.mock.method(`와 `src/request-ledger/test-support.ts`나 그 파일의 도우미(`function 이름(t: TestContext`)에 첫 인자로 넘기는 데만 쓰므로 하위 테스트(`t.test(`)나 건너뛰기(`t.skip(`·`t.todo(`·`t.runOnly(`)는 실패한다. `node:test`는 정한 import 줄로만 가져오고, `test` 식별자는 그 줄과 선언에만 나온다(`test.skip(`, 들여 쓴 호출, `it(`, 줄을 바꾼 `test\n(`, 다른 이름으로 받기 등은 실패한다). 표의 행은 칸 수와 모양을 엄격하게 읽어 읽지 못한 행이 있으면 실패한다. 테스트를 더하거나 이름을 바꾸면 이 표도 고친다.
- 작업 31에서 표를 만들며 문장 일부만 확인되던 조건에 테스트를 더했다. S27(사용자가 담당과 대기 대상을 같은 값으로 다시 씀, 시계가 멈춘 채 연달아 씀), S31(직접 맡긴 말을 완료의 근거로 단 경우), S37(철회의 사유를 거둔 뒤 예전 판본과 새 보고 근거로 다시 정함), S44(보류와 범위 밖이 함께인 배정의 사유 둘, 이미 중단한 배정의 다시 중단), S45(끝낸 배정과 중단한 배정에서 같은 원인으로 다시 부름, 원인 없는 다음 작업 판단의 반복), S6(사용자가 합친 요청에서 비서가 작업을 옮기거나 나누려 하면 거부됨)이다. 사례 이름에만 번호가 있던 닫기 표의 테스트 여섯에는 이름 앞에 번호를 붙였다. 그 조건의 문장을 실행하지 않는데 번호가 붙어 있던 테스트에서는 그 번호를 뺐다.
| 조건 | 파일 | 테스트 |
|---|---|---|
| S1 | `tests/voc.test.ts` | `S1: 슬랙과 Jira에 걸친 VOC 요청을 접수해 조사, 데이터 변경, 회신을 거쳐 닫는다. 약속한 일의 확인과 전달 확인을 둘 다 채워야 닫힌다` |
| S1 | `tests/voc.test.ts` | `S1: Jira에 완료 기록이 없으면, 원인과 조치 결과를 적어 회신한 Slack 판본 하나로 두 확인을 모두 채워 닫을 수 있다` |
| S1 | `tests/voc.test.ts` | `S1: Jira 티켓이 먼저 따로 접수돼 있었으면 합쳐서 한 요청으로 묶고, 사용자가 관계없는 기록을 끊으면 비서가 다시 붙이지 못한다` |
| S2 | `src/request-ledger/get-request.test.ts` | `S2: 요청 조회에 값마다 정한 주체, 사용자 지정이 걸려 있는지와 걸린 시각이 나온다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 사용자가 정한 긴급도는 비서가 다른 값으로 바꿀 수 없고 값은 그대로다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 사용자 지정을 풀면 값과 정한 주체는 그대로이고, 그 뒤 비서가 쓰면 반영되어 정한 주체가 비서가 된다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 중요도와 요청자도 사용자 지정이 걸리면 비서가 바꿀 수 없고, 풀면 바꿀 수 있다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 비서가 여러 값을 한 번에 쓸 때 하나가 사용자 지정이 걸린 긴급도이면 전체가 거부되고 오류에 긴급도가 나온다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: updateRequest로 여러 값을 쓸 때도 어긋난 값이 하나라도 있으면 전체가 거부되고 어긋난 값이 모두 나온다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 비서가 사용자 지정이 걸린 값과 같은 값을 쓰면 거부하지 않고 그 값만 건너뛴다` |
| S2 | `src/request-ledger/request.test.ts` | `S2: 비서가 사용자 지정이 걸린 요청자와 같은 주체를 이름 표기만 다르게 쓰면 건너뛰고 표기도 바꾸지 않는다` |
| S3 | `src/request-ledger/ending.test.ts` | `S3: 비서는 계속하라는 지시를 쓸 수 없다` |
| S3 | `src/request-ledger/hold.test.ts` | `S3: 비서는 보류를 걸 수 없다` |
| S3 | `src/request-ledger/turn.test.ts` | `S3: 비서는 차례와 처리 순서를 쓸 수 없다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 요청 조회에 걸려 있는 보류마다 식별자, 대상, 재개 조건, 건 시각이 나온다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 보류된 작업은 비서가 상태를 바꿔도 보류로 조회되고, 사용자가 풀면 보류 중에 바뀐 상태가 그대로 드러난다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 비서가 근거 없이 보류를 풀려고 하면 거부되고, 재개 조건의 근거를 달아 풀면 보류 중에 바뀐 상태가 드러난다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 비서가 원본 시각이 보류를 건 시각과 같거나 앞선 판본을 근거로 풀려고 하면 거부된다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 재개 조건이 없는 보류는 비서가 뒤의 판본을 달아도 풀 수 없고, 사용자는 풀 수 있다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 요청과 그 요청의 작업에 보류가 따로 걸려 있으면 하나를 풀어도 작업은 보류로 조회된다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 요청의 보류를 작업 하나에서만 풀려고 하면 거부된다` |
| S4 | `src/request-ledger/hold.test.ts` | `S4: 한 작업에 직접 건 보류 둘 가운데 하나만 풀면 작업은 보류로 조회된다` |
| S5 | `src/request-ledger/open-item.test.ts` | `S5: 비서가 어긋남을 확인할 사항으로 남기면 요청 조회에 나온다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 비서는 근거 없이 작업을 완료로 쓸 수 없다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 사용자는 근거 없이 완료로 표시할 수 있고, 조회 결과에서 두 완료가 구분된다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 사용자가 표시한 완료는 비서가 되돌리거나 다시 시작할 수 없다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 사용자는 완료나 취소인 작업을 할 일, 진행 중, 대기로 되돌릴 수 있다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 완료나 취소는 updateTask로 쓸 수 없고, 이미 끝난 작업에 다시 쓸 수도 없다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 사용자가 취소한 작업은 비서가 되돌릴 수 없다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 비서는 자기가 쓴 완료를 그 완료에 달았던 판본보다 뒤의 판본으로만 되돌린다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 비서가 근거 없이 쓴 취소는 취소한 시각보다 뒤의 판본으로 되돌릴 수 있다` |
| S5 | `src/request-ledger/task.test.ts` | `S5: 비서가 근거를 달아 쓴 취소는 그 근거보다 뒤의 판본으로 되돌린다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 묶음 행의 사용자 칸. 사용자는 기록을 옮기고 연결을 끊을 수 있고, 사용자가 정한 것으로 표시된다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 묶음 행의 비서 칸. 사용자가 옮긴 기록을 비서가 옮길 수 없고, 사용자가 정한 연결을 끊을 수 없다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 비서가 만든 연결은 비서가 옮기고 끊을 수 있고, 끊었다는 표시가 남지 않는다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 사용자가 A에서 끊은 연결을 비서가 linkRecord로 A에 다시 만들 수 없다. 어느 역할로도, 어느 작업에도 그렇다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 한 기록의 연결 가운데 일부만 끊어도 비서는 그 기록을 그 요청에 새로 연결할 수 없고, 남아 있는 연결은 그대로다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 사용자가 moveRecord로 A에서 옮겨 낸 기록은 비서가 A에 다시 연결하거나 옮겨 올 수 없고, 사용자가 옮겨 오면 표시가 지워진다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 같은 요청의 다른 작업으로 옮길 때도 사용자가 그 요청에서 끊은 기록이면 비서는 옮길 수 없다. 사용자가 옮기면 받고 표시를 지운다` |
| S6 | `src/request-ledger/bundle.test.ts` | `S6: 답하면서 같은 요청의 다른 작업으로 기록을 옮기면 사용자가 옮긴 것이어서, 끊었던 기록이어도 옮겨지고 표시가 지워진다` |
| S6 | `src/request-ledger/merge.test.ts` | `S6: 사용자가 합치면 합친 요청은 사용자가 합친 요청이 되고, 옮겨 온 작업과 연결은 사용자가 정한 것으로 표시된다. 비서가 합치면 표시는 그대로다` |
| S6 | `src/request-ledger/merge.test.ts` | `S6: 비서의 합치기는 B에 사용자가 옮긴 작업이나 사용자가 정한 연결이 있어도 막지 않고, 표시는 그대로 따라간다` |
| S6 | `src/request-ledger/merge.test.ts` | `S6: 사용자가 다른 요청을 합쳐 넣은 요청이라는 표시는 그 요청이 다른 요청에 합쳐지면 따라간다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 묶음 행의 작업 칸. 사용자가 옮긴 작업을 비서가 옮길 수 없다. 사용자가 나누거나 합치면서 옮긴 작업도 그렇다` |
| S6 | `src/request-ledger/split.test.ts` | `S6, S23: 사용자가 나눈 두 요청을 비서가 합칠 수 없다. 사용자가 직접 합치면 합쳐지고 그 표시가 지워진다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 비서는 사용자가 나눈 요청에서 작업과 기록을 어느 요청으로든 옮겨 낼 수 없다. 다른 요청을 거쳐 상대 요청으로 옮기는 길도 막힌다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 비서가 나눈 요청을 다시 나눈 요청에서도 옮겨 낼 수 없다. 사용자가 직접 합쳐 나눈 표시가 사라지면 옮겨 낼 수 있다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 사용자가 합친 요청을 비서가 나눌 수 없고, 그 요청에서 작업과 기록을 옮겨 낼 수도 없다. 그 요청으로 옮겨 오는 것은 막지 않는다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 비서는 사용자가 정한 연결을 골라 나눌 수 없다. 작업을 따라가는 연결은 사용자가 정한 것이어도 작업과 함께 간다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 사용자가 나누면서 고른 연결은 사용자가 정한 연결이 되고, 그 기록은 A에서 끊은 것으로 남는다. 작업을 따라간 연결에는 남지 않는다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 비서는 작업에 연결된 기록을 사용자가 끊은 요청으로 그 작업을 옮길 수 없다. 사용자가 옮기면 그 표시가 지워진다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 비서는 사용자가 나눈 요청과 사용자가 합친 요청에서 어떤 기록의 마지막 남은 연결을 끊을 수 없다. 다른 요청에 먼저 연결한 뒤 끊어 옮기는 길이 막힌다` |
| S6 | `src/request-ledger/split.test.ts` | `S6: 마지막 남은 연결은 요청의 연결과 작업의 연결을 통틀어 센다. 작업에 붙은 연결이 남아 있으면 요청의 연결을 끊을 수 있고, 작업에 붙은 마지막 연결은 끊을 수 없다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 사용자가 작업의 상태를 바로잡은 뒤에는 비서가 나중 판본을 근거로 달아야 바꿀 수 있다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 사용자가 바로잡지 않은 작업의 값은 비서가 근거 없이 바꿀 수 있다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 담당과 대기 대상도 사용자가 바로잡으면 나중 판본이 있어야 바뀌고, 어긋난 값이 오류에 모두 나온다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 사용자가 작업을 더하면서 명시한 담당과 상태는 사용자가 바로잡은 값이다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 비서가 사용자가 바로잡은 값과 같은 값을 쓰면 거부하지 않고 그 값만 건너뛴다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 사용자가 같은 상태를 다시 써도 바로잡은 시각이 그때로 바뀌어, 그 사이의 판본으로는 바꿀 수 없다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 대기 대상을 사용자가 바로잡은 작업은 대기 대상의 나중 판본이 있어야 비서가 완료로 쓸 수 있다` |
| S7 | `src/request-ledger/correction.test.ts` | `S7: 사용자의 정정과 완료 사이에 비서가 대기 대상을 바꿨으면, 그때 반영한 판본보다 앞선 판본으로는 완료하면서 지울 수 없다` |
| S8 | `src/request-ledger/correction.test.ts` | `S8: 사용자가 약속한 결과를 바로잡은 뒤에는 나중 판본을 근거로 달아야 바뀌고, 사용자 지정은 남는다` |
| S8 | `src/request-ledger/correction.test.ts` | `S8: 기한도 사용자 지정이 걸리면 나중 판본으로만 바뀌고 사용자 지정은 남는다` |
| S8 | `src/request-ledger/correction.test.ts` | `S8: 비서가 사용자 지정이 걸린 기한과 같은 값을 나중 판본으로 쓰면 정한 주체와 근거 시각이 고쳐진다` |
| S8 | `src/request-ledger/request.test.ts` | `S8: 결과를 알릴 사람들도 같은 주체인지로 가리고, 해 주기로 한 일은 따로 비교한다` |
| S9 | `src/request-ledger/correction.test.ts` | `S9: 대기 대상도 늦게 도착한 앞선 판본으로 되돌아가지 않는다` |
| S9 | `src/request-ledger/correction.test.ts` | `S9: 정정보다 먼저 만들어진 티켓이 정정 뒤에 바뀌어 생긴 새 판본은 나중 판본으로 받아들여진다` |
| S9 | `src/request-ledger/correction.test.ts` | `S9: 정정 뒤의 판본 둘이 늦은 것부터 도착하면, 앞선 판본을 근거로 한 쓰기는 거부되어 값이 되돌아가지 않는다` |
| S10 | `src/request-ledger/record.test.ts` | `S10: 원본 시각이 같은 판본을 두 번 넣으면 판본은 하나이고, 본문이 다르면 거부된다` |
| S10 | `src/request-ledger/record.test.ts` | `S10: 본문이 A, B, 다시 A로 바뀌면 판본은 셋이고, 요청 조회에 판본들이 본문과 함께 나온다` |
| S10 | `src/request-ledger/record.test.ts` | `S10: 판본은 늦게 읽어 와도 원본 시각 순서로 나오고, 출처와 출처 안의 id가 같으면 같은 기록이다` |
| S10 | `src/request-ledger/task.test.ts` | `S10: 완료 근거로 단 판본은 원본의 새 판본이 들어와도 바뀌지 않고, 판단할 때 본 내용으로 나온다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 사용자가 작업의 차례를 정하면 담당과 상태는 그대로이고 조회되는 차례만 바뀐다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 사용자가 정한 차례로 내 차례인 요청이 되고, clearTurn으로 지우면 계산한 차례로 돌아간다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 비서가 원본 시각이 차례를 정한 시각보다 뒤인 나중 판본을 근거로 상태, 담당, 대기 대상을 바꾸면 사용자가 정한 차례가 풀린다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 원본 시각이 차례를 정한 시각과 같은 판본으로는 상태가 바뀌어도 차례가 남고, 그 판본을 뒤의 판본과 함께 달면 풀린다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 이미 대기인 작업의 상태는 그대로 두고 뒤의 판본으로 대기 대상만 바꿔도 사용자가 정한 차례가 풀린다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 차례를 정한 시각보다 뒤여도 그 값에 이미 반영된 근거보다 앞선 판본으로 값을 바꾸면 차례는 남는다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 상태에 반영된 근거와 원본 시각이 같거나 그보다 뒤인 판본으로 상태를 바꾸면 차례가 풀린다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 사용자가 차례를 정한 뒤에 바로잡은 값은, 그 정정보다 뒤의 판본으로 바꿀 때만 차례가 풀린다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 사용자가 9시에 상태를 바로잡고 12시에 차례를 정한 작업에 비서가 원본 시각 10시인 판본을 근거로 상태를 쓰면, 상태는 바뀌고 차례는 남는다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 비서가 근거 없이 값을 바꾸거나, 뒤의 판본을 달았어도 값이 그대로이면 사용자가 정한 차례는 남는다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 작업이 끝나면 사용자가 정한 차례가 풀리고, 되돌려도 돌아오지 않는다` |
| S11 | `src/request-ledger/turn.test.ts` | `S11: 보류된 작업은 사용자가 정한 차례가 있어도 차례가 없고, 보류를 풀면 그 차례가 나온다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 한 요청에서 작업 하나가 대기이고 다른 하나가 보류여도, 무관한 작업은 진행할 수 있음으로 조회되고 요청의 차례에 그 담당이 들어 있다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 담당이 사용자이고 진행할 수 있음인 작업이 있으면 내 차례인 요청이고, 이름이 사용자와 같아도 종류가 사람인 담당은 내 차례가 아니다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 담당이 사용자여도 보류됐거나 선행 작업을 기다리는 작업뿐이면 내 차례가 아니다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 대기 대상의 주체가 사용자인 대기 작업이 있으면 내 차례이고, 차례에는 요청한 내용 없이 주체만 나온다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 식별자가 있는 주체와 이름만 같고 식별자가 없는 주체는 요청의 차례에 따로 나오고, 같은 주체는 한 번만 나온다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 담당이 빈 작업은 진행할 수 있음으로 나오되 차례가 없다` |
| S12 | `src/request-ledger/display.test.ts` | `S12: 대기 대상 없이 대기로 쓰면 거부된다` |
| S12 | `src/request-ledger/list.test.ts` | `S12, S39: 목록을 내 차례인 요청만으로 거를 수 있다` |
| S12 | `src/request-ledger/task.test.ts` | `S12: 대기 대상 없이 상태를 대기로 쓰면 거부된다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 표시 표의 줄마다 표시와 차례가 표대로 나온다. 표시는 코드로 조회된다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 두 줄에 함께 해당하면 위의 줄이 나온다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 표시를 가리는 규칙은 표의 순서대로 일곱 줄이 놓여 있고, 1~3번 줄은 사용자가 정한 차례를 쓰지 않는다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 선행 작업이 모두 끝나면 원래 표시로 돌아오고, 취소된 선행 작업은 의존을 지워야 풀린다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 끝난 작업에는 표시도 차례도 없다` |
| S13 | `src/request-ledger/display.test.ts` | `S13: 닫힌 요청의 끝나지 않은 작업은 닫힌 요청의 남은 작업으로 차례 없이 조회되고, 풀리지 않은 질문이 있어도 닫힌 요청은 내 차례가 아니다` |
| S13 | `src/request-ledger/display.test.ts` | `S13, S14: 닫혔는지와 끝내기로 정한 쓰기 순번, 작업을 더한 쓰기 순번, 계속하라는 지시만으로 상태와 표시를 계산한다` |
| S13 | `src/request-ledger/ending.test.ts` | `S13, S18: 끝내기로 정하기 전에 더한 끝나지 않은 작업은 멈춰야 함으로, 사용자가 계속하라고 한 작업과 그 뒤에 더한 작업은 원래 표시로 조회된다` |
| S13 | `src/request-ledger/ending.test.ts` | `S13: 끝내기로 정하기 전에 더했고 계속하라는 지시가 없는 작업은 보류돼 있어도 멈춰야 함으로, 계속하라는 지시가 있는 작업과 끝내기로 정한 뒤에 더한 작업은 보류돼 있으면 보류로 나온다` |
| S13 | `src/request-ledger/ending.test.ts` | `S13: 끝내기로 정한 요청에서 멈춰야 함은 선행 작업 취소됨, 선행 작업 대기, 대기, 진행할 수 있음보다 위의 줄이다` |
| S13 | `src/request-ledger/task.test.ts` | `S13: 작업이 자기 자신을 기다리거나 선후 관계를 따라가면 자기에게 돌아오게 되는 쓰기는 거부된다` |
| S13 | `src/request-ledger/turn.test.ts` | `S13: 사용자가 정한 차례는 선행 작업 취소됨, 선행 작업 대기, 대기, 진행할 수 있음에서 계산한 차례 대신 나온다` |
| S14 | `src/request-ledger/display.test.ts` | `S14: 작업이 없거나 할 일과 취소만 있으면 접수, 진행 중·대기·완료인 작업이 하나라도 있으면 진행 중이다` |
| S14 | `src/request-ledger/display.test.ts` | `S14: 보류는 요청의 상태를 바꾸지 않는다` |
| S14 | `src/request-ledger/display.test.ts` | `S14: 진행 중이던 유일한 작업을 취소해 할 일과 취소인 작업만 남은 요청은 접수로 조회된다` |
| S14 | `src/request-ledger/display.test.ts` | `S14: 열린 요청에 끝나지 않은 작업이 없으면 다음 작업 미정으로 조회된다. 취소된 작업은 끝난 작업으로 센다` |
| S14 | `src/request-ledger/display.test.ts` | `S14: 남은 작업이 모두 취소된 요청도 다음 작업 미정으로 나온다` |
| S14 | `src/request-ledger/display.test.ts` | `S13, S14: 닫혔는지와 끝내기로 정한 쓰기 순번, 작업을 더한 쓰기 순번, 계속하라는 지시만으로 상태와 표시를 계산한다` |
| S14 | `src/request-ledger/ending.test.ts` | `S14: 끝내기로 정한 요청은 진행 중이고 다음 작업 미정으로 나오지 않는다. 할 일인 작업만 있어도 진행 중으로 조회된다` |
| S14 | `src/request-ledger/list.test.ts` | `S14: 목록을 상태별로 거를 수 있다` |
| S14 | `src/request-ledger/list.test.ts` | `S14, S19: 닫힌 요청은 열린 요청의 목록에 나오지 않고 따로 조회하며, 닫힌 목록도 같은 순서로 나온다` |
| S15 | `src/request-ledger/list.test.ts` | `S15: 미정으로 등록한 요청이 목록에 나오고, 비어 있던 요청자와 약속한 결과를 나중에 채울 수 있다` |
| S15 | `src/request-ledger/list.test.ts` | `S15: 미정은 사용자도 풀 수 있다` |
| S15 | `src/request-ledger/request.test.ts` | `S15: 미정으로 등록한 요청은 값이 비어 있는 요청자와 약속한 결과를 나중에 채울 수 있다` |
| S15 | `src/request-ledger/request.test.ts` | `S15: 미정은 사용자나 비서가 풀 수 있고, 푼 뒤에는 다시 붙일 수 없다` |
| S16 | `src/request-ledger/list.test.ts` | `S16: 목록은 사용자가 정한 처리 순서, 긴급도, 중요도, 기한, 접수 시각 순으로 나온다` |
| S16 | `src/request-ledger/list.test.ts` | `S16: 모든 값이 같으면 접수 시각이 이른 요청이 앞에 오고, 접수 시각도 같으면 먼저 등록한 요청이 앞에 온다` |
| S16 | `src/request-ledger/list.test.ts` | `S16: 접수 시각이 같은 요청은 파일에 놓인 순서가 달라도 먼저 등록한 요청이 앞에 온다` |
| S16 | `src/request-ledger/list.test.ts` | `S16: 처리 순서를 정하면 맨 앞으로 오고, 지우면 긴급도로 정한 자리로 돌아간다` |
| S16 | `src/request-ledger/list.test.ts` | `S16: 거른 목록도 같은 순서다` |
| S17 | `src/request-ledger/check.test.ts` | `S17, S38: 약속한 일의 확인은 약속한 일에 대한 가장 나중 판정이 확인됨이고 그 확인 내용이 본 보고 근거로만 채운다` |
| S17 | `src/request-ledger/check.test.ts` | `S17, S37: 보고 근거는 작업의 완료와 약속한 일의 확인에만 달고, 전달·인수·철회의 확인, 보류 풀기, 사유 거두기, 다시 열기, 닫을 때 함께 낸 근거에 달면 누가 써도 거부된다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 닫힌 이유마다 필요한 확인을 모두 채우면 닫히고, 하나라도 빠지면 거부되어 아무것도 저장되지 않는다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17, S19: 닫기 표의 closeRequest, 끝내기로 정하지 않은 열린 요청: 주체와 이유마다 표대로 받아들이거나 거부한다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17, S24: 닫기 표의 confirmClosure: 대상과 주체마다 표대로 받아들이거나 거부한다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 결과를 알릴 사람이 둘이면 한 사람에게 전달된 근거만으로는 닫히지 않고, 그 근거도 저장되지 않는다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 전달 근거만 달고 약속한 일이 이루어졌다는 확인을 채우지 않으면 닫히지 않는다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 비서는 "정했다"는 확인을 채울 수 없고, 근거 없이 확인을 채울 수 없으며, 채우는 확인의 근거는 판본이어야 한다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 사용자가 맡지 않기로 정하고 요청자에게 전달됐다고 직접 확인하면 한 번에 닫히고, 그 확인이 사용자 확인으로 조회된다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 결과를 알릴 사람이 있는 요청도 사용자가 끝났다고 직접 표시하면 근거 없이 닫히고, 사용자가 표시한 완료로 조회된다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 사용자가 넘기기로 정했다는 확인만 내고 closeRequest를 부르면 거부되고, 요청에 끝내기로 한 사유가 남지 않으며 작업의 표시도 그대로다` |
| S17 | `src/request-ledger/closure.test.ts` | `S17: 요청자가 비어 있는 요청을 맡지 않음이나 이관으로 닫으려 하면 거부된다` |
| S17 | `src/request-ledger/ending.test.ts` | `S17: 요청자가 비어 있는 요청을 맡지 않음이나 이관으로 끝내기로 정하려 하면 거부된다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18, S19: 닫기 표의 closeRequest, 끝내기로 정한 요청: 주체마다 표대로 받아들이거나 거부한다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18: 요청자 전달 확인만 먼저 판본으로 채우면 남은 확인이 인수 하나로 조회되고, 인수를 사용자 확인으로 채우면 그 쓰기에서 닫힌다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18: 확인 둘이 남았을 때 closeRequest에 둘을 모두 내면 닫히고 하나만 내면 거부된다. 거부된 뒤에도 사유와 이미 채운 확인은 그대로 조회된다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18: 확인이 하나만 남았을 때 그 하나를 closeRequest에 내면 닫힌다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18: 거두기 전의 결정을 가리키는 confirmClosure와 closeRequest가 늦게 들어오면 거부되고, 같은 사유와 같은 넘겨받는 쪽으로 다시 정했어도 그렇다` |
| S18 | `src/request-ledger/closure.test.ts` | `S18: 끝내기로 정한 요청을 닫으면서 넘겨받는 쪽을 비워서 적거나 다른 주체를 적으면 쓰기 전체가 거부되고, 사유와 채운 확인과 이력이 그대로다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18: 사용자가 넘겨받는 쪽을 정해 넘기기로 정하기만 하면 요청은 닫히지 않고 끝내기로 정한 요청이 되며, 사유와 넘겨받는 쪽, 남은 확인 둘이 조회된다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18, S19: 닫기 표의 setEnding: 대상과 주체, 사유마다 표대로 받아들이거나 거부한다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18, S19: 닫기 표의 clearEnding: 대상과 주체마다 표대로 받아들이거나 거부한다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18: 거두는 쓰기는 지금의 결정을 식별자로 가리킬 때만 받는다. 같은 사유와 같은 넘겨받는 쪽으로 다시 정했어도 예전 식별자는 거부된다` |
| S18 | `src/request-ledger/ending.test.ts` | `S13, S18: 끝내기로 정하기 전에 더한 끝나지 않은 작업은 멈춰야 함으로, 사용자가 계속하라고 한 작업과 그 뒤에 더한 작업은 원래 표시로 조회된다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18: 사용자가 거두면 멈춰야 함이던 작업이 원래 표시로 돌아가고, 채운 확인은 변경 이력에서만 조회되며, 계속하라는 지시는 지워진다` |
| S18 | `src/request-ledger/ending.test.ts` | `S18: 끝내기로 정한 동안 요청자나 넘겨받는 쪽을 바꾸려 하면 거부된다` |
| S18 | `src/request-ledger/split.test.ts` | `S18, S22: 닫혔거나 끝내기로 정한 요청은 합치거나 나눌 수 없고, 그 요청에서 작업을 옮겨 내거나 그 요청으로 옮겨 올 수 없다` |
| S19 | `src/request-ledger/closure.test.ts` | `S17, S19: 닫기 표의 closeRequest, 끝내기로 정하지 않은 열린 요청: 주체와 이유마다 표대로 받아들이거나 거부한다` |
| S19 | `src/request-ledger/closure.test.ts` | `S18, S19: 닫기 표의 closeRequest, 끝내기로 정한 요청: 주체마다 표대로 받아들이거나 거부한다` |
| S19 | `src/request-ledger/closure.test.ts` | `S19: 비서가 철회 판본을 근거로 철회로 끝내기로 정한 요청은 closeRequest를 부르면 닫힌다` |
| S19 | `src/request-ledger/ending.test.ts` | `S18, S19: 닫기 표의 setEnding: 대상과 주체, 사유마다 표대로 받아들이거나 거부한다` |
| S19 | `src/request-ledger/ending.test.ts` | `S19: 비서가 원본 시각 10시인 철회 판본을 근거로 철회로 끝내기로 정하면 남은 확인 없이 끝내기로 정한 요청으로 조회된다` |
| S19 | `src/request-ledger/ending.test.ts` | `S19: 늦게 읽어 온 원본 시각 9시의 판본으로는 비서가 철회의 사유를 거둘 수 없고, 11시의 판본으로는 거둘 수 있다` |
| S19 | `src/request-ledger/ending.test.ts` | `S19: 철회 판본이 여럿이면 비서는 그 가운데 가장 늦은 것보다 뒤인 판본으로만 거둘 수 있다` |
| S19 | `src/request-ledger/ending.test.ts` | `S18, S19: 닫기 표의 clearEnding: 대상과 주체마다 표대로 받아들이거나 거부한다` |
| S19 | `src/request-ledger/list.test.ts` | `S14, S19: 닫힌 요청은 열린 요청의 목록에 나오지 않고 따로 조회하며, 닫힌 목록도 같은 순서로 나온다` |
| S19 | `src/request-ledger/reopen.test.ts` | `S19: 사용자가 철회의 사유를 거둔 뒤 비서가 같은 철회 판본으로 다시 정하려 하면 거부되고, 거둔 시각보다 원본 시각이 뒤인 철회 판본으로는 정할 수 있다` |
| S19 | `src/request-ledger/reopen.test.ts` | `S19: 사용자가 거둔 사유에 달았던 근거는 원본 시각이 거둔 시각보다 뒤로 적혀 있어도 그 뒤의 근거로 세지 않는다` |
| S19 | `src/request-ledger/reopen.test.ts` | `S19: 닫힌 목록에서 완료, 철회, 이관, 맡지 않음, 요청 아님이 구분되고, 사용자가 직접 확인한 것이 어느 확인인지 조회된다` |
| S19 | `src/request-ledger/reopen.test.ts` | `S19, S20: 사용자가 되돌린 결정을 닫은 쓰기에만 달았던 판본도 되돌린 근거다. 그 판본만으로는 다시 정할 수 없고, 새 판본을 함께 내면 정할 수 있다` |
| S20 | `src/request-ledger/check.test.ts` | `S20, S37: 사용자가 다시 연 요청은 다시 연 뒤에 받은 보고의 근거로 닫을 수 있고, 그 전에 받은 보고의 근거만으로는 닫을 수 없다` |
| S20 | `src/request-ledger/closure.test.ts` | `S20, S24: closeRequest에 낸 근거는 종류와 단 자리, 답하면서 쓰는지의 조합마다 확인의 줄과 변경 건, 되돌린 근거에 각각 남는다` |
| S20 | `src/request-ledger/closure.test.ts` | `S20, S24: confirmClosure와 setEnding도 같은 조합에서 closeRequest의 확인에 따로 단 근거와 같은 결과다` |
| S20 | `src/request-ledger/closure.test.ts` | `S20, S24: 닫을 때 명시한 사용자 확인은 답과 함께 쓰여도 사라지지 않는다. 확인의 줄, 닫는 쓰기의 변경 건, 다시 연 뒤의 되돌린 근거에 둘 다 남는다` |
| S20 | `src/request-ledger/merge.test.ts` | `S20: 사용자가 다시 연 요청 B를 약속한 결과가 빈 A에 합친 뒤, 비서가 B를 닫을 때 쓴 판본만으로 A를 닫으려 하면 거부된다` |
| S20 | `src/request-ledger/merge.test.ts` | `S20: 합치면 두 요청 가운데 더 늦은 되돌린 시각과, 두 요청의 되돌린 근거를 합친 것을 합친 요청의 것으로 쓴다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 닫기 표의 reopenRequest: 대상과 주체마다 표대로 받아들이거나 거부한다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 다시 열어도 작업은 바뀌지 않고 끝내기로 한 사유가 없으며, 닫힌 이유와 채워진 확인은 변경 이력에서 조회된다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 닫혀 있는 동안 사용자가 완료로 표시한 작업은 비서가 요청을 다시 열어도 완료로 조회된다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 사용자가 다시 연 요청을 비서가 닫을 때와 같은 판본만으로 또 닫으려 하면 거부되고, 다시 연 시각보다 원본 시각이 뒤인 판본을 함께 내면 닫힌다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 새 판본은 어느 확인에 달아도 된다. 쓰기에 단 근거 가운데 적어도 하나가 사용자가 다시 연 시각보다 뒤면 된다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 사용자가 다시 연 닫힘에 달았던 근거는 원본 시각이 다시 연 시각보다 뒤로 적혀 있어도 그 뒤의 근거로 세지 않는다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 사용자가 되돌린 뒤의 검사는 비서가 결정을 세우는 쓰기에만 한다. 사용자가 정한 결정을 마무리할 때와 사용자의 쓰기에는 하지 않는다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S19, S20: 사용자가 되돌린 결정을 닫은 쓰기에만 달았던 판본도 되돌린 근거다. 그 판본만으로는 다시 정할 수 없고, 새 판본을 함께 내면 정할 수 있다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 되돌린 근거에는 그 결정에 달았던 것만 든다. 그 전의 다른 결정에 달았던 근거와 다시 여는 쓰기 자체에 단 근거는 들지 않는다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 닫지 않은 중간 확인의 변경 이력에만 있는 답은 되돌린 근거가 아니다. 그 확인을 채운 근거와 결정을 세운 쓰기의 근거만 든다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 마지막 확인을 채워 닫은 쓰기의 변경 이력에만 있는 답은 되돌린 근거에 든다` |
| S20 | `src/request-ledger/reopen.test.ts` | `S20: 어느 확인에도 쓰이지 않은 쓰기 전체의 사용자 확인은 닫는 쓰기의 변경 이력에 그대로 남고, 사용자가 다시 열 때 되돌린 근거에 든다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 합치면 B의 작업, 연결, 보류, 확인할 사항, 알릴 일, 준비 자료가 A에서 조회되고, B를 찾으면 A가 나오며 B는 목록에 나오지 않는다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: B의 요청 보류는 B에서 온 작업에만 걸린다. B의 작업에 자기 보류가 있었으면 따로 남아 둘 다 풀려야 풀린다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 진척은 A의 것을 쓰고 비어 있으면 B의 것을 가져온다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 합칠 때 요청 단위의 값은 A와 B의 값 있음·없음, 사용자 지정 있음·없음, 합치는 주체의 조합마다 규칙대로 골라진다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 제목, 요청자, 약속한 결과, 기한, 긴급도, 중요도 모두 같은 규칙으로 골라지고, 가져온 값의 정한 주체와 걸린 시각은 B의 것 그대로다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 비서의 합치기가 여러 값에서 부딪치면 오류에 그 값들이 모두 나온다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: B에서 10시에 정한 기한을 12시에 합친 뒤 원본 시각이 11시인 판본을 근거로 비서가 기한을 쓰면 반영된다. B에서 11시 30분 판본까지 반영했었다면 거부된다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: A의 기한을 사용자가 정한 뒤 비서가 나중 판본으로 바꿨어도 사용자 지정이 걸린 것으로 본다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: B에서 사용자 지정을 푼 값은 A에 값이 있으면 넘어오지 않고 합치기를 막지도 않는다. A의 값이 비어 있고 사용자 지정이 없으면 정한 주체와 함께 넘어온다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: A의 기한이 비어 있고 사용자 지정이 없으면 B에서 비서가 정한 기한이 정한 주체와 함께 넘어온다. 사용자가 A의 기한을 비워 두었으면 넘어오지 않는다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 같은 기록이 두 요청에 같은 역할로 연결돼 있으면 합친 뒤 연결은 하나다. 어느 한쪽이라도 사용자가 정한 연결이었으면 남는 연결도 그렇다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 선후 관계가 있는 B의 작업들은 함께 옮겨져 선후 관계가 그대로 남고, 미정과 처리 순서는 A의 것이다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: A의 값이 비어 있고 사용자 지정이 없으면 B의 값이 비어 있어도 B의 묶음을 가져와, 빈 값에 반영됐던 근거의 시각을 잃지 않는다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: 두 요청의 값이 모두 비어 있고 사용자 지정이 없으면 더 늦게 반영된 근거의 시각이 남는다. A의 것이 더 늦으면 A의 것을 둔다` |
| S21 | `src/request-ledger/merge.test.ts` | `S21: B의 약속한 결과를 가져오면 해 주기로 한 일이 글자로 같아도 그 쓰기부터 다시 판정하게 하고, A의 것이 남으면 그대로 둔다` |
| S22 | `src/request-ledger/merge.test.ts` | `S22: 합치기가 여러 줄을 바꾸는 도중에 실패하면 두 요청, 목록, 변경 이력이 호출 전과 같다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 나누면 고른 작업과 거기 딸린 것만 새 요청으로 가고 A의 요청 단위 값은 남는다. 그 작업을 가리키는 연결, 확인할 사항, 그 확인할 사항에 대한 알릴 일이 새 요청에서 조회된다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 새 요청의 요청자, 기한, 긴급도, 중요도는 따로 정하지 않으면 A의 값과 정한 주체, 사용자 지정, 걸린 시각, 반영된 근거의 시각이 그대로 복사된다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 나누면서 따로 정한 값은 그 값이 되고, 사용자가 명시한 값에만 사용자 지정이 걸린다. 제목은 꼭 정한다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 남는 작업과 선후 관계가 있는 작업만 골라 나누면 거부된다. 함께 옮기면 선후 관계가 그대로 간다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 선후 관계가 걸린 작업 하나를 다른 요청으로 옮기면 거부된다. 선후 관계를 지우면 옮길 수 있다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 보류된 요청에서 나누거나 옮긴 작업은 새 요청에서도 보류로 조회되고 재개 조건이 같다. 물려받은 보류는 원래 요청의 보류를 풀어도 남고, 건 시각은 원래 것이다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 요청에 건 보류가 여럿이면 옮겨 가는 작업이 보류마다 물려받고, 그 작업에 직접 건 보류는 그대로 따라간다` |
| S22 | `src/request-ledger/split.test.ts` | `S18, S22: 닫혔거나 끝내기로 정한 요청은 합치거나 나눌 수 없고, 그 요청에서 작업을 옮겨 내거나 그 요청으로 옮겨 올 수 없다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 나누기가 중간에 실패하면 아무것도 옮겨지지 않는다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 나누면서 따로 고를 수 있는 연결은 요청만 가리키는 연결뿐이다. 작업을 가리키는 연결은 그 작업을 함께 골라도 거부되고, 작업을 따라가면 표시가 바뀌지 않는다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 요청의 차례와 상태는 나눈 뒤 두 요청에서 따로 계산된다` |
| S22 | `src/request-ledger/split.test.ts` | `S22: 나누기가 여러 줄을 바꾸는 도중에 실패하면 요청, 목록, 변경 이력이 호출 전과 같다` |
| S23 | `src/request-ledger/merge.test.ts` | `S23: 사용자가 A에서 끊은 기록이 B에 연결돼 있으면 비서는 B를 A에 합칠 수 없다. B에서 끊은 기록이 A에 연결돼 있어도 그렇다. 사용자가 직접 합치면 합쳐지고 그 표시가 지워진다` |
| S23 | `src/request-ledger/split.test.ts` | `S6, S23: 사용자가 나눈 두 요청을 비서가 합칠 수 없다. 사용자가 직접 합치면 합쳐지고 그 표시가 지워진다` |
| S23 | `src/request-ledger/split.test.ts` | `S23: 사용자가 A에서 나눈 C를 비서가 다른 요청을 거쳐 A와 한 요청에 모을 수 없다. C를 다시 나눈 요청도 그렇다` |
| S23 | `src/request-ledger/split.test.ts` | `S23: 끊었다는 표시와 나눴다는 표시가 생기고 사라진 것이 모두 요청의 건에 남아, 변경 이력만으로 지금의 표시를 다시 만들 수 있다` |
| S24 | `src/request-ledger/closure.test.ts` | `S17, S24: 닫기 표의 confirmClosure: 대상과 주체마다 표대로 받아들이거나 거부한다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 확인할 사항의 답으로 닫힘의 확인을 채우면 답과 함께 저장되고, 그 확인은 답이 근거인 사용자 확인으로 조회된다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 닫을 때 자기 판본을 단 확인은 그 판본으로 채운 것이고, 근거를 따로 달지 않은 확인과 답을 직접 단 확인만 답으로 채운 사용자 확인이다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 닫아도 모든 확인에 자기 판본을 달았으면 답으로 채운 확인이 없다. 답은 변경 이력에만 남는다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 확인과 근거를 내지 않고 닫거나 끝내기로 정하면, 그 쓰기가 채우는 확인은 모두 답이 근거인 사용자 확인이다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 닫는 쓰기가 거부되면 답도 저장되지 않는다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 닫는 데 쓰는 쓰기 여섯을 모두 함께 넣을 수 있다` |
| S24 | `src/request-ledger/closure.test.ts` | `S24: 답하면서 닫아 지워진 계속하라는 지시의 변경 건에도 그 답이 근거로 남는다` |
| S24 | `src/request-ledger/closure.test.ts` | `S20, S24: closeRequest에 낸 근거는 종류와 단 자리, 답하면서 쓰는지의 조합마다 확인의 줄과 변경 건, 되돌린 근거에 각각 남는다` |
| S24 | `src/request-ledger/closure.test.ts` | `S20, S24: confirmClosure와 setEnding도 같은 조합에서 closeRequest의 확인에 따로 단 근거와 같은 결과다` |
| S24 | `src/request-ledger/closure.test.ts` | `S20, S24: 닫을 때 명시한 사용자 확인은 답과 함께 쓰여도 사라지지 않는다. 확인의 줄, 닫는 쓰기의 변경 건, 다시 연 뒤의 되돌린 근거에 둘 다 남는다` |
| S24 | `src/request-ledger/ending.test.ts` | `S24: 비서는 사용자 확인이나 답을 근거로 달아 끝내기로 정하거나 거둘 수 없다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 확인할 사항에 답하면서 값을 바꾸면 둘이 함께 저장되고 변경 이력에 그 답이 근거로 남는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 사용자가 밝힌 적용 범위는 답과 값 변경에 모두 남는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 값 변경이 거부되면 답도 저장되지 않는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 비서가 사용자 확인이나 답을 근거로 달면 거부된다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답 한 번에 같은 작업을 고치고 완료해도, 완료의 근거에는 완료에 단 것만 나온다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답 한 번에 취소했다 되돌리고 완료해도 지금의 완료에 단 근거만 나온다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 한 대상에 같은 쓰기를 두 번 넣으면 거부되고, 서로 다른 쓰기는 받는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 함께 바꿀 수 있는 것은 그 확인할 사항이 달린 요청과 그 요청의 작업뿐이다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 차례, 처리 순서, 보류를 쓰면 답과 함께 저장되고 변경 이력에 그 답이 근거로 남는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 쓰는 차례, 처리 순서, 보류도 그 확인할 사항이 달린 요청과 그 요청의 작업만 대상이 된다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 쓰는 차례, 처리 순서, 보류가 거부되면 답과 앞선 값 변경도 저장되지 않는다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 식별자 문자열이 같은 요청과 작업은 다른 대상이어서 한 답에서 함께 보류할 수 있고, 같은 대상을 두 번 보류하면 거부된다` |
| S24 | `src/request-ledger/open-item.test.ts` | `S24: 답하면서 쓰는 쓰기의 식별자가 문자열이 아니면 직접 부를 때와 같은 오류로 거부되고, 답과 앞선 값 변경도 저장되지 않는다` |
| S24 | `src/request-ledger/reopen.test.ts` | `S24: 확인할 사항의 답으로 닫힌 요청은 비서가 다시 열 수 없다` |
| S24 | `src/request-ledger/reopen.test.ts` | `S24: 비서는 사용자 확인이나 답을 근거로 달아 다시 열 수 없다` |
| S25 | `src/request-ledger/notice.test.ts` | `S25: 알릴 일은 전하지 않은 것, 전했지만 보지 않은 것, 본 것으로 구분해 조회되고 대상과 내용이 나온다` |
| S25 | `src/request-ledger/notice.test.ts` | `S25: 알릴 일마다 어느 요청에 대한 것인지 조회되고, 요청으로 거를 수 있다` |
| S26 | `src/request-ledger/material.test.ts` | `S26: 준비 자료를 바꾸면 요청 조회에 새 내용과 확인한 시각이 나오고, 이전 내용은 변경 이력에 남는다` |
| S26 | `src/request-ledger/material.test.ts` | `S26: 준비 자료의 변경 이력에는 바뀐 항목만 이전 값과 새 값으로 남는다` |
| S26 | `src/request-ledger/material.test.ts` | `S26: 내용이 같아도 다시 확인했으면 확인한 시각이 바뀌고, 확인한 시각을 따로 넘길 수 있다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: 쓰기가 변경 이력에 주체, 대상, 이전 값과 새 값, 시각과 함께 남는다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: 시각은 시계의 시간대와 상관없이 UTC로, 마이크로초 여섯 자리로 남는다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: 거부된 쓰기는 값도 변경 이력도 남기지 않는다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: 주체를 밝히지 않았거나 형태가 틀린 쓰기는 거부된다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: changesSince가 순번 뒤의 변경만 순번 순서로 돌려준다` |
| S27 | `src/request-ledger/changes.test.ts` | `S27: 밝히지 않은 적용 범위의 기본값은 쓰기에 따라 정해진다. 보류는 이 요청에만 해당한다` |
| S27 | `src/request-ledger/correction.test.ts` | `S27: 비서가 같은 값에 더 나중 근거를 달아 반영된 근거의 시각만 바뀐 쓰기도 변경 이력을 남긴다` |
| S27 | `src/request-ledger/get-request.test.ts` | `S27: 비서가 정한 값을 사용자가 고치면 비서가 정했던 값과 사용자가 고친 값이 변경 이력 한 건에 함께 나온다` |
| S27 | `src/request-ledger/hold.test.ts` | `S27: 보류를 걸고 푸는 쓰기의 적용 범위는 밝히지 않으면 이 요청에만 해당하는 것으로 조회된다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 값, 정한 주체, 사용자 지정이 모두 그대로인 쓰기는 변경 이력을 남기지 않는다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 비서가 정한 값과 같은 값을 사용자가 쓰거나 사용자 지정만 풀어도 한 건이 남는다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 사용자가 자기가 정한 값과 같은 값을 다시 써도 걸린 시각이 그때로 바뀌고 한 건이 남는다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 사용자가 밝힌 적용 범위가 변경 이력에서 조회되고, 밝히지 않은 긴급도 정정은 다음 유사 업무에도 적용할 것으로 나온다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 요청의 값을 쓰면 주체와 창구나 모듈, 이전 값과 새 값, 사유, 시각이 변경 이력에 남는다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 비서가 결과를 알릴 사람들을 순서만 바꿔 다시 쓰면 저장하지 않고 변경 이력도 남기지 않는다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 사용자가 알릴 사람들을 다시 쓰면 순서만 달라도 다시 정한 것이고, 그 뒤 비서의 순서만 바꾼 쓰기는 건너뛴다` |
| S27 | `src/request-ledger/request.test.ts` | `S27: 사유는 어느 쓰기에나 적을 수 있고 변경 이력에 남는다. 공백뿐인 사유는 없는 것이다` |
| S27 | `src/request-ledger/task.test.ts` | `S27: 사용자가 작업의 담당과 대기 대상을 같은 값으로 다시 쓰면 바로잡은 시각이 바뀐 한 건이 남는다` |
| S27 | `src/request-ledger/task.test.ts` | `S27: 시계가 멈춰 있어도 사용자가 담당과 대기 대상을 같은 값으로 연달아 쓰면 쓰기마다 쓰기 순번이 다른 한 건이 남는다` |
| S27 | `src/request-ledger/turn.test.ts` | `S27: 사용자가 같은 차례를 다시 정하면 변경 이력이 한 건 남고, 정한 시각이 그때로 바뀌어 그 사이의 판본으로는 풀리지 않는다` |
| S27 | `src/request-ledger/turn.test.ts` | `S27: 처리 순서는 사용자가 정하고 지우며, 같은 순서를 다시 쓰면 변경 이력이 남지 않는다` |
| S28 | `src/request-ledger/concurrency.test.ts` | `S28: 두 프로세스가 각각 200번씩 쓰면 400건이 모두 저장되고 순번이 빠지거나 겹치지 않는다` |
| S28 | `src/request-ledger/concurrency.test.ts` | `S28: 다른 프로세스가 쓰기 잠금을 잡고 있으면 실패하지 않고 기다렸다가 쓴다` |
| S28 | `src/request-ledger/hold.test.ts` | `S28: 한 프로세스가 작업을 보류하는 동안 다른 프로세스가 같은 작업의 상태를 써도 보류가 유지된다` |
| S29 | `src/request-ledger/concurrency.test.ts` | `S29: 정상인 예전 버전의 파일을 여러 프로세스가 시차를 두고 열어도 모두 열리고, 한 번만 올라간다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 닫았다 다시 열어도 데이터가 그대로다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전 1의 파일은 데이터를 잃지 않고 올라간다. 요청 줄이 없는 변경 이력도 그대로 남는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전 2의 파일을 올리면 요청과 변경 이력이 데이터 모델대로 채워진다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전 2의 파일에 새 형태로 옮길 수 없는 시각이 있으면 올리지 않고 오류를 내며 파일은 그대로다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 자릿수는 맞지만 달력에 없는 시각이 있는 파일도 올리지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 달력에 있는 시각은 경계에 있어도 같은 시각으로 옮겨진다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전이 너무 높거나 올바르지 않은 파일도 저널 모드를 포함해 아무것도 바꾸지 않고 거부한다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 사전 확인에 걸리면 앞선 마이그레이션도 적용하지 않아, WAL이 아닌 파일도 저널 모드와 바이트까지 그대로다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 정상인 예전 파일을 두 프로세스가 열 때 한쪽이 먼저 올리기를 끝내도 둘 다 성공한다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 예전 파일을 여는 사이에 다른 프로세스가 옮길 수 없는 시각을 써 넣으면, 잠금 안의 확인에서 거부하고 그 파일을 그대로 둔다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: WAL로 바꾸기를 기다리는 사이에 다른 프로그램이 더 높은 버전으로 올리면 열지 않고, 저널 모드도 쓰기도 건드리지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전을 확인하고 WAL로 바꾸는 사이에는 다른 프로그램이 쓰기 잠금을 잡을 수 없어 버전을 올리지 못한다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: WAL로 바꾼 직후에 다른 프로그램이 더 높은 버전으로 올려도 쓸 수 있는 원장을 돌려주지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 이미 WAL인 최신 파일도 돌려주기 직전에 버전을 다시 읽어, 그사이에 올라갔으면 열지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 원장을 연 뒤에 다른 프로그램이 파일을 더 높은 버전으로 올리면, 이미 연 원장의 쓰기는 거부되고 아무것도 쓰지 않는다. 읽기는 된다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 이미 연 원장의 쓰기가 쓰기 잠금을 잡으려는 사이에 다른 프로그램이 올리기를 커밋하면, 그 쓰기는 거부되고 아무것도 쓰지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 다른 프로그램이 저널 모드만 계속 되돌려 끝낼 수 없는 것과, 마지막 회차에 더 높은 버전을 읽은 것은 오류 코드가 다르다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 올리기는 끝났는데 WAL로 바꾸는 일만 잠금 때문에 한도 안에 끝나지 않으면, 잠금 오류로 끝나고 파일은 올라간 버전으로 남으며 다음에 열 때 WAL로 바뀐다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 버전 1의 파일도 옮길 수 없는 시각이 있으면 올리지 않는다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 여러 버전이 밀려 있으면 순서대로 올린다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 닫기의 테이블이 없던 버전 8의 파일은 데이터를 잃지 않고 올라가고, 그 요청을 끝내기로 정하고 닫을 수 있다` |
| S29 | `src/request-ledger/db.test.ts` | `S29: 높은 버전의 파일은 열지 않고 오류를 내며 파일을 바꾸지 않는다` |
| S30 | — | `npm run check`의 결과로 확인한다. 타입 검사, 린트, 모든 테스트를 돌리는 명령이어서 테스트를 따로 두지 않는다 |
| S31 | `src/request-ledger/closure.test.ts` | `S31: 직접 맡긴 말은 닫힘의 확인의 근거로 달 수 없다. 원본 시각이 아무리 늦어도 거부된다` |
| S31 | `src/request-ledger/ending.test.ts` | `S31: 직접 맡긴 말은 철회의 확인이나 사유를 거두는 근거로 달 수 없다` |
| S31 | `src/request-ledger/hold.test.ts` | `S31: 직접 맡긴 말은 보류를 푸는 근거로 달 수 없다` |
| S31 | `src/request-ledger/record.test.ts` | `S31: 직접 맡긴 요청을 등록하면 맡기면서 한 말이 접수 원본으로 조회된다` |
| S31 | `src/request-ledger/record.test.ts` | `S31: 제목 없이 직접 맡긴 요청을 등록하면 거부되고 연결도 남지 않는다` |
| S31 | `src/request-ledger/record.test.ts` | `S31: 직접 맡긴 말의 작성자는 사용자이고 주소가 없다` |
| S31 | `src/request-ledger/record.test.ts` | `S31: 직접 맡긴 말은 접수 원본으로만 연결하고, 이미 있는 요청에 일을 더 맡긴 말도 접수 원본으로 연결한다` |
| S31 | `src/request-ledger/record.test.ts` | `S31: 직접 맡긴 말을 값 변경의 근거로 달면 원본 시각이 아무리 늦어도 거부된다` |
| S31 | `src/request-ledger/reopen.test.ts` | `S31: 직접 맡긴 말은 다시 여는 근거로 달 수 없다. 원본 시각이 아무리 늦어도 거부된다` |
| S31 | `src/request-ledger/task.test.ts` | `S31: 직접 맡긴 말은 작업을 완료로 쓰는 근거로 달 수 없다. 원본 시각이 아무리 늦어도 누가 써도 거부된다` |
| S32 | `src/request-ledger/bundle.test.ts` | `S32: 사용자가 제목을 고친 뒤 다른 요청에서 기록이 옮겨 오면 비서가 근거 없이 제목을 바꿀 수 있다. 떠난 요청은 그렇지 않다` |
| S32 | `src/request-ledger/correction.test.ts` | `S32: 사용자가 제목을 고친 직후에는 비서가 바꿀 수 없고, 그 뒤 기록이 연결되거나 작업이 더해지면 바꿀 수 있다` |
| S32 | `src/request-ledger/correction.test.ts` | `S32: 시계가 멈춰 시각이 같아도 제목을 쓴 뒤의 쓰기면 세고, 제목을 쓰기 전에 더해진 것은 세지 않는다` |
| S32 | `src/request-ledger/correction.test.ts` | `S32: 등록할 때 함께 연결한 접수 원본은 제목과 같은 쓰기이므로 세지 않는다` |
| S32 | `src/request-ledger/correction.test.ts` | `S32: 사용자가 같은 제목을 다시 쓰면 그때를 제목을 마지막으로 쓴 때로 본다` |
| S32 | `src/request-ledger/merge.test.ts` | `S32: 사용자 지정이 걸린 A의 제목이 남은 합치기 뒤에는 옮겨 온 작업만으로 비서가 제목을 바꿀 수 있다. B의 사용자 지정 제목을 가져온 합치기 뒤에는 거부되고, 그 뒤 작업이 더해지면 바꿀 수 있다` |
| S32 | `src/request-ledger/split.test.ts` | `S32: 나누면서 새 요청의 제목을 정했으면 그때 함께 옮겨 온 것으로는 제목을 바꿀 수 없고, 그 뒤에 더해진 것이 있어야 한다` |
| S32 | `src/request-ledger/split.test.ts` | `S32: 사용자가 제목을 고친 뒤 다른 요청에서 작업이 옮겨 오면 비서가 근거 없이 제목을 바꿀 수 있다. 작업이 떠난 요청은 그렇지 않다` |
| S33 | `tests/first-version.test.ts` | `S33: 한 대화에서 맡긴 두 요청을 서로 다른 팀원이 병렬로 처리하고, 승인과 보완을 거쳐 리포트는 닫히고 결제 오류는 회신 뒤에 닫힌다` |
| S33 | `src/request-ledger/relay.test.ts` | `S33, S46: 처음 지시는 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답만 가리킬 수 있고, 새 배정에서 그 답이 조회된다` |
| S33 | `src/request-ledger/relay.test.ts` | `S33: 처음 지시가 가리키는 승인은 허용 항목에 근거로 적은 승인과 같아야 하고, 근거로 적는 승인은 그 작업과 그 팀원을 대상으로 한 승인이며 그 대상 허용 항목 가운데 식별자와 판본이 같은 것이 있어야 한다` |
| S34 | `src/request-ledger/assignment.test.ts` | `S34: 고른 작업만 맡긴 요청의 맡기지 않은 작업, 맡긴 범위 안이라고 밝히지 않고 더한 작업, 요청 전체를 맡길 때 담당이 사용자였던 작업에는 배정을 만들 수 없다` |
| S34 | `src/request-ledger/assignment.test.ts` | `S34: 완료나 취소인 작업, 닫힌 요청의 작업에는 배정을 만들 수 없고, 사용자가 직접 완료한 작업은 되돌리기 전까지 만들 수 없다` |
| S34 | `src/request-ledger/delegation.test.ts` | `S34: 맡긴 범위는 사용자만 정하고 바꾸고 거둔다. 비서가 쓰려 하면 거부된다` |
| S34 | `src/request-ledger/delegation.test.ts` | `S34: 요청 전체를 맡기면 그때 끝나지 않았고 담당이 사용자가 아닌 작업만 맡긴 작업이 된다` |
| S34 | `src/request-ledger/delegation.test.ts` | `S34: 요청 전체를 맡긴 요청에서만 비서가 맡긴 범위 안이라고 밝혀 작업을 더할 수 있고, 담당이 사용자인 작업은 그렇게 더할 수 없다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 배정을 만들면 팀원, 할 일, 기대한 결과, 허용 항목과 근거, 권한 범위, 실행 설정, 작업 폴더, 맡긴 범위와 그 순번, 처음 지시가 조회되고 담당이 그 팀원이 된다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 사용자가 담당을 바로잡아 둔 작업도 그 뒤에 맡기면 근거 없이 배정되고, 맡긴 뒤에 바로잡은 작업은 맡긴 작업에서 빠져 거부된다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 진행 중인 배정이 있는 작업, 보류했거나 멈춰야 함인 작업에는 배정을 만들 수 없고, 선행 작업을 기다리는 작업에는 만들 수 있다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 처음 지시 없이 배정을 만들면 거부되고 배정도 생기지 않는다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 판단할 때 본 맡긴 범위나 그 내용 순번이 지금 것과 다르면 배정도 처음 지시도 생기지 않고, 지금 것을 넘기면 만들어진다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 같은 식별자로 다시 부르면 그사이 맡긴 범위가 바뀌었어도 배정과 처음 지시가 늘지 않고, 다른 작업의 식별자면 거부된다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 다른 작업의 배정이나 진행 중인 배정을 이어받으려 하면 거부된다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 권한 범위는 중첩된 객체까지 키를 정렬한 JSON으로 저장되고, 넘긴 순서가 달라도 같은 범위로 조회된다` |
| S35 | `src/request-ledger/assignment.test.ts` | `S35: 실행 설정이나 권한 범위에 순환하는 값이 오면 거부되고 배정도 처음 지시도 남지 않는다. 같은 하위 객체를 두 곳에서 가리키는 것은 받는다` |
| S35 | `src/request-ledger/delegation.test.ts` | `S35: 사용자가 담당을 바로잡으면 맡긴 작업에서 빠진다. 같은 담당을 다시 적어도 그렇다` |
| S35 | `src/request-ledger/delegation.test.ts` | `S35: 맡기기 전에 바로잡은 담당과 대기 대상, 할 일·진행 중·대기 사이의 상태는 맡긴 뒤 비서가 근거 없이 바꿀 수 있고, 맡긴 뒤에 바로잡은 값은 다시 지켜진다` |
| S35 | `src/request-ledger/delegation.test.ts` | `S35: 맡기기 전인지 뒤인지는 시각이 같아도 쓰기 순번으로 가린다` |
| S35 | `src/request-ledger/delegation.test.ts` | `S35: 완료와 취소의 조건은 맡겨도 그대로다. 사용자가 상태를 바로잡은 작업을 비서가 그 뒤의 근거 없이 취소하거나 완료하면 거부된다` |
| S35 | `src/request-ledger/stop.test.ts` | `S35, S36: 끝내거나 중단한 배정을 이어받는 배정이 만들어지고, 그 배정의 답은 이어받은 배정들의 보고를 가리킬 수 있다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 지시와 보고, 보고 근거는 더하기만 되고 순서대로 조회되며 변경 이력에 남는다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 지시와 보고, 보고 근거의 내용은 변경 이력의 어느 건에도 옮겨 적지 않는다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 같은 id의 보고를 다시 받으면 하나만 남고 처음 받은 시각이며, 배정이나 종류, 내용, 보고 근거가 다르면 거부되고 처음 보고가 남는다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 사용자는 지시도 보고도 남길 수 없고, 배정을 다루는 쓰기는 모두 비서만 쓴다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 지시의 종류에 중단 요청은 없고, 처음 지시는 배정과 함께만 만들며, 정해진 종류는 그대로 조회된다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 답은 그 배정의 보고를 가리켜야 받아들여지고, 관련 없는 배정의 보고나 없는 보고를 가리키면 거부된다. 답이 아닌 지시는 보고를 가리키지 않는다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 지시에 인용한 판본과 보고 근거가 조회되고, 없는 것을 인용하면 거부된다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36: 지시와 보고는 시각이 아니라 쓴 순서대로 조회되고, 마지막 지시와 보고도 쓴 순서로 가린다` |
| S36 | `src/request-ledger/exchange.test.ts` | `S36, S42: 범위에서 빠졌거나 멈추는 사유를 적은 진행 중인 배정에는 지시가 거부되고, 그 배정에 온 보고는 남는다` |
| S36 | `src/request-ledger/stop.test.ts` | `S36, S44: 끝났거나 중단된 배정에 지시는 거부되고, 뒤늦게 온 보고는 남는다` |
| S36 | `src/request-ledger/stop.test.ts` | `S35, S36: 끝내거나 중단한 배정을 이어받는 배정이 만들어지고, 그 배정의 답은 이어받은 배정들의 보고를 가리킬 수 있다` |
| S37 | `src/request-ledger/check.test.ts` | `S17, S37: 보고 근거는 작업의 완료와 약속한 일의 확인에만 달고, 전달·인수·철회의 확인, 보류 풀기, 사유 거두기, 다시 열기, 닫을 때 함께 낸 근거에 달면 누가 써도 거부된다` |
| S37 | `src/request-ledger/check.test.ts` | `S37: 사용자가 작업의 상태를 바로잡은 뒤에는 그 전에 받은 보고의 근거로 완료로 쓸 수 없고, 같은 id로 다시 받아도 그 전에 받은 보고로 보며, 그 뒤에 받은 보고의 근거로는 쓸 수 있다` |
| S37 | `src/request-ledger/check.test.ts` | `S37: 비서가 보고 근거로 완료한 작업은 그 보고를 받은 시각보다 원본 시각이 뒤인 판본으로 되돌릴 수 있다` |
| S37 | `src/request-ledger/check.test.ts` | `S20, S37: 사용자가 다시 연 요청은 다시 연 뒤에 받은 보고의 근거로 닫을 수 있고, 그 전에 받은 보고의 근거만으로는 닫을 수 없다` |
| S37 | `src/request-ledger/check.test.ts` | `S37: 사용자가 뒤집은 완료에 달았던 보고 근거는 받은 시각이 정정보다 뒤로 적혀 있어도 다시 완료하는 새 근거로 세지 않는다` |
| S37 | `src/request-ledger/check.test.ts` | `S37: 뒤집힌 보고 근거와 식별자 철자가 겹치는 다른 종류의 새 판본은 새 근거로 센다. 뒤집힌 보고 근거 자체는 계속 세지 않는다` |
| S37 | `src/request-ledger/check.test.ts` | `S37: 사용자가 철회의 사유를 거둔 뒤 예전 철회 판본에 그 뒤에 받은 보고의 근거를 함께 달아 다시 철회로 정하려 하면 거부된다` |
| S37 | `src/request-ledger/correction.test.ts` | `S37: 사용자가 완료를 되돌린 작업을 비서가 예전 판본으로 다시 완료로 쓰면 거부된다` |
| S37 | `src/request-ledger/correction.test.ts` | `S37: 사용자가 되돌린 완료에 달았던 판본은 원본 시각이 정정보다 뒤로 적혀 있어도 다시 완료하는 근거로 세지 않는다` |
| S37 | `src/request-ledger/correction.test.ts` | `S37: 정정 뒤이지만 사용자가 되돌린 판본과, 되돌린 적 없지만 정정보다 앞선 판본을 함께 내도 완료로 쓸 수 없다` |
| S37 | `src/request-ledger/correction.test.ts` | `S37: 사용자가 되돌린 취소와 사용자가 직접 표시했다 되돌린 완료에 달았던 판본도 세지 않는다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: 확인 내용은 대상, 판정, 부족한 점, 본 근거와 함께 보고와 구분되어 조회되고, 변경 이력에 남는다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: recordCheck의 인자 규칙: 비서만 남기고, 대상은 작업이나 약속한 일 하나이며, 본 근거가 하나는 있어야 한다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: 확인 내용이 본 보고 근거와 보지 않은 보고 근거를 함께 달면 완료로도 약속한 일의 확인으로도 쓸 수 없다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: 확인 내용이 없거나, 가장 나중 판정이 부족이거나, 확인 내용이 본 근거에 들지 않은 보고 근거로는 비서가 작업을 완료로 쓸 수 없다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: 판본 하나를 보고 작업을 부족으로 판정한 뒤 그 판본만 달아 완료로 쓰면 거부되고, 보지 않은 새 판본을 함께 달면 완료로 쓸 수 있다` |
| S38 | `src/request-ledger/check.test.ts` | `S38, S47: 작업의 할 일이 바뀌면 그 전의 판정은 세지 않아 다시 판정하기 전에는 그 보고 근거로 완료로 쓸 수 없다` |
| S38 | `src/request-ledger/check.test.ts` | `S17, S38: 약속한 일의 확인은 약속한 일에 대한 가장 나중 판정이 확인됨이고 그 확인 내용이 본 보고 근거로만 채운다` |
| S38 | `src/request-ledger/check.test.ts` | `S38, S47: 약속한 일을 확인됨으로 판정한 뒤 결과를 알릴 사람을 실제로 더하고 빼도 판정이 계속 세어진다` |
| S38 | `src/request-ledger/check.test.ts` | `S38: 약속한 일을 판본 하나로 부족이라 판정한 뒤 그 판본만으로는 닫을 수 없고, 보지 않은 판본을 함께 내면 닫힌다` |
| S38 | `src/request-ledger/merge.test.ts` | `S38: B의 약속한 일을 확인됨으로 판정한 뒤 B를 A에 합치면 그 확인 내용은 이력으로만 남고, 그 근거로 A를 닫을 수 없다` |
| S39 | `src/request-ledger/display.test.ts` | `S39: 풀리지 않은 질문이나 승인이 있는 열린 요청은 사용자 차례인 작업이 없어도 내 차례이고, 하나만 풀면 남으며 둘 다 풀면 빠진다` |
| S39 | `src/request-ledger/display.test.ts` | `S39: 미확인과 어긋남만 있는 요청은 그것만으로 내 차례가 되지 않는다` |
| S39 | `src/request-ledger/display.test.ts` | `S39: 사용자 차례인 작업이 이미 있으면 질문이 있어도 요청의 차례에 사용자는 한 번만 나오고, 질문을 풀어도 내 차례다` |
| S39 | `src/request-ledger/display.test.ts` | `S39: 작업이 없어 다음 작업 미정인 요청도 풀리지 않은 질문이 있으면 내 차례다` |
| S39 | `src/request-ledger/list.test.ts` | `S12, S39: 목록을 내 차례인 요청만으로 거를 수 있다` |
| S39 | `src/request-ledger/open-item.test.ts` | `S39: 확인할 사항은 비서만 남기고, 요청 조회에 종류, 내용, 선택지와 함께 나온다` |
| S39 | `src/request-ledger/open-item.test.ts` | `S39: 확인할 사항은 네 종류 모두 사용자만 답해 풀고, 이미 푼 것에 다시 답하면 거부된다` |
| S40 | `src/request-ledger/merge.test.ts` | `S40, S47: B를 A에 합치면 B에 준 방향 변경과 다음 작업 판단의 기록은 A에서 조회되지만, B에 준 방향 변경은 A에 원래 있던 배정에 전달할 것이 되지 않는다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40: 방향 변경은 사용자만 주고, 대상, 창구, 시각, 적용 범위, 대상 배정과 함께 요청 조회에 나온다. 변경 이력에 내용을 옮겨 적지 않는다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40: 요청에 준 방향 변경은 그때 진행 중이던 배정마다 전달할 것으로 나오고 배정마다 따로 세며, 작업에 준 것은 다른 작업의 배정에 나오지 않는다. 방향 변경 뒤에 만든 배정에는 나오지 않는다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40, S44: 방향 변경은 이어받은 배정으로 넘어가지 않는다. 전하지 못했다고 표시한 지시가 가리키던 것도 그렇고, 이어받은 배정의 처음 지시가 가리킬 수 있다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40: 요청에 방향 변경을 준 뒤 대상 배정의 작업을 다른 요청으로 옮겨도 그 배정에는 전달할 것으로 남고 전달 지시를 더할 수 있다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40, S44: 출발 배정이 있는 답이 어느 배정에 전달할 것으로 나오는지(출발 배정의 상태, 이어받았는지, 같은 팀원과 범위인지, 이미 전했는지, 전하지 못했다고 표시했는지)` |
| S40 | `src/request-ledger/relay.test.ts` | `S40, S46: 답의 종류와 가리킨 것에 따라 전달할 것인지 정해진다. 대상을 적은 승인에 대한 승인이라는 답은 어디에도 나오지 않는다` |
| S40 | `src/request-ledger/relay.test.ts` | `S40, S47: 전할 답은 사용자가 답한 순서로 나온다. 먼저 물은 질문에 나중에 답하면 나중에 나온다` |
| S40 | `src/request-ledger/split.test.ts` | `S40, S43, S47: 배정과 지시와 보고와 확인 내용과 방향 변경이 있는 작업 하나만 다른 요청으로 옮기거나 나누면, 그것들이 작업을 따라가고 그 변경 이력이 옮겨 간 요청의 조회에 나온다` |
| S41 | `src/request-ledger/list.test.ts` | `S41: 진척은 비서가 쓰고 목록에 나온다` |
| S41 | `src/request-ledger/notice.test.ts` | `S41: 알릴 일의 종류로 확인된 결과를 남기고 조회할 수 있다` |
| S41 | `src/request-ledger/progress.test.ts` | `S41: 진척은 비서가 쓰고 요청 조회에 나오며, 바뀐 내역이 변경 이력에 남는다` |
| S41 | `src/request-ledger/progress.test.ts` | `S41: 사용자가 진척을 쓰려 하면 거부된다` |
| S42 | `src/request-ledger/assignment.test.ts` | `S42: 범위에서 빠지거나, 끝나거나, 보류되거나, 멈춰야 함이거나, 요청이 닫힌 작업의 진행 중인 배정은 지워지지 않고 사유와 함께 조회된다` |
| S42 | `src/request-ledger/assignment.test.ts` | `S42: 멈춰야 함은 끝나지 않은 작업에만 나온다. 완료나 취소한 작업은 끝남만, 되돌린 작업은 다시 멈춰야 함이 나오고, 보류는 따로 함께 나온다` |
| S42 | `src/request-ledger/assignment.test.ts` | `S42: 사유가 여럿이면 모두 나오고, 보류만 풀면 범위 밖이 남아 여전히 이어 갈 수 없다. 고른 작업만 바꾼 쓰기로는 남은 작업의 배정이 바뀌지 않는다` |
| S42 | `src/request-ledger/assignment.test.ts` | `S42: 작업을 다른 요청으로 옮기거나 합친 뒤 떠난 요청에서 물려받은 보류는 그 작업의 배정만 막고, 원래 요청의 보류를 풀어도 남는다` |
| S42 | `src/request-ledger/exchange.test.ts` | `S42: 이어 갈 수 없는 사유가 있는 배정에는 지시를 더할 수 없고 사유가 함께 밝혀지며, 사유가 없어지면 다시 더할 수 있다` |
| S42 | `src/request-ledger/exchange.test.ts` | `S36, S42: 범위에서 빠졌거나 멈추는 사유를 적은 진행 중인 배정에는 지시가 거부되고, 그 배정에 온 보고는 남는다` |
| S42 | `src/request-ledger/relay.test.ts` | `S42: 이어 갈 수 없는 배정과 닫힌 요청의 배정에는 전달할 답이나 방향 변경이 있어도 전달 지시를 더할 수 없고, 닫힌 요청에도 방향 변경은 줄 수 있다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 다른 요청에 합쳐진 요청의 맡긴 범위는 내용을 바꾸거나 거두고 이미 따르는 작업 안에서 고른 작업을 줄일 수 있지만, 전체로 바꾸거나 따르지 않던 작업을 새로 고를 수는 없다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 요청 전체를 맡긴 채 합쳐진 요청의 맡긴 범위는 이미 따르는 작업 안에서 고른 작업만으로 바꿀 수 있다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 맡긴 작업을 다른 요청으로 옮기거나 나누면 맡긴 작업 표시와 진행 중인 배정이 따라가고, 작업이 따르는 맡긴 범위는 원래 것 그대로다. 그 범위를 거두면 어디에 있든 맡긴 작업에서 빠진다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 둘 다 맡기지 않은 요청 사이에서 작업을 옮기면 맡긴 범위가 생기지 않는다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 요청 전체를 맡긴 A에 맡기지 않은 B를 합치면 B에서 온 작업은 맡긴 작업이 아니어서 배정을 만들 수 없다` |
| S43 | `src/request-ledger/delegation.test.ts` | `S43: 맡긴 B를 A에 합친 뒤 A를 조회하면 B의 맡긴 범위가 식별자와 함께 나오고, 그 식별자로 거두면 B에서 온 맡긴 작업만 빠진다` |
| S43 | `src/request-ledger/split.test.ts` | `S40, S43, S47: 배정과 지시와 보고와 확인 내용과 방향 변경이 있는 작업 하나만 다른 요청으로 옮기거나 나누면, 그것들이 작업을 따라가고 그 변경 이력이 옮겨 간 요청의 조회에 나온다` |
| S44 | `src/request-ledger/relay.test.ts` | `S40, S44: 방향 변경은 이어받은 배정으로 넘어가지 않는다. 전하지 못했다고 표시한 지시가 가리키던 것도 그렇고, 이어받은 배정의 처음 지시가 가리킬 수 있다` |
| S44 | `src/request-ledger/relay.test.ts` | `S40, S44: 출발 배정이 있는 답이 어느 배정에 전달할 것으로 나오는지(출발 배정의 상태, 이어받았는지, 같은 팀원과 범위인지, 이미 전했는지, 전하지 못했다고 표시했는지)` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 멈추는 사유는 종류, 사유들, 덧붙인 글, 다음 배정에 더할 허용 항목과 함께 적히고, 적은 뒤에도 배정은 진행 중이며 지시를 더할 수 없다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 멈추는 사유를 다시 적으면 바꾸지 않고 처음 적힌 것이 돌아온다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 정해진 값이 아닌 사유, 빈 사유, 정해진 값이 아닌 종류, 근거가 없는 허용 항목은 거부된다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 멈추는 사유가 없거나 적힌 종류와 다른 끝내기·중단은 거부되고, 이미 끝났거나 중단된 배정은 다시 바꿀 수 없다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 끝내거나 중단하면 상태와 그 시각이 조회되고, 그사이 작업의 상태가 바뀌어도 적힌 종류대로 받아들여진다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 끝내거나 중단하면서 적은 전하지 못한 지시가 그렇게 조회되고, 다른 배정의 지시나 없는 지시를 적으면 거부된다` |
| S44 | `src/request-ledger/stop.test.ts` | `S36, S44: 끝났거나 중단된 배정에 지시는 거부되고, 뒤늦게 온 보고는 남는다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 보류와 범위 밖이 함께인 배정의 이어 갈 수 없는 사유 둘을 모두 멈추는 사유로 적고 중단할 수 있다` |
| S44 | `src/request-ledger/stop.test.ts` | `S44: 이미 중단한 배정에 stopAssignment를 다시 부르면 거부되고 전하지 못한 지시의 표시는 그대로다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 같은 원인으로 addInstruction을 두 번 부르면 지시는 하나이고, 두 번째는 내용이 달라도 있던 것이 새로 만든 것이 아니라는 표시와 함께 돌아온다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 지시를 남긴 배정을 끝낸 뒤에도 중단한 뒤에도 같은 원인으로 다시 부르면 있던 지시가 새로 만든 것이 아니라는 표시와 함께 돌아온다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 원인을 적지 않은 recordPlan은 같은 기준과 답, 빈 결과로 다시 불러도 부를 때마다 새 기록을 만든다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 원인을 적지 않은 쓰기는 부를 때마다 새로 만든다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 한 원인으로 남긴 묶음은 어느 함수로 다시 불러도 새로 만들지 않고 그 묶음이 돌아온다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 확인할 사항과 알릴 일을 한 쓰기로 남기고, 같은 원인으로 다시 부르면 둘 다 늘지 않으며, 알릴 일이 어긋나면 확인할 사항도 남지 않는다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 같은 원인의 묶음이 있으면 네 함수 모두 쓰는 주체와 원인만 확인하고 다른 항목은 모양도 보지 않는다. 그 묶음을 거둔 뒤 같은 입력으로 다시 부르면 거부된다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 묶음의 확인할 사항을 모두 거둔 뒤 같은 원인으로 다시 부르면 새로 만들어지고 거둔 것은 이력으로 남는다. 사용자가 답해 풀린 것이면 새로 만들지 않는다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 원인을 적을 수 있는 쓰기와 적는 주체` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 확인할 사항과 알릴 일의 내용과 선택지는 단독으로 남기든 다른 쓰기와 함께 남기든 변경 이력의 어느 건에도 옮겨 적지 않고, 원래 줄에서 조회된다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 작업을 완료로 쓰면서 알릴 일을 함께 남기면 한 쓰기로 저장되고, 완료가 거부되거나 알릴 일만 어긋나도 둘 다 남지 않는다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 보류를 풀면서 알릴 일을 함께 남기면 한 쓰기로 저장되고, 풀기가 거부되거나 알릴 일만 어긋나도 둘 다 남지 않는다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 완료나 보류 풀기와 함께 남기는 알릴 일은 같은 요청의 다른 작업을 대상으로 적을 수 있고, 다른 요청의 작업이나 없는 작업이면 둘 다 남지 않는다` |
| S45 | `src/request-ledger/cause.test.ts` | `S45: 원인으로 남긴 전달 지시를 같은 원인으로 다시 부르면 이미 전달했어도 거부하지 않고 있던 지시가 돌아온다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 대상 팀원과 허용 항목을 적은 승인은 작업에 달고 가리킨 보고의 배정의 팀원과 같아야 하며, 둘 가운데 하나만 적거나 허용 항목을 비우면 거부된다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 대상을 적은 승인의 답은 승인이나 거절로만 받고, 글 없이 거절해도 요청 조회와 그 답을 근거로 단 변경 이력에 거절로 나온다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 대상을 적은 승인에 글 없이 승인하거나 거절하고 그 답을 근거로 쓰기를 하면, 요청 조회와 changesSince의 근거에 넘긴 답이 그대로 나온다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 질문에는 허용 항목 없이 팀원만, 또는 팀원과 허용 항목을 적을 수 있고 그대로 조회된다. 배정과 확인 내용을 가리킬 수 있다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 비서는 자기 모듈이 남긴 풀리지 않은 질문과 승인만 사유를 적어 거둘 수 있다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 거둔 것은 차례와 목록의 풀리지 않은 확인할 사항에서 빠지고, 답하거나 근거나 판단에 넘긴 답으로 쓸 수 없으며, 거둔 시각과 사유와 함께 조회된다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 풀리지 않은 것, 답한 것, 거둔 것이 하나씩 있는 요청에서 풀리지 않은 것만 차례와 목록에 센다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 거둔 확인할 사항이 달린 작업을 다른 요청으로 옮기면 함께 간다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 스키마 버전 15의 파일을 올리면 있던 확인할 사항의 남긴 모듈과 남긴 순번, 답한 순번이 변경 이력에서 채워진다` |
| S46 | `src/request-ledger/open-item-target.test.ts` | `S46: 거둔 확인할 사항을 가리키는 알릴 일은 전하지 않은 것과 보지 않은 것의 조회에 나오지 않고, 이미 본 것의 조회와 상태를 가리지 않은 조회에는 나온다` |
| S46 | `src/request-ledger/plan.test.ts` | `S46, S47: 풀리지 않았거나, 거둔 것이거나, 다른 요청의 확인할 사항을 넘긴 답으로 적으면 거부된다` |
| S46 | `src/request-ledger/relay.test.ts` | `S40, S46: 답의 종류와 가리킨 것에 따라 전달할 것인지 정해진다. 대상을 적은 승인에 대한 승인이라는 답은 어디에도 나오지 않는다` |
| S46 | `src/request-ledger/relay.test.ts` | `S33, S46: 처음 지시는 그 작업과 그 팀원을 대상으로 한 승인에 대한 승인이라는 답만 가리킬 수 있고, 새 배정에서 그 답이 조회된다` |
| S47 | `src/request-ledger/check.test.ts` | `S47: 작업에 대한 확인 내용에는 그 작업의 끝났거나 중단된 배정에 온 결과 보고도 대상으로 적을 수 있고, 다른 작업의 보고나 진행 보고, 약속한 일에 대한 확인 내용에 적으면 거부된다` |
| S47 | `src/request-ledger/check.test.ts` | `S47: 끝났거나 중단된 배정에 뒤늦게 온 결과 보고는 대상으로 적을 수 있고, 질문이나 진행 보고는 배정이 어떤 상태든 적을 수 없다` |
| S47 | `src/request-ledger/check.test.ts` | `S38, S47: 작업의 할 일이 바뀌면 그 전의 판정은 세지 않아 다시 판정하기 전에는 그 보고 근거로 완료로 쓸 수 없다` |
| S47 | `src/request-ledger/check.test.ts` | `S38, S47: 약속한 일을 확인됨으로 판정한 뒤 결과를 알릴 사람을 실제로 더하고 빼도 판정이 계속 세어진다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 맡긴 범위의 내용을 바꾸면 내용이 바뀐 순번이 바뀌고, 고른 작업이나 전체인지만 바꾸면 그대로다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 거둔 맡긴 범위는 거뒀다는 표시와 함께 조회되고, 그 범위를 따르던 작업은 어느 요청에 있든 빠진다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 요청 조회에 작업, 맡긴 범위, 약속한 결과가 바뀐 순번과 작업이 마지막으로 끝난 순번이 나오고, 완료를 되돌려도 남는다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 작업이 실제로 옮겨 간 옮기기·합치기·나누기에서만 두 요청의 작업이 바뀐 순번이 바뀌고, 기록 연결만 나누면 원래 요청은 그대로다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 스키마 버전 10의 파일을 올리면 순번들이 변경 이력에서 복원되고, 올린 뒤의 쓰기도 같은 뜻의 값을 쓴다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 합쳐 들어온 요청의 맡긴 범위를 바꾸거나 거두면 그 범위를 따르는 작업이 있는 요청과 그 범위의 요청만 맡긴 범위가 바뀐 순번이 바뀐다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 합쳐진 요청의 범위를 따르던 작업을 나눈 요청의 범위가 가져오면 원래 범위의 요청과 가져온 요청만 맡긴 범위가 바뀐 순번이 바뀌고, 합치기로만 닿는 요청은 그대로다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 약속한 결과가 바뀐 순번은 해 주기로 한 일이나 결과를 알릴 사람의 주체가 달라진 쓰기에서만 바뀌고, 이름 표기나 순서만 다른 쓰기로는 그대로다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 스키마 버전 10의 파일에서 작업을 끝낸 뒤 기록만 연결한 요청, 합쳐 들어간 요청, 약속한 결과의 순번을 그때 적어 둔 쓰기 순번으로 복원한다. 이름 표기나 순서만 바꾼 쓰기는 세지 않고, 종류만 바꾼 주체나 식별자 없는 주체의 이름 바꿈은 센다` |
| S47 | `src/request-ledger/delegation.test.ts` | `S47: 합치면 합쳐 들어간 요청과 합친 요청 모두 작업이 바뀐 순번이 그 합치기의 순번이 된다` |
| S47 | `src/request-ledger/merge.test.ts` | `S40, S47: B를 A에 합치면 B에 준 방향 변경과 다음 작업 판단의 기록은 A에서 조회되지만, B에 준 방향 변경은 A에 원래 있던 배정에 전달할 것이 되지 않는다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 다음 작업 판단의 기록을 작업 둘과 질문 하나와 그 알릴 일과 함께 남기면 한 쓰기로 저장되고, 기준과 넘긴 답들과 결과가 요청 조회에 나온다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 아무것도 더하지 않는 기록도 남는다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 더할 작업, 질문, 알릴 일 가운데 하나라도 규칙에 어긋나면 전체가 거부되어 작업도 질문도 기록도 남지 않는다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 같은 원인으로 다시 부르면 작업과 질문과 기록이 늘지 않고, 그 질문을 거둔 뒤에도, 요청이 닫힌 뒤에도 있던 묶음이 돌아온다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 넘긴 기준이 지금의 기준 순번과 다르면 거부되어 아무것도 남지 않는다. 요청 전체를 맡긴 채 맡긴 범위의 내용만 바꾼 뒤 예전 기준으로 부르면 거부된다` |
| S47 | `src/request-ledger/plan.test.ts` | `S46, S47: 풀리지 않았거나, 거둔 것이거나, 다른 요청의 확인할 사항을 넘긴 답으로 적으면 거부된다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 닫힌 요청, 끝내기로 정한 요청, 요청 전체를 보류한 요청, 합쳐진 요청에는 남길 수 없고 사용자가 쓰려 해도 거부된다. 작업 하나만 보류한 요청에는 남길 수 있다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 기준 순번은 작업을 더하거나 끝내거나, 맡긴 범위나 약속한 결과가 바뀌거나, 약속한 일을 새로 판정하면 그 쓰기의 순번이 된다. 작업에 대한 판정이나 질문으로는 바뀌지 않는다` |
| S47 | `src/request-ledger/plan.test.ts` | `S47: 기준 순번은 그 요청의 약속한 일에 대한 확인 내용만 센다. 다른 요청에 뒤에 남긴 판정이나, 합쳐 온 요청의 판정으로는 바뀌지 않고 그 기준으로 남길 수 있다` |
| S47 | `src/request-ledger/relay.test.ts` | `S47: 이어받을 배정과 팀원과 범위를 주고 물으면 그 이어받은 관계의 답마다 전할 수 있는지와 이미 전했는지가 따로 나온다` |
| S47 | `src/request-ledger/relay.test.ts` | `S40, S47: 전할 답은 사용자가 답한 순서로 나온다. 먼저 물은 질문에 나중에 답하면 나중에 나온다` |
| S47 | `src/request-ledger/split.test.ts` | `S40, S43, S47: 배정과 지시와 보고와 확인 내용과 방향 변경이 있는 작업 하나만 다른 요청으로 옮기거나 나누면, 그것들이 작업을 따라가고 그 변경 이력이 옮겨 간 요청의 조회에 나온다` |

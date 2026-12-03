// agent-runtime의 공개 계약. 다른 모듈은 이 파일만 import한다.
// 스펙의 계약 가운데 stop은 뒤의 작업에서 더한다. 지금은 런타임을 여는 openRuntime, Paseo 구동기 paseoDriver, 테스트에 쓰는
// 가짜 구동기 fakeDriver, 오류, 범위의 정규 형태, 타입이 있다. 가짜 구동기는 테스트만 쓴다.
// 한 프로세스 안에서 한 홈은 런타임 객체 하나가 맡는다. 열려 있는 홈을 다시 열면 invalid_argument이고, close를 부른 뒤에는
// 다시 열 수 있다(새 객체의 호출은 앞 객체가 다 닫힌 뒤에 돈다).
export type {
  DeliverInput,
  Driver,
  DriverHooks,
  DriverPermissionRequest,
  DriverState,
  LaunchInput,
  LaunchResult,
  PermissionDecision,
  PermissionRequest,
  SupportedExecution,
  SupportRow,
} from "./driver.ts";
export { RuntimeError, type RuntimeErrorCode } from "./errors.ts";
export {
  type FakeCall,
  type FakeConnection,
  type FakeDelivery,
  type FakeDriver,
  type FakeDriverOptions,
  type FakePermissionAnswer,
  type FakeReportAnswer,
  type FakeSessionView,
  type FakeStopBehavior,
  fakeDriver,
} from "./fake-driver.ts";
export { type PaseoDriverOptions, paseoDriver } from "./paseo-driver.ts";
export {
  type CheckResult,
  type Clock,
  type Collected,
  type NewId,
  openRuntime,
  type Runtime,
  type RuntimeOptions,
  type SendInput,
  type SendResult,
  type Session,
  type SessionStatus,
  type StartInput,
  type Timer,
  type Waits,
} from "./runtime.ts";
export { type FilledConnection, normalizeScope } from "./scope.ts";
export type {
  Artifact,
  ConnectionValue,
  EnvRef,
  Execution,
  Instruction,
  Report,
  ReportKind,
  Scope,
  ScopeCommands,
  ScopeNetwork,
  ScopeTool,
  Signal,
  SignalKind,
  Teammate,
  ToolConnection,
} from "./types.ts";
// 시험용 진입점. 다른 모듈의 확인 명령만 시험 전용 데몬을 띄우는 데 쓴다. `npm test`의 테스트와 제품 코드는 부르지 않는다.
export {
  openTestDaemon,
  type TestDaemon,
  type TestDaemonAgent,
} from "./verify/test-daemon.ts";

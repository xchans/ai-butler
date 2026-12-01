// agent-runtime의 공개 계약. 다른 모듈은 이 파일만 import한다.
// 스펙의 계약 가운데 openRuntime, paseoDriver, fakeDriver는 뒤의 작업에서 더한다. 지금은 오류, 범위의 정규 형태, 타입이 있다.
export { RuntimeError, type RuntimeErrorCode } from "./errors.ts";
export { normalizeScope } from "./scope.ts";
export type {
  Artifact,
  ConnectionValue,
  EnvRef,
  Execution,
  Report,
  ReportKind,
  Scope,
  ScopeCommands,
  ScopeNetwork,
  ScopeTool,
  Signal,
  SignalKind,
  ToolConnection,
} from "./types.ts";

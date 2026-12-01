export type { AttachedDevice, AndroidUser, DeviceProps, PackageFacts } from './adb/client.ts';
export {
  AdbClient,
  AdbError,
  CRITICAL_SHARED_USERS,
  FIRST_APP_UID,
  parseDevices,
  parseDumpsysPackages,
  parseInstallExistingResult,
  parsePackageList,
  parsePackageUids,
  parseUninstallResult,
  parseUsers,
} from './adb/client.ts';
export type { ExecResult, Transport, ProcessTransportOptions, MockResponse } from './adb/transport.ts';
export {
  AdbMissingError,
  AdbTimeoutError,
  DEFAULT_TIMEOUT_MS,
  MockTransport,
  ProcessTransport,
} from './adb/transport.ts';
export type { PlatformToolsArchive, ProvisionOptions, ProvisionProgress } from './adb/provision.ts';
export {
  existingAdb,
  PLATFORM_TOOLS,
  PLATFORM_TOOLS_VERSION,
  ProvisionError,
  provisionAdb,
} from './adb/provision.ts';
export type { LookupContext } from './adb/locate.ts';
export { AdbNotFoundError, candidatePaths, currentContext, resolveAdbPath } from './adb/locate.ts';
export type { Inventory, OemSlug } from './device/inventory.ts';
export { buildInventory, detectOem } from './device/inventory.ts';
export type { Refusal, Restorability, Verdict, Warning, JudgeOptions } from './guard/index.ts';
export { judge, judgeAll, tierRank } from './guard/index.ts';
// Re-exported so consumers need only depend on the engine.
export type { Catalog, CatalogEntry, Category, Tier } from '@cleanyourphone/catalog';
export type { HealthResult, CheckOptions } from './health/index.ts';
export { checkHealth, SENTINELS } from './health/index.ts';
export type { Level, LogRecord, Sink, LoggerOptions } from './log/index.ts';
export { Logger, jsonLinesSink, memorySink } from './log/index.ts';
export type { Plan, PlanGroup, PlanItem, BuildPlanOptions } from './plan/index.ts';
export { buildPlan, defaultSelection } from './plan/index.ts';
export type { RestoreOptions, RestoreOutcome } from './restore/index.ts';
export { restorePackages } from './restore/index.ts';
export type { Snapshot } from './snapshot/index.ts';
export {
  buildSnapshot,
  diffAgainst,
  listSnapshots,
  readSnapshot,
  snapshotPath,
  writeSnapshot,
} from './snapshot/index.ts';
export type { JournalEvent, RunState, RunStatus } from './execute/journal.ts';
export { Journal, findUnfinishedRuns, journalPath, readJournal, replay } from './execute/journal.ts';
export type { Report, ReportInput } from './report/index.ts';
export { buildReport, issueUrl } from './report/index.ts';
export type { Progress, RunOptions, RunResult } from './execute/index.ts';
export { run } from './execute/index.ts';

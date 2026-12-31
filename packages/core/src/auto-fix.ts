/**
 * What the integration does about ContextQA's auto-fix, which repairs a failed test case and re-runs it after the
 * run has ended (CON-7376). `report` waits, within the timeout, for auto-fix to finish after a failed run and shows
 * which test cases it fixed; the job still passes or fails on the run's own result. `gate` also passes or fails
 * the job on the result after auto-fix. `off` reports the run as it ended, as before.
 */
export type AutoFix = 'off' | 'report' | 'gate';

export const AUTO_FIX_VALUES: readonly AutoFix[] = ['off', 'report', 'gate'];

export const DEFAULT_AUTO_FIX: AutoFix = 'report';

/** `autoFix.status` while auto-fix can still change the run. */
export const AUTO_FIX_RUNNING = 'RUNNING';

/** `autoFix.status` when auto-fix is off for the organization, or root cause analysis was off for the run. */
export const AUTO_FIX_OFF = 'OFF';

/** The phases after which auto-fix changes nothing more for a test case. */
export const FINAL_AUTO_FIX_PHASES: ReadonlySet<string> = new Set(['DONE', 'NOT_FIXABLE', 'ATTEMPTS_EXHAUSTED']);

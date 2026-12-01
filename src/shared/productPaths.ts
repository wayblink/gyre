/**
 * Where product files live.
 *
 * The file centre answers three different questions, and they used to be mixed in the same namespace:
 *
 *   input/    files a person handed us. Nothing in the system creates them, and nothing may delete
 *             them automatically — they are the only irreplaceable data in the library.
 *   ledger/   state the workflows derive month over month (the inherited bases). Writable only by the
 *             merge workflows, never deleted with a run: a missing snapshot silently restarts the chain
 *             from zero, which looks like "the history disappeared".
 *   output/   regenerable artefacts for people to read: the monthly summary, page workbooks, exports.
 *             These are the files a monthly run may clean up.
 *
 * There is deliberately no fourth "archive" root: retired outputs and superseded copies are deleted by
 * the one-time migration instead of being parked somewhere the code would have to special-case.
 *
 * The names are kebab-case so a domain reads the same everywhere (`output/sold-shares`,
 * `ledger/sold-shares`); file names keep whatever the workflow produced, month suffix included.
 */

/** Top-level folders. Anything outside these is legacy and migrated by `tools/migrateProductPaths`. */
export const PRODUCT_ROOTS = {
  input: 'input',
  ledger: 'ledger',
  output: 'output',
} as const;

/** The inherited-base domains. One folder per chain so a chain's whole history reads in one place. */
export const LEDGER_DOMAINS = {
  controlBook: 'control-book',
  futuExercises: 'futu-exercises',
  cancelRestore: 'cancel-restore',
  seriesB: 'series-b',
  soldShares: 'sold-shares',
  grantRecord: 'grant-record',
  exerciseRecord: 'exercise-record',
} as const;

export type LedgerDomain = (typeof LEDGER_DOMAINS)[keyof typeof LEDGER_DOMAINS];

/** Uploads that cannot be placed in a month folder land here instead of polluting `input/` itself. */
export const UNFILED_INPUT_FOLDER = 'input/_unsorted';

/** `ledger/<domain>` — the folder a chain writes and reads. */
export function ledgerFolder(domain: LedgerDomain): string {
  return `${PRODUCT_ROOTS.ledger}/${domain}`;
}

/** `input/<yyyy-MM>` — the single convention for a month's uploaded exports. */
export function monthInputFolder(month: string): string {
  return `${PRODUCT_ROOTS.input}/${month}`;
}

/** True for paths a monthly run may delete when its history is removed (see monthlyRun/store.ts). */
export function isOutputPath(logicalPath: string): boolean {
  return logicalPath === PRODUCT_ROOTS.output || logicalPath.startsWith(`${PRODUCT_ROOTS.output}/`);
}

/** True for inherited snapshots, which are never deleted with a run. */
export function isLedgerPath(logicalPath: string): boolean {
  return logicalPath === PRODUCT_ROOTS.ledger || logicalPath.startsWith(`${PRODUCT_ROOTS.ledger}/`);
}

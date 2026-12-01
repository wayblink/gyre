import { LEDGER_DOMAINS, type LedgerDomain } from './productPaths.js';

/**
 * Monthly input sources that bind an inherited snapshot, and the ledger domain that owns it.
 *
 * This is the single mapping used by the picker, upload target and server inheritance lookup. Keeping
 * three copies of this table is how Series B / sold-shares / grants / exercises ended up pointing at
 * `input/<month>/` while the server correctly read `ledger/<domain>/`.
 */
export const MONTHLY_INHERITED_BASE_FOLDERS = {
  base_control_book: LEDGER_DOMAINS.controlBook,
  base_futu_exercises: LEDGER_DOMAINS.futuExercises,
  base_cancel_restore_report: LEDGER_DOMAINS.cancelRestore,
  base_series_b: LEDGER_DOMAINS.seriesB,
  sold_shares_base: LEDGER_DOMAINS.soldShares,
  grant_record_futu_base: LEDGER_DOMAINS.grantRecord,
  grant_record_shareworks_base: LEDGER_DOMAINS.grantRecord,
  exercise_record_futu_base: LEDGER_DOMAINS.exerciseRecord,
  exercise_record_shareworks_base: LEDGER_DOMAINS.exerciseRecord,
} as const satisfies Record<string, LedgerDomain>;

export type MonthlyInheritedBaseSource = keyof typeof MONTHLY_INHERITED_BASE_FOLDERS;

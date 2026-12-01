/** Paths a product file moves to, expressed as data so the CLI and its test share one definition. */
export type ProductPathAction = 'move' | 'delete';

export type ProductPathRule = { from: string; to?: string; action: ProductPathAction; reason: string };

/**
 * What happens to a row that sits outside the three roots.
 *
 * Ordered: the first matching `from` wins, so the more specific folders come before the generic ones
 * (`input/cancel_restore/` before the loose-file rule, `2026-09-repro/` before any domain name).
 *
 * Practice folders are *deleted*: they are not live data, and parking them in an "archive" root would
 * leave the code with a fourth location that no workflow ever reads. Anything a workflow artifact
 * points at is live and is never deleted — the record pages read their month's artifact by file id, so
 * a "retired" folder that still has artifacts is not retired at all.
 */
export const PRODUCT_PATH_RULES: ProductPathRule[] = [
  // Practice/reproduction folder: never part of a chain, kept only for a past investigation.
  { from: '2026-09-repro/', action: 'delete', reason: 'reproduction folder' },

  // `output/<page>/` is NOT retired, even though the record pages now read the merged base under
  // ledger/: the ESOP syncs persist their per-page output there and every historical monthly run left
  // an artifact pointing at one. Deleting them blanked the grant / exercise / sold-shares / cancel
  // record pages for those months (97 + 51 + 26 + 39 artifacts on the real library), so these folders
  // stay exactly where they are — they are already inside a root.

  // Inherited bases: one folder per chain, kebab-case, under ledger/.
  { from: 'control_book/', to: 'ledger/control-book/', action: 'move', reason: 'inherited base chain' },
  { from: 'futu_exercises/', to: 'ledger/futu-exercises/', action: 'move', reason: 'inherited base chain' },
  { from: 'cancel_restore/', to: 'ledger/cancel-restore/', action: 'move', reason: 'inherited base chain' },
  { from: 'series_b/', to: 'ledger/series-b/', action: 'move', reason: 'inherited base chain' },
  { from: 'sold_shares/', to: 'ledger/sold-shares/', action: 'move', reason: 'inherited base chain' },
  { from: 'grant_record/', to: 'ledger/grant-record/', action: 'move', reason: 'inherited base chain' },
  { from: 'exercise_record/', to: 'ledger/exercise-record/', action: 'move', reason: 'inherited base chain' },

  // Mis-filed uploads sitting inside input/: those folders are not month folders, so the picker never
  // looked there. Park them under input/_unsorted/ instead of guessing a month.
  { from: 'input/transfer-plan/', to: 'input/_unsorted/transfer-plan/', action: 'move', reason: 'mis-filed upload' },
  { from: 'input/cancel_restore/', to: 'input/_unsorted/cancel_restore/', action: 'move', reason: 'mis-filed upload' },
  { from: 'input/futu_exercises/', to: 'input/_unsorted/futu_exercises/', action: 'move', reason: 'mis-filed upload' },
  { from: 'input/series-b/', to: 'input/_unsorted/series-b/', action: 'move', reason: 'mis-filed upload' },
];

/** `2026-08/<file>` — the bare month folder an older upload path used. */
const BARE_MONTH_FOLDER = /^(\d{4}-\d{2})\//;
/** `input/<file>` with no folder in between: the loose uploads that never got a month. */
const LOOSE_INPUT_FILE = /^input\/([^/]+)$/;

/** What the migration should do with `logicalPath`, or null when it already sits on the layout. */
export function productPathTarget(
  logicalPath: string,
): { action: ProductPathAction; target: string | null; reason: string } | null {
  // A base accidentally uploaded under input/<domain>/ is still chain state. Only base filenames
  // qualify; ordinary raw exports in the same folder remain unsorted uploads.
  const misFiledBase =
    /^input\/(control_book|futu_exercises|cancel_restore|series_b|series-b|sold_shares|grant_record|exercise_record)\/([^/]+_Base_[^/]+\.xlsx)$/.exec(
      logicalPath,
    );
  if (misFiledBase) {
    const domains: Record<string, string> = {
      control_book: 'control-book',
      futu_exercises: 'futu-exercises',
      cancel_restore: 'cancel-restore',
      series_b: 'series-b',
      'series-b': 'series-b',
      sold_shares: 'sold-shares',
      grant_record: 'grant-record',
      exercise_record: 'exercise-record',
    };
    return {
      action: 'move',
      target: `ledger/${domains[misFiledBase[1]]}/${misFiledBase[2]}`,
      reason: 'mis-filed inherited base',
    };
  }
  for (const rule of PRODUCT_PATH_RULES) {
    if (!logicalPath.startsWith(rule.from) || logicalPath.length <= rule.from.length) continue;
    if (rule.action === 'delete') return { action: 'delete', target: null, reason: rule.reason };
    return { action: 'move', target: `${rule.to}${logicalPath.slice(rule.from.length)}`, reason: rule.reason };
  }
  const month = BARE_MONTH_FOLDER.exec(logicalPath)?.[1];
  if (month) return { action: 'move', target: `input/${logicalPath}`, reason: 'bare month folder' };
  const loose = LOOSE_INPUT_FILE.exec(logicalPath)?.[1];
  if (loose) return { action: 'move', target: `input/_unsorted/${loose}`, reason: 'loose upload' };
  return null;
}

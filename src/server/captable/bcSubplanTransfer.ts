import { workflowDateKey, workflowMonthKey } from '../workflow/operators/sqlUtils.js';

/**
 * One matched Omnibus transfer row, as the Capitalization Summary's "2025 BC Subplan shares
 * transferred to Futu" line is built from the EQ Control Book.
 */
export type BcSubplanTransferRow = {
  asOfDate: string | null;
  processDate: string | null;
  transType: string;
  sharesIssued: number;
  issuedOutstanding: number;
  comment: string;
};

export type BcSubplanTransferResult = {
  total: number;
  rows: BcSubplanTransferRow[];
  /** Groups where the same transfer appeared twice (base and increment exports); only one row counts. */
  duplicateGroupCount: number;
};

/**
 * Comment pattern the monthly workflow uses (`Comment like 'Omnibus Inc%Pl%' or 'Ominibus Inc%Pl%'`).
 * `Ominibus` is the misspelling Equiniti's export actually contains on some rows.
 */
const BC_SUBPLAN_COMMENT_PATTERN = /omnibus inc.*pl|ominibus inc.*pl/i;

function toNumber(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

/**
 * Reproduce the monthly workflow's BC Subplan transfer口径 against one EQ Control Book export:
 * match the Comment column, truncate by As of Date to the month being looked at, de-duplicate by the
 * economic fingerprint (calendar As of Date + Process Date + Shares Issued + Issued & Outstanding)
 * so one transfer exported in both base and increment form counts once, then sum Shares Issued.
 *
 * The fingerprint deliberately keeps Issued & Outstanding: two genuinely different transfers of the
 * same share count land on different running balances and must both count.
 */
export function collectBcSubplanTransfer(
  rows: ReadonlyArray<Record<string, unknown>>,
  month: string,
): BcSubplanTransferResult {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const comment = String(row['Comment'] ?? '');
    if (!BC_SUBPLAN_COMMENT_PATTERN.test(comment)) continue;
    const asOfMonth = workflowMonthKey(row['As of Date']);
    if (asOfMonth && asOfMonth > month) continue;
    const key = [
      workflowDateKey(row['As of Date']) ?? '',
      workflowDateKey(row['Process Date']) ?? '',
      toNumber(row['Shares Issued']),
      toNumber(row['Issued & Outstanding']),
    ].join('|');
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let duplicateGroupCount = 0;
  const matched: BcSubplanTransferRow[] = [];
  for (const group of groups.values()) {
    if (group.length > 1) duplicateGroupCount += 1;
    const row = group[0];
    matched.push({
      asOfDate: workflowDateKey(row['As of Date']),
      processDate: workflowDateKey(row['Process Date']),
      transType: String(row['Trans. Type'] ?? '').trim(),
      sharesIssued: toNumber(row['Shares Issued']),
      issuedOutstanding: toNumber(row['Issued & Outstanding']),
      comment: String(row['Comment'] ?? '').trim(),
    });
  }

  matched.sort(
    (left, right) =>
      String(left.asOfDate ?? '').localeCompare(String(right.asOfDate ?? '')) ||
      String(left.processDate ?? '').localeCompare(String(right.processDate ?? '')),
  );

  return {
    total: matched.reduce((sum, row) => sum + row.sharesIssued, 0),
    rows: matched,
    duplicateGroupCount,
  };
}

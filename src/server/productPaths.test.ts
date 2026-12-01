import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  LEDGER_DOMAINS,
  PRODUCT_ROOTS,
  isLedgerPath,
  isOutputPath,
  ledgerFolder,
  monthInputFolder,
} from '../shared/productPaths.js';
import { productPathTarget } from './productPathMigration.js';

/**
 * The library answers three different questions and used to mix them in one namespace. These tests pin
 * the layout itself and the one-time mapping that got the existing rows onto it, because a wrong root
 * is not a cosmetic mistake: a base registered under `input/…` is never found again, so the inheritance
 * chain silently restarts from zero and the history looks deleted.
 */

test('the layout has exactly three roots', () => {
  assert.deepEqual(Object.values(PRODUCT_ROOTS).sort(), ['input', 'ledger', 'output']);
  assert.equal(monthInputFolder('2026-08'), 'input/2026-08');
  assert.equal(ledgerFolder(LEDGER_DOMAINS.soldShares), 'ledger/sold-shares');
  // The deletion boundary a monthly run relies on: only output/ may be cleaned up with a run.
  assert.equal(isOutputPath('output/captable/2026-08-Plan.xlsx'), true);
  assert.equal(isOutputPath('ledger/control-book/EQ_Control_Book_Base_2026_08.xlsx'), false);
  assert.equal(isLedgerPath('ledger/sold-shares/Futu_Sold_Shares_Base_2026_08.xlsx'), true);
  assert.equal(isLedgerPath('output/captable/x.xlsx'), false);
});

test('every mapped path lands on a root the code reads, or is deleted', () => {
  const cases: Array<[string, string | null]> = [
    ['control_book/EQ_Control_Book_Base_2026_08.xlsx', 'ledger/control-book/EQ_Control_Book_Base_2026_08.xlsx'],
    ['futu_exercises/Futu_Exercises_Base_2026_08.xlsx', 'ledger/futu-exercises/Futu_Exercises_Base_2026_08.xlsx'],
    [
      'cancel_restore/Gyre_Therapeutics_Cancel_Restore_Base_2026_08.xlsx',
      'ledger/cancel-restore/Gyre_Therapeutics_Cancel_Restore_Base_2026_08.xlsx',
    ],
    ['series_b/SeriesB_Control_Book_Base_2026_08.xlsx', 'ledger/series-b/SeriesB_Control_Book_Base_2026_08.xlsx'],
    ['sold_shares/Futu_Sold_Shares_Base_2026_08.xlsx', 'ledger/sold-shares/Futu_Sold_Shares_Base_2026_08.xlsx'],
    ['grant_record/Futu_Grants_Base_2026_08.xlsx', 'ledger/grant-record/Futu_Grants_Base_2026_08.xlsx'],
    ['exercise_record/Shareworks_Exec_Base_2026_08.xlsx', 'ledger/exercise-record/Shareworks_Exec_Base_2026_08.xlsx'],
    // The record pages read their month's artifact by file id, so output/<page>/ is live even though
    // the merged base now lives under ledger/: it stays exactly where it is.
    ['output/grant-record/x.v20260101.xlsx', null],
    ['output/exercise-record/x.v20260101.xlsx', null],
    ['output/sold-shares/x.v20260101.xlsx', null],
    ['output/cancellation-record/x.v20260101.xlsx', null],
    ['input/futu_exercises/Futu_Exercises_Base_2026_08.xlsx', 'ledger/futu-exercises/Futu_Exercises_Base_2026_08.xlsx'],
    // Mis-filed uploads are parked instead of being guessed into a month.
    ['input/cancel_restore/Gyre Therapeutics.xlsx', 'input/_unsorted/cancel_restore/Gyre Therapeutics.xlsx'],
    // A bare month folder (the old upload target) joins the input/ convention.
    ['2026-08/Control_Books_Detail.xlsx', 'input/2026-08/Control_Books_Detail.xlsx'],
    // An upload that never got a month.
    ['input/Gyre Therapeutics授予.xlsx', 'input/_unsorted/Gyre Therapeutics授予.xlsx'],
    ['2026-09-repro/x.xlsx', null],
  ];
  for (const [from, expected] of cases) {
    assert.equal(productPathTarget(from)?.target ?? null, expected, from);
  }
  // Already on the target layout: nothing to do, so the script stays idempotent.
  for (const done of [
    'ledger/control-book/EQ_Control_Book_Base_2026_08.xlsx',
    'input/2026-08/Control_Books_Detail.xlsx',
    'output/captable/2026-08-Plan.xlsx',
    'input/_unsorted/loose.xlsx',
  ]) {
    assert.equal(productPathTarget(done), null, done);
  }
});

test('every workflow writes its artefacts under one of the three roots', () => {
  const dir = path.join(process.cwd(), 'database', 'workflows');
  const offenders: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const doc = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
      code: string;
      tasks: Array<{ id: string; params?: { folderPrefix?: unknown } }>;
    };
    for (const task of doc.tasks) {
      const folder = task.params?.folderPrefix;
      if (typeof folder !== 'string' || !folder.trim()) continue;
      const root = folder.split('/')[0];
      if (![PRODUCT_ROOTS.input, PRODUCT_ROOTS.ledger, PRODUCT_ROOTS.output].includes(root as never)) {
        offenders.push(`${doc.code}/${task.id}: ${folder}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'a persist folder outside the roots would be rewritten into input/<folder>');
});

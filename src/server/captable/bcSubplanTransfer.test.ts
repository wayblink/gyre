import assert from 'node:assert/strict';
import test from 'node:test';

import { collectBcSubplanTransfer } from './bcSubplanTransfer.js';
import { workflowDateKey } from '../workflow/operators/sqlUtils.js';

/** The five Omnibus rows the 2026-08 EQ Control Book base contains, with the export's date form. */
const CONTROL_BOOK_ROWS: Array<Record<string, unknown>> = [
  {
    'As of Date': 45994,
    'Process Date': 46001,
    'Trans. Type': 'O.I.',
    'Shares Issued': 568797,
    'Issued & Outstanding': 96901954,
    Comment: 'Omnibus Inc. Pl.',
  },
  {
    'As of Date': 46042,
    'Process Date': 46049,
    'Trans. Type': 'BOOK ENTRY ISSUANCE',
    'Shares Issued': 61657,
    'Issued & Outstanding': 96963611,
    Comment: 'Omnibus Inc. Pl.',
  },
  {
    'As of Date': 46098,
    'Process Date': 46100,
    'Trans. Type': 'O.I.',
    'Shares Issued': 30390,
    'Issued & Outstanding': 96994001,
    Comment: 'Omnibus Inc. Pl',
  },
  {
    'As of Date': 46136,
    'Process Date': 46141,
    'Trans. Type': 'O.I.',
    'Shares Issued': 34321,
    'Issued & Outstanding': 97028322,
    Comment: 'Omnibus Inc. Pl',
  },
  {
    'As of Date': 46240,
    'Process Date': 46252,
    'Trans. Type': 'O.I.',
    'Shares Issued': 528677,
    'Issued & Outstanding': 112038526,
    Comment: 'Ominibus Inc. Pl',
  },
];

test('matches the monthly workflow total for a month that contains all five Omnibus rows', () => {
  const result = collectBcSubplanTransfer(CONTROL_BOOK_ROWS, '2026-08');
  assert.equal(result.rows.length, 5);
  assert.equal(result.total, 1223842);
  assert.equal(result.duplicateGroupCount, 0);
  // Sorted by As of Date so the modal reads chronologically.
  assert.deepEqual(
    result.rows.map((row) => row.sharesIssued),
    [568797, 61657, 30390, 34321, 528677],
  );
});

test('truncates rows by As of Date to the month being looked at', () => {
  const result = collectBcSubplanTransfer(CONTROL_BOOK_ROWS, '2026-06');
  assert.equal(result.rows.length, 4, 'the August transfer must not leak into a June view');
  assert.equal(result.total, 695165);
});

test('collapses the same transfer exported twice (serial vs text date) into one row', () => {
  const duplicated = [
    ...CONTROL_BOOK_ROWS,
    {
      // The same transaction re-exported as text instead of an Excel serial number.
      'As of Date': workflowDateKey(45994),
      'Process Date': workflowDateKey(46001),
      'Trans. Type': 'O.I.',
      'Shares Issued': 568797,
      'Issued & Outstanding': 96901954,
      Comment: 'Omnibus Inc. Pl.',
    },
  ];

  const result = collectBcSubplanTransfer(duplicated, '2026-08');
  assert.equal(result.total, 1223842, 'a duplicate export must not double the transfer');
  assert.equal(result.rows.length, 5);
  assert.equal(result.duplicateGroupCount, 1);
});

test('ignores rows that only share the substring "Pl"', () => {
  const result = collectBcSubplanTransfer(
    [
      {
        'As of Date': 46146,
        'Process Date': 46157,
        'Trans. Type': 'O.I.',
        'Shares Issued': 7815396,
        'Issued & Outstanding': 100000000,
        Comment: 'Equity Inc.Sub-Pl. Futu Network Technology',
      },
    ],
    '2026-08',
  );
  assert.equal(result.rows.length, 0);
  assert.equal(result.total, 0);
});

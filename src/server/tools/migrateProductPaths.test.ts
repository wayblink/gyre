import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { config } from '../config.js';
import { createDb } from '../db.js';
import { fileStorage } from '../storage.js';
import { auditProductPaths, migrateProductPaths } from './migrateProductPaths.js';

/**
 * End-to-end coverage for the path migration: real rows, real bytes, real transactions.
 *
 * The risky part of this change is not the mapping table (that has a pure unit test) but what happens
 * to a row: the file id must survive so every binding that points at it keeps working, and a missing
 * object must not stop the library from reaching the new layout — otherwise the inheritance chains
 * restart from zero, which is exactly the failure this migration exists to prevent.
 */

const FIXTURE_TAG = 'path-migration-test';

/**
 * These drive real rows and real bytes, so they need a database.
 *
 * Same contract as `baseSeeds.test.ts`: without `MIGRATION_TEST_DATABASE_URL` (matching DATABASE_URL,
 * because `config` reads it at module load) the suite skips itself, and a plain `npm test` needs no
 * Postgres. Runs in CI as pure unit tests; the migration itself is exercised against Postgres before a
 * deploy.
 */
const databaseUrl = process.env.MIGRATION_TEST_DATABASE_URL;
const dbTest =
  databaseUrl && config.databaseUrl === databaseUrl
    ? { databaseUrl }
    : { skip: 'MIGRATION_TEST_DATABASE_URL unset (or does not match DATABASE_URL)' };

async function insertRow(
  db: Awaited<ReturnType<typeof createDb>>,
  logicalPath: string,
  options: { withBytes?: boolean; uploadedBy?: string; checksum?: string; bytes?: string } = {},
): Promise<number> {
  const fileName = logicalPath.slice(logicalPath.lastIndexOf('/') + 1);
  let filePath = `/nonexistent/${FIXTURE_TAG}/${fileName}`;
  let backend = 'local';
  if (options.withBytes) {
    const stored = await fileStorage.save(
      'product',
      `${FIXTURE_TAG}-${randomUUID()}.xlsx`,
      Buffer.from(options.bytes ?? 'fixture-bytes'),
      {
        prefix: `fixtures/${FIXTURE_TAG}`,
      },
    );
    filePath = stored.filePath;
    backend = stored.storageBackend;
  }
  const row = await db.queryOne<{ id: number }>(
    `insert into product_files (original_name, stored_name, file_ext, file_path, logical_path, file_size_bytes,
                                mime_type, checksum, storage_backend, workbook_sheet_count, workbook_row_count, uploaded_by)
     values ($1,$1,'xlsx',$2,$3,13,'application/vnd.ms-excel',$4,$5,1,1,$6)
     returning id`,
    [
      fileName,
      filePath,
      logicalPath,
      options.checksum ?? `${FIXTURE_TAG}-${fileName}`,
      backend,
      options.uploadedBy ?? FIXTURE_TAG,
    ],
  );
  assert.ok(row);
  return Number(row.id);
}

async function pathOf(db: Awaited<ReturnType<typeof createDb>>, id: number): Promise<string> {
  const row = await db.queryOne<{ logical_path: string }>('select logical_path from product_files where id = $1', [id]);
  return String(row?.logical_path ?? '');
}

async function cleanup(db: Awaited<ReturnType<typeof createDb>>): Promise<void> {
  // Key on the fixture marker in the name: several cases override `uploaded_by` (a bootstrap seed, a
  // real workflow file), and a leftover row would collide with the unique index on logical_path.
  const rows = await db.query<{ file_path: string }>('select file_path from product_files where stored_name like $1', [
    `%${FIXTURE_TAG}%`,
  ]);
  for (const row of rows) await fileStorage.remove(String(row.file_path)).catch(() => undefined);
  await db.execute('delete from product_files where stored_name like $1', [`%${FIXTURE_TAG}%`]);
}

test('a legacy base row moves to ledger/ and keeps its file id', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const id = await insertRow(db, `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`, {
      withBytes: true,
    });
    const before = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [id]);
    const oldFilePath = String(before?.file_path);

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.ok(summary.moved >= 1, 'the fixture row must be relocated');
    assert.equal(
      await pathOf(db, id),
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`,
      'the file id survives the move, so every binding that points at it still resolves',
    );

    // The bytes followed the row: a later extract reads the new path.
    const after = await db.queryOne<{ file_path: string; storage_backend: string }>(
      'select file_path, storage_backend from product_files where id = $1',
      [id],
    );
    assert.notEqual(String(after?.file_path), oldFilePath);
    assert.equal((await fileStorage.read(String(after?.file_path))).toString(), 'fixture-bytes');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a row whose object is missing is repointed instead of blocking the migration', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const id = await insertRow(db, `sold_shares/Futu_Sold_Shares_Base_2026_07_${FIXTURE_TAG}.xlsx`);

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 0, 'a missing object is not a failure');
    assert.equal(
      await pathOf(db, id),
      `ledger/sold-shares/Futu_Sold_Shares_Base_2026_07_${FIXTURE_TAG}.xlsx`,
      'the row still has to reach the new layout so the chain keeps its history',
    );
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('an identical duplicate is merged into the canonical row and removed', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const canonical = await insertRow(
      db,
      `ledger/grant-record/Futu_Grants_Base_2026_07_${FIXTURE_TAG}-identical.xlsx`,
      { withBytes: true },
    );
    const legacy = await insertRow(db, `grant_record/Futu_Grants_Base_2026_07_${FIXTURE_TAG}-identical.xlsx`, {
      withBytes: true,
    });

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 0);
    assert.equal(
      await pathOf(db, canonical),
      `ledger/grant-record/Futu_Grants_Base_2026_07_${FIXTURE_TAG}-identical.xlsx`,
      'the canonical row stays where it is',
    );
    const gone = await db.queryOne<{ id: number }>('select id from product_files where id = $1', [legacy]);
    assert.equal(gone, undefined, 'the identical copy is deleted, so no archive copy is left behind');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a real file replaces a bootstrap seed that occupies its path', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    // A seed is a cold-start stand-in; the file a run actually produced is the authoritative chain state.
    const seed = await insertRow(
      db,
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-replacement.xlsx`,
      {
        uploadedBy: 'BaseSeed',
        checksum: 'seed-checksum',
      },
    );
    const real = await insertRow(db, `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-replacement.xlsx`, {
      withBytes: true,
      checksum: 'real-checksum',
    });

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 0);
    const seedRow = await db.queryOne<{ id: number }>('select id from product_files where id = $1', [seed]);
    assert.equal(seedRow, undefined, 'the seed row is dropped');
    assert.equal(
      await pathOf(db, real),
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-replacement.xlsx`,
      'the real file takes the canonical path',
    );
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a real file replaces a missing seed even when their recorded checksums match', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const seed = await insertRow(
      db,
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-missing-seed.xlsx`,
      {
        uploadedBy: 'BaseSeed',
        checksum: 'same-checksum',
      },
    );
    const real = await insertRow(db, `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-missing-seed.xlsx`, {
      withBytes: true,
      checksum: 'same-checksum',
    });

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 0);
    assert.equal(await db.queryOne('select id from product_files where id = $1', [seed]), undefined);
    const row = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [real]);
    assert.equal(await fileStorage.exists(String(row?.file_path)), true, 'the surviving row must have readable bytes');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a failed seed replacement leaves both rows and the good seed intact', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const seed = await insertRow(
      db,
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-failed-replacement.xlsx`,
      {
        uploadedBy: 'BaseSeed',
        withBytes: true,
        bytes: 'seed-bytes',
        checksum: 'seed-checksum',
      },
    );
    const real = await insertRow(
      db,
      `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-failed-replacement.xlsx`,
      {
        withBytes: true,
        bytes: 'real-bytes',
        checksum: 'real-checksum',
      },
    );
    const originalSave = fileStorage.save.bind(fileStorage);
    fileStorage.save = async () => {
      throw new Error('injected save failure');
    };
    let summary;
    try {
      summary = await migrateProductPaths(db, { log: () => {} });
    } finally {
      fileStorage.save = originalSave;
    }

    assert.equal(summary.failed, 1);
    assert.equal(
      await pathOf(db, seed),
      `ledger/control-book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-failed-replacement.xlsx`,
    );
    assert.equal(
      await pathOf(db, real),
      `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-failed-replacement.xlsx`,
    );
    const seedRow = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [
      seed,
    ]);
    assert.equal(await fileStorage.exists(String(seedRow?.file_path)), true, 'the good seed was not deleted');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('two real files with different bytes at the same path stop the migration for a human', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const canonical = await insertRow(db, `ledger/series-b/SeriesB_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`, {
      uploadedBy: 'Workflow',
      checksum: 'canonical-checksum',
    });
    const legacy = await insertRow(db, `series_b/SeriesB_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`, {
      checksum: 'legacy-checksum',
    });

    const dryRun = await migrateProductPaths(db, { dryRun: true, log: () => {} });
    assert.equal(dryRun.failed, 1, 'a dry-run conflict must fail the cloud preflight instead of reporting success');

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 1, 'a genuine conflict is reported instead of guessed');
    assert.equal(await pathOf(db, canonical), `ledger/series-b/SeriesB_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`);
    assert.equal(await pathOf(db, legacy), `series_b/SeriesB_Control_Book_Base_2026_07_${FIXTURE_TAG}.xlsx`);
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a file an artifact still points at is refused, not deleted', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    // A practice folder is the delete path; this file is one the record pages read, so deleting it
    // would blank a page that looked fine the day before.
    const id = await insertRow(db, `2026-09-repro/referenced_${FIXTURE_TAG}.xlsx`);
    // A fresh CI database has workflow definitions but no runs. Create our own run rather than
    // depending on whichever historical run happens to be first.
    const definition = await db.queryOne<{ id: number }>(
      `insert into workflow_definitions (code, name, status, version, tasks_json, runtime_params_schema_json, runtime_params_defaults_json)
       values ($1, $1, 'active', 1, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb) returning id`,
      [`${FIXTURE_TAG}-artifact-run`],
    );
    const run = await db.queryOne<{ id: number }>(
      `insert into workflow_runs (workflow_id, workflow_code, workflow_name, status)
       values ($1, $2, $2, 'completed') returning id`,
      [definition?.id, `${FIXTURE_TAG}-artifact-run`],
    );
    await db.execute(
      `insert into workflow_run_artifacts (run_id, task_id, artifact_type, name, metadata_json, file_id)
       values ($1, 'persist_grant_record_futu_file', 'file', $2, '{}'::jsonb, $3)`,
      [run?.id, `${FIXTURE_TAG}-artifact`, id],
    );

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 1, 'the deletion is refused and reported');
    const row = await db.queryOne<{ id: number }>('select id from product_files where id = $1', [id]);
    assert.ok(row, 'the referenced file survives');
  } finally {
    await db.execute('delete from workflow_run_artifacts where name = $1', [`${FIXTURE_TAG}-artifact`]);
    await db.execute('delete from workflow_definitions where code = $1', [`${FIXTURE_TAG}-artifact-run`]);
    await cleanup(db);
    await db.close();
  }
});

test('a failed object write does not repoint metadata to unmoved bytes', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const oldPath = `control_book/EQ_Control_Book_Base_2026_07_${FIXTURE_TAG}-write-failure.xlsx`;
    const id = await insertRow(db, oldPath, { withBytes: true });
    const before = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [id]);
    const originalSave = fileStorage.save.bind(fileStorage);
    fileStorage.save = async () => {
      throw new Error('injected disk full');
    };
    let summary;
    try {
      summary = await migrateProductPaths(db, { log: () => {} });
    } finally {
      fileStorage.save = originalSave;
    }

    assert.equal(summary.failed, 1, 'a write failure must fail the migration');
    assert.equal(await pathOf(db, id), oldPath, 'metadata still points at the original object');
    const after = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [id]);
    assert.equal(after?.file_path, before?.file_path);
    assert.equal(await fileStorage.exists(String(after?.file_path)), true);
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('a file referenced by a live workflow definition is refused, not deleted', dbTest, async () => {
  const db = await createDb();
  const code = `${FIXTURE_TAG}-definition`;
  try {
    await cleanup(db);
    const id = await insertRow(db, `2026-09-repro/defined_${FIXTURE_TAG}.xlsx`);
    await db.execute(
      `insert into workflow_definitions (code, name, status, version, tasks_json, runtime_params_schema_json, runtime_params_defaults_json)
       values ($1, $1, 'active', 1, $2::jsonb, '{}'::jsonb, '{}'::jsonb)`,
      [
        code,
        JSON.stringify([{ fileRef: { provider: 'product-files', key: `2026-09-repro/defined_${FIXTURE_TAG}.xlsx` } }]),
      ],
    );

    const summary = await migrateProductPaths(db, { log: () => {} });

    assert.equal(summary.failed, 1);
    assert.equal(await pathOf(db, id), `2026-09-repro/defined_${FIXTURE_TAG}.xlsx`);
  } finally {
    await db.execute('delete from workflow_definitions where code = $1', [code]);
    await cleanup(db);
    await db.close();
  }
});

test('dry-run changes nothing and a second run is a no-op', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    // A practice folder is the only thing the migration deletes outright.
    const legacyPath = `2026-09-repro/repro_${FIXTURE_TAG}.xlsx`;
    const id = await insertRow(db, legacyPath);

    const dry = await migrateProductPaths(db, { dryRun: true, log: () => {} });
    assert.ok(dry.planned >= 1, 'the dry run reports the plan');
    assert.equal(await pathOf(db, id), legacyPath, 'dry-run must not touch the row');

    // A practice folder is deleted, not parked: the layout has no fourth root to keep it in.
    await migrateProductPaths(db, { log: () => {} });
    const gone = await db.queryOne<{ id: number }>('select id from product_files where id = $1', [id]);
    assert.equal(gone, undefined, 'the reproduction file is gone');

    const again = await migrateProductPaths(db, { log: () => {} });
    assert.equal(again.planned, 0, 'nothing is left to process, so the deploy can run it every boot');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('migration is atomic per file: bytes and metadata both end up on the new layout', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const id = await insertRow(db, `exercise_record/Futu_Exercises_Base_2026_07_${FIXTURE_TAG}.xlsx`, {
      withBytes: true,
    });
    const before = await db.queryOne<{ file_path: string }>('select file_path from product_files where id = $1', [id]);
    const oldFilePath = String(before?.file_path);

    await migrateProductPaths(db, { log: () => {} });

    const after = await db.queryOne<{ file_path: string; logical_path: string }>(
      'select file_path, logical_path from product_files where id = $1',
      [id],
    );
    assert.equal(after?.logical_path, `ledger/exercise-record/Futu_Exercises_Base_2026_07_${FIXTURE_TAG}.xlsx`);
    // Both halves moved: the row points at a new object, and the old one is gone.
    assert.notEqual(String(after?.file_path), oldFilePath);
    assert.equal((await fileStorage.read(String(after?.file_path))).toString(), 'fixture-bytes');
    await assert.rejects(() => fileStorage.read(oldFilePath), 'the previous object must not be left behind');

    // The audit is global, and this suite shares a database that may hold rows from earlier
    // migrations, so assert on the fixture rather than on the totals.
    const audit = await auditProductPaths(db);
    assert.equal(
      audit.outsideRoots.some((row) => row.logicalPath.includes(FIXTURE_TAG)),
      false,
      'the migrated row must land inside a root',
    );
    assert.equal(await fileStorage.exists(String(after?.file_path)), true);
  } finally {
    await cleanup(db);
    await db.close();
  }
});

test('the audit reports rows that no rule can place, so the deploy stops instead of hiding them', dbTest, async () => {
  const db = await createDb();
  try {
    await cleanup(db);
    const id = await insertRow(db, `weird-root/stray-${FIXTURE_TAG}.xlsx`);

    const summary = await migrateProductPaths(db, { log: () => {} });
    const audit = await auditProductPaths(db);

    assert.equal(summary.failed, 0, 'an unmapped path is not an error on its own');
    assert.deepEqual(
      audit.outsideRoots.filter((row) => row.logicalPath.includes(FIXTURE_TAG)).map((row) => row.logicalPath),
      [`weird-root/stray-${FIXTURE_TAG}.xlsx`],
      'the audit names the rows a human has to place',
    );
    assert.equal(await pathOf(db, id), `weird-root/stray-${FIXTURE_TAG}.xlsx`, 'nothing was guessed');
  } finally {
    await cleanup(db);
    await db.close();
  }
});

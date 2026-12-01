#!/usr/bin/env node
/**
 * Move monthly input files from bare `<yyyy-MM>/` folders into `input/<yyyy-MM>/`.
 *
 * Two conventions had drifted apart: the Monthly page uploaded to `<yyyy-MM>/` while the input
 * picker only looked under `input/<yyyy-MM>/`, so most month files were invisible in the picker
 * (only the already-bound file survived). The code now uses `input/<yyyy-MM>/` everywhere; this
 * script rewrites the existing rows (storage path + logical path) and the workflow fileRef keys that
 * point at them.
 *
 * Usage, inside the app container:
 *   node dist/src/server/tools/migrateMonthlyInputs.js --dry-run
 *   node dist/src/server/tools/migrateMonthlyInputs.js
 *
 * Idempotent: rows already under input/ no longer match. A file whose target already exists is
 * skipped and reported instead of overwriting anything.
 */
import { createDb } from '../db.js';
import { canonicalProductFilePath } from '../fileIdentity.js';
import { rewriteProductFileKeyInWorkflows } from '../routes/files.js';
import { fileStorage } from '../storage.js';

const BARE_MONTH_FOLDER = /^(\d{4}-\d{2})\//;

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const db = await createDb();
  let moved = 0;
  let skipped = 0;
  let failed = 0;
  try {
    const rows = await db.query<{ id: number; original_name: string; file_path: string; logical_path: string }>(
      `select id, original_name, file_path, logical_path
         from product_files
        where logical_path ~ '^[0-9]{4}-[0-9]{2}/'
        order by id`,
    );
    console.log(`${dryRun ? '[dry-run] ' : ''}found ${rows.length} file(s) in bare month folders`);
    for (const row of rows) {
      const month = BARE_MONTH_FOLDER.exec(row.logical_path)?.[1];
      if (!month) {
        skipped += 1;
        continue;
      }
      const target = canonicalProductFilePath(`input/${month}`, row.original_name);
      const existing = await db.queryOne<{ id: number }>(
        'select id from product_files where lower(logical_path) = lower($1) and id <> $2',
        [target, row.id],
      );
      if (existing) {
        console.log(`skip  ${row.logical_path} -> ${target} (target already exists, id=${existing.id})`);
        skipped += 1;
        continue;
      }
      if (dryRun) {
        console.log(`move  ${row.logical_path} -> ${target}`);
        moved += 1;
        continue;
      }
      try {
        const oldFilePath = String(row.file_path);
        const buffer = await fileStorage.read(oldFilePath);
        const stored = await fileStorage.save('product', row.original_name, buffer, { prefix: `input/${month}` });
        await db.transaction(async (tx) => {
          await tx.execute(
            `update product_files
                set file_path = $2,
                    logical_path = $3,
                    storage_backend = $4
              where id = $1`,
            [row.id, stored.filePath, target, stored.storageBackend],
          );
          await rewriteProductFileKeyInWorkflows(tx, row.logical_path, target);
        });
        if (stored.filePath !== oldFilePath) await fileStorage.remove(oldFilePath);
        console.log(`moved ${row.logical_path} -> ${target}`);
        moved += 1;
      } catch (error) {
        failed += 1;
        console.error(`failed ${row.logical_path}:`, error instanceof Error ? error.message : error);
      }
    }
  } finally {
    await db.close();
  }
  console.log(`${dryRun ? '[dry-run] ' : ''}done: ${moved} moved, ${skipped} skipped, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});

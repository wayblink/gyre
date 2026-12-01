#!/usr/bin/env node
/**
 * Move product files onto the three-root layout (`input/` · `ledger/` · `output/`).
 *
 * Before this, the library had one flat namespace: inherited bases sat next to uploads at the root
 * (`control_book/`, `sold_shares/`, …), kebab-case and snake_case named the same domain differently
 * (`output/sold-shares` vs `sold_shares`), retired outputs were still around, and a handful of files
 * were filed inside `input/` under a folder that should never have existed there.
 *
 * Runs before the server starts (see the Dockerfile CMD) so the new code never reads a path the data
 * has not reached yet — a gap there would silently restart every inheritance chain from zero.
 *
 * Idempotent: a row already at its target no longer matches a rule. There is no archive root: retired
 * outputs are deleted, and a collision is resolved to a single surviving row (identical copies merge,
 * a real file replaces a cold-start seed, and two genuinely different real files stop the run).
 *
 *   node dist/src/server/tools/migrateProductPaths.js --dry-run
 *   node dist/src/server/tools/migrateProductPaths.js
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDb } from '../db.js';
import { canonicalProductFilePath } from '../fileIdentity.js';
import { productPathTarget, type ProductPathAction } from '../productPathMigration.js';
import { PRODUCT_ROOTS } from '../../shared/productPaths.js';
import { rewriteProductFileKeyInWorkflows } from '../routes/files.js';
import { fileStorage, isMissingObjectError } from '../storage.js';

type FileRow = {
  id: number;
  original_name: string;
  file_path: string;
  logical_path: string;
  checksum?: string | null;
};

type PreparedRelocation = {
  logicalPath: string;
  filePath: string;
  storageBackend: string | null;
  bytesMoved: boolean;
};

/**
 * Put the bytes at their new location before changing any database row.
 *
 * A failed save leaves only an unreferenced object; the row still points at the original. For a seed
 * replacement the caller supplies a unique stored name, because writing the seed's object path before
 * the seed is removed could overwrite the only good copy.
 */
async function prepareRelocation(
  row: FileRow,
  destination: string,
  folder: string,
  storedName = String(row.original_name),
): Promise<PreparedRelocation> {
  const logicalPath = canonicalProductFilePath(folder, path.posix.basename(destination));
  let buffer: Buffer;
  try {
    buffer = await fileStorage.read(String(row.file_path));
  } catch (error) {
    if (!isMissingObjectError(error)) throw error;
    // A restored database can have rows without their objects. The row must still reach the new layout
    // so its inheritance history remains addressable; the audit reports the missing bytes.
    return { logicalPath, filePath: String(row.file_path), storageBackend: null, bytesMoved: false };
  }
  // A write failure (disk full, MinIO unavailable) is not a missing source. Let it fail the row and the
  // deploy; downgrading it to `bytesMoved=false` would repoint metadata without moving the bytes.
  const stored = await fileStorage.save('product', storedName, buffer, { prefix: folder });
  return { logicalPath, filePath: stored.filePath, storageBackend: stored.storageBackend, bytesMoved: true };
}

/** Apply a prepared relocation and rewrite definition fileRef keys in the same transaction. */
async function commitPreparedRelocation(
  tx: Parameters<typeof rewriteProductFileKeyInWorkflows>[0],
  row: FileRow,
  prepared: PreparedRelocation,
): Promise<void> {
  await tx.execute(
    prepared.storageBackend
      ? `update product_files set file_path = $2, logical_path = $3, storage_backend = $4 where id = $1`
      : `update product_files set logical_path = $2 where id = $1`,
    prepared.storageBackend
      ? [row.id, prepared.filePath, prepared.logicalPath, prepared.storageBackend]
      : [row.id, prepared.logicalPath],
  );
  await rewriteProductFileKeyInWorkflows(tx, String(row.logical_path), prepared.logicalPath);
}

/** Move one file's bytes and row to `destination`. */
async function relocate(
  db: Pick<Awaited<ReturnType<typeof createDb>>, 'transaction'>,
  row: FileRow,
  destination: string,
  log: (line: string) => void,
): Promise<void> {
  const prepared = await prepareRelocation(row, destination, path.posix.dirname(destination));
  await db.transaction((tx) => commitPreparedRelocation(tx, row, prepared));
  if (prepared.bytesMoved && prepared.filePath !== String(row.file_path)) {
    await fileStorage.remove(String(row.file_path));
  }
  log(
    prepared.bytesMoved
      ? `moved ${row.logical_path} -> ${prepared.logicalPath}`
      : `moved ${row.logical_path} -> ${prepared.logicalPath} (bytes missing, row repointed)`,
  );
}

export type PathAudit = {
  outsideRoots: Array<{ id: number; logicalPath: string }>;
  missingObjects: number;
  checked: number;
};

/**
 * Post-migration audit.
 *
 * `outsideRoots` is the one outcome the deploy must not hide: a row the new code cannot address by
 * folder means the inheritance lookup will never find it, which reads as "the history disappeared".
 * A missing object is different — the row was already unusable before the migration, so it is counted
 * and reported but does not block the boot.
 */
export async function auditProductPaths(db: Pick<Awaited<ReturnType<typeof createDb>>, 'query'>): Promise<PathAudit> {
  const rows = await db.query<{ id: number; logical_path: string; file_path: string }>(
    'select id, logical_path, file_path from product_files where logical_path is not null order by id',
  );
  const roots = new Set<string>(Object.values(PRODUCT_ROOTS));
  const outsideRoots = rows
    .filter((row) => !roots.has(String(row.logical_path).split('/')[0]))
    .map((row) => ({ id: Number(row.id), logicalPath: String(row.logical_path) }));
  let missingObjects = 0;
  for (const row of rows) {
    try {
      if (!(await fileStorage.exists(String(row.file_path)))) missingObjects += 1;
    } catch (error) {
      if (!isMissingObjectError(error)) throw error;
      missingObjects += 1;
    }
  }
  return { outsideRoots, missingObjects, checked: rows.length };
}

/**
 * Delete a row and its object.
 *
 * Nothing live points at these files: they are retired page outputs or a practice folder, and the new
 * layout has no root to keep them in. Foreign keys are `ON DELETE SET NULL`, so a stale pointer simply
 * disappears rather than blocking the delete.
 */
async function removeRow(
  db: Pick<Awaited<ReturnType<typeof createDb>>, 'query' | 'queryOne' | 'transaction'>,
  row: { id: number; file_path: string; logical_path: string },
  log: (line: string) => void,
): Promise<void> {
  // Never delete a file something still points at. The record pages read their month's artifact by
  // file id, so deleting one blanks a page that looked fine the day before — the exact regression this
  // guard exists to prevent. A refused row is reported, and the deploy stops for a human to decide.
  const referenced = await countFileReferences(db, row.id);
  const definition = await db.queryOne<{ id: number }>(
    `select id from workflow_definitions
      where strpos(lower(coalesce(tasks_json::text, '')), lower($1)) > 0
         or strpos(lower(coalesce(runtime_params_defaults_json::text, '')), lower($1)) > 0
         or tasks_json::text ~ ('"id"\\s*:\\s*' || $2::text || '(?:[^0-9]|$)')
         or runtime_params_defaults_json::text ~ ('"id"\\s*:\\s*' || $2::text || '(?:[^0-9]|$)')
      limit 1`,
    [String(row.logical_path), row.id],
  );
  if (referenced > 0 || definition) {
    throw new Error(
      `${row.logical_path} is still referenced by ${referenced} row(s)` +
        (definition ? ` and workflow definition id=${definition.id}` : '') +
        '; refusing to delete it',
    );
  }
  await db.transaction(async (tx) => {
    await tx.execute('delete from product_files where id = $1', [row.id]);
  });
  await fileStorage.remove(String(row.file_path)).catch(() => undefined);
  log(`deleted ${row.logical_path}`);
}

/** Classify a collision using the actual objects, not only their recorded checksums. */
async function collisionKind(
  row: FileRow,
  existing: { uploaded_by: string | null; file_path: string },
): Promise<'merge' | 'replace' | 'conflict'> {
  let incoming: Buffer | null = null;
  let canonical: Buffer | null = null;
  try {
    incoming = await fileStorage.read(String(row.file_path));
  } catch (error) {
    if (!isMissingObjectError(error)) throw error;
  }
  try {
    canonical = await fileStorage.read(String(existing.file_path));
  } catch (error) {
    if (!isMissingObjectError(error)) throw error;
    // A checksum is not proof that the object survived.
  }
  if (incoming && canonical && incoming.equals(canonical)) return 'merge';
  if (existing.uploaded_by === 'BaseSeed' && incoming) return 'replace';
  return 'conflict';
}

/**
 * Two rows want the same logical path.
 *
 * Identical bytes merge into the canonical row. If the canonical row is only a cold-start seed, the
 * incoming real file may replace it. The replacement is saved under a unique object name first and
 * committed in one transaction: a failed save can never delete the only good seed.
 */
async function resolveCollision(
  db: Pick<Awaited<ReturnType<typeof createDb>>, 'transaction'>,
  row: FileRow,
  destination: string,
  existing: { id: number; checksum: string | null; uploaded_by: string | null; file_path: string },
  log: (line: string) => void,
): Promise<'merged' | 'conflict'> {
  const kind = await collisionKind(row, existing);

  if (kind === 'merge') {
    await db.transaction(async (tx) => {
      await repointFileReferences(tx, row.id, existing.id);
      await rewriteProductFileKeyInWorkflows(tx, String(row.logical_path), destination);
      await tx.execute('delete from product_files where id = $1', [row.id]);
    });
    if (String(row.file_path) !== String(existing.file_path)) {
      await fileStorage.remove(String(row.file_path)).catch(() => undefined);
    }
    log(`merged ${row.logical_path} -> ${destination} (identical copy, references moved to id=${existing.id})`);
    return 'merged';
  }

  if (kind === 'conflict') {
    log(
      `conflict ${row.logical_path} -> ${destination}: id=${existing.id} and this row both hold real, different or unreadable bytes`,
    );
    return 'conflict';
  }

  // Save under a unique object name in the final folder. The seed keeps its object until the database
  // transaction commits; a failed save or commit therefore cannot overwrite or delete the good copy.
  const uniqueName = `.migration-${row.id}-${path.posix.basename(destination)}`;
  const prepared = await prepareRelocation(row, destination, path.posix.dirname(destination), uniqueName);
  if (!prepared.bytesMoved) {
    log(`conflict ${row.logical_path} -> ${destination}: could not stage the real file`);
    return 'conflict';
  }
  await db.transaction(async (tx) => {
    await repointFileReferences(tx, existing.id, row.id);
    await tx.execute('delete from product_files where id = $1', [existing.id]);
    await commitPreparedRelocation(tx, row, prepared);
  });
  if (String(row.file_path) !== String(existing.file_path)) {
    await fileStorage.remove(String(row.file_path)).catch(() => undefined);
    await fileStorage.remove(String(existing.file_path)).catch(() => undefined);
  }
  log(`merged ${row.logical_path} -> ${destination} (replaced the bootstrap seed)`);
  return 'merged';
}

/** Move every foreign key that points at `fromId` onto `toId` so a delete cannot blank live pointers. */
async function repointFileReferences(
  tx: { execute: (text: string, params?: unknown[]) => Promise<void> },
  fromId: number,
  toId: number,
): Promise<void> {
  for (const statement of FILE_REFERENCE_COLUMNS) {
    await tx.execute(statement, [toId, fromId]);
  }
}

/** Columns with a foreign key onto `product_files`, from information_schema (kept in sync by hand). */
const FILE_REFERENCE_COLUMNS = [
  'update equity_grants set source_file_id = $1 where source_file_id = $2',
  'update exercise_records set source_file_id = $1 where source_file_id = $2',
  'update monthly_run_history set produced_file_id = $1 where produced_file_id = $2',
  'update monthly_run_history set source_file_id = $1 where source_file_id = $2',
  'update monthly_run_instance_sources set file_id = $1 where file_id = $2',
  'update monthly_run_instances set bc_subplan_transfer_file_id = $1 where bc_subplan_transfer_file_id = $2',
  'update monthly_run_instances set control_book_file_id = $1 where control_book_file_id = $2',
  'update monthly_run_instances set futu_exercises_file_id = $1 where futu_exercises_file_id = $2',
  'update monthly_run_instances set incremental_control_book_file_id = $1 where incremental_control_book_file_id = $2',
  'update monthly_run_instances set latest_output_file_id = $1 where latest_output_file_id = $2',
  'update monthly_run_instances set option_plans_file_id = $1 where option_plans_file_id = $2',
  'update monthly_run_instances set previous_capitalization_summary_file_id = $1 where previous_capitalization_summary_file_id = $2',
  'update monthly_run_instances set summary_source_file_id = $1 where summary_source_file_id = $2',
  'update months set capitalization_source_file_id = $1 where capitalization_source_file_id = $2',
  'update plan_summary_rows set source_file_id = $1 where source_file_id = $2',
  'update shareworks_grants set source_file_id = $1 where source_file_id = $2',
  'update sold_shares set source_file_id = $1 where source_file_id = $2',
  'update source_metrics set product_file_id = $1 where product_file_id = $2',
  'update transfer_plan_periods set source_file_id = $1 where source_file_id = $2',
  'update workflow_run_artifacts set file_id = $1 where file_id = $2',
];

/** How many rows point at this file, across every foreign key onto `product_files`. */
async function countFileReferences(
  db: Pick<Awaited<ReturnType<typeof createDb>>, 'queryOne'>,
  fileId: number,
): Promise<number> {
  let total = 0;
  for (const statement of FILE_REFERENCE_COUNTS) {
    const row = await db.queryOne<{ c: string }>(statement, [fileId]);
    total += Number(row?.c ?? 0);
  }
  return total;
}

/** `select count(*)` counterparts of FILE_REFERENCE_COLUMNS, in the same order. */
const FILE_REFERENCE_COUNTS = [
  'select count(*)::text c from equity_grants where source_file_id = $1',
  'select count(*)::text c from exercise_records where source_file_id = $1',
  'select count(*)::text c from monthly_run_history where produced_file_id = $1 or source_file_id = $1',
  'select count(*)::text c from monthly_run_instance_sources where file_id = $1',
  'select count(*)::text c from monthly_run_instances where $1 in (bc_subplan_transfer_file_id, control_book_file_id, futu_exercises_file_id, incremental_control_book_file_id, latest_output_file_id, option_plans_file_id, previous_capitalization_summary_file_id, summary_source_file_id)',
  'select count(*)::text c from months where capitalization_source_file_id = $1',
  'select count(*)::text c from plan_summary_rows where source_file_id = $1',
  'select count(*)::text c from shareworks_grants where source_file_id = $1',
  'select count(*)::text c from sold_shares where source_file_id = $1',
  'select count(*)::text c from source_metrics where product_file_id = $1',
  'select count(*)::text c from transfer_plan_periods where source_file_id = $1',
  'select count(*)::text c from workflow_run_artifacts where file_id = $1',
];

export type MigrationSummary = { moved: number; skipped: number; failed: number; planned: number };

/**
 * Relocate every row that still sits outside the three-root layout.
 *
 * Exported (rather than inlined into the CLI) so the test can drive it against a real database with
 * fixture rows; the CLI is the deploy path, this is the behaviour.
 */
export async function migrateProductPaths(
  db: Pick<Awaited<ReturnType<typeof createDb>>, 'query' | 'queryOne' | 'transaction'>,
  options: { dryRun?: boolean; log?: (line: string) => void } = {},
): Promise<MigrationSummary> {
  const dryRun = options.dryRun === true;
  const log = options.log ?? ((line: string) => console.log(line));
  let moved = 0;
  const skipped = 0;
  let failed = 0;

  const rows = await db.query<{
    id: number;
    original_name: string;
    file_path: string;
    logical_path: string;
    checksum: string | null;
  }>(
    `select id, original_name, file_path, logical_path, checksum
       from product_files
      where logical_path is not null
      order by id`,
  );
  const plan = rows
    .map((row) => {
      const target = productPathTarget(String(row.logical_path));
      if (!target) return null;
      if (target.action === 'move' && target.target === row.logical_path) return null;
      return { row, ...target };
    })
    .filter(
      (
        entry,
      ): entry is { row: (typeof rows)[number]; action: ProductPathAction; target: string | null; reason: string } =>
        entry !== null,
    );

  log(`${dryRun ? '[dry-run] ' : ''}${plan.length} file(s) to process`);
  const byReason = new Map<string, number>();
  for (const entry of plan) byReason.set(entry.reason, (byReason.get(entry.reason) ?? 0) + 1);
  for (const [reason, count] of [...byReason].sort()) log(`  ${reason}: ${count}`);

  for (const { row, action, target } of plan) {
    if (action === 'delete') {
      // Retired outputs and practice folders: not live data, and there is no archive root to park them
      // in. Deleting is the only outcome that leaves the library addressable by exactly three roots.
      if (dryRun) {
        log(`delete ${row.logical_path}`);
        moved += 1;
        continue;
      }
      try {
        await removeRow(db as Parameters<typeof removeRow>[0], row, log);
        moved += 1;
      } catch (error) {
        failed += 1;
        log(`failed ${row.logical_path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }

    const destination = String(target);
    const existing = await db.queryOne<{
      id: number;
      checksum: string | null;
      uploaded_by: string | null;
      file_path: string;
    }>(
      'select id, checksum, uploaded_by, file_path from product_files where lower(logical_path) = lower($1) and id <> $2',
      [destination, row.id],
    );

    if (existing) {
      if (dryRun) {
        const kind = await collisionKind(row, existing);
        if (kind !== 'conflict') {
          log(`merge ${row.logical_path} -> ${destination} (canonical id=${existing.id})`);
          moved += 1;
        } else {
          log(`conflict ${row.logical_path} -> ${destination} (both real, different bytes)`);
          failed += 1;
        }
        continue;
      }
      try {
        const outcome = await resolveCollision(
          db as Parameters<typeof resolveCollision>[0],
          row,
          destination,
          existing,
          log,
        );
        if (outcome === 'conflict') {
          failed += 1;
          continue;
        }
        moved += 1;
      } catch (error) {
        failed += 1;
        log(`failed ${row.logical_path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }

    if (dryRun) {
      log(`move  ${row.logical_path} -> ${destination}`);
      moved += 1;
      continue;
    }
    try {
      await relocate(db as Parameters<typeof relocate>[0], row, destination, log);
      moved += 1;
    } catch (error) {
      failed += 1;
      log(`failed ${row.logical_path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  log(`${dryRun ? '[dry-run] ' : ''}done: ${moved} moved, ${skipped} skipped, ${failed} failed`);
  return { moved, skipped, failed, planned: plan.length };
}

/** CLI entry: open the database, migrate, exit non-zero only when a row could not be handled. */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const db = await createDb({ initialize: !dryRun });
  try {
    const table = await db.queryOne<{ present: string | null }>(
      "select to_regclass('public.product_files') as present",
    );
    if (!table?.present) {
      // A fresh database has nothing to migrate; the server creates the schema on boot.
      console.log('[paths] no product_files table yet, nothing to migrate');
      return;
    }
    const summary = await migrateProductPaths(db, { dryRun });

    // Self-audit in the same run (including dry-run, so preflight catches unknown roots before the
    // service is stopped): a row left outside the three roots would be invisible to the new
    // code, so the boot stops here instead of serving a half-addressed library. Missing objects are
    // reported only — they were broken before this migration ran.
    const audit = await auditProductPaths(db);
    console.log(
      `[paths] audit: ${audit.checked} row(s), ${audit.outsideRoots.length} outside the roots, ` +
        `${audit.missingObjects} with unreadable bytes`,
    );
    for (const row of audit.outsideRoots.slice(0, 20)) console.log(`  outside: ${row.logicalPath} (id=${row.id})`);
    if (summary.failed > 0) process.exitCode = 1;
    if (audit.outsideRoots.length > 0) {
      // Fail loud by default: a row the new code cannot address by folder means an inheritance chain
      // will never find it. `ALLOW_PATH_AUDIT_FAILURE=1` is the documented escape hatch when the
      // leftover rows are known-unrelated strays and the service has to come back up.
      if (process.env.ALLOW_PATH_AUDIT_FAILURE === '1') {
        console.warn('[paths] audit found rows outside the roots; continuing because ALLOW_PATH_AUDIT_FAILURE=1');
      } else {
        console.error(
          '[paths] audit FAILED: the rows above are outside input/ ledger/ output/. ' +
            'Move them (file centre) or re-run with ALLOW_PATH_AUDIT_FAILURE=1 if they are known strays.',
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await db.close();
  }
}

// Only run when executed as a script: the test imports this module for `migrateProductPaths`, and an
// unconditional `main()` would open the database at import time.
const invokedDirectly = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false;
if (invokedDirectly) {
  void main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

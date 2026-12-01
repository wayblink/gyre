import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * The sold-shares page shows a cumulative ledger: this month's export is merged into last month's
 * snapshot under `sold_shares/`. So a month that has no new export still has something to publish —
 * the carried snapshot — and the monthly run must not skip the whole chain over the missing export.
 *
 * `workflow.invoke` skips only when *every* path in `skipWhenEmpty` is unbound, which is why the list
 * has to name the base as well. Naming a path the runtime does not declare throws instead of
 * skipping, so the two assertions below belong together.
 */

type WorkflowDoc = {
  version: number;
  tasks: Array<{ id: string; operatorCode: string; params: Record<string, any> }>;
  runtimeParamsSchema: Record<string, any>;
};

function readSeed(fileName: string): WorkflowDoc {
  return JSON.parse(readFileSync(path.join(process.cwd(), 'database/workflows', fileName), 'utf8')) as WorkflowDoc;
}

const monthlySeed = readSeed('gyre-captable-summary-v2.json');
const soldSharesSeed = readSeed('esop-sold-shares-sync.json');

test('the monthly sold-shares invoke skips only when both the export and the carried base are missing', () => {
  const invoke = monthlySeed.tasks.find((task) => task.id === 'invoke_sold_shares_sync');
  assert.ok(invoke, 'the monthly workflow must invoke the sold-shares sync');

  assert.deepEqual(
    invoke.params.skipWhenEmpty,
    ['fileRefs.futu_sold_shares', 'fileRefs.base_sold_shares'],
    "a month without a new export still has last month's snapshot to carry forward",
  );

  // Both paths must be reachable in the payload the operator validates, otherwise the run fails with
  // "skipWhenEmpty refers to an unknown runtime parameter" instead of doing either action.
  assert.equal(invoke.params.runtimeParameters?.fileRefs?.futu_sold_shares?.$fromRuntime, 'fileRefs.sold_shares_futu');
  assert.equal(invoke.params.runtimeParameters?.fileRefs?.base_sold_shares?.$fromRuntime, 'fileRefs.sold_shares_base');

  // The base is injected by the monthly trigger, so the workflow has to declare it as a source.
  const schemaProperties = monthlySeed.runtimeParamsSchema?.fileRefs?.properties ?? {};
  assert.ok(schemaProperties.sold_shares_base, 'the monthly schema must declare the sold-shares base source');
  assert.ok(schemaProperties.sold_shares_futu, 'the monthly schema must declare the sold-shares export source');
});

test('the sold-shares sync writes its snapshot even when the month carried no new export', () => {
  const persist = soldSharesSeed.tasks.find((task) => task.operatorCode === 'dataframe.persist.excel');
  assert.ok(persist, 'the sync must persist a snapshot for the next month to inherit');
  assert.equal(
    persist.params.skipWhenEmpty,
    undefined,
    'the carried snapshot is exactly what this task publishes, so it must not skip an "empty" merge',
  );

  // The merge keeps base values the incoming frame does not carry; that is what makes the carried
  // snapshot identical to last month's instead of a blank file.
  const merge = soldSharesSeed.tasks.find((task) => task.operatorCode === 'dataframe.keyed.merge');
  assert.equal(merge?.params.conflictPolicy, 'increment-wins');
  assert.equal(merge?.params.incomingBlankPolicy, 'preserve');
});

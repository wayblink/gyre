import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { monthlySourcesFromSchemaOrdered } from './sourceSchema.js';

function monthlyWorkflowSchema(): Record<string, unknown> {
  const file = path.join(process.cwd(), 'database', 'workflows', 'gyre-captable-summary-v2.json');
  const doc = JSON.parse(readFileSync(file, 'utf8')) as { runtimeParamsSchema: Record<string, unknown> };
  return doc.runtimeParamsSchema;
}

test('monthly input sources render in the order the workflow definition declares, without ties', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  const visible = sources.filter((source) => !source.hidden);

  assert.deepEqual(
    visible.map((source) => source.label),
    [
      'Control Book Summary',
      'Control Book Detail',
      // The accumulated Series B ledger the run carries over; shown so the operator can see which
      // base this month will merge into (and swap it if the chain ever has to be re-seeded). It sits
      // above the detail export it accumulates.
      'SERIES B Control Book Summary',
      'SERIES B Control Book',
      'Gyre Option Plans Summary',
      'Futu Exercises Summary',
      'Futu Exercise Record',
      // Previous Capitalization Summary sits between these two in `order` but stays hidden: the
      // system injects last month's output itself, so there is nothing for the operator to upload.
      // Futu-only exports: the prefix tells the operator which system the workbook came from.
      'FUTU-Cancel & Restore Summary',
      'FUTU-Cancel & Restore Record',
      // Record pages are refreshed at the end of the monthly run. The Futu view reuses the Futu
      // exercise export above (same workbook, other sheet), so only these two are extra uploads.
      'Shareworks Exercise Record',
      'Futu Sold Shares Record',
      'Shareworks Grant Record',
      'Futu Grant Record',
    ],
  );

  // jsonb does not preserve key order, so a repeated `order` makes the rendered row order
  // arbitrary. Every source must carry a distinct order value.
  const orders = sources.map((source) => source.order);
  assert.equal(new Set(orders).size, orders.length, `duplicate order values: ${orders.join(',')}`);
});

test('last month Capitalization Summary is injected by the system and hidden from the table', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  const byKey = new Map(sources.map((source) => [source.sourceKey, source]));

  const previous = byKey.get('previous_capitalization_summary');
  assert.equal(previous?.hidden, true, 'the source must not be shown: nothing about it is operator input');
  // Still declared, because the run injects it and the history labels it.
  assert.ok(previous, 'the source itself must stay in the schema');
  assert.notEqual(previous?.required, true);
});

test('only sources the operator uploads carry a file-name template', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  const byKey = new Map(sources.map((source) => [source.sourceKey, source]));

  // Files carried over from last month describe themselves through their badge; a template on them
  // would suggest there is a file to go and find.
  for (const sourceKey of [
    'base_control_book',
    'base_futu_exercises',
    'base_series_b',
    'previous_capitalization_summary',
    'base_cancel_restore_report',
  ]) {
    assert.equal(byKey.get(sourceKey)?.fileTemplate, undefined, `${sourceKey} must not have a template`);
  }

  // Everything the operator brings must say which export it is.
  for (const sourceKey of [
    'incremental_control_book',
    'option_plans_summary',
    'series_b',
    'incremental_futu_exercises',
    'incremental_cancel_restore_report',
    'exercise_record_shareworks',
    'sold_shares_futu',
    'shareworks_grants',
    'futu_grants',
  ]) {
    assert.ok(byKey.get(sourceKey)?.fileTemplate?.trim(), `${sourceKey} needs a template`);
  }

  assert.equal(byKey.get('incremental_control_book')?.fileTemplate, 'Control_Books_Detail_Data_DD.MM.YYYY_HH.mm.xlsx');
  assert.equal(
    byKey.get('exercise_record_shareworks')?.fileTemplate,
    'DD-M-YYYY_HH-mm-ss_MDT_!GYRE_Exec_Option_OS.xlsx',
  );
});

test('monthly Futu input sources are labelled for the monthly update flow', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  const byKey = new Map(sources.map((source) => [source.sourceKey, source.label]));

  assert.equal(byKey.get('base_futu_exercises'), 'Futu Exercises Summary');
  assert.equal(byKey.get('incremental_futu_exercises'), 'Futu Exercise Record');
});

test('monthly input sources distinguish required business files from optional inputs', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  const byKey = new Map(sources.map((source) => [source.sourceKey, source]));

  // Business files the operator must always bring: without them the month cannot be computed.
  // `series_b` (SERIES B Control Book) and `incremental_control_book` (Control Book Detail) joined
  // this list on demand: the month's capital structure cannot be stated without the current detail
  // export, and SERIES B is no longer a nice-to-have supplement. A quiet month therefore has to
  // upload the (unchanged) export instead of leaning on last month's base — `assertMonthlyRunInstanceReady`
  // rejects the run with `Missing source binding: <key>` when it is absent.
  for (const sourceKey of ['option_plans_summary', 'series_b', 'incremental_control_book']) {
    assert.equal(byKey.get(sourceKey)?.required, true, `${sourceKey} should be required`);
  }

  // The remaining incremental merges stay optional: a given month may simply have no new export of
  // that kind. Their sub-workflows then fall back to their base alone (an unbound optional source
  // resolves to a declared-but-empty dataframe), so a missing file must not block the run.
  for (const sourceKey of ['incremental_futu_exercises', 'incremental_cancel_restore_report']) {
    assert.equal(byKey.get(sourceKey)?.required, false, `${sourceKey} should be optional`);
    assert.equal(byKey.get(sourceKey)?.hidden, false, `${sourceKey} should stay visible`);
  }

  for (const sourceKey of [
    'base_control_book',
    'base_futu_exercises',
    'base_series_b',
    'base_cancel_restore_report',
    'previous_capitalization_summary',
  ]) {
    assert.equal(byKey.get(sourceKey)?.required, false, `${sourceKey} should remain optional`);
  }

  assert.equal(byKey.get('base_control_book')?.optionalCategory, 'inherit');
  assert.equal(byKey.get('base_futu_exercises')?.optionalCategory, 'inherit');
  assert.equal(byKey.get('base_series_b')?.optionalCategory, 'inherit');
  assert.equal(byKey.get('previous_capitalization_summary')?.optionalCategory, 'inherit');
  assert.equal(byKey.get('base_cancel_restore_report')?.optionalCategory, 'inherit');

  // The Series B ledger base is carried over by the system but surfaced, unlike the hidden
  // Capitalization Summary: it is a workbook the operator may need to inspect or re-seed.
  assert.equal(byKey.get('base_series_b')?.hidden, false, 'the Series B base is a visible inherit row');
  // A required source must not still be tagged as an optional supplement.
  assert.equal(byKey.get('series_b')?.optionalCategory, undefined);
  assert.equal(byKey.get('futu_grants')?.optionalCategory, 'supplement');
});

test('the monthly workflow no longer reads a 2025 BC Subplan Transfer input', () => {
  const sources = monthlySourcesFromSchemaOrdered(monthlyWorkflowSchema());
  assert.equal(
    sources.some((source) => source.sourceKey === 'bc_subplan_transfer'),
    false,
    'the BC Subplan transfer export was retired: the monthly page must not offer it',
  );

  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'gyre-captable-summary-v2.json'), 'utf8'),
  ) as { tasks: Array<Record<string, unknown>> };
  const taskIds = workflow.tasks.map((candidate) => String(candidate.id));
  assert.equal(taskIds.includes('extract_bc_subplan_transfer'), false);
  assert.equal(taskIds.includes('calc_bc_subplan_cancelled'), false);

  // The BC Subplan numbers in the Capitalization Summary come from the Control Book itself
  // (`Omnibus Inc…Pl…` rows) and stay: only the separate transfer export and its option-cancelled
  // cross-check are gone.
  const controlMetrics = workflow.tasks.find((candidate) => candidate.id === 'calc_control_book_metrics') as
    { params?: { sql?: string } } | undefined;
  assert.match(controlMetrics?.params?.sql ?? '', /Ominibus Inc%Pl%/);
  assert.match(controlMetrics?.params?.sql ?? '', /bc_subplan_transfer_control_book/);
  const optionMetrics = workflow.tasks.find((candidate) => candidate.id === 'calc_option_metrics') as
    { inputs?: unknown; params?: { sql?: string } } | undefined;
  assert.equal(JSON.stringify(optionMetrics?.inputs ?? {}).includes('bc_subplan'), false);
  assert.doesNotMatch(optionMetrics?.params?.sql ?? '', /bc_subplan_cancelled_adjustment/);
});

test('CapTable workflow derives Series B Preferred Stock from the Read SERIES B child workflow', () => {
  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'gyre-captable-summary-v2.json'), 'utf8'),
  ) as {
    version: number;
    runtimeParamsSchema: Record<string, any>;
    runtimeParamsDefaults: Record<string, any>;
    tasks: Array<Record<string, any>>;
  };
  assert.ok(workflow.version >= 12);
  assert.equal(workflow.runtimeParamsSchema.monthUnderscore.type, 'string');
  const planSummaryInvoke = workflow.tasks.find((task) => task.id === 'invoke_plan_summary_sync');
  assert.equal(planSummaryInvoke?.operatorCode, 'workflow.invoke');
  assert.equal(planSummaryInvoke?.params?.workflowCode, 'plan-summary-sync');
  assert.equal(
    workflow.tasks.some((task) => task.id === 'aggregate_plan_summary' || task.id === 'persist_plan_summary'),
    false,
  );
  assert.equal(workflow.runtimeParamsSchema.fixedValues.properties.seriesBPreferredStock, undefined);
  assert.equal(workflow.runtimeParamsDefaults.fixedValues?.seriesBPreferredStock, undefined);
  const businessInputs = workflow.tasks.find((task) => task.id === 'calc_business_inputs');
  assert.match(businessInputs?.params?.sql ?? '', /series_b_preferred_stock/);
  assert.equal(JSON.stringify(businessInputs?.inputs ?? {}).includes('calculate_series_b_preferred_stock'), true);
  const seriesBCalculation = workflow.tasks.find((task) => task.id === 'calculate_series_b_preferred_stock');
  assert.match(seriesBCalculation?.params?.sql ?? '', /\* 5/);
  const summary = workflow.tasks.find((task) => task.id === 'build_capitalization_summary');
  assert.match(summary?.params?.sql ?? '', /Series B Preferred Stock/);
});

test('Plan Summary overrides BC Subplan Cancelled from the dated cancel/restore report', () => {
  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'plan-summary-metrics.json'), 'utf8'),
  ) as { version: number; tasks: Array<Record<string, any>> };
  assert.ok(workflow.version >= 2);
  const readReport = workflow.tasks.find((task) => task.id === 'invoke_cancel_restore_report');
  assert.equal(readReport?.operatorCode, 'workflow.invoke');
  assert.equal(readReport?.params?.workflowCode, 'gyre-therapeutics-cancel-restore-incremental-merge');
  const calculate = workflow.tasks.find((task) => task.id === 'calculate_cancel_restore_cancelled');
  assert.match(calculate?.params?.sql ?? '', /\[变更日期\]/);
  assert.match(calculate?.params?.sql ?? '', /\[数量\]/);
  assert.match(calculate?.params?.sql ?? '', /\[变更类型\]/);
  assert.match(calculate?.params?.sql ?? '', /已归属到期失效/);
  assert.match(calculate?.params?.sql ?? '', /wf_month_key\(\[变更日期\]\) <= \{constants\.workflowMonth\}/);
  // The ledger's 所属计划 is the Futu master plan name (2023 OMNIBUS INCENTIVE PLAN), but the rows are
  // the 2025-11-20 BC Subplan grants. Matching the text put the total on GYRE 2023 Omnibus by mistake.
  assert.match(calculate?.params?.sql ?? '', /GYRE 2025 BC Subplan/);
  assert.doesNotMatch(calculate?.params?.sql ?? '', /所属计划/);
  assert.equal(calculate?.inputs?.plans?.from, 'invoke_option_plans_summary');
  const aggregate = workflow.tasks.find((task) => task.id === 'aggregate_plan_summary');
  assert.equal(aggregate?.inputs?.input1?.from, 'union_plan_summary_inputs');
  assert.match(aggregate?.params?.sql ?? '', /category_for_grouping = 'cancel_restore'/);
  // An overridden cancellation has to move the outstanding with it: never copy the workbook row.
  assert.match(aggregate?.params?.sql ?? '', /granted \+ exercised \+ cancelled as outstanding/);
  assert.doesNotMatch(aggregate?.params?.sql ?? '', /'Awards Outstanding'/);
});

test('Plan Summary only files the shared plan metrics', () => {
  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'plan-summary-sync.json'), 'utf8'),
  ) as { version: number; tasks: Array<Record<string, any>> };
  assert.ok(workflow.version >= 8);
  const invoke = workflow.tasks.find((task) => task.id === 'invoke_plan_summary_metrics');
  assert.equal(invoke?.operatorCode, 'workflow.invoke');
  assert.equal(invoke?.params?.workflowCode, 'plan-summary-metrics');
  assert.equal(invoke?.params?.outputTaskId, 'aggregate_plan_summary');
  const persist = workflow.tasks.find((task) => task.id === 'persist_plan_summary_file');
  assert.equal(persist?.inputs?.input1?.from, 'invoke_plan_summary_metrics');
  assert.equal(
    workflow.tasks.some((task) => task.id === 'aggregate_plan_summary'),
    false,
  );
});

test('the monthly workflow feeds the same recalculated metrics to its option total', () => {
  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'gyre-captable-summary-v2.json'), 'utf8'),
  ) as { version: number; tasks: Array<Record<string, any>> };
  assert.ok(workflow.version >= 62);
  const metrics = workflow.tasks.find((task) => task.id === 'invoke_plan_summary_metrics');
  assert.equal(metrics?.operatorCode, 'workflow.invoke');
  assert.equal(metrics?.params?.workflowCode, 'plan-summary-metrics');
  assert.equal(metrics?.params?.outputTaskId, 'aggregate_plan_summary');
  const planSummary = workflow.tasks.find((task) => task.id === 'invoke_plan_summary_sync');
  assert.equal(planSummary?.inputs?.input1?.from, 'invoke_plan_summary_metrics');
  assert.deepEqual(planSummary?.params?.inputMappings, [
    { inputSlot: 'input1', taskId: 'invoke_plan_summary_metrics' },
  ]);
  const optionMetrics = workflow.tasks.find((task) => task.id === 'calc_option_metrics');
  assert.equal(optionMetrics?.inputs?.summary?.from, 'invoke_plan_summary_metrics');
  assert.match(optionMetrics?.params?.sql ?? '', /sum\(s\.outstanding\)/);
});

test('Cancel and restore merge keeps all rows and defers month filtering to Plan Summary', () => {
  const workflow = JSON.parse(
    readFileSync(
      path.join(process.cwd(), 'database', 'workflows', 'gyre-therapeutics-cancel-restore-incremental-merge.json'),
      'utf8',
    ),
  ) as { tasks: Array<Record<string, any>> };
  const project = workflow.tasks.find((task) => task.id === 'project_incremental_cancel_restore_report');
  assert.doesNotMatch(project?.params?.sql ?? '', /wf_month_key/);
  assert.match(project?.params?.sql ?? '', /创建编号/);
  const merge = workflow.tasks.find((task) => task.id === 'merge_cancel_restore_report');
  assert.match(merge?.params?.sql ?? '', /创建编号/);
  assert.match(merge?.description ?? '', /幂等/);
  const persist = workflow.tasks.find((task) => task.id === 'persist_cancel_restore_base');
  assert.equal(persist?.params?.folderPrefix, 'ledger/cancel-restore');
  assert.equal(persist?.params?.fileNameSuffix?.$fromRuntime, 'monthUnderscore');
});

test('the monthly workflow no longer duplicates the cancel & restore ledger', () => {
  const workflow = JSON.parse(
    readFileSync(path.join(process.cwd(), 'database', 'workflows', 'gyre-captable-summary-v2.json'), 'utf8'),
  ) as { tasks: Array<Record<string, any>>; runtimeParamsSchema: Record<string, any> };
  assert.ok(
    !workflow.tasks.some((task) => task.id === 'invoke_cancellation_record_sync'),
    'the retired record-sync chain must not run again',
  );
  const fileRefs = workflow.runtimeParamsSchema?.fileRefs?.properties ?? {};
  assert.ok(
    !('cancellation_record_base' in fileRefs),
    "the retired chain's base input must not linger in the monthly schema",
  );
  // The merge still runs, inside Plan Summary: one ledger, one folder.
  const planSummary = workflow.tasks.find((task) => task.id === 'invoke_plan_summary_sync');
  assert.ok(planSummary, 'Plan Summary keeps producing the merged ledger');
});

test('the cancellation page reads the shared cancel & restore merge', () => {
  const dataPages = readFileSync(path.join(process.cwd(), 'src/server/routes/dataPages.ts'), 'utf8');
  assert.match(dataPages, /CANCEL_RESTORE_MERGE_WORKFLOW_CODE = 'gyre-therapeutics-cancel-restore-incremental-merge'/);
  assert.match(dataPages, /taskId: 'persist_cancel_restore_base'/);
  assert.match(dataPages, /readProductFileSheetByLogicalPath/);
  const workflowDefinitions = readFileSync(
    path.join(process.cwd(), 'src/server/esopWorkflow/workflowDefinitions.ts'),
    'utf8',
  );
  assert.match(workflowDefinitions, /'cancellation-record': \{/);
  assert.match(workflowDefinitions, /workflowCode: 'gyre-therapeutics-cancel-restore-incremental-merge'/);
});

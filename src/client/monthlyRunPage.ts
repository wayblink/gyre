import type {
  MonthlyRunHistoryRecord,
  MonthlyRunInheritedSourceFile,
  MonthlyRunInstanceRecord,
  MonthlyRunInstanceUpsertRequest,
  MonthlyRunSourceConfigResponse,
  MonthlyRunSourceDefinition,
  MonthlyRunSourceBinding,
  MonthlyRunSourceSheetField,
  MonthlyRunTriggerRequest,
  MonthlyRunTriggerResponse,
  ProductFileDetail,
  ProductFileRecord,
  ProductFileSheetSummary,
  ProductFileSummary,
  WorkflowExecutionTaskState,
  WorkflowRunRecord,
} from '../shared/types.js';
import { isWorkflowRunTerminalStatus } from '../shared/workflowRunStatus.js';
import { ledgerFolder, monthInputFolder as sharedMonthInputFolder } from '../shared/productPaths.js';
import { MONTHLY_INHERITED_BASE_FOLDERS, type MonthlyInheritedBaseSource } from '../shared/monthlySourcePaths.js';
import type { ConfirmActionFn, NotifyFn } from './uiFeedback.js';
import { createWorkflowRunClient } from './workflow/runClient.js';
import type { AppLanguage } from './i18n.js';
import { createTexts, type TextKey } from './texts.js';

const monthlyRunText = createTexts('monthlyRun');
import { UploadHttpError, uploadFormDataWithProgress } from './uploadProgress.js';

type DomGetter = <T extends HTMLElement>(id: string) => T;

type MonthlyRunPageDeps = {
  el: DomGetter;
  api: <T>(url: string, options?: RequestInit) => Promise<T>;
  escapeHtml: (text: unknown) => string;
  formatDateTime: (value: string) => string;
  refreshProductFiles: (options?: { force?: boolean }) => Promise<ProductFileSummary[]>;
  refreshSummary: (month: string) => Promise<unknown>;
  openProductFile: (fileId: number) => Promise<void> | void;
  notify: NotifyFn;
  confirmAction: ConfirmActionFn;
  getLanguage?: () => AppLanguage;
  onMonthChanged?: (month: string) => void;
  onPlanStatusChanged?: () => void | Promise<void>;
};

type SourceDraftBindings = Record<string, MonthlyRunSourceBinding | null>;
type SourceSheetSummaryState = {
  sheets: ProductFileSheetSummary[];
  loading: boolean;
  errorMessage: string | null;
};

/** The instance endpoint answers with the month's bindings plus the files the system inherits. */
type MonthlyRunInstanceResponse = {
  instance: MonthlyRunInstanceRecord;
  inheritedSources: MonthlyRunInheritedSourceFile[];
};

/**
 * What the uploaded-file cell needs to render. Inherited files can lack a product-files row (the
 * base was deleted after the run), so the id is nullable and the cell falls back to plain text.
 */
type DisplayFile = { id: number | null; originalName: string; displayName?: string | null; createdAt?: string };

const sourceFileNameMatchers: Record<string, string[]> = {
  base_control_book: ['eq control book'],
  base_futu_exercises: ['futu exercises'],
  base_cancel_restore_report: ['cancel restore', '取消与恢复'],
  base_series_b: ['seriesb control book base'],
  sold_shares_base: ['futu sold shares base'],
  grant_record_futu_base: ['futu grants base'],
  grant_record_shareworks_base: ['shareworks grants base'],
  exercise_record_futu_base: ['futu exercises base'],
  exercise_record_shareworks_base: ['shareworks exec base'],
  // "Control_Books" alone matches every export name variant (Control_Books_10 月 Common,
  // Control_Books_10.11.2026_14.15, Control_Books_Detail_Data...); the EQ base is "eq control book".
  incremental_control_book: ['control books', 'detail data', '27591'],
  option_plans_summary: ['option plans summary', 'gyre option plans summary sl', 'gyre cap table', 'cap table'],
  options_os_detail_by_plan: ['options os detail by plan', 'options os detail'],
};

/** Inherited monthly inputs live in the same ledger folders the server reads. */
const monthlySourceDedicatedFolders = Object.fromEntries(
  Object.entries(MONTHLY_INHERITED_BASE_FOLDERS).map(([sourceKey, domain]) => [sourceKey, ledgerFolder(domain)]),
) as Record<MonthlyInheritedBaseSource, string>;

function isInheritedBaseSource(sourceKey: string): sourceKey is MonthlyInheritedBaseSource {
  return Object.prototype.hasOwnProperty.call(MONTHLY_INHERITED_BASE_FOLDERS, sourceKey);
}

/** The folder without its trailing slash, for display and for uploads (the picker keeps the slash). */
export function monthlyRunSourceFolderLabel(folder: string): string {
  return folder.replace(/\/+$/, '');
}

export function monthlyRunSourceFolders(sourceKey: string | null | undefined, month?: string | null): string[] {
  const dedicated =
    sourceKey && isInheritedBaseSource(sourceKey) ? monthlySourceDedicatedFolders[sourceKey] : undefined;
  if (dedicated) return [`${dedicated}/`];
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return [];
  // Single convention: every monthly input lives under input/<month>. Files left in bare
  // `<month>/` folders are migrated by tools/migrateProductPaths.ts.
  return [`${sharedMonthInputFolder(month)}/`];
}

export const sourcePurposeEnglish: Record<string, string> = {
  base_control_book: 'Prior month full EQ Control Book; base for the incremental merge.',
  incremental_control_book: 'Current month Control Book detail, merged into the base.',
  series_b:
    "Shareholder-level Series B ledger: this month's detail is merged into the carried base by As of Date + Account Number; (Shares Issued − Shares Retired) × 5 gives Series B Preferred Stock.",
  base_series_b:
    "Prior month Series B shareholder ledger, carried over automatically; the first month seeds it from that month's detail export (not shown on the page).",
  option_plans_summary: 'Per-plan outstanding and available share totals.',
  base_futu_exercises:
    'Prior month full Futu BCI Exercises base for the incremental merge; normally carried over from last month, but can be set manually.',
  incremental_futu_exercises: 'Current month Futu exercise detail, merged by exercise order number.',
  bc_subplan_transfer:
    'Optional transfer/vesting detail that fills in cancellations the Option Plans Summary has not reflected; can be taken from the same-named sheet in the cap table. Without it the check is skipped and the run continues.',
  previous_capitalization_summary:
    'Auto-supplied prior Capitalization Summary, used to validate this month Last Month.',
  base_cancel_restore_report: 'Prior month full cancel & restore base, carried forward from last month’s merge.',
  incremental_cancel_restore_report:
    'Current month cancel & restore report (increment or full), merged by creation ID.',
  exercise_record_shareworks: 'Shareworks exec option export; refreshes the Exercise Record page (Shareworks view).',
  sold_shares_futu: 'Futu sold-shares export; refreshes the Sold Shares page.',
  shareworks_grants: 'Shareworks options OS detail export; refreshes the Grant Record page (Shareworks view).',
  futu_grants: 'Futu grant export; refreshes the Grant Record page (Futu view).',

  // Bases are injected by the monthly trigger (last snapshot before this month), never uploaded; the
  // English UI still needs a purpose for them so it does not fall back to the Chinese description.
  sold_shares_base: 'Previous month sold-shares snapshot, merged with this month for the cumulative view.',
  grant_record_futu_base: 'Previous month Futu grant snapshot, merged with this month for the cumulative view.',
  grant_record_shareworks_base:
    'Previous month Shareworks grant snapshot, merged with this month for the cumulative view.',
  exercise_record_futu_base: 'Previous month Futu exercise snapshot, merged with this month for the cumulative view.',
  exercise_record_shareworks_base:
    'Previous month Shareworks exercise snapshot, merged with this month for the cumulative view.',
};

/**
 * Renderers that live outside the page initializer cannot reach `deps.escapeHtml`, and the values
 * here come from the DB workflow schema, so they must still be escaped.
 */
function escapeTemplateText(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * File-name pattern for a monthly input, shown under its purpose so operators know which export to
 * upload. Patterns come from the DB workflow schema (`fileTemplate`); the wording of the label is
 * the only thing that differs per language, so the template itself is never translated.
 *
 * Untemplated sources render nothing: those are the ones the system carries over itself, whose
 * badge already says so, and inventing a file name for them only suggests there is something to go
 * and find.
 *
 * The pattern is split into the collapsed trigger and the panel it reveals, because the table puts
 * them in different grid cells; both read the same `fileTemplate` through `readFileTemplate`.
 */
function readFileTemplate(
  source: MonthlyRunSourceDefinition,
  t: (key: 'fileTemplateLabel') => string,
): { label: string; key: string; pattern: string } | null {
  const pattern = source.fileTemplate?.trim();
  if (!pattern) return null;
  return {
    label: t('fileTemplateLabel'),
    key: escapeTemplateText(source.sourceKey),
    pattern: escapeTemplateText(pattern),
  };
}

export function sourceFileNameTrigger(
  source: MonthlyRunSourceDefinition,
  t: (key: 'fileTemplateLabel') => string,
  variant: 'icon' | 'text' = 'icon',
): string {
  const template = readFileTemplate(source, t);
  if (!template) return '';
  const { label, key, pattern } = template;
  if (variant === 'text') {
    // In the configuration card the expected file name is useful next to the source title, so it is
    // shown as text (click to expand the full pattern) instead of a bare icon.
    return `<button type="button" class="source-file-template__trigger source-file-template__trigger--text" data-source-template-toggle="${key}" aria-label="${label}: ${pattern}" title="${label}" aria-expanded="false">${pattern}</button>`;
  }
  // Collapsed behind an icon: a pill on every row made the table noisy, and the pattern is only
  // needed while the operator is looking for the file.
  return `<button type="button" class="source-file-template__trigger" data-source-template-toggle="${key}" aria-label="${label}: ${pattern}" title="${label}" aria-expanded="false">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"></path><path d="M14 3v5h5"></path><path d="M9 13h6"></path><path d="M9 17h4"></path></svg>
    </button>`;
}

export function sourceFileNameBody(
  source: MonthlyRunSourceDefinition,
  t: (key: 'fileTemplateLabel') => string,
): string {
  const template = readFileTemplate(source, t);
  if (!template) return '';
  const { label, key, pattern } = template;
  return `<span class="source-file-template__body hidden" data-source-template-body="${key}">
      <span class="source-file-template__label">${label}</span>
      <code class="source-file-template__pattern">${pattern}</code>
    </span>`;
}

/**
 * Wire the file-name pattern icons inside `root`.
 *
 * The panel is looked up from the clicked button's own block, not from the document: the table row
 * and the configuration card render the same `data-source-template-*` keys for one source, and a
 * document-wide lookup would always hit whichever came first in the DOM and toggle the wrong panel.
 */
function bindSourceTemplateToggles(root: ParentNode | null): void {
  root?.querySelectorAll<HTMLButtonElement>('[data-source-template-toggle]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const block = button.closest('.source-description-inline, .monthly-run-source-card');
      const body = block?.querySelector<HTMLElement>('[data-source-template-body]');
      if (!body) return;
      const willOpen = body.classList.contains('hidden');
      // One open at a time: several expanded patterns push the layout apart.
      root?.querySelectorAll<HTMLElement>('[data-source-template-body]').forEach((other) => {
        other.classList.add('hidden');
      });
      root?.querySelectorAll<HTMLButtonElement>('[data-source-template-toggle]').forEach((other) => {
        other.setAttribute('aria-expanded', 'false');
      });
      body.classList.toggle('hidden', !willOpen);
      button.setAttribute('aria-expanded', String(willOpen));
    });
  });
}

function sourceDescription(source: MonthlyRunSourceDefinition, language: AppLanguage): string {
  if (language === 'en-US') return sourcePurposeEnglish[source.sourceKey] ?? source.description;
  return source.description;
}

/**
 * Version of the monthly workflow definition (DB table `workflow_definitions.version`) this Monthly
 * Update page was built against. The definition itself lives in the database only (see CLAUDE.md);
 * the version pinned here is the guard that keeps the page and the definition in sync: whenever the
 * DB definition changes (new/renamed/removed input sources, different constants), bump its version
 * and this constant together. A mismatch blocks the page and the run instead of silently rendering
 * inputs the workflow no longer reads.
 */
export const MONTHLY_WORKFLOW_VERSION = 77;

/**
 * Compares the workflow definition version reported by the API against the version this page was
 * built against. Returns the mismatch details (or null when they match) so callers can surface a
 * bilingual error message.
 */
export function monthlyWorkflowVersionMismatch(
  actualVersion: unknown,
  expectedVersion: number = MONTHLY_WORKFLOW_VERSION,
): { expected: number; actual: number } | null {
  const actual = Number(actualVersion);
  if (Number.isInteger(actual) && actual === expectedVersion) return null;
  return { expected: expectedVersion, actual: Number.isInteger(actual) ? actual : 0 };
}

// The 5 remaining monthly fixed values, maintained per-month (each month inherits the prior month's values).
// Labels mirror the workflow constants so the Monthly Update page and workflow stay in sync.
export const MONTHLY_FIXED_VALUE_DEFS: ReadonlyArray<{
  key: string;
  label: { 'zh-CN': string; 'en-US': string };
  description: { 'zh-CN': string; 'en-US': string };
}> = [
  {
    key: 'optionsOutstandingCullgen',
    label: { 'zh-CN': 'Options Outstanding - Cullgen', 'en-US': 'Options Outstanding - Cullgen' },
    description: {
      'zh-CN': 'Cullgen 已授予并发行、但尚未行权的期权数。作为固定项计入 Total Fully Diluted。',
      'en-US':
        'Cullgen options that are granted and issued but not yet exercised. Added as a fixed term to Total Fully Diluted.',
    },
  },
  {
    key: 'optionsAvailableCullgen',
    label: { 'zh-CN': 'Options Available - Cullgen', 'en-US': 'Options Available - Cullgen' },
    description: {
      'zh-CN': 'Cullgen 期权池中尚未授予、可供未来发放的额度。作为固定项计入 Total Fully Diluted。',
      'en-US':
        'Cullgen options still available in the pool for future grants. Added as a fixed term to Total Fully Diluted.',
    },
  },
  {
    key: 'warrantsConvertiblePreferred',
    label: { 'zh-CN': 'Warrants for Convertible Preferred Stock', 'en-US': 'Warrants for Convertible Preferred Stock' },
    description: {
      'zh-CN': '随可转换优先股发行的认股权证数。作为固定项计入 Total Fully Diluted。',
      'en-US':
        'Warrants issued alongside the convertible preferred stock. Added as a fixed term to Total Fully Diluted.',
    },
  },
  {
    key: 'cullgenCommonStock',
    label: { 'zh-CN': 'Cullgen Common Stock', 'en-US': 'Cullgen Common Stock' },
    description: {
      'zh-CN':
        'Cullgen 已发行普通股总数的对账基准。与 EQ Control Book 的 Agr. & Pl. of Merger 行（同样按 As of Date 截断）比对，不一致会阻断运行。合并发生前（2026-05 之前）该值为 0，属合法值。',
      'en-US':
        'Reconciliation baseline for total Cullgen common stock issued, compared against the EQ Control Book Agr. & Pl. of Merger row (also truncated at As of Date); a mismatch blocks the run. Before the merger (prior to 2026-05) the value is 0, which is valid.',
    },
  },
  {
    key: 'gyre2023ChinaSubplanTotal',
    label: { 'zh-CN': 'Gyre 2023 China SubPlan Total', 'en-US': 'Gyre 2023 China SubPlan Total' },
    description: {
      'zh-CN':
        'Gyre 2023 中国子计划期权总数的对账基准。与 EQ Control Book 的 Equity Inc.Sub-Pl. Futu Network Technology 行（同样按 As of Date 截断）比对，不一致会阻断运行。该行出现前（2024-07 之前）该值为 0，属合法值。',
      'en-US':
        'Reconciliation baseline for the Gyre 2023 China sub-plan option total, compared against the EQ Control Book Equity Inc.Sub-Pl. Futu Network Technology row (also truncated at As of Date); a mismatch blocks the run. Before that row exists (prior to 2024-07) the value is 0, which is valid.',
    },
  },
];

/**
 * Parses a monthly constant input, returning null only when there is no number at all.
 *
 * 0 is a legitimate value, not a gap: Cullgen common stock is 0 for every month before the merger
 * (the `Agr. & Pl. of Merger` row only appears at 2026-05), and the same is true of the SubPlan total
 * before 2024-07. Blank, negative and non-numeric input is still rejected.
 */
export function parseMonthlyConstantValue(raw: string): number | null {
  const text = raw.replace(/[, ]/g, '').trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeCandidateText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_.!]+/g, ' ')
    .replace(/[-–—]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function productFileCandidateName(file: Pick<ProductFileSummary, 'displayName' | 'originalName'>): string {
  return file.displayName || file.originalName;
}

/** Sheet fields a source declares; sources without the array keep the legacy single `sheet` field. */
export function resolveMonthlySourceSheetFields(
  source: Pick<MonthlyRunSourceDefinition, 'sheetFields' | 'defaultSheetName'>,
): MonthlyRunSourceSheetField[] {
  if (source.sheetFields?.length) return source.sheetFields;
  const fallback = String(source.defaultSheetName ?? '').trim();
  return fallback ? [{ key: 'sheet', label: 'Sheet', defaultSheetName: fallback }] : [];
}

/** Default values for every sheet field of a source, keyed by field. */
export function defaultSheetNamesForSource(
  source: Pick<MonthlyRunSourceDefinition, 'sheetFields' | 'defaultSheetName'>,
): Record<string, string> {
  return Object.fromEntries(
    resolveMonthlySourceSheetFields(source).map((field) => [field.key, field.defaultSheetName]),
  );
}

export function getMonthlyRunSheetNameOptions(params: {
  bindingSheetName?: string | null;
  defaultSheetName?: string | null;
  sheets: ReadonlyArray<ProductFileSheetSummary>;
}): { selectedSheetName: string; options: string[] } {
  const options = params.sheets.map((sheet) => sheet.sheetName.trim()).filter((sheetName) => sheetName.length > 0);
  const selectedSheetName = params.bindingSheetName?.trim() || params.defaultSheetName?.trim() || options[0] || '';
  if (selectedSheetName && !options.some((sheetName) => sheetName === selectedSheetName)) {
    return { selectedSheetName, options: [selectedSheetName, ...options] };
  }
  return { selectedSheetName, options };
}

export function getMonthlyRunSourceSheetControlModel(params: {
  allowSheetNameOverride?: boolean;
  binding: MonthlyRunSourceBinding | null;
  defaultSheetName?: string | null;
  sheets: ReadonlyArray<ProductFileSheetSummary>;
}): { fileId: number; selectedSheetName: string; options: string[] } | null {
  if (!params.allowSheetNameOverride || !params.binding?.fileId) return null;
  return {
    fileId: params.binding.fileId,
    ...getMonthlyRunSheetNameOptions({
      bindingSheetName: params.binding.sheetName,
      defaultSheetName: params.defaultSheetName,
      sheets: params.sheets,
    }),
  };
}

export function retainAvailableSourceBindings(
  bindings: Record<string, MonthlyRunSourceBinding>,
  availableFiles: ReadonlyArray<Pick<ProductFileSummary, 'id' | 'logicalPath'>>,
): Record<string, MonthlyRunSourceBinding> {
  if (availableFiles.length === 0) return bindings;
  return Object.fromEntries(
    Object.entries(bindings).filter(([, binding]) => availableFiles.some((file) => isFileForBinding(file, binding))),
  );
}

/**
 * Fill a binding's sheet from the source's configured default.
 *
 * A binding saved before a source declared `allowSheetNameOverride` (or one saved by the upload
 * path before defaults existed) carries `sheetName: null`. The selector already *shows* the default
 * in that case, but the run guard reads `sheetName` and would refuse to start — so the fallback has
 * to reach the binding itself, not just the dropdown. The workflow would have worked anyway (the
 * consuming task has the same `$default.sheet`), which is exactly why refusing was wrong.
 */
export function applyDefaultSourceSheets<
  T extends Pick<MonthlyRunSourceDefinition, 'sourceKey' | 'defaultSheetName' | 'sheetFields'>,
>(
  sourceDefinitions: ReadonlyArray<T>,
  bindings: Record<string, MonthlyRunSourceBinding>,
): Record<string, MonthlyRunSourceBinding> {
  const fieldsBySource = new Map(
    sourceDefinitions.map((source) => [source.sourceKey, resolveMonthlySourceSheetFields(source)]),
  );
  return Object.fromEntries(
    Object.entries(bindings).map(([sourceKey, binding]) => {
      const fields = fieldsBySource.get(sourceKey) ?? [];
      if (!fields.length) return [sourceKey, binding];
      const saved = binding.sheetNames ?? {};
      const sheetNames: Record<string, string> = {};
      fields.forEach((field, index) => {
        const value = String(saved[field.key] ?? (index === 0 ? (binding.sheetName ?? '') : '')).trim();
        sheetNames[field.key] = value || field.defaultSheetName;
      });
      return [sourceKey, { ...binding, sheetNames, sheetName: sheetNames[fields[0].key] }];
    }),
  );
}

/** What a source still needs before a run can start. */
export type IncompleteMonthlySource = {
  sourceKey: string;
  label: string;
  /** `file`: no input file bound. `sheet`: a file is bound but no sheet is chosen. */
  missing: 'file' | 'sheet';
};

/**
 * The first source that blocks a run, or null when the configuration is complete.
 *
 * Shared by the source modal's save and the run button so both report the same thing: a bare
 * "complete source configuration" tells the operator nothing about which of ten inputs is at fault.
 */
export function findIncompleteMonthlySource<
  T extends Pick<
    MonthlyRunSourceDefinition,
    'sourceKey' | 'label' | 'required' | 'allowSheetNameOverride' | 'defaultSheetName'
  >,
>(
  sourceDefinitions: ReadonlyArray<T>,
  bindings: Record<string, MonthlyRunSourceBinding | null | undefined>,
): IncompleteMonthlySource | null {
  for (const source of sourceDefinitions) {
    const binding = bindings[source.sourceKey];
    if (source.required && !binding?.fileId) {
      return { sourceKey: source.sourceKey, label: source.label, missing: 'file' };
    }
    // A source with a configured default never blocks on a missing sheet: the default is the answer.
    // Only a source with nothing to fall back to needs the operator to pick one.
    if (
      source.allowSheetNameOverride &&
      binding?.fileId &&
      !binding.sheetName?.trim() &&
      !source.defaultSheetName?.trim()
    ) {
      return { sourceKey: source.sourceKey, label: source.label, missing: 'sheet' };
    }
  }
  return null;
}

export function getMonthlyRunModalSourceDefinitions<T extends Pick<MonthlyRunSourceDefinition, 'sourceKey'>>(
  sourceDefinitions: ReadonlyArray<T>,
  activeSourceKey?: string | null,
): T[] {
  if (!activeSourceKey) return [...sourceDefinitions];
  return sourceDefinitions.filter((source) => source.sourceKey === activeSourceKey);
}

export function getMonthlyRunFileCandidatesForSource<
  T extends Pick<ProductFileSummary, 'id' | 'displayName' | 'originalName'> & { logicalPath?: string | null },
>(
  sourceKey: string,
  files: ReadonlyArray<T>,
  currentFileId?: number | null,
  currentFileKey?: string | null,
  month?: string | null,
): T[] {
  // Inherited bases are scoped to their ledger folder and exact filename family; raw monthly inputs
  // are scoped to the current month's input folder.
  const folderPrefixes = monthlyRunSourceFolders(sourceKey, month);
  const scoped = folderPrefixes.length
    ? files.filter((file) => {
        const key = normalizedFileKey(file.logicalPath);
        return folderPrefixes.some((prefix) => key.startsWith(prefix));
      })
    : [...files];
  const currentBinding = currentFileId
    ? { fileId: currentFileId, logicalPath: currentFileKey ?? null, fileKey: currentFileKey ?? null }
    : null;
  const matchers = sourceFileNameMatchers[sourceKey];
  const normalizedMatchers = matchers?.map(normalizeCandidateText) ?? [];
  const matchingFiles = normalizedMatchers.length
    ? scoped.filter((file) => {
        const name = normalizeCandidateText(productFileCandidateName(file));
        if (sourceKey === 'option_plans_summary' && name.includes('options os detail')) return false;
        return normalizedMatchers.some((matcher) => name.includes(matcher));
      })
    : scoped;
  // Fall back to the whole scoped folder when nothing matches by name, so the folder still limits choice.
  const result =
    matchingFiles.length || (isInheritedBaseSource(sourceKey) && normalizedMatchers.length) ? matchingFiles : scoped;
  // Inherited snapshots are business history, not an upload log: order by the month encoded in the
  // filename (newest first), regardless of when the file happened to be uploaded or copied.
  if (isInheritedBaseSource(sourceKey)) {
    const snapshotMonth = (file: T) =>
      /_(\d{4})_(\d{2})\.xlsx$/i
        .exec(file.logicalPath ?? '')
        ?.slice(1)
        .join('-') ?? '';
    result.sort((a, b) => snapshotMonth(b).localeCompare(snapshotMonth(a)) || String(b.id).localeCompare(String(a.id)));
  }
  // Always keep the already-configured file, even if it now lives outside the scoped folder.
  if (currentBinding && !result.some((file) => isFileForBinding(file, currentBinding))) {
    const currentFile = files.find((file) => isFileForBinding(file, currentBinding));
    if (currentFile) return [...result, currentFile];
  }
  return result;
}

function sourceBindingsFromInstance(
  instance: MonthlyRunInstanceRecord | null,
): Record<string, MonthlyRunSourceBinding> {
  // A failed/empty instance response used to take the whole page down on `instance.sources`.
  if (!instance?.sources) return {};
  return Object.fromEntries(
    Object.entries(instance.sources)
      .filter(([, value]) => typeof value.fileId === 'number' && value.fileId > 0)
      .map(([sourceKey, value]) => [
        sourceKey,
        {
          fileId: value.fileId as number,
          logicalPath: value.logicalPath ?? null,
          fileKey: value.logicalPath ?? null,
          sheetName: value.sheetName,
          sheetNames: value.sheetNames ?? null,
        },
      ]),
  );
}

function normalizedFileKey(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function isFileForBinding(
  file: Pick<ProductFileSummary, 'id'> & { logicalPath?: string | null },
  binding: Pick<MonthlyRunSourceBinding, 'fileId' | 'logicalPath' | 'fileKey'> | null | undefined,
): boolean {
  if (!binding) return false;
  if (file.id === binding.fileId) return true;
  const bindingKey = normalizedFileKey(binding.logicalPath ?? binding.fileKey);
  return Boolean(bindingKey && normalizedFileKey(file.logicalPath) === bindingKey);
}

/**
 * Input Files is a single flat list. The server already sorted the definitions by the
 * DB-owned `order` field, so this only drops hidden sources — sourceGroup is deliberately not
 * used for grouping or sorting; reorder rows by editing `order` in the workflow definition.
 */
export function getMonthlyRunVisibleSources<T extends Pick<MonthlyRunSourceDefinition, 'hidden'>>(
  sourceDefinitions: ReadonlyArray<T>,
): T[] {
  return sourceDefinitions.filter((source) => !source.hidden);
}

/**
 * The run panel shows exactly one month's run. Returns true when the run state currently held
 * belongs to a different month than the selected one, so it must be dropped rather than left on
 * screen next to another month's (possibly empty) run history.
 */
/**
 * Whether the run-history row offers a delete action.
 *
 * `waiting_approval` is deletable on purpose: such a run is parked mid-flight waiting for a human
 * decision, and the operator's two other endings (继续 / 跳过) both advance the workflow and write
 * the month's output. Asking to delete one means "throw this away", and the server honours that by
 * cancelling the run (`cancelRun` → `skipped`) before it removes the row. Only a run that is really
 * executing must stay locked, because deleting it out from under the executor leaves an orphan.
 */
export function isMonthlyRunHistoryDeletable(status: string): boolean {
  return status !== 'pending' && status !== 'running';
}

/**
 * Which review decisions the run panel must offer, and whether one is already being submitted.
 *
 * Deliberately keyed off *its own* submit lock, not the page's `isRunning`: the buttons turn visible
 * the moment a poll reports `waiting_approval`, which can be while the trigger is still refreshing
 * files/history/plan status. Approving is a server-side decision — it must never wait on, or be
 * disabled by, the page's own bookkeeping work.
 */
export function getMonthlyRunReviewActions(
  run: Pick<WorkflowRunRecord, 'approvals'> | null | undefined,
  isSubmitting: boolean,
): { pendingTaskIds: string[]; isSubmitting: boolean } {
  const pendingTaskIds = [
    ...new Set((run?.approvals ?? []).filter((approval) => approval.status === 'pending').map((a) => a.taskId)),
  ];
  return { pendingTaskIds, isSubmitting };
}

/**
 * Whether polling this run can still reveal something.
 *
 * A run parked **with a pending approval** is the one case where polling is pointless: nothing moves
 * until a human decides, so the panel waits for the tab to come back instead of leaving a timer for
 * hours. Every other non-terminal status is worth polling — including `waiting_approval` with no
 * pending approval left, which is the transient after a decision (the run is being resumed) and the
 * old permanent-limbo state; in both cases the panel must keep reading until the run settles.
 */
export function isRunExecuting(run: Pick<WorkflowRunRecord, 'status' | 'approvals'>): boolean {
  if (isWorkflowRunTerminalStatus(run.status)) return false;
  if (run.status !== 'waiting_approval') return true;
  return !run.approvals.some((approval) => approval.status === 'pending');
}

export function isRunPanelStaleForMonth(activeRunMonth: string | null, selectedMonth: string): boolean {
  if (!activeRunMonth) return false;
  return activeRunMonth !== selectedMonth;
}

export function getMonthlyRunWarningTaskIds(run: Pick<WorkflowRunRecord, 'steps'>): string[] {
  return run.steps.filter((step) => step.status === 'warning').map((step) => step.taskId);
}

function statusLabel(status: string, language: AppLanguage = 'zh-CN'): string {
  if (language === 'zh-CN') {
    if (status === 'completed') return '已完成';
    if (status === 'completed_with_warnings') return '完成（含告警）';
    if (status === 'waiting_approval') return '需复核';
    if (status === 'failed') return '失败';
    if (status === 'skipped') return '已跳过';
    if (status === 'running') return '运行中';
    return status || '待启动';
  }
  if (status === 'completed') return 'Completed';
  if (status === 'completed_with_warnings') return 'Completed with warnings';
  if (status === 'waiting_approval') return 'Needs review';
  if (status === 'failed') return 'Failed';
  if (status === 'skipped') return 'Skipped';
  if (status === 'running') return 'Running';
  return status || 'Pending';
}

function taskStateLabel(status: WorkflowExecutionTaskState, language: AppLanguage = 'zh-CN'): string {
  if (language === 'zh-CN') {
    if (status === 'completed') return '已完成';
    if (status === 'running') return '运行中';
    if (status === 'failed') return '失败';
    if (status === 'blocked') return '已阻塞';
    if (status === 'warning') return '需复核';
    if (status === 'skipped') return '已跳过';
    return '待启动';
  }
  if (status === 'completed') return 'Completed';
  if (status === 'running') return 'Running';
  if (status === 'failed') return 'Failed';
  if (status === 'blocked') return 'Blocked';
  if (status === 'warning') return 'Needs review';
  if (status === 'skipped') return 'Skipped';
  return 'Pending';
}

function isMonthlyRunAttentionStatus(status: string): boolean {
  return status === 'failed' || status === 'waiting_approval' || status === 'completed_with_warnings';
}

function isMonthlyRunAttentionMessage(message?: string): boolean {
  return Boolean(message && !/submitting|submitted|ready|continuing|skipping/i.test(message));
}

function monthFolder(month: string): string {
  return /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
}

/** Folder every monthly input is uploaded to and looked up from: `input/<yyyy-MM>`. */
function monthInputFolder(month: string): string {
  return sharedMonthInputFolder(monthFolder(month));
}

export function resolveMonthlyRunPreviewFileId(
  run: Pick<WorkflowRunRecord, 'artifacts'> | null | undefined,
  instance: Pick<MonthlyRunInstanceRecord, 'latestOutputFileId'> | null | undefined,
): number | null {
  const artifactFileId =
    run?.artifacts.find(
      (artifact) => artifact.artifactType === 'file' && typeof artifact.fileId === 'number' && artifact.fileId > 0,
    )?.fileId ?? null;
  if (artifactFileId) return artifactFileId;
  const latestOutputFileId = instance?.latestOutputFileId ?? null;
  return typeof latestOutputFileId === 'number' && latestOutputFileId > 0 ? latestOutputFileId : null;
}

export function createMonthlyRunPage({
  el,
  api,
  escapeHtml,
  formatDateTime,
  refreshProductFiles,
  refreshSummary,
  openProductFile,
  notify,
  confirmAction,
  getLanguage,
  onMonthChanged,
  onPlanStatusChanged,
}: MonthlyRunPageDeps) {
  const runClient = createWorkflowRunClient(api);
  const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  let files: ProductFileSummary[] = [];
  let monthlyWorkflowCode = '';
  /** Set when the DB monthly workflow definition version differs from MONTHLY_WORKFLOW_VERSION. */
  let workflowVersionMismatch: { expected: number; actual: number } | null = null;
  let sourceDefinitions: MonthlyRunSourceDefinition[] = [];
  let currentInstance: MonthlyRunInstanceRecord | null = null;
  let selectedSources: Record<string, MonthlyRunSourceBinding> = {};
  /**
   * Files the system carries into the month on its own (bases, last month's summary). The server
   * resolves them from the same chain the run uses; the page shows them in place of "not configured".
   */
  let inheritedSources: Record<string, MonthlyRunInheritedSourceFile> = {};
  let draftSources: SourceDraftBindings = {};
  let activeSourceModalKey: string | null = null;
  const sourceSheetSummariesByFileId = new Map<number, SourceSheetSummaryState>();
  let activeHistoryId: number | null = null;
  let activeRun: WorkflowRunRecord | null = null;
  /** Month that activeRun / activeHistoryId belong to, so they can be dropped when it changes. */
  let activeRunMonth: string | null = null;
  let isRunning = false;
  /** True only while an approval decision is in flight — the single thing the review buttons wait on. */
  let isSubmittingReview = false;
  /** Runs whose status the panel is currently following, so one run is never followed twice. */
  const followingRuns = new Map<number, Promise<void>>();
  let isSavingSources = false;
  let monthlyConstantsCollapsed = false;
  let monthlyConstantsEditing = false;
  const expandedWarningTaskIds = new Set<string>();

  function lang(): AppLanguage {
    return getLanguage?.() ?? 'zh-CN';
  }

  function tt(key: TextKey<'monthlyRun'>): string {
    return monthlyRunText(key, lang());
  }

  function discardRunStateForOtherMonth() {
    if (!isRunPanelStaleForMonth(activeRunMonth, el<HTMLInputElement>('monthlyRunMonth').value)) return;
    activeHistoryId = null;
    activeRun = null;
    activeRunMonth = null;
    expandedWarningTaskIds.clear();
  }

  async function init() {
    el('btnMonthlyRunConfigureSources').addEventListener('click', () => void openSourceModal());
    el('btnMonthlyRunRefreshFiles').addEventListener('click', () => void refreshFiles());
    el('btnTriggerMonthlyRun').addEventListener('click', () => void triggerMonthlyRun());
    el('btnMonthlyRunContinue').addEventListener('click', () => void approveActiveRun('approved'));
    el('btnMonthlyRunSkip').addEventListener('click', () => void approveActiveRun('skipped'));
    el('monthlyRunMonth').addEventListener('change', () => {
      discardRunStateForOtherMonth();
      renderSourceInfo();
      renderRunPanel();
      onMonthChanged?.(el<HTMLInputElement>('monthlyRunMonth').value);
      if (!el('monthlyRunSourceModal').classList.contains('hidden')) {
        renderSourceModal();
      }
    });
    // A run parked for review changes only when a human decides — possibly in another tab. Rather
    // than polling it for hours, re-read it the moment the operator comes back to this one; they see
    // the truth without ever being asked to reload.
    const refreshIfStaleOnReturn = () => {
      if (document.visibilityState !== 'visible') return;
      if (!activeRun || isWorkflowRunTerminalStatus(activeRun.status)) return;
      void refreshActiveRun();
    };
    document.addEventListener('visibilitychange', refreshIfStaleOnReturn);
    window.addEventListener('focus', refreshIfStaleOnReturn);
    bindSourceModalEvents();
    // Data loads through onActivate() when the route opens; binding alone must not cost four requests.
    renderRunPanel();
  }

  async function onActivate() {
    discardRunStateForOtherMonth();
    await Promise.all([refreshSourceConfig(), refreshFiles(), refreshInstance(), refreshHistory()]);
    renderRunPanel();
    if (activeRun && !isWorkflowRunTerminalStatus(activeRun.status)) {
      await refreshActiveRun();
    }
  }

  async function openForMonth(month: string) {
    if (month) {
      el<HTMLInputElement>('monthlyRunMonth').value = month;
      renderSourceInfo();
    }
    await onActivate();
  }

  function bindSourceModalEvents() {
    el('btnCloseMonthlyRunSourceModal').addEventListener('click', closeSourceModal);
    el('btnCancelMonthlyRunSourceModal').addEventListener('click', closeSourceModal);
    el('btnSaveMonthlyRunSourceModal').addEventListener('click', () => void saveSourceModal());
    el('monthlyRunSourceModal').addEventListener('click', (event) => {
      if (event.target === el('monthlyRunSourceModal')) closeSourceModal();
    });
  }

  async function refreshSourceConfig() {
    const data = await api<MonthlyRunSourceConfigResponse>('/api/monthly-runs/source-config');
    monthlyWorkflowCode = data.workflowCode;
    workflowVersionMismatch = monthlyWorkflowVersionMismatch(data.workflowVersion);
    sourceDefinitions = workflowVersionMismatch ? [] : data.sources;
    ensureSelectedSourceBindings();
    if (workflowVersionMismatch) {
      // Never render sources for a definition this page does not know: the rows would not match the
      // workflow the server would actually run. Surface the mismatch and block execution instead.
      notify(formatWorkflowVersionMismatch(workflowVersionMismatch), { type: 'error' });
    }
    renderSourceInfo();
    renderBusinessDefinedInputConfiguration();
  }

  function formatWorkflowVersionMismatch(mismatch: { expected: number; actual: number }): string {
    return tt('workflowVersionMismatch')
      .replace('{expected}', String(mismatch.expected))
      .replace('{actual}', String(mismatch.actual));
  }

  async function refreshInstance() {
    const month = el<HTMLInputElement>('monthlyRunMonth').value;
    if (!month) {
      currentInstance = null;
      selectedSources = {};
      inheritedSources = {};
      renderSourceInfo();
      renderBusinessDefinedInputConfiguration();
      return;
    }
    const data = await api<MonthlyRunInstanceResponse>(`/api/monthly-runs/instance?month=${encodeURIComponent(month)}`);
    applyInstanceResponse(data);
  }

  async function saveInstance(patch: MonthlyRunInstanceUpsertRequest) {
    const month = el<HTMLInputElement>('monthlyRunMonth').value;
    if (!month) throw new Error(tt('selectMonth'));
    const data = await api<MonthlyRunInstanceResponse>(
      `/api/monthly-runs/instance?month=${encodeURIComponent(month)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    );
    applyInstanceResponse(data);
  }

  /**
   * Store the instance together with the files the server inherited for it.
   *
   * The two travel in one response on purpose: the table renders both columns in a single pass, so a
   * second request would first paint "not configured" and then swap it for the inherited file.
   */
  function applyInstanceResponse(data: MonthlyRunInstanceResponse) {
    currentInstance = data.instance;
    selectedSources = applyDefaultSourceSheets(sourceDefinitions, sourceBindingsFromInstance(data.instance));
    inheritedSources = Object.fromEntries((data.inheritedSources ?? []).map((source) => [source.sourceKey, source]));
    renderSourceInfo();
    renderBusinessDefinedInputConfiguration();
  }

  async function refreshFiles(options: { force?: boolean } = {}) {
    // Same list the Files Center and the pickers use: one request, shared by every consumer.
    files = await refreshProductFiles(options);
    sanitizeSelectedSourceBindings();
    renderSourceInfo();
    renderBusinessDefinedInputConfiguration();
    if (!el('monthlyRunSourceModal').classList.contains('hidden')) {
      renderSourceModal();
    }
  }

  function renderBusinessDefinedInputConfiguration() {
    // One flat table in DB `order`; sources flagged hidden in the workflow definition are dropped
    // (e.g. Previous Capitalization Summary, which the business auto-derives from last month).
    el('monthlyRunSourcesBody').innerHTML = renderBusinessDefinedSourceRows();
    const descriptionLabel = document.querySelector<HTMLElement>('[data-description-column-label]');
    if (descriptionLabel) descriptionLabel.textContent = tt('descriptionColumn');
    // The card title and the other column headers are static English in the page shell; translate
    // them with the rest of the table so the section is fully localised.
    const tableChrome: Array<[string, Parameters<typeof tt>[0]]> = [
      ['[data-input-files-title]', 'inputFilesTitle'],
      ['[data-file-name-column-label]', 'fileNameColumn'],
      ['[data-uploaded-file-column-label]', 'uploadedFileColumn'],
      ['[data-uploaded-time-column-label]', 'uploadedTimeColumn'],
      ['[data-actions-column-label]', 'actionsColumn'],
    ];
    for (const [selector, key] of tableChrome) {
      const node = document.querySelector<HTMLElement>(selector);
      if (node) node.textContent = tt(key);
    }
    // The badge values (Required / Optional · Inherit / …) are jargon, so the column keeps a legend.
    const requiredHelp = document.querySelector<HTMLButtonElement>('[data-required-help-header]');
    const requiredPopover = document.querySelector<HTMLElement>('[data-required-help-header-popover]');
    if (requiredHelp && requiredPopover) {
      requiredHelp.setAttribute('aria-label', tt('requiredHelp'));
      requiredHelp.title = tt('requiredHelp');
      requiredPopover.textContent = tt('requiredHelpHint');
      requiredPopover.style.whiteSpace = 'pre-line';
      requiredHelp.onclick = () => requiredPopover.classList.toggle('hidden');
    }

    document.querySelectorAll<HTMLButtonElement>('[data-business-source-upload]').forEach((button) => {
      button.addEventListener('click', () => {
        const sourceKey = button.dataset.businessSourceUpload;
        if (!sourceKey) return;
        // Upload next to the files this source is allowed to read (the inherited bases live under
        // ledger/<domain>/, everything else in the month's input folder).
        const month = el<HTMLInputElement>('monthlyRunMonth').value;
        void uploadSourceFileFor(
          sourceKey,
          monthlyRunSourceFolderLabel(monthlyRunSourceFolders(sourceKey, month)[0] ?? monthInputFolder(month)),
        );
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-business-source-configure]').forEach((button) => {
      button.addEventListener('click', () => {
        const sourceKey = button.dataset.businessSourceConfigure;
        if (!sourceKey) return;
        openSourceModal(sourceKey);
      });
    });

    document.querySelectorAll<HTMLSelectElement>('[data-business-source-sheet]').forEach((select) => {
      select.addEventListener('change', () => {
        const sourceKey = select.dataset.businessSourceSheet;
        if (!sourceKey) return;
        void saveBusinessSourceSheet(sourceKey, select.value);
      });
    });

    bindSourceTemplateToggles(el('monthlyRunSourcesBody'));

    document.querySelectorAll<HTMLButtonElement>('[data-business-source-remove]').forEach((button) => {
      button.addEventListener('click', () => {
        const sourceKey = button.dataset.businessSourceRemove;
        if (!sourceKey) return;
        void removeSourceFileFor(sourceKey);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('.source-file-link[data-source-file-preview]').forEach((button) => {
      button.addEventListener('click', () => {
        const fileId = Number(button.dataset.sourceFilePreview);
        if (!fileId) return;
        void openProductFile(fileId);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('.source-file-copy[data-source-file-copy]').forEach((button) => {
      button.addEventListener('click', () => {
        const fileName = button.dataset.sourceFileCopy;
        if (!fileName) return;
        void copySourceFileName(fileName);
      });
    });

    renderMonthlyConstants();
  }

  // Monthly fixed values rendered on the main Monthly Update page (below the source table).
  // One shared edit mode: a single Edit button unlocks every value, Save submits the changed rows in
  // one request, Cancel restores the stored values. The explanation is a table column, not a popover.
  function renderMonthlyConstants() {
    const host = el('monthlyRunConstantsBlock');
    if (!host) return;
    const fv = currentInstance?.fixedValues ?? {};
    const editing = monthlyConstantsEditing;
    host.innerHTML = `
      <div class="card-header monthly-run-constants__header">
        <div class="card-title-group">
          <h3 class="card-title monthly-run-constants__title">${escapeHtml(tt('monthlyConstantsTitle'))}</h3>
          <button class="card-collapse__btn monthly-run-constants-toggle" type="button" aria-expanded="${String(!monthlyConstantsCollapsed)}" aria-controls="monthlyRunConstantsBody" title="${escapeHtml(monthlyConstantsCollapsed ? tt('expandMonthlyConstants') : tt('collapseMonthlyConstants'))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </div>
        <div class="monthly-run-constants__toolbar">
          <button class="btn btn-primary monthly-run-constants__edit${editing ? ' hidden' : ''}" type="button" data-constants-edit title="${escapeHtml(tt('editMonthlyConstant'))}" aria-label="${escapeHtml(tt('editMonthlyConstant'))}">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m4 16.5-.8 3.3 3.3-.8L18.2 7.3a2.1 2.1 0 0 0-3-3L4 16.5Z"></path><path d="m13.8 5.2 3 3"></path></svg><span>${escapeHtml(tt('editMonthlyConstant'))}</span>
          </button>
          <span class="monthly-run-constants__toolbar-actions${editing ? '' : ' hidden'}" data-constants-actions>
            <button class="btn btn-primary monthly-run-constants__save" type="button" data-constants-save title="${escapeHtml(tt('saveMonthlyConstant'))}" aria-label="${escapeHtml(tt('saveMonthlyConstant'))}">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 12 4.5 4.5L19 7"></path></svg><span>${escapeHtml(tt('saveMonthlyConstant'))}</span>
            </button>
            <button class="btn btn-secondary monthly-run-constants__cancel" type="button" data-constants-cancel title="${escapeHtml(tt('cancelMonthlyConstant'))}" aria-label="${escapeHtml(tt('cancelMonthlyConstant'))}">${escapeHtml(tt('cancelMonthlyConstant'))}</button>
          </span>
        </div>
      </div>
      <div class="card-body monthly-run-constants-body" id="monthlyRunConstantsBody">
      <div class="monthly-run-constants__table-wrap">
        <table class="source-table monthly-run-constants__table">
          <thead>
            <tr>
              <th>${escapeHtml(tt('monthlyConstantName'))}</th>
              <th>${escapeHtml(tt('monthlyConstantValue'))}</th>
              <th>${escapeHtml(tt('descriptionColumn'))}</th>
            </tr>
          </thead>
          <tbody>
            ${MONTHLY_FIXED_VALUE_DEFS.map(
              (def) => `
              <tr data-constant-row="${escapeHtml(def.key)}">
                <td class="monthly-run-constants__label"><span>${escapeHtml(def.label[lang()] ?? def.label['zh-CN'])}</span></td>
                <td class="monthly-run-constants__value"><input class="search-input monthly-run-constants__input" type="text" inputmode="decimal" data-const-key="${escapeHtml(def.key)}" value="${fv[def.key] === undefined ? '' : escapeHtml(String(fv[def.key]))}" ${editing ? '' : 'disabled'}></td>
                <td class="monthly-run-constants__desc">${escapeHtml(def.description[lang()] ?? def.description['zh-CN'])}</td>
              </tr>`,
            ).join('')}
          </tbody>
        </table>
      </div>
      </div>`;

    host.classList.toggle('is-collapsed', monthlyConstantsCollapsed);
    host.querySelector<HTMLButtonElement>('.monthly-run-constants-toggle')?.addEventListener('click', (event) => {
      monthlyConstantsCollapsed = !monthlyConstantsCollapsed;
      host.classList.toggle('is-collapsed', monthlyConstantsCollapsed);
      const button = event.currentTarget as HTMLButtonElement;
      button.setAttribute('aria-expanded', String(!monthlyConstantsCollapsed));
      button.setAttribute(
        'title',
        monthlyConstantsCollapsed ? tt('expandMonthlyConstants') : tt('collapseMonthlyConstants'),
      );
    });

    host.querySelector<HTMLButtonElement>('[data-constants-edit]')?.addEventListener('click', () => {
      monthlyConstantsEditing = true;
      renderMonthlyConstants();
      el('monthlyRunConstantsBlock')
        ?.querySelector<HTMLInputElement>('.monthly-run-constants__input:not([disabled])')
        ?.focus();
    });

    host.querySelector<HTMLButtonElement>('[data-constants-cancel]')?.addEventListener('click', () => {
      monthlyConstantsEditing = false;
      renderMonthlyConstants();
    });

    host.querySelector<HTMLButtonElement>('[data-constants-save]')?.addEventListener('click', () => {
      const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('[data-const-key]'));
      const changed: Record<string, number> = {};
      for (const input of inputs) {
        const key = input.dataset.constKey;
        if (!key) continue;
        const before = fv[key] === undefined ? '' : String(fv[key]).trim();
        const text = input.value.trim();
        if (text === before) continue;
        const parsed = parseMonthlyConstantValue(text);
        if (parsed === null) {
          notify(tt('monthlyConstantInvalid'), { type: 'warning' });
          input.focus();
          return;
        }
        changed[key] = parsed;
      }
      void (async () => {
        try {
          if (Object.keys(changed).length > 0) await saveInstance({ fixedValues: changed });
          monthlyConstantsEditing = false;
          renderMonthlyConstants();
          notify(tt('monthlyConstantsSaved'), { type: 'success' });
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error), { type: 'error' });
        }
      })();
    });
  }

  function renderUploadedFileCell(file: DisplayFile) {
    const displayName = getFileDisplayName(file);
    const escapedDisplayName = escapeHtml(displayName);
    const copyLabel = tt('copy');
    const previewLabel = tt('previewExcel');
    // An inherited file can outlive its product_files row (someone deleted the base afterwards); the
    // name is still the truth of what the run read, so it is shown without a preview action.
    const name =
      file.id === null
        ? `<span class="source-file-link__text" title="${escapedDisplayName}">${escapedDisplayName}</span>`
        : `<button
        type="button"
        class="source-file-link"
        data-source-file-preview="${file.id}"
        title="${escapedDisplayName}"
        aria-label="${escapeHtml(`${previewLabel} ${displayName}`)}"
      >
        <span class="source-file-link__text">${escapedDisplayName}</span>
      </button>`;
    return `<div class="source-file-actions">
      ${name}
      <button
        type="button"
        class="source-file-copy"
        data-source-file-copy="${escapedDisplayName}"
        title="${escapeHtml(copyLabel)}"
        aria-label="${escapeHtml(copyLabel)}"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="11" height="11" rx="2"></rect>
          <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"></path>
        </svg>
      </button>
    </div>`;
  }

  async function saveBusinessSourceSheet(sourceKey: string, sheetName: string) {
    const binding = selectedSources[sourceKey];
    const nextSheetName = sheetName.trim();
    if (!binding?.fileId || !nextSheetName || binding.sheetName === nextSheetName) return;
    const previousBinding = binding;
    selectedSources[sourceKey] = { ...binding, sheetName: nextSheetName };
    renderBusinessDefinedInputConfiguration();
    try {
      await saveInstance({
        operator: currentInstance?.operator ?? 'Administrator',
        sources: { [sourceKey]: selectedSources[sourceKey] },
      });
      notify(tt('sheetSaved'), { type: 'success' });
    } catch (error) {
      selectedSources[sourceKey] = previousBinding;
      renderBusinessDefinedInputConfiguration();
      notify(error instanceof Error ? error.message : tt('sheetSaveFailed'), { type: 'error' });
    }
  }

  function renderBusinessDefinedSourceRows() {
    if (workflowVersionMismatch) {
      return `<tr><td colspan="5" class="table-empty-cell" style="color:#b91c1c;">${escapeHtml(formatWorkflowVersionMismatch(workflowVersionMismatch))}</td></tr>`;
    }
    const sources = getMonthlyRunVisibleSources(sourceDefinitions);
    if (!sources.length)
      return `<tr><td colspan="5" class="table-empty-cell">${escapeHtml(tt('noInputDefinitions'))}</td></tr>`;
    return sources
      .map((source) => {
        const binding = selectedSources[source.sourceKey] ?? null;
        const file = getFileForBinding(binding);
        // Nothing bound? Show what the system carries for this row instead of claiming it is unset:
        // the run reads it anyway (the bases come from the previous month's output).
        const inherited = binding ? null : (inheritedSources[source.sourceKey] ?? null);
        const inheritedFile = inherited ? inheritedDisplayFile(inherited) : null;
        const shownFile: DisplayFile | null = file ?? inheritedFile;
        const uploaded = shownFile
          ? `<div class="source-uploaded-inline">${renderUploadedFileCell(shownFile)}</div>`
          : `<div class="source-uploaded-inline"><span class="source-not-uploaded">${escapeHtml(source.required ? tt('notUploaded') : tt('optionalNotConfigured'))}</span></div>`;
        const uploadedTime = shownFile ? formatUploadedTimestamp(shownFile.createdAt ?? '') : '-';
        const actions = file
          ? `<div class="source-file-action-group">
              <button class="source-upload-btn" type="button" data-business-source-configure="${escapeHtml(source.sourceKey)}">${escapeHtml(tt('selectSourceFile'))}</button>
              <button class="source-file-delete source-file-delete--text" type="button" data-business-source-remove="${escapeHtml(source.sourceKey)}">${escapeHtml(tt('delete'))}</button>
            </div>`
          : `<div class="source-file-action-group">
              <button class="source-upload-btn" type="button" data-business-source-configure="${escapeHtml(source.sourceKey)}">${escapeHtml(tt('selectSourceFile'))}</button>
            </div>`;
        const requirementLabel = source.required
          ? tt('requiredBadge')
          : source.optionalCategory === 'inherit'
            ? tt('optionalInherit')
            : source.optionalCategory === 'validation'
              ? tt('optionalValidation')
              : source.optionalCategory === 'supplement'
                ? tt('optionalSupplement')
                : tt('optionalBadge');
        // Requiredness and the file's purpose share one line: the badge alone made operators open a
        // per-row "?" to find out what the file is for, so the two now sit together.
        const requirementBadge = source.required
          ? `<span class="source-required-badge">${escapeHtml(requirementLabel)}</span>`
          : `<span class="source-optional-badge source-optional-badge--${escapeHtml(source.optionalCategory ?? 'default')}">${escapeHtml(requirementLabel)}</span>`;
        return `<tr>
          <td style="text-align:left; font-weight:600;">
            <span>${escapeHtml(source.label)}</span>
          </td>
          <td class="source-description-cell">
            <div class="source-description-inline">
              <div class="source-description-aside">
                ${requirementBadge}
              </div>
              <span class="source-purpose">${escapeHtml(sourceDescription(source, lang()))}</span>
            </div>
          </td>
          <td class="source-uploaded-cell">${uploaded}</td>
          <td class="source-uploaded-time">${escapeHtml(uploadedTime)}</td>
          <td>${actions}</td>
        </tr>`;
      })
      .join('');
  }

  function ensureSelectedSourceBindings() {
    if (!sourceDefinitions.length) return;
    selectedSources = retainAvailableSourceBindings(selectedSources, files);
  }

  function sanitizeSelectedSourceBindings() {
    selectedSources = retainAvailableSourceBindings(selectedSources, files);
    ensureSelectedSourceBindings();
  }

  function getFileById(fileId: number | null | undefined): ProductFileSummary | null {
    if (!fileId) return null;
    return files.find((file) => file.id === fileId) ?? null;
  }

  function getFileForBinding(binding: MonthlyRunSourceBinding | null | undefined): ProductFileSummary | null {
    if (!binding) return null;
    return files.find((file) => isFileForBinding(file, binding)) ?? null;
  }

  function getFileDisplayName(file: DisplayFile) {
    return file.displayName || file.originalName;
  }

  /** An inherited file as the uploaded-file cell shows it; the path is the fallback for a deleted row. */
  function inheritedDisplayFile(source: MonthlyRunInheritedSourceFile): DisplayFile | null {
    const name = source.fileName ?? source.logicalPath?.split('/').filter(Boolean).pop() ?? null;
    if (!name) return null;
    return { id: source.fileId, originalName: name, displayName: null, createdAt: source.createdAt ?? undefined };
  }

  async function copySourceFileName(fileName: string) {
    try {
      await copyTextToClipboard(fileName);
      notify(`${fileName} ${tt('copiedFileName')}`, { type: 'success' });
    } catch (error) {
      notify(error instanceof Error ? error.message : tt('copyFileNameFailed'), { type: 'error' });
    }
  }

  async function copyTextToClipboard(text: string) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    if (!copied) throw new Error(tt('copyFileNameFailed'));
  }

  function formatUploadedTimestamp(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    const pad = (part: number) => String(part).padStart(2, '0');
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function renderSourceInfo() {
    const info = el('monthlyRunSourceInfo');
    if (workflowVersionMismatch) {
      info.innerHTML = `<span style="color:#b91c1c;">${escapeHtml(formatWorkflowVersionMismatch(workflowVersionMismatch))}</span>`;
      return;
    }
    if (!sourceDefinitions.length) {
      info.innerHTML = `<span>${escapeHtml(tt('loadingSourceConfig'))}</span>`;
      return;
    }

    const configured = sourceDefinitions.filter((source) => selectedSources[source.sourceKey]?.fileId);
    const optionalSources = sourceDefinitions.filter((source) => !source.required);
    const hints = [
      configured.length ? '' : tt('configureSourcesHint'),
      ...optionalSources.map((source) => `${source.label}: ${tt('optionalSourceHint')}`),
    ].filter(Boolean);
    const configuredPills = configured
      .map((source) => {
        const file = getFileForBinding(selectedSources[source.sourceKey] ?? null);
        return `<span class="monthly-run-source-pill"><strong>${escapeHtml(source.label)}</strong>${file ? escapeHtml(getFileDisplayName(file)) : escapeHtml(source.required ? tt('notConfigured') : tt('optionalNotConfigured'))}</span>`;
      })
      .join('');
    info.innerHTML = `${hints.map((hint) => `<span>${escapeHtml(hint)}</span>`).join('')}${configuredPills}`;
  }

  /** Scroll the source config modal to one row and flash it, so a "missing file" message points somewhere. */
  function focusSourceCard(sourceKey: string): void {
    const card = document.querySelector<HTMLElement>(`[data-source-key="${CSS.escape(sourceKey)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card.classList.remove('is-attention');
    void card.offsetWidth;
    card.classList.add('is-attention');
    window.setTimeout(() => card.classList.remove('is-attention'), 2200);
  }

  function openSourceModal(focusSourceKey?: string) {
    if (workflowVersionMismatch) {
      // No inputs can be configured for a definition this page does not know.
      notify(formatWorkflowVersionMismatch(workflowVersionMismatch), { type: 'error' });
      return;
    }
    activeSourceModalKey =
      focusSourceKey && sourceDefinitions.some((source) => source.sourceKey === focusSourceKey) ? focusSourceKey : null;
    draftSources = Object.fromEntries(
      sourceDefinitions.map((source) => [source.sourceKey, selectedSources[source.sourceKey] ?? null]),
    );
    renderSourceModal();
    el('monthlyRunSourceModal').classList.remove('hidden');
    if (focusSourceKey) {
      requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`[data-source-key="${CSS.escape(focusSourceKey)}"]`);
        card?.scrollIntoView({ block: 'center' });
        card?.querySelector<HTMLInputElement | HTMLSelectElement>('[data-source-sheet]')?.focus();
      });
    }
  }

  function closeSourceModal() {
    if (isSavingSources) return;
    el('monthlyRunSourceModal').classList.add('hidden');
    activeSourceModalKey = null;
  }

  async function ensureSourceSheetSummaries(fileId: number) {
    const existing = sourceSheetSummariesByFileId.get(fileId);
    if (existing) return;
    sourceSheetSummariesByFileId.set(fileId, { sheets: [], loading: true, errorMessage: null });
    try {
      const detail = await api<ProductFileDetail>(`/api/files/${fileId}`);
      sourceSheetSummariesByFileId.set(fileId, { sheets: detail.sheets, loading: false, errorMessage: null });
    } catch (error) {
      sourceSheetSummariesByFileId.set(fileId, {
        sheets: [],
        loading: false,
        errorMessage: error instanceof Error ? error.message : 'Failed to load workbook sheets',
      });
    }
    if (!el('monthlyRunSourceModal').classList.contains('hidden')) {
      renderSourceModal();
    }
    renderBusinessDefinedInputConfiguration();
  }

  function renderSourceSheetControl(source: MonthlyRunSourceDefinition, binding: MonthlyRunSourceBinding | null) {
    const selectedFileId = binding?.fileId ?? null;
    if (!selectedFileId) return '';
    const fields = resolveMonthlySourceSheetFields(source);
    if (!fields.length) return '';

    const sheetState = sourceSheetSummariesByFileId.get(selectedFileId);
    void ensureSourceSheetSummaries(selectedFileId);
    const availableSheets = (sheetState?.sheets ?? [])
      .map((sheet) => sheet.sheetName.trim())
      .filter((sheetName) => sheetName.length > 0);
    const names = binding?.sheetNames ?? {};
    const hint = sheetState?.loading
      ? `<div class="monthly-run-source-card__sheet-hint">Loading workbook sheets...</div>`
      : sheetState?.errorMessage
        ? `<div class="monthly-run-source-card__sheet-hint monthly-run-source-card__sheet-hint--error">${escapeHtml(sheetState.errorMessage)}</div>`
        : '';

    return `${fields
      .map((field) => {
        const current = String(names[field.key] ?? '').trim() || field.defaultSheetName;
        const options = (availableSheets.length ? availableSheets : [current])
          .map(
            (sheetName) =>
              `<option value="${escapeHtml(sheetName)}"${sheetName === current ? ' selected' : ''}>${escapeHtml(sheetName)}</option>`,
          )
          .join('');
        return `
          <label class="monthly-run-source-card__sheet">
            <span>${escapeHtml(field.label)}</span>
            <select class="search-input" data-source-sheet-field="${escapeHtml(source.sourceKey)}:${escapeHtml(field.key)}">
              ${options}
            </select>
          </label>`;
      })
      .join('')}${hint}`;
  }

  function renderSourceModal() {
    const month = el<HTMLInputElement>('monthlyRunMonth').value;
    const list = el('monthlyRunSourceList');
    const modalSources = getMonthlyRunModalSourceDefinitions(sourceDefinitions, activeSourceModalKey);
    list.innerHTML = modalSources
      .map((source) => {
        const binding = draftSources[source.sourceKey];
        // The prefix must name the folder this source reads: an inherited base lives in
        // ledger/<domain>/, not in the month's upload folder, and showing input/<month>/ there told
        // the operator to look in a place the picker never lists.
        const sourceFolder = monthlyRunSourceFolderLabel(
          monthlyRunSourceFolders(source.sourceKey, month)[0] ?? monthInputFolder(month),
        );
        const candidateFiles = getMonthlyRunFileCandidatesForSource(
          source.sourceKey,
          files,
          binding?.fileId ?? null,
          binding?.logicalPath ?? binding?.fileKey ?? null,
          monthFolder(el<HTMLInputElement>('monthlyRunMonth').value),
        );
        const options = [
          `<option value="">${escapeHtml(tt('chooseUploadedFile'))}</option>`,
          ...candidateFiles.map((productFile) => {
            const selected = isFileForBinding(productFile, binding) ? ' selected' : '';
            return `<option value="${productFile.id}"${selected}>${escapeHtml(getFileDisplayName(productFile))} · ${escapeHtml(formatDateTime(productFile.createdAt))}</option>`;
          }),
        ].join('');

        return `
          <section class="monthly-run-source-card" data-source-key="${escapeHtml(source.sourceKey)}">
            <div class="monthly-run-source-card__header">
              <div class="monthly-run-source-card__header-main">
                <div class="monthly-run-source-card__title-row">
                  <h4>${escapeHtml(source.label)}</h4>
                  ${sourceFileNameTrigger(source, tt, 'text')}
                </div>
                <p class="monthly-run-source-card__description">${escapeHtml(sourceDescription(source, lang()))}</p>
                ${!source.required ? `<p class="monthly-run-source-card__optional-hint">${escapeHtml(tt('optionalSourceHint'))}</p>` : ''}
              </div>
              ${sourceFileNameBody(source, tt)}
            </div>
            <div class="monthly-run-source-card__controls">
              <span class="monthly-run-source-card__upload-prefix" title="${escapeHtml(sourceFolder)}">${escapeHtml(sourceFolder)}/</span>
              <select class="search-input monthly-run-source-card__select" data-source-select="${escapeHtml(source.sourceKey)}">
                ${options}
              </select>
              <button class="btn btn-secondary monthly-run-source-card__upload" type="button" data-source-upload="${escapeHtml(source.sourceKey)}">
                ${escapeHtml(tt('uploadNewFile'))}
              </button>
            </div>
            ${renderSourceSheetControl(source, binding)}
          </section>
        `;
      })
      .join('');

    list.querySelectorAll<HTMLSelectElement>('[data-source-select]').forEach((select) => {
      select.addEventListener('change', () => {
        const sourceKey = select.dataset.sourceSelect;
        if (!sourceKey) return;
        const fileId = select.value ? Number(select.value) : null;
        const source = sourceDefinitions.find((item) => item.sourceKey === sourceKey);
        const file = fileId ? getFileById(fileId) : null;
        const previous = draftSources[sourceKey];
        const fields = source ? resolveMonthlySourceSheetFields(source) : [];
        const sheetNames = fileId
          ? { ...defaultSheetNamesForSource(source ?? { defaultSheetName: null }), ...(previous?.sheetNames ?? {}) }
          : null;
        draftSources[sourceKey] = fileId
          ? {
              fileId,
              logicalPath: file?.logicalPath ?? null,
              fileKey: file?.logicalPath ?? null,
              sheetNames,
              sheetName: fields.length && sheetNames ? (sheetNames[fields[0].key] ?? null) : null,
            }
          : null;
        if (fileId) void ensureSourceSheetSummaries(fileId);
        renderSourceModal();
      });
    });

    list.querySelectorAll<HTMLSelectElement>('[data-source-sheet-field]').forEach((control) => {
      control.addEventListener('change', () => {
        const [sourceKey, fieldKey] = String(control.dataset.sourceSheetField ?? '').split(':');
        const binding = sourceKey ? draftSources[sourceKey] : null;
        if (!sourceKey || !fieldKey || !binding) return;
        const source = sourceDefinitions.find((item) => item.sourceKey === sourceKey);
        const fields = source ? resolveMonthlySourceSheetFields(source) : [];
        const sheetNames = { ...(binding.sheetNames ?? {}), [fieldKey]: control.value };
        draftSources[sourceKey] = {
          ...binding,
          sheetNames,
          sheetName: sheetNames[fields[0]?.key ?? 'sheet'] ?? null,
        };
      });
    });

    list.querySelectorAll<HTMLButtonElement>('[data-source-upload]').forEach((button) => {
      button.addEventListener('click', () => {
        const sourceKey = button.dataset.sourceUpload;
        if (!sourceKey) return;
        const month = el<HTMLInputElement>('monthlyRunMonth').value;
        void uploadSourceFileFor(
          sourceKey,
          monthlyRunSourceFolderLabel(monthlyRunSourceFolders(sourceKey, month)[0] ?? monthInputFolder(month)),
        );
      });
    });

    bindSourceTemplateToggles(list);
  }

  async function uploadSourceFileFor(sourceKey: string, folder?: string) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xls,.csv';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      const upload = (overwrite = false) => {
        const form = new FormData();
        form.append('file', file);
        form.append('uploadedBy', `Monthly Run · ${sourceKey}`);
        form.append('folderPrefix', folder ?? monthInputFolder(el<HTMLInputElement>('monthlyRunMonth').value));
        if (overwrite) form.append('conflictPolicy', 'overwrite');
        return uploadFormDataWithProgress<{ file: ProductFileRecord }>('/api/files/upload', form, {
          fileName: file.name,
          title: tt('uploadingInputTitle'),
        });
      };
      let data;
      try {
        data = await upload();
      } catch (error) {
        if (!(error instanceof UploadHttpError) || error.status !== 409) throw error;
        const confirmed = await confirmAction(`本月文件夹中已存在“${file.name}”，是否覆盖？`, {
          title: '文件已存在',
          confirmText: '覆盖',
          tone: 'danger',
        });
        if (!confirmed) return;
        data = await upload(true);
      }
      // The upload changed the library: both views must re-read it, not reuse the cache.
      await refreshFiles({ force: true });
      await refreshProductFiles({ force: true });
      const source = sourceDefinitions.find((item) => item.sourceKey === sourceKey);
      const sourceFields = source ? resolveMonthlySourceSheetFields(source) : [];
      const sheetNames = defaultSheetNamesForSource(source ?? { defaultSheetName: null });
      const binding = {
        fileId: data.file.id,
        logicalPath: data.file.logicalPath ?? null,
        fileKey: data.file.logicalPath ?? null,
        sheetNames,
        sheetName: sourceFields.length ? (sheetNames[sourceFields[0].key] ?? null) : null,
      };
      draftSources[sourceKey] = binding;
      selectedSources[sourceKey] = binding;
      await saveInstance({
        operator: currentInstance?.operator ?? 'Administrator',
        sources: { [sourceKey]: binding },
      });
      renderSourceInfo();
      renderBusinessDefinedInputConfiguration();
      renderSourceModal();
    });
    input.click();
  }

  async function removeSourceFileFor(sourceKey: string) {
    const source = sourceDefinitions.find((item) => item.sourceKey === sourceKey);
    const label = source?.label ?? sourceKey;
    if (
      !(await confirmAction(`${tt('removeConfigConfirm')} ${label} ${tt('removeConfigSuffix')}`, {
        title: tt('removeConfigTitle'),
        confirmText: tt('delete'),
        tone: 'danger',
      }))
    ) {
      return;
    }

    delete selectedSources[sourceKey];
    draftSources[sourceKey] = null;
    await saveInstance({
      operator: currentInstance?.operator ?? 'Administrator',
      sources: { [sourceKey]: null },
    });
    renderSourceInfo();
    renderBusinessDefinedInputConfiguration();
    if (!el('monthlyRunSourceModal').classList.contains('hidden')) {
      renderSourceModal();
    }
    notify(tt('removedConfig').replace('{label}', label), { type: 'success' });
  }

  async function saveSourceModal() {
    const modalSources = getMonthlyRunModalSourceDefinitions(sourceDefinitions, activeSourceModalKey);
    // Same guard as the run button, so the modal and the button cannot disagree about what is missing.
    const incomplete = findIncompleteMonthlySource(modalSources, draftSources);
    if (incomplete) {
      if (incomplete.missing === 'file') {
        notify(`「${incomplete.label}」${tt('chooseFileFor')}`, { type: 'warning' });
        focusSourceCard(incomplete.sourceKey);
      } else {
        notify(`${tt('sheetNameRequired')}: ${incomplete.label}`, { type: 'warning' });
      }
      return;
    }
    isSavingSources = true;
    try {
      const scopedSourceKeys = new Set(modalSources.map((source) => source.sourceKey));
      const nextSources: Record<string, MonthlyRunSourceBinding> = { ...selectedSources };
      for (const sourceKey of scopedSourceKeys) {
        const binding = draftSources[sourceKey];
        if (binding?.fileId) nextSources[sourceKey] = binding;
        else delete nextSources[sourceKey];
      }
      selectedSources = nextSources;
      await saveInstance({
        operator: currentInstance?.operator ?? 'Administrator',
        sources: Object.fromEntries(
          modalSources.map((source) => [source.sourceKey, nextSources[source.sourceKey] ?? null]),
        ),
      });
      renderSourceInfo();
      renderBusinessDefinedInputConfiguration();
      isSavingSources = false;
      closeSourceModal();
    } finally {
      isSavingSources = false;
    }
  }

  async function triggerMonthlyRun() {
    const month = el<HTMLInputElement>('monthlyRunMonth').value;
    if (!month) {
      notify(tt('selectMonth'), { type: 'warning' });
      return;
    }
    if (workflowVersionMismatch) {
      notify(formatWorkflowVersionMismatch(workflowVersionMismatch), { type: 'error' });
      return;
    }
    // Hidden sources are system-supplied, so they are never an operator-side gap.
    const incomplete = findIncompleteMonthlySource(getMonthlyRunVisibleSources(sourceDefinitions), selectedSources);
    if (incomplete) {
      if (incomplete.missing === 'file') {
        notify(`「${incomplete.label}」${tt('chooseFileFor')}`, { type: 'warning' });
        openSourceModal(incomplete.sourceKey);
      } else {
        notify(`${tt('sheetNameRequired')}: ${incomplete.label}`, { type: 'warning' });
      }
      return;
    }
    if (isRunning) return;

    isRunning = true;
    activeHistoryId = null;
    activeRun = null;
    activeRunMonth = month;
    expandedWarningTaskIds.clear();
    renderRunPanel(tt('submittingRun'));
    let failedMessage: string | null = null;

    try {
      const payload: MonthlyRunTriggerRequest = {
        workflowCode: monthlyWorkflowCode,
        expectedWorkflowVersion: MONTHLY_WORKFLOW_VERSION,
        month,
        operator: currentInstance?.operator ?? 'Administrator',
      };
      const response = await api<MonthlyRunTriggerResponse>('/api/monthly-runs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      activeHistoryId = response.history.id;
      activeRun = response.executionResult.run ?? null;
      renderRunPanel(tt('submittedRun'));
      if (activeRun) {
        // Same follower as the review path: tolerant of a failed request, so one hiccup cannot freeze
        // the panel on "运行中" while the workflow actually finished in the background.
        const followed = followRun(activeRun.id);
        if (followed) await followed;
        await finalizeAfterRun(month);
      }
    } catch (error) {
      failedMessage = error instanceof Error ? error.message : 'Monthly run failed';
      renderRunPanel(failedMessage);
    } finally {
      isRunning = false;
      // Repaint first, refresh afterwards: the panel used to paint *after* two more network calls,
      // so one failing refresh left the last frame on screen forever — the run itself had long
      // finished, which is why a manual page reload looked "suddenly completed".
      renderRunPanel(failedMessage ?? undefined);
      void refreshAfterRun();
    }
  }

  /**
   * Background refreshes that follow a run change (history table, plan status).
   *
   * Best-effort and silent-retrying on purpose: these carry cosmetic data, and the panel has already
   * been repainted by the time they run. Telling the operator to press a refresh button for our own
   * bookkeeping would be exactly the wrong interaction — a decision they made must never wait on it.
   */
  async function refreshAfterRun() {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await refreshHistory();
        await onPlanStatusChanged?.();
        return;
      } catch {
        if (attempt >= 2) return;
        await sleep(800 * (attempt + 1));
      }
    }
  }

  /**
   * Follow the run the panel is showing until it reaches a terminal status.
   *
   * The panel used to move only while a poll loop *it* owned was alive, so a run parked in
   * `waiting_approval` had nobody watching: a decision taken in another tab, or one request that
   * died, left an old frame on screen until the operator reloaded the page — the run had finished,
   * the UI just never said so. This loop is per-run, idempotent, and treats a failed request as
   * "keep trying" rather than "give up", so the panel converges on its own.
   */
  function followRun(runId: number): Promise<void> {
    const shown = activeRun;
    // A run parked *with a pending approval* has nothing to poll for: only a human moves it, so the
    // wait is driven by the focus/visibility refresh below instead of a timer running for hours.
    if (!shown || shown.id !== runId || !isRunExecuting(shown)) return Promise.resolve();
    const inFlight = followingRuns.get(runId);
    if (inFlight) return inFlight;
    const promise = (async () => {
      try {
        for (;;) {
          await sleep(1000);
          if (!document.getElementById('monthlyRunPanel')) return; // page gone: nothing to update
          const current = activeRun;
          if (!current || current.id !== runId) return; // the panel moved on; stop following this one
          let fresh: WorkflowRunRecord;
          try {
            fresh = await runClient.getRun(runId, { light: true });
          } catch {
            continue; // transient: the run is still out there, keep following
          }
          // Never adopt a malformed payload (a proxy page, a stubbed/aborted response): it would
          // render an empty panel and then crash the next read.
          if (!fresh || !Array.isArray(fresh.steps) || !Array.isArray(fresh.approvals)) continue;
          if (!activeRun || activeRun.id !== runId) return;
          activeRun = fresh;
          renderRunPanel();
          if (!isRunExecuting(fresh)) {
            await refreshAfterRun();
            return;
          }
        }
      } finally {
        followingRuns.delete(runId);
      }
    })();
    followingRuns.set(runId, promise);
    return promise;
  }

  async function approveActiveRun(decision: 'approved' | 'skipped') {
    if (!activeRun || !activeHistoryId) return;
    const waitingTaskIds = getMonthlyRunReviewActions(activeRun, isSubmittingReview).pendingTaskIds;
    // Only the in-flight submit blocks a second click — never the page's own background work: an
    // approval is a human decision the server can take at any time while the approval is pending.
    if (!waitingTaskIds.length || isSubmittingReview) return;

    const month = el<HTMLInputElement>('monthlyRunMonth').value;
    isSubmittingReview = true;
    isRunning = true;
    renderRunPanel(decision === 'skipped' ? tt('skippingDownstream') : tt('continuingWorkflow'));
    let followed: Promise<void> | null = null;
    try {
      const result = await api<{ run?: WorkflowRunRecord }>(`/api/monthly-runs/${activeHistoryId}/approvals`, {
        method: 'POST',
        body: JSON.stringify({ taskIds: waitingTaskIds, decision }),
      });
      activeRun = result.run ?? activeRun;
      expandedWarningTaskIds.clear();
      // The decision is accepted: the server has already started the next steps, so drop the review
      // buttons now and follow the run to its end.
      isSubmittingReview = false;
      renderRunPanel();
      followed = followRun(activeRun.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : tt('reviewFailed'), { type: 'error' });
    } finally {
      isSubmittingReview = false;
      isRunning = false;
      renderRunPanel();
    }
    if (followed) {
      await followed;
      await finalizeAfterRun(month);
      await refreshAfterRun();
    }
  }

  /** Re-read the run the panel is showing; a failed read leaves the current frame alone (followRun retries). */
  async function refreshActiveRun() {
    if (!activeRun) return;
    try {
      activeRun = await runClient.getRun(activeRun.id, { light: true });
    } catch {
      return;
    }
    renderRunPanel();
  }

  function getWarningMessageForTask(run: WorkflowRunRecord, taskId: string): string | null {
    const pendingApproval = run.approvals.find(
      (approval) => approval.taskId === taskId && approval.status === 'pending',
    );
    if (pendingApproval?.comment?.trim()) return pendingApproval.comment.trim();

    const warningEvent = [...run.events]
      .reverse()
      .find(
        (event) =>
          event.taskId === taskId && (event.eventType === 'warning_raised' || event.eventType === 'approval_requested'),
      );
    if (warningEvent?.message?.trim()) return warningEvent.message.trim();

    const step = run.steps.find((item) => item.taskId === taskId);
    if (step?.errorMessage?.trim()) return step.errorMessage.trim();
    return null;
  }

  function toggleWarningTask(taskId: string) {
    if (expandedWarningTaskIds.has(taskId)) {
      expandedWarningTaskIds.delete(taskId);
    } else {
      expandedWarningTaskIds.add(taskId);
    }
    renderRunPanel();
  }

  function syncHistorySelection() {
    const body = el('monthlyRunHistoryBody');
    body.querySelectorAll<HTMLElement>('[data-history-row]').forEach((row) => {
      row.classList.toggle('is-selected', Number(row.dataset.historyRow) === activeHistoryId);
    });
  }

  async function openHistoricalRun(history: MonthlyRunHistoryRecord) {
    if (isRunning) return;
    activeHistoryId = history.id;
    activeRunMonth = history.monthKey;
    syncHistorySelection();

    if (!history.workflowRunId) {
      activeRun = null;
      expandedWarningTaskIds.clear();
      renderRunPanel(tt('historyMissingRun'));
      notify(tt('historyMissingRun'), { type: 'warning' });
      return;
    }

    activeRun = null;
    expandedWarningTaskIds.clear();
    renderRunPanel(tt('loadingHistoryRun'), 'loading');

    try {
      const run = await runClient.getRun(history.workflowRunId, { light: true });
      if (activeHistoryId !== history.id) return;
      activeRun = run;
      expandedWarningTaskIds.clear();
      getMonthlyRunWarningTaskIds(run).forEach((taskId) => expandedWarningTaskIds.add(taskId));
      renderRunPanel();
    } catch (error) {
      if (activeHistoryId !== history.id) return;
      activeRun = null;
      renderRunPanel(tt('historyLoadFailed'));
      notify(error instanceof Error ? error.message : tt('historyLoadFailed'), { type: 'error' });
    }
  }

  async function finalizeAfterRun(month: string) {
    if (!activeRun) return;
    if (activeRun.artifacts.some((artifact) => artifact.artifactType === 'file')) {
      // The run just wrote new files; the cached library predates them.
      await refreshProductFiles({ force: true });
    }
    if (activeRun.status === 'completed' || activeRun.status === 'completed_with_warnings') {
      await refreshSummary(month);
    }
  }

  function renderRunPanel(overrideMessage?: string, mode: 'normal' | 'loading' = 'normal') {
    const panel = el('monthlyRunPanel');
    const summary = el('monthlyRunSummary');
    const taskList = el('monthlyRunTaskList');
    const progressBar = el('monthlyRunProgressBar');
    const progressText = el('monthlyRunProgressText');
    const actions = el('monthlyRunActions');
    const busyHint = el('monthlyRunReviewBusy');
    const continueButton = el<HTMLButtonElement>('btnMonthlyRunContinue');
    const skipButton = el<HTMLButtonElement>('btnMonthlyRunSkip');
    const run = activeRun;
    // Cleared here so the empty/loading branches cannot leave a stale "still finishing" note behind.
    busyHint.textContent = '';

    panel.classList.remove('hidden');
    if (!run) {
      if (mode === 'loading') {
        summary.classList.remove('hidden');
        summary.innerHTML = `<span class="monthly-run-status monthly-run-status--running">${escapeHtml(overrideMessage ?? tt('loadingHistoryRun'))}</span>`;
        taskList.innerHTML = `<div class="monthly-run-empty">${escapeHtml(tt('emptyRunState'))}</div>`;
        progressBar.style.width = '0%';
        progressText.textContent = '0 / 0';
        actions.classList.add('hidden');
        return;
      }
      if (isMonthlyRunAttentionMessage(overrideMessage)) {
        summary.classList.remove('hidden');
        summary.innerHTML = `<span class="monthly-run-status monthly-run-status--failed">${escapeHtml(overrideMessage)}</span>`;
      } else {
        summary.classList.add('hidden');
        summary.innerHTML = '';
      }
      taskList.innerHTML = `<div class="monthly-run-empty">${escapeHtml(tt('emptyRunState'))}</div>`;
      progressBar.style.width = '0%';
      progressText.textContent = '0 / 0';
      actions.classList.add('hidden');
      return;
    }

    const completedStates = new Set<WorkflowExecutionTaskState>([
      'completed',
      'warning',
      'failed',
      'blocked',
      'skipped',
    ]);
    const reached = run.steps.filter((step) => completedStates.has(step.status)).length;
    const total = run.steps.length;
    const ratio = total ? Math.min(1, reached / total) : 0;
    const pendingApprovals = run.approvals.filter((approval) => approval.status === 'pending');
    const review = getMonthlyRunReviewActions(run, isSubmittingReview);
    const statusCode = run.status === 'completed_with_warnings' ? 'warning' : run.status;
    const shouldShowSummary =
      isMonthlyRunAttentionMessage(overrideMessage) ||
      Boolean(run.errorMessage) ||
      isMonthlyRunAttentionStatus(run.status);
    if (shouldShowSummary) {
      summary.classList.remove('hidden');
      summary.innerHTML = `<span class="monthly-run-status monthly-run-status--${escapeHtml(statusCode)}">${escapeHtml(statusLabel(run.status, lang()))}</span>${
        overrideMessage || run.errorMessage ? `<span>${escapeHtml(overrideMessage ?? run.errorMessage)}</span>` : ''
      }`;
    } else {
      summary.classList.add('hidden');
      summary.innerHTML = '';
    }
    progressBar.style.width = `${ratio * 100}%`;
    progressText.textContent = pendingApprovals.length
      ? `${reached} / ${total} · ${tt('reviewRequired')}`
      : `${reached} / ${total}`;
    taskList.innerHTML = run.steps
      .map((step, index) => {
        const warningMessage = step.status === 'warning' ? getWarningMessageForTask(run, step.taskId) : null;
        const failureMessage =
          step.status === 'failed' || step.status === 'blocked'
            ? step.result?.kind === 'assert'
              ? step.result.assertion.failureMessage
              : (step.errorMessage?.trim() ?? '')
            : '';
        const isWarningExpandable = Boolean(warningMessage);
        const isExpanded = isWarningExpandable && expandedWarningTaskIds.has(step.taskId);
        const isAwaitingReview = review.pendingTaskIds.includes(step.taskId);
        return `
        <div
          class="monthly-run-task monthly-run-task--${step.status} ${isWarningExpandable ? 'monthly-run-task--expandable' : ''} ${isExpanded ? 'is-expanded' : ''}"
          ${isWarningExpandable ? `data-warning-row-task-id="${escapeHtml(step.taskId)}"` : ''}
        >
          <span class="monthly-run-task__index">${step.status === 'completed' ? '✓' : step.status === 'running' ? '…' : String(index + 1).padStart(2, '0')}</span>
          <div class="monthly-run-task__main">
            <strong>${escapeHtml(step.taskName)}</strong>
            <span>${escapeHtml(step.description || step.operatorCode)}</span>
            ${
              isWarningExpandable
                ? `<button type="button" class="monthly-run-task__warning-toggle" data-warning-task-id="${escapeHtml(step.taskId)}">
                    ${escapeHtml(isExpanded ? tt('hideWarningDetails') : tt('showWarningDetails'))}
                  </button>`
                : ''
            }
            ${
              isAwaitingReview
                ? `<div class="monthly-run-task__review">
                    <button type="button" class="btn btn-primary btn-sm" data-review-decision="approved"${
                      review.isSubmitting ? ' disabled' : ''
                    }>${escapeHtml(tt('reviewAndContinue'))}</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-review-decision="skipped"${
                      review.isSubmitting ? ' disabled' : ''
                    }>${escapeHtml(tt('skipDownstream'))}</button>
                    ${review.isSubmitting ? `<span class="monthly-run-task__review-hint">${escapeHtml(tt('reviewSubmitting'))}</span>` : ''}
                  </div>`
                : ''
            }
          </div>
          <span class="monthly-run-task__status">${escapeHtml(taskStateLabel(step.status, lang()))}</span>
          ${isExpanded && warningMessage ? `<div class="monthly-run-task__warning-detail">${escapeHtml(warningMessage)}</div>` : ''}
          ${failureMessage ? `<div class="monthly-run-task__failure-detail">${escapeHtml(failureMessage)}</div>` : ''}
        </div>`;
      })
      .join('');

    // Scope to the button: the row itself used to carry the same attribute, so a click ran the
    // handler twice (button, then bubbled to the row) and toggled straight back to collapsed.
    taskList.querySelectorAll<HTMLElement>('button[data-warning-task-id]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        const taskId = node.dataset.warningTaskId;
        if (!taskId) return;
        toggleWarningTask(taskId);
      });
    });

    // The row looks clickable (`cursor: pointer`), so let it expand the warning too — buttons inside
    // it keep their own behaviour. Clicks targeting a button are ignored here to avoid a double toggle.
    taskList.querySelectorAll<HTMLElement>('[data-warning-row-task-id]').forEach((row) => {
      row.addEventListener('click', (event) => {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('button')) return;
        const taskId = row.dataset.warningRowTaskId;
        if (!taskId) return;
        toggleWarningTask(taskId);
      });
    });

    taskList.querySelectorAll<HTMLButtonElement>('button[data-review-decision]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (node.disabled) {
          // Only reachable through the keyboard/AT path while the same decision is already in flight.
          notify(tt('reviewSubmitting'), { type: 'warning' });
          return;
        }
        void approveActiveRun(node.dataset.reviewDecision === 'skipped' ? 'skipped' : 'approved');
      });
    });

    continueButton.textContent = tt('reviewAndContinue');
    skipButton.textContent = tt('skipDownstream');
    continueButton.disabled = review.isSubmitting;
    skipButton.disabled = review.isSubmitting;
    continueButton.classList.toggle('hidden', review.pendingTaskIds.length === 0);
    skipButton.classList.toggle('hidden', review.pendingTaskIds.length === 0);
    actions.classList.toggle('hidden', review.pendingTaskIds.length === 0);
    busyHint.textContent = review.isSubmitting ? tt('reviewSubmitting') : '';
    // Keep the panel honest even when no poll loop of our own is alive (parked run, other tab, a
    // request that died): one watch per run, stopped as soon as the run reaches a terminal status.
    void followRun(run.id);
  }

  async function refreshHistory(month = el<HTMLInputElement>('monthlyRunMonth').value) {
    const query = month ? `?month=${encodeURIComponent(month)}&limit=20` : '?limit=20';
    const data = await api<{ items: MonthlyRunHistoryRecord[] }>(`/api/monthly-runs${query}`);
    renderHistory(data.items);
  }

  function renderHistory(items: MonthlyRunHistoryRecord[]) {
    const body = el('monthlyRunHistoryBody');
    if (!items.length) {
      body.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:28px;color:#64748b;">${escapeHtml(tt('noHistory'))}</td></tr>`;
      return;
    }
    body.innerHTML = items
      .map((item) => {
        const canDelete = isMonthlyRunHistoryDeletable(item.status);
        const inputSummary = item.inputFiles.length
          ? `${escapeHtml(item.inputFiles.filter((input) => input.fileId || input.fileName).length.toString())}/${escapeHtml(item.inputFiles.length.toString())} ${escapeHtml(tt('fileCount'))}`
          : '-';
        const inputDetails = item.inputFiles.length
          ? item.inputFiles
              .map(
                (input) => `
                  <div class="monthly-run-history__input-item">
                    <span class="monthly-run-history__input-label">${escapeHtml(input.label)}</span>
                    <span class="monthly-run-history__input-value">${escapeHtml(input.fileName ?? (input.fileId ? `#${input.fileId}` : '-'))}</span>
                  </div>`,
              )
              .join('')
          : `<div class="monthly-run-history__input-empty">${escapeHtml(tt('noInputSnapshot'))}</div>`;
        return `
        <tr class="monthly-run-history__row${item.id === activeHistoryId ? ' is-selected' : ''}" data-history-row="${item.id}">
          <td class="monthly-run-history__run-cell">
            <button class="table-link-button table-link-button--subtle" data-history-toggle="${item.id}" type="button">
              ${item.workflowRunId ? `#${item.workflowRunId}` : `${escapeHtml(tt('runHistory'))} #${item.id}`}
            </button>
          </td>
          <td>
            <button class="table-link-button table-link-button--subtle" data-history-toggle="${item.id}" type="button">${inputSummary}</button>
          </td>
          <td><span class="monthly-run-status monthly-run-status--${escapeHtml(item.status === 'completed_with_warnings' ? 'warning' : item.status)}">${escapeHtml(statusLabel(item.status, lang()))}</span></td>
          <td>${escapeHtml(item.producedFileName ?? (item.producedFileId ? `#${item.producedFileId}` : '-'))}</td>
          <td>${escapeHtml(formatDateTime(item.triggeredAt))}</td>
          <td>${escapeHtml(item.errorMessage ?? '-')}</td>
          <td><button class="btn btn-danger btn-sm" data-history-delete="${item.id}" type="button" ${canDelete ? '' : `disabled title="${escapeHtml(tt('cannotDeleteRunning'))}"`}>${escapeHtml(tt('delete'))}</button></td>
        </tr>
        <tr class="monthly-run-history__detail-row hidden" data-history-detail="${item.id}">
          <td colspan="7">
            <div class="monthly-run-history__detail">
              <div class="monthly-run-history__detail-header">
                <strong>Input</strong>
                <span>${escapeHtml(item.monthKey)}</span>
              </div>
              <div class="monthly-run-history__input-list">${inputDetails}</div>
            </div>
          </td>
        </tr>`;
      })
      .join('');

    body.querySelectorAll<HTMLElement>('[data-history-toggle]').forEach((button) => {
      button.addEventListener('click', () => {
        const historyId = button.dataset.historyToggle;
        if (!historyId) return;
        const history = items.find((item) => item.id === Number(historyId));
        if (!history) return;
        const detailRow = body.querySelector<HTMLElement>(`[data-history-detail="${historyId}"]`);
        detailRow?.classList.toggle('hidden');
        void openHistoricalRun(history);
      });
    });
    body.querySelectorAll<HTMLElement>('[data-history-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        const historyId = Number(button.dataset.historyDelete);
        if (!historyId) return;
        const history = items.find((item) => item.id === historyId);
        const approvalNotice = history?.status === 'waiting_approval' ? `\n${tt('deleteWaitingApprovalNotice')}` : '';
        // Deleting the record now removes every output/ file the run wrote, not only the summary
        // workbook this row shows, so the confirmation must not promise a single file.
        const outputNotice = `\n${tt('outputDeleteNotice')}${tt('outputDeleteNoticeSuffix')}`;
        if (
          !(await confirmAction(`${tt('deleteHistoryConfirm')}${approvalNotice}${outputNotice}`, {
            title: tt('deleteHistoryTitle'),
            confirmText: tt('delete'),
            tone: 'danger',
          }))
        )
          return;
        await api(`/api/monthly-runs/${historyId}`, { method: 'DELETE' });
        if (activeHistoryId === historyId) {
          activeHistoryId = null;
          activeRun = null;
          activeRunMonth = null;
          renderRunPanel();
        }
        await Promise.all([
          refreshHistory(),
          refreshFiles({ force: true }),
          refreshInstance(),
          refreshProductFiles({ force: true }),
        ]);
        const month = el<HTMLInputElement>('monthlyRunMonth').value;
        if (month) await refreshSummary(month);
        notify(tt('historyDeleted'), { type: 'success' });
      });
    });
  }

  return {
    init,
    onActivate,
    openForMonth,
    applyLanguage() {
      renderSourceInfo();
      renderBusinessDefinedInputConfiguration();
      renderRunPanel();
      void refreshHistory();
    },
  };
}

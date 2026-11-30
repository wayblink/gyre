import type { MonthlyRunSourceDefinition, MonthlyRunSourceSheetField } from '../../shared/types.js';
import { isRecord, parseJson } from '../utils/json.js';

export type OrderedMonthlyRunSourceDefinition = MonthlyRunSourceDefinition & { order: number };

function readSheetFields(value: unknown): MonthlyRunSourceSheetField[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const fields = value
    .map((item) => {
      if (!isRecord(item)) return null;
      const key = String(item.key ?? '').trim();
      const defaultSheetName = String(item.defaultSheetName ?? '').trim();
      if (!key || !defaultSheetName) return null;
      return {
        key,
        label: String(item.label ?? '').trim() || key,
        defaultSheetName,
      };
    })
    .filter((item): item is MonthlyRunSourceSheetField => Boolean(item));
  const unique = new Map(fields.map((field) => [field.key, field]));
  return unique.size ? [...unique.values()] : undefined;
}

function readOptionalCategory(value: unknown): MonthlyRunSourceDefinition['optionalCategory'] {
  return value === 'inherit' || value === 'validation' || value === 'supplement' ? value : undefined;
}

/**
 * Monthly page's rich source definitions, derived from the DB workflow's fileRefs.properties
 * metadata (workflow definitions are DB-owned; see CLAUDE.md). jsonb does not preserve key order,
 * so entries carry an explicit `order` used to sort them back into display order.
 */
export function monthlySourcesFromSchemaOrdered(schemaJson: unknown): OrderedMonthlyRunSourceDefinition[] {
  const schema = parseJson<Record<string, unknown>>(schemaJson, {});
  const fileRefs = isRecord(schema.fileRefs) ? schema.fileRefs : {};
  const properties = isRecord(fileRefs.properties) ? (fileRefs.properties as Record<string, unknown>) : {};
  return Object.entries(properties)
    .map(([sourceKey, raw]) => {
      const field = isRecord(raw) ? raw : {};
      return {
        sourceKey,
        sourceGroup: field.sourceGroup === 'futu' ? ('futu' as const) : ('shareworks' as const),
        taskId: typeof field.taskId === 'string' ? field.taskId : '',
        label: typeof field.label === 'string' ? field.label : sourceKey,
        description: typeof field.description === 'string' ? field.description : '',
        sheetFields: readSheetFields(field.sheetFields),
        defaultSheetName: typeof field.defaultSheetName === 'string' ? field.defaultSheetName : null,
        allowSheetNameOverride: field.allowSheetNameOverride === true,
        required: field.required === true,
        hidden: field.hidden === true,
        optionalCategory: readOptionalCategory(field.optionalCategory),
        fileTemplate: typeof field.fileTemplate === 'string' ? field.fileTemplate : undefined,
        order: typeof field.order === 'number' ? field.order : 0,
      };
    })
    .sort((left, right) => left.order - right.order);
}

export function monthlySourcesFromSchema(schemaJson: unknown): MonthlyRunSourceDefinition[] {
  return monthlySourcesFromSchemaOrdered(schemaJson).map(({ order: _order, ...source }) => source);
}

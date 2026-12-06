/**
 * Column types for the output writers, derived from the schema rather than from the rows:
 * a column keeps its type however few records are written, and a variable that mixes
 * numbers with text codes (0, 1, ".m") is stored so that a validator reads back the very
 * values that were written.
 */
import type { Column, ColumnType } from './io/types.js';
import type { RecordModel, TableModel, ValueModel } from './schema/model.js';

type Scalar = 'boolean' | 'int32' | 'int64' | 'double' | 'string';

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

function integerType(lo: number, hi: number): Scalar {
  return lo >= INT32_MIN && hi <= INT32_MAX ? 'int32' : 'int64';
}

function typeOf(value: ValueModel): ColumnType {
  let scalar: Scalar | undefined;
  let nested: ColumnType | undefined;
  let mixed = false;
  const add = (next: Scalar): void => {
    if (scalar === undefined || scalar === next) {
      scalar = next;
      return;
    }
    const numeric = (kind: Scalar): boolean => kind === 'int32' || kind === 'int64' || kind === 'double';
    if (numeric(scalar) && numeric(next)) {
      scalar = scalar === 'double' || next === 'double' ? 'double' : scalar === 'int64' || next === 'int64' ? 'int64' : 'int32';
      return;
    }
    mixed = true;
  };
  for (const cell of value.cells) {
    switch (cell.type) {
      case 'const':
        if (cell.value === null) break; // every column is nullable
        if (typeof cell.value === 'boolean') add('boolean');
        else if (typeof cell.value === 'string') add('string');
        else if (typeof cell.value === 'number') add(Number.isInteger(cell.value) ? integerType(cell.value, cell.value) : 'double');
        else mixed = true;
        break;
      case 'number': {
        const [lo, hi] = cell.set.hull;
        add(cell.set.integersOnly ? integerType(lo, hi) : 'double');
        break;
      }
      case 'string':
        add('string');
        break;
      case 'array': {
        const element = cell.model.element;
        const list: ColumnType = { type: 'list', items: element && cell.model.prefix.length === 0 ? typeOf(element) : { type: 'json' } };
        if (nested) mixed = true;
        nested = list;
        break;
      }
      default: {
        const struct: ColumnType = cell.model.type === 'record' ? { type: 'struct', fields: fieldsOf(cell.model) } : { type: 'json' };
        if (nested) mixed = true;
        nested = struct.type === 'struct' && struct.fields.length === 0 ? { type: 'json' } : struct;
      }
    }
  }
  if (mixed || (nested && scalar !== undefined)) return { type: 'json' };
  if (nested) return nested;
  return { type: scalar ?? 'string' };
}

function fieldsOf(record: RecordModel): Column[] {
  const mayBePresent = new Set<number>();
  for (const atom of record.atoms) if (atom.type === 'present') mayBePresent.add(atom.variable);
  const columns: Column[] = [];
  for (const variable of record.variables) {
    if (variable.forbidden) continue;
    if (!variable.declared && !variable.required && !mayBePresent.has(variable.index)) continue;
    columns.push({ name: variable.name, type: typeOf(variable) });
  }
  return columns;
}

/** The columns of the table, in schema order, typed for the output writers. */
export function columnsOf(model: TableModel): Column[] {
  return fieldsOf(model.record);
}

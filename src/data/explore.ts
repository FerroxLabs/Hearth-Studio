import { linkedSum } from "./analysis";
import {scanDelimited,type DataTable,type Field} from "./delimited";
import type { DataRow } from "./export";

export type ColumnType = "text" | "number" | "date";
export type TypeChoices = Record<number, ColumnType>;
export type TypedFilter = { column: number; op: "eq" | "lt" | "gt" | "blank"; value: string };
export type ColumnProfile = {
  type: ColumnType; blanks: number; exceptions: number; distinct: number;
  blankRows: number[]; exceptionRows: number[]; min?: string | number; max?: string | number;
  minRow?: number; maxRow?: number; measure?: string;
};

export function typedValue(raw: string, type: ColumnType): string | number | undefined {
  const text = raw.trim();
  if (!text) return;
  if (type === "text") return raw;
  if (type === "number") {
    if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return;
    const value = Number(text);
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return;
    return value;
  }
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return;
  const value = Date.parse(text);
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== text) return;
  return text;
}

export function inferColumn(table: DataTable, column: number): ColumnType {
  const populated = table.rows.filter(row => row[column]?.value.trim());
  if (!populated.length) return "text";
  if (populated.every(row => typedValue(row[column].value, "number") !== undefined)) return "number";
  if (populated.every(row => typedValue(row[column].value, "date") !== undefined)) return "date";
  return "text";
}

export function profileData(table: DataTable, overrides: TypeChoices) {
  const seen = new Set<string>(), duplicateRows: number[] = [];
  let duplicates = 0;
  table.rows.forEach((row, index) => {
    const key = JSON.stringify(row.map(cell => cell.value));
    if (seen.has(key)) {
      duplicates++;
      if (duplicateRows.length < 5) duplicateRows.push(index + 2);
    } else seen.add(key);
  });
  seen.clear()
  const columns = table.header.map((field, index): ColumnProfile => {
    const type = overrides[index] ?? inferColumn(table, index);
    const result: ColumnProfile = { type, blanks: 0, exceptions: 0, distinct: 0, blankRows: [], exceptionRows: [] };
    const distinct = new Set<string>();
    table.rows.forEach((row, rowIndex) => {
      const raw = row[index].value;
      if (!raw.trim()) {
        result.blanks++;
        if (result.blankRows.length < 5) result.blankRows.push(rowIndex + 2);
        return;
      }
      distinct.add(raw);
      const value = typedValue(raw, type);
      if (value === undefined) {
        result.exceptions++;
        if (result.exceptionRows.length < 5) result.exceptionRows.push(rowIndex + 2);
      } else if (type !== "text") {
        if (result.min === undefined || value < result.min) { result.min = value; result.minRow = rowIndex + 2; }
        if (result.max === undefined || value > result.max) { result.max = value; result.maxRow = rowIndex + 2; }
      }
    });
    if (type === "number" && !result.exceptions) {
      try { result.measure = linkedSum(table, { column: field.value }).units || "unitless"; }
      catch { /* Existing numeric and unit policy refused this candidate. */ }
    }
    result.distinct = distinct.size;
    return result;
  });
  return { coverage: table.rows.length, duplicates, duplicateRows, columns };
}

export type DataProfile = ReturnType<typeof profileData>;

export function filterByType(rows: DataRow[], rule: TypedFilter, type: ColumnType): DataRow[] {
  if (rule.op === "blank") return rows.filter(entry => !entry.row[rule.column].value.trim());
  const target = typedValue(rule.value, type);
  if (target === undefined) return [];
  return rows.filter(entry => {
    const value = typedValue(entry.row[rule.column].value, type);
    if (value === undefined) return false;
    if (rule.op === "lt") return value < target;
    if (rule.op === "gt") return value > target;
    return value === target;
  });
}

export function sortByType(rows: DataRow[], column: number, type: ColumnType, descending = false): DataRow[] {
  const direction = descending ? -1 : 1;
  return rows.map(entry => ({ entry, value: typedValue(entry.row[column].value, type) }))
    .sort((a, b) => {
      if (a.value === undefined) return b.value === undefined ? 0 : 1;
      if (b.value === undefined) return -1;
      const ordering = type === "text" ? String(a.value).localeCompare(String(b.value))
        : a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
      return direction * ordering;
    }).map(item => item.entry);
}


// Only the read-only profiler can share cells. Editor spans remain independent.
export function profileSource(text:string,kind:string,overrides:TypeChoices){
  const rows:Field[][]=[]
  let header:Field[]=[]
  const common=new Map<string,Field>()
  const delimiter=scanDelimited(text,kind,row=>{
    if(!header.length){header=row;return}
    for(let i=0;i<row.length;i++){
      const field=row[i]
      if(field.value.length>40)continue
      const known=common.get(field.value)
      if(known)row[i]=known
      else if(common.size<4096)common.set(field.value,Object.freeze(field))
    }
    rows.push(row)
  })
  return profileData({header,rows,delimiter},overrides)
}

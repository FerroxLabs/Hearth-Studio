import { linkedSum } from "./analysis";
import { groupedChartSvg } from "./export";
import { parseDelimited, type DataTable, type Field } from "./delimited";
import { inferColumn, profileData, typedValue, type ColumnType } from "./explore";

type Column = { id: string; label: string; type: ColumnType; measureComplete?: boolean };
type Row = { id: string; cells: string[] };
type Projection = { columns: Column[]; rows: Row[] };
type Operation = "describe_table" | "aggregate_rows" | "preview_chart";
type Arguments = { measure?: string; group?: string };

const refusal = (detail: string) => new Error("M2_DATA: " + detail);
const field = (value: string): Field => ({value,from:0,to:0,quoted:false});

function pick(columns: Column[], id: string | undefined) {
  const index = columns.findIndex(column => column.id === id);
  if (index < 0) throw refusal("Choose an approved column.");
  return index;
}

function grouped(projection: Projection, index: number) {
  const type = projection.columns[index].type;
  const groups = new Map<string | number | undefined,{label:string;indices:number[]}>();
  for (const [i,row] of projection.rows.entries()) {
    const raw = row.cells[index];
    const key = typedValue(raw,type);
    if (key === undefined && raw.trim()) throw refusal("The grouping column has an invalid typed value.");
    const entry = groups.get(key);
    if (entry) entry.indices.push(i);
    else groups.set(key,{label:key === undefined ? "(blank)" : String(key),indices:[i]});
    if (groups.size > 100) throw refusal("Choose no more than 100 groups.");
  }
  return [...groups.values()];
}

export function dataOperation(name: Operation, projection: Projection, input: Arguments = {}) {
  const labels = projection.columns.map(column=>column.label.trim().toLowerCase());
  if (!labels.length || labels.some(label=>!label) || new Set(labels).size !== labels.length) {
    throw refusal("Use distinct, named projected columns.");
  }
  const table: DataTable = {delimiter:",",header:projection.columns.map(column=>field(column.label)),rows:projection.rows.map(row=>row.cells.map(field))};
  const coverage = projection.rows.length;
  const rowRef = (sourceRow: number) => projection.rows[sourceRow-2].id;
  if (name === "describe_table") {
    const types = Object.fromEntries(projection.columns.map((column,index)=>[index,column.type]));
    const profile = profileData(table,types);
    return {
      coverage,duplicateRows:profile.duplicates,duplicateExamples:profile.duplicateRows.map(rowRef),
      columns:profile.columns.map((stats,index)=>{
        const column = projection.columns[index];
        return {
          id:column.id,label:column.label,type:stats.type,blanks:stats.blanks,distinct:stats.distinct,
          exceptions:stats.exceptions,blankExamples:stats.blankRows.map(rowRef),exceptionExamples:stats.exceptionRows.map(rowRef),
          ...(stats.minRow === undefined ? {} : { min:{value:stats.min,row:rowRef(stats.minRow)} }),
          ...(stats.maxRow === undefined ? {} : { max:{value:stats.max,row:rowRef(stats.maxRow)} }),
          ...(column.measureComplete === true && stats.measure !== undefined ? {sumCandidateUnits:stats.measure} : {}),
        };
      }),
    };
  }
  if (name !== "aggregate_rows" && name !== "preview_chart") throw refusal("This data operation is unavailable.");
  if (name === "aggregate_rows" && input.measure === undefined && input.group === undefined) return {coverage,count:coverage};
  const measure = projection.columns[pick(projection.columns,input.measure)];
  if (measure.type !== "number" || measure.measureComplete !== true) {
    throw refusal("The measure lacks a complete approved numeric and unit scope.");
  }
  if (!coverage) throw refusal("There are no approved rows to total.");
  // Validate the full authorized scope before grouping so consistent
  // USD and EUR groups cannot disguise a mixed-unit source.
  const total = linkedSum(table,{column:measure.label});
  if (input.group === undefined) {
    if (name === "preview_chart") throw refusal("Choose an approved grouping column.");
    return {coverage,measure:measure.id,value:total.value,units:total.units,rows:projection.rows.map(row=>row.id)};
  }
  const groupIndex = pick(projection.columns,input.group);
  const series = grouped(projection,groupIndex).map(({label,indices})=>{
    const subtotal = linkedSum({...table,rows:indices.map(index=>table.rows[index])},{column:measure.label});
    if (subtotal.units !== total.units) throw refusal("The selected groups use inconsistent units.");
    return {label,value:subtotal.value,units:subtotal.units,rows:indices.map(index=>projection.rows[index].id)};
  });
  if (name === "aggregate_rows") return {coverage,measure:measure.id,group:input.group,series};
  const title = measure.label + " by " + projection.columns[groupIndex].label;
  const caption = title + " · " + coverage + " approved rows";
  const svg = groupedChartSvg({
    title,scope:caption,series:series.map(item=>({key:item.label,value:item.value,units:item.units})),
  });
  return {coverage,caption,svg,series};
}


// The host grants the complete set of columns for each approved row. Never
// accept client-supplied type or unit-completeness flags.
export function approvedRows(text:string,kind:'csv'|'tsv'): Projection {
  const table=parseDelimited(text,kind)
  if (!table.header.length || table.header.length>32 || table.rows.length>5000 ||
      table.header.length*table.rows.length>80000) throw refusal('Select fewer rows or columns.')
  return {
    columns:table.header.map((field,index)=>({
      id:'c'+(index+1),label:field.value,type:inferColumn(table,index),
      // Only complete, unambiguous numeric measures in this exact projection may be summed.
      measureComplete:(()=>{try{linkedSum(table,{column:field.value});return true}catch{return false}})(),
    })),
    rows:table.rows.map((row,index)=>({id:'r'+(index+1),cells:row.map(field=>field.value)})),
  }
}

export {exactAnalysisTotal, exactAnalysisStatistics} from './analysis'

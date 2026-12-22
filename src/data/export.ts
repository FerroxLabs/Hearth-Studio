import { delimiterOf, encodeField, type DataTable, type Field } from "./delimited";
import { formatSum } from "./analysis";
import { cellAt, checkedPivotAmount, isRateCurrency, pivotAmount, pivotSchema, type PivotReport } from "./pivot";
import { scanRowReader } from "./table-transfer";
import type { TypeChoices } from "./explore";

export type DataExportKind = "csv" | "tsv" | "svg" | "png" | "xlsx";
export type DataPublication = {kind: DataExportKind; name: string; content: string};
export type DataInsertion = {revision: number; markdown?: string; png?: string; caption: string};
export type DataRow = {row: Field[]; index: number};
export type DataScope = "full" | "view" | "selected";
export type ChartSnapshot = {title: string; scope: string; capturedAt?: number; series: {key: string; value: number; units: string}[]};
export type TableSnapshot = {
  table: DataTable; visible: DataRow[]; selected: number[]; revision: number;
  columnTypes?: Readonly<Record<number, "text" | "number" | "date">>;
  name: string; ordering: string; filter?: string; eol: string; chart?: ChartSnapshot;
  drill?: {required: number; summary: string};
};

export type CapturedTableSnapshot = TableSnapshot & {capturedAt: number};

const drillHeaders = ["Source row", "Operation", "Units", "Input scale", "Adjustment", "Calculated amount", "Source revision", "Contributor count"];
const rateDrillHeaders = ["Source row", "Operation", "Units", "Input scale", "Numerator", "Denominator", "Source revision", "Contributor count"];
const drillError = "The source records changed. Run the pivot again.";
const drillLimit = "Choose a smaller drill. Exports support up to 100,000 records, 256 columns, 1.2 million cells and 12 million characters including provenance.";
const fieldValue = (value: string): Field => ({value, from: 0, to: 0, quoted: false});

// Read projected rows on demand. Neither preview nor publishing needs a
// second permanent table or the original packed table's viewport cache.
function drillRows<T>(length: number, read: (position: number) => T): T[] {
  return new Proxy(new Array<T>(length).fill(undefined as unknown as T), {
    get(target, key, receiver) {
      if (typeof key === "string") {
        const position = Number(key);
        if (Number.isInteger(position) && position >= 0 && position < length && String(position) === key)
          return read(position);
      }
      return Reflect.get(target, key, receiver);
    }
  });
}

function exactUnits(value: number): string {
  const cents = Math.abs(checkedPivotAmount(value));
  return (value < 0 ? "-" : "") + Math.floor(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}

export function drillSnapshot(table: DataTable, report: PivotReport, indexes: readonly number[],
    overrides: TypeChoices, revision: number, eol: string): CapturedTableSnapshot {
  const plan = {...report.plan};
  const rate = plan.op === "rate";
  const headers = rate ? rateDrillHeaders : drillHeaders;
  const required = headers.length;
  const width = table.header.length + required;
  if (!indexes.length) throw new Error("No contributing source records.");
  if (indexes.length > 100000 || width > 256 || (indexes.length + 1) * width > 1_200_000)
    throw new Error(drillLimit);
  if (report.schema !== pivotSchema(table, overrides)) throw new Error(drillError);
  const contributors = cellAt(report)?.rows;
  if (!contributors || contributors.length > 100000 || indexes.length > contributors.length)
    throw new Error(drillError);
  const available = new Set(contributors);
  const sourceIndexes = indexes.slice();
  for (const i of sourceIndexes) {
    if (!Number.isInteger(i) || i < 0 || i >= table.rows.length || !available.delete(i)) throw new Error(drillError);
  }
  const used = new Set(headers.map(name => name.toLowerCase()));
  const normalized = (name: string) => name.trim().normalize("NFC").toLowerCase();
  const originalNames = new Set(table.header.map(field => normalized(field.value)));
  const header = [...headers.map(fieldValue), ...table.header.map(field => {
    let name = field.value;
    if (used.has(normalized(name))) {
      let n = 0;
      do {
        n++;
        name = field.value + (n === 1 ? " (source)" : " (source " + n + ")");
      } while (used.has(normalized(name)) || originalNames.has(normalized(name)));
    }
    used.add(normalized(name));
    return name === field.value ? field : {...field, value: name};
  })];
  const numeric = plan.op !== "count" && plan.op !== "distinct";
  const scale = numeric ? plan.scale : "Not applicable";
  const unit = rate ? report.rateCurrency ?? "" : report.unit;
  const sourceColumn = (name?: string) => table.header.findIndex(field => field.value === name);
  const id = sourceColumn(plan.id), measure = sourceColumn(plan.measure), adjustment = sourceColumn(plan.adjust);
  if (id < 0 || (numeric && (measure < 0 || (plan.adjust && adjustment < 0)))) throw new Error(drillError);
  const denominator = sourceColumn(plan.denominator), currency = sourceColumn(plan.currency);
  if (!rate && (plan.version === 3 || report.rateCurrency !== undefined || report.unit === "%")) throw new Error(drillError);
  if (rate && (report.unit !== "%" || !isRateCurrency(unit) || plan.version !== 3 ||
      !["units", "cents"].includes(plan.scale) || denominator < 0 || currency < 0 || plan.adjust !== "" ||
      plan.when !== undefined || plan.operator !== "+" || plan.complete !== false || report.adjustments !== undefined ||
      new Set([id, measure, denominator, currency, sourceColumn(plan.group), sourceColumn(plan.period)]).size !== 6 ||
      sourceColumn(plan.group) < 0 || sourceColumn(plan.period) < 0)) throw new Error(drillError);
  const evidence = report.adjustments;
  if (plan.when && (!evidence || evidence.values.length !== table.rows.length ||
      evidence.applied.length !== table.rows.length)) throw new Error(drillError);
  const read = scanRowReader(table);
  function project(index: number): Field[] {
    const source = read(index);
    if (!source || source.length !== table.header.length) throw new Error(drillError);
    let status = "Not applicable", calculated = "";
    if (rate) {
      if (source[currency].value.trim().toUpperCase() !== unit) throw new Error(drillError);
      const divisor = pivotAmount(source[denominator].value, plan.scale, index + 2);
      if (divisor <= 0) throw new Error(drillError);
      status = exactUnits(pivotAmount(source[measure].value, plan.scale, index + 2));
      calculated = exactUnits(divisor);
    } else if (numeric) {
      if (plan.when && evidence) {
        status = evidence.applied[index] ? "Applied" : "Skipped";
        calculated = exactUnits(evidence.values[index]);
      } else {
        let amount = pivotAmount(source[measure].value, plan.scale, index + 2);
        if (plan.adjust) {
          status = "Applied";
          amount = checkedPivotAmount(amount + (plan.operator === "+" ? 1 : -1) *
            pivotAmount(source[adjustment].value, plan.scale, index + 2));
        }
        calculated = exactUnits(amount);
      }
    }
    return [String(index + 2), plan.op, unit, scale, status, calculated, String(revision), String(sourceIndexes.length)]
      .map(fieldValue).concat(source);
  }
  // Check the projected size including the mandatory fields, using transient
  // rows. Large source-only fields outside this drill are never read.
  const characters = (row: Field[]) => row.reduce((length, field) => {
    const value = spreadsheetValue(field.value);
    // Bound either delimited format, with spreadsheet protection enabled.
    let size = value.length;
    if (field.quoted || /[",\t\r\n]/.test(value)) {
      size += 2;
      for (let quote = value.indexOf('"'); quote !== -1; quote = value.indexOf('"', quote + 1)) size++;
    }
    return length + size;
  }, width - 1 + eol.length);
  let length = characters(header);
  for (const index of sourceIndexes) {
    length += characters(project(index));
    if (length > 12000000) throw new Error(drillLimit);
  }
  const rows = drillRows(sourceIndexes.length, position => project(sourceIndexes[position]));
  const visible = drillRows(sourceIndexes.length, position => ({row: rows[position], index: sourceIndexes[position]}));
  const columnTypes: TypeChoices = {0: "number", 1: "text", 2: "text", 3: "text", 4: rate ? "number" : "text", 5: "number", 6: "number", 7: "number"};
  for (const [index, type] of Object.entries(overrides)) columnTypes[Number(index) + required] = type;
  columnTypes[id + required] = "text";
  const method = numeric && plan.adjust ? " · " + (plan.operator === "+" ? "Add" : "Subtract") +
    " adjustment" + (plan.when ? " when " + plan.when : "") : "";
  const summary = plan.op + " · " + unit + (numeric ? " · Input scale: " + scale +
    (rate ? " · Numerator and denominator in units" : " · Calculated amounts in units") : "") + method;
  return {table: {header, rows, delimiter: table.delimiter}, visible, selected: [], revision, columnTypes,
    name: "Source records", ordering: "Pivot contributor order", eol, capturedAt: Date.now(), drill: {required, summary}};
}

// These inputs are local only. They are never included in a caption or publication.
export type SnapshotInput = {
  table?: DataTable; text: string; revision: number; path?: string | null; kind: string; view: string;
};

export function snapshotChange(captured: SnapshotInput, current: SnapshotInput): "source" | "view" | "none" {
  if (captured.table !== current.table || captured.text !== current.text || captured.revision !== current.revision ||
      captured.path !== current.path || captured.kind !== current.kind) return "source";
  return captured.view === current.view ? "none" : "view";
}

export function snapshotCaption(snapshot: CapturedTableSnapshot, scope: DataScope, count: number): string {
  if (snapshot.drill) {
    if (scope !== "view" || count !== snapshot.visible.length) throw new Error("Export all contributing records in the captured drill.");
    return [snapshot.name, "Revision " + snapshot.revision, "Captured " + new Date(snapshot.capturedAt).toISOString(),
      count + " contributing records", snapshot.drill.summary, snapshot.ordering].join(" · ");
  }
  const label = { full: "Full dataset", view: "Captured view", selected: "Selected rows in captured view" }[scope];
  return [snapshot.name, "Revision " + snapshot.revision, "Captured " + new Date(snapshot.capturedAt).toISOString(),
    label, count + " of " + snapshot.table.rows.length + " rows", scope === "full" ? "Source order" : snapshot.ordering].join(" · ");
}

export function chartCaptureDetails(chart: ChartSnapshot): string {
  if (chart.capturedAt === undefined) return "";
  const units = [...new Set(chart.series.map(bar => bar.units || "unspecified"))].join(", ");
  return "Captured " + new Date(chart.capturedAt).toISOString() + " · " + chart.series.length + (chart.series.length === 1 ? " group" : " groups") + " · Units: " + units;
}

export function rebuildOmissions(previous: TableSnapshot, next: TableSnapshot, omitted: number[]): number[] {
  const before = previous.table.header.map(field => field.value);
  const after = next.table.header.map(field => field.value);
  if (before.length === after.length && before.every((name, index) => name === after[index])) return omitted;
  // Carry only uniquely matched included columns across a changed schema.
  // New and ambiguous columns must be selected explicitly.
  return after.flatMap((name, index) => {
    const original = before.indexOf(name);
    return original >= 0 && before.lastIndexOf(name) === original && after.lastIndexOf(name) === after.indexOf(name) &&
      !omitted.includes(original) ? [] : [index];
  });
}

export function exportRows(snapshot: TableSnapshot, scope: DataScope): DataRow[] {
  if (snapshot.drill && scope !== "view") throw new Error("Export all contributing records in the captured drill.");
  if (scope === "full") return snapshot.table.rows.map((row, index) => ({ row, index }));
  if (scope === "view") return snapshot.visible;
  const selected = new Set(snapshot.selected);
  return snapshot.visible.filter(entry => selected.has(entry.index));
}

function requireDrillColumns(snapshot: TableSnapshot, rows: DataRow[], columns: number[]) {
  if (!snapshot.drill) return;
  if (rows !== snapshot.visible) throw new Error("Export all contributing records in the captured drill.");
  const included = new Set(columns);
  if (included.size !== columns.length || columns.some(index => !Number.isInteger(index) || index < 0 || index >= snapshot.table.header.length) ||
      Array.from({length: snapshot.drill.required}, (_, index) => index).some(index => !included.has(index)))
    throw new Error("Keep all required source record provenance columns.");
}

function spreadsheetValue(value: string): string {
  if (value.length<=16 && /^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value))) return value;
  return /^[\p{White_Space}\uFEFF]*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value;
}

export function serializeTable(snapshot: TableSnapshot, rows: DataRow[], columns: number[], format: "csv" | "tsv", safe: boolean): string {
  requireDrillColumns(snapshot, rows, columns);
  const delimiter = delimiterOf(format);
  const render = (row: Field[]) => columns.map(index => {
    const field = row[index];
    return encodeField(safe ? spreadsheetValue(field.value) : field.value, delimiter, field.quoted);
  }).join(delimiter);
  return [render(snapshot.table.header), ...rows.map(entry => render(entry.row))].join(snapshot.eol);
}

export function worksheetValues(snapshot: TableSnapshot, rows: DataRow[], columns: number[]): string {
  requireDrillColumns(snapshot, rows, columns);
  if (rows.length > 100000 || columns.length > 16384 || (rows.length + 1) * columns.length > 1_200_000) {
    throw new Error("Choose up to 100,000 rows and 1,200,000 cells for XLSX.");
  }
  const headers = columns.map(index => snapshot.table.header[index].value);
  const identifiers = headers.map(name => /\b(?:ids?|identifier|code|zip|postal|account|phone|sku|serial|uuid)\b/i
    .test(name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_.-]+/g, " ")));
  function cell(value: string, ci: number): string | number {
    const choice = snapshot.columnTypes?.[columns[ci]];
    if (identifiers[ci] || choice === "text" || choice === "date" ||
        !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) ||
        value.replace(/[^0-9]/g, "").replace(/^0+/, "").length > 15) return value;
    const numeric = Number(value);
    return Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER && !Object.is(numeric, -0)
      ? numeric : value;
  }
  const values = ({row}: DataRow) => columns.map((index, ci) => cell(row[index].value, ci));
  if (snapshot.drill) return "[" + [JSON.stringify(headers), ...rows.map(entry => JSON.stringify(values(entry)))].join(",") + "]";
  return JSON.stringify([headers, ...rows.map(values)]);
}

export function markdownTable(snapshot: TableSnapshot, rows: DataRow[], columns: number[]): string {
  requireDrillColumns(snapshot, rows, columns);
  const escape = (text: string) => text.replace(/[&|<>"\\`*_~\[\]!]/g, char => "&#" + char.charCodeAt(0) + ";").replace(/\r\n|\r|\n/g, " ");
  const render = (row: Field[]) => "| " + columns.map(index => escape(row[index].value)).join(" | ") + " |";
  return [
    render(snapshot.table.header),
    "| " + columns.map(() => "---").join(" | ") + " |",
    ...rows.map(entry => render(entry.row)),
  ].join("\n");
}

function xml(value: string): string {
  return value
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
    .replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

export function groupedChartSvg(chart: ChartSnapshot): string {
  const width = 920;
  const details = chartCaptureDetails(chart);
  const extraHeight = details ? 24 : 0;
  const height = 100 + extraHeight + 32 * chart.series.length;
  const largest = Math.max(0, ...chart.series.map(bar => Math.abs(bar.value))) || 1;
  const bars = chart.series.map((bar, index) => {
    const length = 190 * Math.abs(bar.value) / largest;
    const y = 81 + extraHeight + 32 * index;
    const chars = Array.from(bar.key);
    const key = chars.length > 38 ? chars.slice(0, 37).join("") + "…" : bar.key;
    return `<g><title>${xml(bar.key)}: ${xml(formatSum(bar.value,bar.units))}</title>
      <text x="24" y="${y + 16}">${xml(key)}</text>
      <rect x="${bar.value < 0 ? 480 - length : 480}" y="${y}" width="${length}" height="20" fill="#196575"/>
      <text x="692" y="${y + 16}">${xml(formatSum(bar.value,bar.units))}</text></g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="chart-title chart-scope" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <title id="chart-title">${xml(chart.title)}</title><desc id="chart-scope">${xml(chart.scope)}. ${details ? xml(details) + ". " : ""}Grouped bar chart. ${chart.series.map(bar => xml(bar.key + ": " + formatSum(bar.value,bar.units))).join("; ")}</desc>
    <rect width="100%" height="100%" fill="#fff"/>
    <g font-family="sans-serif" font-size="14" fill="#18232c">
      <text x="24" y="30" font-size="20" font-weight="bold">${xml(chart.title)}</text>
      <text x="24" y="56">${xml(chart.scope)}</text>
      ${details ? `<text x="24" y="80">${xml(details)}</text>` : ""}
      <path d="M480 ${72 + extraHeight}V${height - 16}" stroke="#8f9ca2"/>${bars}
    </g></svg>`;
}

export async function chartPng(svg: string): Promise<string> {
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Chart rendering is unavailable.");
  ctx.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
}

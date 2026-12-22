import { expect, it } from "vitest";
import { chartCaptureDetails, drillSnapshot, exportRows, groupedChartSvg, markdownTable, rebuildOmissions, serializeTable, snapshotCaption, snapshotChange, worksheetValues, type CapturedTableSnapshot, type SnapshotInput } from "../src/data/export";
import { encodeField, parseDelimited } from "../src/data/delimited";
import { cellAt, runPivot, type PivotPlan } from "../src/data/pivot";
import { packSource, unpackTable } from "../src/data/table-transfer";

function snapshot(): CapturedTableSnapshot {
  const data = Array.from({ length: 2507 }, (_, i) =>
    String(i).padStart(5, "0") + ',-3,"' + (i % 20 === 3 ? "Focus" : "Other") + ' | <abc>\r\n=hello"'
  ).join("\r\n");
  const table = parseDelimited("Code,Amount,Group\r\n" + data, "csv");
  const visible = table.rows.map((row, index) => ({ row, index }))
    .filter(entry => entry.row[2].value.startsWith("Focus")).reverse();
  return { table, visible, selected: [3, 23, 0], revision: 1, name: "Costs", ordering: "Code descending", filter: "PRIVATE_FILTER_CANARY", capturedAt: Date.UTC(2026, 11, 19, 12), eol: "\r\n" };
}

it("exports a cross-page filtered view with its order and requested columns", () => {
  const input = snapshot();
  expect(exportRows(input, "full")).toHaveLength(2507);
  const visible = exportRows(input, "view");
  expect(visible).toHaveLength(126);
  expect(visible[0].index).toBe(2503);
  const decoded = parseDelimited(serializeTable(input, visible, [2, 0, 1], "tsv", false), "tsv");
  expect(decoded.header.map(entry => entry.value)).toEqual(["Group", "Code", "Amount"]);
  expect(decoded.rows.at(-1)?.map(entry => entry.value)).toEqual(["Focus | <abc>\r\n=hello", "00003", "-3"]);
  expect(decoded.rows.map(row => row[1].value)).toEqual(visible.map(entry => entry.row[0].value));
  expect(exportRows(input, "selected").map(entry => entry.index)).toEqual([23, 3]);
});

it("protects formula-like text only on request and preserves negative numeric cells", () => {
  const input = snapshot();
  input.table.rows[3][2].value = " =SUM(2,3)";
  const rows = exportRows(input, "selected");
  const safe = parseDelimited(serializeTable(input, rows, [0, 1, 2], "csv", true), "csv");
  const original = parseDelimited(serializeTable(input, rows, [0, 1, 2], "csv", false), "csv");
  expect(safe.rows.at(-1)?.map(entry => entry.value)).toEqual(["00003", "-3", "' =SUM(2,3)"]);
  expect(original.rows.at(-1)?.[2].value).toBe(" =SUM(2,3)");
});

it("produces inert markdown and SVG with labels, numbers, units and scope", () => {
  const input = snapshot();
  const markdown = markdownTable(input, exportRows(input, "selected"), [1, 2]);
  expect(markdown).toContain("| -3 | Focus &#124; &#60;abc&#62; =hello |");
  const svg = groupedChartSvg({ title: "Costs < Q2", scope: "126 of 2507 rows", series: [{ key: "<script>&", value: -3, units: "USD" }] });
  expect(svg).toContain('role="img"');
  expect(svg).toContain("126 of 2507 rows");
  expect(svg).toContain("&lt;script&gt;&amp;");
  expect(svg).not.toContain("<script>");
  expect(svg).toContain("USD");
});

it('keeps small decimal charts legible and protects plus-prefixed identifiers',()=>{
 const svg=groupedChartSvg({title:'Scores',scope:'all',series:[{key:'A',value:0.001,units:''}]})
 expect(svg).toContain('width="190"')
 const input=snapshot()
 input.table.rows[3][2].value='+0012'
 const safe=parseDelimited(serializeTable(input,exportRows(input,'selected'),[0,1,2],'csv',true),'csv')
 expect(safe.rows.at(-1)?.[2].value).toBe("'+0012")
})

it("distinguishes stale view inputs from changed source identity, including equal-count views", () => {
  const input = snapshot();
  const captured: SnapshotInput = {
    table: input.table, text: "data", revision: 1, path: "/private/Costs.csv", kind: "csv",
    view: JSON.stringify(["Focus", null, {}, 0, true, "Table", 0, -1, -1, [3, 23]])
  };
  expect(snapshotChange(captured, {...captured})).toBe("none");
  for (const view of [
    ["Other", null, {}, 0, true, "Table", 0, -1, -1, [3, 23]],
    ["Focus", null, {}, 0, true, "Table", 0, -1, -1, [23, 43]],
    ["Focus", {column: 1, op: "lt", value: "10"}, {}, 0, true, "Table", 0, -1, -1, [3, 23]],
    ["Focus", null, {1: "number"}, 0, true, "Table", 0, -1, -1, [3, 23]],
    ["Focus", null, {}, 0, false, "Table", 0, -1, -1, [3, 23]],
    ["Focus", null, {}, 0, true, "Chart", 2, 1, 1, [3, 23]],
  ]) expect(snapshotChange(captured, {...captured, view: JSON.stringify(view)})).toBe("view");
  for (const change of [{text: "new data"}, {revision: 2}, {path: "/private/Other.csv"}, {kind: "tsv"}, {table: undefined}]) {
    expect(snapshotChange(captured, {...captured, ...change})).toBe("source");
  }
});

it("labels captured scope and UTC without exposing raw filters in captions or charts", () => {
  const input = snapshot();
  expect(snapshotCaption(input, "selected", exportRows(input, "selected").length)).toBe(
    "Costs · Revision 1 · Captured 2026-12-19T12:00:00.000Z · Selected rows in captured view · 2 of 2507 rows · Code descending"
  );
  expect(snapshotCaption(input, "view", exportRows(input, "view").length)).not.toContain("PRIVATE_FILTER_CANARY");
  expect(snapshotCaption(input, "full", input.table.rows.length)).toContain("Full dataset · 2507 of 2507 rows · Source order");
  const chart = {title: "Amount by Group", scope: "Costs · Captured view · 126 of 2507 rows", capturedAt: input.capturedAt,
    series: [{key: "Focus", value: -3, units: "EUR"}]};
  const details = chartCaptureDetails(chart);
  expect(details).toBe("Captured 2026-12-19T12:00:00.000Z · 1 group · Units: EUR");
  const svg = groupedChartSvg(chart);
  expect(svg).toContain(details);
  expect(svg).not.toContain("PRIVATE_FILTER_CANARY");
});

it("retains exact compatible column choices and requires selection of new or ambiguous columns", () => {
  const input = snapshot();
  expect(rebuildOmissions(input, input, [1])).toEqual([1]);
  const next = {...input, table: parseDelimited("Group,Amount,Code,New\na,-3,c,x", "csv")};
  expect(rebuildOmissions(input, next, [1])).toEqual([1, 3]);
  // Exercise the mapper's defensive handling of an ambiguous header directly.
  // The parser rejects this shape before an export snapshot can be constructed.
  const ambiguous = parseDelimited("Code,Alias,Amount\na,b,-3", "csv");
  ambiguous.header[1] = {...ambiguous.header[1], value: "Code"};
  expect(rebuildOmissions(input, {...input, table: ambiguous}, [])).toEqual([0, 1]);
});

const plan: PivotPlan = {
  version: 2, when: "negative", bucket: "month", op: "sum", id: "Reference", period: "Month",
  group: "Category", measure: "Gross", adjust: "Adjustment", operator: "-", currency: "Currency",
  scale: "cents", complete: false
};
const provenance = ["Source row", "Operation", "Units", "Input scale", "Adjustment", "Calculated amount",
  "Source revision", "Contributor count"];
const sourceFields = ["Reference", "Month", "Category", "Gross", "Adjustment", "Currency", "Source row",
  "Source row (source)", "Memo", "Custom text"];

it("exports every contributor in report order, including unseen pages and exact conditional amounts, with fixed provenance", async () => {
  const records = Array.from({length: 42}, (_, i) => [
    String(i).padStart(5, "0"), "2026-12", i === 41 ? "Other group" : "Focus",
    "1001", i % 2 ? "-102" : "102", "USD", "Original row", "Original duplicate suffix",
    i === 39 ? "=SUM(1,2)" : "Memo " + i, String(i + 100)
  ]);
  const text = [sourceFields, ...records].map(row => row.map(value => encodeField(value, ",")).join(",")).join("\r\n");
  const table = parseDelimited(text, "csv");
  const scope = records.map((_, i) => i).reverse().filter(i => i % 7 !== 0);
  const types = {0: "number", 9: "text"} as const;
  const report = await runPivot(table, plan, types, text.length, () => true, scope);
  const indexes = cellAt(report, "Focus", "2026-12")!.rows;
  expect(indexes).toEqual(scope.filter(i => i !== 41));
  expect(indexes.length).toBeGreaterThan(25);
  const input = drillSnapshot(table, report, indexes, types, 4, "\r\n");
  const rows = exportRows(input, "view");
  expect(rows.map(entry => entry.index)).toEqual(indexes);
  expect(input.drill?.required).toBe(provenance.length);
  expect(input.table.header.map(field => field.value)).toEqual([...provenance, ...sourceFields.map(
    field => field === "Source row" ? "Source row (source 2)" : field === "Adjustment" ? "Adjustment (source)" : field)]);
  const columns = input.table.header.map((_, i) => i);
  for (const kind of ["csv", "tsv"] as const) {
    const exported = serializeTable(input, rows, columns, kind, false);
    expect(exported).toContain("\r\n");
    const parsed = parseDelimited(exported, kind);
    expect(parsed.rows.map(row => row.map(field => field.value))).toEqual(indexes.map(i => [
      String(i + 2), "sum", "USD", "cents", i % 2 ? "Applied" : "Skipped",
      i % 2 ? "11.03" : "10.01", "4", String(indexes.length), ...records[i]
    ]));
    const safe = parseDelimited(serializeTable(input, rows, columns, kind, true), kind);
    expect(safe.rows[indexes.indexOf(39)][provenance.length + 8].value).toBe("'=SUM(1,2)");
  }
  const sheet = JSON.parse(worksheetValues(input, rows, columns));
  expect(sheet[1]).toEqual([indexes[0] + 2, "sum", "USD", "cents", "Skipped", 10.01, 4, indexes.length,
    ...records[indexes[0]].map((value, index) => index === 3 || index === 4 ? Number(value) : value)]);
  expect(sheet[indexes.indexOf(39) + 1][provenance.length + 8]).toBe("=SUM(1,2)");
  expect(sheet.every((row: (string | number)[]) => typeof row[provenance.length] === "string")).toBe(true);
  const caption = snapshotCaption(input, "view", rows.length);
  expect(caption).toContain("Revision 4");
  expect(caption).toContain(indexes.length + " contributing records");
  expect(caption).toContain("Subtract adjustment when negative");
  expect(caption).not.toContain("Focus");
  expect(markdownTable(input, rows, columns)).toContain("| 41 | sum | USD | cents | Applied | 11.03 | 4 | " + indexes.length + " | 00039");
  // No operation can widen this snapshot to all source rows. Required
  // provenance survives optional original-column omission in every format.
  for (const scope of ["full", "selected"] as const) expect(() => exportRows(input, scope)).toThrow(/contributing records/);
  const required = columns.slice(0, provenance.length);
  expect(parseDelimited(serializeTable(input, rows, required, "csv", false), "csv").rows).toHaveLength(indexes.length);
  expect(() => serializeTable(input, rows, required.slice(1), "csv", false)).toThrow(/provenance/);
  expect(() => worksheetValues(input, rows, required.slice(1))).toThrow(/provenance/);
  expect(() => markdownTable(input, rows, required.slice(1))).toThrow(/provenance/);
  expect(() => serializeTable(input, rows.slice(0, 25), columns, "csv", false)).toThrow(/contributing records/);
  expect(() => drillSnapshot(table, report, [0], types, 4, "\r\n")).toThrow(/source records changed/);
  expect(() => drillSnapshot(table, report, [1, 1], types, 4, "\r\n")).toThrow(/source records changed/);
  expect(() => drillSnapshot(table, report, indexes, {}, 4, "\r\n")).toThrow(/source records changed/);
});

it("uses exact signed amounts for unconditional and plain numeric methods, and does not invent per-row distinct amounts", async () => {
  const text = "Reference,Month,Category,Gross,Adjustment,Currency\na,2026-12,Focus,-1001,102,USD\nb,2026-12,Focus,2000,-5,USD";
  const table = parseDelimited(text, "csv");
  for (const [method, statuses, amounts, scale, unit] of [
    [{...plan, when: undefined, version: 1}, ["Applied", "Applied"], ["-11.03", "20.05"], "cents", "USD"],
    [{...plan, when: undefined, version: 1, adjust: "", op: "mean"}, ["Not applicable", "Not applicable"], ["-10.01", "20.00"], "cents", "USD"],
    [{...plan, when: undefined, version: 1, op: "count"}, ["Not applicable", "Not applicable"], ["", ""], "Not applicable", "records"],
    [{...plan, when: undefined, version: 1, op: "distinct"}, ["Not applicable", "Not applicable"], ["", ""], "Not applicable", "distinct"]
  ] as const) {
    const report = await runPivot(table, method, {}, text.length);
    const snapshot = drillSnapshot(table, report, cellAt(report)!.rows, {}, 0, "\n");
    expect(snapshot.visible.map(({row}) => row[4].value)).toEqual(statuses);
    expect(snapshot.visible.map(({row}) => row[5].value)).toEqual(amounts);
    expect(snapshot.visible[0].row[3].value).toBe(scale);
    expect(snapshot.visible[0].row[2].value).toBe(unit);
  }
});

it("exports exact rate components as mandatory currency amounts for only the captured contributors", async () => {
  const text = "Reference,Month,Category,Returned,Gross,Currency,Numerator,Denominator\n" +
    "00001,2026-12,Focus,-1,2,USD,source numerator,source denominator\n" +
    "00002,2026-12,Focus,9,90,USD,source numerator,source denominator\n" +
    "00003,2026-12,Decoy,9999,1,EUR,source numerator,source denominator";
  const table = parseDelimited(text, "csv");
  const method: PivotPlan = {...plan, version: 3, op: "rate", measure: "Returned", denominator: "Gross", adjust: "", operator: "+", when: undefined};
  const report = await runPivot(table, method, {}, text.length, () => true, [1, 0]);
  const indexes = cellAt(report, "Focus", "2026-12")!.rows;
  const input = drillSnapshot(table, report, indexes, {}, 7, "\n");
  const rows = exportRows(input, "view");
  const headers = [...provenance.slice(0, 4), "Numerator", "Denominator", ...provenance.slice(6)];
  expect(input.drill?.required).toBe(headers.length);
  expect(input.table.header.map(field => field.value)).toEqual([...headers, "Reference", "Month", "Category", "Returned", "Gross", "Currency", "Numerator (source)", "Denominator (source)"]);
  const required = headers.map((_, i) => i);
  const expected = [["3", "rate", "USD", "cents", "0.09", "0.90", "7", "2"], ["2", "rate", "USD", "cents", "-0.01", "0.02", "7", "2"]];
  for (const kind of ["csv", "tsv"] as const) {
    const parsed = parseDelimited(serializeTable(input, rows, required, kind, true), kind);
    expect(parsed.header.map(field => field.value)).toEqual(headers);
    expect(parsed.rows.map(row => row.map(field => field.value))).toEqual(expected);
  }
  expect(JSON.parse(worksheetValues(input, rows, required))).toEqual([headers,
    [3, "rate", "USD", "cents", 0.09, 0.90, 7, 2], [2, "rate", "USD", "cents", -0.01, 0.02, 7, 2]]);
  expect(markdownTable(input, rows, required)).toContain("| 2 | rate | USD | cents | -0.01 | 0.02 | 7 | 2 |");
  expect(snapshotCaption(input, "view", rows.length)).toContain("rate · USD · Input scale: cents · Numerator and denominator in units");
  for (const omitted of [4, 5]) {
    const columns = required.filter(index => index !== omitted);
    expect(() => serializeTable(input, rows, columns, "csv", true)).toThrow(/provenance/);
    expect(() => worksheetValues(input, rows, columns)).toThrow(/provenance/);
    expect(() => markdownTable(input, rows, columns)).toThrow(/provenance/);
  }
  expect(() => drillSnapshot(table, report, [2], {}, 7, "\n")).toThrow(/source records changed/);
  for (const patch of [{unit: "USD"}, {rateCurrency: undefined}, {rateCurrency: "EUR"},
    {plan: {...method, denominator: "Missing"}}, {plan: {...method, denominator: "Returned"}},
    {plan: {...method, version: 1 as const}}, {plan: {...method, adjust: "Gross"}}]) {
    expect(() => drillSnapshot(table, {...report, ...patch}, indexes, {}, 7, "\n")).toThrow(/source records changed/);
  }
  table.rows[0][4].value = "0";
  expect(() => drillSnapshot(table, report, indexes, {}, 7, "\n")).toThrow(/source records changed/);
});

it("preflights projected row, width, cell and character bounds", async () => {
  const text = "Reference,Month,Category,Gross,Adjustment,Currency\na,2026-12,Focus,100,0,USD";
  const table = parseDelimited(text, "csv");
  const report = await runPivot(table, plan, {}, text.length);
  expect(() => drillSnapshot(table, report, [], {}, 1, "\n")).toThrow(/No contributing/);
  expect(() => drillSnapshot(table, report, new Array(100001).fill(0), {}, 1, "\n")).toThrow(/100,000 records/);
  const extra = Array.from({length: 243}, (_, i) => "Extra" + i);
  const wideText = text.split("\n").map((line, i) => line + "," + (i ? extra.map(() => "").join(",") : extra.join(","))).join("\n");
  const wide = parseDelimited(wideText, "csv");
  const wideReport = await runPivot(wide, plan, {}, wideText.length);
  expect(() => drillSnapshot(wide, wideReport, [0], {}, 1, "\n")).toThrow(/256 columns/);
  const cellWidth = {...table, header: wide.header.slice(0, 12)};
  expect(() => drillSnapshot(cellWidth, report, new Array(60000).fill(0), {}, 1, "\n")).toThrow(/1.2 million cells/);
  // A source just below the accepted pivot limit would exceed that bound
  // after adding the required provenance fields.
  const [heading, data] = text.split("\n");
  const prefix = heading + ",Memo\n" + data + ",";
  const large = prefix + "x".repeat(12000000 - prefix.length);
  const largeTable = parseDelimited(large, "csv");
  const largeReport = await runPivot(largeTable, plan, {}, large.length);
  expect(() => drillSnapshot(largeTable, largeReport, [0], {}, 1, "\n")).toThrow(/12 million characters/);
});

it("does not warm packed source rows or permanently retain projected rows during drill export", async () => {
  const text = "Reference,Month,Category,Gross,Adjustment,Currency\n" +
    Array.from({length: 6000}, (_, i) => i + ",2026-12,Focus,100,1,USD").join("\n");
  const table = (await unpackTable(text, packSource(text, "csv")))!;
  const cached = () => Object.getOwnPropertyDescriptor(table.rows, "5999")?.value;
  expect(cached()).toBeUndefined();
  const report = await runPivot(table, plan, {}, text.length, () => true, [5999, 3, 2999]);
  const snapshot = drillSnapshot(table, report, cellAt(report)!.rows, {}, 2, "\n");
  expect(snapshot.visible[0].row[provenance.length].value).toBe("5999");
  const rows = exportRows(snapshot, "view");
  const columns = snapshot.table.header.map((_, i) => i);
  expect(serializeTable(snapshot, rows, columns, "csv", false)).toContain("6001,sum");
  expect(JSON.parse(worksheetValues(snapshot, rows, columns))[1][provenance.length]).toBe("5999");
  expect(cached()).toBeUndefined();
  expect(Object.getOwnPropertyDescriptor(snapshot.table.rows, "0")?.value).toBeUndefined();
});

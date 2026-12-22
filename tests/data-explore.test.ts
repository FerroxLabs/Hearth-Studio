import { expect, it } from "vitest";
import { filterByType, inferColumn, profileData, sortByType, typedValue } from "../src/data/explore";
import { parseDelimited } from "../src/data/delimited";
import { linkedSum } from "../src/data/analysis";

it("keeps row identities and exact coverage through a typed filter", () => {
  const source = "Code,Amount\n" + Array.from({length: 31}, (_, i) =>
    String(i + 1).padStart(4, "0") + "," + (i === 30 ? 70 : 1)).join("\n");
  const table = parseDelimited(source, "csv");
  const view = filterByType(table.rows.map((row, index) => ({ row, index })), { column: 1, op: "lt", value: "70" }, "number");
  expect(view.map(row => row.index)).toEqual(Array.from({length: 30}, (_, i) => i));
  expect(linkedSum(table, { column: "Amount" }).value).toBe(100);
  expect(linkedSum(table, { column: "Amount", rows: view.map(row => row.index + 1) }).value).toBe(30);
  expect(inferColumn(table, 0)).toBe("text");
  expect(table.rows[0][0].value).toBe("0001");
});

it("sorts numbers numerically, preserves ties and makes type choices reversible", () => {
  const table = parseDelimited("Code,Amount\n0012,10\n0040,2\n0051,2\n", "csv");
  const rows = table.rows.map((row,index) => ({row,index}));
  expect(sortByType(rows, 1, inferColumn(table, 1)).map(row => row.index)).toEqual([1,2,0]);
  expect(sortByType(rows, 1, "text").map(row => row.index)).toEqual([0,1,2]);
  expect(profileData(table, { 1: "text" }).columns[1].type).toBe("text");
  expect(profileData(table, {}).columns[1].type).toBe("number");
  expect(rows[0].row[0].value).toBe("0012");
});

it("profiles missing, duplicate and invalid values with source rows and safe measures", () => {
  const table = parseDelimited("ID,Value,Currency,Date\n0012,3,USD,2026-01-01\n0013,4,EUR,01/02/26\n0013,4,EUR,01/02/26\n0014,,EUR,2026-02-30\n", "csv");
  const p = profileData(table, { 3: "date" });
  expect(p).toMatchObject({ coverage: 4, duplicates: 1, duplicateRows: [4] });
  expect(p.columns[1]).toMatchObject({ blanks: 1, blankRows: [5], min: 3, minRow: 2, max: 4, maxRow: 3 });
  expect(p.columns[1].measure).toBeUndefined();
  expect(p.columns[0].measure).toBeUndefined();
  expect(inferColumn(table, 3)).toBe("text");
  expect(p.columns[3]).toMatchObject({ exceptions: 3, exceptionRows: [3,4,5] });
  expect(typedValue("2026-02-30", "date")).toBeUndefined();
  expect(typedValue("0012", "number")).toBeUndefined();
});

it('does not add calendar fields, rates, or store numbers as currency',()=>{
  const table=parseDelimited('Year,Month,Store,Rate,Units,Amount,Unit\n2026,3,27,0.05,3,80,USD\n2026,5,17,0.04,4,90,USD','csv')
  for(const column of ['Year','Month','Store','Rate']) expect(()=>linkedSum(table,{column})).toThrow()
  expect(linkedSum(table,{column:'Units'})).toMatchObject({value:7,units:''})
  expect(linkedSum(table,{column:'Amount'})).toMatchObject({value:170,units:'USD'})
})

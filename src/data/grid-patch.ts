import type { DataTable, Field } from './delimited'

export type InverseCell = { source:string; row:number; column:number; field:Field }

// Retain just the prior source (also owned by the document history) and the
// field needed for a single inverse. Never retain another full parsed table.
export function replaceGridCell(table:DataTable, source:string, row:number, column:number, field:Field) {
  const old=table.rows[row][column]
  const shift=field.to-old.to
  const rows=table.rows.slice()
  const next=rows[row].slice()
  next[column]=field
  rows[row]=next
  if (shift) {
    const moved=(cell:Field):Field=>({
      from:cell.from+shift, to:cell.to+shift, value:cell.value, quoted:cell.quoted,
    })
    for (let c=column+1;c<next.length;c++) next[c]=moved(next[c])
    for (let r=row+1;r<rows.length;r++) rows[r]=rows[r].map(moved)
  }
  return {table:{...table,rows},inverse:{source,row,column,field:old}}
}

export function restoreGridCell(table:DataTable, current:string, expected:string, patch?:InverseCell) {
  if (!patch || patch.source!==expected) return
  return replaceGridCell(table,current,patch.row,patch.column,patch.field)
}

import { encodeField, parseDelimited } from './data/delimited';
import type { GroundedResponse } from './intelligence';

export interface ResultRequest {
  generation?:string
  totals?: {preview:import('./data/analysis-brief').AggregatePreview; sourceCount:number; filter?:string; comparison:boolean}
  aggregate?: boolean; identity?: string; guidedWriting?:boolean; styleOnly?:boolean; freshConsent?:boolean; usesReference?:boolean;
  // Local dependency only. Never include it in the provider payload or evidence.
  styleReference?: {key:string; revision:number; path:string|null; name:string};
  sources?: {id:string; revision:number; name:string}[];
  id: string; revision: number; name: string; scopeId: string; text: string;
  label: string; kind: string; question: string; fileKind: string;
}

export interface CopilotResult extends Omit<GroundedResponse, 'tasks'> {
  request: ResultRequest;
  generated: boolean; unavailable?:boolean;
  localShortening?:boolean;
  decisionExcerpts?:{line:number;text:string}[];
  usage?:{input?:number;output?:number};reportedModel?:string
  provider?: string; model?: string;
  rowEvidence?:string[];
  tasks?: GroundedResponse['tasks'];
}

export type Preset = 'Tasks' | 'People' | 'Dates' | 'Amounts';
export interface ResultRow { values: string[]; quote?: string }
export interface ResultTable { headers: string[]; rows: ResultRow[] }

export function resultTable(result: CopilotResult, preset: Preset): ResultTable | null {
  if (result.request.kind !== 'Extract') return null;
  if (result.request.fileKind === 'csv' || result.request.fileKind === 'tsv') {
    const { header, rows } = parseDelimited(result.request.text, result.request.fileKind);
    return {
      headers: header.map(field => field.value),
      rows: rows.map(row => ({ values: row.map(field => field.value) })),
    };
  }
  if (preset === 'Tasks') return {
    headers: ['Task', 'Owner', 'Date'],
    rows: (result.tasks ?? []).map(task => ({ values: [task.task, task.owner, task.date], quote: task.quote })),
  };
  return {
    headers: [preset === 'People' ? 'Person' : preset === 'Dates' ? 'Date' : 'Amount', 'Source passage'],
    rows: (result.presets?.[preset] ?? []).map(item => ({ values: [item.value, item.quote], quote: item.quote })),
  };
}

export function needsSpreadsheetEscape(value: string) {
  return /^[\p{White_Space}\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(value);
}

export function resultCsv(table: ResultTable) {
  return [table.headers, ...table.rows.map(row => row.values)].map(row =>
    row.map(value => encodeField(needsSpreadsheetEscape(value) ? "'" + value : value, ',')).join(','),
  ).join('\r\n');
}

function markdownCell(value: string) {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\|<>&`*_~\[\]!]/g, char => '&#' + char.charCodeAt(0) + ';');
}

export function resultMarkdown(table: ResultTable) {
  const row = (values: string[]) => '| ' + values.map(markdownCell).join(' | ') + ' |';
  return [row(table.headers), row(table.headers.map(() => '---')), ...table.rows.map(item => row(item.values))].join('\n');
}

// The condensed view can reference a list. Standalone copies need that evidence.
export function resultText({answer,rowEvidence}:Pick<CopilotResult,'answer'|'rowEvidence'>) {
  if (!rowEvidence?.length) return answer;
  return [answer,...rowEvidence.map((text,i)=>'List '+(i+1)+' · '+text)].join('\n\n');
}

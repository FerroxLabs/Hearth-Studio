export interface Suggestion {
  quote: string;
  replacement?: string;
  reason: string;
  detail: string;
  offset: number;
  line: number;
  earlier?: Pick<Suggestion, 'quote' | 'offset' | 'line'>;
}
export interface SpellingPreference {
  locale: 'en-GB' | 'en-US';
  origin: string;
}

export const suggestionScanLimit = 250_000;
const listPrefix = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+/;
const taskPrefix = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\][ \t]*/;
const fenceMarker = /^(`{3,}|~{3,})(.*)$/;
function columns(prefix: string) {
  let width = 0;
  for (const char of prefix) width += char === '\t' ? 4 - width % 4 : 1;
  return width;
}
function tableDelimiter(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split('|').every(cell => /^:?-+:?$/.test(cell.trim()));
}

const months = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const monthDate = new RegExp(`\\b(?:\\d{1,2}(?:st|nd|rd|th)?[ \\t]+${months}|${months}\\.?[ \\t]+\\d{1,2}(?:st|nd|rd|th)?)\\b`, 'i');
const deadlines = [
  /\b(?:today|tomorrow|tonight|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|EOD|COB|noon|midnight)\b/i,
  /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|(?<![\d.])\d{1,2}\.\d{1,2}\.\d{2,4}(?![\d.])/,
  /\b(?:by|due(?: on)?|before|on)\s+\d{1,2}\/\d{1,2}\b/i,
  monthDate,
  /\b(?:\d{1,2}:\d{2}(?:[ \t]*[ap]\.?m\.?)?|\d{1,2}[ \t]*[ap]\.?m\.?)\b/i,
  /\b(?:(?:next|this)[ \t]+(?:day|week|month|year)|end[ \t]+of[ \t]+(?:(?:the|this|next)[ \t]+)?(?:day|week|month|year))\b/i,
  /\b(?:in|within)[ \t]+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)[ \t]+(?:(?:business|calendar)[ \t]+)?(?:hours?|days?|weeks?|months?)\b/i,
];
const voidTags = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;

// Deliberately require complete, ordinary sentences and lower-case words. This
// excludes names, identifiers, quotations, and punctuation used by markup.
const plainSpellingProse = /^(?:\p{Lu}\p{Ll}*(?:,?[ \t]+\p{Ll}+){2,}[.!?](?:[ \t]+|$))+$/u;
function spellingWord(line: string, locale: SpellingPreference['locale']) {
  if (!plainSpellingProse.test(line.trim())) return undefined;
  const words = locale === 'en-GB' ? /(?<!\p{L})(?:color|center)(?!\p{L})/u : /(?<!\p{L})(?:colour|centre)(?!\p{L})/u;
  return line.match(words)?.[0];
}

// Keep track of quotations that wrap over more than one line. Apostrophes
// within words are not quotation delimiters.
function quoteAfterLine(line: string, quote: string) {
  for (const match of line.matchAll(/["“”'‘’]/g)) {
    const mark = match[0];
    const afterLetter = /\p{L}/u.test(line[match.index - 1] ?? '');
    if ((mark === "'" || mark === '’') && afterLetter && /\p{L}/u.test(line[match.index + 1] ?? '')) continue;
    if (quote) {
      if (mark === quote) quote = '';
    } else if (mark === '“') quote = '”';
    else if (mark === '‘') quote = '’';
    else if (mark === '"' || (mark === "'" && !afterLetter)) quote = mark;
  }
  return quote;
}

// Protect raw HTML, paired comments and math across lines. Quoted HTML
// attributes may contain >, so they cannot terminate a tag.
function markupGuard() {
  const opened: string[] = [];
  let terminator = '';
  let tag: { name: string; closing: boolean; quote: string; last: string } | undefined;
  const outside = () => !opened.length && !terminator && !tag;
  function scan(line: string) {
    let protectedLine = !outside();
    let i = 0;
    const opener = /%%|\$\$|<(?:!--|!\[CDATA\[|\?|!|(\/?)([a-z][\w:-]*)(?=[ \t>]|\/>|$))/gi;
    while (i < line.length) {
      if (terminator) {
        const end = line.indexOf(terminator, i);
        if (end < 0) break;
        i = end + terminator.length;
        terminator = '';
      } else if (tag) {
        const char = line[i++];
        if (tag.quote) {
          if (char === tag.quote) tag.quote = '';
        } else if (char === '"' || char === "'") {
          tag.quote = char;
          tag.last = char;
        } else if (char === '>') {
          if (tag.closing) {
            if (opened.at(-1) === tag.name) opened.pop();
          } else if (tag.last !== '/' && !voidTags.test(tag.name)) opened.push(tag.name);
          tag = undefined;
        } else if (char !== ' ' && char !== '\t') tag.last = char;
      } else {
        opener.lastIndex = i;
        const match = opener.exec(line);
        if (!match) break;
        protectedLine = true;
        i = opener.lastIndex;
        if (match[0] === '%%' || match[0] === '$$') {
          if (!opened.length) terminator = match[0];
        } else if (match[0] === '<!--') terminator = '-->';
        else if (match[0].toUpperCase() === '<![CDATA[') terminator = ']]>';
        else if (match[0] === '<?') terminator = '?>';
        else if (match[0] === '<!') terminator = '>';
        else tag = { name: match[2].toLowerCase(), closing: !!match[1], quote: '', last: '' };
      }
    }
    return protectedLine;
  }
  return { scan, outside };
}


type DecisionPassage = Pick<Suggestion, 'quote' | 'offset' | 'line'> & {
  subject: string;
  date: string;
  withdrawn: boolean;
};

// A narrow grammar for explicit dated decisions in ordinary prose.
// Exact names and calendar dates are required; no inference from proximity.
function datedDecision(line: string, position: Pick<Suggestion, 'offset' | 'line'>): DecisionPassage | undefined {
  const prefix = line.match(/^On (\d{4}-\d{2}-\d{2}), (.+)\.$/);
  const suffix = line.match(/^(.+) on (\d{4}-\d{2}-\d{2})\.$/);
  const date = prefix?.[1] ?? suffix?.[2];
  const statement = prefix?.[2] ?? suffix?.[1];
  if (!date || !statement) return;
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) return;
  const actor = '(?:[Tt]he (?:board|committee|team|council|management)|[Ww]e)';
  const withdrawal = statement.match(new RegExp('^' + actor + ' (?:withdrew|revoked) (?:(?:its|our|their) )?approval for (.+)$')) ??
    statement.match(/^[Aa]pproval for (.+) was (?:withdrawn|revoked)$/);
  const approval = statement.match(new RegExp('^' + actor + ' approved (.+)$')) ??
    statement.match(/^(.+) was approved$/);
  const subject = (withdrawal ?? approval)?.[1];
  if (!subject || !/^(?:[Tt]he )?[\p{L}][\p{L}\d-]*(?: [\p{L}\d][\p{L}\d-]*){0,7}$/u.test(subject) ||
      !/(?:^| )[\p{Lu}][\p{Ll}\d-]+/u.test(subject.replace(/^[Tt]he /, '')) ||
      /^(?:It|This|That|They|We|He|She|I|The|A|An|You|These|Those|One|Another|Each|Either|Neither|Some|Many|Both|All|Others|None|Any|Few|Several|Someone|Somebody|Anyone|Anybody|Everyone|Everybody|Nobody|Noone|Who)$/i.test(subject) ||
      /\b(?:and|or|if|unless|when|because|whether|would|could|might|should|not|never)\b/i.test(subject)) return;
  return { quote: line, ...position, subject, date, withdrawn: !!withdrawal };
}

export function suggestMarkdown(text: string, hidden: readonly number[] = [], spelling?: SpellingPreference): Suggestion[] {
  const dismissed = new Set(hidden);
  const corrections: Suggestion[] = [];
  const style: Suggestion[] = [];
  let spellingNote: Suggestion | undefined;
  const approvals = new Map<string, DecisionPassage>();
  const withdrawals: DecisionPassage[] = [];
  let proseQuote = '';
  const partial = text.length > suggestionScanLimit;
  const lines = text.slice(0, suggestionScanLimit).match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [];
  if (lines.at(-1) === '') lines.pop();
  // Keep one complete lookahead line for table/setext detection. A truncated
  // line (including the CR half of CRLF) cannot be a suggestion or lookahead.
  if (partial) lines.pop();
  let previous = '';
  let fence = '';
  let fenceIndent = 0;
  let listIndent = 0;
  let afterBlank = false;
  let frontmatter = '';
  let table = false;
  let quoted = false;
  let completed = false;
  let reference = false;
  let inlineCode = 0;
  let brackets = 0;
  let destination = 0;
  const markup = markupGuard();
  let offset = 0;
  for (let i = 0; i < lines.length - Number(partial); i++) {
    const raw = lines[i];
    const index = offset;
    offset += raw.length;
    const line = raw.replace(/(?:\r\n|\r|\n)$/, '');
    const next = (lines[i + 1] ?? '').replace(/(?:\r\n|\r|\n)$/, '');
    if (i === 0) {
      frontmatter = line.match(/^\uFEFF?(---|\+\+\+)[ \t]*$/)?.[1] ?? '';
      if (frontmatter) continue;
    }
    if (frontmatter) {
      if (frontmatter === '+++' ? /^\+\+\+[ \t]*$/.test(line) : /^(?:---|\.\.\.)[ \t]*$/.test(line)) frontmatter = '';
      continue;
    }
    const whitespace = line.match(/^[ \t]*/)?.[0] ?? '';
    const indent = columns(whitespace);
    const marker = line.trimStart().match(fenceMarker);
    if (fence) {
      if (indent >= fenceIndent && indent <= fenceIndent + 3 && marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
      previous = '';
      continue;
    }
    if (!markup.outside()) { markup.scan(line); previous = ''; continue; }
    if (!line.trim()) {
      table = quoted = reference = false;
      inlineCode = brackets = destination = 0;
      afterBlank = true;
      continue;
    }
    if (afterBlank && indent < listIndent) {
      listIndent = 0;
      completed = false;
    }
    afterBlank = false;
    const list = line.match(listPrefix)?.[0];
    if (list && !(completed && indent >= listIndent)) {
      listIndent = columns(list);
      completed = /^\[[xX]\]/.test(line.slice(list.length));
      table = quoted = reference = false;
    }
    const nestedIndent = list ? columns(list) : listIndent && indent >= listIndent ? listIndent : 0;
    const opening = list ? line.slice(list.length).match(fenceMarker) : indent <= nestedIndent + 3 ? marker : null;
    if (opening && !(opening[1][0] === '`' && opening[2].includes('`'))) {
      fence = opening[1]; fenceIndent = nestedIndent; previous = ''; continue;
    }
    if (/^ {0,3}>/.test(line)) quoted = true;
    if (/^ {0,3}\[[^\]]+\]:/.test(line)) reference = true;
    if ((line.includes('|') || next.includes('|')) && tableDelimiter(next)) table = true;
    if (table || quoted || completed || reference || indent >= 4 ||
        (list && /(?: {5}|\t)/.test(list.trimStart()))) {
      previous = '';
      continue;
    }

    // Skip entire lines containing code or links; follow open inline spans to
    // their end within the paragraph. The task checkbox is ordinary syntax.
    let protectedLine = !!(inlineCode || brackets || destination);
    let outsideCode = '';
    let cursor = 0;
    for (const run of line.matchAll(/`+/g)) {
      protectedLine = true;
      if (!inlineCode) outsideCode += line.slice(cursor, run.index) + ' ';
      if (!inlineCode) inlineCode = run[0].length;
      else if (inlineCode === run[0].length) inlineCode = 0;
      cursor = run.index + run[0].length;
    }
    if (!inlineCode) outsideCode += line.slice(cursor);
    if (markup.scan(outsideCode)) protectedLine = true;
    const wasQuoted = !!proseQuote;
    proseQuote = quoteAfterLine(outsideCode, proseQuote);
    const body = outsideCode.replace(taskPrefix, '');
    for (let j = 0; j < body.length; j++) {
      const char = body[j];
      if (char === '\\') { j++; continue; }
      if (char === '[') { brackets++; protectedLine = true; }
      else if (char === ']') {
        brackets = Math.max(0, brackets - 1); protectedLine = true;
        if (body[j + 1] === '(') { destination++; j++; }
      } else if (destination && char === '(') destination++;
      else if (destination && char === ')') destination--;
    }
    if (protectedLine || /[\[\]<>|]|~~|\b(?:(?:https?|ftp|file):\/\/|mailto:|www\.)/i.test(body) ||
        /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line) || /^ {0,3}(?:=+|-+)[ \t]*$/.test(next)) {
      previous = '';
      continue;
    }

    const position = { offset: index, line: i + 1 };
    if (!listIndent && !wasQuoted && !proseQuote && !/["“”'‘’]/.test(line)) {
      const decision = datedDecision(line, position);
      if (decision?.withdrawn) {
        if (!dismissed.has(index)) withdrawals.push(decision);
      } else if (decision) {
        const prior = approvals.get(decision.subject);
        if (!prior || decision.date < prior.date) approvals.set(decision.subject, decision);
      }
    }

    if (dismissed.has(index) || corrections.length === 3) {
      previous = line;
      continue;
    }

    const task = !!list && /^(?:\[ \][ \t]+\S|\p{Lu}[^.!?]*?\bwill\s+(?!be\b)\p{L}+)/u.test(line.replace(listPrefix, ''));
    const word = spelling && !spellingNote && !listIndent && !wasQuoted && !proseQuote
      ? spellingWord(line, spelling.locale) : undefined;
    if (task && !deadlines.some(deadline => deadline.test(line))) {
      corrections.push({ quote: line, reason: 'Task has no visible deadline', detail: 'Confirm the timing with the task owner.', ...position });
    } else if (line === previous && /^[A-Za-z].{15}/.test(line)) {
      corrections.push({ quote: raw, replacement: '', reason: 'Repeated passage', detail: 'The same paragraph appears twice in succession.', ...position });
    } else if (word && spelling) {
      const dialect = spelling.locale === 'en-GB' ? 'British' : 'American';
      spellingNote = { quote: line, reason: 'Check spelling preference', detail: `${dialect} spelling from ${spelling.origin}. Check “${word}”.`, ...position };
    } else if (style.length < 3 && /\bmade the decision to\b/i.test(line)) {
      const replacement = line.replace(/\bmade the decision to\b/i, match => {
        if (match === match.toUpperCase()) return 'DECIDED TO';
        return match.startsWith('M') ? 'Decided to' : 'decided to';
      });
      style.push({ quote: line, replacement, reason: 'Shorten a phrase', detail: 'Use a shorter phrase with the same meaning.', ...position });
    }
    previous = line;
  }
  const withdrawal = withdrawals.find(item => {
    const approval = approvals.get(item.subject);
    return approval && approval.date < item.date;
  });
  let decisionNote: Suggestion | undefined;
  if (withdrawal) {
    const { quote, offset, line, subject } = withdrawal;
    const earlier = approvals.get(subject)!;
    decisionNote = {
      quote, offset, line, earlier: { quote: earlier.quote, offset: earlier.offset, line: earlier.line },
      reason: 'Check later withdrawal',
      detail: `Approval for ${subject} is recorded on ${earlier.date}, with withdrawal on ${withdrawal.date}. Review both dated passages.`,
    };
  }
  return [...(decisionNote ? [decisionNote] : []), ...corrections, ...(spellingNote ? [spellingNote] : []), ...style].slice(0, 3);
}

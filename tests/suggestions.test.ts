import { expect, test } from 'vitest';
import { suggestMarkdown, suggestionScanLimit, type SpellingPreference } from '../src/suggestions';
import { spellingPreference, writingReview } from '../src/editor/style-guidance';

test('ranks actionable task without a deadline ahead of wording', () => {
  const text = 'We made the decision to leave.\r\n\r\n- Leo will put the paper charts in the cockpit.';
  const suggestions = suggestMarkdown(text);
  expect(suggestions.map(item => item.reason)).toEqual(['Task has no visible deadline', 'Shorten a phrase']);
  expect(suggestions[0].quote).toBe('- Leo will put the paper charts in the cockpit.');
  expect(suggestions[1].replacement).toBe('We decided to leave.');
  expect(suggestions.every(item => text.slice(item.offset, item.offset + item.quote.length) === item.quote)).toBe(true);
});

test('skips fenced and indented content, completed tasks and explicit deadlines', () => {
  const lines = [
    '~~~text', 'We made the decision to leave.', '- Lee will load the car.', '~~~',
    '    We made the decision to leave.',
    '- [x] Lee loaded the car.',
    '- Lee will load the car by 12 May.',
    '- Lee will be away.',
    'The quote is already concise.',
  ];
  expect(suggestMarkdown(lines.join('\n'))).toEqual([]);
});

test('preserves capitalization when shortening a phrase', () => {
  expect(suggestMarkdown('Made the decision to wait.')[0]?.replacement).toBe('Decided to wait.');
  expect(suggestMarkdown('WE MADE THE DECISION TO WAIT.')[0]?.replacement).toBe('WE DECIDED TO WAIT.');
});


test.each([
  ['front matter', '---\r\ntitle: We made the decision to wait.\n- Lee will load the car.\r...'],
  ['TOML front matter with BOM and matching closer', '\uFEFF+++\r\ntitle = \"We made the decision to wait.\"\n---\r- Lee will load the car.\n+++'],
  ['inline code', 'Keep `made the decision to` as an example.'],
  ['multiline code span', 'A ``sample\nWe made the decision to wait.\n- Lee will load the car.\nends`` here.'],
  ['inline HTML in a code span', '`<div> made the decision to`'],
  ['inline link and embed', '[We made the decision to wait.](https://example.invalid)\n![[We made the decision to wait.]]'],
  ['autolink and URL', 'We made the decision to use <https://example.invalid>.\nWe made the decision to use https://example.invalid.'],
  ['multiline link', '[Example\nWe made the decision to wait.\n](https://example.invalid)'],
  ['multiline link title', '[Example](https://example.invalid\n  "We made the decision to wait."\n)'],
  ['reference definition', '[example]: https://example.invalid\n  "We made the decision to wait."'],
  ['tab indented code', '\tWe made the decision to wait.\n  \t- Lee will load the car.'],
  ['fence closer with trailing text', '````md\n```\nWe made the decision to wait.\n```` ignored\n- Lee will load the car.\n````'],
  ['fence closer with too much indent', '~~~\n    ~~~\nWe made the decision to wait.\n~~~'],
  ['nested list fence', '- Example\n    ~~~\n  We made the decision to wait.\n    ~~~'],
  ['HTML comments', 'Before <!-- comment\nWe made the decision to wait.\n\n- Lee will load the car.\n-->'],
  ['nested HTML with multiline attributes', '<div\n  title=" > still an attribute"\n>\n<span>\nWe made the decision to wait.\n</span>\n- Lee will load the car.\n</div>'],
  ['inline HTML', 'We <em>made the decision to</em> wait.'],
  ['same-line paired comment', 'Keep %% We made the decision to wait. %% here.'],
  ['multiline paired comment', '%% comment\nWe made the decision to wait.\n\n- Lee will load the car.\n%%'],
  ['same-line display math', '$$ We made the decision to wait. $$'],
  ['multiline display math', '$$\nWe made the decision to wait.\n\n- Lee will load the car.\n$$'],
  ['paired delimiters inside a code fence', '```text\n%%\n$$\nWe made the decision to wait.\n```'],
  ['paired delimiters inside inline code', '`%% $$ made the decision to wait`'],
  ['paired delimiters inside HTML', '<div>%% $$ We made the decision to wait.</div>'],
  ['pipe table and missing-pipe row', '| We made the decision to wait. | Task |\n| --- | --- |\nWe made the decision to wait.'],
  ['setext heading', 'We made the decision to wait.\n==='],
  ['quoted passage', '> We made the decision to wait.\nWe made the decision to wait.'],
  ['completed tasks', '- [x] Lee made the decision to wait.\n  We made the decision to wait.\n1. [X] Lee made the decision to wait.\n\n   We made the decision to wait.'],
  ['completed task continuation after a blank', '- [x] Done\n\n  We made the decision to wait.'],
])('skips %s and resumes suggestions in plain prose', (_kind, protectedText) => {
  const sentence = 'They made the decision to leave.';
  const text = `${protectedText}\n\n${sentence}`;
  expect(suggestMarkdown(text)).toEqual([{
    quote: sentence,
    replacement: 'They decided to leave.',
    reason: 'Shorten a phrase',
    detail: 'Use a shorter phrase with the same meaning.',
    offset: text.indexOf(sentence),
    line: text.split(/\r\n|\r|\n/).length,
  }]);
});

test('does not suggest changes inside unclosed protected blocks', () => {
  for (const opener of ['---', '+++', '```markdown', '<!--', '<section>', '%%', '$$']) {
    expect(suggestMarkdown(`${opener}\nWe made the decision to leave.\n\n- Lee will load the car.`)).toEqual([]);
  }
});

test('TOML front matter requires its own closing delimiter', () => {
  expect(suggestMarkdown('+++\n---\nWe made the decision to stay.\n...\n- Lee will load the car.')).toEqual([]);
});

test('paired blocks interrupt duplicate detection while single dollars remain ordinary prose', () => {
  const passage = 'This passage repeats exactly.';
  expect(suggestMarkdown(`${passage}\n%% hidden %%\n${passage}\n$$ protected $$\n${passage}`)).toEqual([]);
  expect(suggestMarkdown('We made the decision to pay $12.50.')[0]?.replacement).toBe('We decided to pay $12.50.');
});

test('only concrete timing suppresses an open task deadline check', () => {
  const missing = [
    '- [ ] Send the $12.50 invoice by email.',
    '- Maya will send the revised report due to the discrepancy.',
    '1. [ ] Send the attachment before forwarding the message.',
  ];
  const timed = [
    '- [ ] Send the invoice by 12 May.',
    '- [ ] Send the invoice by May 12th.',
    '- [ ] Send the invoice by 12th May.',
    '- [ ] Send the invoice by 2026-12-20.',
    '- [ ] Send the invoice by 12/20/2026.',
    '- [ ] Send the invoice by 12/20.',
    '- [ ] Send the invoice on Monday.',
    '- [ ] Send the invoice at 5 pm.',
    '- [ ] Send the invoice by 17:30.',
    '- [ ] Send the invoice by noon.',
    '- [ ] Send the invoice tomorrow.',
    '- [ ] Send the invoice within 48 hours.',
    '- [ ] Send the invoice by end of this week.',
    '- [ ] Send the invoice next month.',
  ];
  expect(suggestMarkdown(timed.join('\n'))).toEqual([]);
  expect(suggestMarkdown([...timed, ...missing].join('\n')).map(item => item.quote)).toEqual(missing);
});

test('preserves raw UTF-16 offsets and exact repeated-passage line and break', () => {
  const passage = 'This passage repeats exactly.';
  const task = '- [ ] Send the invoice by email.';
  const plain = 'They made the decision to go.';
  const text = `🦦\r\n${task}\r${passage}\r\n\n${passage}\r\n${plain}`;
  const suggestions = suggestMarkdown(text);
  expect(suggestions.map(({ reason, line }) => ({ reason, line }))).toEqual([
    { reason: 'Task has no visible deadline', line: 2 },
    { reason: 'Repeated passage', line: 5 },
    { reason: 'Shorten a phrase', line: 6 },
  ]);
  expect(suggestions[1].offset).toBe(text.lastIndexOf(passage));
  expect(suggestions[1].quote).toBe(`${passage}\r\n`);
  expect(suggestions[1].replacement).toBe('');
  expect(suggestions.every(item => text.slice(item.offset, item.offset + item.quote.length) === item.quote)).toBe(true);
});

test('bounded scan ignores a truncated line and keeps safe earlier suggestions', () => {
  const first = 'We made the decision to stay.';
  const clipped = 'They made the decision to leave.';
  const padding = 'p'.repeat(suggestionScanLimit - first.length - clipped.length - 5);
  const text = `${first}\r\n${padding}\n${clipped}${'x'.repeat(100)}\r\n`;
  expect(suggestMarkdown(text).map(item => item.quote)).toEqual([first]);
  expect(suggestMarkdown(`${clipped}${'x'.repeat(suggestionScanLimit)}`)).toEqual([]);
});


test('dismissed corrections release the cap and restore retains the original order', () => {
  const tasks = ['- [ ] Send the invoice.', '- [ ] Send the receipt.', '- [ ] File the report.', '- [ ] Confirm the booking.'];
  const text = tasks.join('\r\n');
  const offsets = tasks.map(task => text.indexOf(task));
  const quotes = (hidden: number[] = []) => suggestMarkdown(text, hidden).map(item => item.quote);
  expect(quotes()).toEqual(tasks.slice(0, 3));
  expect(quotes([offsets[0]])).toEqual(tasks.slice(1));
  expect(quotes(offsets.slice(0, 3))).toEqual(tasks.slice(3));
  expect(quotes(offsets)).toEqual([]);
  expect(quotes()).toEqual(tasks.slice(0, 3));
});

test('dismissed style suggestions release the cap without demoting corrections', () => {
  const task = '- [ ] Send the invoice.';
  const styles = ['We', 'They', 'Lee', 'Maya'].map(who => `${who} made the decision to go.`);
  const text = [...styles, task].join('\n');
  expect(suggestMarkdown(text).map(item => item.quote)).toEqual([task, ...styles.slice(0, 2)]);
  expect(suggestMarkdown(text, [0, text.indexOf(styles[1])]).map(item => item.quote)).toEqual([task, ...styles.slice(2)]);
});

test('a hidden repeat retains adjacent context and never falls through to style', () => {
  const passage = 'They made the decision to leave.';
  const task = '- [ ] Confirm that we made the decision to leave.';
  const text = `${passage}\n${passage}\n${passage}\n${task}`;
  const offsets = [passage.length + 1, 2 * (passage.length + 1), text.indexOf(task)];
  expect(suggestMarkdown(text, [offsets[0], offsets[2]]).map(({ reason, offset }) => ({ reason, offset }))).toEqual([
    { reason: 'Repeated passage', offset: offsets[1] },
    { reason: 'Shorten a phrase', offset: 0 },
  ]);
});


test('dismissed offsets do not bypass protected block parsing', () => {
  const task = '- [ ] Send the invoice.';
  const protectedPhrase = 'We made the decision to try.';
  const visible = 'They made the decision to leave.';
  const text = `${task}\n\n\`\`\`markdown\n${protectedPhrase}\n\`\`\`\n\n${visible}`;
  expect(suggestMarkdown(text, [0, text.indexOf('```markdown')]).map(item => item.quote)).toEqual([visible]);
});

const british: SpellingPreference = { locale: 'en-GB', origin: 'this tab' };
const american: SpellingPreference = { locale: 'en-US', origin: 'saved vault' };
const spellingReason = 'Check spelling preference';

test('spelling reminders use only the supplied preference and preserve the exact passage', () => {
  const sentence = 'The color of the sky changed.';
  const text = `🦦\r\n\r\n${sentence}\r\nThe center of the room was quiet.`;
  expect(suggestMarkdown(text)).toEqual([]);
  expect(suggestMarkdown(text, [], american)).toEqual([]);
  expect(suggestMarkdown(text, [], british)).toEqual([{
    quote: sentence, reason: spellingReason, detail: 'British spelling from this tab. Check “color”.',
    offset: text.indexOf(sentence), line: 3,
  }]);
  const britishSentence = 'The old centre was quiet.';
  expect(suggestMarkdown(britishSentence, [], british)).toEqual([]);
  expect(suggestMarkdown(britishSentence, [], american)).toEqual([{
    quote: britishSentence, reason: spellingReason, detail: 'American spelling from saved vault. Check “centre”.',
    offset: 0, line: 1,
  }]);
});

test('spelling follows the same confirmed scope precedence as writing review', () => {
  const profile = { locale: 'en-US', tone: 'plain' } as const;
  const project = { locale: 'en-GB', tone: 'default' } as const;
  const file = { locale: 'en-GB', tone: 'formal' } as const;
  const tab = { locale: 'en-US', tone: 'friendly' } as const;
  const toneOnly = { locale: 'default', tone: 'friendly' } as const;
  const saved = { generation: 5, profile, vault: project };
  expect(spellingPreference({ generation: 0 }, false)).toBeUndefined();
  expect(spellingPreference({ generation: 0 }, false, project, undefined, toneOnly)).toBeUndefined();
  expect(spellingPreference(saved, false, project, file, tab)).toEqual({ locale: 'en-US', origin: 'this tab' });
  expect(spellingPreference(saved, false, project, file, toneOnly)).toEqual({ locale: 'en-GB', origin: 'this file' });
  expect(spellingPreference(saved, false, project)).toEqual({ locale: 'en-US', origin: 'this profile' });
  expect(spellingPreference(saved, true, tab, file, project)).toEqual({ locale: 'en-US', origin: 'vault session' });
  expect(spellingPreference(saved, true, toneOnly, file, tab)).toEqual({ locale: 'en-GB', origin: 'saved vault' });
  expect(spellingPreference({ generation: 5, profile }, true, toneOnly, file, project)).toEqual({ locale: 'en-US', origin: 'this profile' });
  expect(writingReview(saved, true, toneOnly, file, tab)).toEqual({
    text: 'Use British spelling. Use a friendly tone.', origin: 'Spelling from saved vault · Tone from vault session',
  });
});

test('actionable corrections outrank a spelling reminder which outranks optional shortening', () => {
  const style = 'They made the decision to leave.';
  const mismatch = 'The center of the room was quiet.';
  const repeat = 'This passage repeats exactly.';
  const task = '- [ ] Send the invoice.';
  const text = [style, mismatch, repeat, repeat, task].join('\n');
  expect(suggestMarkdown(text, [], british).map(item => item.reason)).toEqual([
    'Repeated passage', 'Task has no visible deadline', spellingReason,
  ]);
  expect(suggestMarkdown(text, [text.lastIndexOf(repeat)], british).map(item => item.reason)).toEqual([
    'Task has no visible deadline', spellingReason, 'Shorten a phrase',
  ]);
  const sameLine = 'They made the decision to change the color.';
  expect(suggestMarkdown(sameLine, [], british).map(item => item.reason)).toEqual([spellingReason]);
  expect(suggestMarkdown(sameLine, [0], british)).toEqual([]);
});

test('dismissal advances to the next eligible spelling reminder and restore returns the original', () => {
  const sentences = ['The color of the sky changed.', 'The center of the room was quiet.'];
  const text = sentences.join('\r\n\r\n');
  expect(suggestMarkdown(text, [], british).map(item => item.quote)).toEqual(sentences.slice(0, 1));
  expect(suggestMarkdown(text, [0], british).map(item => item.quote)).toEqual(sentences.slice(1));
  expect(suggestMarkdown(text, sentences.map(sentence => text.indexOf(sentence)), british)).toEqual([]);
  expect(suggestMarkdown(text, [], british).map(item => item.quote)).toEqual(sentences.slice(0, 1));
});

test.each([
  ['front matter', '---\ntitle: The color changed to blue.\n---'],
  ['fenced code', '```text\nThe color changed to blue.\n```'],
  ['multiline inline code', 'A ``sample\nThe color changed to blue.\nends`` here.'],
  ['indented code', '    The color changed to blue.'],
  ['quoted block', '> The color changed to blue.\nThe color changed to green.'],
  ['quoted sentence', 'She said “The color changed to blue.”'],
  ['straight quoted sentence', 'She said "The color changed to blue."'],
  ['single quoted sentence', "She said 'The color changed to blue.'"],
  ['multiline quotation', 'She read “An example follows.\n\nThe color changed to blue.\nThat was the example.”'],
  ['inline markup', 'The **color** changed to blue.'],
  ['inline link', '[The color changed to blue.](https://example.invalid)'],
  ['URL', 'The color at https://example.invalid changed.'],
  ['bare domain', 'The color.example domain changed.'],
  ['identifier', 'The color_value changed to blue.\nThe other-color changed to blue.\nThe object.color changed to green.\nThe colorValue changed again.'],
  ['proper names and longer words', 'The Color Club was quiet.\nThe watercolor remained unchanged.\nThe écoloré remained unchanged.'],
  ['list instructions', '- The color changed to blue.\nThe color changed to green.\n  The color changed to red.'],
  ['task instructions', '- [ ] Change the color to blue.'],
  ['completed task', '- [x] The color changed to blue.'],
  ['comments', '%%\nThe color changed to blue.\n%%'],
  ['math', '$$\nThe color changed to blue.\n$$'],
  ['table', '| Colors | Status |\n| --- | --- |\nThe color changed to blue.'],
  ['heading', 'The color changed to blue.\n==='],
])('skips spelling reminders in %s and resumes in ordinary prose', (_kind, protectedText) => {
  const visible = 'The center of the room was quiet.';
  const text = `${protectedText}\n\n${visible}`;
  const reminders = suggestMarkdown(text, [], british).filter(item => item.reason === spellingReason);
  expect(reminders).toEqual([{
    quote: visible, reason: spellingReason, detail: 'British spelling from this tab. Check “center”.',
    offset: text.indexOf(visible), line: text.split('\n').length,
  }]);
});

test('spelling respects the scan bound and does not offer an unclosed quotation', () => {
  const sentence = 'The color of the sky changed.';
  expect(suggestMarkdown(`“An example\n\n${sentence}`, [], british)).toEqual([]);
  expect(suggestMarkdown(`${'x'.repeat(suggestionScanLimit - 10)}\n${sentence}`, [], british)).toEqual([]);
  expect(suggestMarkdown(`${sentence}\n\n${'x'.repeat(suggestionScanLimit)}`, [], british).map(item => item.quote)).toEqual([sentence]);
});


const approval = 'On 2026-01-10, the board approved Project Atlas.';
const withdrawal = 'On 2026-02-10, the board withdrew approval for Project Atlas.';
const decisionReason = 'Check later withdrawal';
const decisionNotes = (text: string, hidden: number[] = []) =>
  suggestMarkdown(text, hidden).filter(item => item.reason === decisionReason);

test('pairs exact named decisions with explicit later dates ahead of minor suggestions', () => {
  const text = ['🦦', 'They made the decision to leave.', '- [ ] Send the invoice.', '- [ ] Send the receipt.', '- [ ] File the report.', '', approval, '', withdrawal].join('\r\n');
  expect(suggestMarkdown(text)[0]).toEqual({
    quote: withdrawal, line: 9, offset: text.indexOf(withdrawal),
    earlier: { quote: approval, line: 7, offset: text.indexOf(approval) },
    reason: decisionReason,
    detail: 'Approval for Project Atlas is recorded on 2026-01-10, with withdrawal on 2026-02-10. Review both dated passages.',
  });
  expect(decisionNotes(text, [text.indexOf(withdrawal)])).toEqual([]);
  expect(suggestMarkdown(text, [text.indexOf(withdrawal)]).map(item => item.reason)).toEqual(Array(3).fill('Task has no visible deadline'));
  expect(decisionNotes('Approval for Project Atlas was revoked on 2026-02-10.\nProject Atlas was approved on 2026-01-10.')).toHaveLength(1);
});

test.each([
  withdrawal.replace('Atlas', 'Orion'),
  withdrawal.replace('Project Atlas', 'it'),
  withdrawal.replace('02-10', '01-10'),
  withdrawal.replace('02-10', '01-09'),
  withdrawal.replace('02-10', '02-30'),
  'The board later withdrew approval for Project Atlas.',
  'On 2026-02-10, the board might withdraw approval for Project Atlas.',
  'On 2026-02-10, the board did not withdraw approval for Project Atlas.',
  'On 2026-02-10, the board withdrew approval for Project Atlas if required.',
  '> ' + withdrawal,
  '# ' + withdrawal,
  withdrawal + '\n---',
  '“' + withdrawal + '”',
  '“An example follows.\n' + withdrawal + '\n”',
  '    ' + withdrawal,
  '```text\n' + withdrawal + '\n```',
  '<div>\n' + withdrawal + '\n</div>',
  '%%\n' + withdrawal + '\n%%',
  '- [x] ' + withdrawal,
])('does not pair approval with unsupported withdrawal %s', other => {
  expect(decisionNotes(approval + '\n\n' + other)).toEqual([]);
});

test('does not pair a quoted or truncated approval with a later withdrawal', () => {
  expect(decisionNotes('> ' + approval + '\n\n' + withdrawal)).toEqual([]);
  expect(decisionNotes(approval + '\n\n' + 'x'.repeat(suggestionScanLimit) + '\n' + withdrawal)).toEqual([]);
});

test.each(['One','Another','Each','Someone'])('does not treat %s as a named decision', subject => {
  expect(decisionNotes(subject + ' was approved on 2026-01-10.\nApproval for ' + subject + ' was withdrawn on 2026-02-10.')).toEqual([]);
});

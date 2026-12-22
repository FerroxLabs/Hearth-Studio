import { expect, it } from 'vitest';
import { sameCapturedScope, scopeGrantKey, stripFluxKeys } from '../src/provider-scope';

it('removes full Flux-shaped tokens without keeping the credential or eating ordinary prose', () => {
  expect(stripFluxKeys('Here is (sk-flux-ABCDEF0123456789). Keep this wording.')).toEqual({
    found: true, text: 'Here is  Keep this wording.',
  });
  expect(stripFluxKeys('prefix-sk-flux-ABCDEF0123456789 or sk-flux-short')).toEqual({
    found: false, text: 'prefix-sk-flux-ABCDEF0123456789 or sk-flux-short',
  });
});

it('rejects an altered table row range, selection text, revision, or document', () => {
  const captured = { id: 'note', revision: 2, scopeId: '["table",[1],""]', text: 'Identical row value' };
  expect(sameCapturedScope(captured, { ...captured })).toBe(true);
  for (const change of [{ scopeId: '["table",[2],""]' }, { text: 'Other content' }, { revision: 3 }, { id: 'other' }])
    expect(sameCapturedScope(captured, { ...captured, ...change })).toBe(false);
});

it('stores a digest and separates providers, models, revisions and exact ranges', async () => {
  const scope = { id: 'note', revision: 2, scopeId: 'rows:1', text: 'Confidential row value' };
  const grant = await scopeGrantKey('flux', 'flux-auto', scope);
  expect(grant).toMatch(/^[a-f0-9]{64}$/);
  expect(await scopeGrantKey('flux', 'flux-auto', { ...scope })).toBe(grant);
  expect(await scopeGrantKey('anthropic', 'flux-auto', scope)).not.toBe(grant);
  expect(await scopeGrantKey('flux', 'different-model', scope)).not.toBe(grant);
  for (const change of [{ scopeId: 'rows:2' }, { text: 'Other text' }, { revision: 3 }, { id: 'other' }])
    expect(await scopeGrantKey('flux', 'flux-auto', { ...scope, ...change })).not.toBe(grant);
});

import { markdownSections, shortSelection } from '../src/provider-scope';

it('requires explicit confirmation for small fragments', () => {
  expect(shortSelection('y separate A')).toBe(true);
  expect(shortSelection('')).toBe(false);
  expect(shortSelection('Summarize this entire passage please')).toBe(true);
  expect(shortSelection('x'.repeat(90))).toBe(true);
  expect(shortSelection('five words in this passage '+ '👨‍👩‍👧'.repeat(40))).toBe(true);
  expect(shortSelection('a detailed report that needs attention '.repeat(4))).toBe(false);
});

it('keeps exact section boundaries including subheadings, excluding frontmatter and fenced examples', () => {
  const body = '# Plan\r\n## Who\r\n~~~\r\n# Demo\r\n~~~\r\n';
  const text = '---\r\n# Meta\r\n---\r\n' + body + '# Plan\r\nEnd';
  const sections = markdownSections(text);
  expect(sections.map(item => item.label)).toEqual(['Plan', 'Who', 'Plan']);
  expect(text.slice(sections[0].start, sections[0].end)).toBe(body);
  expect(text.slice(sections[2].start, sections[2].end)).toBe('# Plan\r\nEnd');
});

it('binds approval to the action, tab instance and exact occurrence of repeated text', async () => {
  const original = {id:'note',revision:1,kind:'Summarize',scopeId:'selection',identity:'tab1:10-15',text:'Train'};
  const key = await scopeGrantKey('flux','auto',original);
  for (const change of [{kind:'Analyze'}, {identity:'tab2:10-15'}, {identity:'tab1:20-25'}]) {
    const next = {...original,...change};
    expect(sameCapturedScope(original,next)).toBe(false);
    expect(await scopeGrantKey('flux','auto',next)).not.toEqual(key);
  }
});

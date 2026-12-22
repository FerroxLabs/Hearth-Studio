import { expect, it } from 'vitest';
import { backlinkExcerpt, groupVaultNotes } from '../src/vault-present';
import type { VaultFile } from '../src/vault-resolve';

const note = (relative: string, aliases: string[] = []): VaultFile => ({
  path: '/vault/' + relative, relative, name: relative.split('/').at(-1)!, kind: 'note', aliases, links: []
});

it('groups note basenames by their containing folder and searches aliases once', () => {
  const home = note('Home.md');
  const audit = note('Bible/History/Audit history.md', ['Internal audit', 'Auditor']);
  const index = [audit, home, {...note('Media/Route.png'), kind: 'image' as const}];
  expect(groupVaultNotes(index, '')).toEqual([{folder:'',notes:[home]}, {folder:'Bible/History',notes:[audit]}]);
  expect(groupVaultNotes(index, ' AUDIT ')).toEqual([{folder:'Bible/History',notes:[audit]}]);
});

it('omits bare YAML and list backlinks and renders useful body context without link markup', () => {
  expect(backlinkExcerpt('- [[Bible/Record|Record]]')).toBe('');
  expect(backlinkExcerpt(' - "[[Record]]" ')).toBe('');
  expect(backlinkExcerpt(' - See [[Bible/Record.md|the record]] before [the audit](Audit.md).')).toBe('See the record before the audit.');
});

it('removes clipped wikilink edges and omits link-only runs and YAML properties', () => {
  expect(backlinkExcerpt('ters/Field note 590]] [[Field note 14]] [[Decisions/Field note 92]')).toBe('');
  expect(backlinkExcerpt('ters/Field note 590]] See [[Log|the log]] before leaving. [[Decisions/Field note 92]')).toBe('See the log before leaving.');
  expect(backlinkExcerpt('related: ["[[Bible/Record|Record]]", "[[Audit]]"]')).toBe('');
  expect(backlinkExcerpt(' - [x] Review [[Audit|the audit]] before sending.')).toBe('Review the audit before sending.');
  expect(backlinkExcerpt('[[First]] and [[Second]]')).toBe('');
});

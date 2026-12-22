import type { VaultFile } from './vault-resolve';

export function groupVaultNotes(files: VaultFile[], query: string) {
  const filter = query.trim().toLowerCase();
  const groups = new Map<string, VaultFile[]>();
  for (const file of files) {
    if (file.kind !== 'note' || (filter && ![file.relative, ...file.aliases].some(value => value.toLowerCase().includes(filter)))) continue;
    const folder = file.relative.substring(0, file.relative.lastIndexOf('/'));
    const notes = groups.get(folder);
    if (notes) notes.push(file);
    else groups.set(folder, [file]);
  }
  return [...groups].sort(([left], [right]) => left.localeCompare(right)).map(([folder, notes]) => ({folder, notes}));
}

export function backlinkExcerpt(context: string) {
  let line = context.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)(?:\[[ xX]\]\s+)?/, '');
  const opener = line.indexOf('[[');
  const closer = line.indexOf(']]');
  if (closer >= 0 && (opener < 0 || closer < opener)) line = line.slice(closer + 2);
  line = line.replace(/!?\[\[[^\[\]]*(?:\])?$/, '').trim();

  const wiki = /!?\[\[([^\[\]]+)\]\]/g;
  const prose = line.replace(/^["']?[\w -]+["']?:\s*(?=["'\[])/, '').replace(wiki, '');
  if (!prose.replace(/\b(?:and|or)\b/gi, '').replace(/[\s\p{P}\p{S}]/gu, '')) return '';
  return line
    .replace(wiki, (_, value: string) => {
      const [target, alias] = value.split('|');
      return alias?.trim() || target.split('/').pop()?.replace(/\.md(?=#|$)/i, '') || target;
    })
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .trim();
}

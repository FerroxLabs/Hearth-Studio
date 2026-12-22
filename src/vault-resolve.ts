export interface VaultLink { syntax?: 'markdown' | 'wiki'; column?: number; target: string; embed: boolean; line: number; context: string }
export interface VaultFile { digest?:string; path: string; relative: string; name: string; kind: 'note' | 'image'; aliases: string[]; links: VaultLink[] }
export interface VaultIndex { root: string; files: VaultFile[]; failures: {path: string; message: string}[] }
export type Resolution =
  | { kind: 'found'; file: VaultFile; fragment: string }
  | { kind: 'ambiguous'; files: VaultFile[]; fragment: string }
  | { kind: 'missing' };

function normalized(input: string) {
  const parts: string[] = [];
  for (const part of input.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}
function decode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}
const folded = (value: string) => value.normalize('NFC').toLowerCase();
const stem = (value: string) => value.replace(/\.md$/i, '');
const relativePaths = (file: VaultFile) => file.kind === 'note' ? [file.relative, stem(file.relative)] : [file.relative];
type Lookup = Map<string, VaultFile[]>;
function createLookup(files: VaultFile[], names: (file: VaultFile) => string[]) {
  const exact: Lookup = new Map(), insensitive: Lookup = new Map();
  for (const file of files) {
    const values = names(file);
    for (const [map, keys] of [[exact, values], [insensitive, values.map(folded)]] as const) {
      for (const key of new Set(keys)) {
        const entries = map.get(key);
        if (entries) entries.push(file);
        else map.set(key, [file]);
      }
    }
  }
  return (value: string) => exact.get(value) ?? insensitive.get(folded(value)) ?? [];
}
function createMaps(index: VaultIndex) {
  return {
    absolute: new Map(index.files.map(file => [file.path, file])),
    path: createLookup(index.files, relativePaths),
    basename: createLookup(index.files, file => relativePaths(file).map(path => path.split('/').at(-1)!)),
    alias: createLookup(index.files, file => file.kind === 'note' ? file.aliases : []),
    backlinks: undefined as Map<string, {file:VaultFile; link:VaultLink}[]> | undefined
  };
}
const cache = new WeakMap<VaultIndex, ReturnType<typeof createMaps>>();
function mapsFor(index: VaultIndex) {
  const existing = cache.get(index);
  if (existing) return existing;
  const maps = createMaps(index);
  cache.set(index, maps);
  return maps;
}
export function resolveVaultLink(index: VaultIndex, from: string, target: string): Resolution {
  const maps = mapsFor(index);
  const source = maps.absolute.get(from);
  if (!source) return { kind: 'missing' };
  const [link] = target.split('|');
  const hash = link.indexOf('#');
  const name = decode(hash < 0 ? link.trim() : link.slice(0, hash).trim());
  const fragment = hash < 0 ? '' : decode(link.slice(hash + 1).trim());
  if (!name) return fragment ? { kind: 'found', file: source, fragment } : { kind: 'missing' };
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\\x00-\x1f]/i.test(name)) return {kind: 'missing'};
  const directory = source.relative.slice(0, Math.max(0, source.relative.lastIndexOf('/') + 1));
  const explicitRelative = /^\.{1,2}\//.test(name);
  const root = explicitRelative ? null : normalized(name);
  const relative = name.startsWith('/') ? null : normalized(directory + name);
  const tiers = name.includes('/') && !explicitRelative ? [root, relative] : [relative, root];
  const complete = (files: VaultFile[]): Resolution => files.length === 1
    ? {kind:'found', file: files[0], fragment} : {kind:'ambiguous', files, fragment};
  for (const path of new Set(tiers)) {
    if (!path) continue;
    const files = maps.path(path);
    if (files.length) return complete(files);
  }
  if (name.includes('/')) return {kind:'missing'};
  const basenames = maps.basename(name);
  if (basenames.length) return complete(basenames);
  const aliases = maps.alias(name);
  return aliases.length ? complete(aliases) : {kind:'missing'};
}
export function vaultBacklinks(index: VaultIndex, destination: string) {
  const maps = mapsFor(index);
  if (!maps.backlinks) {
    maps.backlinks = new Map();
    for (const file of index.files) {
      for (const link of file.links) {
        const resolved = resolveVaultLink(index, file.path, link.target);
        if (resolved.kind !== 'found') continue;
        const entries = maps.backlinks.get(resolved.file.path);
        if (entries) entries.push({file, link});
        else maps.backlinks.set(resolved.file.path, [{file, link}]);
      }
    }
  }
  return maps.backlinks.get(destination) ?? [];
}

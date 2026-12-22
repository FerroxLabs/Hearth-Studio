export function stripFluxKeys(value: string) {
  let found = false;
  const text = value.split(/(\s+)/).map(token => {
    const candidate = token.replace(/^["'\x60([<]+/, '').replace(/["'\x60)\]>.,;:!?]+$/, '');
    if (!/^sk-flux-[A-Za-z0-9_-]{16,}$/.test(candidate)) return token;
    found = true;
    return '';
  }).join('');
  return { found, text: found ? text.trim() : text };
}

export interface CapturedScope {
  kind?: string;
  identity?: string;
  id: string;
  revision: number;
  scopeId: string;
  text: string;
}

export function sameCapturedScope(captured: CapturedScope, current: CapturedScope) {
  return captured.kind === current.kind && captured.identity === current.identity && captured.id === current.id && captured.revision === current.revision
    && captured.scopeId === current.scopeId && captured.text === current.text;
}

export async function scopeGrantKey(provider: string, model: string, scope: CapturedScope) {
  const encoded = new TextEncoder().encode(JSON.stringify([provider, model, scope.kind, scope.identity, scope.id, scope.revision, scope.scopeId, scope.text]));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function shortSelection(text: string) {
  const trimmed = text.trim();
  if(!trimmed)return false;
  let length=0,words=0;
  for(const _ of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(trimmed))
    if(++length>80)break;
  if(length<=80)return true;
  for(const part of new Intl.Segmenter(undefined,{granularity:'word'}).segment(trimmed))
    if(part.isWordLike && ++words>4)return false;
  return true;
}

// Offset-based keys distinguish repeated headings. Keep exact source line endings.
export function markdownSections(text: string) {
  const headings: { label: string; start: number; end: number; level: number }[] = [];
  const stack: typeof headings = [];
  let fence = '';
  let frontmatter = false;
  for (const line of text.matchAll(/^[^\r\n]+/gm)) {
    if (!line.index && line[0].trim() === '---') { frontmatter = true; continue; }
    if (frontmatter) {
      if (/^(---|\.\.\.)\s*$/.test(line[0])) frontmatter = false;
      continue;
    }
    const marker = line[0].match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (fence) continue;
    const heading = line[0].match(/^ {0,3}(#{1,6})[ \t]+(.+)/);
    if (!heading) continue;
    const level = heading[1].length;
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()!.end = line.index;
    const item = { label: heading[2].trim(), start: line.index, end: text.length, level };
    headings.push(item);
    stack.push(item);
  }
  return headings;
}

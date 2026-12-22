import {resolveVaultLink, type VaultIndex, type VaultFile, type VaultLink} from './vault-resolve'

type Snapshot = {text:string; token:string; encoding:string; path:string}
type Repair = {snapshot: Snapshot; text: string}

async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('')
}

function destination(index:VaultIndex, source:VaultFile, next:VaultFile, link:VaultLink) {
  const parts = next.relative.split('/')
  const directory = source.relative.split('/').slice(0,-1)
  while (parts.length > 1 && directory.length && directory[0] === parts[0]) {directory.shift(); parts.shift()}
  const relative = (directory.length ? '../'.repeat(directory.length) : './') + parts.join('/')
  if (link.syntax === 'markdown') {
    return relative.split('/').map(segment => encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
  }
  const explicit = /\.(?:md|markdown)$/i.test(link.target.split('#')[0])
  const candidate = explicit ? next.relative : next.relative.replace(/\.md$/i, '')
  const resolved = resolveVaultLink(index, source.path, candidate)
  return resolved.kind === 'found' && resolved.file.path === next.path ? candidate : relative
}

function resolve(index:VaultIndex, source:VaultFile, link:VaultLink) {
  // Standard Markdown destinations are relative to the source, whereas
  // wikilinks also support vault-root paths, basenames and aliases.
  const target=link.syntax==='markdown' && !/^(?:#|\.{1,2}\/|\/)/.test(link.target)
    ? './'+link.target : link.target
  return resolveVaultLink(index,source.path,target)
}

// Stage exact destination spans against the old file paths, including the
// moving note itself. Never mutate the index or write files.
export async function planRepairs(index:VaultIndex, oldPath:string, newPath:string,
  read:(path:string)=>Promise<Snapshot>):Promise<Repair[]> {
  const target = index.files.find(file=>file.path===oldPath)
  const prefix = index.root.replaceAll('\\','/').replace(/\/?$/, '/')
  const path = newPath.replaceAll('\\','/')
  const relative = path.slice(prefix.length)
  if (!target || target.kind !== 'note' || !path.startsWith(prefix) || !/\.(md|markdown)$/i.test(relative)
      || /[|#%?[\]:\x00-\x1f]/.test(relative)
      || relative.split('/').some(part => !part || part.trim() !== part || part.startsWith('.') || /^(private|trash|node_modules)$/i.test(part)))
    throw new Error('Choose a supported Markdown destination inside this vault.')
  if (index.failures?.length) throw new Error('Some files were not indexed. Refresh the vault before repairing links.')
  if (index.files.some(file=>file !== target && file.relative.normalize().toLowerCase()===relative.normalize().toLowerCase()))
    throw new Error('That destination already exists.')
  const next = {...target, path:newPath, relative, name:relative.split('/').at(-1)!}
  const future = {...index, files:index.files.map(file=>file===target ? next : file)}
  const plans: {file:VaultFile; changes:{link:VaultLink; replacement:string}[]}[] = []
  for (const file of index.files) {
    if (file.kind !== 'note') continue
    const origin = file === target ? next : file
    const changes: {link:VaultLink;replacement:string}[] = []
    let unresolved = ''
    for (const link of file.links) {
      const before = resolve(index,file,link)
      const after = resolve(future,origin,link)
      const ambiguous = () => new Error('Resolve ambiguous links in ' + file.relative + ' before repairing.')
      const redirect = () => new Error('This change would redirect another link in ' + file.relative + '.')
      if (before.kind !== 'found') {
        if (before.kind==='ambiguous' && before.files.some(item=>item.path===oldPath)) throw ambiguous()
        if (after.kind!==before.kind) throw redirect()
        if (after.kind==='ambiguous' && after.files.some(item=>item.path===newPath)) throw ambiguous()
        unresolved = before.kind
        continue
      }
      const intended = before.file.path===oldPath ? next : before.file
      // Stable aliases, local fragments and unaffected links keep their spelling.
      if (after.kind==='found' && after.file.path===intended.path) continue
      if (file!==target && before.file.path!==oldPath) throw redirect()
      const replacement=destination(future,origin,intended,link)
      const check=resolve(future,origin,{...link,target:replacement})
      if (check.kind!=='found' || check.file.path!==intended.path ||
          (link.syntax==='wiki' && /[|#?[\]\\\x00-\x1f]/.test(replacement))) {
        throw new Error('Check the destination in ' + file.relative + ' on line ' + link.line + ' manually.')
      }
      changes.push({link,replacement})
    }
    if (unresolved && (changes.length || file===target)) {
      throw new Error('Resolve ' + unresolved + ' links in ' + file.relative + ' before repairing.')
    }
    plans.push({file,changes})
  }

  const repairs:Repair[] = []
  // An apparently unrelated note can have acquired a backlink since indexing.
  // Verify every note, retaining contents only for files that need a patch.
  for (const {file,changes} of plans) {
    const snapshot=await read(file.path)
    if (snapshot.path!==file.path || !snapshot.token || !file.digest || file.digest!==await digest(snapshot.text))
      throw new Error('Refresh the vault. The index is out of date for ' + file.relative + '.')
    if (!changes.length) continue
    const lines = snapshot.text.split(/(\r\n|\r|\n)/)
    const offsets:number[]=[]
    let offset=0
    for (const line of lines) {offsets.push(offset); offset+=line.length}
    let last=Infinity
    for (const {link,replacement} of changes.sort((a,b)=>b.link.line-a.link.line || (b.link.column??0)-(a.link.column??0))) {
      const pos=(link.line-1)*2
      const line=lines[pos]
      const unsafe=new Error('Check the link in ' + file.relative + ' on line ' + link.line + ' manually.')
      if (!link.syntax || link.column==null || link.column<0 || line===undefined) throw unsafe
      const absolute=offsets[pos]+link.column
      if (snapshot.text.lastIndexOf('<!--',absolute)>snapshot.text.lastIndexOf('-->',absolute)) throw unsafe
      const suffix=line.slice(link.column)
      const expected=link.target.split('#')[0].trim()
      const raw=link.syntax==='wiki' ? suffix.split(/#|\\?\||\]\]/,1)[0] : suffix.slice(0,expected.length)
      const start=link.column+raw.length-raw.trimStart().length
      const end=start+raw.trim().length
      if (!expected || raw.trim()!==expected || offsets[pos]+end>last) throw unsafe
      if (link.syntax==='wiki' && line.slice(link.column-2,link.column)!=='[[') throw unsafe
      if (link.syntax==='markdown' && !/\]\(\s*<?$/.test(line.slice(0,link.column))) throw unsafe
      lines[pos]=line.slice(0,start)+replacement+line.slice(end)
      last=offsets[pos]+start
    }
    repairs.push({snapshot,text:lines.join('')})
  }
  return repairs
}

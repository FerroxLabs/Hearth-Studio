import { expect, it } from 'vitest';
import { resolveVaultLink, vaultBacklinks, type VaultFile, type VaultIndex } from '../src/vault-resolve';

function file(relative: string, aliases: string[] = []): VaultFile {
  return {path:'/Vault/' + relative, relative, name:relative.split('/').at(-1)!, kind:relative.endsWith('.md') ? 'note' : 'image', aliases, links:[]};
}
const home = file('Home.md'), source = file('Nested/Source.md'), plan = file('Projects/Plan.md', ['Route']);
const duplicate = file('Archive/Plan.md'), picture = file('Media/Route.png');
const index: VaultIndex = {root:'/Vault', files:[home, source, plan, duplicate, picture], failures:[]};

it('resolves paths, aliases, fragments and attachments deterministically', () => {
  expect(resolveVaultLink(index, source.path, 'Projects/Plan#Next stop|Plan')).toEqual({kind:'found',file:plan,fragment:'Next stop'});
  expect(resolveVaultLink(index, source.path, '../Home')).toEqual({kind:'found',file:home,fragment:''});
  expect(resolveVaultLink(index, source.path, 'Route#^block')).toEqual({kind:'found',file:plan,fragment:'^block'});
  expect(resolveVaultLink(index, source.path, '#Here')).toEqual({kind:'found',file:source,fragment:'Here'});
  expect(resolveVaultLink(index, source.path, 'route.png')).toEqual({kind:'found',file:picture,fragment:''});
});
it('returns equally scoped matches and refuses external or escaping links', () => {
  expect(resolveVaultLink(index, source.path, 'Plan')).toEqual({kind:'ambiguous',files:[plan,duplicate],fragment:''});
  for (const target of ['../../etc/passwd','https://example.org/note','//external/Note','Missing'])
    expect(resolveVaultLink(index, source.path, target)).toEqual({kind:'missing'});
});
it('indexes resolved YAML backlinks, skips ambiguity and reuses the result', () => {
  const context = {target:'Route',embed:false,line:3,context:'related: "[[Route]]"'};
  const updated = {...source,links:[context,{target:'Plan',embed:false,line:7,context:'[[Plan]]'}]};
  const withLinks = {...index,files:[...index.files.filter(item=>item!==source),updated]};
  const backlinks = vaultBacklinks(withLinks,plan.path);
  expect(backlinks).toEqual([{file:updated,link:context}]);
  expect(vaultBacklinks(withLinks,plan.path)).toBe(backlinks);
});

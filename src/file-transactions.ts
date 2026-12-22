import { defaultMode, dirty, kindOf, leaf } from './shell-types';
import type { Doc, Native } from './shell-types';

type SaveDestination = 'save' | 'save-as' | 'save-copy';

export function retargetDocument(item: Doc, path: string) {
  const previousKind = item.kind;
  item.path = path;
  item.name = leaf(path);
  item.kind = kindOf(path);
  if (previousKind !== item.kind) item.mode = defaultMode(path);
}

interface SaveOptions {
  native?: Pick<Native, 'save' | 'pickSave'>;
  docs(): readonly Doc[];
  saving: Pick<Set<string>, 'add' | 'delete'>;
  retarget(item: Doc, path: string): void;
  clearRecovery(id: string, revision: number): Promise<void>;
  enqueueRecovery(item: Doc): void;
  persist(): void;
  savedLink?(item:Doc,oldPath:string|null,oldIdentity?:string):Promise<void>;
  refreshAfterSave(id: string, path: string): void;
  report(error: unknown): void;
  notice(message: string): void;
  onIssue(id: string, issue: 'missing' | 'conflict' | 'encoding'): void;
}

export function createFileTransactions(options: SaveOptions) {
  const writes = new Map<string, Promise<boolean>>();
  return function saveOne(id: string, destination: SaveDestination = 'save', encoding?: string) {
    const previous = writes.get(id) ?? Promise.resolve(true);
    const next = previous.then(async () => {
      const { native, docs } = options;
      const item = docs().find(tab => tab.id === id);
      if (!item || !native) return false;
      const choosing = destination !== 'save' || !item.path;
      const path = choosing ? await native.pickSave(item.path ?? item.name) : item.path;
      if (!path) return false;
      const openTargets = docs().flatMap(tab => tab.id !== id && tab.path ? [tab.path] : []);
      if (openTargets.includes(path)) { options.notice('Close the destination tab before replacing its file.'); return false; }
      const revision = item.revision;
      const contents = item.text;
      options.saving.add(id);
      try {
        const result = await native.save({id, revision, path, importOrigin:item.importOrigin, sourcePath: item.path ?? item.name, text: contents, token: choosing && path !== item.path ? undefined : item.token,
          encoding: encoding ?? item.encoding, as: choosing && path !== item.path, copy: destination === 'save-copy', openTargets});
        if (destination !== 'save-copy') {
          const oldPath = item.path, oldIdentity = item.linkIdentity;
          options.retarget(item, result.path);
          item.linkIdentity = result.linkIdentity;
          item.token = result.token;
          item.encoding = result.encoding;
          item.savedRevision = revision;
          item.saved = contents;
          item.status = dirty(item) && item.text !== contents ? 'Unsaved' : 'Saved';
          await options.clearRecovery(id, revision).catch(options.report);
          if (dirty(item)) options.enqueueRecovery(item);
          options.persist();
          options.refreshAfterSave(id, result.path);
          if ((!oldPath || oldPath===result.path) && options.savedLink)
            await options.savedLink(item,oldPath,oldIdentity).catch(options.report);
        } else options.notice('Copy saved');
        return true;
      } catch (error) {
        const message = String(error);
        if (message.includes('CANCELLED:')) { options.notice('Save cancelled'); return false; }
        if (message.includes('OPEN_DESTINATION:')) { options.notice('Close the destination tab before replacing its file.'); return false; }
        if (message.includes('FORMAT:')) {
          if (dirty(item)) item.status = 'Save failed';
          options.report(new Error('FORMAT: ' + item.name + ' → ' + leaf(path) + '. ' + message.split('FORMAT: ').pop()));
          return false;
        }
        options.report(error);
        if (message.includes('MISSING:')) { item.status = 'File missing'; options.onIssue(id, 'missing'); }
        else if (message.includes('CONFLICT:')) { item.status = 'Conflict'; options.onIssue(id, 'conflict'); }
        else item.status = 'Save failed';
        if (item.status === 'Save failed' && /ENCOD|1252|represent/i.test(message)) { options.onIssue(id, 'encoding'); }
        return false;
      } finally {
        options.saving.delete(id);
      }
    }).catch(error => { options.report(error); return false; });
    writes.set(id, next);
    void next.then(() => { if (writes.get(id) === next) writes.delete(id); });
    return next;
  }
}

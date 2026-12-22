import type { Doc, Proposal } from './shell-types';

export function readOnlyReviewNotice(item: Doc): string | undefined {
  if (item.mode === 'Read') return 'Switch ' + item.name + ' to Write or Source before changing it.';
}

export function reviewAdmission(docs: readonly Doc[], next: Proposal, busy: boolean): string | undefined {
  const item = docs.find(tab => tab.id === next.id);
  if (!item) return 'Open the target document before reviewing the change.';
  return readOnlyReviewNotice(item) ?? (busy ? 'Finish the current review first.' : undefined);
}

type ReviewApplication =
  | { kind: 'apply'; item: Doc; proposal: Proposal }
  | { kind: 'stale' | 'readonly'; notice: string };

export function reviewApplication(docs: readonly Doc[], proposal: Proposal | null): ReviewApplication {
  const item = docs.find(tab => tab.id === proposal?.id);
  if (!item || !proposal || item.revision !== proposal.revision ||
      proposal.dependencies?.some(dependency => !docs.some(tab => tab.id === dependency.id && tab.revision === dependency.revision)) ||
      (proposal.validate && !proposal.validate())) {
    return { kind: 'stale', notice: 'The document changed. Create a new proposal.' };
  }
  const refusal = readOnlyReviewNotice(item);
  if (refusal) return { kind: 'readonly', notice: refusal };
  return { kind: 'apply', item, proposal };
}

// Identity as well as revision must match after each asynchronous boundary.
// A closed/reopened tab or stale dependency must not inherit permission.
export function reviewGuard(current: () => readonly Doc[], target: Doc, proposal: Proposal) {
  const { revision, text, token, path } = target;
  const proposed = proposal.text;
  return () => {
    const decision = reviewApplication(current(), proposal);
    return decision.kind === 'apply' && decision.item === target &&
      target.revision === revision && target.text === text && target.path === path &&
      target.token === token && proposal.text === proposed;
  };
}

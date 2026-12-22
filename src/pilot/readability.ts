export const writingReviewLimit = 50000;
const hintLimit = 24;

export type WritingHint = { kind: string; reason: string; text: string; line: number };

const wordsIn = (text: string) => text.match(/[A-Za-z]+(?:['’][A-Za-z]+)*/g) ?? [];
const syllables = (word: string) => {
  const letters = word.toLowerCase().replace(/[^a-z]/g, '');
  const stem = letters.length > 3 ? letters.replace(/(?:[^l]e|ed)$/, '') : letters;
  return Math.max(1, (stem.match(/[aeiouy]+/g) ?? []).length);
};
const adverbs = /\b(?:actually|basically|really|very|extremely|quite|rather|simply|totally|completely|apparently|probably|clearly|quickly|slowly|carefully|suddenly|immediately|particularly|significantly|effectively|essentially)\b/gi;
const passive = /\b(?:am|is|are|was|were|be|been|being)\s+(?:[a-z]+ly\s+)?(?:[a-z]+ed|done|made|given|seen|taken|written|built|sent|found|known|held|told|shown)\b/i;
// Entire marked-up paragraphs are excluded, including lazy quote continuations.
const guarded = /^ {4}|^\t|^\s*(?:[#>]|[-+*]\s|\d+[.)]\s|[-=_]{3,}\s*$)|[`*_[\]<>|"“”‘’~\\]|(?:https?:\/\/|www\.|\S+@\S+|(?:^|\s)'[^']+'(?:\W|$))/i;

export function reviewWriting(source: string) {
  const partial = source.length > writingReviewLimit;
  const lines = source.slice(0, writingReviewLimit).split(/\r\n?|\n/);
  if (partial) lines.pop();
  const hints: WritingHint[] = [];
  let totalHints = 0, wordCount = 0, sentenceCount = 0, syllableCount = 0, excluded = 0, proseLines = 0;
  let paragraph: { text: string; line: number }[] = [];
  let fence = '', metadata = '', html = false, comment = false, htmlTag = '';
  const add = (kind: string, reason: string, text: string, line: number) => {
    totalHints++;
    if (hints.length < hintLimit) hints.push({ kind, reason, text: text.slice(0, 200), line });
  };
  function flush() {
    if (!paragraph.length) return;
    const normalized = paragraph.map(entry => entry.text.trim().replace(/\s+/g, ' '));
    const block = normalized.join(' ');
    // English-oriented approximations need Latin prose and some English function words.
    if (paragraph.some(entry => guarded.test(entry.text)) || /[^\x00-\x7f\u2013\u2014\u2019]/.test(block) || !/\b(?:the|a|an|is|are|was|were|to|of|in|and|that|this|it|for|we|you|they|he|she|with|will|can|has|have|my|i)\b/i.test(block)) {
      excluded += paragraph.length;
      paragraph = [];
      return;
    }
    proseLines += paragraph.length;
    let offset = 0, line = 0, lineEnd = normalized[0].length+1;
    for (const part of block.split(/(?<=[.!?])\s+/)) {
      while (offset >= lineEnd && line+1 < paragraph.length) {
        line++;
        lineEnd += normalized[line].length+1;
      }
      const lineNumber = paragraph[line].line;
      offset += part.length+1;
      const words = wordsIn(part);
      if (!words.length) continue;
      wordCount += words.length;
      sentenceCount++;
      const syllableTotal = words.reduce((sum, word) => sum+syllables(word), 0);
      syllableCount += syllableTotal;
      if (words.length >= 25) add('Long sentence', `${words.length} words. Consider dividing it at a natural change of thought.`, part, lineNumber);
      else if (words.length >= 15 && syllableTotal/words.length >= 1.8) add('Difficult sentence', 'Several multi-syllable words may make this passage harder to read. Check whether simpler terms fit.', part, lineNumber);
      const repeat = part.match(/\b([a-z]{2,})\s+\1\b/i);
      if (repeat) add('Repeated word', `“${repeat[1]}” occurs twice in succession. Check if the repetition is intentional.`, part, lineNumber);
      const modifiers = part.match(adverbs) ?? [];
      if (modifiers.length >= 3) add('Several adverbs', `${modifiers.length} common modifiers in this sentence. Check whether each adds meaning.`, part, lineNumber);
      if (passive.test(part)) add('Possible passive voice', 'A form of “be” appears with a possible past participle. Consider naming the actor if it improves clarity.', part, lineNumber);
    }
    paragraph = [];
  }
  for (const [index, text] of lines.entries()) {
    const trimmed = text.trim();
    if (!index && /^(---|\+\+\+)$/.test(trimmed)) metadata = trimmed;
    else if (metadata && (trimmed === metadata || (metadata === '---' && trimmed === '...'))) { metadata = ''; excluded++; continue; }
    if (metadata) { excluded++; continue; }
    const delimiter = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (delimiter) {
      flush();
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
      excluded++;
      continue;
    }
    if (fence) { excluded++; continue; }
    if (comment || text.includes('<!--')) {
      flush();
      comment = !text.includes('-->');
      excluded++;
      continue;
    }
    const openingTag = trimmed.match(/^<(pre|code|script|style|textarea|blockquote|div|section|table)\b/i);
    if (openingTag && !htmlTag) htmlTag = openingTag[1].toLowerCase();
    if (htmlTag) {
      flush();
      if (trimmed.toLowerCase().includes('</'+htmlTag+'>')) htmlTag = '';
      excluded++;
      continue;
    }
    if (trimmed.startsWith('<')) html = true;
    if (!trimmed) { flush(); html = false; continue; }
    if (html) { flush(); excluded++; continue; }
    paragraph.push({ text, line:index+1 });
  }
  if (partial) excluded += paragraph.length;
  else flush();
  const ease = wordCount >= 30 && sentenceCount >= 3
    ? Math.round(206.835 - 1.015*(wordCount/sentenceCount) - 84.6*(syllableCount/wordCount))
    : null;
  return { partial, lines: lines.length, excluded, proseLines, wordCount, sentenceCount, ease, minutes: Math.ceil(wordCount/200), hints, totalHints };
}

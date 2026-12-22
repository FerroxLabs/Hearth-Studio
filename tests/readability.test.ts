import {describe,expect,it} from 'vitest';
import {reviewWriting,writingReviewLimit} from '../src/pilot/readability';

describe('local writing review',()=>{
  it('estimates inspected prose and gives line-addressable English cues',()=>{
    const source='The plan was approved.\n\nThe the plan is actually really very clear.\n\nThe team will meet in the morning to review the plan and then discuss the next steps with each group and prepare the final report for the board.';
    const result=reviewWriting(source);
    expect(result.hints.map(({kind,line})=>[kind,line])).toEqual([
      ['Possible passive voice',1],['Repeated word',3],['Several adverbs',3],['Long sentence',5]
    ]);
    expect(result.wordCount).toBeGreaterThan(30);
    expect(result.ease).toEqual(expect.any(Number));
    expect(result.minutes).toBe(1);
  });
  it('skips metadata, fenced and indented code, markup, links, dialogue and quote continuations',()=>{
    const phrase='The the plan was approved.';
    const source=['---',phrase,'---','','```ts',phrase,'```','','~~~txt',phrase,'~~~','','    '+phrase,'','> '+phrase,phrase,'','"'+phrase+'"','','[The the plan](https://example.com) was approved.','','The the `plan` was approved.','','**'+phrase+'**','','<!--','',''+phrase,'-->','','<pre>','',''+phrase,'</pre>','','# Heading',phrase,'','The team met.'].join('\n');
    const result=reviewWriting(source);
    expect(result.hints).toEqual([]);
    expect(result.wordCount).toBe(3);
    expect(result.proseLines).toBe(1);
    expect(result.ease).toBeNull();
  });
  it('keeps wrapped sentences with their original line and excludes a cutoff paragraph',()=>{
    const result=reviewWriting('The team met.\n    The the plan was approved.\n\nThe team met.\nThe the plan was approved.');
    expect(result.hints.every(hint=>hint.line===5)).toBe(true);
    expect(result.hints).toHaveLength(2);
    const partial=reviewWriting('The team met.\n\n'+'The the plan was approved. '.repeat(writingReviewLimit));
    expect(partial.partial).toBe(true);
    expect(partial.wordCount).toBe(3);
    expect(partial.hints).toEqual([]);
  });
  it('suggests difficult sentences using a cautious syllable estimate',()=>{
    const result=reviewWriting('The organization maintains interoperability through configuration documentation and international collaboration, facilitating communication across institutional administrative boundaries.');
    expect(result.hints.map(hint=>hint.kind)).toContain('Difficult sentence');
  });
  it('limits hint output and reports all inspected matches',()=>{
    const result=reviewWriting('The the plan was approved.\n\n'.repeat(30));
    expect(result.hints).toHaveLength(24);
    expect(result.totalHints).toBe(60);
  });
  it('provides no claim of readability for empty or non-English prose',()=>{
    for(const text of ['', '日本語の文章です。','Une phrase française.']){
      const result=reviewWriting(text);
      expect(result.wordCount).toBe(0);
      expect(result.ease).toBeNull();
      expect(result.hints).toEqual([]);
    }
  });
});

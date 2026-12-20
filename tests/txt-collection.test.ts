import { describe, expect, it } from 'vitest';
import { combineTextBatches, type TextResult } from '../src/web/components/txt-collection.js';

function result(content: string): TextResult {
  return { task:'format_convert', candidates:[{type:1,content,answer:'答',options:[],info:[],notes:'',missingFields:[],sourceLines:[1,2]}], unmappedLines:[3] };
}
describe('whole TXT result collection', () => {
  it('maps original line numbers and preserves order even when the first batch finishes last', () => {
    const sources = ['题甲\r\n答甲\r\n补甲\r\n\r\n','题乙\n答乙\n补乙'];
    const secondOnly = combineTextBatches(sources,[{error:'timeout'},{result:result('题乙')}]);
    expect(secondOnly?.candidates[0].sourceLines).toEqual([5,6]);
    expect(secondOnly?.unmappedLines).toEqual([7]);
    const complete = combineTextBatches(sources,[{result:result('题甲')},{result:result('题乙')}]);
    expect(complete?.candidates.map(q=>[q.content,q.sourceLines])).toEqual([['题甲',[1,2]],['题乙',[5,6]]]);
    expect(complete?.unmappedLines).toEqual([3,7]);
  });
  it('does not synthesize results for failed or pending parts', () => {
    expect(combineTextBatches(['a\n','b'],[{error:'failed'},undefined])).toBeNull();
  });
});

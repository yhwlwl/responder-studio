import { describe, expect, it } from 'vitest';
import { aiInput, buildAiMessages, validateAiTaskResponse } from '../src/shared/ai-schema.js';
import type { AiGenerateRequest } from '../src/shared/types.js';

describe('known TXT type is locked through AI fallback', () => {
  const req: AiGenerateRequest = {task:'format_convert',params:{source:'1. 示例题？\n①线索甲\n②线索乙\n④线索丁\n答案：某地',expectedType:2}};
  const stem = {content:[[1,'示例题？']],answer:[[5,'某地']]};
  it('preserves the original type lock without changing input line numbers', () => {
    expect(aiInput(req).expectedType).toBe(2);
    const messages = buildAiMessages(req);
    expect(messages[0].content).toContain('type 必须是 2');
    expect(JSON.parse(messages[1].content)[4]).toEqual({line:5,text:'答案：某地'});
  });
  it('rejects fill-in masquerading as an on-source clue question', () => {
    expect(() => validateAiTaskResponse(req,JSON.stringify({questions:[{...stem,type:1}]}))).toThrow('题型与原文标注不符');
  });
  it('leaves an omitted clue missing rather than guessing or marking the question complete', () => {
    const result=validateAiTaskResponse(req,JSON.stringify({questions:[{
      ...stem,type:2,info:[[[2,'线索甲']],[[3,'线索乙']],null,[[4,'线索丁']]],
    }]}));
    expect(result).toMatchObject({candidates:[{type:2,info:['线索甲','线索乙','','线索丁'],missingFields:['线索 3']}]});
  });
});

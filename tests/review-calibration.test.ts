import { describe, expect, it } from 'vitest';
import { buildAiMessages, validateAiTaskResponse } from '../src/shared/ai-schema.js';
import type { AiGenerateRequest } from '../src/shared/types.js';

const item = {id:'1',type:0 as const,content:'这件著名青铜器，它出土于在哪里',answer:'C',options:['甲','乙','丙','丁']};
const review:AiGenerateRequest = {task:'review_and_polish',params:{items:[item]}};
const difficulty:AiGenerateRequest = {task:'assess_difficulty',params:{items:[item],audience:'普通高中生，限时30秒，不查资料'}};
const suggestion = (evidence:string) => ({issues:[{id:'1',severity:'warning',field:'content',evidence,message:'请核对措辞。'}],polish:null});
describe('review and audience-calibrated difficulty', () => {
  it('offers a validated minimal diff even when the AI only flagged the known redundant phrase',()=>{
    const result=validateAiTaskResponse(review,JSON.stringify(suggestion('它出土于在哪里')));
    expect(result).toMatchObject({polish:{text:'这件著名青铜器，它出土于哪里',flags:[]}});
    expect(item.content).toBe('这件著名青铜器，它出土于在哪里');
  });
  it('does not invent a diff for another finding or edit quoted wording',()=>{
    expect(validateAiTaskResponse(review,JSON.stringify(suggestion('青铜器')))).toMatchObject({polish:null});
    const q={...item,content:'请分析原句：“它出土于在哪里”'};
    expect(validateAiTaskResponse({task:review.task,params:{items:[q]}},JSON.stringify(suggestion('它出土于在哪里')))).toMatchObject({polish:null});
  });
  it('distinguishes common curriculum or deduction from exact obscure recall',()=>{
    const [rubric, payload]=buildAiMessages(difficulty);
    expect(rubric.content).toContain('听过一种著名文物，不代表知道它的具体出土地');
    expect(rubric.content).toContain('不假设竞赛集训或兴趣知识');
    expect(payload.content).toContain('普通高中生');
    const output=(basis:string)=>validateAiTaskResponse(difficulty,JSON.stringify({ratings:[{id:'1',level:1,basis,reason:'测试理由'}]}));
    expect(output('rare_recall')).toMatchObject({ratings:[{level:2}]});
    expect(output('common_school')).toMatchObject({ratings:[{level:1}]});
    expect(output('clear_deduction')).toMatchObject({ratings:[{level:1}]});
    expect(output('uncertain')).toMatchObject({ratings:[{level:null}]});
  });
});

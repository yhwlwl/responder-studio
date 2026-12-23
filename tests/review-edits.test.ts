import { describe, it, expect } from 'vitest';
import { localReviewIssues, validateReviewEdit, mergeReviewIssues, applyReviewEdit } from '../src/shared/review-edits.js';
import { validateAiTaskResponse } from '../src/shared/ai-schema.js';
import type { AiItem, QuestionRecord } from '../src/shared/types.js';
const choice:AiItem={id:'3',type:0,content:'现象是什么？',answer:'B',options:['折射','反射','散射','衍射']};
const clue:AiItem={id:'5',type:2,content:'猜一个数学对象',answer:'莫比乌斯带',info:['莫比乌斯带可以用纸条制作。','有一个边界。','只有一面。','莫比乌斯带是一种曲面。']};
const filler:AiItem={id:'4',type:1,content:'真空中光速约为每秒______米每秒。',answer:'3×10^8'};
describe('review suggestions',()=>{
 it('detects early literal leak without flagging final clue, and deterministic unit repeat',()=>{
  expect(localReviewIssues(clue,'5').map(x=>x.field)).toEqual(['info.0']);
  expect(localReviewIssues(filler,'4')[0].edit?.after).toBe('真空中光速约为______米每秒。');
  expect(localReviewIssues({...clue,answer:'一'},'5')).toEqual([]);
 });
 it('validates existing answer and exact old field, refuses unsupported replacements',()=>{
  expect(validateReviewEdit(choice,'answer','B','A')).toEqual({field:'answer',before:'B',after:'A'});
  expect(validateReviewEdit(choice,'answer','C','A')).toBeNull();
  expect(validateReviewEdit(choice,'answer','B','Z')).toBeNull();
  expect(validateReviewEdit({...clue,content:'1 2'},'content','1 2','12')).toBeNull();
  expect(validateReviewEdit(clue,'info.0',clue.info![0],'这种新事实。')).toBeNull();
 });
 it('keeps verified AI edits; drops unsafe proposals but preserves warnings',()=>{
  const request={task:'review' as const,params:{items:[choice]}};
  const issue={id:'3',field:'answer',evidence:'B',message:'需核对',severity:'warning'};
  const out=validateAiTaskResponse(request,JSON.stringify({issues:[{...issue,edit:{field:'answer',before:'B',after:'A'}}]}));
  expect(out.task==='review'&&out.issues[0].edit?.after).toBe('A');
  expect(()=>validateAiTaskResponse(request,JSON.stringify({issues:[{...issue,id:'2'}]}))).toThrow();
  const invalid=validateAiTaskResponse(request,JSON.stringify({issues:[{...issue,edit:{field:'answer',before:'B',after:'E'}}]}));
  expect(invalid.task==='review'&&invalid.issues[0].edit).toBeUndefined();
 });
 it('merges an identical local warning, keeps alias warning and updates only field',()=>{
  const local=localReviewIssues(clue,'5');
  expect(mergeReviewIssues([{...local[0],message:'提前泄露答案'},{id:'5',field:'answer',message:'同义词待核',evidence:'莫比乌斯带',severity:'warning'}],local)).toHaveLength(2);
  const snapshot={...choice,uid:'u',type:0,status:'draft',notes:'保留'} as unknown as QuestionRecord;
  expect(applyReviewEdit(snapshot,{field:'answer',before:'B',after:'A'})).toEqual({...snapshot,answer:'A'});
  expect(applyReviewEdit({...snapshot,answer:'C'},{field:'answer',before:'B',after:'A'})).toBeNull();
 });
});

import { runReviewQueue } from '../src/shared/review-queue.js';
it('runs one request per question at concurrency two and retries only failed ones',async()=>{
 const items=[choice,clue,filler];
 let active=0,peak=0;
 const calls:string[]=[],rows:Record<string,{error?:string;issues:unknown[]}>={};
 await runReviewQueue(items,async item=>{
  calls.push(item.id);active++;peak=Math.max(peak,active);
  await Promise.resolve();active--;
  if(item.id==='5')throw Error('synthetic provider failure');
  return {task:'review',issues:[]};
 },(id,row)=>{rows[id]=row;});
 expect(calls).toEqual(['3','5','4']);expect(peak).toBe(2);expect(rows['5'].error).toBeTruthy();
 expect(rows['5'].issues).toHaveLength(1);expect(rows['4'].issues).toHaveLength(1);
 await runReviewQueue(items.filter(item=>rows[item.id].error),async item=>{calls.push(item.id);return {task:'review',issues:[]};},(id,row)=>{rows[id]=row;});
 expect(calls).toEqual(['3','5','4','5']);expect(rows['5'].error).toBeUndefined();
});

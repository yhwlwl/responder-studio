import { MAX_ANSWER_BYTES, MAX_CONTENT_BYTES, MAX_OPTION_BYTES, MAX_INFO_BYTES, utf8ByteLength } from './constants.js';
import type { AiItem, QuestionRecord, ReviewEdit, ReviewField, ReviewIssue } from './types.js';

type ReviewQuestion = Pick<AiItem,'type'|'content'|'answer'|'info'|'options'>;
export function reviewField(q:ReviewQuestion, field:string): string|undefined {
  if(field==='content'||field==='answer')return q[field];
  if(q.type===0 && /^options\.[0-3]$/.test(field))return q.options?.[Number(field.at(-1))];
  if(q.type===2 && /^info\.[0-3]$/.test(field))return q.info?.[Number(field.at(-1))];
}
function unitRepair(s:string):string|null {
  // Only the exact, adjacent redundant speed-unit expression, not quoted text or formulas.
  if(/[“”「」『』"\x24\\]/.test(s))return null;
  const m=/(每秒)([_＿]{2,}\s*米每秒)/g;
  if([...s.matchAll(m)].length!==1)return null;
  return s.replace(m,'$2');
}
export function localReviewIssues(q:ReviewQuestion,id='1'):ReviewIssue[] {
  const out:ReviewIssue[]=[];
  const repaired=unitRepair(q.content);
  if(repaired!==null && repaired!==q.content)out.push({id,field:'content',severity:'warning',evidence:q.content.match(/每秒[_＿]{2,}\s*米每秒/)![0],message:'速率填空的“每秒”重复，建议删去前一处。',edit:{field:'content',before:q.content,after:repaired}});
  if(q.type===2){
    const answer=q.answer.trim();
    // Exclude short ambiguous Latin abbreviations/one-character or numeric answers.
    if(/^[\p{Script=Han}]{2,}$/u.test(answer)||/^[A-Za-z][A-Za-z -]{2,}$/.test(answer)){
      for(let i=0;i<3;i++){
        const clue=q.info?.[i];
        if(!clue)continue;
        const literal=/^[A-Za-z]/.test(answer)
          ? new RegExp('(?:^|[^A-Za-z])'+answer.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?=$|[^A-Za-z])','i').test(clue)
          : clue.includes(answer);
        if(literal)out.push({id,field:`info.${i}`,severity:'warning',evidence:clue,message:'前 3 条线索直接出现答案原词，请核对是否提前揭底。'});
      }
    }
  }
  return out;
}
export function validateReviewEdit(q:ReviewQuestion, field:string, before:unknown, after:unknown):ReviewEdit|null{
  if(typeof before!=='string'||typeof after!=='string'||!after.trim()||before===after||reviewField(q,field)!==before)return null;
  const limit=field==='content'?MAX_CONTENT_BYTES:field==='answer'?MAX_ANSWER_BYTES:field.startsWith('options.')?MAX_OPTION_BYTES:MAX_INFO_BYTES;
  if(utf8ByteLength(after)>limit)return null;
  let valid=false;
  if(field==='answer'){
    // An existing choice can be selected, but never add a new free-text answer.
    valid=q.type===0 && /^[A-D]$/.test(after) && Boolean(q.options?.['ABCD'.indexOf(after)]?.trim());
  }else if(field==='content' && after===unitRepair(before))valid=true;
  else if(field.startsWith('info.')&&q.answer.trim()&&/^[\p{Script=Han}]{2,}$/u.test(q.answer.trim())&&before.includes(q.answer.trim())){
    // Removing the literal answer or replacing it with a neutral referent adds no fact.
    const answer=q.answer.trim();
    valid=['该对象','这一对象','它'].some(word=>after===before.replace(answer,word)) && !after.includes(answer);
  }else if(field==='content'||field.startsWith('options.')||field.startsWith('info.')){
    // Only whitespace changes, not new facts or punctuation that can change meaning.
    valid=before.trim()===after.trim();
  }
  return valid?{field:field as ReviewField,before,after}:null;
}
export function applyReviewEdit(q:QuestionRecord,edit:ReviewEdit):QuestionRecord|null{
  if(!validateReviewEdit(q,edit.field,edit.before,edit.after))return null;
  if(edit.field==='answer'&&q.option_images?.some(Boolean))return null;
  if(edit.field==='content'||edit.field==='answer')return {...q,[edit.field]:edit.after};
  const name=edit.field.startsWith('options.')?'options':'info';
  const entries=q[name];
  if(!entries||entries.length!==4||(name==='options'&&q.option_images?.[Number(edit.field.at(-1))]))return null;
  const copy=[...entries] as [string,string,string,string];
  copy[Number(edit.field.at(-1))]=edit.after;
  return {...q,[name]:copy};
}
export function mergeReviewIssues(ai:ReviewIssue[],local:ReviewIssue[]):ReviewIssue[]{
  const result=[...local];
  for(const x of ai){
    const i=result.findIndex(y=>y.field===x.field && (x.evidence===y.evidence ||
      (y.message.includes('提前揭底') && /答案|揭底|泄露/.test(x.message)) ||
      (y.edit && y.edit.after===x.edit?.after)));
    if(i===-1)result.push(x);
    else if(x.edit && !result[i].edit)result[i]={...result[i],edit:x.edit};
  }
  return result;
}

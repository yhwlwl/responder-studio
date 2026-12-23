import type { AiItem, AiGenerateResult, ReviewIssue } from './types.js';
import { localReviewIssues, mergeReviewIssues } from './review-edits.js';
export type ReviewRow={issues:ReviewIssue[];error?:string};
export async function runReviewQueue(items:readonly AiItem[], call:(item:AiItem)=>Promise<AiGenerateResult>,
  onResult:(id:string,row:ReviewRow)=>void, shouldContinue:()=>boolean=()=>true){
  let cursor=0;
  async function worker(){
    while(shouldContinue()&&cursor<items.length){
      const item=items[cursor++];
      const local=localReviewIssues(item,item.id);
      let row:ReviewRow;
      try {
        const out=await call(item);
        if(out.task!=='review'||out.issues.some(x=>x.id!==item.id))throw new Error('返回题目编号不匹配。');
        row={issues:mergeReviewIssues(out.issues,local)};
      }catch(e){row={issues:local,error:e instanceof Error?e.message:'本题审阅失败。'};}
      if(shouldContinue())onResult(item.id,row);
    }
  }
  await Promise.all(Array.from({length:Math.min(2,items.length)},worker));
}

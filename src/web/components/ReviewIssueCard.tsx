import { useState } from 'react';
import type { ReviewIssue, ReviewEdit } from '../../shared/types.js';
import { StemDiff } from './StemDiff.js';

export function ReviewIssueCard({issue,busy,stale,onJump,onApply,label}:{issue:ReviewIssue;busy:boolean;stale:boolean;onJump:()=>void;onApply:(edit:ReviewEdit)=>Promise<void>;label?:string}){
  const [open,setOpen]=useState(false);
  return <div className="field ai-result-card">
    {label && <strong>{label}</strong>}
    <div>{issue.message}</div>
    <blockquote className="ai-evidence">{issue.evidence}</blockquote>
    <div className="txt-batch-bar">
      <button type="button" className="btn btn-sm" disabled={busy} onClick={onJump}>定位到字段</button>
      {issue.edit && !stale && <button type="button" className="btn btn-sm" disabled={busy} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'收起修改':'查看修改'}</button>}
      {!issue.edit && <span className="ai-small">人工核对</span>}
    </div>
    {issue.edit && stale && <p role="status">原题已更新，请重新审阅。</p>}
    {issue.edit && open && !stale && <>
      <StemDiff original={issue.edit.before} suggested={issue.edit.after}/>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={()=>void onApply(issue.edit!)}>确认采纳修改</button>
    </>}
  </div>;
}

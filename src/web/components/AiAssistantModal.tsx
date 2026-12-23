import { runReviewQueue } from '../../shared/review-queue.js';
import { ReviewIssueCard } from './ReviewIssueCard.js';
import { emptyDifficultyReference, loadDifficultyReference, referenceIssue, saveDifficultyReference, type DifficultyReference } from '../db/difficulty-reference.js';
import '../styles/difficulty-reference.css';
import { inspectQuestion } from './local-question-check.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { canSendQuizText } from '../../shared/txt-intake.js';
import type { StructuredTxtPart } from '../../shared/structured-txt.js';
import { combineTextBatches, type TextBatch } from './txt-collection.js';
import { QUESTION_LEVEL_LABELS, QUESTION_TYPE_LABELS } from '../../shared/constants.js';
import { findDuplicatesForCandidate } from '../../shared/dedup.js';
import type { AiGenerateResult, AiTaskType, ClientAiConfig, PublicServerConfig, QuestionRecord, ReviewEdit, ReviewIssue } from '../../shared/types.js';
import { generateUuidV4 } from '../../shared/uuid.js';
import { callAiGenerate, HOSTED_DIRECT_BUILD, OFFLINE_BUILD } from '../api/ai-client.js';

interface Props {
  initialTask: Exclude<AiTaskType, 'suggest_distractors'>;
  scope?: 'paste' | 'batch';
  initialSelectedUids?: readonly string[];
  initialSource?: string;
  onSourceChange?: (source:string)=>void;
  localPreview?: ReactNode;
  uploadedFile?: { filename: string; parts: readonly StructuredTxtPart[] };
  placement: 'editor' | 'workspace';
  currentQuestion: QuestionRecord | null;
  allQuestions: readonly QuestionRecord[];
  defaultAuthor: string;
  serverConfig: PublicServerConfig;
  accessCode: string;
  clientAiConfig: ClientAiConfig | null;
  onAddDrafts: (records: QuestionRecord[]) => Promise<void>;
  onApplyReviewEdit: (snapshot:QuestionRecord, edit:ReviewEdit)=>Promise<boolean>;
  onApplyLevel: (snapshot: QuestionRecord, level: 1 | 2 | 3) => Promise<boolean>;
  onOpenSettings: () => void;
  onJumpToField: (uid: string, field: string) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

const labels = { format_convert: '粘贴转格式', review: '审阅题目', assess_difficulty: '标注难度' } as const;
const severityNames = { error: '错误', warning: '警告', suggestion: '建议' };
const fields: Record<string, string> = { content: '题干', answer: '答案', options: '选项', info: '线索', notes: '备注', type: '题型' };
const batchLimit = 20;
function tuple(x: string[]): [string, string, string, string] {
  return [x[0] ?? '', x[1] ?? '', x[2] ?? '', x[3] ?? ''];
}
function sameQuestion(a: QuestionRecord | undefined, b: QuestionRecord) {
  return Boolean(a) && JSON.stringify(a) === JSON.stringify(b);
}



export function AiAssistantModal(p: Props) {
  const inline = p.placement === 'editor';
  const [task, setTask] = useState(p.initialTask);
  const [source, setSource] = useState(p.initialSource ?? '');
  function updateSource(value:string){setSource(value);p.onSourceChange?.(value);}
  const [reference, setReference] = useState(() => loadDifficultyReference());
  const { audience, anchors } = reference;
  const nAnchors = anchors.filter(t => t.trim()).length;
  const referenceError = referenceIssue(reference);
  const [referenceOpen, setReferenceOpen] = useState(() => !audience.trim());
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [slots, setSlots] = useState(() => [0, 3, 6].map(start =>
    Math.max(1, ...anchors.slice(start, start + 3).map((t, i) => t.trim() ? i + 1 : 0))));
  function updateReference(next: DifficultyReference) {
    setReference(next);
    if (!referenceIssue(next)) setStorageUnavailable(!saveDifficultyReference(next));
    resetResult();
  }
  const [selected, setSelected] = useState<string[]>(p.currentQuestion ? [p.currentQuestion.uid] : [...(p.initialSelectedUids??[])]);
  const [picked, setPicked] = useState<number[]>([]);
  const [applied, setApplied] = useState<string[]>([]);
  const [reviewRows,setReviewRows]=useState<Record<string,{issues?:ReviewIssue[];error?:string}>>({});

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [singleResult, setResult] = useState<AiGenerateResult | null>(null);
  const [batches, setBatches] = useState<TextBatch[]>([]);
  const [started, setStarted] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reviewedUnmapped, setReviewedUnmapped] = useState(false);
  const [acceptPartial, setAcceptPartial] = useState(false);
  const mounted = useRef(false);
  const queue = useRef({ running:false, stop:false });
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; queue.current.stop = true; };
  }, []);
  const parts = p.uploadedFile?.parts;
  const sources = useMemo(() => parts?.map(part => part.source), [parts]);
  const localCount = parts?.filter(part => part.local).length ?? 0;
  const aiParts = parts?.filter(part => !part.local) ?? [];
  const combined = useMemo(() => sources ? combineTextBatches(sources, batches) : null, [sources, batches]);
  const result = sources ? combined : singleResult;
  const pendingBatches = sources?.flatMap((_, i) => batches[i] ? [] : [i]) ?? [];
  const failedBatches = sources?.flatMap((_, i) => {
    const batch = batches[i];
    return batch && 'error' in batch ? [{ index:i, error:batch.error }] : [];
  }) ?? [];
  const completedBatches = batches.filter(batch => batch && 'result' in batch).length;
  const fileReady = Boolean(sources && (completedBatches === sources.length || (acceptPartial && completedBatches > 0 && !pendingBatches.length)));
  const requiresUnmappedReview = Boolean(result?.task === 'format_convert' && result.unmappedLines.length && !reviewedUnmapped);
  const fileTooLarge = aiParts.length > 40 || aiParts.some(part => !canSendQuizText(part.source));
  const [sent, setSent] = useState<readonly QuestionRecord[]>([]);

  const byok = Boolean(
    p.clientAiConfig?.endpoint?.trim() && p.clientAiConfig?.model?.trim() &&
    (!HOSTED_DIRECT_BUILD || p.clientAiConfig.apiKey?.trim()) &&
    (p.serverConfig.allowClientAiConfig || OFFLINE_BUILD || HOSTED_DIRECT_BUILD),
  );
  const canCall = byok || (!OFFLINE_BUILD && !HOSTED_DIRECT_BUILD && p.serverConfig.aiEnabled);
  const canStartFile = pendingBatches.some(i => Boolean(parts?.[i]?.local)) || (canCall && !fileTooLarge);
  const destination = byok ? (() => {
    try { return new URL(p.clientAiConfig!.endpoint).host; }
    catch { return '设置中的自定义接口（请核对地址）'; }
  })() : '站点配置的 AI 服务';
  const choices = p.currentQuestion ? [p.currentQuestion] : p.allQuestions;
  const chosen = choices.filter((q) => selected.includes(q.uid));
  const items = chosen.map((q, i) => ({
    id: String(i + 1), type: q.type, content: q.content, answer: q.answer,
    ...(q.type === 0 && q.options ? { options: q.options } : {}),
    ...(q.type === 2 && q.info ? { info: q.info } : {}),
  }));
  const difficultyParams = task === 'assess_difficulty' ? {
    audience: audience.trim(),
    anchors: anchors.flatMap((content, i) => content.trim() ?
      [{ content: content.trim(), level: (Math.floor(i / 3) + 1) as 1 | 2 | 3 }] : []),
  } : {};
  const batchTooLarge = task !== 'format_convert' && new TextEncoder().encode(JSON.stringify(items)).length > 48_000;

  const readyToImport = result?.task === 'format_convert'
    ? result.candidates.flatMap((q)=>q.type!==null && !q.missingFields.length ? [q.sourceLines[0]] : [])
    : [];
  const sourceLines = source.split(/\r\n|\n|\r/);
  const oversizedSource = sources ? fileTooLarge : !canSendQuizText(source);
  const byResultId = (id: string) => sent[Number(id) - 1];
  const reviewRetryIds=sent.flatMap((q,i)=>reviewRows[String(i+1)]?.error && sameQuestion(p.allQuestions.find(x=>x.uid===q.uid),q)?[String(i+1)]:[]);
  const dup = useMemo(() => {
    if (result?.task !== 'format_convert') return [];
    const candidates = result.candidates.map((x, i) => ({ ...x, uid: `format-${i}` }));
    return candidates.map((q) => findDuplicatesForCandidate(q, [...p.allQuestions, ...candidates])[0]);
  }, [result, p.allQuestions]);

  const readyWithoutDuplicates = result?.task === 'format_convert'
    ? result.candidates.flatMap((q,i)=>q.type!==null && !q.missingFields.length && !dup[i] ? [q.sourceLines[0]] : [])
    : [];
  const allPicked = readyToImport.length > 0 && readyToImport.every(id => picked.includes(id));

  function resetResult() {
    setResult(null);
    setError('');
    setPicked([]);
    setReviewedUnmapped(false);
    setApplied([]);
    setReviewRows({});
    setSent([]);
  }

  async function organizeFile(indices: readonly number[]) {
    if (!parts || queue.current.running || !indices.length) return;
    const local = indices.filter(i => parts[i].local);
    const toSend = canCall && !fileTooLarge ? indices.filter(i => !parts[i].local) : [];
    if (!local.length && !toSend.length) return;
    if (local.length) setBatches(previous => {
      const next = [...previous];
      for (const i of local) {
        const result = parts[i].local;
        if (result) next[i] = {result};
      }
      return next;
    });
    if (!toSend.length) {
      setStarted(true);
      return;
    }
    queue.current = { running:true, stop:false };
    setBusy(true);
    setStarted(true);
    setPausing(false);
    setAcceptPartial(false);
    setReviewedUnmapped(false);
    let cursor = 0;
    const worker = async () => {
      while (!queue.current.stop && mounted.current && cursor < toSend.length) {
        const i = toSend[cursor++];
        const part = parts[i];
        let next: TextBatch;
        try {
          const out = await callAiGenerate({ task:'format_convert', params:{source:part.source, ...(part.expectedType === null ? {} : {expectedType:part.expectedType})} }, {
            accessCode:p.accessCode, clientAiConfig:byok ? p.clientAiConfig : null, preferClientDirect:OFFLINE_BUILD,
          });
          if (out.task !== 'format_convert' || !out.candidates.length) throw new Error('没有识别到题目。');
          next = { result:out };
        } catch (err) {
          next = { error:err instanceof Error ? err.message : '本段未处理成功。' };
        }
        if (mounted.current) setBatches(previous => {
          const updated = [...previous];
          updated[i] = next;
          return updated;
        });
      }
    };
    try { await Promise.all(Array.from({length:Math.min(2,toSend.length)}, () => worker())); }
    finally {
      queue.current.running = false;
      if (mounted.current) { setBusy(false); setPausing(false); }
    }
  }

  async function runReview(retry?: readonly string[],refresh=false) {
    if (!canCall || queue.current.running) return;
    const snapshots=retry ? sent.map((q,i)=>refresh&&retry.includes(String(i+1)) ? (p.allQuestions.find(x=>x.uid===q.uid)??q):q) : chosen;
    const selectedItems=retry ? snapshots.map((q,i)=>({id:String(i+1),type:q.type,content:q.content,answer:q.answer,
      ...(q.type===0&&q.options?{options:q.options}:{}),...(q.type===2&&q.info?{info:q.info}:{})})) : items;
    const work=selectedItems.filter(q=>!retry||retry.includes(q.id));
    if(!work.length)return;
    queue.current={running:true,stop:false};setBusy(true);
    if(!retry){resetResult();setSent(snapshots);}
    else {setReviewRows(prev=>Object.fromEntries(Object.entries(prev).filter(([id])=>!retry.includes(id))));if(refresh){setSent(snapshots);setApplied(prev=>prev.filter(id=>!retry.includes(id)));}}
    try{await runReviewQueue(work,item=>callAiGenerate({task:'review',params:{items:[item]}},{accessCode:p.accessCode,
      clientAiConfig:byok?p.clientAiConfig:null,preferClientDirect:OFFLINE_BUILD}),
      (id,row)=>setReviewRows(prev=>({...prev,[id]:row})),()=>mounted.current&&!queue.current.stop);}
    finally{queue.current.running=false;if(mounted.current)setBusy(false);}
  }
  async function applyReview(id:string,edit:ReviewEdit){
    const snapshot=byResultId(id);
    if(!snapshot)return;
    setBusy(true);
    try{
      if(await p.onApplyReviewEdit(snapshot,edit))setApplied(prev=>[...prev,id]);
      else p.onError('原题已更新，修改未保存，请重新审阅。');
    }catch{p.onError('修改未保存。');}
    finally{setBusy(false);}
  }
  async function run() {
    if (p.localPreview || !canCall || batchTooLarge ||
        (task === 'format_convert' ? !source.trim() || oversizedSource : !chosen.length) ||
        (task === 'assess_difficulty' && (!audience.trim() || referenceError))) return;
    if(task==='review'){await runReview();return;}
    setBusy(true);
    resetResult();
    setSent(chosen);
    try {
      setResult(await callAiGenerate({
        task,
        params: task === 'format_convert' ? { source } : { items, ...difficultyParams },
      }, {
        accessCode: p.accessCode,
        clientAiConfig: byok ? p.clientAiConfig : null,
        preferClientDirect: OFFLINE_BUILD,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '这次没处理成功，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function importDrafts() {
    if (busy || result?.task !== 'format_convert' || requiresUnmappedReview || (sources && !fileReady)) return;
    const now = new Date().toISOString();
    const author = p.defaultAuthor.trim();
    const records = result.candidates.flatMap((q): QuestionRecord[] =>
      !picked.includes(q.sourceLines[0]) || q.type === null || q.missingFields.length ? [] : [{
        uid: generateUuidV4(), type: q.type, level: 0, status: 'draft',
        content: q.content, answer: q.answer, notes: q.notes,
        ...(q.type === 0 ? { options: tuple(q.options) } : {}),
        ...(q.type === 2 ? { info: tuple(q.info) } : {}),
        tags: [], author, updated_by: author, image: '', audio: '', audio_start: 0, audio_end: 0,
        createdAt: now, updatedAt: now,
      }]);
    if (!records.length) return;
    setBusy(true);
    try {
      await p.onAddDrafts(records);
      p.onClose();
    } catch {
      p.onError('导入未成功，草稿尚未加入。');
    } finally {
      setBusy(false);
    }
  }

  async function apply(id: string, level: 1 | 2 | 3) {
    const snapshot = byResultId(id);
    if (!snapshot) return;
    setBusy(true);
    try {
      if (await p.onApplyLevel(snapshot, level)) setApplied((prev) => [...prev, id]);
      else p.onError('这道题已变化，请重新评估后再采纳。');
    } catch {
      p.onError('难度未能保存。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`ai-workspace ai-workspace--${p.placement}`} aria-label="AI 助手">
      <div className="ai-surface">
        {p.scope!=='paste' && <header className="ai-surface-head">
          <div>
            <span className="ai-eyebrow"><span aria-hidden="true">✦</span> {inline ? '本题工具' : '题库工具'}</span>
            <h2>{inline ? '标注难度' : 'AI 助手'}</h2>
            {!inline && <p>整理已有题目，检查问题，校准难度。不代写题目。</p>}
          </div>
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={p.onClose}>{inline ? '收起' : '返回题库'}</button>
        </header>}
        <div className="ai-surface-body">
          {!canCall && !p.localPreview && (!sources || aiParts.length > 0) && <div className="inline-alert warn">
            {HOSTED_DIRECT_BUILD ? '先在设置填写自己的接口、模型和 API Key。' : '当前未配置 AI。手工出题和导入导出不受影响。'}
            <button type="button" className="btn btn-sm" onClick={p.onOpenSettings}>打开设置</button>
          </div>}
          {!inline && p.scope!=='paste' && <div role="group" aria-label="AI 功能" className="ai-tool-switch">
            {(Object.keys(labels) as (keyof typeof labels)[]).filter((t) => (!inline && p.scope!=='batch') || t !== 'format_convert').map((t) => (
              <button key={t} type="button" className={`btn btn-sm${task === t ? ' btn-primary' : ''}`}
                disabled={busy} aria-pressed={task === t} onClick={() => { setTask(t); resetResult(); }}>{labels[t]}</button>
            ))}
          </div>}
          {task === 'format_convert' && !inline && !p.localPreview && <ol className="ai-flow-steps" aria-label="导入步骤">
            <li aria-current={!result ? 'step' : undefined}><span>1</span>粘贴题目</li><li aria-current={result?.task==='format_convert' && !picked.length ? 'step' : undefined}><span>2</span>核对结果</li><li aria-current={picked.length ? 'step' : undefined}><span>3</span>存成草稿</li>
          </ol>}
          {task === 'format_convert' ? (
            <div className="field">
              {p.uploadedFile ? <>
                <div className="txt-batch-bar">
                  <span>{p.uploadedFile.filename}</span>
                  {started && <span role="status">{aiParts.length
                    ? `已完成 ${completedBatches} / ${sources?.length} 段${failedBatches.length ? ` · ${failedBatches.length} 段待重试` : ''}`
                    : `本机整理完成${localCount > 0 ? ' · 未发送给 AI' : ''}`}</span>}
                </div>
                {fileTooLarge && <p role="alert">待 AI 整理的文字过长，请把这部分按完整题目拆成较小的文件。原文没有截断。</p>}
                <details><summary>查看文件原文</summary><textarea aria-label="文件原文" className="textarea" rows={7} value={source} readOnly /></details>
              </> : <>
                <div className="field-head"><label className="field-label" htmlFor="ai-source-text">粘贴题目原文</label></div>
                {oversizedSource && !p.localPreview && <span role="alert">这一段超过 400 行或 16 KB，不能发送。请按完整题目拆成小段再整理；没有截断原文。</span>}
                <textarea id="ai-source-text" className="textarea" rows={7} disabled={busy} value={source}
                  placeholder="保留原编号、选项和明确标注的答案。AI 不会补写缺失内容。"
                  onChange={(e) => { updateSource(e.target.value); resetResult(); }} />
              </>}
              {p.localPreview}
            </div>
          ) : (
            <>
              <fieldset disabled={busy} className="field ai-question-picker" hidden={inline}>
                <legend>选择要发送的题目（{chosen.length}/{batchLimit}）</legend>
                <div style={{ maxHeight: '14rem', overflow: 'auto', overflowWrap: 'anywhere' }}>
                  {!choices.length && <p>题库中没有可选题目。</p>}
                  {choices.map((q, idx) => {
                    const checked = selected.includes(q.uid);
                    return <label key={q.uid} style={{ display: 'block' }}>
                      <input type="checkbox" checked={checked} disabled={!checked && chosen.length >= batchLimit}
                        onChange={() => { setSelected((prev) => checked ? prev.filter((x) => x !== q.uid) : [...prev, q.uid]); resetResult(); }} />
                      {idx + 1}. {q.content.trim().slice(0, 90) || q.info?.find(Boolean)?.slice(0, 90) || '未填写题干'}
                    </label>;
                  })}
                </div>
              </fieldset>
              {task === 'assess_difficulty' && <>
                <div className="reference-wrap">
                <p className="ai-small">按参赛组别和作答条件估计；偏门常识不默认判易。</p>
                <details className="difficulty-reference" open={referenceOpen}
                  onToggle={e => setReferenceOpen(e.currentTarget.open)}>
                  <summary>{referenceOpen ? '评估标准' : `评估标准：${audience.trim() || '尚未填写'}${nAnchors ? ' · ' + nAnchors + ' 道参考题' : ''}`}</summary>
                  <div className="reference-form">
                    <div className="reference-line">
                      <label className="field-label" htmlFor="ai-audience">参赛组别与作答条件</label>
                      <button type="button" className="btn btn-sm btn-ghost" disabled={busy}
                        onClick={() => updateReference({ ...reference, audience: '高中组，限时 30 秒，不查资料' })}>高中组 · 限时作答</button>
                    </div>
                    <input id="ai-audience" className="input" value={audience} disabled={busy}
                      placeholder="例如：高中组，限时 30 秒，不查资料"
                      onChange={e => updateReference({ ...reference, audience: e.target.value })} />
                    <details>
                      <summary>{nAnchors ? `参考题（${nAnchors}）` : '添加参考题（选填）'}</summary>
                      {([1, 2, 3] as const).map(level => {
                        const offset = (level - 1) * 3, count = slots[level - 1];
                        return <fieldset key={level} className="reference-level" disabled={busy}>
                          <legend>{QUESTION_LEVEL_LABELS[level]}</legend>
                          {anchors.slice(offset, offset + count).map((anchor, slot) => (
                            <textarea key={slot} className="textarea" rows={2}
                              aria-label={`${QUESTION_LEVEL_LABELS[level]}参考题 ${slot + 1}`}
                              placeholder="粘贴已定级的题目" value={anchor}
                              onChange={e => updateReference({ ...reference, anchors: anchors.map((x, i) => i === offset + slot ? e.target.value : x) })} />
                          ))}
                          {count < 3 && <div><button type="button" className="btn btn-sm btn-ghost"
                            aria-label={`再加一道${QUESTION_LEVEL_LABELS[level]}参考题`}
                            onClick={() => setSlots(prev => prev.map((v, i) => i === level - 1 ? Math.min(3, v + 1) : v))}>＋ 再加一道</button></div>}
                        </fieldset>;
                      })}
                    </details>
                    <div className="reference-actions">
                      <span>{storageUnavailable ? '浏览器未允许保存，本次仍可使用。' : referenceError ? '修改尚未保存。' : '本机记住，下次沿用。'}</span>
                    </div>
                  </div>
                </details>
                {(audience || nAnchors > 0) && <button type="button" className="btn btn-sm btn-ghost reference-clear" disabled={busy}
                  onClick={() => { updateReference(emptyDifficultyReference()); setSlots([1, 1, 1]); setReferenceOpen(true); }}>清空标准</button>}
                </div>
                {referenceError && <div className="inline-alert warn" role="alert">{referenceError}</div>}
              </>}
            </>
          )}
          {batchTooLarge && <p role="alert">所选题的文字太多，请减少题目数量后再处理。</p>}
          {!p.localPreview && <div className="ai-send-note">
            {sources ? (aiParts.length ? <>可识别的题在本机整理；仅未识别的部分会在你点击后发送至 {destination}。</> : <>本机整理，不发送给 AI，也不会自动存入题库。</>) : task === 'assess_difficulty' ? <>点「评估难度」才会将所选题目、标准和参考题发送至 {destination}。</> : inline ? <>只发送本题文字至 {destination}，不发送附件。</> : <>将发送至 {destination}：{task === 'format_convert' ? '上方粘贴的原文' : `选中的 ${chosen.length} 道题`}。不发送附件或整个题库。</>}
          </div>}

          {failedBatches.length > 0 && <div className="inline-alert warn txt-failed" role="alert">
            <div><strong>{failedBatches.length} 段未完成，已整理的结果会保留。</strong>
              {failedBatches.map(b => <div key={b.index}>
                <span>第 {b.index+1} 段：{b.error}</span>{' '}
                <button type="button" className="btn btn-sm" disabled={busy || !canCall} onClick={() => void organizeFile([b.index])}>重试第 {b.index+1} 段</button>
              </div>)}
              {!pendingBatches.length && completedBatches > 0 && <label>
                <input type="checkbox" checked={acceptPartial} onChange={e => setAcceptPartial(e.target.checked)} disabled={busy} /> 只存已整理的题目，暂不导入未完成部分
              </label>}
            </div>
          </div>}
          {error && <div className="inline-alert err" role="alert">{error}</div>}
          {!p.localPreview && result?.task === 'format_convert' && <section aria-label="格式整理结果">
            <div className="ai-results-head"><div><h3>核对原文和提取结果</h3><p className="ai-small">可导入 {readyToImport.length} 道 · 待补 {result.candidates.length-readyToImport.length} 道</p>
                {sources && <p className="ai-small" aria-label="题型数量">
                  {[0,1,2].map(type => {
                    const count = result.candidates.filter(q => q.type === type).length;
                    return `${type === 2 ? '线索题' : QUESTION_TYPE_LABELS[type as 0|1]} ${count}`;
                  }).join(' · ')}
                </p>}</div>
              {(!sources || fileReady) && readyToImport.length > 0 && <div className="txt-batch-bar">
                <button type="button" className="btn btn-sm" disabled={busy || requiresUnmappedReview}
                  onClick={() => setPicked(allPicked ? [] : readyToImport)}>{allPicked ? '取消全选' : '全选可导入题目'}</button>
                {readyToImport.length !== readyWithoutDuplicates.length && <button type="button" className="btn btn-sm"
                  disabled={busy || requiresUnmappedReview} onClick={() => setPicked(readyWithoutDuplicates)}>仅选无重复题</button>}
              </div>}
            </div>
            {!result.candidates.length && <p>没有可识别的题目，请核对原文标记。</p>}
            {result.unmappedLines.length > 0 && <details open>
              <summary>有 {result.unmappedLines.length} 行未识别，不会导入这些行。请先核对原文。</summary>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{result.unmappedLines.map((line) => `${line}  ${sourceLines[line - 1] ?? ''}`).join('\n')}</pre>
              <label><input type="checkbox" checked={reviewedUnmapped} onChange={e => setReviewedUnmapped(e.target.checked)} disabled={busy} /> 已核对未识别行</label>
            </details>}
            {result.candidates.map((q, i) => {
              const missing = q.type === null || q.missingFields.length > 0;
              const compare = <div className="ai-compare">
                  <div className="ai-compare-source">
                    <strong>原文</strong>
                    <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0' }}>{q.sourceLines.map((line) => `${line}  ${sourceLines[line - 1] ?? ''}`).join('\n')}</pre>
                  </div>
                  <div className="ai-compare-extract">
                    <strong>提取结果</strong>
                    <div>{q.content || '题干未识别'}</div>
                    {q.options.map((text, idx) => <div key={idx}>{String.fromCharCode(65 + idx)}. {text || '未识别'}</div>)}
                    {q.info.map((text, idx) => <div key={idx}>线索 {idx + 1}：{text || '未识别'}</div>)}
                    <div>答案：{q.answer || '未识别'}</div>
                    {q.notes && <div>备注：{q.notes}</div>}
                  </div>
                </div>;
              const id = q.sourceLines[0];
              return <div className="field ai-result-card" key={id}>
                <label>
                  <input type="checkbox" disabled={busy || missing} checked={picked.includes(id)}
                    onChange={(e) => { setPicked((prev) => e.target.checked ? [...prev, id] : prev.filter((x) => x !== id)); }} />
                  <strong>{i + 1}. {q.type === null ? '待确认题型' : QUESTION_TYPE_LABELS[q.type]}</strong>
                </label>
                {sources && <div className="txt-result-stem">{q.content || "题干未识别"}</div>}
                {missing && <div className="inline-alert warn">待补：{q.missingFields.map((f) => fields[f] ?? f).join('、') || '题型'}。{sources ? "补全后可以重新上传。" : "在上方补齐后，再点「重新处理」。"}</div>}
                {dup[i] && <div className="inline-alert warn">可能重复（{Math.round(dup[i].similarity * 100)}%）：{dup[i].targetPreview}。核对后仍可勾选。</div>}
                {sources ? <details><summary>核对原文和答案</summary>{compare}</details> : compare}
              </div>;
            })}
          </section>}
          {task === 'review' && chosen.length > 0 && <section aria-label="本地结构检查">
            {chosen.every((q) => !inspectQuestion(q).length) ?
              <p className="ai-local-pass"><span aria-hidden="true">✓</span> 本地格式检查通过</p> :
              <><h3>本地结构检查</h3><p className="ai-small">本机自动检查，不发送给 AI。</p></>}
            {chosen.flatMap((q, index) => inspectQuestion(q).map((issue) =>
              <div key={`${q.uid}-${issue.field}-${issue.message}`} className="field">
                <strong>错误 · 第 {index + 1} 题</strong>
                <div>{issue.message}</div>
                <button type="button" className="btn btn-sm" disabled={busy}
                  onClick={() => p.onJumpToField(q.uid, issue.field)}>{inline ? '定位到字段' : '打开这道题'}</button>
              </div>,
            ))}
          </section>}
          {task==='review' && sent.length>0 && <section aria-label="审阅结果">
            <h3>审阅结果</h3>
            <p role="status">已审阅 {sent.filter((_,i)=>reviewRows[String(i+1)] && !reviewRows[String(i+1)].error).length}/{sent.length} 道 · 失败 {sent.filter((_,i)=>reviewRows[String(i+1)]?.error).length} 道</p>
            {sent.map((q,i)=>{
              const id=String(i+1),row=reviewRows[id],stale=!sameQuestion(p.allQuestions.find(x=>x.uid===q.uid),q);
              return <div key={q.uid} className="field ai-result-card">
                <strong>第 {id} 题 · {q.content.slice(0,80)||'未填写题干'}</strong>
                {!row?<p>{busy?'等待审阅…':'尚未审阅'}</p>:row.error?<><p role="alert">AI 审阅未完成：{row.error}</p>
                  <button type="button" className="btn btn-sm" disabled={busy||stale} onClick={()=>void runReview([id])}>重试本题</button></>:!row.issues?.length?<p>本次未发现问题，仍需人工确认事实。</p>:null}
                {applied.includes(id)&&<p role="status">已采纳，原题已更新。</p>}
                {stale&&<button type="button" className="btn btn-sm" disabled={busy||!p.allQuestions.some(x=>x.uid===q.uid)} onClick={()=>void runReview([id],true)}>重新审阅本题</button>}
                {row?.issues?.map((issue,j)=><ReviewIssueCard key={j} issue={issue} busy={busy} stale={stale}
                  label={severityNames[issue.severity]+' · '+(fields[issue.field]??issue.field)}
                  onJump={()=>p.onJumpToField(q.uid,issue.field)} onApply={edit=>applyReview(id,edit)}/>)}
              </div>;
            })}
          </section>}
          {result?.task === 'assess_difficulty' && <section aria-label="难度评估结果" style={{ overflowWrap: 'anywhere' }}>
            <h3>难度建议</h3>
            {result.ratings.map((rating) => {
              const q = byResultId(rating.id);
              const stale = q ? !sameQuestion(p.allQuestions.find((current) => current.uid === q.uid), q) : true;
              const level = rating.level;
              return <div key={rating.id} className="field ai-result-card">
                {!inline && <strong>第 {rating.id} 题 · {q?.content.slice(0, 80) || '无文本题干'}</strong>}
                <div className="ai-difficulty-level"><span>{q && QUESTION_LEVEL_LABELS[q.level]}</span><span aria-hidden="true">→</span><strong>{level === null ? '待人工' : QUESTION_LEVEL_LABELS[level]}</strong></div>
                <div>{rating.reason}</div>
                {applied.includes(rating.id) ? <span>已采纳</span> :
                  stale ? <span>题目已更新，请重新评估</span> :
                  level !== null && level !== q?.level &&
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void apply(rating.id, level)}>采纳此题难度</button>}
              </div>;
            })}
          </section>}
        </div>
        {!p.localPreview && <div className="ai-surface-actions">
          {sources ? <>
            {busy && !fileReady ? <button type="button" className="btn" disabled={pausing} onClick={() => { queue.current.stop = true; setPausing(true); }}>{pausing ? '当前请求结束后暂停…' : '暂停整理'}</button> :
              pendingBatches.length > 0 ? <button type="button" className="btn btn-primary" disabled={!canStartFile}
                onClick={() => void organizeFile(pendingBatches)}>{started ? '继续整理' : '整理整份'}</button> :
              failedBatches.length > 1 && <button type="button" className="btn" disabled={!canCall}
                onClick={() => void organizeFile(failedBatches.map(b=>b.index))}>重试失败部分</button>}
          </> : <>          <button type="button" className={`btn ${result ? '' : 'btn-primary'}`} onClick={() => void (task==='review' && sent.length ? runReview(reviewRetryIds) : run())}
            disabled={busy || (task==='review' && sent.length>0 && !reviewRetryIds.length) || !canCall || batchTooLarge || (task === 'format_convert' ? !source.trim() || oversizedSource : !chosen.length) ||
              (task === 'assess_difficulty' && (!audience.trim() || Boolean(referenceError)))}>
            {busy ? '处理中…' : task==='review'&&sent.length>0 ? '重试失败题目' : result ? '重新处理' : task === 'format_convert' ? '整理题目' : task === 'review' ? '开始审阅' : '评估难度'}
          </button>
</>}
          {task === 'format_convert' && result?.task === 'format_convert' &&
            <button type="button" className="btn btn-primary" disabled={busy || !picked.length || requiresUnmappedReview || Boolean(sources && !fileReady)}
              onClick={() => void importDrafts()}>存成草稿（{picked.length}）</button>}
        </div>}
      </div>
    </section>
  );
}

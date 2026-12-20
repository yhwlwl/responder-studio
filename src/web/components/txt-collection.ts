import type { AiGenerateResult } from '../../shared/types.js';

export type TextResult = Extract<AiGenerateResult, {task:'format_convert'}>;
export type TextBatch = { result: TextResult } | { error: string } | undefined;

export function combineTextBatches(sources: readonly string[], batches: readonly TextBatch[]): TextResult | null {
  if (!batches.some(b => b && 'result' in b)) return null;
  const out: TextResult = {task:'format_convert', candidates:[], unmappedLines:[]};
  let offset = 0;
  sources.forEach((source, index) => {
    const batch = batches[index];
    if (batch && 'result' in batch) {
      out.candidates.push(...batch.result.candidates.map(q => ({ ...q, sourceLines:q.sourceLines.map(n => n + offset) })));
      out.unmappedLines.push(...batch.result.unmappedLines.map(n => n + offset));
    }
    offset += (source.match(/\r\n|\r|\n/g) ?? []).length;
  });
  return out;
}

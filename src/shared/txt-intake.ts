import { utf8ByteLength } from './constants.js';

export const QUIZ_TXT_MAX_BYTES = 1_000_000;
const MAX_AI_BYTES = 16_000;
const MAX_AI_LINES = 400;
const TARGET_BATCH_QUESTIONS = 8;

export function decodeQuizTxt(bytes: ArrayBuffer): string {
  const data = new Uint8Array(bytes);
  let text: string;
  try {
    if (data[0] === 0xff && data[1] === 0xfe) text = new TextDecoder('utf-16le', { fatal: true }).decode(data);
    else if (data[0] === 0xfe && data[1] === 0xff) text = new TextDecoder('utf-16be', { fatal: true }).decode(data);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
      catch { text = new TextDecoder('gb18030', { fatal: true }).decode(data); }
    }
  } catch {
    throw new Error('无法读取这份 TXT。请另存为 UTF-8 文本后重试。');
  }
  if (!text.trim()) throw new Error('这份 TXT 没有可读取的文字。');
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    if ((n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127) {
      throw new Error('这份文件不像纯文本。请用 UTF-8 另存为 TXT 后重试。');
    }
  }
  return text;
}

export function canSendQuizText(text: string): boolean {
  return utf8ByteLength(text) <= MAX_AI_BYTES && text.split(/\r\n|\n|\r/).length <= MAX_AI_LINES;
}

/** Split only between complete records, keep the exact original text and ordering. */
export function batchUploadedQuizText(text: string): string[] {
  const lines = text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  const units: { text: string; answered: number }[] = [];
  let chunk = '';
  let lastAnswer = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    chunk += line;
    if (line.trim()) lastAnswer = /^\s*(?:正确答案|参考答案|答案|answer)\s*[:：]\s*\S/iu.test(line);
    const nextIsStart = /^\s*(?:第\s*\d+\s*题|(?:题目|问题|Q)\s*\d+[.．、:：)）\s]|\d{1,3}\s*[.．、)）]|[（(]\s*\d{1,3}\s*[)）]|(?:选择题|填空题|线索题|信息题)\s*$)/iu.test(lines[i+1] ?? '');
    if (lastAnswer && (i === lines.length - 1 || nextIsStart)) {
      units.push({ text: chunk, answered: 1 });
      chunk = '';
      lastAnswer = false;
    }
  }
  if (chunk) {
    if (!chunk.trim() && units.length) units[units.length-1].text += chunk;
    else units.push({ text: chunk, answered: lastAnswer ? 1 : 0 });
  }
  if (!units.length || units.some(x => !canSendQuizText(x.text))) return [text];

  const batches: string[] = [];
  let current = '';
  let count = 0;
  for (const unit of units) {
    if (current && (count + unit.answered > TARGET_BATCH_QUESTIONS || !canSendQuizText(current + unit.text))) {
      batches.push(current);
      current = '';
      count = 0;
    }
    current += unit.text;
    count += unit.answered;
    if (count >= TARGET_BATCH_QUESTIONS) {
      batches.push(current);
      current = '';
      count = 0;
    }
  }
  if (current) batches.push(current);
  return batches.length ? batches : [text];
}

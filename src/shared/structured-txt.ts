import { MAX_ANSWER_BYTES, MAX_CONTENT_BYTES, MAX_INFO_BYTES, MAX_NOTES_BYTES, MAX_OPTION_BYTES, utf8ByteLength } from './constants.js';
import { batchUploadedQuizText } from './txt-intake.js';
import type { AiGenerateResult, FormatCandidate, QuestionType } from './types.js';

type LocalResult = Extract<AiGenerateResult, {task:'format_convert'}>;
export type StructuredTxtPart = {source: string; expectedType: QuestionType | null; local: LocalResult | null};
const SECTIONS = {选择题:0, 单选题:0, 填空题:1, 线索题:2, 信息题:2} as const;
const SECTION = /^(?:#{1,6}\s+)?(?:(?:[一二三四五六七八九十]+|\d+)[、.．]\s*)?[【[]?(选择题|单选题|填空题|线索题|信息题)[】\]]?\s*[:：]?$/u;
const STEM = /^(?:第\s*\d+\s*题\s*[.．、:：]?|(?:题目|问题|Q)\s*\d+\s*[.．、:：)）]|\d{1,3}\s*[.．、)）]|[（(]\s*\d{1,3}\s*[)）])\s*(.*)$/iu;
const OPTION = /^(?:[（(]\s*([A-DＡ-Ｄa-dａ-ｄ])\s*[)）]|([A-DＡ-Ｄa-dａ-ｄ])\s*[.．、:：)）])\s*(.*)$/u;
const CLUE = /^(?:线索\s*)?(?:([①②③④])\s*[.．、:：]?|线索\s*([1-4])\s*[.．、:：)）])\s*(.*)$/u;
const ANSWER = /^(?:正确答案|参考答案|答案|answer)\s*[:：]\s*(.*)$/iu;
const NOTES = /^(?:解析|备注)\s*[:：]\s*(.*)$/u;
const EMPTY: LocalResult = {task:'format_convert',candidates:[],unmappedLines:[]};

function sectionType(s: string): QuestionType | null {
  const match = SECTION.exec(s);
  return match ? SECTIONS[match[1] as keyof typeof SECTIONS] : null;
}
const letter = (text: string) => text.normalize('NFKC').toUpperCase();
const within = (text: string, limit: number) => utf8ByteLength(text) <= limit;

function parsePart(lines: readonly string[], declared: QuestionType | null): StructuredTxtPart {
  const source = lines.join('');
  const meaningful = lines.flatMap((line, i) => {
    const text = line.trim();
    return text ? [{text, line:i+1}] : [];
  });
  const contentLines = meaningful.filter(({text}) => sectionType(text) === null);
  const hasClues = contentLines.some(({text}) => CLUE.test(text));
  const hasOptions = contentLines.some(({text}) => OPTION.test(text));
  const evidencedType = hasClues || declared === 2 ? 2 : declared ?? (hasOptions ? 0 : null);
  let expectedType: QuestionType | null = evidencedType;
  const unknown = (): StructuredTxtPart => ({source,expectedType:evidencedType,local:null});
  if (!contentLines.length) return {source,expectedType,local:EMPTY};
  const stem = STEM.exec(contentLines[0].text);
  if (!stem) return unknown();
  if (expectedType === null && contentLines.slice(1).some(({text}) => ANSWER.test(text)) &&
      contentLines.slice(1).every(({text}) => ANSWER.test(text) || NOTES.test(text))) expectedType = 1;
  if (expectedType === null || (hasClues && hasOptions) ||
      (declared !== null && declared !== expectedType) || (hasOptions && expectedType !== 0)) return unknown();

  const q: FormatCandidate = {
    type:expectedType, content:stem[1].trim(), answer:'', options:expectedType === 0 ? ['', '', '', ''] : [],
    info:expectedType === 2 ? ['', '', '', ''] : [], notes:'', missingFields:[], sourceLines:[contentLines[0].line],
  };
  let answerSeen = false, notesSeen = false;
  const slots = new Set<number>();
  for (const {text,line} of contentLines.slice(1)) {
    const a = ANSWER.exec(text), n = NOTES.exec(text), o = OPTION.exec(text), c = CLUE.exec(text);
    if (a && !answerSeen && !notesSeen) {
      q.answer = a[1].trim();
      answerSeen = true;
    } else if (n && !notesSeen) {
      q.notes = n[1].trim();
      notesSeen = true;
    } else if (o && expectedType === 0 && !answerSeen && !notesSeen) {
      const index = 'ABCD'.indexOf(letter(o[1] ?? o[2]));
      if (slots.has(index)) return unknown();
      slots.add(index);
      q.options[index] = o[3].trim();
    } else if (c && expectedType === 2 && !answerSeen && !notesSeen) {
      const index = c[1] ? '①②③④'.indexOf(c[1]) : Number(c[2])-1;
      if (slots.has(index)) return unknown();
      slots.add(index);
      q.info[index] = c[3].trim();
    } else return unknown();
    q.sourceLines.push(line);
  }
  if (expectedType === 0 && q.answer) {
    const candidate = letter(q.answer);
    const exactMatches = q.options.flatMap((o, i) => q.answer === o ? [i] : []);
    q.answer = /^[A-D]$/.test(candidate) ? candidate
      : exactMatches.length === 1 ? 'ABCD'[exactMatches[0]] : '';
    if (!q.options['ABCD'.indexOf(q.answer)]) q.answer = '';
  }
  if (!within(q.content, MAX_CONTENT_BYTES) || !within(q.answer, MAX_ANSWER_BYTES) ||
      !within(q.notes, MAX_NOTES_BYTES) || q.options.some(x => !within(x, MAX_OPTION_BYTES)) ||
      q.info.some(x => !within(x, MAX_INFO_BYTES))) return unknown();
  if (!q.content) q.missingFields.push('题干');
  if (!q.answer) q.missingFields.push('答案');
  q.options.forEach((value, i) => { if (!value) q.missingFields.push(`选项 ${'ABCD'[i]}`); });
  q.info.forEach((value, i) => { if (!value) q.missingFields.push(`线索 ${i+1}`); });
  return {source,expectedType,local:{task:'format_convert',candidates:[q],unmappedLines:[]}};
}

/** Partition at observed source boundaries before interpreting or sending any questions. */
export function planStructuredTxt(text: string): StructuredTxtPart[] {
  const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  const parts: StructuredTxtPart[] = [];
  let start = 0, question = false, answered = false, declared: QuestionType | null = null;
  const flush = (end: number) => {
    if (end > start) parts.push(parsePart(lines.slice(start,end), declared));
    start = end;
    question = false;
    answered = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const nextType = sectionType(line);
    if (nextType !== null) {
      flush(i);
      declared = nextType;
    } else if (STEM.test(line) && (!question || answered || (i > 0 && !lines[i-1].trim()))) {
      if (question || lines.slice(start,i).some(s => s.trim() && sectionType(s.trim()) === null)) flush(i);
      question = true;
    } else if (question && ANSWER.test(line)) answered = true;
  }
  flush(lines.length);
  if (!parts.some(p => p.expectedType !== null || p.local?.candidates.length)) {
    return batchUploadedQuizText(text).map(source => ({source,expectedType:null,local:null}));
  }
  return parts;
}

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
// Explicitly marked, common human-written variants. Do not infer missing answers.
const MIXED_OPTION = /^\(A\)\s*(.+?)\s*[；;]\s*\(B\)\s*(.+?)\s*[；;]\s*\(C\)\s*(.+?)\s*[；;]\s*\(D\)\s*(.+)$/u;
const PIPE_OPTIONS = /^选项\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*$/u;
const CIRCLED_OPTIONS = /^(.*?)\s*①\s*(.+?)\s*②\s*(.+?)\s*③\s*(.+?)\s*④\s*(.+)$/u;
const ALT_ANSWER = /^(?:暂定答案|底稿答案|答|揭晓)\s*[:：]\s*(.+)$|^谜底\s*\/\s*(.+)$|^参考答案\s+(.+)$/u;
const ORDINAL_ANSWER = /^答案在第([一二三四1234])项[。.]?$/u;
const CIRCLED_ANSWER = /^我标的正确项是\s*([①②③④])[。.]?$/u;
const ALT_CLUE = /^(提示甲|再提示|第三个提示|最后提示)\s*[:：]\s*(.+)$|^\[([一二三四])\]\s*(.+)$/u;
const INLINE_CLUES = /^线索\s*[:：]\s*\(1\)\s*(.+?)\s*[；;]\s*\(2\)\s*(.+?)\s*[；;]\s*\(3\)\s*(.+?)(?:\s*[；;]\s*\(4\)\s*(.+))?$/u;
const INLINE_ANSWER = /^(.*?)\s*【答案\s*[:：]\s*(.+)】$/u;
const isGuess = (text: string) => /^【猜[^】]+】$/u.test(text);
const stemText = (text: string) => STEM.exec(text)?.[1] ?? (/^·\s*(.+)$/u.exec(text)?.[1]) ??
  (isGuess(text) ? text.slice(1,-1) : null);
function explicitAnswer(text: string, choice = false): string | null {
  const normal = ANSWER.exec(text);
  if (normal) return normal[1].trim();
  const alt = ALT_ANSWER.exec(text);
  if (alt) return (alt[1] ?? alt[2] ?? alt[3]).trim();
  if (!choice) return null;
  const ordinal = ORDINAL_ANSWER.exec(text);
  if (ordinal) return 'ABCD'['一二三四1234'.indexOf(ordinal[1]) % 4];
  const circled = CIRCLED_ANSWER.exec(text);
  if (circled) return 'ABCD'['①②③④'.indexOf(circled[1])];
  return null;
}
const EMPTY: LocalResult = {task:'format_convert',candidates:[],unmappedLines:[]};

function sectionType(s: string): QuestionType | null {
  if (/^[—-]{2,}\s*(?:下面|以下)是(?:几个)?(?:短答|填空题)\s*[—-]{2,}$/u.test(s)) return 1;
  if (/^(?:接下来|以下)是(?:四|4)条线索(?:逐渐给出|依次公布)的抢答题[。.]?$/u.test(s)) return 2;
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
  const first = contentLines[0]?.text ?? '';
  // A bracketed riddle identifies this part only; it must not change later sections.
  const partType = isGuess(first) ? 2 : declared;
  const initialStem = stemText(first);
  // Circled symbols may be numbered statements within ordinary question text.
  // Interpret them as choice slots only with the accompanying explicit choice marker.
  const cOptions = initialStem !== null && contentLines.slice(1).some(row=>CIRCLED_ANSWER.test(row.text))
    ? CIRCLED_OPTIONS.exec(initialStem) : null;
  const hasClues = contentLines.some(({text}) => CLUE.test(text) || ALT_CLUE.test(text) || INLINE_CLUES.test(text));
  const hasOptions = Boolean(cOptions) || contentLines.some(({text}) => OPTION.test(text) || PIPE_OPTIONS.test(text));
  const evidencedType = hasClues || partType === 2 ? 2 : partType ?? (hasOptions ? 0 : null);
  let expectedType: QuestionType | null = evidencedType;
  const unknown = (): StructuredTxtPart => ({source,expectedType:evidencedType,local:null});
  if (!contentLines.length) return {source,expectedType,local:EMPTY};
  let stem = initialStem;
  if (stem === null) return unknown();
  const inAnswer = INLINE_ANSWER.exec(stem);
  if (inAnswer) stem = inAnswer[1];
  if (cOptions) {
    if (inAnswer || cOptions.slice(2,6).some(x=>/[①②③④⑤⑥⑦⑧⑨⑩]/u.test(x))) return unknown();
    stem = cOptions[1];
  }
  if (expectedType === null && (inAnswer || contentLines.slice(1).some(({text}) => explicitAnswer(text) !== null)) &&
      contentLines.slice(1).every(({text}) => explicitAnswer(text) !== null || NOTES.test(text))) expectedType = 1;
  if (expectedType === null || (hasClues && hasOptions) ||
      (partType !== null && partType !== expectedType) || (hasOptions && expectedType !== 0)) return unknown();

  const q: FormatCandidate = {
    type:expectedType, content:stem.trim(), answer:'', options:expectedType === 0 ? ['', '', '', ''] : [],
    info:expectedType === 2 ? ['', '', '', ''] : [], notes:'', missingFields:[], sourceLines:[contentLines[0].line],
  };
  let answerSeen = false, notesSeen = false;
  const slots = new Set<number>();
  if (inAnswer) { q.answer = inAnswer[2].trim(); answerSeen = true; }
  if (cOptions && expectedType === 0) { q.options = cOptions.slice(2,6).map(x=>x.trim()); for(let i=0;i<4;i++) slots.add(i); }
  for (const {text,line} of contentLines.slice(1)) {
    const a = explicitAnswer(text, expectedType === 0), n = NOTES.exec(text), o = OPTION.exec(text), c = CLUE.exec(text);
    const multiOption = MIXED_OPTION.exec(text) ?? PIPE_OPTIONS.exec(text);
    const altClue = ALT_CLUE.exec(text), multiClue=INLINE_CLUES.exec(text);
    if (a !== null && !answerSeen && !notesSeen) {
      q.answer = a;
      answerSeen = true;
    } else if (n && !notesSeen) {
      q.notes = n[1].trim();
      notesSeen = true;
    } else if (multiOption && expectedType === 0 && !answerSeen && !notesSeen && slots.size === 0) {
      if (multiOption.slice(1,5).some(x=>/[；;]\s*(?:[（(][A-ZＡ-Ｚa-zａ-ｚ][）)]|[A-ZＡ-Ｚa-zａ-ｚ][.．、:：)）])/u.test(x))) return unknown();
      q.options = multiOption.slice(1,5).map(x=>x.trim());
      for(let i=0;i<4;i++) slots.add(i);
    } else if (multiClue && expectedType === 2 && !answerSeen && !notesSeen && slots.size === 0) {
      if (multiClue.slice(1,5).some(x=>x && /[；;]\s*[（(][0-9]+[）)]/u.test(x))) return unknown();
      q.info = multiClue.slice(1,5).map(x=>x?.trim() ?? '');
      q.info.forEach((x,i)=>{if(x)slots.add(i)});
    } else if (altClue && expectedType === 2 && !answerSeen && !notesSeen) {
      if (altClue[1] === '再提示' && (slots.size !== 1 || !slots.has(0))) return unknown();
      const index = altClue[1] ? ['提示甲','再提示','第三个提示','最后提示'].indexOf(altClue[1]) : '一二三四'.indexOf(altClue[3]);
      if (slots.has(index)) return unknown();
      slots.add(index);
      q.info[index] = (altClue[2] ?? altClue[4]).trim();
    } else if (o && expectedType === 0 && !answerSeen && !notesSeen) {
      // Never treat malformed inline options as one long A option.
      if (/[；;]\s*(?:[（(][A-ZＡ-Ｚa-zａ-ｚ][）)]|[A-ZＡ-Ｚa-zａ-ｚ][.．、:：)）])/u.test(o[3])) return unknown();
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
    } else if (stemText(line) !== null && (!question || answered || (i > 0 && !lines[i-1].trim()))) {
      if (question || lines.slice(start,i).some(s => s.trim() && sectionType(s.trim()) === null)) flush(i);
      question = true;
    } else if (question && explicitAnswer(line, true) !== null) answered = true;
  }
  flush(lines.length);
  if (!parts.some(p => p.expectedType !== null || p.local?.candidates.length)) {
    return batchUploadedQuizText(text).map(source => ({source,expectedType:null,local:null}));
  }
  return parts;
}

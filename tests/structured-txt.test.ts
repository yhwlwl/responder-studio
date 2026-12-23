import { describe, expect, it } from 'vitest';
import { planStructuredTxt } from '../src/shared/structured-txt.js';

describe('structured TXT parsing before AI partitioning', () => {
  it('imports a 64-question, mixed-type CRLF file locally with section headings and restarted numbering', () => {
    const counts = [33,13,18];
    const src = ['选择题','填空题','线索题'].map((name,type) =>
      name+'\r\n\r\n'+Array.from({length:counts[type]},(_,i) =>
        `${i+1}、模拟题 ${type}-${i}？\r\n`+
        (type===0 ? '(A) 甲\r\n（B）乙\r\nC. 丙\r\nD、丁\r\n' :
          type===2 ? '①甲线索\r\n②第二条\r\n③第三条\r\n④包含 $x^2$\r\n' : '')+
        `答案：${type===0?'B':'定论'}\r\n\r\n`).join('')).join('');
    const parts = planStructuredTxt(src);
    const questions = parts.flatMap(p=>p.local?.candidates??[]);
    expect(parts.map(p=>p.source).join('')).toBe(src);
    expect(parts.every(p=>p.local!==null)).toBe(true);
    expect([0,1,2].map(type=>questions.filter(q=>q.type===type).length)).toEqual(counts);
    expect(questions.filter(q=>q.type===2).every(q=>q.info[3]==='包含 $x^2$')).toBe(true);
    expect(questions.filter(q=>q.type===0).every(q=>q.options[1]==='乙' && q.answer==='B')).toBe(true);
    expect(questions.every(q=>q.missingFields.length===0)).toBe(true);
    expect(parts.flatMap(p=>p.local?.unmappedLines??[])).toEqual([]);
    const firstClue = parts.find(p=>p.expectedType===2)!;
    expect(firstClue.local?.candidates[0].sourceLines).toEqual([3,4,5,6,7,8]);
  });

  it('preserves explicit clue types and indicates exactly which slots are missing', () => {
    const source = '线索题\n1. 模拟题甲？\n①第一条\n③第三条\n答案：甲\n\n2. 模拟题乙？\n答案：乙';
    const qs = planStructuredTxt(source).flatMap(p=>p.local?.candidates??[]);
    expect(qs.map(q=>q.type)).toEqual([2,2]);
    expect(qs[0].info).toEqual(['第一条','','第三条','']);
    expect(qs[0].missingFields).toEqual(['线索 2','线索 4']);
    expect(qs[1].missingFields).toEqual(['线索 1','线索 2','线索 3','线索 4']);
  });

  it('uses circled labels to enforce clue type even without a section heading', () => {
    const [p] = planStructuredTxt('1. 模拟题？\n①第一条\n②第二条\n答案：甲');
    expect(p.expectedType).toBe(2);
    expect(p.local?.candidates[0].missingFields).toEqual(['线索 3','线索 4']);
  });

  it('plans only the ambiguous question for AI and retains its established type', () => {
    const source = '信息题\r\n1. 原题甲\r\n①甲\r\n②乙\r\n③丙\r\n④丁\r\n答案：甲\r\n\r\n2. 原题乙\r\n甲乙丙丁写在一行\r\n答案：乙\r\n\r\n3. 原题丙\r\n①一\r\n②二\r\n③三\r\n④四\r\n答案：丙';
    const parts=planStructuredTxt(source);
    expect(parts.map(p=>p.source).join('')).toBe(source);
    expect(parts.map(p=>[p.expectedType,Boolean(p.local)])).toEqual([[2,true],[2,false],[2,true]]);
    expect(parts[1].source.startsWith('2. 原题乙')).toBe(true);
    expect(parts[2].local?.candidates[0].sourceLines).toEqual([1,2,3,4,5,6]);
  });

  it('does not guess fill-in when unlabeled questions contain extra text', () => {
    const source = '1. 原题甲\n自由结构的多行材料\n答案：甲';
    const [only] = planStructuredTxt(source);
    expect(only).toEqual({source,expectedType:null,local:null});
    const duplicateAnswer = '1. 原题乙\n答案：乙\n答案：丙';
    expect(planStructuredTxt(duplicateAnswer)).toEqual([{source:duplicateAnswer,expectedType:null,local:null}]);
  });
});

describe('explicit mixed human-note formats', () => {
  it('locally handles semicolon options, ordinal answers, short-answer labels and clue aliases without correcting factual errors', () => {
    const source = [
      '1）光的折射现象？','(A) 筷子弯折；(B) 平面镜中的像；(C) 日食；(D) 小孔成像。','暂定答案：B','',
      '2. 抛两枚硬币恰有一枚正面？','选项 | 1/4 | 1/2 | 3/4 | 1/8','答案在第二项。','',
      '——下面是几个短答——','· 光速大约为每秒______米每秒。','答：3×10^8','',
      '【猜一个数学对象】','提示甲：莫比乌斯带可以用一张纸条制作。','再提示：表面可连续移动。','第三个提示：只有一个边界分量。','最后提示：将纸条旋转半周后粘合。','谜底 / 莫比乌斯带',''
    ].join('\n');
    const parts=planStructuredTxt(source);
    const qs=parts.flatMap(p=>p.local?.candidates??[]);
    expect(parts.map(p=>p.source).join('')).toBe(source);
    expect(parts.every(p=>p.local!==null)).toBe(true);
    expect(qs.map(q=>q.type)).toEqual([0,0,1,2]);
    expect(qs.map(q=>q.answer)).toEqual(['B','B','3×10^8','莫比乌斯带']);
    expect(qs[2].content).toContain('每秒______米每秒');
    expect(qs[3].info[0]).toContain('莫比乌斯带');
    expect(qs.every(q=>q.missingFields.length===0)).toBe(true);
  });
  it('preserves three marked clues and never invents the fourth', () => {
    const src='【猜器件】\n线索：(1) 透明；(2) 中间厚；(3) 会聚。\n底稿答案：凸透镜';
    const q=planStructuredTxt(src)[0].local?.candidates[0];
    expect(q?.type).toBe(2);
    expect(q?.info).toEqual(['透明','中间厚','会聚。','']);
    expect(q?.missingFields).toEqual(['线索 4']);
  });
  it('does not treat an ordinal answer as a fill-in answer', () => {
    const src='填空题\n1. 写出名称。\n答案在第二项。';
    expect(planStructuredTxt(src)[0].local).toBeNull();
  });
});

describe('mixed-format fail-closed behavior', () => {
  it('retains circled statements within a normal fill-in stem', () => {
    const text='1. ①甲 ②乙 ③丙 ④丁，描述中正确的是哪一项？\n答案：乙';
    const q=planStructuredTxt(text)[0].local?.candidates[0];
    expect(q?.type).toBe(1);
    expect(q?.content).toBe('①甲 ②乙 ③丙 ④丁，描述中正确的是哪一项？');
  });
  it('does not merge malformed inline options or clues with another slot', () => {
    const malformed=[
      '1. 题目？\n(A) 甲；(C) 丙；(D) 丁\n答案：A',
      '1. 题目？\n(A) 甲；(B) 乙；(C) 丙；(D) 丁；(E) 戊\n答案：A',
      '【猜器件】\n线索：(1) 透明；(2) 中厚；(3) 会聚；(5) 放大\n底稿答案：凸透镜',
      '【猜器件】\n再提示：会聚\n谜底 / 凸透镜',
      '1. 题目：①甲②乙③丙④丁⑤戊\n我标的正确项是 ①。'
    ];
    for (const raw of malformed) {
      const parts=planStructuredTxt(raw);
      expect(parts.map(p=>p.source).join('')).toBe(raw);
      expect(parts.every(p=>p.local===null)).toBe(true);
    }
  });
  it('does not carry a standalone riddle type into the next numbered item', () => {
    const text='【猜器件】\n线索：(1) 透明；(2) 中间厚；(3) 会聚\n谜底 / 凸透镜\n\n2. 填空题题干？\n答案：乙';
    const qs=planStructuredTxt(text).flatMap(p=>p.local?.candidates??[]);
    expect(qs.map(q=>q.type)).toEqual([2,1]);
    expect(qs[0].missingFields).toEqual(['线索 4']);
  });
  it('keeps unrecognized material instead of swallowing the entire part', () => {
    const text='1. 题目？\n(A) 甲；(B) 乙；(C) 丙；(D) 丁\n未识别原文，不能自动丢弃。\n暂定答案：B';
    const parts=planStructuredTxt(text);
    expect(parts.map(p=>p.source).join('')).toBe(text);
    expect(parts.every(p=>p.local===null)).toBe(true);
  });
});

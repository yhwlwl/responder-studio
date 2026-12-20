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

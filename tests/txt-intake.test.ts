import { describe, expect, it } from 'vitest';
import { batchUploadedQuizText, canSendQuizText, decodeQuizTxt } from '../src/shared/txt-intake.js';
import { parseLegacyTxt } from '../src/shared/legacy-txt.js';

const bytes = (...content: number[]): ArrayBuffer => Uint8Array.from(content).buffer;
describe('uploaded TXT intake', () => {
  it('reads UTF-8, UTF-16 with BOM and common Chinese legacy encoding', () => {
    expect(decodeQuizTxt(new TextEncoder().encode('题目\r\n答案：示例').buffer)).toBe('题目\r\n答案：示例');
    expect(decodeQuizTxt(bytes(0xff, 0xfe, 0x41, 0, 0x0d, 0, 0x0a, 0))).toBe('A\r\n');
    expect(decodeQuizTxt(bytes(0xd6, 0xd0, 0xce, 0xc4))).toBe('中文');
    expect(() => decodeQuizTxt(bytes(0x20))).toThrow();
    expect(() => decodeQuizTxt(bytes(0x50, 0x4b, 0x03, 0x04))).toThrow();
    expect(parseLegacyTxt('2 1\n一个题干\n答案正文\n').errors).toHaveLength(0);
  });
  it('splits 64 numbered questions into usable batches without dropping headers, blanks, or answers', () => {
    const groups = [33, 13, 18].map((n, group) =>
      ['选择题', '填空题', '线索题'][group] + '\r\n' + Array.from({length:n}, (_, i) =>
        `${i+1}、题干 ${group}-${i}？\r\n答案：答\r\n\r\n`).join(''));
    const source = groups.join('');
    const batches = batchUploadedQuizText(source);
    expect(batches).toHaveLength(8);
    expect(batches.join('')).toBe(source);
    expect(batches.every(s => canSendQuizText(s) && (s.match(/答案：/g)?.length ?? 0) === 8)).toBe(true);
  });
  it('does not split on numbered lines inside a question, or silently crop oversized text without a safe boundary', () => {
    const info = '1、信息题？\n1. 它叫什么？\n2. 线索乙\n答案：某地\n';
    expect(batchUploadedQuizText(info)).toEqual([info]);
    const huge = '题'.repeat(7_000);
    expect(batchUploadedQuizText(huge)).toEqual([huge]);
    expect(canSendQuizText(huge)).toBe(false);
  });
});

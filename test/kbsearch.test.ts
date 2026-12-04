import { describe, it, expect } from 'vitest';
import { ask, findQuote, locationText, MIN_COVERAGE, NOT_FOUND, queryPhrases, queryTerms, splitPassages, squash } from '../src/core/kbsearch';
import { saveEntry } from '../src/core/knowledge';
import { changeFile, demo, demoLibrary, seedDemo } from './kbhelpers';

describe('question → search terms', () => {
  it('Chinese questions become bigrams without question words and particles; Latin words and numbers stay whole', () => {
    expect(queryTerms('沙特客户的付款方式是什么')).toEqual(['沙特', '特客', '客户', '付款', '款方', '方式']);
    expect(queryTerms('订舱找谁？')).toEqual(['订舱']);
    expect(queryTerms('轮毂报关的 HS 编码是多少')).toEqual(['hs', '轮毂', '毂报', '报关', '编码']);
    expect(queryTerms('ＳＡＢＥＲ 证书 30% 定金 T/T')).toEqual(expect.arrayContaining(['saber', '30%', 't/t', '证书', '定金']));
    expect(queryTerms('为什么？')).toEqual(['为什么']); // only question words: fall back to what was typed
    expect(queryTerms('   ')).toEqual([]);
    expect(queryPhrases('沙特客户的付款方式是什么')).toEqual(['沙特客户', '付款方式']);
  });

  it('cuts text into passages with line numbers', () => {
    const p = splitPassages(['标题', '', '第一段' + '甲'.repeat(150), '第二段' + '乙'.repeat(150), '尾'].join('\n'));
    expect(p.map((x) => [x.lineFrom, x.lineTo])).toEqual([[1, 3], [4, 5]]);
    expect(locationText(p[0])).toBe('提取文字第 1–3 行');
    expect(locationText({ lineFrom: 7, lineTo: 7 })).toBe('提取文字第 7 行');
    const long = splitPassages('丙'.repeat(1000));
    expect(long.length).toBe(4);
    expect(long.every((x) => x.lineFrom === 1 && x.text.length <= 330)).toBe(true);
  });
});

describe('问答 without AI', () => {
  it('answers the demo questions: best knowledge entries first, then passages of file text with file and location', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const top = (q: string) => ask(lib.store, lib.content, q);
    const pay = top('沙特客户的付款方式是什么');
    expect(pay.found).toBe(true);
    expect(pay.entries[0].entry.question).toBe('沙特客户A 下单有哪些固定要求？');
    expect(pay.passages[0].fileName).toBe('客户档案_沙特客户A.md');
    expect(pay.passages[0].text).toContain('付款');
    expect(pay.passages[0].location).toMatch(/^提取文字第 \d+(–\d+)? 行$/);
    expect(pay.passages[0].filePath).toBe(lib.file('客户档案_沙特客户A.md').path);
    expect(top('装柜前要检查什么').entries[0].entry.question).toBe('装柜前后要检查和留底哪些东西？');
    expect(top('订舱找谁').entries[0].entry.question).toBe('订舱、报关、包装分别找谁？');
    expect(top('报价有效期多久').entries[0].entry.question).toBe('报价按什么价格条款，有效期多久？');
    // Not in any knowledge entry, only in a file: the passage is the answer.
    const hs = top('轮毂报关的 HS 编码是多少');
    expect(hs.found).toBe(true);
    expect(hs.passages[0].text).toContain('8708.70');
    // Every demo "hit" question finds something, every "miss" question finds nothing.
    for (const q of demo.questions.hit) expect(top(q).found, q).toBe(true);
    for (const q of demo.questions.miss) {
      const r = top(q);
      expect([q, r.found, r.entries.length, r.passages.length]).toEqual([q, false, 0, 0]);
    }
    expect(NOT_FOUND).toBe('资料里没有找到');
    expect(MIN_COVERAGE).toBeGreaterThan(0.3);
  });

  it('a passage carries the line numbers of the extracted text, and the quoted lines really are there', async () => {
    const lib = await demoLibrary();
    const r = ask(lib.store, lib.content, '熏蒸标识');
    expect(r.entries).toEqual([]);
    expect(r.passages.length).toBeGreaterThan(0);
    for (const p of r.passages) {
      const lines = lib.content.get(p.fileId)!.text.split('\n');
      expect(p.text.split('\n')[0]).toBe(lines[p.lineFrom - 1].trim());
      expect(p.text.split('\n').at(-1)).toBe(lines[p.lineTo - 1].trim());
    }
  });

  it('works with entries only (no text index), ignores drafts, and sees a changed file after re-extraction', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const only = ask(lib.store, null, '客户问保修多久');
    expect([only.found, only.entries[0].entry.question, only.passages.length]).toEqual([true, '客户问保修多久，怎么回？', 0]);
    expect(only.entries[0].excerpt.length).toBeGreaterThan(0);
    saveEntry(lib.store, { question: '员工食堂几点开饭？', answer: '十二点', status: 'draft', origin: 'ai' });
    expect(ask(lib.store, lib.content, '员工食堂几点开饭').found).toBe(false);
    saveEntry(lib.store, { question: '员工食堂几点开饭？', answer: '十二点' });
    expect(ask(lib.store, lib.content, '员工食堂几点开饭').entries).toHaveLength(1);
    expect(ask(lib.store, lib.content, '报价有效期改为几天').passages.some((p) => p.text.includes('改为 10 天'))).toBe(false);
    changeFile(lib, demo.staleDemo.file, demo.staleDemo.append);
    await lib.rescan();
    expect(ask(lib.store, lib.content, '报价有效期改为几天').passages.some((p) => p.text.includes('改为 10 天'))).toBe(true);
    expect(ask(lib.store, lib.content, '').found).toBe(false);
  });
});

describe('quotes', () => {
  it('finds a quote despite spacing / punctuation / width differences, and reports its line and exact text', () => {
    const text = '一、付款\n定金 30%，T/T；\n尾款见提单副本 7 天内付清。\n二、其它';
    expect(squash(' 定金30% ，Ｔ/Ｔ ')).toBe('定金30tt');
    expect(findQuote(text, '尾款见提单副本7天内付清')).toEqual({ line: 3, exact: '尾款见提单副本 7 天内付清' });
    expect(findQuote(text, '定金30%,T/T;尾款见提单副本')).toEqual({ line: 2, exact: '定金 30%，T/T； 尾款见提单副本' });
    expect(findQuote(text, '尾款见提单正本')).toBeNull();
    expect(findQuote(text, '付款')).toBeNull(); // too short to prove anything
    expect(findQuote(text, '')).toBeNull();
  });
});

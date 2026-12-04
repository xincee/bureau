import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AiError, aiReady, askMessages, buildContext, chat, DEFAULT_AI, extractedPoints, KeyStore, normalizeAiConfig, parseJsonReply, pickText, questionTerms, summaryMessages, validateAiConfig, type AiFile, type Crypt, type FetchLike } from '../src/core/ai';
import { answerContext, answerMessages, draftBatches, draftMessages, groundAnswer, MAX_BATCHES, parseDrafts, proposalToInput, runAnswer, runDraft, type DraftFile } from '../src/core/kbai';
import { ask } from '../src/core/kbsearch';
import { listEntries, saveEntry } from '../src/core/knowledge';
import { demo, demoLibrary, seedDemo } from './kbhelpers';
import { tmpDir } from './helpers';

interface Call { url: string; headers: Record<string, string>; body: any }

/** A stand-in for fetch: records every request, answers with what `reply` returns. */
function mockFetch(reply: (body: any) => { status?: number; json?: unknown; text?: string } | Error) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) }, body });
    const r = reply(body);
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    const text = r.text ?? JSON.stringify(r.json ?? {});
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) } as any;
  };
  return { calls, fetchImpl };
}
const completion = (content: string) => ({ json: { choices: [{ message: { role: 'assistant', content } }] } });

const docFile = (name: string, id: number): DraftFile => {
  const d = demo.docs.find((x) => x.path.endsWith(`/${name}`))!;
  return { id, name, path: `/lib/${d.path}`, text: d.text };
};

describe('AI settings', () => {
  it('is off by default and only ready with the switch on, a valid address and a model', () => {
    expect(DEFAULT_AI.enabled).toBe(false);
    expect(aiReady(DEFAULT_AI)).toBe(false);
    expect(aiReady(normalizeAiConfig(undefined))).toBe(false);
    const c = normalizeAiConfig({ enabled: true, baseUrl: ' http://127.0.0.1:11434/v1/ ', model: ' qwen2.5 ' });
    expect([c.baseUrl, c.model, c.budgetChars]).toEqual(['http://127.0.0.1:11434/v1', 'qwen2.5', 12000]);
    expect(aiReady(c)).toBe(true);
    expect(aiReady({ ...c, enabled: false })).toBe(false);
    expect(aiReady({ ...c, model: '' })).toBe(false);
    expect(aiReady({ ...c, baseUrl: '' })).toBe(false);
  });

  it('accepts https anywhere and plain http only on this computer / the local network', () => {
    const v = (baseUrl: string) => validateAiConfig({ ...DEFAULT_AI, baseUrl, model: 'm' });
    expect(v('https://api.example.com/v1')).toBeNull();
    expect(v('http://localhost:1234/v1')).toBeNull();
    expect(v('http://127.0.0.1:11434/v1')).toBeNull();
    expect(v('http://192.168.1.20:11434/v1')).toBeNull();
    expect(v('http://api.example.com/v1')).toContain('https');
    expect(v('ftp://x')).toBeTruthy();
    expect(v('not a url')).toBeTruthy();
    expect(validateAiConfig({ ...DEFAULT_AI, baseUrl: 'https://a.example/v1', model: '' })).toBeTruthy();
  });

  it('keeps the API key in its own encrypted file, never as plain text', () => {
    const dir = tmpDir('suku-key-');
    const file = path.join(dir, 'ai-key.bin');
    const crypt: Crypt = {
      available: () => true,
      encrypt: (s) => Buffer.from(Buffer.from(s, 'utf8').toString('base64').split('').reverse().join(''), 'utf8'),
      decrypt: (b) => Buffer.from(b.toString('utf8').split('').reverse().join(''), 'base64').toString('utf8'),
    };
    const ks = new KeyStore(file, crypt);
    expect([ks.has(), ks.get(), ks.canEncrypt()]).toEqual([false, null, true]);
    ks.set('  sk-secret-123456  ');
    expect([ks.has(), ks.get()]).toEqual([true, 'sk-secret-123456']);
    expect(fs.readFileSync(file).includes('sk-secret')).toBe(false);
    expect(new KeyStore(file, crypt).get()).toBe('sk-secret-123456');
    ks.clear();
    expect([ks.has(), fs.existsSync(file)]).toEqual([false, false]);
    // No OS encryption available → refuse to store rather than write the key in the clear.
    const none = new KeyStore(file, { ...crypt, available: () => false });
    expect(none.canEncrypt()).toBe(false);
    expect(() => none.set('sk-x')).toThrow();
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('chat (mocked HTTP)', () => {
  it('posts an OpenAI-style request; the key goes in the Authorization header only when there is one', async () => {
    const m = mockFetch(() => completion('好的'));
    const reply = await chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'local-model', key: 'sk-abc', messages: [{ role: 'user', content: '你好' }], fetchImpl: m.fetchImpl });
    expect(reply).toBe('好的');
    expect(m.calls[0].url).toBe('http://127.0.0.1:9/v1/chat/completions');
    expect(m.calls[0].headers.Authorization).toBe('Bearer sk-abc');
    expect(m.calls[0].body).toMatchObject({ model: 'local-model', stream: false, messages: [{ role: 'user', content: '你好' }] });
    await chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'local-model', messages: [{ role: 'user', content: 'x' }], fetchImpl: m.fetchImpl });
    expect('Authorization' in m.calls[1].headers).toBe(false);
  });

  it('turns failures into plain messages and never leaks the key', async () => {
    const run = (r: Parameters<typeof mockFetch>[0]) => chat({ baseUrl: 'https://api.example.com/v1', model: 'm', key: 'sk-topsecret-9999', messages: [{ role: 'user', content: 'x' }], fetchImpl: mockFetch(r).fetchImpl, timeoutMs: 2000 });
    const fail = async (r: Parameters<typeof mockFetch>[0]) => run(r).then(() => { throw new Error('should have failed'); }, (e) => e as AiError);
    const auth = await fail(() => ({ status: 401, text: '{"error":{"message":"Incorrect API key provided: sk-topsecret-9999"}}' }));
    expect([auth instanceof AiError, auth.code]).toEqual([true, 'auth']);
    expect(auth.message).not.toContain('sk-topsecret-9999');
    expect((await fail(() => ({ status: 429, text: 'slow down' }))).code).toBe('rate');
    expect((await fail(() => ({ status: 404, text: 'model not found' }))).code).toBe('notfound');
    expect((await fail(() => ({ status: 500, text: 'boom' }))).code).toBe('server');
    const net = await fail(() => new Error('connect ECONNREFUSED sk-topsecret-9999'));
    expect(net.code).toBe('network');
    expect(net.message).not.toContain('sk-topsecret-9999');
    expect((await fail(() => ({ json: { choices: [] } }))).code).toBe('bad');
    expect((await fail(() => ({ text: '<html>gateway</html>' }))).code).toBe('bad');
  });

  it('reads JSON out of a reply wrapped in a code fence or prose', () => {
    expect(parseJsonReply('```json\n{"条目":[]}\n```')).toEqual({ 条目: [] });
    expect(parseJsonReply('好的，结果如下：{"a":1} 以上。')).toEqual({ a: 1 });
    expect(() => parseJsonReply('没有 JSON')).toThrow('格式不对');
    expect(() => parseJsonReply('{"a": [1, 2')).toThrow('不完整');
  });
});

describe('AI 起草', () => {
  const files = [docFile('出口订单流程.md', 11), docFile('踩坑记录.txt', 12)];
  const types = ['流程', '踩过的坑'];
  const good = JSON.stringify({
    条目: [
      {
        问题: '出口订单的定金怎么收？', 类型: '流程',
        要点: [
          { 内容: '合同签完先收 30% 定金', 文件: 1, 原文: '收到 30% 定金后才能下生产单' },
          { 内容: '定金可以用信用证代替', 文件: 1, 原文: '定金可以用九十天信用证代替' }, // not in the file
          { 内容: '木托盘要有熏蒸标识', 文件: 2, 原文: '木托盘没有熏蒸标识' },
          { 内容: '没有文件号', 原文: '收到 30% 定金后才能下生产单' },
          { 内容: '文件号不存在', 文件: 9, 原文: '收到 30% 定金后才能下生产单' },
        ],
      },
      { 问题: '完全是编的', 类型: '流程', 要点: [{ 内容: '每单送一台车', 文件: 1, 原文: '每个订单赠送车辆一台' }] },
      { 问题: '', 类型: '流程', 要点: [{ 内容: 'x', 文件: 1, 原文: '收到 30% 定金后才能下生产单' }] },
      { 问题: '类型不认识的', 类型: '随便写的', 要点: [{ 内容: '木托盘要有熏蒸标识', 文件: 2, 原文: '木托盘没有熏蒸标识' }] },
    ],
  });

  it('demo files really contain the quotes used below', () => {
    expect(files[0].text).toContain('收到 30% 定金后才能下生产单');
    expect(files[1].text).toContain('木托盘没有熏蒸标识');
  });

  it('the request contains the file names and text, the type list and the "quote the original" rule — nothing else of the library', () => {
    const msgs = draftMessages(files, types);
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user']);
    expect(msgs[1].content).toContain('【文件1】出口订单流程.md');
    expect(msgs[1].content).toContain('【文件2】踩坑记录.txt');
    expect(msgs[1].content).toContain(files[1].text.trim().slice(0, 40));
    expect(msgs[1].content).toContain('流程、踩过的坑');
    expect(msgs[1].content).toContain('原样抄');
    expect(JSON.stringify(msgs)).not.toContain('/lib/'); // full paths are not sent
    const long: DraftFile = { id: 1, name: 'long.txt', path: '/x', text: '字'.repeat(9000) };
    expect(draftMessages([long], types)[1].content).toContain('（后面省略）');
    expect(draftMessages([long], types)[1].content.length).toBeLessThan(7000);
  });

  it('keeps only points whose quote is really in the named file; drops unsupported points and empty entries', () => {
    const r = parseDrafts(good, files, types);
    expect(r.proposals.map((p) => [p.question, p.type, p.claims.length])).toEqual([['出口订单的定金怎么收？', '流程', 2], ['类型不认识的', '', 1]]);
    expect([r.droppedClaims, r.droppedEntries]).toEqual([4, 2]);
    expect(r.proposals[0].claims.map((c) => [c.fileId, c.quote])).toEqual([[11, '收到 30% 定金后才能下生产单'], [12, '木托盘没有熏蒸标识']]);
    expect(r.proposals[0].claims[0].line).toBeGreaterThan(1);
    expect(() => parseDrafts('对不起，我无法处理。', files, types)).toThrow('格式不对');
    expect(parseDrafts('{"条目":"不是数组"}', files, types).proposals).toEqual([]);
  });

  it('a proposal becomes a draft entry: one line per point ending with its source number, sources with quote and location', () => {
    const [p] = parseDrafts(good, files, types).proposals;
    const input = proposalToInput(p);
    expect(input).toMatchObject({ question: '出口订单的定金怎么收？', type: '流程', owner: 'unset', status: 'draft', origin: 'ai' });
    expect(input.answer).toBe('- 合同签完先收 30% 定金 [1]\n- 木托盘要有熏蒸标识 [2]');
    expect(input.sources!.map((s) => [s.fileId, s.snippet])).toEqual([[11, '收到 30% 定金后才能下生产单'], [12, '木托盘没有熏蒸标识']]);
    expect(input.sources![0].location).toMatch(/^提取文字第 \d+ 行$/);
  });

  it('runs one request per batch through the mocked HTTP layer and never more than the cap', async () => {
    const m = mockFetch(() => completion(good));
    const chatFn = (messages: any) => chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', messages, fetchImpl: m.fetchImpl });
    const progress: string[] = [];
    const run = await runDraft(files, types, 12000, chatFn, (d, t) => progress.push(`${d}/${t}`));
    expect([run.requests, m.calls.length, run.filesSent, run.filesSkipped, run.proposals.length]).toEqual([1, 1, 2, 0, 2]);
    expect(progress).toEqual(['0/1', '1/1']);
    // Small budget → one request per file; files without text are not sent at all.
    expect(draftBatches([...files, { id: 13, name: '空.txt', path: '/x', text: '  ' }], 300).map((b) => b.map((f) => f.id))).toEqual([[11], [12]]);
    const many = Array.from({ length: MAX_BATCHES + 3 }, (_, i) => ({ id: 100 + i, name: `f${i}.txt`, path: '/x', text: '内容'.repeat(200) }));
    const m2 = mockFetch(() => completion('{"条目":[]}'));
    const run2 = await runDraft(many, types, 400, (messages) => chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', messages, fetchImpl: m2.fetchImpl }), undefined);
    expect([run2.requests, m2.calls.length, run2.filesSent, run2.filesSkipped]).toEqual([MAX_BATCHES, MAX_BATCHES, MAX_BATCHES, 3]);
    // One unusable reply does not lose the other batches; it is counted.
    let n = 0;
    const run3 = await runDraft(files, types, 300, async () => (n++ === 0 ? good : '抱歉，我做不到。'));
    expect([run3.requests, run3.badReplies, run3.proposals.length]).toEqual([2, 1, 1]);
    // A network / auth failure stops the run.
    await expect(runDraft(files, types, 300, async () => { throw new AiError('API Key 不对', 'auth'); })).rejects.toThrow('API Key 不对');
  });

  it('drafts stay out of the knowledge base until confirmed', async () => {
    const lib = await demoLibrary();
    const real = [lib.file('出口订单流程.md'), lib.file('踩坑记录.txt')].map((f) => ({ id: f.id, name: f.name, path: f.path, text: lib.content.get(f.id)!.text }));
    const run = await runDraft(real, types, 12000, async () => good);
    for (const p of run.proposals) saveEntry(lib.store, proposalToInput(p));
    expect(listEntries(lib.store)).toHaveLength(0);
    const drafts = listEntries(lib.store, { status: 'draft' });
    expect(drafts).toHaveLength(2);
    expect(drafts.every((d) => d.origin === 'ai' && d.sources.every((s) => s.state === 'ok' && s.snippet))).toBe(true);
  });
});

describe('AI 回答', () => {
  it('does not call the model when the search found nothing', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const m = mockFetch(() => completion('食堂十二点开饭。'));
    const chatFn = (messages: any) => chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', messages, fetchImpl: m.fetchImpl });
    for (const q of demo.questions.miss) {
      const a = await runAnswer(ask(lib.store, lib.content, q), 12000, chatFn);
      expect(a).toEqual({ found: false, text: '', cited: [], items: [], called: false, reason: 'no-match' });
    }
    expect(m.calls).toHaveLength(0);
  });

  it('sends only the numbered material that was found, and returns the answer with its citations', async () => {
    const lib = await demoLibrary();
    seedDemo(lib);
    const res = ask(lib.store, lib.content, '沙特客户的付款方式是什么');
    const items = answerContext(res, 12000);
    expect(items.map((i) => i.n)).toEqual(items.map((_, i) => i + 1));
    expect(items[0]).toMatchObject({ kind: 'entry', title: '沙特客户A 下单有哪些固定要求？' });
    expect(items[0].text).not.toMatch(/\[\d+\]/); // the entry's own source markers would clash with the numbering
    expect(items.some((i) => i.kind === 'passage' && i.location.startsWith('提取文字第'))).toBe(true);
    const m = mockFetch((body) => {
      const user = body.messages[1].content as string;
      expect(user).toContain('问题：沙特客户的付款方式是什么');
      expect(user).toContain('[1] 知识条目「沙特客户A 下单有哪些固定要求？」');
      expect(user).not.toContain('我的跟单备忘'); // nothing that the search did not return
      return completion('付款方式是 30% 定金，尾款见提单副本付清【1】。\n发货前要办 SABER 证书 [1, 2]，另见 [99]。');
    });
    const a = await runAnswer(res, 12000, (messages) => chat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', messages, fetchImpl: m.fetchImpl }));
    expect(m.calls).toHaveLength(1);
    expect([a.found, a.called, a.reason, a.cited]).toEqual([true, true, '', [1, 2]]);
    expect(a.text).toBe('付款方式是 30% 定金，尾款见提单副本付清[1]。\n发货前要办 SABER 证书 [1][2]，另见 。');
    expect(a.items[0].files[0].fileName).toBe('客户档案_沙特客户A.md');
    // The budget limits how much is sent.
    const small = answerContext(res, 100);
    expect(small.reduce((n, i) => n + i.text.length, 0)).toBeLessThanOrEqual(100);
    expect(answerMessages('q', small)[0].content).toContain('资料里没有找到');
  });

  it('an answer without a valid citation is not shown', () => {
    const items = [{ n: 1, kind: 'entry' as const, entryId: 1, fileId: null, title: 't', text: 'x', location: '', files: [] }];
    expect(groundAnswer('资料里没有找到', items)).toEqual({ text: '', cited: [], found: false, reason: 'model' });
    expect(groundAnswer('一般来说付款方式是信用证。', items)).toEqual({ text: '', cited: [], found: false, reason: 'uncited' });
    expect(groundAnswer('付款方式是信用证 [7]。', items)).toMatchObject({ found: false, reason: 'uncited' });
    expect(groundAnswer('付款方式是 T/T ［1］', items)).toEqual({ text: '付款方式是 T/T [1]', cited: [1], found: true, reason: '' });
  });
});

describe('AI project/context helpers', () => {
  it('picks relevant text chunks, shares context budget, builds project messages and verifies extractions', () => {
    expect(pickText('短文本', 100)).toEqual({ text: '短文本', truncated: false });
    const long = `${'开头：销售合同 甲方 沙特客户。'.padEnd(700, '。')}${'无关内容。'.repeat(700)}付款方式：30% 定金，70% 见提单副本。${'无关内容。'.repeat(700)}`;
    const picked = pickText(long, 1500, '付款方式是什么');
    expect(picked.truncated).toBe(true);
    expect(picked.text).toContain('开头：销售合同');
    expect(picked.text).toContain('付款方式：30% 定金');
    expect(questionTerms('付款 RY26-0835')).toEqual(expect.arrayContaining(['付款', 'ry26-0835']));

    const files: AiFile[] = [
      { id: 3, name: '报价单_v2.xlsx', category: '合同单据', fields: { 对方: 'ACME' }, tags: ['沙特'], text: '单价 128'.repeat(10) },
      { id: 9, name: '合同.docx', category: null, fields: {}, tags: [], text: 'x'.repeat(20000) },
    ];
    const ctx = buildContext(files, 4000);
    expect(ctx.text).toContain('[#3] 文件「报价单_v2.xlsx」');
    expect(ctx.parts.find((x) => x.fileId === 3)!.truncated).toBe(false);
    expect(ctx.parts.find((x) => x.fileId === 9)!.truncated).toBe(true);
    expect(askMessages(ctx.text, '付款方式', { name: '沙特A', note: '重点跟进' })[1].content).toContain('项目「沙特A」');
    expect(summaryMessages(ctx.text, { name: '沙特A', note: '笔记', canvas: '便签' })[1].content).toContain('画布上的便签');

    const text = '销售合同\n买方：ACME Trading LLC\n签订日期：2026年11月3日';
    const pts = extractedPoints({ 对方: 'ACME Trading LLC', 签约日期: '2026年11月3日', 付款方式: '信用证', 依据: { 签约日期: '签订日期：2026年11月3日' } }, text, '合同.docx');
    const by = Object.fromEntries(pts.map((p) => [p.key, p]));
    expect(by.对方.confidence).toBe('medium');
    expect(by.签约日期.value).toBe('2026-11-03');
    expect(by.付款方式.confidence).toBe('low');
  });
});

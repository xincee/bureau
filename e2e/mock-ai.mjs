// A tiny OpenAI-compatible chat-completions server on 127.0.0.1 for the E2E run. It never leaves this machine.
// Replies are built only from the request it receives, plus two deliberate fabrications in the drafting reply
// (a point and a whole entry with quotes that are in no file) so the run can show that they are thrown away.
import http from 'node:http';

function draftReply(user) {
  const files = new Map([...user.matchAll(/【文件(\d+)】([^\n]+)/g)].map((m) => [m[2].trim(), Number(m[1])]));
  const out = [];
  const supplier = files.get('供应商档案_铝棒.txt');
  if (supplier) {
    out.push({
      问题: '铝棒供应商的备料周期和结算方式是什么？', 类型: '客户和供应商档案',
      要点: [
        { 内容: '常规备料周期 7 天，旺季要提前 15 天下采购单', 文件: supplier, 原文: '常规备料周期 7 天，旺季要提前 15 天下采购单。' },
        { 内容: '结算方式是月结 30 天', 文件: supplier, 原文: '结算方式：月结 30 天。' },
        { 内容: '来料不良由供应商全额赔付', 文件: supplier, 原文: '来料不良由供应商全额赔付并承担运费' },
      ],
    });
  }
  const faq = files.get('常见问题_售后.md');
  if (faq) {
    out.push({
      问题: '客户收到货发现漆面有划痕，怎么处理？', 类型: '常见问答',
      要点: [{ 内容: '请客户在签收后 7 天内拍照反馈，核实后补发或在下一单里扣减', 文件: faq, 原文: '请客户在签收后7天内拍照反馈,核实后补发或在下一单里扣减' }],
    });
  }
  out.push({ 问题: '公司今年的销售目标是多少？', 类型: '流程', 要点: [{ 内容: '年度销售目标是 5000 万美元', 文件: 1, 原文: '公司年度销售目标为 5000 万美元' }] });
  const contacts = files.get('对接人名单.csv');
  if (contacts) {
    out.push({
      问题: '质检报告找谁要，什么时候出？', 类型: '谁对接什么',
      要点: [{ 内容: '找车间质检组（分机 8055），出货前一天出报告', 文件: contacts, 原文: '质检报告,车间质检组,本公司,分机 8055,出货前一天出报告' }],
    });
  }
  return `好的，整理如下：\n\`\`\`json\n${JSON.stringify({ 条目: out }, null, 1)}\n\`\`\``;
}

/** "Answer" = for the first two numbered items, the line that shares most with the question, quoted with its number. */
function answerReply(user) {
  const [material, question = ''] = user.split('\n\n问题：');
  const grams = new Set();
  for (let i = 0; i < question.length - 1; i++) grams.add(question.slice(i, i + 2));
  const items = material.replace(/^资料：\n/, '').split(/\n\n(?=\[\d+\] )/).map((block) => {
    const [head, ...lines] = block.split('\n');
    const n = Number(/^\[(\d+)\]/.exec(head)?.[1]);
    const scored = lines.map((l) => l.replace(/^[-*•]\s*/, '').trim()).filter((l) => l && !l.startsWith('#')).map((l) => ({ l, s: [...grams].filter((g) => l.includes(g)).length }));
    scored.sort((a, b) => b.s - a.s);
    return { n, line: scored[0]?.l ?? '' };
  }).filter((i) => i.n && i.line);
  if (!items.length) return '资料里没有找到';
  return items.slice(0, 2).map((i, k) => `- ${i.line.replace(/[。；;]+$/, '')}${k === 0 ? ` [${i.n}]` : `【${i.n}】`}`).join('\n');
}

function userText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p?.type === 'text' ? p.text : p?.type === 'image_url' ? '[image]' : '')).join('\n');
  return '';
}

function fileAiReply(user) {
  const m = /文件名：([^\n]+)/.exec(user);
  const name = m ? m[1].trim() : '未知文件';
  const hasImg = user.includes('[image]');
  if (/\.(png|jpg|jpeg|webp)$/i.test(name)) {
    return JSON.stringify({
      summary: `${hasImg ? '通过图片内容识别为' : '判断为'}锻造轮毂展示图片`,
      category: '品牌素材',
      owner: 'company',
      tags: ['轮毂', '产品图'],
      suggestedFolder: '品牌素材/轮毂展示图',
      suggestedName: '锻造轮毂产品展示图',
      confidence: 'high',
      reason: hasImg ? '结合图片画面与文件名判断' : '根据图片扩展名与路径判断',
    });
  }
  return JSON.stringify({
    summary: '沙特客户报价与出口认证资料文档',
    category: '合同单据',
    owner: 'company',
    tags: ['报价', '沙特客户'],
    suggestedFolder: '合同单据/客户报价',
    suggestedName: '沙特客户_出口报价单',
    confidence: 'high',
    reason: '文档正文包含报价与客户条款',
  });
}

export async function startMockAi() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen2.5vl:7b' }, { id: 'qwen2.5:7b' }] }));
      }
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch { /* recorded as empty */ }
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      const user = messages.filter((m) => m.role === 'user').map((m) => userText(m.content)).join('\n');
      const kind = user.includes('请只回复两个字')
        ? 'test'
        : system.includes('文件归档与内容识别助手')
          ? 'fileai'
          : system.includes('岗位知识条目')
            ? 'draft'
            : 'answer';
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? '', model: body.model, kind, user, system });
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
      const content =
        kind === 'test'
          ? '收到'
          : kind === 'fileai'
            ? fileAiReply(user)
            : kind === 'draft'
              ? draftReply(user)
              : answerReply(user);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { requests, port, baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise((resolve) => server.close(resolve)) };
}

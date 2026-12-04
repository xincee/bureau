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

function parseBoardIdBlocks(text) {
  return [...text.matchAll(/^ID=([^\r\n]+)\r?\n([^\r\n]+)/gm)].map((m) => ({
    id: m[1].trim(),
    head: m[2].trim(),
    derived: /^\[(?:关联分析卡|综合洞察卡)/.test(m[2].trim()),
  }));
}

function boardRelationReply(user) {
  if (user.includes('找商业机会')) {
    return JSON.stringify({
      relationType: '因果',
      conclusion: '铝锭原料涨价而沙特报价未同步更新，直接侵蚀当前订单毛利',
      points: [
        '铝锭近期采购价上浮 12%，直接推高锻造轮毂单件成本',
        '现有沙特客户报价单仍按旧原料基准测算，未触发调价联动',
      ],
      actionHint: '按最新铝锭基准重算梯度报价并附有效期条款',
    });
  }
  if (user.includes('复盘找原因') || user.includes('额外关注问题：')) {
    return JSON.stringify({
      relationType: '矛盾冲突',
      conclusion: '复盘确认原料调价与旧报价周期存在口径冲突，需重新锁定底价',
      points: [
        '报价表未同步铝锭涨价幅度',
        '客户排期要求按旧基准备料锁价',
      ],
      actionHint: '冻结旧报价单并由商务重发确认函',
    });
  }
  return JSON.stringify({
    relationType: '前置条件',
    conclusion: '关联发现：质检防潮要求与旺季备料周期互为前置条件，需提前并行核验',
    points: [
      '出货质检与防潮干燥剂配置需在装柜前完成确认',
      '提前锁定前置工序可避免港口滞期与客户投诉风险',
    ],
    actionHint: '将质检放行单列为排产与订舱的前置检查项',
  });
}

function boardSynthesisReply(user) {
  if (user.includes('[综合洞察卡') || user.includes('[关联分析卡')) {
    return JSON.stringify({
      pattern: '递归高阶洞察：打通「原料调价—SABER认证—质检交付」全链路风控闭环',
      points: [
        '上游关联分析揭示原料涨价会直接侵蚀旧报价毛利',
        '多卡综合证实 SABER 认证周期与旺季备料必须并行前置',
        '将文件证据与过往知识沉淀为可复制的接单检查表',
      ],
      blindspot: '暂缺高毛利急单的分级加急运费承担规则',
      newIdea: '沉淀为公司级中东客户标准接单 SOP 并升格入库',
    });
  }
  if (user.includes('【资料 4')) {
    return JSON.stringify({
      pattern: '综合更新：纳入补充卡片后，交付链条需同步锁定原料、认证与质检节点',
      points: [
        '旺季备料提前 15 天与 SABER 认证两周周期并行启动',
        '出厂质检与防潮包装需纳入交付前必查节点',
        '大单可配套 90 天远期信用证提升成交灵活性',
      ],
      blindspot: '旺季外协备用产能协议尚未签字确认',
      newIdea: '建立接单前「价格+认证+质检」三合一核验模板',
    });
  }
  return JSON.stringify({
    pattern: '沙特订单核心规律：交期排产、SABER 认证与付款条款必须三线联动',
    points: [
      '旺季铝棒备料周期需提前 15 天下单锁定',
      '沙特 SABER 认证必须在装柜前两周启动办理',
      '标准付款 30% 定金需在认证启动前到账确认',
    ],
    blindspot: '未明确客户临时改期导致的认证作废费用归属',
    newIdea: '形成中东出货前置核对清单并在报价单注明认证周期',
  });
}

function boardDiscoverReply(user) {
  const cards = parseBoardIdBlocks(user);
  const existingLine = /^已有连线：([^\r\n]*)/m.exec(user)?.[1] ?? '';
  const connected = new Set();
  for (const part of existingLine.split('；')) {
    const m = /^\s*(.+?)\s*->\s*(.+?)\s*\(([^)]+)\)\s*$/.exec(part);
    if (m) {
      connected.add(`${m[1]}::${m[2]}`);
      connected.add(`${m[2]}::${m[1]}`);
    }
  }
  const plain = cards.filter((c) => !c.derived);
  const pool = plain.length >= 2 ? plain : cards;
  let relPair = null;
  for (let i = pool.length - 1; i >= 0 && !relPair; i--) {
    for (let j = i - 1; j >= 0 && !relPair; j--) {
      if (!connected.has(`${pool[i].id}::${pool[j].id}`)) {
        relPair = [pool[j].id, pool[i].id];
      }
    }
  }
  if (!relPair && cards.length >= 2) {
    relPair = [cards[0].id, cards[cards.length - 1].id];
  }

  const relations = relPair
    ? [{ fromId: relPair[0], toId: relPair[1], relationType: '前置条件', reason: '两份资料在出货质检与备料排期上存在前置约束' }]
    : [];
  const synPool = plain.length >= 3 ? plain.slice(-3) : cards.slice(0, 3);
  const synthesis = synPool.length >= 3
    ? { sourceItemIds: synPool.map((c) => c.id), title: '包装质检与备料协同簇', reason: '串联交期、防潮质检与采购周期可提前化解履约风险' }
    : undefined;

  return JSON.stringify({ relations, ...(synthesis ? { synthesis } : {}) });
}

function boardHarvestReply(user) {
  const [cardsPart = '', kbPart = ''] = user.split('【知识库已有相关条目】');
  const cards = parseBoardIdBlocks(cardsPart);
  const plainIds = cards.filter((c) => !c.derived).map((c) => c.id);
  const allIds = cards.map((c) => c.id);
  const pickCard = (idx) => plainIds[idx] ?? plainIds[0] ?? allIds[idx] ?? allIds[0];

  const kbEntries = [...kbPart.matchAll(/\[KB#(\d+)\]\s*问题：([^\r\n]*)/g)].map((m) => ({
    id: Number(m[1]),
    question: m[2].replace(/（类型:[^）]*）\s*$/, '').trim(),
  }));

  const candidates = [];
  if (pickCard(0)) {
    candidates.push({
      action: 'create',
      question: '沙特出货前质检与防潮包装规范是什么？',
      answer: '出货前须完成出厂质检并加装防潮干燥剂，同步核对包装唛头与 SABER 清单。',
      type: '流程',
      sourceItemIds: [pickCard(0)],
    });
  }
  if (kbEntries.length >= 1 && (pickCard(1) || pickCard(0))) {
    const mergeTarget = kbEntries.find((e) => e.question.includes('付款') || e.question.includes('定金')) ?? kbEntries[0];
    candidates.push({
      action: 'merge',
      targetEntryId: mergeTarget.id,
      targetQuestion: mergeTarget.question,
      question: mergeTarget.question,
      answer: '补充条款：大额合作客户可申请 90 天远期 LC 信用证结算，须财务审批。',
      type: '客户和供应商档案',
      sourceItemIds: [pickCard(1) ?? pickCard(0)],
    });
    const conflictTarget = kbEntries.find((e) => e.id !== mergeTarget.id) ?? kbEntries[1] ?? mergeTarget;
    candidates.push({
      action: 'conflict',
      targetEntryId: conflictTarget.id,
      targetQuestion: conflictTarget.question,
      conflictNote: '现有知识写常规提前 7 天备料，看板最新要求旺季须提前 15 天下单锁定',
      question: conflictTarget.question,
      answer: '最新口径：常规备料 7 天，旺季铝棒备料及排产须提前 15 天下采购单。',
      type: '流程',
      sourceItemIds: [pickCard(2) ?? pickCard(0)],
    });
  }

  return JSON.stringify({ candidates });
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
            : system.includes('看板洞察助手')
              ? 'board-relation'
              : system.includes('多源资料综合洞察助手')
                ? 'board-synthesis'
                : system.includes('看板洞察发现助手')
                  ? 'board-discover'
                  : system.includes('看板知识沉淀助手')
                    ? 'board-harvest'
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
              : kind === 'board-relation'
                ? boardRelationReply(user)
                : kind === 'board-synthesis'
                  ? boardSynthesisReply(user)
                  : kind === 'board-discover'
                    ? boardDiscoverReply(user)
                    : kind === 'board-harvest'
                      ? boardHarvestReply(user)
                      : answerReply(user);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'mock', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { requests, port, baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise((resolve) => server.close(resolve)) };
}

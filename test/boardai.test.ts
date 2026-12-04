import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeMultiSynthesis,
  analyzePairRelation,
  applyBoardHarvest,
  buildBoardCardContext,
  computeSourceHash,
  discoverBoardConnections,
  harvestBoardKnowledge,
  isDerivedCardStale,
  promoteDerivedCardToKb,
} from '../src/core/boardai';
import { getEntry, listEntries, saveEntry } from '../src/core/knowledge';
import * as projects from '../src/core/projects';
import { changeFile, demoLibrary, seedDemo } from './kbhelpers';

const card = (id: string, type: projects.ItemType, p: Partial<projects.BoardItem> = {}): Partial<projects.BoardItem> => ({
  id,
  type,
  x: 0,
  y: 0,
  w: 220,
  h: 196,
  z: 1,
  ...p,
});

describe('boardai core engine', () => {
  it('matches standard FIPS SHA-256 and persists BoardItem.meta & BoardEdge.kind/meta across save/load', async () => {
    for (const sample of ['', 'hello world', '素库看板·关联分析卡·因果关系 2026']) {
      expect(projects.sha256Hex(sample)).toBe(crypto.createHash('sha256').update(sample, 'utf8').digest('hex'));
    }

    const lib = await demoLibrary();
    const pid = projects.createProject(lib.store, '元信息持久化').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('n1', 'note', { text: '上游笔记' }),
        card('n2', 'note', { text: '上游笔记2', x: 400 }),
        card('r1', 'note', {
          x: 200,
          text: '核心结论',
          meta: {
            derivedKind: 'relation',
            collapsed: true,
            locked: false,
            sourceItemIds: ['n1', 'n2'],
            sourceHash: 'abc123',
            relationType: '因果',
            perspective: '复盘找原因',
            points: ['依据1', '依据2'],
            actionHint: '核对合同',
            groupId: 'g1',
            updatedAt: 1700000000000,
          },
        }),
      ],
      edges: [
        {
          id: 'e1',
          from: 'n1',
          to: 'n2',
          label: '因果',
          arrow: 'end',
          kind: 'relation',
          meta: { groupId: 'g1', relationType: '因果', summary: '核心结论', cardId: 'r1', perspective: '复盘找原因' },
        },
      ],
    });

    const board = projects.getBoard(lib.store, pid);
    const r1 = board.items.find((i) => i.id === 'r1')!;
    expect(r1.meta).toMatchObject({
      derivedKind: 'relation',
      collapsed: true,
      locked: false,
      relationType: '因果',
      points: ['依据1', '依据2'],
      actionHint: '核对合同',
    });
    expect(board.edges[0]).toMatchObject({
      id: 'e1',
      kind: 'relation',
      meta: { groupId: 'g1', relationType: '因果', cardId: 'r1' },
    });

    const updated = projects.updateBoardItemMeta(lib.store, pid, 'r1', { collapsed: false, locked: true });
    expect(updated.meta?.collapsed).toBe(false);
    expect(updated.meta?.locked).toBe(true);
    expect(projects.getBoard(lib.store, pid).items.find((i) => i.id === 'r1')?.meta?.locked).toBe(true);
  });

  it('builds compact card context (~600 chars) for file, knowledge, note, text, and derived cards', async () => {
    const lib = await demoLibrary();
    const f = lib.file('报价规则_2026.txt');
    const longNote = '超长便签内容'.repeat(200);
    const entry = saveEntry(lib.store, {
      question: '沙特客户定金比例是多少？',
      answer: '标准 30% 定金，出货前付清 70% 尾款。'.repeat(20),
      type: '流程',
      sources: [{ fileId: f.id, snippet: '30% 定金', location: '第 1 行' }],
    });
    const pid = projects.createProject(lib.store, '上下文测试').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('f1', 'file', { fileId: f.id }),
        card('k1', 'knowledge', { kbId: entry.id, text: entry.question }),
        card('n1', 'note', { text: longNote }),
        card('t1', 'text', { text: '标题标签' }),
        card('s1', 'note', {
          text: '综合规律：沙特订单必须提前确认定金与认证',
          meta: {
            derivedKind: 'synthesis',
            perspective: '提炼成SOP',
            points: ['定金 30%', 'SABER 提前两周'],
            blindspot: '缺少海运保险条款',
            actionHint: '写入接单 SOP',
            sourceItemIds: ['f1', 'k1', 'n1'],
          },
        }),
      ],
      edges: [],
    });

    const board = projects.getBoard(lib.store, pid);
    for (const it of board.items) {
      const ctx = buildBoardCardContext(lib.store, lib.content, board, it, 600);
      expect(ctx.text.length).toBeLessThanOrEqual(600);
      expect(ctx.text.length).toBeGreaterThan(5);
    }
    const sCtx = buildBoardCardContext(lib.store, lib.content, board, board.items.find((i) => i.id === 's1')!);
    expect(sCtx.cardKind).toBe('synthesis');
    expect(sCtx.text).toContain('综合洞察卡');
    expect(sCtx.text).toContain('缺少海运保险条款');
  });

  it('detects stale derived cards when upstream note, file, KB entry, or card presence changes', async () => {
    const lib = await demoLibrary();
    const f = lib.file('报价规则_2026.txt');
    const entry = saveEntry(lib.store, {
      question: 'SABER 办理周期？',
      answer: '装柜前两周开始办理。',
      sources: [{ fileId: f.id, snippet: '', location: '' }],
    });
    const pid = projects.createProject(lib.store, '过期检测').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('f1', 'file', { fileId: f.id, x: 0, y: 0 }),
        card('k1', 'knowledge', { kbId: entry.id, text: entry.question, x: 300, y: 0 }),
        card('n1', 'note', { text: '客户要求加急出货', x: 600, y: 0 }),
      ],
      edges: [],
    });

    const syn = await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      ['f1', 'k1', 'n1'],
      {},
      async () => JSON.stringify({
        pattern: '加急出货与两周认证周期存在冲突风险',
        points: ['认证需两周', '客户催交期'],
        blindspot: '未写明违约责任',
        newIdea: '提前启动预审',
      }),
    );

    let board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(false);

    // 1. Upstream note edited -> stale
    projects.saveBoard(lib.store, pid, {
      items: board.items.map((i) => (i.id === 'n1' ? { ...i, text: '客户同意延后一周出货' } : i)),
      edges: board.edges,
    });
    board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(true);

    // Recompute resets hash -> fresh again
    await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      ['f1', 'k1', 'n1'],
      { existingCardId: syn.card.id },
      async () => JSON.stringify({ pattern: '交期冲突已缓解', points: ['延后一周'], blindspot: '', newIdea: '按新排期跟进' }),
    );
    board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(false);

    // 2. Upstream file modified & rescanned -> stale
    changeFile(lib, '报价规则_2026.txt', '\n2027 年起定金改为 40%。\n');
    await lib.rescan();
    board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(true);

    // Recompute -> fresh
    await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      ['f1', 'k1', 'n1'],
      { existingCardId: syn.card.id },
      async () => JSON.stringify({ pattern: '按40%定金更新', points: ['40%定金'], blindspot: '', newIdea: '更新报价单' }),
    );
    board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(false);

    // 3. Upstream KB entry updated -> stale
    saveEntry(lib.store, { ...getEntry(lib.store, entry.id)!, id: entry.id, answer: '装柜前三周开始办理。', sources: undefined, tags: undefined });
    board = projects.getBoard(lib.store, pid);
    expect(isDerivedCardStale(board, board.items.find((i) => i.id === syn.card.id)!)).toBe(true);

    // 4. Upstream card deleted -> stale
    const hBefore = computeSourceHash(board, ['f1', 'k1', 'n1']);
    projects.saveBoard(lib.store, pid, {
      items: board.items.filter((i) => i.id !== 'n1'),
      edges: board.edges,
    });
    board = projects.getBoard(lib.store, pid);
    expect(computeSourceHash(board, ['f1', 'k1', 'n1'])).not.toBe(hBefore);
  });

  it('creates pairwise relation edge + midpoint derived card and enforces lock protection unless force=true', async () => {
    const lib = await demoLibrary();
    const pid = projects.createProject(lib.store, '两两关联').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('a', 'note', { x: 0, y: 0, w: 200, h: 100, text: '原料铝锭涨价 12%' }),
        card('b', 'note', { x: 600, y: 200, w: 200, h: 100, text: '沙特报价单未同步调价' }),
      ],
      edges: [],
    });

    const res = await analyzePairRelation(
      lib.store,
      lib.content,
      pid,
      'a',
      'b',
      { perspective: '找商业机会', customPrompt: '是否会压缩毛利？' },
      async (msgs) => {
        expect(String(msgs[1].content)).toContain('找商业机会');
        expect(String(msgs[1].content)).toContain('是否会压缩毛利？');
        return JSON.stringify({
          relationType: '因果',
          conclusion: '原料涨价但报价未更新，将直接侵蚀本单毛利',
          points: ['铝锭成本上涨 12%', '现有报价仍按旧基准测算'],
          actionHint: '立即按最新原料价重算梯度报价',
        });
      },
    );

    expect(res.locked).toBe(false);
    expect(res.edge.kind).toBe('relation');
    expect(res.edge.label).toBe('因果');
    expect(res.edge.meta?.cardId).toBe(res.card.id);
    expect(res.card.meta?.derivedKind).toBe('relation');
    expect(res.card.meta?.points).toEqual(['铝锭成本上涨 12%', '现有报价仍按旧基准测算']);
    // Midpoint between (100,50) and (700,250) is (400, 150)
    const cardCx = res.card.x + res.card.w / 2;
    const cardCy = res.card.y + res.card.h / 2;
    expect(Math.abs(cardCx - 400)).toBeLessThanOrEqual(5);
    expect(Math.abs(cardCy - 150)).toBeLessThanOrEqual(5);

    // Lock protection
    projects.updateBoardItemMeta(lib.store, pid, res.card.id, { locked: true });
    const spyChat = vi.fn(async () => JSON.stringify({
      relationType: '矛盾冲突',
      conclusion: '不应该被覆盖',
      points: ['x'],
      actionHint: 'y',
    }));
    const skipped = await analyzePairRelation(lib.store, lib.content, pid, 'a', 'b', { edgeId: res.edge.id }, spyChat);
    expect(skipped.locked).toBe(true);
    expect(spyChat).not.toHaveBeenCalled();
    expect(projects.getBoard(lib.store, pid).items.find((i) => i.id === res.card.id)?.text).toBe('原料涨价但报价未更新，将直接侵蚀本单毛利');

    // Force overwrite updates locked card
    const forced = await analyzePairRelation(lib.store, lib.content, pid, 'a', 'b', { edgeId: res.edge.id, force: true }, spyChat);
    expect(forced.locked).toBe(false);
    expect(spyChat).toHaveBeenCalledTimes(1);
    expect(forced.card.id).toBe(res.card.id);
    expect(forced.card.text).toBe('不应该被覆盖');
    expect(forced.card.meta?.locked).toBe(true);
  });

  it('creates multi-node synthesis hub, supports appending, lock protection, and recursive linking', async () => {
    const lib = await demoLibrary();
    const pid = projects.createProject(lib.store, '多点综合与递归').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('c1', 'note', { x: 0, y: 0, text: '中东客户偏爱亮黑电镀工艺' }),
        card('c2', 'note', { x: 0, y: 220, text: '电镀良品率目前只有 82%' }),
        card('c3', 'note', { x: 0, y: 440, text: '竞品交货周期比我们慢 10 天' }),
        card('c4', 'note', { x: 300, y: 440, text: '新电镀外协厂良品率可达 95%' }),
        card('c5', 'note', { x: 600, y: 440, text: '公司现金流充裕可锁年度产能' }),
      ],
      edges: [],
    });

    // Requires >= 3 for plain cards
    await expect(analyzeMultiSynthesis(lib.store, lib.content, pid, ['c1', 'c2'], {}, async () => '{}')).rejects.toThrow('至少需要选择 3 张卡片');

    // 3 cards -> 1 synthesis card + 3 hub edges sharing groupId
    const s1 = await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      ['c1', 'c2', 'c3'],
      { perspective: '找商业机会' },
      async () => JSON.stringify({
        pattern: '交期优势明显，但电镀良率拖累利润与交付上限',
        points: ['客户集中在高溢价亮黑电镀', '自产良率仅82%', '交期领先竞品10天'],
        blindspot: '缺少备用外协良率数据',
        newIdea: '打通高良率电镀供给并主打快交期溢价',
      }),
    );
    expect(s1.card.meta?.derivedKind).toBe('synthesis');
    expect(s1.edges).toHaveLength(3);
    const gid = s1.card.meta?.groupId;
    expect(gid).toBeTruthy();
    expect(s1.edges.every((e) => e.kind === 'synthesis' && e.to === s1.card.id && e.meta?.groupId === gid)).toBe(true);

    // Append c4 onto existing synthesis card s1
    const s1Appended = await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      ['c4'],
      { existingCardId: s1.card.id },
      async () => JSON.stringify({
        pattern: '引入 95% 良率外协厂后，可把快交期优势转化为高毛利订单',
        points: ['外协良率95%补齐短板', '继续保持快10天交期'],
        blindspot: '需锁定外协产能排期',
        newIdea: '签季度试产协议',
      }),
    );
    expect(s1Appended.card.id).toBe(s1.card.id);
    expect(s1Appended.card.meta?.sourceItemIds).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(s1Appended.edges).toHaveLength(4);

    // Lock protection on synthesis card
    projects.updateBoardItemMeta(lib.store, pid, s1.card.id, { locked: true });
    const spySyn = vi.fn(async () => '{}');
    const lockedRes = await analyzeMultiSynthesis(lib.store, lib.content, pid, ['c1', 'c2', 'c3', 'c4'], { existingCardId: s1.card.id }, spySyn);
    expect(lockedRes.locked).toBe(true);
    expect(spySyn).not.toHaveBeenCalled();

    // Recursive linking: 2 cards allowed when at least 1 is a derived card!
    const s2 = await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      [s1.card.id, 'c5'],
      { perspective: '给以后自己生意复用' },
      async (msgs) => {
        const prompt = String(msgs[1].content);
        expect(prompt).toContain('综合洞察卡');
        expect(prompt).toContain('引入 95% 良率外协厂');
        return JSON.stringify({
          pattern: '用现金流锁住高良率外协产能，形成长期交付护城河',
          points: ['资金充裕+外协95%良率', '固化为中东高端线SOP'],
          blindspot: '需设置质量违约赔付条款',
          newIdea: '签约锁价锁产能并沉淀为标准合同模板',
        });
      },
    );
    expect(s2.card.id).not.toBe(s1.card.id);
    expect(s2.edges.map((e) => e.from).sort()).toEqual([s1.card.id, 'c5'].sort());
    expect(s2.edges.every((e) => e.kind === 'synthesis' && e.to === s2.card.id)).toBe(true);
  });

  it('harvests board knowledge across scopes (create/merge/conflict), preserves sources on merge, and marks kbId', async () => {
    const lib = await demoLibrary();
    const seeded = seedDemo(lib);
    const mergeTarget = seeded.find((e) => e.question.includes('定金')) ?? seeded[0];
    const conflictTarget = seeded.find((e) => e.id !== mergeTarget.id) ?? seeded[0];
    const mergeSrcCountBefore = mergeTarget.sources.length;

    const f1 = lib.file('客户档案_沙特客户A.md').id;
    const f2 = lib.file('踩坑记录.txt').id;
    const pid = projects.createProject(lib.store, '摘取整合').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('fr1', 'frame', { x: -20, y: -20, w: 600, h: 500, z: -1, text: '重点分组' }),
        card('f1', 'file', { fileId: f1, x: 0, y: 0 }),
        card('f2', 'file', { fileId: f2, x: 260, y: 0 }),
        card('n_new', 'note', { x: 0, y: 220, text: '进沙特要 SABER 认证\n「要在装柜前两周开始办」' }),
        card('n_merge', 'note', { x: 260, y: 220, text: '补充：大单可接受 90 天 LC 信用证' }),
        card('n_conf', 'note', { x: 700, y: 220, text: '最新口径：装柜流程改为先质检再订舱' }),
      ],
      edges: [{ id: 'e_nf', from: 'n_new', to: 'f1', label: '依据', arrow: 'end' }],
    });

    // Frame scope excludes n_conf (x=700 outside frame [-20..580])
    const frameRes = await harvestBoardKnowledge(
      lib.store,
      lib.content,
      pid,
      { kind: 'frame', frameId: 'fr1' },
      async (msgs) => {
        const prompt = String(msgs[1].content);
        expect(prompt).toContain('n_new');
        expect(prompt).not.toContain('n_conf');
        return JSON.stringify({
          candidates: [
            {
              action: 'create',
              question: '沙特出货前 SABER 认证时间要求',
              answer: '必须在装柜前两周开始办理 SABER 认证。',
              type: '流程',
              sourceItemIds: ['n_new'],
            },
            {
              action: 'merge',
              targetEntryId: mergeTarget.id,
              question: mergeTarget.question,
              answer: '补充：战略大客户可接受 90 天远期 LC 信用证。',
              type: mergeTarget.type,
              sourceItemIds: ['n_merge', 'f2'],
            },
          ],
        });
      },
    );

    expect(frameRes.candidates).toHaveLength(2);
    expect(frameRes.candidates[0].action).toBe('create');
    expect(frameRes.candidates[0].sources.some((s) => s.fileId === f1 && s.snippet.includes('装柜前两周'))).toBe(true);
    expect(frameRes.candidates[1]).toMatchObject({
      action: 'merge',
      targetEntryId: mergeTarget.id,
      targetQuestion: mergeTarget.question,
      targetAnswer: mergeTarget.answer,
    });

    const applied1 = applyBoardHarvest(lib.store, pid, frameRes.candidates);
    expect(applied1.created).toBe(1);
    expect(applied1.merged).toBe(1);
    expect(applied1.linkedItemIds.sort()).toEqual(['f2', 'n_merge', 'n_new']);

    // Merge preserved existing sources AND added f2
    const mergedEntry = getEntry(lib.store, mergeTarget.id)!;
    expect(mergedEntry.sources.length).toBeGreaterThanOrEqual(mergeSrcCountBefore + 1);
    expect(mergedEntry.answer).toContain(mergeTarget.answer.trim());
    expect(mergedEntry.answer).toContain('90 天远期 LC');

    // Selection scope on remaining unlinked card -> conflict resolutions (keep_old, replace, merge)
    const confRes = await harvestBoardKnowledge(
      lib.store,
      lib.content,
      pid,
      { kind: 'selection', itemIds: ['n_conf'] },
      async () => JSON.stringify({
        candidates: [
          {
            action: 'conflict',
            targetEntryId: conflictTarget.id,
            conflictNote: '原知识写先订舱再质检，新记录为先质检再订舱',
            question: conflictTarget.question,
            answer: '最新流程：先完成出厂质检，再向货代订舱。',
            type: conflictTarget.type,
            sourceItemIds: ['n_conf'],
          },
        ],
      }),
    );
    expect(confRes.candidates[0].action).toBe('conflict');

    // Test keep_old
    const oldBefore = getEntry(lib.store, conflictTarget.id)!;
    const keepRes = applyBoardHarvest(lib.store, pid, [{ ...confRes.candidates[0], resolution: 'keep_old', sourceItemIds: [] }]);
    expect(keepRes.keptOld).toBe(1);
    expect(getEntry(lib.store, conflictTarget.id)!.answer).toBe(oldBefore.answer);

    // Test replace & mark n_conf kbId
    const repRes = applyBoardHarvest(lib.store, pid, [{ ...confRes.candidates[0], resolution: 'replace' }]);
    expect(repRes.replaced).toBe(1);
    expect(getEntry(lib.store, conflictTarget.id)!.answer).toBe('最新流程：先完成出厂质检，再向货代订舱。');

    // Re-harvesting the board skips cards already marked with kbId (only f1 remains unlinked)
    const afterBoard = projects.getBoard(lib.store, pid);
    expect(afterBoard.items.find((i) => i.id === 'n_new')?.kbId).toBeTruthy();
    expect(afterBoard.items.find((i) => i.id === 'n_conf')?.kbId).toBe(conflictTarget.id);
    const secondRun = await harvestBoardKnowledge(
      lib.store,
      lib.content,
      pid,
      { kind: 'selection', itemIds: ['n_new', 'n_merge', 'n_conf'] },
      async () => {
        throw new Error('should not call chatFn when all selected cards are already linked');
      },
    );
    expect(secondRun.candidates).toEqual([]);
    expect(secondRun.skippedLinkedCount).toBe(3);
    expect(listEntries(lib.store).length).toBeGreaterThanOrEqual(seeded.length + 1);
  });

  it('promotes a recursive derived card to KB prefill carrying full upstream evidence chain', async () => {
    const lib = await demoLibrary();
    const f1 = lib.file('客户档案_沙特客户A.md').id;
    const f2 = lib.file('报价规则_2026.txt').id;
    const f3 = lib.file('踩坑记录.txt').id;
    const pid = projects.createProject(lib.store, '升格证据链').id;

    const kbEntry = saveEntry(lib.store, {
      question: '过往踩坑汇总',
      answer: '报关单据必须提前核对品名。',
      sources: [{ fileId: f3, snippet: '', location: '' }],
    });

    projects.saveBoard(lib.store, pid, {
      items: [
        card('f1', 'file', { fileId: f1 }),
        card('f2', 'file', { fileId: f2, x: 260 }),
        card('n1', 'note', { y: 240, text: '进沙特要 SABER 认证\n原文写的是「要在装柜前两周开始办」' }),
        card('k1', 'knowledge', { kbId: kbEntry.id, text: kbEntry.question, x: 260, y: 240 }),
      ],
      edges: [{ id: 'e_nf', from: 'n1', to: 'f1', label: '依据', arrow: 'end' }],
    });

    const rel = await analyzePairRelation(
      lib.store,
      lib.content,
      pid,
      'n1',
      'f2',
      {},
      async () => JSON.stringify({
        relationType: '前置条件',
        conclusion: 'SABER 认证与报价条款共同约束接单前提',
        points: ['SABER 需提前两周', '报价需按 2026 规则执行'],
        actionHint: '报价时同步告知认证周期',
      }),
    );

    const syn = await analyzeMultiSynthesis(
      lib.store,
      lib.content,
      pid,
      [rel.card.id, 'k1'],
      { perspective: '提炼成SOP' },
      async () => JSON.stringify({
        pattern: '沙特接单 SOP：认证、报价与报关单据三线并行',
        points: ['提前两周启动 SABER', '按 2026 报价规则确认定金', '同步核对报关品名'],
        blindspot: '未标注客户免责期',
        newIdea: '做成接单前检查清单',
      }),
    );

    const prefill = promoteDerivedCardToKb(lib.store, lib.content, pid, syn.card.id);
    expect(prefill.question).toContain('沙特接单 SOP');
    expect(prefill.answer).toContain('提前两周启动 SABER');
    expect(prefill.answer).toContain('做成接单前检查清单');
    expect(prefill.itemIds).toEqual([syn.card.id]);
    expect(prefill.existing).toEqual([]);
    // Must recursively carry ALL 3 underlying files: f1 (via n1->f1), f2 (via rel), f3 (via k1)!
    const srcIds = prefill.sources.map((s) => s.fileId).sort((a, b) => a - b);
    expect(srcIds).toEqual([f1, f2, f3].sort((a, b) => a - b));
    expect(prefill.sources.find((s) => s.fileId === f1)?.snippet).toBe('要在装柜前两周开始办');
  });

  it('discovers hidden pairwise relations and synthesis clusters while filtering duplicates and invalid IDs', async () => {
    const lib = await demoLibrary();
    const pid = projects.createProject(lib.store, '隐藏关联发现').id;
    projects.saveBoard(lib.store, pid, {
      items: [
        card('a', 'note', { text: '客户投诉轮毂包装箱受潮' }),
        card('b', 'note', { text: '海运集装箱湿度监测记录' }),
        card('c', 'note', { text: '仓库建议增加防潮干燥剂' }),
        card('d', 'note', { text: '干燥剂供应商新报价每箱 3 元' }),
      ],
      edges: [
        { id: 'e_existing', from: 'a', to: 'b', label: '因果', kind: 'relation', arrow: 'end' },
      ],
    });

    const suggestions = await discoverBoardConnections(
      lib.store,
      lib.content,
      pid,
      async () => JSON.stringify({
        relations: [
          { fromId: 'a', toId: 'b', relationType: '因果', reason: '已存在应被去重过滤' },
          { fromId: 'c', toId: 'd', relationType: '前置条件', reason: '增配干燥剂需先核算每箱 3 元成本' },
          { fromId: 'a', toId: 'nonexistent', relationType: '因果', reason: '无效ID应过滤' },
        ],
        synthesis: {
          sourceItemIds: ['a', 'b', 'c', 'd'],
          title: '受潮投诉与防潮成本闭环分析',
          reason: '四张卡片串起问题成因、监测依据与低成本解决方案',
        },
      }),
    );

    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]).toMatchObject({
      kind: 'relation',
      sourceItemIds: ['c', 'd'],
      relationType: '前置条件',
      suggested: true,
    });
    expect(suggestions[1]).toMatchObject({
      kind: 'synthesis',
      sourceItemIds: ['a', 'b', 'c', 'd'],
      title: '受潮投诉与防潮成本闭环分析',
      suggested: true,
    });
  });
});

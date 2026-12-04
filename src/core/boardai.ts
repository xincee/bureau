import { parseJsonReply, type ChatMessage } from './ai';
import { prefillFromText, snippetFor, titleFrom, type CardPrefill, type PrefillSource } from './kbcanvas';
import type { ChatFn } from './kbai';
import * as kb from './knowledge';
import { ask, queryTerms, type TextIndex } from './kbsearch';
import {
  BOARD_PERSPECTIVES,
  RELATION_TYPES,
  computeSourceHash,
  frameOf,
  getBoard,
  isDerivedCardStale,
  newItemId,
  saveBoard,
  upsertBoardEdge,
  upsertDerivedCard,
  upsertSynthesisHubEdges,
  type Board,
  type BoardEdge,
  type BoardEdgeMeta,
  type BoardItem,
  type BoardItemMeta,
  type BoardPerspective,
  type EdgeKind,
  type RelationType,
} from './projects';
import type { Store } from './store';

export {
  BOARD_PERSPECTIVES,
  RELATION_TYPES,
  computeSourceHash,
  isDerivedCardStale,
};
export type {
  BoardEdgeMeta,
  BoardItemMeta,
  BoardPerspective,
  EdgeKind,
  RelationType,
};

export interface BoardCardContext {
  itemId: string;
  cardKind: 'file' | 'knowledge' | 'note' | 'text' | 'relation' | 'synthesis';
  title: string;
  text: string;
  fileIds: number[];
  entryIds: number[];
}

export type HarvestScope =
  | { kind: 'board' }
  | { kind: 'frame'; frameId?: string; itemIds?: string[] }
  | { kind: 'selection'; itemIds: string[] };

export interface HarvestSourceRef {
  fileId: number;
  name: string;
  snippet: string;
  location: string;
}

export interface HarvestCandidate {
  id: string;
  action: 'create' | 'merge' | 'conflict';
  targetEntryId?: number;
  targetQuestion?: string;
  targetAnswer?: string;
  conflictNote?: string;
  question: string;
  answer: string;
  type: string;
  sources: HarvestSourceRef[];
  sourceItemIds: string[];
}

export interface HarvestAnalyzeResult {
  candidates: HarvestCandidate[];
  skippedLinkedCount: number;
  sourceItemCount: number;
}

export type ConflictResolution = 'replace' | 'merge' | 'keep_old';

export interface HarvestApplyItem {
  action: 'create' | 'merge' | 'conflict';
  resolution?: ConflictResolution;
  targetEntryId?: number;
  question: string;
  answer: string;
  type?: string;
  owner?: kb.KbOwner;
  sources: HarvestSourceRef[];
  sourceItemIds: string[];
}

export interface HarvestApplyResult {
  created: number;
  merged: number;
  replaced: number;
  keptOld: number;
  linkedItemIds: string[];
  entryIds: number[];
}

export interface RelationResult {
  relationType: RelationType;
  conclusion: string;
  points: string[];
  actionHint: string;
  perspective: string;
}

export interface AnalyzeRelationOpts {
  edgeId?: string;
  perspective?: string;
  customPrompt?: string;
  force?: boolean;
}

export interface RelationAnalyzeResponse {
  edge: BoardEdge;
  card: BoardItem;
  result: RelationResult;
  locked: boolean;
}

export interface SynthesisResult {
  pattern: string;
  points: string[];
  blindspot: string;
  newIdea: string;
  perspective: string;
  sourceItemIds: string[];
}

export interface AnalyzeSynthesisOpts {
  existingCardId?: string;
  perspective?: string;
  customPrompt?: string;
  force?: boolean;
}

export interface SynthesisAnalyzeResponse {
  card: BoardItem;
  edges: BoardEdge[];
  result: SynthesisResult;
  locked: boolean;
}

export interface DiscoverySuggestion {
  id: string;
  kind: 'relation' | 'synthesis';
  sourceItemIds: string[];
  relationType?: RelationType;
  perspective?: string;
  title: string;
  reason: string;
  suggested: true;
}

// ------------------------------------------------------------------------------------------------ helpers

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

function compactText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, Math.max(0, maxChars));
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function normalizePoints(raw: unknown, max = 4): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => str(x).replace(/^[-*•\d.、\s]+/, '').trim()).filter(Boolean).slice(0, max);
  }
  const s = str(raw);
  if (!s) return [];
  return s
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.、\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, max);
}

export function normalizeRelationType(raw: unknown): RelationType {
  const s = str(raw);
  const exact = RELATION_TYPES.find((r) => r === s);
  if (exact) return exact;
  if (/因果|导致|原因|引发/.test(s)) return '因果';
  if (/对比|差异|比较|优劣/.test(s)) return '对比差异';
  if (/矛盾|冲突|相反|对立/.test(s)) return '矛盾冲突';
  if (/前置|前提|依赖|先决/.test(s)) return '前置条件';
  if (/迁移|复用|借鉴|通用/.test(s)) return '可迁移复用';
  return '互补组合';
}

function sameIdSet(a: string[] | undefined, b: string[]): boolean {
  if (!a || a.length !== b.length) return false;
  const sa = new Set(a);
  return b.every((x) => sa.has(x));
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Build a compact (~600 chars) prompt-ready summary for any board card:
 * file, knowledge, note, text, AND derived relation/synthesis cards (enabling recursive linking).
 */
export function buildBoardCardContext(
  store: Store,
  content: TextIndex | null,
  board: Board,
  item: BoardItem,
  maxChars = 600,
): BoardCardContext {
  const derived = item.meta?.derivedKind;
  if (derived === 'relation' || derived === 'synthesis') {
    const m = item.meta!;
    const kindLabel = derived === 'relation' ? '关联分析卡' : '综合洞察卡';
    const title = titleFrom(item.text) || kindLabel;
    const lines = [
      `[${kindLabel}${m.relationType ? `·${m.relationType}` : ''}${m.perspective ? `·视角:${m.perspective}` : ''}]`,
      `核心结论：${item.text.trim()}`,
      m.points?.length ? `要点：${m.points.join('；')}` : '',
      m.blindspot ? `盲区：${m.blindspot}` : '',
      m.actionHint ? `建议：${m.actionHint}` : '',
      m.sourceItemIds?.length ? `来源卡片：${m.sourceItemIds.join(', ')}` : '',
    ].filter(Boolean);
    return {
      itemId: item.id,
      cardKind: derived,
      title,
      text: compactText(lines.join('\n'), maxChars),
      fileIds: [],
      entryIds: [],
    };
  }

  if (item.type === 'file') {
    const f = item.fileId !== null ? (board.files.find((x) => x.id === item.fileId) ?? store.getFile(item.fileId)) : undefined;
    const title = f?.name || item.fileName || '未知文件';
    const docText = item.fileId !== null ? (content?.get(item.fileId)?.text ?? '') : '';
    const meta = [
      f?.category ? `类别:${f.category}` : '',
      f?.tags.length ? `标签:${f.tags.join('、')}` : '',
      f?.note ? `备注:${f.note}` : '',
    ].filter(Boolean).join('；');
    const lines = [
      `[文件卡] ${title}`,
      meta,
      docText.trim() ? `正文摘要：${docText.trim().slice(0, Math.max(120, maxChars - 120))}` : (!f ? '（文件已不在索引中）' : '（暂无提取正文）'),
    ].filter(Boolean);
    return {
      itemId: item.id,
      cardKind: 'file',
      title,
      text: compactText(lines.join('\n'), maxChars),
      fileIds: item.fileId !== null ? [item.fileId] : [],
      entryIds: [],
    };
  }

  if (item.type === 'knowledge') {
    const entry = item.kbId !== null ? kb.getEntry(store, item.kbId) : null;
    const card = item.kbId !== null ? board.kb.find((k) => k.id === item.kbId) : undefined;
    const title = entry?.question || card?.question || item.text || '知识卡';
    const srcNames = entry?.sources.map((s) => s.fileName).filter(Boolean) ?? [];
    const lines = [
      `[知识卡${entry?.type ? `·${entry.type}` : card?.type ? `·${card.type}` : ''}] ${title}`,
      entry?.answer ? `回答：${entry.answer}` : card?.excerpt ? `摘要：${card.excerpt}` : '',
      srcNames.length ? `出处：${srcNames.join('、')}` : '',
    ].filter(Boolean);
    const fileIds = entry ? entry.sources.map((s) => s.fileId).filter((id): id is number => id !== null) : [];
    return {
      itemId: item.id,
      cardKind: 'knowledge',
      title,
      text: compactText(lines.join('\n'), maxChars),
      fileIds,
      entryIds: item.kbId !== null ? [item.kbId] : [],
    };
  }

  const cardKind = item.type === 'text' ? 'text' : 'note';
  const title = titleFrom(item.text) || (cardKind === 'text' ? '文字标签' : '便签');
  const lines = [
    `[${cardKind === 'text' ? '文字' : '便签'}]`,
    item.text.trim() || '（空内容）',
  ];
  return {
    itemId: item.id,
    cardKind,
    title,
    text: compactText(lines.join('\n'), maxChars),
    fileIds: [],
    entryIds: [],
  };
}

/**
 * Cycle-safe recursive collector over `sourceItemIds`, upstream derived cards, KB cards, and adjacent file cards.
 * Produces deduplicated indexed file sources with verified quotes from extracted text.
 */
function collectUpstreamEvidence(
  store: Store,
  content: TextIndex | null,
  board: Board,
  startIds: string[],
): { sources: PrefillSource[]; texts: string[] } {
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const liveFiles = new Map(board.files.map((f) => [f.id, f]));
  const filesByName = new Map(board.files.map((f) => [f.name, f]));
  const visited = new Set<string>();
  const queue = [...startIds];

  const fileOrder: { fileId: number; name: string }[] = [];
  const seenFiles = new Set<number>();
  const kbSnippets = new Map<number, { snippet: string; location: string }>();
  const texts: string[] = [];

  const pushFile = (fileId: number | null, fallbackName?: string) => {
    if (fileId === null) return;
    const f = liveFiles.get(fileId) ?? store.getFile(fileId);
    if (!f) return;
    if (!seenFiles.has(f.id)) {
      seenFiles.add(f.id);
      fileOrder.push({ fileId: f.id, name: f.name || fallbackName || '' });
    }
  };

  while (queue.length) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const it = byId.get(id);
    if (!it || it.type === 'frame') continue;

    if (it.type === 'file') {
      pushFile(it.fileId, it.fileName);
      if (it.text.trim()) texts.push(it.text.trim());
      continue;
    }

    if (it.type === 'knowledge') {
      if (it.kbId !== null) {
        const entry = kb.getEntry(store, it.kbId);
        if (entry) {
          texts.push(`${entry.question}\n${entry.answer}`);
          for (const s of entry.sources) {
            if (s.fileId !== null) {
              pushFile(s.fileId, s.fileName);
              if (s.snippet && !kbSnippets.has(s.fileId)) {
                kbSnippets.set(s.fileId, { snippet: s.snippet, location: s.location });
              }
            }
          }
        }
      } else if (it.text.trim()) {
        texts.push(it.text.trim());
      }
      continue;
    }

    // note / text / derived card
    const block = [
      it.text.trim(),
      ...(it.meta?.points ?? []),
      it.meta?.blindspot ?? '',
      it.meta?.actionHint ?? '',
    ].filter(Boolean).join('\n');
    if (block) texts.push(block);

    for (const m of it.text.matchAll(/\[#(\d+)\]/g)) pushFile(Number(m[1]));
    for (const m of it.text.matchAll(/（见 ([^）]+)）/g)) {
      const f = filesByName.get(String(m[1]).trim());
      if (f) pushFile(f.id, f.name);
    }

    if (it.meta?.derivedKind) {
      for (const sid of it.meta.sourceItemIds ?? []) {
        if (!visited.has(sid)) queue.push(sid);
      }
      for (const e of board.edges) {
        if (e.to === it.id && (e.kind === 'synthesis' || e.kind === 'relation') && !visited.has(e.from)) {
          queue.push(e.from);
        }
      }
    } else {
      // Plain note/text connected to file cards inherits those files as candidate sources.
      for (const e of board.edges) {
        const other = e.from === it.id ? byId.get(e.to) : e.to === it.id ? byId.get(e.from) : undefined;
        if (other?.type === 'file') pushFile(other.fileId, other.fileName);
      }
    }
  }

  const combined = texts.join('\n');
  const sources: PrefillSource[] = fileOrder.map((f) => {
    const fileText = content?.get(f.fileId)?.text ?? '';
    const hit = combined ? snippetFor(combined, fileText) : null;
    if (hit) {
      return { fileId: f.fileId, name: f.name, snippet: hit.snippet, location: `提取文字第 ${hit.line} 行` };
    }
    const prev = kbSnippets.get(f.fileId);
    return {
      fileId: f.fileId,
      name: f.name,
      snippet: prev?.snippet ?? '',
      location: prev?.location ?? '',
    };
  });

  return { sources, texts };
}

// ------------------------------------------------------------------------------------------------ 1. pairwise relation

export async function analyzePairRelation(
  store: Store,
  content: TextIndex | null,
  projectId: number,
  fromId: string,
  toId: string,
  opts: AnalyzeRelationOpts = {},
  chatFn: ChatFn,
): Promise<RelationAnalyzeResponse> {
  const board = getBoard(store, projectId);
  const fromItem = board.items.find((i) => i.id === fromId);
  const toItem = board.items.find((i) => i.id === toId);
  if (!fromItem || !toItem) throw new Error('找不到要分析关联的两张卡片');
  if (fromId === toId) throw new Error('不能把卡片连向自己');

  const existingEdge = opts.edgeId
    ? board.edges.find((e) => e.id === opts.edgeId)
    : board.edges.find(
        (e) => e.kind === 'relation' && ((e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId)),
      );
  const boundCard =
    (existingEdge?.meta?.cardId ? board.items.find((i) => i.id === existingEdge.meta!.cardId) : undefined) ??
    board.items.find((i) => i.meta?.derivedKind === 'relation' && sameIdSet(i.meta.sourceItemIds, [fromId, toId]));

  if (boundCard?.meta?.locked && !opts.force) {
    const lockedResult: RelationResult = {
      relationType: normalizeRelationType(boundCard.meta.relationType),
      conclusion: boundCard.text,
      points: boundCard.meta.points ?? [],
      actionHint: boundCard.meta.actionHint ?? '',
      perspective: boundCard.meta.perspective ?? '通用洞察',
    };
    const edge = existingEdge ?? upsertBoardEdge(store, projectId, {
      id: opts.edgeId,
      from: fromId,
      to: toId,
      kind: 'relation',
      label: lockedResult.relationType,
      meta: {
        relationType: lockedResult.relationType,
        summary: lockedResult.conclusion,
        cardId: boundCard.id,
        perspective: lockedResult.perspective,
      },
    });
    return { edge, card: boundCard, result: lockedResult, locked: true };
  }

  const perspective = opts.perspective?.trim() || '通用洞察';
  const customPrompt = opts.customPrompt?.trim() || '';
  const ctxA = buildBoardCardContext(store, content, board, fromItem, 600);
  const ctxB = buildBoardCardContext(store, content, board, toItem, 600);

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: '你是「素库」看板洞察助手，擅长分析两份工作资料或想法之间的逻辑关系。只根据给定卡片信息分析，不要编造不存在的事实。只输出单个合法 JSON 对象，不要 markdown 代码块或多余文字。',
    },
    {
      role: 'user',
      content: [
        `分析视角：${perspective}`,
        customPrompt ? `额外关注问题：${customPrompt}` : '',
        `可选关系类型（必须从中选一个）：${RELATION_TYPES.join(' | ')}`,
        '请严格按如下 JSON 输出：',
        '{"relationType":"","conclusion":"一句话核心结论（不超过60字）","points":["依据要点1","依据要点2"],"actionHint":"下一步可执行的建议动作（不超过40字）"}',
        '',
        `【卡片 A (${fromItem.id})】\n${ctxA.text}`,
        '',
        `【卡片 B (${toItem.id})】\n${ctxB.text}`,
      ].filter(Boolean).join('\n'),
    },
  ];

  const reply = await chatFn(messages);
  const parsed = parseJsonReply(reply);
  const relationType = normalizeRelationType(parsed?.relationType ?? parsed?.关系类型);
  const points = normalizePoints(parsed?.points ?? parsed?.要点, 4);
  const conclusion = str(parsed?.conclusion ?? parsed?.结论 ?? parsed?.summary).slice(0, 200)
    || points[0]
    || `${ctxA.title} 与 ${ctxB.title} 存在${relationType}关系`;
  const actionHint = str(parsed?.actionHint ?? parsed?.建议动作 ?? parsed?.hint).slice(0, 160);

  const cardW = boundCard?.w ?? 280;
  const cardH = boundCard?.h ?? 196;
  const midCx = Math.round((fromItem.x + fromItem.w / 2 + toItem.x + toItem.w / 2) / 2);
  const midCy = Math.round((fromItem.y + fromItem.h / 2 + toItem.y + toItem.h / 2) / 2);
  const cardX = boundCard ? boundCard.x : Math.round(midCx - cardW / 2);
  const cardY = boundCard ? boundCard.y : Math.round(midCy - cardH / 2);

  const sourceIds = [fromId, toId];
  const sourceHash = computeSourceHash(board, sourceIds);
  const groupId = boundCard?.meta?.groupId ?? existingEdge?.meta?.groupId ?? newItemId('rel');
  const meta: BoardItemMeta = {
    derivedKind: 'relation',
    collapsed: boundCard?.meta?.collapsed ?? false,
    locked: boundCard?.meta?.locked ?? false,
    sourceItemIds: sourceIds,
    sourceHash,
    relationType,
    perspective,
    points,
    actionHint: actionHint || undefined,
    groupId,
    updatedAt: Date.now(),
  };

  const card = upsertDerivedCard(store, projectId, {
    id: boundCard?.id,
    type: 'note',
    x: cardX,
    y: cardY,
    w: cardW,
    h: cardH,
    color: 'ai',
    text: conclusion,
    meta,
  });

  const edge = upsertBoardEdge(store, projectId, {
    id: existingEdge?.id ?? opts.edgeId,
    from: fromId,
    to: toId,
    kind: 'relation',
    arrow: existingEdge?.arrow ?? 'end',
    label: relationType,
    color: existingEdge?.color ?? '',
    meta: {
      groupId,
      relationType,
      summary: conclusion,
      cardId: card.id,
      perspective,
      suggested: false,
    },
  });

  return {
    edge,
    card,
    result: { relationType, conclusion, points, actionHint, perspective },
    locked: false,
  };
}

// ------------------------------------------------------------------------------------------------ 2. multi-node synthesis

export async function analyzeMultiSynthesis(
  store: Store,
  content: TextIndex | null,
  projectId: number,
  sourceItemIds: string[],
  opts: AnalyzeSynthesisOpts = {},
  chatFn: ChatFn,
): Promise<SynthesisAnalyzeResponse> {
  const board = getBoard(store, projectId);
  const existingCard = opts.existingCardId ? board.items.find((i) => i.id === opts.existingCardId) : undefined;
  const byId = new Map(board.items.map((i) => [i.id, i]));

  const rawIds = [...new Set(sourceItemIds)].filter((id) => id !== existingCard?.id);
  const mergedIds = existingCard && rawIds.length === 1 && existingCard.meta?.sourceItemIds?.length
    ? [...new Set([...existingCard.meta.sourceItemIds, ...rawIds])].filter((id) => id !== existingCard.id)
    : rawIds;

  const sourceItems = mergedIds
    .map((id) => byId.get(id))
    .filter((i): i is BoardItem => !!i && i.type !== 'frame');

  const isAppending = !!existingCard;
  const isRecursive = sourceItems.some((i) => !!i.meta?.derivedKind);
  const minCount = isAppending || isRecursive ? 2 : 3;
  if (sourceItems.length < minCount) {
    throw new Error(
      isAppending || isRecursive
        ? '综合洞察至少需要 2 张有效卡片'
        : '多点综合至少需要选择 3 张卡片（包含分析卡或追加到已有综合卡时至少 2 张）',
    );
  }

  const finalSourceIds = sourceItems.map((i) => i.id);

  if (existingCard?.meta?.locked && !opts.force) {
    const lockedResult: SynthesisResult = {
      pattern: existingCard.text,
      points: existingCard.meta.points ?? [],
      blindspot: existingCard.meta.blindspot ?? '',
      newIdea: existingCard.meta.actionHint ?? '',
      perspective: existingCard.meta.perspective ?? '通用洞察',
      sourceItemIds: existingCard.meta.sourceItemIds ?? finalSourceIds,
    };
    const edges = board.edges.filter((e) => e.kind === 'synthesis' && e.to === existingCard.id);
    return { card: existingCard, edges, result: lockedResult, locked: true };
  }

  const perspective = opts.perspective?.trim() || '通用洞察';
  const customPrompt = opts.customPrompt?.trim() || '';
  const perCardBudget = Math.max(220, Math.min(600, Math.floor(4200 / sourceItems.length)));
  const contexts = sourceItems.map((it) => buildBoardCardContext(store, content, board, it, perCardBudget));

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: '你是「素库」多源资料综合洞察助手，擅长从多张文件卡、便签卡、知识卡及已有分析卡中提炼共性规律、发现信息盲区并提出可落地的延伸想法。只依据给定卡片输出单个合法 JSON 对象，不要 markdown 代码块。',
    },
    {
      role: 'user',
      content: [
        `分析视角：${perspective}`,
        customPrompt ? `额外聚焦问题：${customPrompt}` : '',
        '请严格按如下 JSON 输出：',
        '{"pattern":"跨卡片提炼的核心规律或总结论（不超过80字）","points":["支撑要点1","支撑要点2","支撑要点3"],"blindspot":"当前资料里缺少的环节或潜在盲区风险（不超过60字）","newIdea":"可落地的新机会、SOP动作或下一步建议（不超过60字）"}',
        '',
        contexts.map((c, idx) => `【资料 ${idx + 1} (${c.itemId})】\n${c.text}`).join('\n\n'),
      ].filter(Boolean).join('\n'),
    },
  ];

  const reply = await chatFn(messages);
  const parsed = parseJsonReply(reply);
  const points = normalizePoints(parsed?.points ?? parsed?.要点, 5);
  const pattern = str(parsed?.pattern ?? parsed?.核心规律 ?? parsed?.conclusion).slice(0, 240)
    || points[0]
    || `综合 ${sourceItems.length} 张资料的核心洞察`;
  const blindspot = str(parsed?.blindspot ?? parsed?.盲区 ?? parsed?.risk).slice(0, 200);
  const newIdea = str(parsed?.newIdea ?? parsed?.新方案 ?? parsed?.actionHint).slice(0, 200);

  const cardW = existingCard?.w ?? 320;
  const cardH = existingCard?.h ?? 240;
  const rightEdge = Math.max(...sourceItems.map((i) => i.x + i.w));
  const avgCy = Math.round(sourceItems.reduce((s, i) => s + i.y + i.h / 2, 0) / sourceItems.length);
  const cardX = existingCard ? existingCard.x : Math.round(rightEdge + 80);
  const cardY = existingCard ? existingCard.y : Math.round(avgCy - cardH / 2);

  const groupId = existingCard?.meta?.groupId ?? newItemId('syn');
  const sourceHash = computeSourceHash(board, finalSourceIds);
  const meta: BoardItemMeta = {
    derivedKind: 'synthesis',
    collapsed: existingCard?.meta?.collapsed ?? false,
    locked: existingCard?.meta?.locked ?? false,
    sourceItemIds: finalSourceIds,
    sourceHash,
    perspective,
    points,
    blindspot: blindspot || undefined,
    actionHint: newIdea || undefined,
    groupId,
    updatedAt: Date.now(),
  };

  const card = upsertDerivedCard(store, projectId, {
    id: existingCard?.id,
    type: 'note',
    x: cardX,
    y: cardY,
    w: cardW,
    h: cardH,
    color: 'ai',
    text: pattern,
    meta,
  });

  const edges = upsertSynthesisHubEdges(store, projectId, {
    hubId: card.id,
    sourceItemIds: finalSourceIds,
    groupId,
    perspective,
    summary: pattern,
  });

  return {
    card,
    edges,
    result: { pattern, points, blindspot, newIdea, perspective, sourceItemIds: finalSourceIds },
    locked: false,
  };
}

// ------------------------------------------------------------------------------------------------ 3. hidden connection discovery

export async function discoverBoardConnections(
  store: Store,
  content: TextIndex | null,
  projectId: number,
  chatFn: ChatFn,
): Promise<DiscoverySuggestion[]> {
  const board = getBoard(store, projectId);
  const cards = board.items.filter((i) => i.type !== 'frame').slice(0, 24);
  if (cards.length < 2) return [];

  const validIds = new Set(cards.map((c) => c.id));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const existingRelPairs = new Set(
    board.edges
      .filter((e) => e.kind === 'relation')
      .map((e) => pairKey(e.from, e.to)),
  );
  for (const it of board.items) {
    if (it.meta?.derivedKind === 'relation' && it.meta.sourceItemIds?.length === 2) {
      existingRelPairs.add(pairKey(it.meta.sourceItemIds[0], it.meta.sourceItemIds[1]));
    }
  }
  const existingSynthSets = board.items
    .filter((i) => i.meta?.derivedKind === 'synthesis' && i.meta.sourceItemIds?.length)
    .map((i) => i.meta!.sourceItemIds!);

  const perCard = Math.max(180, Math.min(360, Math.floor(3600 / cards.length)));
  const contexts = cards.map((c) => buildBoardCardContext(store, content, board, c, perCard));
  const existingEdgeText = board.edges.length
    ? board.edges.map((e) => `${e.from} -> ${e.to} (${e.kind ?? 'normal'})`).slice(0, 20).join('；')
    : '暂无连线';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: '你是「素库」看板洞察发现助手，负责在画布现有卡片中发现尚未连线的高价值隐藏关联，以及值得综合在一起的多点主题簇。只使用给定卡片 ID，只输出单个合法 JSON 对象。',
    },
    {
      role: 'user',
      content: [
        `请提出 1~3 组高价值的两两关联建议（避免重复已有 relation 连线）和至多 1 组 3 张及以上的多点综合簇（若卡片不足 3 张可省略 synthesis）。`,
        `可选关系类型：${RELATION_TYPES.join(' | ')}`,
        `已有连线：${existingEdgeText}`,
        '请按如下 JSON 输出：',
        '{"relations":[{"fromId":"卡片ID","toId":"卡片ID","relationType":"","reason":"一句话说明为什么值得关联"}],"synthesis":{"sourceItemIds":["ID1","ID2","ID3"],"title":"综合主题","reason":"一句话说明合起来能发现什么"}}',
        '',
        contexts.map((c) => `ID=${c.itemId}\n${c.text}`).join('\n\n'),
      ].join('\n'),
    },
  ];

  const reply = await chatFn(messages);
  const parsed = parseJsonReply(reply);
  const out: DiscoverySuggestion[] = [];
  const seenPairs = new Set<string>(existingRelPairs);

  const relList: any[] = Array.isArray(parsed?.relations) ? parsed.relations : [];
  for (const raw of relList) {
    const fromId = str(raw?.fromId ?? raw?.from);
    const toId = str(raw?.toId ?? raw?.to);
    if (!validIds.has(fromId) || !validIds.has(toId) || fromId === toId) continue;
    const pk = pairKey(fromId, toId);
    if (seenPairs.has(pk)) continue;
    seenPairs.add(pk);
    const relationType = normalizeRelationType(raw?.relationType ?? raw?.type);
    const reason = str(raw?.reason ?? raw?.summary).slice(0, 180) || '两张卡片存在潜在业务或逻辑关联';
    const titleA = contexts.find((c) => c.itemId === fromId)?.title ?? fromId;
    const titleB = contexts.find((c) => c.itemId === toId)?.title ?? toId;
    out.push({
      id: newItemId('dr'),
      kind: 'relation',
      sourceItemIds: [fromId, toId],
      relationType,
      perspective: '通用洞察',
      title: `${titleA} ↔ ${titleB}`,
      reason,
      suggested: true,
    });
    if (out.length >= 3) break;
  }

  const syn = parsed?.synthesis ?? (Array.isArray(parsed?.clusters) ? parsed.clusters[0] : null);
  if (syn && typeof syn === 'object') {
    const rawIds: any[] = Array.isArray(syn.sourceItemIds) ? syn.sourceItemIds : [];
    const srcIds = [...new Set(rawIds.map((x) => str(x)).filter((id) => validIds.has(id)))];
    const hasDerived = srcIds.some((id) => !!byId.get(id)?.meta?.derivedKind);
    const min = hasDerived ? 2 : 3;
    if (srcIds.length >= min && !existingSynthSets.some((s) => sameIdSet(s, srcIds))) {
      out.push({
        id: newItemId('ds'),
        kind: 'synthesis',
        sourceItemIds: srcIds,
        perspective: '通用洞察',
        title: str(syn.title).slice(0, 80) || `综合 ${srcIds.length} 张关联卡片`,
        reason: str(syn.reason ?? syn.summary).slice(0, 200) || '多张资料共同指向可提炼的规律或行动建议',
        suggested: true,
      });
    }
  }

  return out;
}

// ------------------------------------------------------------------------------------------------ 4. board -> KB harvest & apply

function selectHarvestItems(board: Board, scope: HarvestScope): { eligible: BoardItem[]; skippedLinkedCount: number } {
  const frames = board.items.filter((i) => i.type === 'frame');
  let scoped: BoardItem[];
  if (scope.kind === 'board') {
    scoped = board.items.filter((i) => i.type !== 'frame');
  } else if (scope.kind === 'frame') {
    if (scope.frameId) {
      scoped = board.items.filter((i) => i.type !== 'frame' && frameOf(i, frames)?.id === scope.frameId);
    } else if (scope.itemIds?.length) {
      const want = new Set(scope.itemIds);
      scoped = board.items.filter((i) => i.type !== 'frame' && want.has(i.id));
    } else {
      throw new Error('请先选择一个分组框');
    }
  } else {
    const want = new Set(scope.itemIds ?? []);
    if (!want.size) throw new Error('请先选择要摘取的卡片');
    scoped = board.items.filter((i) => i.type !== 'frame' && want.has(i.id));
  }

  const eligible: BoardItem[] = [];
  let skippedLinkedCount = 0;
  for (const it of scoped) {
    if (it.type === 'knowledge') continue;
    if (it.kbId !== null) {
      skippedLinkedCount++;
      continue;
    }
    eligible.push(it);
  }
  return { eligible, skippedLinkedCount };
}

function findRelevantKbEntries(store: Store, content: TextIndex | null, combinedText: string): kb.KbEntry[] {
  const active = kb.listEntries(store, { status: 'active' });
  if (active.length <= 12) return active;

  const byId = new Map(active.map((e) => [e.id, e]));
  const picked = new Map<number, kb.KbEntry>();
  const searchRes = ask(store, content, combinedText.slice(0, 300), { maxEntries: 8 });
  for (const h of searchRes.entries) {
    if (byId.has(h.entry.id)) picked.set(h.entry.id, h.entry);
  }
  const terms = queryTerms(combinedText.slice(0, 500));
  if (terms.length) {
    const scored = active
      .map((e) => {
        const hay = `${e.question}\n${e.answer}\n${e.type}`.toLowerCase();
        const score = terms.reduce((s, t) => s + (e.question.toLowerCase().includes(t) ? 3 : hay.includes(t) ? 1 : 0), 0);
        return { e, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    for (const s of scored) {
      if (picked.size >= 12) break;
      picked.set(s.e.id, s.e);
    }
  }
  if (!picked.size) {
    for (const e of active.slice(0, 12)) picked.set(e.id, e);
  }
  return [...picked.values()];
}

export async function harvestBoardKnowledge(
  store: Store,
  content: TextIndex | null,
  projectId: number,
  scope: HarvestScope,
  chatFn: ChatFn,
): Promise<HarvestAnalyzeResult> {
  const board = getBoard(store, projectId);
  const { eligible, skippedLinkedCount } = selectHarvestItems(board, scope);
  if (!eligible.length) {
    return { candidates: [], skippedLinkedCount, sourceItemCount: 0 };
  }

  const perCard = Math.max(220, Math.min(500, Math.floor(4000 / eligible.length)));
  const cardCtxs = eligible.map((it) => buildBoardCardContext(store, content, board, it, perCard));
  const combinedText = cardCtxs.map((c) => `${c.title}\n${c.text}`).join('\n');
  const existingKb = findRelevantKbEntries(store, content, combinedText);
  const types = kb.kbTypes(store);

  const kbBlock = existingKb.length
    ? existingKb.map((e) => `[KB#${e.id}] 问题：${e.question}（类型:${e.type || '未分类型'}）\n现有回答：${compactText(e.answer, 220)}`).join('\n\n')
    : '（当前知识库暂无已有条目）';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: '你是「素库」看板知识沉淀助手。从看板卡片中提炼值得长期复用的岗位知识，并与已有知识库条目标注对比关系：全新知识标记 create，补充旧条目标记 merge，发现口径/数值/规则冲突标记 conflict。只输出单个合法 JSON 对象，不要 markdown 代码块。',
    },
    {
      role: 'user',
      content: [
        `可选知识类型：${types.join('、')}`,
        '请按如下 JSON 输出：',
        '{"candidates":[{"action":"create|merge|conflict","targetEntryId":null,"targetQuestion":"","conflictNote":"","question":"清晰的问题标题","answer":"结构化回答正文","type":"","sourceItemIds":["卡片ID"]}]}',
        '',
        '【看板待摘取卡片】',
        cardCtxs.map((c) => `ID=${c.itemId}\n${c.text}`).join('\n\n'),
        '',
        '【知识库已有相关条目】',
        kbBlock,
      ].join('\n'),
    },
  ];

  const reply = await chatFn(messages);
  const parsed = parseJsonReply(reply);
  const rawList: any[] = Array.isArray(parsed?.candidates) ? parsed.candidates : Array.isArray(parsed?.entries) ? parsed.entries : [];
  const eligibleIds = new Set(eligible.map((i) => i.id));
  const kbById = new Map(existingKb.map((e) => [e.id, e]));

  const candidates: HarvestCandidate[] = [];
  for (const raw of rawList.slice(0, 20)) {
    const question = str(raw?.question ?? raw?.问题).slice(0, 300);
    const answer = str(raw?.answer ?? raw?.回答);
    if (!question && !answer) continue;

    let action: 'create' | 'merge' | 'conflict' =
      raw?.action === 'merge' || raw?.action === 'conflict' || raw?.action === 'create' ? raw.action : 'create';

    let targetEntry: kb.KbEntry | undefined;
    if (action !== 'create') {
      const tid = Number(raw?.targetEntryId);
      if (Number.isInteger(tid) && tid > 0) {
        targetEntry = kbById.get(tid) ?? kb.getEntry(store, tid) ?? undefined;
      }
      if (!targetEntry) {
        const tq = str(raw?.targetQuestion).toLowerCase();
        if (tq) targetEntry = existingKb.find((e) => e.question.toLowerCase() === tq || e.question.toLowerCase().includes(tq));
      }
      if (!targetEntry) action = 'create';
    }

    const rawSourceIds: any[] = Array.isArray(raw?.sourceItemIds) ? raw.sourceItemIds : [];
    const sourceItemIds = [...new Set(rawSourceIds.map((x) => str(x)).filter((id) => eligibleIds.has(id)))];
    const effectiveIds = sourceItemIds.length ? sourceItemIds : [eligible[0].id];

    const ev = collectUpstreamEvidence(store, content, board, effectiveIds);
    const sources: HarvestSourceRef[] = ev.sources.map((s) => ({
      fileId: s.fileId,
      name: s.name,
      snippet: s.snippet,
      location: s.location,
    }));

    const rawType = str(raw?.type ?? raw?.类型);
    candidates.push({
      id: newItemId('hc'),
      action,
      targetEntryId: targetEntry?.id,
      targetQuestion: targetEntry?.question,
      targetAnswer: targetEntry?.answer,
      conflictNote: action === 'conflict' ? str(raw?.conflictNote ?? raw?.冲突说明).slice(0, 300) : undefined,
      question: question || titleFrom(answer) || '看板摘取知识',
      answer: answer || question,
      type: types.includes(rawType) ? rawType : '',
      sources,
      sourceItemIds: effectiveIds,
    });
  }

  return { candidates, skippedLinkedCount, sourceItemCount: eligible.length };
}

function mergeSources(existing: kb.KbSource[], incoming: HarvestSourceRef[], store: Store): kb.KbSourceInput[] {
  const out: kb.KbSourceInput[] = existing.map((s) => ({
    id: s.id,
    fileId: s.fileId,
    snippet: s.snippet,
    location: s.location,
  }));
  const seen = new Set(out.map((s) => `${s.fileId ?? 'x'}|${s.snippet ?? ''}`));
  const seenFiles = new Set(out.filter((s) => s.fileId !== null).map((s) => s.fileId!));
  for (const s of incoming) {
    if (!store.get('SELECT 1 FROM files WHERE id = ?', [s.fileId])) continue;
    const key = `${s.fileId}|${s.snippet}`;
    if (seen.has(key)) continue;
    if (!s.snippet && seenFiles.has(s.fileId)) continue;
    seen.add(key);
    seenFiles.add(s.fileId);
    out.push({ fileId: s.fileId, snippet: s.snippet, location: s.location });
  }
  return out;
}

function validIncomingSources(incoming: HarvestSourceRef[], store: Store): kb.KbSourceInput[] {
  const out: kb.KbSourceInput[] = [];
  const seen = new Set<string>();
  for (const s of incoming) {
    if (!store.get('SELECT 1 FROM files WHERE id = ?', [s.fileId])) continue;
    const key = `${s.fileId}|${s.snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ fileId: s.fileId, snippet: s.snippet, location: s.location });
  }
  return out;
}

function combineMergedAnswer(existingAnswer: string, incomingAnswer: string): string {
  const oldClean = existingAnswer.trim();
  const newClean = incomingAnswer.trim();
  if (!oldClean) return newClean;
  if (!newClean) return oldClean;
  if (newClean.includes(oldClean)) return newClean;
  return `${oldClean}\n\n${newClean}`;
}

export function applyBoardHarvest(
  store: Store,
  projectId: number,
  items: HarvestApplyItem[],
): HarvestApplyResult {
  const board = getBoard(store, projectId);
  const linkMap = new Map<string, number>();
  const entryIds: number[] = [];
  let created = 0;
  let merged = 0;
  let replaced = 0;
  let keptOld = 0;

  for (const item of items) {
    const question = str(item.question).slice(0, 300);
    const answer = str(item.answer);
    const type = str(item.type);
    const existing = item.targetEntryId ? kb.getEntry(store, item.targetEntryId) : null;

    let finalEntryId: number | null = null;

    if (item.action === 'create' || !existing) {
      if (!question) continue;
      const saved = kb.saveEntry(store, {
        question,
        answer,
        type,
        owner: item.owner ?? 'unset',
        status: 'active',
        origin: 'ai',
        sources: validIncomingSources(item.sources ?? [], store),
      });
      finalEntryId = saved.id;
      created++;
    } else if (item.action === 'merge') {
      const saved = kb.saveEntry(store, {
        id: existing.id,
        question: question || existing.question,
        answer: combineMergedAnswer(existing.answer, answer),
        type: type || existing.type,
        owner: existing.owner === 'unset' && item.owner ? item.owner : existing.owner,
        tags: existing.tags,
        status: 'active',
        origin: existing.origin,
        sources: mergeSources(existing.sources, item.sources ?? [], store),
      });
      finalEntryId = saved.id;
      merged++;
    } else {
      const resolution: ConflictResolution = item.resolution ?? 'keep_old';
      if (resolution === 'keep_old') {
        finalEntryId = existing.id;
        keptOld++;
      } else if (resolution === 'replace') {
        const nextSources = validIncomingSources(item.sources ?? [], store);
        const saved = kb.saveEntry(store, {
          id: existing.id,
          question: question || existing.question,
          answer: answer || existing.answer,
          type: type || existing.type,
          owner: existing.owner === 'unset' && item.owner ? item.owner : existing.owner,
          tags: existing.tags,
          status: 'active',
          origin: existing.origin,
          sources: nextSources.length ? nextSources : mergeSources(existing.sources, [], store),
        });
        finalEntryId = saved.id;
        replaced++;
      } else {
        const saved = kb.saveEntry(store, {
          id: existing.id,
          question: existing.question,
          answer: combineMergedAnswer(existing.answer, answer),
          type: existing.type || type,
          owner: existing.owner === 'unset' && item.owner ? item.owner : existing.owner,
          tags: existing.tags,
          status: 'active',
          origin: existing.origin,
          sources: mergeSources(existing.sources, item.sources ?? [], store),
        });
        finalEntryId = saved.id;
        merged++;
      }
    }

    if (finalEntryId !== null) {
      if (!entryIds.includes(finalEntryId)) entryIds.push(finalEntryId);
      for (const sid of item.sourceItemIds ?? []) {
        linkMap.set(sid, finalEntryId);
      }
    }
  }

  const linkedItemIds: string[] = [];
  if (linkMap.size) {
    const nextItems = board.items.map((it) => {
      const eid = linkMap.get(it.id);
      if (eid === undefined || it.type === 'frame' || it.type === 'knowledge') return it;
      linkedItemIds.push(it.id);
      return { ...it, kbId: eid };
    });
    if (linkedItemIds.length) {
      saveBoard(store, projectId, { items: nextItems, edges: board.edges });
    }
  }

  return { created, merged, replaced, keptOld, linkedItemIds, entryIds };
}

// ------------------------------------------------------------------------------------------------ 5. promote derived card -> KB prefill

export function promoteDerivedCardToKb(
  store: Store,
  content: TextIndex | null,
  projectId: number,
  cardId: string,
): CardPrefill {
  const board = getBoard(store, projectId);
  const card = board.items.find((i) => i.id === cardId);
  if (!card) throw new Error('卡片不存在');

  const m = card.meta;
  const startIds = m?.sourceItemIds?.length
    ? [card.id, ...m.sourceItemIds]
    : [card.id];
  const ev = collectUpstreamEvidence(store, content, board, startIds);

  const lines: string[] = [];
  if (card.text.trim()) lines.push(card.text.trim());
  if (m?.points?.length) {
    lines.push(...m.points.map((p) => `- ${p}`));
  }
  if (m?.blindspot) lines.push(`**盲区/风险**：${m.blindspot}`);
  if (m?.actionHint) lines.push(`**建议动作**：${m.actionHint}`);
  if (m?.perspective && m.perspective !== '通用洞察') lines.push(`（分析视角：${m.perspective}）`);

  const answerRaw = lines.join('\n\n') || card.text.trim();
  const basePrefill = prefillFromText(
    [answerRaw],
    ev.sources.map((s) => ({ id: s.fileId, name: s.name })),
    content,
    board.files.map((f) => ({ id: f.id, name: f.name })),
  );

  // Merge verified snippets from the full recursive evidence chain (upstream notes/files/KB).
  const byFileId = new Map(ev.sources.map((s) => [s.fileId, s]));
  const sources: PrefillSource[] = basePrefill.sources.map((s) => {
    if (s.snippet) return s;
    const up = byFileId.get(s.fileId);
    return up ? { ...s, snippet: up.snippet, location: up.location } : s;
  });

  const existingEntry = card.kbId !== null ? board.kb.find((k) => k.id === card.kbId) : undefined;
  const question = titleFrom(card.text) || (m?.derivedKind === 'relation' ? '看板关联分析' : '看板综合洞察');

  return {
    question,
    answer: basePrefill.answer || answerRaw,
    sources,
    itemIds: existingEntry || card.type === 'knowledge' ? [] : [card.id],
    existing: existingEntry ? [{ entryId: existingEntry.id, question: existingEntry.question, itemIds: [card.id] }] : [],
  };
}

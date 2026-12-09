import { AiError, parseJsonReply, type ChatMessage } from './ai';
import type { KbEntryInput, KbSourceInput } from './knowledge';
import { findQuote, NOT_FOUND, type AskResult } from './kbsearch';

/**
 * v0.4 AI on top of the knowledge base — both optional, both built so the model cannot add facts of its own:
 *
 * 「AI 起草」: the model reads the text of the chosen files and proposes entries. Every point must quote the file it
 * comes from; a point whose quote is not really in that file is thrown away here, before the owner sees it. What is
 * left lands in 「待确认」 and only enters the knowledge base after the owner confirms it.
 *
 * 「AI 回答」: the model only gets the entries and passages the local search found, numbered; its answer must cite
 * those numbers. An answer without a valid citation is not shown. When the search found nothing the model is not
 * called at all and the answer is 「资料里没有找到」.
 *
 * The functions here are pure: the actual HTTP call is passed in (`ChatFn`), so tests run against a mock.
 */

export type ChatFn = (messages: ChatMessage[]) => Promise<string>;

// ------------------------------------------------------------------------------------------------ drafting

export interface DraftFile {
  id: number;
  name: string;
  path: string;
  /** Full extracted text (quotes are checked against all of it). */
  text: string;
}

export interface DraftClaim {
  text: string;
  fileId: number;
  /** The passage exactly as it stands in the file. */
  quote: string;
  line: number;
}

export interface DraftProposal {
  question: string;
  type: string;
  claims: DraftClaim[];
}

export interface DraftOutcome {
  proposals: DraftProposal[];
  /** Points the model wrote without a quote that is really in the file. */
  droppedClaims: number;
  /** Proposals left with no supported point at all. */
  droppedEntries: number;
}

export const PER_FILE_CHARS = 6000;
export const MAX_BATCHES = 8;

/** What is sent for one file: its text, cut to the per-file cap. */
export function draftText(f: DraftFile, cap = PER_FILE_CHARS): string {
  const t = f.text.trim();
  return t.length > cap ? `${t.slice(0, cap)}\n…（后面省略）` : t;
}

/** Group files into requests of at most `budget` characters (a single long file gets a request of its own). */
export function draftBatches(files: DraftFile[], budget: number, cap = PER_FILE_CHARS): DraftFile[][] {
  const out: DraftFile[][] = [];
  let cur: DraftFile[] = [];
  let used = 0;
  for (const f of files) {
    const n = Math.min(f.text.trim().length, cap);
    if (!n) continue;
    if (cur.length && used + n > budget) {
      out.push(cur);
      cur = [];
      used = 0;
    }
    cur.push(f);
    used += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

const DRAFT_SYSTEM = '你是「素库」里的助手，帮用户把工作文件整理成岗位知识条目，让接手的人照着就能干活。只能根据提供的文件内容来写：文件里没有的不要写，不要猜，不要补充常识。只输出 JSON，不要输出其它文字。';

export function draftMessages(files: DraftFile[], types: string[], cap = PER_FILE_CHARS): ChatMessage[] {
  const blocks = files.map((f, i) => `【文件${i + 1}】${f.name}\n${draftText(f, cap)}`).join('\n\n----\n\n');
  return [
    { role: 'system', content: DRAFT_SYSTEM },
    {
      role: 'user',
      content: `下面是 ${files.length} 个文件的文字。请整理出值得记下来的知识条目，每条是一个问题和若干要点。

要求：
1、每个要点只说一件事，写明来自哪个文件（文件编号），并原样抄一小段原文作为依据（10 到 60 个字，必须是文件里连续出现的原话，不要改写）。
2、找不到原文依据的不要写。
3、类型从这些里选一个：${types.join('、')}。
4、没有值得整理的内容就输出 {"条目":[]}。

按这个 JSON 格式输出：
{"条目":[{"问题":"一句话的问题","类型":"","要点":[{"内容":"一句话","文件":1,"原文":"文件里的原话"}]}]}

${blocks}`,
    },
  ];
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** Turn the model's reply into proposals, keeping only points whose quote is really in the named file. */
export function parseDrafts(reply: string, files: DraftFile[], types: string[]): DraftOutcome {
  const j = parseJsonReply(reply);
  const list: any[] = Array.isArray(j?.条目) ? j.条目 : Array.isArray(j?.entries) ? j.entries : [];
  const out: DraftOutcome = { proposals: [], droppedClaims: 0, droppedEntries: 0 };
  for (const raw of list.slice(0, 20)) {
    const question = str(raw?.问题 ?? raw?.question).slice(0, 300);
    const points: any[] = Array.isArray(raw?.要点) ? raw.要点 : Array.isArray(raw?.claims) ? raw.claims : [];
    const claims: DraftClaim[] = [];
    for (const p of points.slice(0, 12)) {
      const text = str(p?.内容 ?? p?.text);
      const no = Number(p?.文件 ?? p?.file);
      const file = Number.isInteger(no) ? files[no - 1] : undefined;
      const hit = text && file ? findQuote(file.text, str(p?.原文 ?? p?.quote)) : null;
      if (!text || !file || !hit) {
        out.droppedClaims++;
        continue;
      }
      claims.push({ text: text.slice(0, 500), fileId: file.id, quote: hit.exact.slice(0, 400), line: hit.line });
    }
    if (!question || !claims.length) {
      out.droppedEntries++;
      continue;
    }
    const type = str(raw?.类型 ?? raw?.type);
    out.proposals.push({ question, type: types.includes(type) ? type : '', claims });
  }
  return out;
}

/** A proposal as a draft entry: one line per point, each ending with the number of its source. */
export function proposalToInput(p: DraftProposal): KbEntryInput {
  const sources: KbSourceInput[] = [];
  const index = new Map<string, number>();
  const lines: string[] = [];
  for (const c of p.claims) {
    const key = `${c.fileId}|${c.quote}`;
    if (!index.has(key)) {
      sources.push({ fileId: c.fileId, snippet: c.quote, location: `提取文字第 ${c.line} 行` });
      index.set(key, sources.length);
    }
    lines.push(`${c.text.replace(/\s*\n\s*/g, ' ')} [${index.get(key)}]`);
  }
  return { question: p.question, type: p.type, owner: 'unset', answer: lines.length > 1 ? lines.map((l) => `- ${l}`).join('\n') : lines[0], sources, status: 'draft', origin: 'ai', tags: [] };
}

export interface DraftRun extends DraftOutcome {
  /** Files that were sent. */
  filesSent: number;
  /** Files left out because the run is capped at MAX_BATCHES requests. */
  filesSkipped: number;
  requests: number;
  /** Requests whose reply could not be read (no JSON in it); the other requests still count. */
  badReplies: number;
}

/** Run the drafting requests one after the other. Nothing is written here — the caller stores the proposals as drafts. */
export async function runDraft(files: DraftFile[], types: string[], budget: number, chat: ChatFn, onProgress?: (done: number, total: number) => void): Promise<DraftRun> {
  const all = draftBatches(files, budget);
  const batches = all.slice(0, MAX_BATCHES);
  const run: DraftRun = { proposals: [], droppedClaims: 0, droppedEntries: 0, filesSent: batches.reduce((a, b) => a + b.length, 0), filesSkipped: all.slice(MAX_BATCHES).reduce((a, b) => a + b.length, 0), requests: 0, badReplies: 0 };
  for (let i = 0; i < batches.length; i++) {
    onProgress?.(i, batches.length);
    const reply = await chat(draftMessages(batches[i], types));
    run.requests++;
    let r: DraftOutcome;
    try {
      r = parseDrafts(reply, batches[i], types);
    } catch (e) {
      if (!(e instanceof AiError) || e.code !== 'bad') throw e;
      run.badReplies++;
      continue;
    }
    run.proposals.push(...r.proposals);
    run.droppedClaims += r.droppedClaims;
    run.droppedEntries += r.droppedEntries;
  }
  onProgress?.(batches.length, batches.length);
  return run;
}

// ------------------------------------------------------------------------------------------------ answering

export interface ContextItem {
  /** The citation number shown to the model and the user. */
  n: number;
  kind: 'entry' | 'passage';
  entryId: number | null;
  fileId: number | null;
  title: string;
  text: string;
  location: string;
  /** Source files of an entry (so a citation can open the file directly). */
  files: { fileId: number | null; fileName: string }[];
}

/** Number what the search found — entries first, then passages — within a character budget. */
export function answerContext(res: AskResult, budget = 12000): ContextItem[] {
  const out: ContextItem[] = [];
  let left = budget;
  const push = (item: Omit<ContextItem, 'n'>) => {
    if (left <= 0) return;
    const text = item.text.slice(0, Math.min(left, 1500));
    left -= text.length;
    out.push({ ...item, text, n: out.length + 1 });
  };
  for (const h of res.entries) {
    push({ kind: 'entry', entryId: h.entry.id, fileId: null, title: h.entry.question, text: h.entry.answer.replace(/\s*\[\d+\]/g, ''), location: '', files: h.entry.sources.map((s) => ({ fileId: s.fileId, fileName: s.fileName })) });
  }
  for (const p of res.passages) {
    push({ kind: 'passage', entryId: null, fileId: p.fileId, title: p.fileName, text: p.text, location: p.location, files: [{ fileId: p.fileId, fileName: p.fileName }] });
  }
  return out;
}

const ANSWER_SYSTEM = `你是「素库」里的助手。只能根据下面编了号的资料回答问题，不能用资料以外的知识，不能猜。每句话后面用方括号标出依据的资料编号，例如 [1] 或 [2][3]。资料里没有答案时，只回答「${NOT_FOUND}」这几个字。回答用简体中文，简短，分点。`;

export function answerMessages(question: string, items: ContextItem[]): ChatMessage[] {
  const blocks = items.map((i) => (i.kind === 'entry' ? `[${i.n}] 知识条目「${i.title}」\n${i.text}` : `[${i.n}] 文件「${i.title}」（${i.location}）\n${i.text}`)).join('\n\n');
  return [
    { role: 'system', content: ANSWER_SYSTEM },
    { role: 'user', content: `资料：\n${blocks}\n\n问题：${question}` },
  ];
}

export interface AiAnswer {
  /** false → the answer is 「资料里没有找到」 and `text` is empty. */
  found: boolean;
  text: string;
  /** Citation numbers used in the text, in order of first use. */
  cited: number[];
  items: ContextItem[];
  /** Whether the model was called at all (never when the search found nothing). */
  called: boolean;
  /** Why there is no answer: the search found nothing, the model said so, or its answer cited nothing. */
  reason: '' | 'no-match' | 'model' | 'uncited';
}

/** Keep only citations that point at a real item; decide whether the answer is grounded at all. */
export function groundAnswer(reply: string, items: ContextItem[]): { text: string; cited: number[]; found: boolean; reason: AiAnswer['reason'] } {
  const valid = new Set(items.map((i) => i.n));
  const cited: number[] = [];
  // [1]  【1】 ［1］ [1,2] [1、2] → canonical [1][2]; numbers that are not in the material are removed.
  const text = reply
    .replace(/[\[【［]\s*(\d+(?:\s*[,，、]\s*\d+)*)\s*[\]】］]/g, (_m, list: string) =>
      list.split(/[,，、]/).map((x) => Number(x.trim())).filter((n) => valid.has(n)).map((n) => {
        if (!cited.includes(n)) cited.push(n);
        return `[${n}]`;
      }).join(''),
    )
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (!cited.length) {
    const said = /资料(里|中)?(没有|未|找不到)/.test(reply);
    return { text: '', cited: [], found: false, reason: said ? 'model' : 'uncited' };
  }
  return { text, cited, found: true, reason: '' };
}

/** 「AI 回答」: compose an answer strictly from what the search found. */
export async function runAnswer(res: AskResult, budget: number, chat: ChatFn): Promise<AiAnswer> {
  if (!res.found) return { found: false, text: '', cited: [], items: [], called: false, reason: 'no-match' };
  const items = answerContext(res, budget);
  const reply = await chat(answerMessages(res.question, items));
  const g = groundAnswer(reply, items);
  return { ...g, items, called: true };
}

export interface ReconcileProposal {
  changedSummary: string;
  updatedAnswer: string;
  updatedSnippets: { sourceIndex: number; snippet: string; location: string }[];
}

export function reconcileMessages(
  entry: { question: string; answer: string },
  diffs: { sourceIndex: number; fileName: string; oldSnippet: string; newPassage: string; line: number | null }[],
): ChatMessage[] {
  const blocks = diffs
    .map(
      (d) =>
        `【出处 ${d.sourceIndex}】${d.fileName}${d.line ? `（约第 ${d.line} 行）` : ''}\n旧引用原文：${d.oldSnippet || '（未摘录旧原文）'}\n最新文件相关段落：\n${d.newPassage}`,
    )
    .join('\n\n----\n\n');
  return [
    {
      role: 'system',
      content: '你是「文枢」知识库核对助手。严格依据最新文件段落对比旧答案与旧引用，只输出事实变动与修订建议，不可编造未出现的信息。只输出 JSON。',
    },
    {
      role: 'user',
      content: `知识问题：${entry.question}
当前答案：
${entry.answer}

已发现变化的出处：
${blocks}

请输出 JSON：
{"changedSummary":"一句话概括具体改了什么（如数字/日期/流程变化；若实质无变化写明即可）","updatedAnswer":"保留 [1][2] 引用编号的修订后完整答案","updatedSnippets":[{"sourceIndex":1,"snippet":"从最新段落原样抄录的最相关原话","location":"提取文字第X行"}]}` ,
    },
  ];
}

export function parseReconcileReply(
  reply: string,
  diffs: { sourceIndex: number; newPassage: string; line: number | null }[],
): ReconcileProposal {
  const j = parseJsonReply(reply);
  const changedSummary = str(j?.changedSummary ?? j?.summary) || '已比对最新原文并生成修订建议';
  const updatedAnswer = str(j?.updatedAnswer ?? j?.answer);
  const rawSnippets: any[] = Array.isArray(j?.updatedSnippets) ? j.updatedSnippets : [];
  const updatedSnippets: ReconcileProposal['updatedSnippets'] = [];
  for (const s of rawSnippets) {
    const idx = Number(s?.sourceIndex ?? s?.index);
    const diff = diffs.find((d) => d.sourceIndex === idx);
    if (!diff) continue;
    const rawSnip = str(s?.snippet);
    const hit = rawSnip && diff.newPassage ? findQuote(diff.newPassage, rawSnip) : null;
    updatedSnippets.push({
      sourceIndex: idx,
      snippet: hit ? hit.exact : (rawSnip || diff.newPassage).slice(0, 360),
      location: str(s?.location) || (diff.line ? `提取文字第 ${diff.line} 行` : ''),
    });
  }
  return { changedSummary, updatedAnswer, updatedSnippets };
}

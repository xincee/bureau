import type { SqlValue } from 'sql.js';
import { normalizeFieldValue, normalizeRemindDays, type FieldDef } from './fields';
import { addDays, addReminder, isYmd, ymd } from './reminders';
import type { FileRow, MetaSnapshot, Store } from './store';

/**
 * Rules engine: 触发 → 条件 → 动作.
 * Metadata actions (category, tags, fields, reminders) are applied right away and logged with a snapshot so
 * every run can be undone. Moving / renaming is never done by a rule directly: the file is queued for the
 * organize engine, which still goes through preview → confirm → undo. Rules never delete anything.
 */

export type Trigger =
  | { type: 'indexed' }
  | { type: 'changed' }
  | { type: 'contentIndexed' }
  /** Daily: fires once per file when today ≥ (date in field) − daysBefore. */
  | { type: 'schedule'; fieldId: number; daysBefore: number };

export type Condition =
  | { type: 'folder'; rootId?: number; pathContains?: string }
  | { type: 'name'; op: 'contains' | 'notContains' | 'regex'; value: string }
  | { type: 'content'; op: 'contains' | 'notContains' | 'regex'; value: string }
  | { type: 'kind'; kinds: string[] }
  | { type: 'ext'; exts: string[] }
  | { type: 'size'; op: 'gte' | 'lte'; mb: number }
  | { type: 'date'; op: 'withinDays' | 'olderDays' | 'before' | 'after'; value: string }
  | { type: 'tag'; op: 'has' | 'notHas'; tag: string }
  | { type: 'field'; fieldId: number; op: 'eq' | 'contains' | 'empty' | 'notempty' | 'gte' | 'lte'; value?: string }
  | { type: 'category'; op: 'is' | 'empty'; value?: string };

export type Action =
  | { type: 'setCategory'; category: string }
  | { type: 'addTags'; tags: string[] }
  | { type: 'setField'; fieldId: number; value: string }
  | { type: 'extractFieldRegex'; fieldId: number; pattern: string }
  /** Reminder due on the date in `fieldId`, or `days` days after the rule ran. */
  | { type: 'addReminder'; title: string; fieldId?: number; days?: number; remindDays: number[] }
  /** Queue for the organize engine (preview → confirm → undo). Templates override the category rule. */
  | { type: 'organize'; folder?: string; name?: string; keepFolder?: boolean };

export interface Rule {
  id: number;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  match: 'all' | 'any';
  conditions: Condition[];
  actions: Action[];
  sort: number;
  createdAt: number;
  lastRunAt: number | null;
  runCount: number;
}

export type NewRule = Omit<Rule, 'id' | 'createdAt' | 'lastRunAt' | 'runCount' | 'sort'> & { id?: number; sort?: number };

export interface EvalContext {
  fields: FieldDef[];
  categories: string[];
  /** Canonical tag names covered by a tag (itself + descendants, aliases resolved). */
  expandTag: (name: string) => Set<string>;
  /** Canonical name for a tag name or alias (the name itself when unknown). */
  canonicalTag: (name: string) => string;
  /** Titles of manual reminders already attached to a file (so rules do not add duplicates). */
  reminderTitles: (fileId: number) => Set<string>;
  roots: { id: number; label: string; managed?: boolean }[];
  fileText?: (fileId: number) => string;
  now: number;
}

export type Change =
  | { type: 'category'; from: string | null; to: string }
  | { type: 'tags'; add: string[] }
  | { type: 'field'; fieldId: number; field: string; from: string; to: string }
  | { type: 'reminder'; title: string; dueDate: string; remindDays: number[] }
  | { type: 'organize'; folder?: string; name?: string; keepFolder?: boolean };

export interface FilePlan {
  fileId: number;
  name: string;
  path: string;
  changes: Change[];
}

// ------------------------------------------------------------------------------------------------
// Validation

export function validateRule(r: NewRule, ctx: Pick<EvalContext, 'fields' | 'categories'>): string[] {
  const errs: string[] = [];
  if (!r.name?.trim()) errs.push('请填写规则名称');
  const fieldOk = (id: number) => ctx.fields.some((f) => f.id === id);
  if (r.trigger.type === 'schedule') {
    const f = ctx.fields.find((x) => x.id === (r.trigger as any).fieldId);
    if (!f || f.type !== 'date') errs.push('定时触发需要选一个日期字段');
    if (!Number.isFinite(r.trigger.daysBefore) || r.trigger.daysBefore < 0) errs.push('提前天数不正确');
  } else if (!['indexed', 'changed', 'contentIndexed'].includes(r.trigger.type)) errs.push('触发方式不正确');
  for (const c of r.conditions) {
    if ((c.type === 'name' || c.type === 'content') && c.op === 'regex') {
      try {
        new RegExp(c.value, 'i');
      } catch {
        errs.push(`正则表达式不正确：${c.value}`);
      }
    }
    if (c.type === 'content' && !c.value?.trim()) errs.push('请填写文档正文匹配内容');
    if (c.type === 'field' && !fieldOk(c.fieldId)) errs.push('条件里的字段不存在');
    if (c.type === 'size' && !(c.mb >= 0)) errs.push('文件大小不正确');
    if (c.type === 'date' && (c.op === 'before' || c.op === 'after') && !isYmd(c.value)) errs.push('日期格式应为 2026-12-01');
    if (c.type === 'date' && (c.op === 'withinDays' || c.op === 'olderDays') && !(Number(c.value) >= 0)) errs.push('天数不正确');
    if (c.type === 'tag' && !c.tag?.trim()) errs.push('请填写标签');
  }
  if (!r.actions.length) errs.push('至少要有一个动作');
  for (const a of r.actions) {
    if (a.type === 'setCategory' && !ctx.categories.includes(a.category)) errs.push(`类别「${a.category}」不存在`);
    if (a.type === 'addTags' && !a.tags.filter((t) => t.trim()).length) errs.push('请填写要加的标签');
    if (a.type === 'setField') {
      const f = ctx.fields.find((x) => x.id === a.fieldId);
      if (!f) errs.push('动作里的字段不存在');
      else if (normalizeFieldValue(f, f.type === 'multiselect' ? String(a.value).split(/[,，、]/) : a.value) === null) errs.push(`「${f.name}」的值格式不对`);
    }
    if (a.type === 'extractFieldRegex') {
      const f = ctx.fields.find((x) => x.id === a.fieldId);
      if (!f) errs.push('提取目标字段不存在');
      try {
        new RegExp(a.pattern, 'i');
      } catch {
        errs.push(`提取正则表达式不正确：${a.pattern}`);
      }
    }
    if (a.type === 'addReminder') {
      if (!a.title?.trim()) errs.push('请填写提醒标题');
      if (a.fieldId !== undefined && a.fieldId !== null) {
        const f = ctx.fields.find((x) => x.id === a.fieldId);
        if (!f || f.type !== 'date') errs.push('提醒需要日期字段');
      } else if (!(Number(a.days) >= 0)) errs.push('提醒的天数不正确');
      try {
        normalizeRemindDays(a.remindDays);
      } catch (e: any) {
        errs.push(e.message);
      }
    }
  }
  return errs;
}

// ------------------------------------------------------------------------------------------------
// Matching

const lc = (s: string) => s.toLowerCase();

export function conditionMatches(c: Condition, f: FileRow, ctx: EvalContext): boolean {
  switch (c.type) {
    case 'folder': {
      if (c.rootId && f.rootId !== c.rootId) return false;
      if (c.pathContains?.trim()) {
        const dir = f.relPath.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
        return lc(dir).includes(lc(c.pathContains.trim().replace(/\\/g, '/')));
      }
      return true;
    }
    case 'name': {
      if (c.op === 'regex') {
        try {
          return new RegExp(c.value, 'i').test(f.name);
        } catch {
          return false;
        }
      }
      const words = c.value.split(/[|｜]/).map((w) => w.trim()).filter(Boolean);
      const hit = words.some((w) => lc(f.name).includes(lc(w)));
      return c.op === 'contains' ? hit : !hit;
    }
    case 'content': {
      const txt = ctx.fileText?.(f.id) ?? '';
      if (!txt.trim()) return c.op === 'notContains';
      if (c.op === 'regex') {
        try {
          return new RegExp(c.value, 'i').test(txt);
        } catch {
          return false;
        }
      }
      const words = c.value.split(/[|｜]/).map((w) => w.trim()).filter(Boolean);
      const low = lc(txt);
      const hit = words.some((w) => low.includes(lc(w)));
      return c.op === 'contains' ? hit : !hit;
    }
    case 'kind':
      return c.kinds.includes(f.kind);
    case 'ext':
      return c.exts.map((e) => lc(e.replace(/^\./, ''))).includes(lc(f.ext));
    case 'size':
      return c.op === 'gte' ? f.size >= c.mb * 1024 * 1024 : f.size <= c.mb * 1024 * 1024;
    case 'date': {
      const fileDay = ymd(f.mtime);
      const today = ymd(ctx.now);
      if (c.op === 'before') return fileDay < c.value;
      if (c.op === 'after') return fileDay > c.value;
      const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${fileDay}T00:00:00Z`)) / 86400000);
      return c.op === 'withinDays' ? age <= Number(c.value) : age > Number(c.value);
    }
    case 'tag': {
      const covered = ctx.expandTag(c.tag);
      const has = f.tags.some((t) => covered.has(t));
      return c.op === 'has' ? has : !has;
    }
    case 'field': {
      const v = f.fields[String(c.fieldId)] ?? '';
      const fd = ctx.fields.find((x) => x.id === c.fieldId);
      const want = c.value ?? '';
      switch (c.op) {
        case 'empty':
          return v === '' || v === '[]';
        case 'notempty':
          return v !== '' && v !== '[]';
        case 'eq':
          if (fd?.type === 'multiselect') {
            try {
              return (JSON.parse(v) as string[]).includes(want);
            } catch {
              return false;
            }
          }
          return v === (fd ? normalizeFieldValue(fd, want) ?? want : want);
        case 'contains':
          return lc(v).includes(lc(want));
        case 'gte':
        case 'lte': {
          const num = fd?.type === 'number' || (want !== '' && !Number.isNaN(Number(want)) && fd?.type !== 'date');
          if (v === '') return false;
          const a = num ? Number(v) : v;
          const b = num ? Number(want) : want;
          return c.op === 'gte' ? a >= b : a <= b;
        }
      }
      return false;
    }
    case 'category':
      return c.op === 'empty' ? !f.category : f.category === c.value;
  }
}

export function ruleMatches(r: Pick<Rule, 'conditions' | 'match'>, f: FileRow, ctx: EvalContext): boolean {
  if (!r.conditions.length) return true;
  return r.match === 'any' ? r.conditions.some((c) => conditionMatches(c, f, ctx)) : r.conditions.every((c) => conditionMatches(c, f, ctx));
}

/** What the rule would change on this file (empty when it would change nothing). */
export function planChanges(r: Pick<Rule, 'actions' | 'name'>, f: FileRow, ctx: EvalContext): Change[] {
  const out: Change[] = [];
  let category = f.category;
  const tags = new Set(f.tags);
  const fields = { ...f.fields };
  for (const a of r.actions) {
    switch (a.type) {
      case 'setCategory':
        if (category !== a.category) {
          out.push({ type: 'category', from: category, to: a.category });
          category = a.category;
        }
        break;
      case 'addTags': {
        const add: string[] = [];
        for (const raw of a.tags) {
          const t = raw.trim();
          if (!t) continue;
          // Aliases resolve to their tag: adding "KSA" to a file tagged 沙特 changes nothing.
          const canon = ctx.canonicalTag(t.split('>').pop()!.trim());
          if (tags.has(canon)) continue;
          tags.add(canon);
          add.push(t);
        }
        if (add.length) out.push({ type: 'tags', add });
        break;
      }
      case 'setField': {
        const fd = ctx.fields.find((x) => x.id === a.fieldId);
        if (!fd) break;
        const v = normalizeFieldValue(fd, fd.type === 'multiselect' ? String(a.value).split(/[,，、]/) : a.value);
        if (v === null) break;
        const cur = fields[String(fd.id)] ?? '';
        if (cur !== v) {
          out.push({ type: 'field', fieldId: fd.id, field: fd.name, from: cur, to: v });
          fields[String(fd.id)] = v;
        }
        break;
      }
      case 'extractFieldRegex': {
        const fd = ctx.fields.find((x) => x.id === a.fieldId);
        const txt = ctx.fileText?.(f.id) ?? '';
        if (!fd || !txt.trim() || !a.pattern) break;
        try {
          const m = new RegExp(a.pattern, 'i').exec(txt);
          const raw = (m?.[1] ?? m?.[0] ?? '').trim();
          if (!raw) break;
          const v = normalizeFieldValue(fd, fd.type === 'multiselect' ? [raw] : raw);
          if (v === null || v === '' || v === '[]') break;
          const cur = fields[String(fd.id)] ?? '';
          if (cur !== v) {
            out.push({ type: 'field', fieldId: fd.id, field: fd.name, from: cur, to: v });
            fields[String(fd.id)] = v;
          }
        } catch {
          /* ignore malformed regex */
        }
        break;
      }
      case 'addReminder': {
        let due: string | null = null;
        if (a.fieldId) {
          const v = fields[String(a.fieldId)];
          if (isYmd(v)) due = v;
        } else due = addDays(ymd(ctx.now), Math.floor(Number(a.days ?? 0)));
        const title = renderTitle(a.title, f);
        if (due && !ctx.reminderTitles(f.id).has(title)) out.push({ type: 'reminder', title, dueDate: due, remindDays: normalizeRemindDays(a.remindDays) });
        break;
      }
      case 'organize':
        // Read-only folders are never reorganised.
        if (ctx.roots.find((r) => r.id === f.rootId)?.managed === false) break;
        out.push({ type: 'organize', folder: a.folder || undefined, name: a.name || undefined, keepFolder: !!a.keepFolder });
        break;
    }
  }
  return out;
}

function renderTitle(t: string, f: FileRow): string {
  return t.replace(/\{文件名\}/g, f.name).replace(/\{原名\}/g, f.originalName);
}

// ------------------------------------------------------------------------------------------------
// Store-backed engine

type Row = Record<string, SqlValue>;

function mapRule(r: Row): Rule {
  return {
    id: Number(r.id), name: String(r.name), enabled: !!r.enabled, trigger: JSON.parse(String(r.trigger)), match: (r.match as Rule['match']) || 'all',
    conditions: JSON.parse(String(r.conditions || '[]')), actions: JSON.parse(String(r.actions || '[]')), sort: Number(r.sort ?? 0),
    createdAt: Number(r.created_at ?? 0), lastRunAt: r.last_run_at === null ? null : Number(r.last_run_at), runCount: Number(r.run_count ?? 0),
  };
}

export function listRules(store: Store): Rule[] {
  return store.all<Row>('SELECT * FROM rules ORDER BY sort, id').map(mapRule);
}
export function getRule(store: Store, id: number): Rule | undefined {
  const r = store.get<Row>('SELECT * FROM rules WHERE id = ?', [id]);
  return r ? mapRule(r) : undefined;
}

export function evalContext(store: Store, now = Date.now()): EvalContext {
  const cache = new Map<string, Set<string>>();
  return {
    fields: store.listFields(),
    categories: store.getConfig().categories,
    expandTag: (n) => {
      if (!cache.has(n)) {
        const s = store.expandTagNames([n]);
        cache.set(n, s.size ? s : new Set([n.trim()]));
      }
      return cache.get(n)!;
    },
    canonicalTag: (n) => store.resolveTag(n)?.name ?? n.trim(),
    reminderTitles: (id) => new Set(store.all<Row>('SELECT title FROM reminders WHERE file_id = ?', [id]).map((r) => String(r.title))),
    roots: store.listRoots().map((r) => ({ id: r.id, label: r.label, managed: r.mode === 'managed' })),
    fileText: (id) => store.content?.get?.(id)?.text ?? '',
    now,
  };
}

export function saveRule(store: Store, r: NewRule): Rule {
  const errs = validateRule(r, evalContext(store));
  if (errs.length) throw new Error(errs.join('；'));
  const vals: SqlValue[] = [r.name.trim(), r.enabled ? 1 : 0, JSON.stringify(r.trigger), r.match, JSON.stringify(r.conditions), JSON.stringify(r.actions)];
  if (r.id) {
    store.run('UPDATE rules SET name=?, enabled=?, trigger=?, match=?, conditions=?, actions=? WHERE id = ?', [...vals, r.id]);
    return getRule(store, r.id)!;
  }
  const sort = r.sort ?? Number(store.get<Row>('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM rules')!.n);
  store.run('INSERT INTO rules (name, enabled, trigger, match, conditions, actions, sort, created_at) VALUES (?,?,?,?,?,?,?,?)', [...vals, sort, Date.now()]);
  return getRule(store, store.lastId())!;
}

export function setRuleEnabled(store: Store, id: number, enabled: boolean) {
  store.run('UPDATE rules SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
}
export function deleteRule(store: Store, id: number) {
  store.run('DELETE FROM rules WHERE id = ?', [id]);
  store.run('DELETE FROM rule_runs WHERE rule_id = ?', [id]);
}

/** Dry run: which files match and what would change. Nothing is written. */
export function dryRun(store: Store, rule: NewRule | Rule, opts: { fileIds?: number[]; limit?: number; now?: number } = {}): { matched: number; plans: FilePlan[] } {
  const ctx = evalContext(store, opts.now);
  const files = store.query({ allVersions: true, ids: opts.fileIds, content: false });
  const plans: FilePlan[] = [];
  let matched = 0;
  for (const f of files) {
    if (!ruleMatches(rule, f, ctx)) continue;
    if (rule.trigger.type === 'schedule' && !scheduleDue(rule.trigger, f, ctx)) continue;
    const changes = planChanges(rule, f, ctx);
    if (!changes.length) continue;
    matched++;
    if (plans.length < (opts.limit ?? 500)) plans.push({ fileId: f.id, name: f.name, path: f.path, changes });
  }
  return { matched, plans };
}

function scheduleDue(t: Extract<Trigger, { type: 'schedule' }>, f: FileRow, ctx: EvalContext): string | null {
  const v = f.fields[String(t.fieldId)];
  if (!isYmd(v)) return null;
  return addDays(v, -Math.floor(t.daysBefore)) <= ymd(ctx.now) ? v : null;
}

export interface RuleLogRec {
  id: number;
  ruleId: number;
  ruleName: string;
  at: number;
  trigger: string;
  files: number;
  changes: FilePlan[];
  undoneAt: number | null;
}

interface UndoData {
  snapshots: MetaSnapshot[];
  reminderIds: number[];
  queued: number[];
}

/** Apply a rule's changes to files (already matched). Returns the log id or null when nothing changed. */
function applyPlans(store: Store, rule: Rule | NewRule & { id: number }, plans: FilePlan[], trigger: string): number | null {
  if (!plans.length) return null;
  const snapshots = store.snapshotMeta(plans.map((p) => p.fileId));
  const reminderIds: number[] = [];
  const queued: number[] = [];
  for (const p of plans) {
    for (const c of p.changes) {
      if (c.type === 'category') store.setCategory([p.fileId], c.to);
      if (c.type === 'tags') store.addTags([p.fileId], c.add);
      if (c.type === 'field') {
        const multi = store.listFields().find((x) => x.id === c.fieldId)?.type === 'multiselect';
        store.setFieldValue([p.fileId], c.fieldId, multi ? JSON.parse(c.to || '[]') : c.to);
      }
      if (c.type === 'reminder') reminderIds.push(addReminder(store, { fileId: p.fileId, title: c.title, dueDate: c.dueDate, remindDays: c.remindDays, source: `规则「${rule.name}」` }));
      if (c.type === 'organize') {
        const had = store.get('SELECT 1 FROM organize_queue WHERE file_id = ?', [p.fileId]);
        store.run(
          'INSERT INTO organize_queue (file_id, rule_id, rule_name, folder, name, keep_folder, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(file_id) DO UPDATE SET rule_id = excluded.rule_id, rule_name = excluded.rule_name, folder = excluded.folder, name = excluded.name, keep_folder = excluded.keep_folder, created_at = excluded.created_at',
          [p.fileId, rule.id, rule.name, c.folder ?? null, c.name ?? null, c.keepFolder ? 1 : 0, Date.now()],
        );
        if (!had) queued.push(p.fileId);
      }
    }
  }
  const undo: UndoData = { snapshots, reminderIds, queued };
  store.run('INSERT INTO rule_log (rule_id, rule_name, at, trigger, files, changes, undo) VALUES (?,?,?,?,?,?,?)', [
    rule.id, rule.name, Date.now(), trigger, plans.length, JSON.stringify(plans), JSON.stringify(undo),
  ]);
  const logId = store.lastId();
  store.run('UPDATE rules SET last_run_at = ?, run_count = run_count + ? WHERE id = ?', [Date.now(), plans.length, rule.id]);
  return logId;
}

export interface RunSummary {
  rules: number;
  files: number;
  queued: number;
  logIds: number[];
}

/** Run enabled rules with this trigger on the given files (new, changed, or content-extracted files). */
export function runTrigger(store: Store, type: 'indexed' | 'changed' | 'contentIndexed', fileIds: number[], now = Date.now()): RunSummary {
  const sum: RunSummary = { rules: 0, files: 0, queued: 0, logIds: [] };
  if (!fileIds.length) return sum;
  const triggerLabel = type === 'indexed' ? '新文件' : type === 'changed' ? '文件内容变化' : '正文 / OCR 提取完成';
  const rules = listRules(store).filter((r) => r.enabled && r.trigger.type === type);
  for (const r of rules) {
    // Re-read files each time: an earlier rule may have changed category/tags.
    const { plans } = dryRun(store, r, { fileIds, now, limit: Number.MAX_SAFE_INTEGER });
    const id = applyPlans(store, r, plans, triggerLabel);
    if (id !== null) {
      sum.rules++;
      sum.files += plans.length;
      sum.queued += plans.filter((p) => p.changes.some((c) => c.type === 'organize')).length;
      sum.logIds.push(id);
    }
  }
  return sum;
}

/** Daily date-based rules: each (rule, file, date) fires once. */
export function runSchedules(store: Store, now = Date.now()): RunSummary {
  const sum: RunSummary = { rules: 0, files: 0, queued: 0, logIds: [] };
  for (const r of listRules(store).filter((x) => x.enabled && x.trigger.type === 'schedule')) {
    const t = r.trigger as Extract<Trigger, { type: 'schedule' }>;
    const ids = store.all<Row>("SELECT file_id FROM field_values WHERE field_id = ? AND value <> ''", [t.fieldId]).map((x) => Number(x.file_id));
    if (!ids.length) continue;
    const { plans } = dryRun(store, r, { fileIds: ids, now, limit: Number.MAX_SAFE_INTEGER });
    const files = new Map(store.query({ ids: plans.map((p) => p.fileId), allVersions: true, content: false }).map((f) => [f.id, f]));
    const fresh = plans.filter((p) => {
      const key = files.get(p.fileId)?.fields[String(t.fieldId)] ?? '';
      return !store.get('SELECT 1 FROM rule_runs WHERE rule_id = ? AND file_id = ? AND key = ?', [r.id, p.fileId, key]);
    });
    const id = applyPlans(store, r, fresh, `日期字段（提前 ${t.daysBefore} 天）`);
    for (const p of fresh) {
      const key = files.get(p.fileId)?.fields[String(t.fieldId)] ?? '';
      store.run('INSERT OR IGNORE INTO rule_runs (rule_id, file_id, key, at) VALUES (?,?,?,?)', [r.id, p.fileId, key, now]);
    }
    if (id !== null) {
      sum.rules++;
      sum.files += fresh.length;
      sum.logIds.push(id);
    }
  }
  return sum;
}

/** Run a rule now on every existing file it matches (the "apply to existing files" button). */
export function applyToExisting(store: Store, ruleId: number, now = Date.now()): { logId: number | null; files: number } {
  const r = getRule(store, ruleId);
  if (!r) throw new Error('规则不存在');
  const { plans } = dryRun(store, r, { now, limit: Number.MAX_SAFE_INTEGER });
  return { logId: applyPlans(store, r, plans, '手动对现有文件执行'), files: plans.length };
}

export function listRuleLog(store: Store, limit = 100): RuleLogRec[] {
  return store.all<Row>('SELECT id, rule_id, rule_name, at, trigger, files, changes, undone_at FROM rule_log ORDER BY id DESC LIMIT ?', [limit]).map((r) => ({
    id: Number(r.id), ruleId: Number(r.rule_id), ruleName: String(r.rule_name), at: Number(r.at), trigger: String(r.trigger), files: Number(r.files),
    changes: JSON.parse(String(r.changes || '[]')), undoneAt: r.undone_at === null ? null : Number(r.undone_at),
  }));
}

/** Undo one rule run: category, tags and fields go back to the snapshot; reminders it created are removed; queued files are un-queued. */
export function undoRuleLog(store: Store, logId: number): number {
  const r = store.get<Row>('SELECT undo, undone_at FROM rule_log WHERE id = ?', [logId]);
  if (!r) throw new Error('找不到这条规则执行记录');
  if (r.undone_at) throw new Error('这次执行已经撤销过了');
  const undo = JSON.parse(String(r.undo)) as UndoData;
  store.restoreMeta(undo.snapshots);
  for (const id of undo.reminderIds) store.run('DELETE FROM reminders WHERE id = ?', [id]);
  for (const id of undo.queued) store.run('DELETE FROM organize_queue WHERE file_id = ?', [id]);
  store.run('UPDATE rule_log SET undone_at = ? WHERE id = ?', [Date.now(), logId]);
  return undo.snapshots.length;
}

// ------------------------------------------------------------------------------------------------
// Organize queue (files a rule wants moved/renamed; executed only through preview → confirm)

export interface QueueItem {
  fileId: number;
  ruleId: number;
  ruleName: string;
  folder: string | null;
  name: string | null;
  keepFolder: boolean;
  rootId: number;
  fileName: string;
  path: string;
}

export function listQueue(store: Store): QueueItem[] {
  return store.all<Row>('SELECT q.*, f.root_id, f.name AS fname, f.path FROM organize_queue q JOIN files f ON f.id = q.file_id ORDER BY q.created_at').map((r) => ({
    fileId: Number(r.file_id), ruleId: Number(r.rule_id), ruleName: String(r.rule_name ?? ''), folder: (r.folder as string) ?? null, name: (r.name as string) ?? null,
    keepFolder: !!r.keep_folder, rootId: Number(r.root_id), fileName: String(r.fname), path: String(r.path),
  }));
}

export function clearQueue(store: Store, fileIds?: number[]) {
  if (!fileIds) store.run('DELETE FROM organize_queue');
  else for (const id of fileIds) store.run('DELETE FROM organize_queue WHERE file_id = ?', [id]);
}

/** A few ready-made rules from the owner's daily work, offered as templates in the UI. */
export function ruleTemplates(fields: FieldDef[]): NewRule[] {
  const f = (n: string) => fields.find((x) => x.name === n)?.id;
  const out: NewRule[] = [
    {
      name: '合同/PI 自动归类并提醒填到期日', enabled: true, trigger: { type: 'indexed' }, match: 'all',
      conditions: [{ type: 'name', op: 'contains', value: '合同|PI|协议|contract' }, { type: 'ext', exts: ['pdf', 'doc', 'docx'] }],
      actions: [{ type: 'setCategory', category: '合同单据' }, { type: 'addTags', tags: ['待确认'] }],
    },
    {
      name: '新拍的装车视频打标签', enabled: true, trigger: { type: 'indexed' }, match: 'all',
      conditions: [{ type: 'kind', kinds: ['video'] }, { type: 'folder', pathContains: '装车' }],
      actions: [{ type: 'setCategory', category: '原始视频' }, { type: 'addTags', tags: ['装车'] }],
    },
  ];
  const exp = f('到期日');
  if (exp) {
    out.push({
      name: '合同到期前 30 天标记「即将到期」', enabled: true, trigger: { type: 'schedule', fieldId: exp, daysBefore: 30 }, match: 'all',
      conditions: [{ type: 'category', op: 'is', value: '合同单据' }], actions: [{ type: 'addTags', tags: ['即将到期'] }],
    });
    out.push({
      name: '扫描件/合同正文含关键字 → 自动归类并提取到期日', enabled: true, trigger: { type: 'contentIndexed' }, match: 'all',
      conditions: [{ type: 'content', op: 'contains', value: '合同|协议|营业执照|有效期至|到期日' }],
      actions: [
        { type: 'setCategory', category: '合同单据' },
        { type: 'extractFieldRegex', fieldId: exp, pattern: '(?:有效期至|到期日?|截止)[:：\\s]*(\\d{4}[-/.年]\\d{1,2}[-/.月]\\d{1,2})' },
      ],
    });
  }
  return out;
}

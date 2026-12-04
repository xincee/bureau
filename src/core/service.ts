import fs from 'node:fs';
import path from 'node:path';
import { executePlan, planOrganize, snapshotRoot, undoLog, type ExecOptions, type OpLog, type Plan, type PlanFile } from './organize';
import { fieldApplies } from './fields';
import { annotateLockedSkips } from './lockinfo';
import { clearQueue, listQueue } from './rules';
import type { Store } from './store';

export interface BuildOptions {
  /** v0.2: plan only files queued by rules, with the rule's templates. */
  fromQueue?: boolean;
}

/** Gather everything the planner needs for one managed root from the index and the disk. */
export async function buildPlan(store: Store, rootId: number, opts: BuildOptions = {}): Promise<Plan> {
  const root = store.getRoot(rootId);
  if (!root) throw new Error('文件夹不存在');
  if (!fs.existsSync(root.path)) throw new Error(`文件夹当前不可访问（离线）：${root.path}`);
  const rows = store.all<{ id: number; path: string; name: string; size: number; mtime: number; category: string | null; original_name: string }>(
    'SELECT id, path, name, size, mtime, category, original_name FROM files WHERE root_id = ? ORDER BY mtime, id',
    [rootId],
  );
  const values = store.fieldValuesByName(rows.map((r) => Number(r.id)));
  // A version mark (已签署 / 定稿 / 已发客户) fills {状态} when the field itself is empty.
  for (const m of store.all<{ file_id: number; mark: string }>("SELECT file_id, mark FROM version_members WHERE mark <> ''")) {
    const v = values.get(Number(m.file_id));
    if (v && !v['状态']) v['状态'] = String(m.mark);
  }
  const queue = opts.fromQueue ? new Map(listQueue(store).filter((q) => q.rootId === rootId).map((q) => [q.fileId, q])) : null;
  const files: PlanFile[] = rows.map((r) => {
    const q = queue?.get(Number(r.id));
    return {
      id: Number(r.id), path: String(r.path), name: String(r.name), size: Number(r.size), mtime: Number(r.mtime), category: r.category ?? null,
      originalName: String(r.original_name ?? r.name), fields: values.get(Number(r.id)) ?? {},
      rule: q && (q.folder || q.name || q.keepFolder) ? { folder: q.folder ?? undefined, name: q.name ?? undefined, keepFolder: q.keepFolder } : undefined,
    };
  });
  const config = store.getConfig();
  const fields = store.listFields();
  const requiredFields: Record<string, string[]> = {};
  for (const c of config.categories) requiredFields[c] = fields.filter((f) => f.required && fieldApplies(f, c)).map((f) => f.name);
  const snapshot = await snapshotRoot(root.path);
  return planOrganize({
    root: { id: root.id, path: root.path, mode: root.mode }, files, versionGroups: store.listVersionGroups(), rules: config.namingRules,
    requiredFields, snapshot, onlyIds: queue ? new Set(queue.keys()) : undefined,
  });
}

const INBOX_REASONS = /^(缺少字段|必填字段未填|类别未确认)/;

/** After a preview: files that cannot be organised because information is missing go back to the inbox. */
export function markPlanSkips(store: Store, plan: Plan) {
  for (const s of plan.skipped) if (INBOX_REASONS.test(s.reason)) store.sendToInbox(s.fileId, s.reason);
}

export async function runPlan(store: Store, plan: Plan, opts: ExecOptions & { logDir?: string; whoLocks?: typeof annotateLockedSkips } = {}): Promise<OpLog> {
  const root = store.getRoot(plan.rootId);
  if (!root || root.mode !== 'managed') throw new Error('只能整理托管文件夹');
  const persist = (log: OpLog) => {
    store.saveBatch(log);
    if (opts.logDir) {
      fs.mkdirSync(opts.logDir, { recursive: true });
      fs.writeFileSync(path.join(opts.logDir, `${log.batchId}.json`), JSON.stringify(log, null, 2));
    }
    store.save();
  };
  const delayMs = opts.delayMs ?? (root.cloud ? store.getConfig().cloudDelayMs : 0);
  const log = await executePlan(plan, { ...opts, delayMs, batchSize: root.cloud ? 20 : undefined, batchPauseMs: root.cloud ? 2000 : undefined, persist });
  store.applyMoves(root.path, log.entries.map((e) => ({ fileId: e.fileId, to: e.to })));
  markPlanSkips(store, { ...plan, skipped: log.skipped });
  // Files that are open in another program: say which one (Windows Restart Manager).
  log.skipped = await (opts.whoLocks ?? annotateLockedSkips)(log.skipped);
  // Rule-queued files that are now in place leave the queue; skipped ones stay for the next run.
  clearQueue(store, [...log.entries.map((e) => e.fileId), ...(plan.unchangedIds ?? [])]);
  persist(log);
  return log;
}

export async function undoBatch(store: Store, batchId: string, opts: { logDir?: string; delayMs?: number } = {}): Promise<OpLog> {
  const log = store.getBatch(batchId);
  if (!log) throw new Error('找不到这次整理的记录');
  if (log.status === 'undone') throw new Error('这次整理已经撤销过了');
  const root = store.getRoot(log.rootId);
  const persist = (l: OpLog) => {
    store.saveBatch(l);
    if (opts.logDir) fs.writeFileSync(path.join(opts.logDir, `${l.batchId}.json`), JSON.stringify(l, null, 2));
    store.save();
  };
  const before = new Set(log.undo?.skipped.map((s) => s.path) ?? []);
  void before;
  const res = await undoLog(log, { persist, delayMs: opts.delayMs ?? (root?.cloud ? store.getConfig().cloudDelayMs : 0) });
  const failed = new Set(res.undo!.skipped.map((s) => s.path));
  store.applyMoves(log.rootPath, log.entries.filter((e) => !failed.has(e.to)).map((e) => ({ fileId: e.fileId, to: e.from })));
  return res;
}

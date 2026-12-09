import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, shell } from 'electron';
import { ContentIndex, contentJobKind, eligibleExts, extractDocText, parseSpreadsheetPreview, DOC_EXT, OCR_IMAGE_EXT, PDF_EXT } from '../core/content';
import * as reminders from '../core/reminders';
import * as admin from '../core/admin';
import { generateAuditCode, nextStampedPath, parsePngDataUrl, sha256Hex, stampPdfBytes, type CrossPageStampOption, type StampPlacement } from '../core/stamp';
import * as rules from '../core/rules';
import * as publish from '../core/publish';
import { DEFAULT_GEN, generatePassword, passwordStrength, Vault, type EntryInput, type GenOptions } from '../core/vault';
import type { ContentMode, MetaSnapshot } from '../core/store';
import { CATEGORIES, classify, classifyFromText, DEFAULT_CATEGORY_RULES } from '../core/categories';
import { FIELD_TYPE_LABEL, extractFieldSuggestions, extractFieldSuggestionsFromText, type NewFieldDef } from '../core/fields';
import { scanRoot } from '../core/indexer';
import { extOf, KIND_LABEL, kindOf } from '../core/kinds';
import { BUILTIN_TOKENS, dateTokens, renderFolderTemplate, renderTemplate, SEQ_PLACEHOLDER } from '../core/naming';
import { DEFAULT_NAMING_RULES, HISTORY_DIR, type NamingRule, type Plan } from '../core/organize';
import { isInside } from '../core/protect';
import { fullHash, imageSize, partialHash } from '../core/scanner';
import { buildPlan, markPlanSkips, runPlan, undoBatch } from '../core/service';
import { defaultConfig, type AppConfig, type QueryFilter, type Store } from '../core/store';
import type { ThemeId } from '../core/theme';
import { autoBackup, backupDbBytes, listBackups, makeBackup, readBackup, stamp } from '../core/backup';
import { buildDailySummary, type DailySummary } from '../core/daily';
import { applyOnboarding, getQuickFolders, ONBOARDING_TEMPLATES, previewOnboarding, type OnboardingResult, type OnboardingSummary } from '../core/onboarding';
import { buildWeeklyReportMarkdown, buildWorkLog, type WorkLogOptions } from '../core/worklog';
import { RootWatcher } from './watcher';
import type { ShellMenuStatus } from './shellMenu';
import { aiReady, AiError, askMessages, buildContext, chat, extractedPoints, extractMessages, isLoopback, KeyStore, listModels, normalizeAiConfig, summaryMessages, validateAiConfig, type AiConfig, type AiFile, type ChatMessage, type Crypt } from '../core/ai';
import * as projects from '../core/projects';
import * as boardai from '../core/boardai';
import { exportProjectDocx } from '../core/exportDocx';
import { notePlainText } from '../core/notes';
import { prefillFromCards, prefillFromText } from '../core/kbcanvas';
import {
  applyFileAnalyses, buildFileContext, runFileAnalysisBatch,
  type ApplyFileAnalysisItem, type FileAnalysisBatchResult, type FileAnalysisInput, type FileAnalysisPreviewItem,
} from '../core/fileai';
import * as kb from '../core/knowledge';
import { ask } from '../core/kbsearch';
import { draftBatches, MAX_BATCHES, parseReconcileReply, PER_FILE_CHARS, proposalToInput, reconcileMessages, runAnswer, runDraft, type ChatFn, type DraftFile, type ReconcileProposal } from '../core/kbai';
import { buildHandbook, handbookDocx, handbookMarkdown, selectForHandbook, type HandbookOptions } from '../core/kbexport';

export interface Paths {
  userData: string;
  db: string;
  /** v0.2: document text index (rebuildable, not part of backups). */
  content: string;
  thumbs: string;
  oplogs: string;
  backups: string;
  wasm: string;
}

type Emit = (evt: Record<string, unknown>) => void;

/** Hooks into Electron-only things the API triggers (set by main.ts). */
export interface LoginItemStatus { supported: boolean; enabled: boolean; error?: string }

export interface ApiHooks {
  /** Make sure the low-priority OCR window is running. */
  ensureOcr?: () => void;
  /** Show a Windows notification. */
  notify?: (title: string, body: string) => void;
  /** v0.4: OS-level encryption for the AI API key (Electron safeStorage). */
  crypt?: Crypt;
  /** The interface theme changed (window background, native title bar). */
  themeChanged?: (theme: ThemeId) => void;
  /** v0.5: config changed (hot-reload global shortcut & tray). */
  configChanged?: (cfg: AppConfig) => void;
  /** v0.5: quick search bar lifecycle & navigation hooks. */
  quickSearchShow?: () => void;
  quickSearchHide?: () => void;
  quickSearchToggle?: () => void;
  quickSearchStatus?: () => { enabled: boolean; shortcut: string; registered: boolean; error: string | null };
  quickSearchOpenKb?: (entryId: number) => void;
  quickSearchOpenFileInApp?: (fileId: number, fileName?: string) => void;
  /** v0.5: Windows Explorer context menu hooks. */
  shellMenuStatus?: () => ShellMenuStatus;
  setShellMenuEnabled?: (enabled: boolean) => ShellMenuStatus;
  /** Auto-launch at login hooks. */
  loginItemStatus?: () => LoginItemStatus;
  setLoginItemEnabled?: (enabled: boolean) => LoginItemStatus;
  /** v0.5: refresh tray badge & tooltip. */
  trayRefresh?: () => void;
}

/** v0.4: what 「AI 起草」 reads — chosen files, a whole folder, or a category. */
export type DraftScope = { kind: 'files'; ids: number[] } | { kind: 'root'; rootId: number } | { kind: 'category'; category: string };

/** What 问 AI is asked to do. */
export interface AiRequest {
  kind: 'ask' | 'summary' | 'extract' | 'classify';
  fileIds?: number[];
  projectId?: number;
  question?: string;
}

const AI_MAX_FILES = 30;

const TEXT_PREVIEW_BYTES = 256 * 1024;

export class Api {
  private watchers = new Map<number, RootWatcher>();
  private plans = new Map<string, Plan>();
  private scanning = new Set<number>();
  private busyRoots = new Set<number>();
  /** Files handed to the OCR window and not reported back yet. */
  private contentRunning = new Map<number, number>();
  private docLoopRunning = false;
  private contentPaused = false;
  private lastContent: { id: number; name: string; at: number } | null = null;
  vault = new Vault();
  private clipTimer: NodeJS.Timeout | null = null;
  private clipSecret: string | null = null;
  private aiRuns = new Map<string, AbortController>();
  hooks: ApiHooks = {};

  constructor(
    public store: Store,
    public paths: Paths,
    private emit: Emit,
    private reopen: (bytes: Uint8Array) => Promise<Store>,
    public content: ContentIndex | null = null,
  ) {
    if (content) this.attachContent(content);
  }

  /** Connect the document-text index; drop "done" marks for files whose text is missing (e.g. after restoring a backup on another PC). */
  attachContent(c: ContentIndex) {
    this.content = c;
    this.store.content = c;
    const have = new Set(c.ids());
    const ok = this.store.all<{ id: number }>("SELECT id FROM files WHERE text_status = 'ok'").map((r) => Number(r.id));
    const missing = ok.filter((id) => !have.has(id));
    if (missing.length) this.store.transaction(() => {
      for (const id of missing) this.store.db.run('UPDATE files SET text_status = NULL WHERE id = ?', [id]);
    });
    const ids = new Set(this.store.all<{ id: number }>('SELECT id FROM files').map((r) => Number(r.id)));
    const orphans = [...have].filter((id) => !ids.has(id));
    if (orphans.length) c.remove(orphans);
  }

  // ------------------------------------------------------------------ lifecycle helpers
  async startAll() {
    for (const r of this.store.listRoots()) await this.watchRoot(r.id);
    for (const r of this.store.listRoots()) void this.rescan(r.id);
  }

  private async watchRoot(id: number) {
    const r = this.store.getRoot(id);
    if (!r || this.watchers.has(id) || !fs.existsSync(r.path)) return;
    const w = new RootWatcher(r.path, (paths) => void this.applyChanges(id, paths));
    w.start();
    this.watchers.set(id, w);
  }

  private async unwatchRoot(id: number) {
    await this.watchers.get(id)?.stop();
    this.watchers.delete(id);
  }

  async stopAll() {
    for (const id of [...this.watchers.keys()]) await this.unwatchRoot(id);
  }

  private async applyChanges(rootId: number, paths: string[]) {
    const r = this.store.getRoot(rootId);
    if (!r || this.busyRoots.has(rootId)) return;
    const res = await scanRoot(this.store, r, { paths });
    if (res.added || res.removed || res.moved || res.updated) this.emit({ ...res, type: 'index-changed' });
    this.afterScan(res.newIds, res.updatedIds);
  }

  /** New / changed files: run rules, then queue content extraction. */
  private afterScan(newIds: number[], updatedIds: number[]) {
    try {
      const a = rules.runTrigger(this.store, 'indexed', newIds);
      const b = rules.runTrigger(this.store, 'changed', updatedIds);
      if (a.files || b.files) this.emit({ type: 'rules-ran', files: a.files + b.files, rules: a.rules + b.rules, queued: a.queued + b.queued });
    } catch (e: any) {
      this.emit({ type: 'error', message: `自动规则出错：${e?.message ?? e}` });
    }
    if (newIds.length || updatedIds.length) this.kickContent();
    // v0.4: a knowledge source whose file came back at the same path is connected again.
    if (newIds.length && kb.relinkMissingSources(this.store)) this.emit({ type: 'kb-changed' });
  }

  /** Check every 30 s whether removable / network folders came back or went away. */
  async checkOnline() {
    for (const r of this.store.listRoots()) {
      const online = fs.existsSync(r.path);
      if (online !== r.online) {
        this.store.updateRoot(r.id, { online });
        if (online) {
          await this.watchRoot(r.id);
          void this.rescan(r.id);
        } else await this.unwatchRoot(r.id);
        this.emit({ type: 'roots-changed' });
      }
    }
  }

  maybeAutoBackup(force = false): string | null {
    this.store.save();
    const cfg = this.store.getConfig();
    const file = autoBackup(this.paths.backups, () => this.store.export(), app.getVersion(), { lastAt: force ? 0 : cfg.lastAutoBackupAt, force });
    if (file) this.store.setConfig({ lastAutoBackupAt: Date.now() });
    return file;
  }

  // ------------------------------------------------------------------ state
  getState() {
    const config = this.store.getConfig();
    return {
      version: app.getVersion(),
      platform: process.platform,
      dataDir: this.paths.userData,
      roots: this.store.listRoots().map((r) => ({ ...r, scanning: this.scanning.has(r.id) })),
      config,
      categories: config.categories,
      fields: this.store.listFields(),
      tags: this.store.listTags(),
      smartFolders: this.store.listSmartFolders(),
      counts: this.store.counts(),
      kindLabels: KIND_LABEL,
      fieldTypeLabels: FIELD_TYPE_LABEL,
      builtinTokens: BUILTIN_TOKENS,
      historyDir: HISTORY_DIR,
      reminderBadge: reminders.listReminders(this.store).filter(reminders.isAttention).length,
      queueCount: rules.listQueue(this.store).length,
      vault: this.vault.status(),
      platforms: this.platforms(),
      migratedFrom: this.store.migratedFrom,
      projects: projects.listProjects(this.store, { archived: false }),
      archivedProjects: projects.listProjects(this.store, { archived: true }).length,
      kb: kb.kbCounts(this.store),
      kbTypes: kb.kbTypes(this.store),
      admin: admin.adminSummary(this.store),
      ai: { enabled: this.aiConfig().enabled, ready: aiReady(this.aiConfig()) },
    };
  }

  private platforms(): string[] {
    const f = this.store.listFields().find((x) => x.name === '平台' && (x.type === 'select' || x.type === 'multiselect'));
    return [...new Set([...(f?.options ?? []), ...publish.DEFAULT_PLATFORMS])];
  }

  query(filter: QueryFilter) {
    return this.store.query(filter);
  }

  getFile(id: number) {
    const f = this.store.getFile(id);
    if (!f) return null;
    const root = this.store.getRoot(f.rootId);
    const dupes = f.hashPartial
      ? this.store.all<{ id: number; path: string }>('SELECT id, path FROM files WHERE hash_partial = ? AND id <> ?', [f.hashPartial, f.id]).map((r) => ({ id: Number(r.id), path: String(r.path) }))
      : [];
    return {
      file: f,
      root,
      exists: root?.online ? fs.existsSync(f.path) : false,
      suggestions: this.store.getSuggestions(id),
      group: this.store.getVersionGroupOf(id),
      dupes,
      projects: projects.projectsForFile(this.store, id),
    };
  }

  // ------------------------------------------------------------------ folders
  async pickFolder(): Promise<string | null> {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, { title: '选择要关联的文件夹', properties: ['openDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  }

  async addRoot(p: string, mode: 'managed' | 'readonly', contentMode: ContentMode = 'off') {
    if (!p || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error('文件夹不存在或无法访问');
    const r = this.store.addRoot(p, mode, undefined, contentMode);
    await this.watchRoot(r.id);
    void this.rescan(r.id);
    return r;
  }

  setRootMode(id: number, mode: 'managed' | 'readonly') {
    this.store.updateRoot(id, { mode });
  }

  async removeRoot(id: number) {
    await this.unwatchRoot(id);
    this.store.removeRoot(id);
  }

  async relocateRoot(id: number) {
    const p = await this.pickFolder();
    if (!p) return false;
    await this.unwatchRoot(id);
    this.store.relocateRoot(id, p);
    await this.watchRoot(id);
    await this.rescan(id);
    return true;
  }

  async rescan(id?: number) {
    const ids = id ? [id] : this.store.listRoots().map((r) => r.id);
    const extDir = externalInboxDir(this.paths.userData);
    const results = [];
    for (const rid of ids) {
      if (this.scanning.has(rid)) continue;
      const r = this.store.getRoot(rid);
      if (!r) continue;
      this.scanning.add(rid);
      this.emit({ type: 'scan-start', rootId: rid });
      try {
        const res = sameFsPath(r.path, extDir)
          ? rescanExternalRoot(this.store, r)
          : await scanRoot(this.store, r, { onProgress: (n, phase) => this.emit({ type: 'scan-progress', rootId: rid, n, phase }) });
        results.push(res);
        if (res.online && !sameFsPath(r.path, extDir)) await this.watchRoot(rid);
        this.emit({ type: 'scan-done', ...res });
        this.afterScan(res.newIds, res.updatedIds);
      } catch (e: any) {
        this.emit({ type: 'error', message: `扫描失败：${e?.message ?? e}` });
      } finally {
        this.scanning.delete(rid);
      }
    }
    this.store.save();
    this.hooks.trayRefresh?.();
    return results;
  }

  // ------------------------------------------------------------------ metadata edits
  setCategory(ids: number[], category: string | null) {
    this.store.setCategory(ids, category);
    this.hooks.trayRefresh?.();
  }
  acceptSuggestedCategory(ids: number[]) {
    const n = this.store.acceptSuggestedCategory(ids);
    this.hooks.trayRefresh?.();
    return n;
  }
  acceptSuggestions(ids: number[], fieldId?: number) {
    const n = this.store.acceptSuggestions(ids, fieldId);
    this.hooks.trayRefresh?.();
    return n;
  }
  dismissSuggestion(fileId: number, fieldId: number) {
    this.store.dismissSuggestion(fileId, fieldId);
  }
  addTags(ids: number[], names: string[]) {
    this.store.addTags(ids, names);
  }
  removeTags(ids: number[], names: string[]) {
    this.store.removeTags(ids, names);
  }
  setFieldValue(ids: number[], fieldId: number, value: unknown) {
    const n = this.store.setFieldValue(ids, fieldId, value);
    this.hooks.trayRefresh?.();
    return n;
  }
  setNote(id: number, note: string) {
    this.store.setNote(id, note);
  }
  setFavorite(ids: number[], fav: boolean) {
    this.store.setFavorite(ids, fav);
  }

  // ------------------------------------------------------------------ fields / config
  upsertField(def: NewFieldDef) {
    return this.store.upsertField(def);
  }
  fieldUsage(id: number) {
    return this.store.fieldUsage(id);
  }
  deleteField(id: number) {
    this.store.deleteField(id);
  }
  saveConfig(patch: Partial<AppConfig>) {
    const before = this.store.getConfig().theme;
    const c = this.store.setConfig(patch);
    if (c.theme && c.theme !== before) this.hooks.themeChanged?.(c.theme);
    this.hooks.configChanged?.(c);
    return c;
  }
  defaultRules() {
    return { categoryRules: DEFAULT_CATEGORY_RULES, namingRules: DEFAULT_NAMING_RULES, categories: [...CATEGORIES], config: defaultConfig() };
  }
  /** Example output of a naming rule for the settings page. */
  renderExample(rule: NamingRule, category: string, sample: Record<string, string>) {
    const vals = { ...dateTokens(new Date(2026, 10, 28).getTime()), 类别: category, 原名: 'DJI_0042', 扩展名: 'mp4', 版本: '', ...sample };
    const folder = renderFolderTemplate(rule.folder, vals);
    const name = renderTemplate(rule.name, vals);
    return {
      ok: folder.ok && name.ok,
      path: [folder.text, `${name.text.split(SEQ_PLACEHOLDER).join('01')}.mp4`].filter(Boolean).join('/'),
      missing: [...new Set([...folder.missing, ...name.missing])],
    };
  }

  // ------------------------------------------------------------------ smart folders
  saveSmartFolder(name: string, filter: QueryFilter, id?: number) {
    return this.store.saveSmartFolder(name, filter, id);
  }
  deleteSmartFolder(id: number) {
    this.store.deleteSmartFolder(id);
  }

  // ------------------------------------------------------------------ versions & duplicates
  versionProposals() {
    const props = this.store.versionProposals();
    const ids = props.flatMap((p) => p.fileIds);
    const files = new Map(this.store.query({ ids, allVersions: true }).map((f) => [f.id, f]));
    return props.map((p) => ({ ...p, files: p.fileIds.map((id) => files.get(id)!).filter(Boolean) }));
  }
  confirmProposal(fileIds: number[], name?: string) {
    return this.store.createVersionGroup(fileIds, name);
  }
  dismissProposal(key: string) {
    this.store.dismissProposal(key);
  }
  createVersionGroup(fileIds: number[]) {
    const rows = this.store.query({ ids: fileIds, allVersions: true }).sort((a, b) => a.mtime - b.mtime);
    return this.store.createVersionGroup(rows.map((r) => r.id));
  }
  setCurrentVersion(groupId: number, fileId: number) {
    this.store.setCurrentVersion(groupId, fileId);
  }
  setVersionMeta(fileId: number, patch: { mark?: string; note?: string }) {
    this.store.setVersionMeta(fileId, patch);
  }
  removeFromGroup(fileId: number) {
    this.store.removeFromGroup(fileId);
  }
  duplicates() {
    return this.store.duplicates();
  }
  async confirmDuplicates(ids: number[]) {
    for (const id of ids) {
      const f = this.store.getFile(id);
      if (!f || !fs.existsSync(f.path)) continue;
      this.store.setFullHash(id, await fullHash(f.path));
    }
    return this.store.duplicates();
  }

  // ------------------------------------------------------------------ organize
  async previewOrganize(rootId: number, fromQueue = false) {
    const plan = await buildPlan(this.store, rootId, { fromQueue });
    markPlanSkips(this.store, plan);
    this.plans.set(plan.id, plan);
    const root = this.store.getRoot(rootId)!;
    return { plan, cloud: root.cloud };
  }

  async executeOrganize(planId: string) {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error('预览已过期，请重新预览');
    this.plans.delete(planId);
    this.busyRoots.add(plan.rootId);
    const w = this.watchers.get(plan.rootId);
    if (w) w.paused = true;
    try {
      const log = await runPlan(this.store, plan, {
        logDir: this.paths.oplogs,
        onProgress: (done, total) => this.emit({ type: 'organize-progress', done, total }),
      });
      return log;
    } finally {
      w?.discard();
      if (w) w.paused = false;
      this.busyRoots.delete(plan.rootId);
      await this.rescan(plan.rootId);
    }
  }

  listBatches() {
    const roots = new Map(this.store.listRoots().map((r) => [r.id, r]));
    return this.store.listBatches().map((b) => ({ ...b, rootPath: roots.get(b.rootId)?.path ?? '(已移除的文件夹)' }));
  }
  getBatch(id: string) {
    return this.store.getBatch(id);
  }
  async undoOrganize(batchId: string) {
    const log = this.store.getBatch(batchId);
    if (!log) throw new Error('找不到记录');
    this.busyRoots.add(log.rootId);
    const w = this.watchers.get(log.rootId);
    if (w) w.paused = true;
    try {
      return await undoBatch(this.store, batchId, { logDir: this.paths.oplogs });
    } finally {
      w?.discard();
      if (w) w.paused = false;
      this.busyRoots.delete(log.rootId);
      await this.rescan(log.rootId);
    }
  }

  // ------------------------------------------------------------------ thumbnails
  thumbJobs(limit = 8) {
    return this.store
      .all<{ id: number; kind: string; ext: string; mtime: number; size: number }>(
        `SELECT f.id, f.kind, f.ext, f.mtime, f.size FROM files f JOIN roots r ON r.id = f.root_id
         WHERE f.thumb = 'none' AND (f.kind IN ('image', 'video') OR lower(f.ext) = 'pdf') AND r.online = 1
         ORDER BY f.added_at DESC, f.id DESC LIMIT ?`,
        [limit],
      )
      .map((r) => ({ id: Number(r.id), kind: String(r.kind), ext: String(r.ext), mtime: Number(r.mtime), size: Number(r.size) }));
  }
  saveThumb(id: number, data: { thumb?: string; strip?: string; frames?: number; width?: number; height?: number; duration?: number; status?: string }) {
    fs.mkdirSync(this.paths.thumbs, { recursive: true });
    const write = (dataUrl: string, file: string) => {
      const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
      fs.writeFileSync(path.join(this.paths.thumbs, file), Buffer.from(b64, 'base64'));
    };
    if (data.thumb) write(data.thumb, `${id}.jpg`);
    if (data.strip) write(data.strip, `${id}_strip.jpg`);
    this.store.setMedia(id, {
      thumb: data.status ?? (data.thumb ? 'ok' : 'error'),
      thumbFrames: data.strip ? data.frames ?? 0 : 0,
      width: data.width ? Math.round(data.width) : undefined,
      height: data.height ? Math.round(data.height) : undefined,
      duration: data.duration && Number.isFinite(data.duration) ? data.duration : undefined,
    });
    return true;
  }

  // ------------------------------------------------------------------ shell
  async openFile(id: number) {
    const f = this.store.getFile(id);
    if (!f) throw new Error('文件不存在');
    if (!fs.existsSync(f.path)) throw new Error(`找不到原文件：${f.path}`);
    this.store.markOpened(id);
    const err = await shell.openPath(f.path);
    if (err) throw new Error(err);
  }
  showInFolder(id: number) {
    const f = this.store.getFile(id);
    if (!f) throw new Error('文件不存在');
    if (!fs.existsSync(f.path)) throw new Error(`找不到原文件（所在磁盘可能未连接）：${f.path}`);
    this.store.markOpened(id);
    shell.showItemInFolder(f.path);
  }
  openDataDir(sub?: string) {
    void shell.openPath(sub ? path.join(this.paths.userData, sub) : this.paths.userData);
  }

  // ------------------------------------------------------------------ backup
  listAutoBackups() {
    return listBackups(this.paths.backups);
  }
  backupNow() {
    return this.maybeAutoBackup(true);
  }
  async exportBackup(target?: string) {
    let file = target;
    if (!file) {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const r = await dialog.showSaveDialog(win, { title: '导出素库备份', defaultPath: `素库备份-${stamp()}.sukubak`, filters: [{ name: '素库备份', extensions: ['sukubak'] }] });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
    }
    this.store.save();
    fs.writeFileSync(file, makeBackup(this.store.export(), app.getVersion()));
    return file;
  }
  async importBackup(source?: string) {
    let file = source;
    if (!file) {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const r = await dialog.showOpenDialog(win, { title: '从备份恢复', properties: ['openFile'], filters: [{ name: '素库备份', extensions: ['sukubak'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      file = r.filePaths[0];
    }
    const data = readBackup(fs.readFileSync(file));
    // Safety copy of the current data before replacing it.
    this.maybeAutoBackup(true);
    await this.stopAll();
    this.store = await this.reopen(backupDbBytes(data));
    if (this.content) {
      // File ids in the restored data may differ: the text index is rebuilt from scratch.
      this.content.clear();
      this.store.run('UPDATE files SET text_status = NULL');
      this.attachContent(this.content);
    }
    this.vault.lock();
    await this.startAll();
    this.kickContent();
    return { file, createdAt: data.createdAt };
  }

  // ================================================================== v0.2
  // ------------------------------------------------------------------ dashboard
  dashboard() {
    const counts = this.store.counts();
    const dash = reminders.dashboardReminders(reminders.listReminders(this.store));
    const weekAgo = Date.now() - 14 * 86400000;
    const recent = this.store.query({ sort: 'added_desc', limit: 200 }).filter((f) => (f.kind === 'video' || f.kind === 'image') && f.addedAt >= weekAgo).slice(0, 12);
    const backups = listBackups(this.paths.backups);
    const lastBackup = Math.max(backups[0]?.at ?? 0, this.store.getConfig().lastAutoBackupAt ?? 0) || null;
    const today = reminders.ymd();
    const pub = publish.listPublish(this.store);
    return {
      counts,
      reminders: dash.list,
      reminderTotal: dash.total,
      reminderBadge: dash.badge,
      reminderSnoozed: dash.snoozed,
      recent,
      drives: this.driveSpace(),
      lastBackup,
      publish: {
        待剪: pub.filter((p) => p.status === '待剪').length,
        待发: pub.filter((p) => p.status === '待发').length,
        thisWeek: pub.filter((p) => p.status !== '已发' && p.date && p.date >= today && p.date <= reminders.addDays(today, 7)),
        stale: publish.platformLastPublished(this.store).filter((p) => reminders.daysBetween(p.last, today) > 14),
      },
      queue: rules.listQueue(this.store).length,
      content: this.contentStatus(),
      rules: rules.listRules(this.store).filter((r) => r.enabled).length,
      projects: projects.listProjects(this.store, { archived: false }).slice(0, 6),
      kb: kb.kbCounts(this.store),
      admin: admin.adminSummary(this.store),
    };
  }

  /** Free space per drive holding a linked folder (one row per device). */
  driveSpace() {
    const out: { drive: string; labels: string[]; free: number; total: number; online: boolean }[] = [];
    const seen = new Map<string, (typeof out)[number]>();
    for (const r of this.store.listRoots()) {
      const drive = process.platform === 'win32' ? (/^[a-z]:/i.test(r.path) ? r.path.slice(0, 2).toUpperCase() + '\\' : r.path.split('\\').slice(0, 4).join('\\')) : r.path;
      let key = drive;
      let free = 0;
      let total = 0;
      let online = false;
      try {
        const st = fs.statfsSync(r.path);
        free = st.bavail * st.bsize;
        total = st.blocks * st.bsize;
        online = true;
        if (process.platform !== 'win32') key = `${fs.statSync(r.path).dev}`;
      } catch {
        /* offline drive */
      }
      const ex = seen.get(key);
      if (ex) {
        ex.labels.push(r.label);
        continue;
      }
      const row = { drive: process.platform === 'win32' ? drive : r.path, labels: [r.label], free, total, online };
      seen.set(key, row);
      out.push(row);
    }
    return out;
  }

  // ------------------------------------------------------------------ tags
  updateTag(id: number, patch: { name?: string; parentId?: number | null; aliases?: string[] }) {
    this.store.updateTag(id, patch);
  }
  createTag(name: string, parentId: number | null = null) {
    return this.store.createTag(name, parentId);
  }
  mergeTags(fromId: number, intoId: number) {
    this.store.mergeTags(fromId, intoId);
  }
  deleteTag(id: number) {
    this.store.deleteTag(id);
  }

  // ------------------------------------------------------------------ triage
  snapshotMeta(ids: number[]) {
    return this.store.snapshotMeta(ids);
  }
  restoreMeta(snaps: MetaSnapshot[]) {
    this.store.restoreMeta(snaps);
  }

  // ------------------------------------------------------------------ reminders
  reminders() {
    return reminders.listReminders(this.store);
  }
  remindersForFile(fileId: number) {
    return reminders.remindersForFile(this.store, fileId);
  }
  reminderDone(key: string) {
    reminders.markDone(this.store, key);
    this.hooks.trayRefresh?.();
  }
  reminderReopen(key: string) {
    reminders.reopen(this.store, key);
    this.hooks.trayRefresh?.();
  }
  reminderSnooze(key: string, days: number) {
    reminders.snooze(this.store, key, days);
    this.hooks.trayRefresh?.();
  }
  addReminder(r: reminders.NewReminder) {
    const id = reminders.addReminder(this.store, { ...r, source: r.source ?? '手动' });
    this.hooks.trayRefresh?.();
    return id;
  }
  deleteReminder(id: number) {
    reminders.deleteReminder(this.store, id);
    this.hooks.trayRefresh?.();
  }
  /** On start and daily: date rules, then notifications for reminders that crossed a threshold. */
  dailyCheck(notify = true) {
    try {
      const s = rules.runSchedules(this.store);
      if (s.files) this.emit({ type: 'rules-ran', files: s.files, rules: s.rules, queued: s.queued });
    } catch (e: any) {
      this.emit({ type: 'error', message: `定时规则出错：${e?.message ?? e}` });
    }
    const items = reminders.listReminders(this.store);
    const fresh = reminders.pendingNotifications(items, reminders.loadStates(this.store));
    const attention = items.filter(reminders.isAttention);
    // One summary per day (on start or when the date rolls over), plus any reminder that newly crossed a threshold.
    const today = reminders.ymd();
    const daily = attention.length > 0 && this.store.getKv('reminders_notified_day') !== today;
    const show = daily ? attention : fresh;
    if (show.length && notify && this.store.getConfig().notifyReminders !== false) {
      const first = show[0];
      const body = show.length === 1 ? `${first.title}\n${reminders.reminderText(first)}` : `${first.title}，${reminders.reminderText(first)}\n共 ${show.length} 项到期提醒，打开素库查看`;
      this.hooks.notify?.('文枢 · 到期提醒', body);
    }
    if (daily) this.store.setKv('reminders_notified_day', today);
    if (fresh.length) reminders.markNotified(this.store, fresh);
    if (show.length) this.emit({ type: 'reminders', count: attention.length });
    this.store.save();
    return show.length;
  }

  // ------------------------------------------------------------------ rules
  listRules() {
    return rules.listRules(this.store);
  }
  saveRule(r: rules.NewRule) {
    return rules.saveRule(this.store, r);
  }
  deleteRule(id: number) {
    rules.deleteRule(this.store, id);
  }
  setRuleEnabled(id: number, enabled: boolean) {
    rules.setRuleEnabled(this.store, id, enabled);
  }
  dryRunRule(r: rules.NewRule) {
    const errs = rules.validateRule(r, rules.evalContext(this.store));
    if (errs.length) throw new Error(errs.join('；'));
    return rules.dryRun(this.store, { ...r, id: r.id ?? 0 } as rules.Rule, { limit: 300 });
  }
  applyRule(id: number) {
    const res = rules.applyToExisting(this.store, id);
    this.store.save();
    return res;
  }
  ruleLog() {
    return rules.listRuleLog(this.store);
  }
  undoRuleLog(id: number) {
    return rules.undoRuleLog(this.store, id);
  }
  ruleTemplates() {
    return rules.ruleTemplates(this.store.listFields());
  }
  organizeQueue() {
    return rules.listQueue(this.store);
  }
  clearOrganizeQueue(ids?: number[]) {
    rules.clearQueue(this.store, ids);
  }

  // ------------------------------------------------------------------ social publishing
  listPublish(f: Parameters<typeof publish.listPublish>[1] = {}) {
    return publish.listPublish(this.store, f);
  }
  savePublish(r: publish.NewPublishRecord) {
    return publish.savePublish(this.store, r);
  }
  savePublishBatch(
    base: publish.NewPublishRecord,
    targets: { accountId?: number | null; platform?: string; account?: string; brand?: string }[],
  ) {
    return publish.savePublishBatch(this.store, base, targets);
  }
  setPublishStatus(id: number, status: publish.PublishStatus) {
    publish.setPublishStatus(this.store, id, status, reminders.ymd());
  }
  setPublishDate(id: number, date: string) {
    return publish.setPublishDate(this.store, id, date);
  }
  deletePublish(id: number) {
    publish.deletePublish(this.store, id);
  }
  calendarMonth(month: string) {
    return publish.calendarMonth(this.store, month);
  }
  staleSocialAccounts(staleDays = 14) {
    return publish.accountLastPublished(this.store, staleDays, reminders.ymd());
  }

  // ------------------------------------------------------------------ content index / OCR
  setRootContentMode(id: number, mode: ContentMode) {
    this.store.updateRoot(id, { contentMode: mode });
    if (mode === 'off') {
      // Turning it off forgets the extracted text of this folder (the files are untouched).
      const ids = this.store.all<{ id: number }>('SELECT id FROM files WHERE root_id = ?', [id]).map((r) => Number(r.id));
      this.content?.remove(ids);
      this.store.run('UPDATE files SET text_status = NULL WHERE root_id = ?', [id]);
    }
    this.kickContent();
  }

  private pendingSql(kinds: ('doc' | 'pdf' | 'image')[]) {
    const exts = new Set<string>();
    if (kinds.includes('doc')) DOC_EXT.forEach((e) => exts.add(e));
    if (kinds.includes('pdf')) PDF_EXT.forEach((e) => exts.add(e));
    if (kinds.includes('image')) OCR_IMAGE_EXT.forEach((e) => exts.add(e));
    const list = [...exts].map((e) => `'${e}'`).join(',');
    return `FROM files f JOIN roots r ON r.id = f.root_id WHERE r.online = 1 AND r.content_mode IN ('text', 'ocr') AND f.text_status IS NULL
      AND (lower(f.ext) IN (${list})) AND (r.content_mode = 'ocr' OR lower(f.ext) NOT IN (${OCR_IMAGE_EXT.map((e) => `'${e}'`).join(',')}))`;
  }

  /** Progress per folder for the status bar and settings. */
  contentStatus() {
    const roots = this.store.listRoots().filter((r) => r.contentMode !== 'off');
    const per = roots.map((r) => {
      const exts = eligibleExts(r.contentMode).map((e) => `'${e}'`).join(',');
      const row = this.store.get<Record<string, number>>(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN text_status IS NOT NULL THEN 1 ELSE 0 END) AS done, SUM(CASE WHEN text_status = 'ok' THEN 1 ELSE 0 END) AS ok,
         SUM(CASE WHEN text_status = 'error' THEN 1 ELSE 0 END) AS errors FROM files WHERE root_id = ? AND lower(ext) IN (${exts})`,
        [r.id],
      )!;
      return { rootId: r.id, label: r.label, mode: r.contentMode, total: Number(row.total), done: Number(row.done ?? 0), ok: Number(row.ok ?? 0), errors: Number(row.errors ?? 0) };
    });
    const total = per.reduce((a, b) => a + b.total, 0);
    const done = per.reduce((a, b) => a + b.done, 0);
    return { roots: per, total, done, paused: this.contentPaused, current: this.lastContent && Date.now() - this.lastContent.at < 120000 ? this.lastContent.name : null, indexed: this.content?.count() ?? 0 };
  }

  pauseContent(paused: boolean) {
    this.contentPaused = paused;
    if (!paused) this.kickContent();
    this.emit({ type: 'content-progress', ...this.contentStatus() });
  }

  /** Start background extraction: Office/text here, PDFs and images in the OCR window. */
  kickContent() {
    if (!this.content || this.contentPaused) return;
    void this.docLoop();
    const n = Number(this.store.get<{ n: number }>(`SELECT COUNT(*) AS n ${this.pendingSql(['pdf', 'image'])}`)!.n);
    if (n > 0) this.hooks.ensureOcr?.();
  }

  private async docLoop() {
    if (this.docLoopRunning) return;
    this.docLoopRunning = true;
    try {
      for (;;) {
        if (this.contentPaused || !this.content) break;
        const rows = this.store.all<{ id: number; path: string; ext: string; name: string }>(`SELECT f.id, f.path, f.ext, f.name ${this.pendingSql(['doc'])} LIMIT 20`);
        if (!rows.length) break;
        for (const r of rows) {
          let status = 'ok';
          try {
            const text = await extractDocText(String(r.path), String(r.ext));
            if (text) {
              this.content.set(Number(r.id), text, 'text');
              this.store.run('UPDATE files SET text_status = ?, text_at = ? WHERE id = ?', ['ok', Date.now(), r.id]);
              this.onContentIndexed(Number(r.id), text, 'text');
            } else {
              status = 'empty';
              this.store.run('UPDATE files SET text_status = ?, text_at = ? WHERE id = ?', [status, Date.now(), r.id]);
            }
          } catch (e: any) {
            status = e?.message === 'too-large' ? 'skipped' : 'error';
            this.store.run('UPDATE files SET text_status = ?, text_at = ? WHERE id = ?', [status, Date.now(), r.id]);
          }
          this.lastContent = { id: Number(r.id), name: String(r.name), at: Date.now() };
          // Stay out of the way of the UI.
          await new Promise((res) => setTimeout(res, 15));
        }
        this.emit({ type: 'content-progress', ...this.contentStatus() });
      }
    } finally {
      this.docLoopRunning = false;
    }
  }

  private onContentIndexed(id: number, text: string, method: string) {
    try {
      const f = this.store.getFile(id);
      if (!f || !text.trim()) return;
      let touched = false;
      const existingSug = new Set(this.store.getSuggestions(id).map((s) => s.fieldId));
      const textSugs = extractFieldSuggestionsFromText(text, this.store.listFields(), method === 'ocr' ? 'OCR 识别' : '文档文字')
        .filter((s) => !existingSug.has(s.fieldId));
      if (textSugs.length) {
        this.store.setSuggestions(id, textSugs);
        touched = true;
      }
      if (!f.category && !f.suggestedCategory) {
        const cls = classifyFromText(text, f.ext, this.store.getConfig().categoryRules);
        if (cls.category) {
          this.store.run('UPDATE files SET suggested_category = ? WHERE id = ?', [cls.category, id]);
          touched = true;
        }
      }
      const sum = rules.runTrigger(this.store, 'contentIndexed', [id]);
      if (sum.files > 0) {
        touched = true;
        this.emit({ type: 'rules-ran', files: sum.files, rules: sum.rules, queued: sum.queued });
      }
      if (touched) {
        this.store.save();
        this.emit({ type: 'index-changed', updated: 1 });
      }
    } catch (e: any) {
      this.emit({ type: 'error', message: `正文联动规则出错：${e?.message ?? e}` });
    }
  }

  /** Jobs for the OCR window: PDFs (text layer, OCR for scans when allowed) and images (OCR folders only). */
  contentJobs(limit = 1) {
    if (this.contentPaused || !this.content) return [];
    const now = Date.now();
    for (const [id, at] of this.contentRunning) if (now - at > 10 * 60000) this.contentRunning.delete(id);
    const busy = [...this.contentRunning.keys()];
    const rows = this.store.all<{ id: number; ext: string; name: string; size: number; mode: string }>(
      `SELECT f.id, f.ext, f.name, f.size, r.content_mode AS mode ${this.pendingSql(['pdf', 'image'])} ${busy.length ? `AND f.id NOT IN (${busy.join(',')})` : ''} ORDER BY f.added_at DESC LIMIT ?`,
      [limit],
    );
    return rows.map((r) => {
      this.contentRunning.set(Number(r.id), now);
      return { id: Number(r.id), ext: String(r.ext).toLowerCase(), name: String(r.name), size: Number(r.size), kind: contentJobKind(String(r.ext), r.mode as ContentMode), ocr: r.mode === 'ocr' };
    });
  }

  /** Result from the OCR window. */
  saveContentResult(id: number, res: { text?: string; method?: string; status: string }) {
    this.contentRunning.delete(id);
    if (!this.store.get('SELECT 1 FROM files WHERE id = ?', [id])) return false;
    const text = res.status === 'ok' ? (res.text ?? '') : '';
    const method = res.method ?? 'ocr';
    if (res.status === 'ok' && text.trim()) this.content?.set(id, text, method);
    const status = res.status === 'ok' && !text.trim() ? 'empty' : res.status;
    this.store.run('UPDATE files SET text_status = ?, text_at = ? WHERE id = ?', [status, Date.now(), id]);
    if (res.status === 'ok' && text.trim()) this.onContentIndexed(id, text, method);
    const f = this.store.get<{ name: string }>('SELECT name FROM files WHERE id = ?', [id]);
    this.lastContent = { id, name: String(f?.name ?? ''), at: Date.now() };
    this.emit({ type: 'content-progress', ...this.contentStatus() });
    return true;
  }

  getFileText(id: number) {
    const t = this.content?.get(id);
    const f = this.store.get<{ text_status: string | null }>('SELECT text_status FROM files WHERE id = ?', [id]);
    return { status: f?.text_status ?? null, text: t?.text ?? '', method: t?.method ?? '' };
  }

  /** Re-run extraction for one file (e.g. after OCR failed). */
  redoContent(id: number) {
    this.content?.remove([id]);
    this.store.run('UPDATE files SET text_status = NULL WHERE id = ?', [id]);
    this.kickContent();
  }

  /** First part of a text file for the quick preview (UTF-8 / GBK). */
  previewText(id: number) {
    const f = this.store.getFile(id);
    if (!f) throw new Error('文件不存在');
    if (!fs.existsSync(f.path)) throw new Error('原文件不可访问');
    const fd = fs.openSync(f.path, 'r');
    try {
      const buf = Buffer.alloc(Math.min(TEXT_PREVIEW_BYTES, fs.fstatSync(fd).size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return { text: decodeTextPreview(buf), truncated: f.size > TEXT_PREVIEW_BYTES };
    } finally {
      fs.closeSync(fd);
    }
  }
  previewTable(id: number) {
    const f = this.store.getFile(id);
    if (!f) throw new Error('文件不存在');
    if (!fs.existsSync(f.path)) throw new Error('原文件不可访问');
    const st = fs.statSync(f.path);
    if (st.size > 25 * 1024 * 1024) throw new Error('表格超过 25MB，请用默认程序打开');
    return parseSpreadsheetPreview(new Uint8Array(fs.readFileSync(f.path)), f.ext);
  }

  // ------------------------------------------------------------------ password vault
  private vaultFileDefault() {
    return this.store.getConfig().vaultPath || path.join(this.paths.userData, '素库密码库.kdbx');
  }
  vaultStatus() {
    if (!this.vault.file) this.vault.file = this.vaultFileDefault();
    return { ...this.vault.status(), idleMinutes: this.store.getConfig().vaultIdleMinutes ?? 5, clipboardSeconds: this.store.getConfig().vaultClipboardSeconds ?? 30 };
  }
  async vaultPickFile(mode: 'create' | 'open') {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (mode === 'create') {
      const r = await dialog.showSaveDialog(win, { title: '新建密码库文件', defaultPath: this.vaultFileDefault(), filters: [{ name: 'KeePass 密码库', extensions: ['kdbx'] }] });
      return r.canceled ? null : r.filePath ?? null;
    }
    const r = await dialog.showOpenDialog(win, { title: '打开 KeePass 密码库', properties: ['openFile'], filters: [{ name: 'KeePass 密码库', extensions: ['kdbx'] }] });
    return r.canceled ? null : r.filePaths[0] ?? null;
  }
  async vaultCreate(file: string, master: string) {
    await this.vault.create(file, master);
    this.store.setConfig({ vaultPath: file });
    return this.vaultStatus();
  }
  async vaultOpen(file: string | null, master: string) {
    const f = file || this.vaultFileDefault();
    await this.vault.open(f, master);
    this.store.setConfig({ vaultPath: f });
    return this.vaultStatus();
  }
  vaultLock(auto = false) {
    const was = this.vault.unlocked;
    this.vault.lock();
    if (was) this.emit({ type: 'vault-locked', auto });
  }
  /** Called every few seconds by main: lock after the idle timeout. */
  vaultIdleCheck() {
    const mins = this.store.getConfig().vaultIdleMinutes ?? 5;
    if (this.vault.unlocked && Date.now() - this.vault.lastActivity > mins * 60000) {
      this.vaultLock(true);
      return true;
    }
    return false;
  }
  /** The user is working in the vault page (keeps it from idle-locking). */
  vaultTouch() {
    if (this.vault.unlocked) this.vault.touch();
  }
  vaultList(q = '') {
    return this.vault.list(q);
  }
  vaultGet(uuid: string) {
    const e = this.vault.get(uuid);
    const files = e.linkedFiles.map((id) => this.store.getFile(id)).filter(Boolean).map((f) => ({ id: f!.id, name: f!.name }));
    return { ...e, files };
  }
  vaultReveal(uuid: string) {
    return this.vault.reveal(uuid);
  }
  async vaultSave(entry: EntryInput) {
    return this.vault.upsert(entry);
  }
  async vaultDelete(uuid: string) {
    await this.vault.remove(uuid);
  }
  async vaultChangeMaster(oldPw: string, newPw: string) {
    await this.vault.changeMaster(oldPw, newPw);
  }
  /** Copy a field to the clipboard and clear it after N seconds if it still holds the secret. */
  async vaultCopy(uuid: string, field: 'Password' | 'UserName' | 'URL' = 'Password') {
    const value = this.vault.reveal(uuid, field);
    for (let i = 0; i < 4; i++) {
      await clipboard.writeText(value);
      if ((await clipboard.readText()) === value) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    if (field !== 'Password') return 0;
    const secs = Math.max(5, Math.min(300, this.store.getConfig().vaultClipboardSeconds ?? 30));
    if (this.clipTimer) clearTimeout(this.clipTimer);
    this.clipSecret = value;
    this.clipTimer = setTimeout(() => void this.clearClipboard(), secs * 1000);
    return secs;
  }
  async clearClipboard() {
    if (this.clipTimer) clearTimeout(this.clipTimer);
    this.clipTimer = null;
    const secret = this.clipSecret;
    this.clipSecret = null;
    if (secret === null) return;
    try {
      if ((await clipboard.readText()) === secret) clipboard.clear();
    } catch {
      clipboard.clear();
    }
  }
  /** On quit: never leave a copied password behind. */
  clearClipboardOnQuit() {
    if (this.clipSecret !== null) clipboard.clear();
    this.clipSecret = null;
  }
  vaultGenerate(opts: Partial<GenOptions> = {}) {
    return generatePassword({ ...DEFAULT_GEN, ...opts });
  }
  vaultStrength(pw: string) {
    return passwordStrength(pw);
  }
  vaultForFile(fileId: number) {
    return this.vault.entriesForFile(fileId);
  }

  // ================================================================== v0.4
  // ------------------------------------------------------------------ AI model (optional, off by default)
  private aiConfig(): AiConfig {
    return normalizeAiConfig(this.store.getConfig().ai);
  }
  private aiKeys(): KeyStore {
    const none: Crypt = { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' };
    return new KeyStore(path.join(this.paths.userData, 'ai-key.bin'), this.hooks.crypt ?? none);
  }
  /** The one gate to the network: throws unless the owner switched AI on and filled in endpoint and model. */
  private aiChat(): ChatFn {
    const c = this.aiConfig();
    if (!aiReady(c)) throw new AiError('AI 未开启。请先在 设置 → AI 模型 里填写并打开', 'off');
    const key = this.aiKeys().get();
    const timeoutMs = isLoopback(c.baseUrl) ? 240_000 : 120_000;
    return (messages) => chat({ baseUrl: c.baseUrl, model: c.model, key, messages, timeoutMs });
  }
  aiStatus() {
    const config = this.aiConfig();
    const keys = this.aiKeys();
    return { config, ready: aiReady(config), problem: config.baseUrl || config.model ? validateAiConfig(config) : null, hasKey: keys.has(), encryption: keys.canEncrypt(), local: isLoopback(config.baseUrl) };
  }
  aiSaveConfig(patch: Partial<AiConfig>) {
    const c = normalizeAiConfig({ ...this.aiConfig(), ...patch });
    const problem = validateAiConfig(c);
    // Half-filled settings can be saved while it is off; switching it on needs a usable endpoint and model.
    if (c.enabled && problem) throw new Error(problem);
    this.store.setConfig({ ai: c });
    return this.aiStatus();
  }
  aiSetKey(key: string) {
    this.aiKeys().set(key);
    return this.aiStatus();
  }
  aiClearKey() {
    this.aiKeys().clear();
    return this.aiStatus();
  }
  /** 「测试连接」: one short fixed sentence to the endpoint as typed (works before switching AI on). No file content is sent. */
  async aiTest(patch: Partial<AiConfig> = {}, typedKey = '') {
    const c = normalizeAiConfig({ ...this.aiConfig(), ...patch });
    const problem = validateAiConfig(c);
    if (problem) throw new Error(problem);
    const t0 = Date.now();
    const timeoutMs = isLoopback(c.baseUrl) ? 240_000 : 30_000;
    const reply = await chat({ baseUrl: c.baseUrl, model: c.model, key: typedKey.trim() || this.aiKeys().get(), messages: [{ role: 'user', content: '请只回复两个字：收到' }], maxTokens: 20, timeoutMs });
    return { ms: Date.now() - t0, reply: reply.trim().slice(0, 60), model: c.model };
  }
  async aiListModels(draft?: { baseUrl?: string }, typedKey = ''): Promise<string[]> {
    const baseUrl = String(draft?.baseUrl ?? this.aiConfig().baseUrl ?? '').trim();
    if (!baseUrl) throw new Error('请先填写接口地址');
    const c = normalizeAiConfig({ ...this.aiConfig(), baseUrl, model: 'probe' });
    const problem = validateAiConfig(c);
    if (problem) throw new Error(problem);
    return listModels(c.baseUrl, typedKey.trim() || this.aiKeys().get());
  }

  private fileAnalysisInputs(fileIds: number[]): { inputs: FileAnalysisInput[]; skipped: number } {
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const raw of fileIds ?? []) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
      if (ids.length >= 50) break;
    }
    const inputs: FileAnalysisInput[] = [];
    let skipped = Math.max(0, (fileIds?.length ?? 0) - ids.length);
    for (const id of ids) {
      const f = this.store.getFile(id);
      const root = f ? this.store.getRoot(f.rootId) : undefined;
      if (!f || !root || !root.online || !fs.existsSync(f.path)) {
        skipped += 1;
        continue;
      }
      const thumbPath = path.join(this.paths.thumbs, `${f.id}.jpg`);
      const textSnippet = f.textStatus === 'ok' ? (this.content?.get(f.id)?.text ?? '') : '';
      inputs.push({
        id: f.id,
        name: f.name,
        path: f.path,
        relPath: f.relPath,
        ext: f.ext,
        kind: f.kind,
        size: f.size,
        category: f.category,
        rootId: f.rootId,
        rootLabel: root.label,
        rootMode: root.mode,
        note: f.note,
        tags: f.tags,
        textSnippet,
        thumbPath: fs.existsSync(thumbPath) ? thumbPath : undefined,
      });
    }
    return { inputs, skipped };
  }

  aiFileAnalyzePreview(fileIds: number[]): { files: FileAnalysisPreviewItem[]; skipped: number; isLocal: boolean } {
    const { inputs, skipped } = this.fileAnalysisInputs(fileIds);
    const files: FileAnalysisPreviewItem[] = inputs.map((f) => {
      const ctx = buildFileContext(f, { includeImages: true });
      return {
        id: f.id,
        name: f.name,
        kind: f.kind,
        rootId: f.rootId,
        rootLabel: f.rootLabel,
        rootMode: f.rootMode,
        hasText: ctx.text.length > 0,
        hasImage: !!ctx.imageDataUrl,
      };
    });
    return { files, skipped, isLocal: isLoopback(this.aiConfig().baseUrl) };
  }

  async aiAnalyzeFiles(fileIds: number[], opts: { includeImages?: boolean } = {}): Promise<FileAnalysisBatchResult> {
    const send = this.aiChat();
    const { inputs } = this.fileAnalysisInputs(fileIds);
    if (!inputs.length) throw new Error('没有可分析的在线文件');
    const c = this.aiConfig();
    return runFileAnalysisBatch(inputs, this.store.getConfig().categories, send, {
      includeImages: opts.includeImages,
      local: isLoopback(c.baseUrl),
      onProgress: (done, total, currentName) => this.emit({ type: 'file-ai-progress', done, total, currentName }),
    });
  }

  aiApplyFileAnalyses(items: ApplyFileAnalysisItem[]): { applied: number; queued: number; rootIds: number[] } {
    const res = applyFileAnalyses(this.store, items ?? []);
    if (res.applied > 0 || res.queued > 0) {
      this.emit({ type: 'index-changed', added: 0 });
      this.hooks.trayRefresh?.();
    }
    return res;
  }

  // ------------------------------------------------------------------ knowledge base
  kbList(filter: kb.KbFilter = {}) {
    return { entries: kb.listEntries(this.store, filter), counts: kb.kbCounts(this.store), types: kb.kbTypes(this.store) };
  }
  kbGet(id: number) {
    return kb.getEntry(this.store, id);
  }
  kbSave(input: kb.KbEntryInput) {
    return kb.saveEntry(this.store, input);
  }
  kbDelete(id: number) {
    kb.deleteEntry(this.store, id);
  }
  /** 「确认仍然有效」 */
  kbConfirm(id: number) {
    return kb.confirmEntry(this.store, id);
  }
  kbUseLatest(sourceId: number) {
    return kb.useLatestVersion(this.store, sourceId);
  }
  kbForFile(fileId: number) {
    return kb.entriesForFile(this.store, fileId);
  }
  kbAddType(name: string) {
    return kb.addKbType(this.store, name);
  }
  kbRemoveType(name: string) {
    return kb.removeKbType(this.store, name);
  }
  kbDraftConfirm(id: number) {
    return kb.confirmDraft(this.store, id);
  }
  async kbSourceDiff(entryId: number): Promise<kb.SourceDiff[]> {
    const entry = kb.getEntry(this.store, entryId);
    if (!entry) throw new Error('这条知识不存在');
    const out: kb.SourceDiff[] = [];
    for (const s of entry.sources) {
      if (s.state !== 'changed' && s.state !== 'newer') continue;
      const targetId = s.latest?.id ?? s.fileId;
      if (!targetId) continue;
      let text = this.content?.get(targetId)?.text ?? '';
      if (!text.trim()) {
        const f = this.store.getFile(targetId);
        if (f && fs.existsSync(f.path)) {
          try {
            text = await extractDocText(f.path, f.ext);
          } catch {
            text = '';
          }
        }
      }
      const diff = kb.computeSourceDiff(s.snippet, text, entry.question);
      out.push({
        sourceId: s.id,
        fileId: s.fileId ?? targetId,
        fileName: s.fileName,
        latestFileId: s.latest?.id ?? null,
        latestFileName: s.latest?.name ?? s.fileName,
        oldSnippet: s.snippet,
        matchedPassage: diff.matchedPassage,
        line: diff.line,
        changedNums: diff.changedNums,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        noText: !text.trim(),
      });
    }
    return out;
  }
  async kbAiReconcile(entryId: number): Promise<ReconcileProposal> {
    const entry = kb.getEntry(this.store, entryId);
    if (!entry) throw new Error('这条知识不存在');
    const send = this.aiChat();
    const diffs = await this.kbSourceDiff(entryId);
    const payload = diffs
      .filter((d) => !d.noText)
      .map((d) => ({
        sourceIndex: entry.sources.findIndex((s) => s.id === d.sourceId) + 1,
        fileName: d.latestFileName || d.fileName,
        oldSnippet: d.oldSnippet,
        newPassage: d.matchedPassage,
        line: d.line,
      }));
    if (!payload.length) {
      throw new Error('发生变化的出处文件尚未提取到可比对的正文，请先在 设置 → 文件夹 开启文字搜索并扫描');
    }
    const reply = await send(reconcileMessages({ question: entry.question, answer: entry.answer }, payload));
    return parseReconcileReply(reply, payload);
  }

  /** 问答 without AI: best-matching entries, then passages of file text. */
  kbAsk(question: string) {
    return ask(this.store, this.content, String(question ?? ''));
  }
  /** 「AI 回答」: only from what kbAsk found; the model is not called when that is nothing. */
  async kbAiAnswer(question: string) {
    const send = this.aiChat();
    return runAnswer(ask(this.store, this.content, String(question ?? '')), this.aiConfig().budgetChars, send);
  }

  private draftFiles(scope: DraftScope): { files: DraftFile[]; noText: number } {
    let rows: { id: number; name: string; path: string; text_status: string | null }[] = [];
    const cols = 'SELECT f.id, f.name, f.path, f.text_status FROM files f';
    if (scope.kind === 'files') {
      const ids = (scope.ids ?? []).filter((n) => Number.isInteger(n)).slice(0, 200);
      if (ids.length) rows = this.store.all(`${cols} WHERE f.id IN (${ids.map(() => '?').join(',')}) ORDER BY f.mtime DESC`, ids);
    } else if (scope.kind === 'root') rows = this.store.all(`${cols} WHERE f.root_id = ? ORDER BY f.mtime DESC LIMIT 400`, [scope.rootId]);
    else rows = this.store.all(`${cols} WHERE f.category = ? ORDER BY f.mtime DESC LIMIT 400`, [scope.category]);
    const files: DraftFile[] = [];
    let noText = 0;
    for (const r of rows) {
      const text = r.text_status === 'ok' ? this.content?.get(Number(r.id))?.text ?? '' : '';
      if (text.trim()) files.push({ id: Number(r.id), name: String(r.name), path: String(r.path), text });
      else noText++;
    }
    return { files, noText };
  }
  /** What 「AI 起草」 would send for a scope — shown to the owner before anything leaves the computer. */
  kbDraftScope(scope: DraftScope) {
    const { files, noText } = this.draftFiles(scope);
    const budget = this.aiConfig().budgetChars;
    const batches = draftBatches(files, budget);
    const sent = batches.slice(0, MAX_BATCHES).flat();
    return {
      files: sent.map((f) => ({ id: f.id, name: f.name, chars: Math.min(f.text.trim().length, PER_FILE_CHARS), total: f.text.trim().length })),
      chars: sent.reduce((a, f) => a + Math.min(f.text.trim().length, PER_FILE_CHARS), 0),
      requests: Math.min(batches.length, MAX_BATCHES),
      skipped: batches.slice(MAX_BATCHES).flat().length,
      noText,
    };
  }
  /** 「AI 起草」: proposals become drafts under 待确认; nothing enters the knowledge base until confirmed. */
  async kbAiDraft(scope: DraftScope) {
    const send = this.aiChat();
    const { files, noText } = this.draftFiles(scope);
    if (!files.length) throw new Error('选的文件里没有提取到文字。请先在 设置 → 文件夹 里给文件夹打开「文字搜索」，等识别完成后再起草');
    const run = await runDraft(files, kb.kbTypes(this.store), this.aiConfig().budgetChars, send, (done, total) => this.emit({ type: 'kb-draft-progress', done, total }));
    if (run.requests > 0 && run.badReplies === run.requests) throw new AiError('AI 的回答格式不对（没有按要求输出），没有得到草稿。可以再试一次，或换一个模型', 'bad');
    const have = new Set(this.store.all<{ question: string }>('SELECT question FROM kb_entries').map((r) => String(r.question)));
    let created = 0;
    let duplicates = 0;
    for (const p of run.proposals) {
      if (have.has(p.question)) {
        duplicates++;
        continue;
      }
      have.add(p.question);
      kb.saveEntry(this.store, proposalToInput(p));
      created++;
    }
    this.store.save();
    return { created, duplicates, droppedClaims: run.droppedClaims, droppedEntries: run.droppedEntries, filesSent: run.filesSent, filesSkipped: run.filesSkipped, requests: run.requests, badReplies: run.badReplies, noText };
  }

  /** How many entries an export with these options contains (and how many 个人 entries the checkbox would add). */
  kbExportPreview(opts: HandbookOptions = {}) {
    const list = selectForHandbook(this.store, opts);
    const withPersonal = selectForHandbook(this.store, { ...opts, includePersonal: true });
    return { total: list.length, stale: list.filter((e) => e.stale).length, personal: withPersonal.filter((e) => e.owner === 'personal').length };
  }
  /** 导出岗位手册 as Word or Markdown. */
  async kbExport(format: 'docx' | 'md', opts: HandbookOptions = {}, target?: string) {
    let file = target;
    if (!file) {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const r = await dialog.showSaveDialog(win, {
        title: '导出岗位手册', defaultPath: `岗位手册-${stamp().slice(0, 8)}.${format}`,
        filters: [format === 'docx' ? { name: 'Word 文档', extensions: ['docx'] } : { name: 'Markdown 文本', extensions: ['md'] }],
      });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
    }
    const book = buildHandbook(this.store, opts);
    if (!book.total) throw new Error('没有符合条件的知识条目，没什么可导出的');
    if (format === 'docx') {
      const out = await handbookDocx(book);
      fs.writeFileSync(file, out.buffer);
      return { file, total: book.total, stale: book.stale, paragraphs: out.paragraphs, tables: out.tables };
    }
    fs.writeFileSync(file, handbookMarkdown(book), 'utf8');
    return { file, total: book.total, stale: book.stale, paragraphs: 0, tables: 0 };
  }

  // ================================================================== v0.5 (PRD v5 Batch 1)
  // ------------------------------------------------------------------ desktop entry & daily summary
  dailySummary(): DailySummary {
    return buildDailySummary(this.store, { backupsDir: this.paths.backups, userDataDir: this.paths.userData });
  }

  /** Index a single file into the inbox without moving, copying, or renaming the original file. */
  async inboxFromPath(filePath: string) {
    const raw = String(filePath ?? '').trim();
    if (!raw) throw new Error('文件路径不能为空');
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs)) throw new Error(`找不到要收进素库的文件：${abs}`);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error('请选择文件（如需关联整个文件夹请点「添加文件夹」）');

    const existing =
      this.store.getFileByPath(abs) ??
      (process.platform === 'win32'
        ? (() => {
            const row = this.store.get<{ id: number }>('SELECT id FROM files WHERE lower(path) = lower(?)', [abs]);
            return row ? this.store.getFile(Number(row.id)) : undefined;
          })()
        : undefined);
    if (existing) {
      if (existing.status !== 'inbox') {
        this.store.sendToInbox(existing.id, existing.inboxReason || '右键收进素库');
        this.store.save();
        this.emit({ type: 'index-changed', added: 0 });
      }
      this.hooks.trayRefresh?.();
      return { file: this.store.getFile(existing.id)!, added: false };
    }

    const extDir = externalInboxDir(this.paths.userData);
    const roots = this.store.listRoots();
    const inside = roots.find((r) => !sameFsPath(r.path, extDir) && isInside(r.path, abs));
    if (inside) {
      const res = await scanRoot(this.store, inside, { paths: [abs] });
      this.afterScan(res.newIds, res.updatedIds);
      const addedRow = this.store.getFileByPath(abs) ?? (res.newIds[0] ? this.store.getFile(res.newIds[0]) : undefined);
      if (addedRow && addedRow.status !== 'inbox') {
        this.store.sendToInbox(addedRow.id, '右键收进素库');
      }
      this.store.save();
      this.emit({ ...res, type: 'index-changed' });
      this.hooks.trayRefresh?.();
      if (!addedRow) throw new Error(`无法收录文件：${abs}`);
      return { file: this.store.getFile(addedRow.id)!, added: res.added > 0 };
    }

    // Outside all registered roots: record under a dedicated readonly holder root without moving the file.
    fs.mkdirSync(extDir, { recursive: true });
    let extRoot = roots.find((r) => sameFsPath(r.path, extDir));
    if (!extRoot) {
      extRoot = this.store.addRoot(extDir, 'readonly', '桌面与右键收进', 'off');
    }
    const size = st.size;
    const mtime = Math.round(st.mtimeMs);
    let hash: string | null = null;
    try {
      hash = await partialHash(abs, size);
    } catch {
      /* unreadable now */
    }
    const name = path.basename(abs);
    const kind = kindOf(name);
    const cls = classify(abs, this.store.getConfig().categoryRules);
    let dims: { width: number; height: number } | null = null;
    if (kind === 'image') dims = await imageSize(abs);
    const now = Date.now();
    this.store.run(
      `INSERT INTO files (root_id, path, rel_path, name, ext, kind, size, mtime, hash_partial, width, height, suggested_category, status, inbox_reason, original_name, added_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'inbox', '右键收进素库', ?, ?)`,
      [extRoot.id, abs, name, name, extOf(name), kind, size, mtime, hash, dims?.width ?? null, dims?.height ?? null, cls.category, name, now],
    );
    const id = this.store.lastId();
    const sugg = extractFieldSuggestions(abs, this.store.listFields());
    if (sugg.length) this.store.setSuggestions(id, sugg);
    this.afterScan([id], []);
    if (this.store.getFile(id)?.status !== 'inbox') {
      this.store.sendToInbox(id, '右键收进素库');
    }
    this.store.save();
    this.emit({ type: 'index-changed', added: 1 });
    this.hooks.trayRefresh?.();
    return { file: this.store.getFile(id)!, added: true };
  }

  quickSearch(q: string) {
    const keyword = String(q ?? '').trim();
    if (!keyword) {
      return {
        files: this.store.query({ sort: 'added_desc', limit: 6 }),
        kb: kb.listEntries(this.store, { status: 'active' }).slice(0, 4),
      };
    }
    return {
      files: this.store.query({ q: keyword, limit: 10 }),
      kb: kb.listEntries(this.store, { q: keyword, status: 'active' }).slice(0, 6),
    };
  }
  quickSearchShow() {
    this.hooks.quickSearchShow?.();
  }
  quickSearchHide() {
    this.hooks.quickSearchHide?.();
  }
  quickSearchToggle() {
    this.hooks.quickSearchToggle?.();
  }
  quickSearchStatus() {
    const cfg = this.store.getConfig();
    return this.hooks.quickSearchStatus?.() ?? {
      enabled: cfg.quickSearchEnabled !== false,
      shortcut: cfg.quickSearchShortcut || 'Alt+Space',
      registered: false,
      error: null,
    };
  }
  quickSearchOpenKb(entryId: number) {
    this.hooks.quickSearchOpenKb?.(entryId);
  }
  quickSearchOpenFileInApp(fileId: number, fileName?: string) {
    this.hooks.quickSearchOpenFileInApp?.(fileId, fileName);
  }
  shellMenuStatus(): ShellMenuStatus {
    return this.hooks.shellMenuStatus?.() ?? { supported: process.platform === 'win32', enabled: false, command: '' };
  }
  setShellMenuEnabled(enabled: boolean): ShellMenuStatus {
    return this.hooks.setShellMenuEnabled?.(enabled) ?? {
      supported: process.platform === 'win32',
      enabled: false,
      command: '',
      error: '未接入资源管理器右键菜单服务',
    };
  }
  loginItemStatus(): LoginItemStatus {
    return this.hooks.loginItemStatus?.() ?? {
      supported: process.platform === 'win32' || process.platform === 'darwin',
      enabled: false,
    };
  }
  setLoginItemEnabled(enabled: boolean): LoginItemStatus {
    return this.hooks.setLoginItemEnabled?.(enabled) ?? {
      supported: process.platform === 'win32' || process.platform === 'darwin',
      enabled: false,
      error: '未接入开机自启服务',
    };
  }

  // ------------------------------------------------------------------ worklog & onboarding
  worklog(opts: WorkLogOptions = {}) {
    return buildWorkLog(this.store, opts);
  }
  worklogReport(opts: WorkLogOptions = {}) {
    return buildWeeklyReportMarkdown(buildWorkLog(this.store, opts));
  }
  async exportWorklogReport(opts: WorkLogOptions = {}, target?: string) {
    const res = buildWorkLog(this.store, opts);
    const md = buildWeeklyReportMarkdown(res);
    let file = target;
    if (!file) {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const prefix = res.range === 'today' ? '今日做了什么' : res.range === 'month' ? '本月做了什么' : '本周做了什么';
      const r = await dialog.showSaveDialog(win, {
        title: '导出工作日志',
        defaultPath: `${prefix}-${stamp().slice(0, 8)}.md`,
        filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
      });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, md, 'utf8');
    return { file, count: res.totalFiles };
  }
  async copyText(text: string) {
    const val = String(text ?? '');
    for (let i = 0; i < 4; i++) {
      await clipboard.writeText(val);
      if ((await clipboard.readText()) === val) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    return true;
  }

  onboardingTemplates() {
    return ONBOARDING_TEMPLATES;
  }
  onboardingQuickFolders() {
    return getQuickFolders((k) => app.getPath(k), this.store.listRoots());
  }
  onboardingPreview(folders: string[], templateId: string): Promise<OnboardingSummary> {
    return previewOnboarding(folders, templateId, this.store.listRoots());
  }
  async onboardingApply(folders: string[], templateId: string, contentMode: ContentMode = 'off'): Promise<OnboardingResult> {
    const res = await applyOnboarding(this.store, folders, templateId, contentMode);
    for (const r of res.addedRoots) await this.watchRoot(r.id);
    this.emit({ type: 'roots-changed' });
    this.kickContent();
    this.hooks.trayRefresh?.();
    return res;
  }

  // ------------------------------------------------------------------ projects (board/canvas + notes)
  listProjects(archived = false) {
    return projects.listProjects(this.store, { archived });
  }
  allProjects() {
    return projects.listProjects(this.store);
  }
  getProject(id: number) {
    return projects.getProject(this.store, id) ?? null;
  }
  createProject(name: string, description = '', fileIds: number[] = []) {
    const p = projects.createProject(this.store, name, description);
    if (fileIds.length) projects.addFilesToProject(this.store, p.id, fileIds);
    this.store.save();
    return projects.getProject(this.store, p.id)!;
  }
  updateProject(id: number, patch: { name?: string; description?: string; color?: string }) {
    return projects.updateProject(this.store, id, patch);
  }
  archiveProject(id: number, archived: boolean) {
    return projects.setArchived(this.store, id, archived);
  }
  deleteProject(id: number) {
    projects.deleteProject(this.store, id);
  }
  getBoard(id: number) {
    const b = projects.getBoard(this.store, id);
    const roots = new Map(this.store.listRoots().map((r) => [r.id, r]));
    const state: Record<number, 'ok' | 'offline' | 'missing'> = {};
    for (const f of b.files) {
      const r = roots.get(f.rootId);
      state[f.id] = !r?.online ? 'offline' : fs.existsSync(f.path) ? 'ok' : 'missing';
    }
    return { ...b, fileState: state };
  }
  saveBoard(id: number, board: Parameters<typeof projects.saveBoard>[2]) {
    return projects.saveBoard(this.store, id, board);
  }
  saveViewport(id: number, vp: Parameters<typeof projects.saveViewport>[2]) {
    projects.saveViewport(this.store, id, vp);
  }
  addToProject(projectId: number, fileIds: number[], at?: { x: number; y: number }) {
    const r = projects.addFilesToProject(this.store, projectId, fileIds, at);
    this.store.save();
    return r;
  }
  projectsForFile(fileId: number) {
    return projects.projectsForFile(this.store, fileId);
  }
  getProjectNote(id: number) {
    return projects.getNote(this.store, id);
  }
  saveProjectNote(id: number, body: string) {
    projects.saveNote(this.store, id, body);
    return projects.getNote(this.store, id);
  }
  noteFiles(id: number) {
    return projects.noteFiles(this.store, id);
  }
  searchProjects(q: string) {
    return projects.searchProjects(this.store, q);
  }
  fileIdsByPaths(paths: string[]) {
    const ids: number[] = [];
    const missing: string[] = [];
    for (const p of paths.slice(0, 500)) {
      const abs = path.resolve(p);
      const r = this.store.get<{ id: number }>('SELECT id FROM files WHERE path = ? OR lower(path) = lower(?)', [abs, abs]);
      if (r) ids.push(Number(r.id));
      else missing.push(p);
    }
    return { ids, missing };
  }
  async exportProject(id: number, opts: { thumbnails?: boolean; snapshot?: string | null } = {}, target?: string) {
    const project = projects.getProject(this.store, id);
    if (!project) throw new Error('项目不存在');
    let file = target;
    if (!file) {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const safe = project.name.replace(/[\\/:*?"<>|]/g, '_');
      const r = await dialog.showSaveDialog(win, { title: '导出项目为 Word', defaultPath: `${safe}-项目资料-${reminders.ymd()}.docx`, filters: [{ name: 'Word 文档', extensions: ['docx'] }] });
      if (r.canceled || !r.filePath) return null;
      file = r.filePath;
    }
    const board = projects.getBoard(this.store, id);
    const snap = opts.snapshot ? Buffer.from(opts.snapshot.replace(/^data:image\/\w+;base64,/, ''), 'base64') : null;
    const buf = await exportProjectDocx(
      { project, note: projects.getNote(this.store, id).body, items: board.items, edges: board.edges, files: [...board.files, ...projects.noteFiles(this.store, id).filter((f) => !board.files.some((x) => x.id === f.id))], fields: this.store.listFields(), kindLabels: KIND_LABEL as Record<string, string> },
      {
        thumbnails: !!opts.thumbnails,
        snapshot: snap,
        thumb: (fid) => {
          const t = path.join(this.paths.thumbs, `${fid}.jpg`);
          return fs.existsSync(t) ? fs.readFileSync(t) : null;
        },
      },
    );
    fs.writeFileSync(file, buf);
    return file;
  }

  // ------------------------------------------------------------------ 画布 ↔ 知识库
  kbFromCards(projectId: number, itemIds: string[]) {
    return prefillFromCards(this.store, this.content, projectId, (itemIds ?? []).map(String).slice(0, 200));
  }
  kbFromText(text: string, fileIds: number[] = [], opts: { question?: string; quote?: string } = {}) {
    const ids = [...new Set((fileIds ?? []).filter((n) => Number.isInteger(n)))].slice(0, 30);
    const rows = ids.length ? this.store.query({ ids, allVersions: true, content: false }) : [];
    const by = new Map(rows.map((r) => [r.id, r]));
    const files = ids.map((id) => by.get(id)).filter((f): f is NonNullable<typeof f> => !!f).map((f) => ({ id: f.id, name: f.name }));
    const pre = prefillFromText([String(text ?? '').slice(0, 20000)], files, this.content, [], opts.quote ? String(opts.quote).slice(0, 400) : undefined);
    return opts.question ? { ...pre, question: String(opts.question).slice(0, 200) } : pre;
  }
  kbAddToProject(projectId: number, entryIds: number[], at?: { x: number; y: number }) {
    const r = projects.addKnowledgeToProject(this.store, projectId, entryIds, at);
    this.store.save();
    return r;
  }
  projectsForEntry(entryId: number) {
    return projects.projectsForEntry(this.store, entryId);
  }
  kbQuick(q: string, limit = 8) {
    const list = kb.listEntries(this.store, { q: String(q ?? '').trim(), sort: 'updated_desc' });
    const t = String(q ?? '').trim().toLowerCase();
    const rank = (e: kb.KbEntry) => (t && e.question.toLowerCase().includes(t) ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b)).slice(0, Math.max(1, Math.min(30, limit))).map((e) => ({ id: e.id, question: e.question, type: e.type, owner: e.owner, stale: e.stale }));
  }

  // ------------------------------------------------------------------ 看板 AI（收割 / 关联 / 综合 / 发现 / 升格）
  async boardHarvestAnalyze(projectId: number, scope: boardai.HarvestScope) {
    const send = this.aiChat();
    return boardai.harvestBoardKnowledge(this.store, this.content, projectId, scope, send);
  }
  boardHarvestApply(projectId: number, items: boardai.HarvestApplyItem[]) {
    const res = boardai.applyBoardHarvest(this.store, projectId, items ?? []);
    this.store.save();
    return res;
  }
  async boardAnalyzeRelation(projectId: number, fromId: string, toId: string, opts: boardai.AnalyzeRelationOpts = {}) {
    const send = this.aiChat();
    const res = await boardai.analyzePairRelation(this.store, this.content, projectId, fromId, toId, opts, send);
    if (!res.locked) this.store.save();
    return res;
  }
  async boardAnalyzeSynthesis(projectId: number, sourceItemIds: string[], opts: boardai.AnalyzeSynthesisOpts = {}) {
    const send = this.aiChat();
    const res = await boardai.analyzeMultiSynthesis(this.store, this.content, projectId, sourceItemIds ?? [], opts, send);
    if (!res.locked) this.store.save();
    return res;
  }
  async boardDiscoverConnections(projectId: number) {
    const send = this.aiChat();
    return boardai.discoverBoardConnections(this.store, this.content, projectId, send);
  }
  boardPromoteCardPrefill(projectId: number, cardId: string) {
    return boardai.promoteDerivedCardToKb(this.store, this.content, projectId, cardId);
  }
  boardUpdateItemMeta(projectId: number, itemId: string, patch: Partial<projects.BoardItemMeta>) {
    const updated = projects.updateBoardItemMeta(this.store, projectId, itemId, patch ?? {});
    this.store.save();
    return updated;
  }

  // ------------------------------------------------------------------ 问 AI (project ask / summary)
  private aiGather(req: AiRequest) {
    let ids = [...new Set(req.fileIds ?? [])];
    let project: { name: string; note: string; canvas: string } | undefined;
    if (req.projectId) {
      const p = projects.getProject(this.store, req.projectId);
      if (!p) throw new Error('项目不存在');
      const b = projects.getBoard(this.store, req.projectId);
      const note = projects.getNote(this.store, req.projectId).body;
      ids = [...new Set([...b.files.map((f) => f.id), ...projects.noteFiles(this.store, req.projectId).map((f) => f.id), ...ids])];
      project = { name: p.name, note: notePlainText(note).slice(0, 4000), canvas: b.items.filter((i) => i.type === 'note' || i.type === 'text').map((i) => i.text).join('\n').slice(0, 3000) };
    }
    const files = ids.length ? this.store.query({ ids, allVersions: true, content: false }) : [];
    const vaultPath = this.vault.file ?? this.store.getConfig().vaultPath ?? '';
    const values = this.store.fieldValuesByName(files.map((f) => f.id));
    const include: AiFile[] = [];
    const excluded: { id: number; name: string; reason: string }[] = [];
    for (const f of files) {
      if (/^(kdbx|kdb)$/i.test(f.ext) || (vaultPath && path.resolve(vaultPath).toLowerCase() === path.resolve(f.path).toLowerCase())) {
        excluded.push({ id: f.id, name: f.name, reason: '密码保险箱文件，永远不发' });
      } else if (include.length >= AI_MAX_FILES) {
        excluded.push({ id: f.id, name: f.name, reason: `一次最多发 ${AI_MAX_FILES} 个文件` });
      } else {
        include.push({ id: f.id, name: f.name, category: f.category, fields: values.get(f.id) ?? {}, tags: f.tags, text: this.content?.get(f.id)?.text ?? '' });
      }
    }
    return { include, excluded, project };
  }
  private aiBuildMessages(req: AiRequest, g: ReturnType<Api['aiGather']>, budget: number) {
    const ctx = buildContext(g.include, budget, req.question ?? '');
    let messages: ChatMessage[];
    if (req.kind === 'summary') {
      if (!g.project) throw new Error('只能总结项目');
      messages = summaryMessages(ctx.text, g.project);
    } else if (req.kind === 'extract') {
      messages = extractMessages(ctx.text);
    } else {
      if (!req.question?.trim()) throw new Error('请先输入问题');
      messages = askMessages(ctx.text, req.question.trim().slice(0, 2000), g.project ? { name: g.project.name, note: g.project.note } : undefined);
    }
    return { messages, parts: ctx.parts };
  }
  aiPreview(req: AiRequest) {
    const c = this.aiConfig();
    const g = this.aiGather(req);
    const per = req.kind === 'extract';
    const groups = per ? g.include.map((f) => ({ ...g, include: [f] })) : [g];
    const sends = groups.map((x) => this.aiBuildMessages({ ...req, question: req.question || '（问题待输入）' }, x, c.budgetChars));
    let host = '';
    try {
      host = new URL(c.baseUrl).host;
    } catch {
      host = '';
    }
    const msgText = (m: ChatMessage) => typeof m.content === 'string' ? m.content : m.content.map((p) => p.type === 'text' ? p.text : '[图片]').join('\n');
    return {
      host,
      model: c.model,
      provider: isLoopback(c.baseUrl) ? '本地模型' : host,
      files: sends.flatMap((s) => s.parts),
      excluded: g.excluded,
      project: g.project ? { name: g.project.name, noteChars: g.project.note.length, canvasChars: g.project.canvas.length } : null,
      totalChars: sends.reduce((n, s) => n + s.messages.reduce((m, x) => m + msgText(x).length, 0), 0),
      requests: sends.length,
      sample: sends[0]?.messages.map((m) => `【${m.role === 'system' ? '说明' : '内容'}】\n${msgText(m)}`).join('\n\n') ?? '',
      consented: true,
    };
  }
  async aiRun(runId: string, req: AiRequest) {
    const c = this.aiConfig();
    if (!aiReady(c)) throw new Error('AI 未开启。请先在 设置 → AI 模型 里填写并打开');
    const problem = validateAiConfig(c);
    if (problem) throw new Error(problem);
    const key = this.aiKeys().get() ?? '';
    const g = this.aiGather(req);
    if (!g.include.length && req.kind !== 'ask' && req.kind !== 'summary') {
      throw new Error(g.excluded.length ? `选中的文件都不能发给 AI：${g.excluded[0].reason}` : '没有可发送的文件');
    }
    const ctrl = new AbortController();
    this.aiRuns.get(runId)?.abort();
    this.aiRuns.set(runId, ctrl);
    const timeoutMs = isLoopback(c.baseUrl) ? 240_000 : 120_000;
    const send = (messages: ChatMessage[]) => chat({ baseUrl: c.baseUrl, model: c.model, key, messages, signal: ctrl.signal, timeoutMs });
    try {
      if (req.kind === 'extract') {
        const results: { fileId: number; name: string; added: number; items: { label: string; value: string; confidence: 'high' | 'medium' | 'low'; reason: string; quote?: string }[]; error?: string }[] = [];
        for (const f of g.include) {
          this.emit({ type: 'ai-progress', runId, fileId: f.id, name: f.name, done: results.length, total: g.include.length });
          const { messages } = this.aiBuildMessages(req, { ...g, include: [f] }, c.budgetChars);
          try {
            const reply = await send(messages);
            const { parseJsonReply } = await import('../core/ai');
            const pts = extractedPoints(parseJsonReply(reply), f.text, f.name);
            results.push({ fileId: f.id, name: f.name, added: 0, items: pts.map((p) => ({ label: p.key, value: p.value, confidence: p.confidence, reason: p.reason, quote: p.quote })) });
          } catch (e: any) {
            if (e instanceof AiError && ['cancel', 'auth', 'rate', 'network', 'timeout', 'notfound'].includes(e.code)) throw e;
            results.push({ fileId: f.id, name: f.name, added: 0, items: [], error: e?.message ?? String(e) });
          }
        }
        this.emit({ type: 'ai-done', runId });
        return { kind: req.kind, results, excluded: g.excluded, text: '' };
      }
      const { messages, parts } = this.aiBuildMessages(req, g, c.budgetChars);
      const text = await send(messages);
      this.emit({ type: 'ai-chunk', runId, text });
      const sent = new Set(parts.map((p) => p.fileId));
      const cites = [...new Set([...text.matchAll(/\[#(\d+)\]/g)].map((m) => Number(m[1])))].filter((id) => sent.has(id));
      this.emit({ type: 'ai-done', runId });
      return { kind: req.kind, text, cites, files: parts.map((p) => ({ id: p.fileId, name: p.name })), excluded: g.excluded, results: [] };
    } catch (e: any) {
      this.emit({ type: 'ai-done', runId });
      if (e instanceof AiError) throw new Error(e.message);
      const msg = String(e?.message ?? e);
      throw new Error(key ? msg.split(key).join('***') : msg);
    } finally {
      if (this.aiRuns.get(runId) === ctrl) this.aiRuns.delete(runId);
    }
  }
  aiCancel(runId: string) {
    this.aiRuns.get(runId)?.abort();
    this.aiRuns.delete(runId);
  }

  // ------------------------------------------------------------------ admin registry & seal stamping (v0.4.5+)
  adminSummary() {
    return admin.adminSummary(this.store);
  }
  adminListItems(filter: Parameters<typeof admin.listAdminItems>[1] = {}) {
    return admin.listAdminItems(this.store, filter);
  }
  adminSaveItem(input: admin.AdminItemInput) {
    return admin.saveAdminItem(this.store, input);
  }
  adminDeleteItem(id: number) {
    admin.deleteAdminItem(this.store, id);
  }
  adminListLogs(opts: Parameters<typeof admin.listAdminLogs>[1] = {}) {
    return admin.listAdminLogs(this.store, opts);
  }
  adminCheckoutItem(input: admin.CheckoutInput) {
    return admin.checkoutAdminItem(this.store, input);
  }
  adminReturnLoan(logId: number, qty?: number, note = '', opts: { fileId?: number | null } = {}) {
    return admin.returnAdminLoan(this.store, logId, qty, note, opts);
  }
  adminRestockItem(itemId: number, qty: number, person = '', note = '', opts: { fileId?: number | null; supplier?: string; unitPrice?: string } = {}) {
    return admin.restockAdminItem(this.store, itemId, qty, person, note, opts);
  }
  adminAdjustItem(input: admin.AdjustAdminItemInput) {
    return admin.adjustAdminItem(this.store, input);
  }
  adminRecordSeal(input: admin.RecordSealInput) {
    return admin.recordSealUsage(this.store, input);
  }
  adminBatchCheckout(input: admin.BatchCheckoutInput) {
    return admin.batchCheckoutAdminItems(this.store, input);
  }
  adminBatchReturn(input: admin.BatchReturnInput) {
    return admin.batchReturnAdminLoans(this.store, input);
  }
  adminExportSealLedger(opts: { itemId?: number } = {}) {
    return admin.exportSealLedgerMarkdown(this.store, opts);
  }
  adminExportSealLedgerCsv(opts: { itemId?: number } = {}) {
    return admin.exportSealLedgerCsv(this.store, opts);
  }
  adminExportItemsCsv() {
    return admin.exportAdminItemsCsv(this.store);
  }
  async adminSaveCsv(
    kind: 'seals' | 'items' | 'phones',
    opts: { itemId?: number; q?: string; status?: string; platform?: string; holder?: string } = {},
  ): Promise<{ file: string; rows: number } | null> {
    const csv =
      kind === 'seals'
        ? admin.exportSealLedgerCsv(this.store, opts)
        : kind === 'phones'
          ? admin.exportAdminPhonesCsv(this.store, opts)
          : admin.exportAdminItemsCsv(this.store);
    const rows =
      kind === 'seals'
        ? admin.sealLedgerLogs(this.store, opts).length
        : kind === 'phones'
          ? admin.listAdminPhones(this.store, opts).reduce((n, p) => n + Math.max(1, p.accounts.length), 0)
          : admin.listAdminItems(this.store).length;
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const dateTag = reminders.ymd().replace(/-/g, '');
    const title =
      kind === 'seals' ? '导出用印审计台账 CSV' : kind === 'phones' ? '导出工作手机号与社媒矩阵 CSV' : '导出行政物料台账 CSV';
    const defaultPath =
      kind === 'seals'
        ? `文枢-用印台账-${dateTag}.csv`
        : kind === 'phones'
          ? `文枢-手机号与社媒矩阵-${dateTag}.csv`
          : `文枢-行政物料台账-${dateTag}.csv`;
    const r = await dialog.showSaveDialog(win, {
      title,
      defaultPath,
      filters: [{ name: 'Excel CSV 表格', extensions: ['csv'] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.mkdirSync(path.dirname(r.filePath), { recursive: true });
    fs.writeFileSync(r.filePath, csv, 'utf8');
    return { file: r.filePath, rows };
  }
  async adminPickImageFile(): Promise<{ name: string; dataUrl: string } | null> {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, {
      title: '选择印章图片（支持 PNG 透明底或白底红章照片）',
      properties: ['openFile'],
      filters: [{ name: '印章图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    const fp = r.canceled ? null : r.filePaths[0];
    if (!fp) return null;
    const st = fs.statSync(fp);
    if (st.size > 10 * 1024 * 1024) throw new Error('图片超过 10MB，请压缩后再导入');
    const ext = path.extname(fp).toLowerCase().replace(/^\./, '');
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const b64 = fs.readFileSync(fp).toString('base64');
    return { name: path.basename(fp), dataUrl: `data:${mime};base64,${b64}` };
  }
  async adminPickStampFile() {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, {
      title: '选择要盖章的合同 / 报价单（支持 PDF 或图片）',
      properties: ['openFile'],
      filters: [{ name: '支持的文件 (PDF / 图片)', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }],
    });
    const fp = r.canceled ? null : r.filePaths[0];
    if (!fp) return null;
    const res = await this.inboxFromPath(fp);
    return res.file;
  }
  async adminApplySeal(input: {
    sealItemId: number;
    sourceFileId: number;
    person: string;
    department?: string;
    counterparty?: string;
    purpose: string;
    approver?: string;
    sealPin?: string;
    sealPins?: Record<number, string>;
    note?: string;
    placements?: (StampPlacement & { sealItemId?: number })[];
    crossPage?: CrossPageStampOption;
    stampedImageBase64?: string;
    watermarkPngBase64?: string;
    watermarkText?: string;
    targetMode?: 'same-folder' | 'inbox';
  }) {
    const person = String(input.person ?? '').trim();
    if (!person) throw new Error('请填写用印申请人');
    const purpose = String(input.purpose ?? '').trim();
    if (!purpose) throw new Error('请填写用印事由');

    const source = this.store.getFile(Number(input.sourceFileId));
    if (!source) throw new Error('找不到要盖章的文件');
    const sourceRoot = this.store.getRoot(source.rootId);
    if (!sourceRoot?.online || !fs.existsSync(source.path)) {
      throw new Error('原文件当前离线或已被移走，无法盖章');
    }
    const allAdminItems = admin.listAdminItems(this.store);
    const sealItem = allAdminItems.find((x) => x.id === Number(input.sealItemId));
    if (!sealItem) throw new Error('找不到选择的印章');
    if (sealItem.status === 'retired') throw new Error('该印章已标记停用/报废，无法用印');
    if (!sealItem.sealImage) throw new Error('该印章尚未上传电子印章透明底图，请先在印章卡片点击「编辑」上传或抠图');
    admin.verifyAdminSealPin(this.store, sealItem.id, input.sealPin ?? input.sealPins?.[sealItem.id]);

    const extraSealsBytes: Record<string, Uint8Array> = {};
    const extraSealsMeta: { id: number; name: string }[] = [];
    const seenExtra = new Set<number>();
    const rawPlacements = input.placements ?? [];
    for (const pl of rawPlacements) {
      const sid = Number(pl.sealItemId ?? sealItem.id);
      if (sid && sid !== sealItem.id && !seenExtra.has(sid)) {
        const extra = allAdminItems.find((x) => x.id === sid);
        if (!extra) throw new Error(`找不到选用的印章 #${sid}`);
        if (extra.status === 'retired') throw new Error(`印章「${extra.name}」已停用/报废`);
        if (!extra.sealImage) throw new Error(`印章「${extra.name}」尚未上传透明底图`);
        admin.verifyAdminSealPin(this.store, extra.id, input.sealPins?.[extra.id] ?? input.sealPin);
        extraSealsBytes[String(extra.id)] = parsePngDataUrl(extra.sealImage);
        extraSealsMeta.push({ id: extra.id, name: extra.name });
        seenExtra.add(sid);
      }
    }

    const srcExt = source.ext.toLowerCase();
    let outBytes: Buffer | Uint8Array;
    let outExt: string;
    let stampedPages: number[] = [1];
    let crossPageApplied = false;

    if (srcExt === 'pdf') {
      const pdfBytes = fs.readFileSync(source.path);
      const sealPng = parsePngDataUrl(sealItem.sealImage);
      const wmPng = input.watermarkPngBase64 ? parsePngDataUrl(input.watermarkPngBase64) : undefined;
      const normalizedPlacements: StampPlacement[] = rawPlacements.map((pl) => ({
        ...pl,
        sealKey: pl.sealItemId && pl.sealItemId !== sealItem.id ? String(pl.sealItemId) : undefined,
      }));
      const stamped = await stampPdfBytes(pdfBytes, sealPng, normalizedPlacements, input.crossPage, {
        extraSeals: extraSealsBytes,
        watermarkPng: wmPng,
      });
      outBytes = stamped.bytes;
      outExt = '.pdf';
      stampedPages = stamped.stampedPages;
      crossPageApplied = stamped.crossPageApplied;
    } else if (['png', 'jpg', 'jpeg', 'webp'].includes(srcExt)) {
      const rawUrl = String(input.stampedImageBase64 ?? '').trim();
      const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/.exec(rawUrl);
      if (!m) throw new Error('请先在文档画布上点击放置印章后再保存');
      outBytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
      outExt = m[1] === 'jpeg' ? '.jpg' : '.png';
    } else {
      throw new Error(`暂不支持给 .${source.ext} 文件直接视觉盖章（支持 PDF / PNG / JPG / WebP）`);
    }

    const outputSha256 = sha256Hex(outBytes);
    const auditCode = generateAuditCode(outputSha256);

    const extDir = externalInboxDir(this.paths.userData);
    let targetRoot = sourceRoot;
    let outDir = path.dirname(source.path);
    if (sourceRoot.mode !== 'managed' || input.targetMode === 'inbox') {
      fs.mkdirSync(extDir, { recursive: true });
      targetRoot = this.store.listRoots().find((r) => sameFsPath(r.path, extDir)) ?? this.store.addRoot(extDir, 'readonly', '桌面与右键收进', 'off');
      outDir = extDir;
    }
    const outPath = nextStampedPath(outDir, source.name, outExt, (p) => fs.existsSync(p));
    const tmp = `${outPath}.suku.tmp`;

    const w = this.watchers.get(targetRoot.id);
    this.busyRoots.add(targetRoot.id);
    if (w) w.paused = true;
    let addedRow: ReturnType<Store['getFile']> | undefined;
    try {
      fs.writeFileSync(tmp, outBytes);
      fs.renameSync(tmp, outPath);
      const res = await scanRoot(this.store, targetRoot, { paths: [outPath] });
      addedRow = this.store.getFileByPath(outPath) ?? (res.newIds[0] ? this.store.getFile(res.newIds[0]) : undefined);
      if (!addedRow) throw new Error(`已写入文件但未能索引：${outPath}`);
      if (source.category) this.store.setCategory([addedRow.id], source.category);
      this.store.attachDerivedVersion(source.id, addedRow.id, '已盖章', purpose);
      this.afterScan(res.newIds, res.updatedIds);
      addedRow = this.store.getFile(addedRow.id)!;
    } finally {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
      w?.discard();
      if (w) w.paused = false;
      this.busyRoots.delete(targetRoot.id);
    }

    const logged = admin.recordSealUsage(this.store, {
      itemId: sealItem.id,
      mode: 'digital',
      person,
      department: input.department,
      counterparty: input.counterparty,
      purpose,
      approver: input.approver,
      copies: 1,
      crossPage: crossPageApplied,
      pages: stampedPages,
      sourceFileId: source.id,
      sourceFileName: source.name,
      outputSha256,
      auditCode,
      watermarkText: input.watermarkText,
      extraSeals: extraSealsMeta,
      fileId: addedRow.id,
      sealPin: input.sealPin ?? input.sealPins?.[sealItem.id],
      note: input.note,
    });
    this.store.save();
    this.emit({ type: 'index-changed', added: 1 });
    this.hooks.trayRefresh?.();
    return { file: addedRow, log: logged.log, item: logged.item, outPath };
  }
  adminVerifySealFile(input: { fileId?: number; filePath?: string }) {
    let targetPath = input.filePath ? String(input.filePath) : '';
    if (!targetPath && input.fileId) {
      const f = this.store.getFile(Number(input.fileId));
      if (!f) throw new Error('找不到指定文件');
      targetPath = f.path;
    }
    if (!targetPath || !fs.existsSync(targetPath)) throw new Error('文件不存在或所在磁盘已离线');
    const bytes = new Uint8Array(fs.readFileSync(targetPath));
    const sha256 = sha256Hex(bytes);
    const matches = admin.verifySealFileHash(this.store, sha256);
    return { fileName: path.basename(targetPath), filePath: targetPath, sha256, matches };
  }
  async adminPickAndVerifySealFile() {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const r = await dialog.showOpenDialog(win, {
      title: '选择待验真 PDF 或图片文件',
      properties: ['openFile'],
      filters: [{ name: '盖章成品 (PDF / 图片)', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }],
    });
    const fp = r.canceled ? null : r.filePaths[0];
    if (!fp) return null;
    return this.adminVerifySealFile({ filePath: fp });
  }
  adminListPhones(filter: Parameters<typeof admin.listAdminPhones>[1] = {}) {
    return admin.listAdminPhones(this.store, filter);
  }
  adminSavePhone(input: admin.AdminPhoneInput) {
    return admin.saveAdminPhone(this.store, input);
  }
  adminDeletePhone(id: number) {
    admin.deleteAdminPhone(this.store, id);
  }
  adminSaveSocialAccount(input: admin.AdminSocialAccountInput) {
    return admin.saveAdminSocialAccount(this.store, input);
  }
  adminDeleteSocialAccount(id: number) {
    admin.deleteAdminSocialAccount(this.store, id);
  }
  adminSocialSuggestions(platform?: string) {
    return admin.listSocialAccountSuggestions(this.store, platform);
  }
  adminUpdateSample(
    logId: number,
    patch: { sampleStatus?: admin.SampleStatus; followUpDate?: string; trackingNo?: string; counterparty?: string; note?: string },
  ) {
    return admin.updateAdminLogSample(this.store, logId, patch);
  }
  adminCounterparties(q?: string) {
    return admin.listCounterpartyDossiers(this.store, q);
  }
  adminListPeople() {
    return admin.listAdminPeople(this.store);
  }
  adminPersonHandover(person: string) {
    return admin.buildPersonHandover(this.store, person);
  }
}

function externalInboxDir(userData: string): string {
  return path.join(userData, 'inbox-external');
}

function sameFsPath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function rescanExternalRoot(store: Store, root: { id: number; path: string }) {
  const rows = store.all<{ id: number; path: string; size: number; mtime: number }>('SELECT id, path, size, mtime FROM files WHERE root_id = ?', [root.id]);
  const missing: number[] = [];
  let updated = 0;
  const updatedIds: number[] = [];
  for (const r of rows) {
    const fp = String(r.path);
    if (!fs.existsSync(fp)) {
      missing.push(Number(r.id));
      continue;
    }
    try {
      const st = fs.statSync(fp);
      const mtime = Math.round(st.mtimeMs);
      if (st.size !== Number(r.size) || Math.abs(mtime - Number(r.mtime)) > 1000) {
        store.run("UPDATE files SET size = ?, mtime = ?, hash_full = NULL, thumb = 'none', thumb_frames = 0, text_status = NULL WHERE id = ?", [st.size, mtime, r.id]);
        store.content?.remove([Number(r.id)]);
        updated++;
        updatedIds.push(Number(r.id));
      }
    } catch {
      /* ignore inaccessible */
    }
  }
  if (missing.length) store.deleteFileRecords(missing);
  store.updateRoot(root.id, { online: true, lastScan: Date.now() });
  const total = Number(store.get<{ n: number }>('SELECT COUNT(*) AS n FROM files WHERE root_id = ?', [root.id])?.n ?? 0);
  return { rootId: root.id, online: true, added: 0, updated, moved: 0, removed: missing.length, total, newIds: [] as number[], updatedIds };
}

/** UTF-8 when valid, otherwise GB18030 (Chinese Windows text files). */
function decodeTextPreview(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

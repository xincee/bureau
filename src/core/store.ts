import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from 'sql.js';
import { CATEGORIES, DEFAULT_CATEGORY_RULES, type CategoryRule } from './categories';
import { DEFAULT_FIELDS, displayFieldValue, fieldApplies, normalizeFieldValue, normalizeRemindDays, type FieldDef, type FieldType, type NewFieldDef } from './fields';
import { DEFAULT_NAMING_RULES, type NamingRule, type OpLog } from './organize';
import { cleanBaseName, proposeVersionGroups, type VersionProposal } from './versions';
import { detectCloudSync, isInside } from './protect';
import type { AiConfig } from './ai';
import { BUILD_DEFAULT_THEME, normalizeTheme, type ThemeId } from './theme';
import { normalizeLocale, type Locale } from './i18n';

export type StartupView = 'home' | 'workbench' | 'inbox' | 'all';
const STARTUP_VIEWS: readonly StartupView[] = ['home', 'workbench', 'inbox', 'all'];
export function normalizeStartupView(v: unknown): StartupView {
  return typeof v === 'string' && (STARTUP_VIEWS as readonly string[]).includes(v) ? (v as StartupView) : 'home';
}

export interface AppConfig {
  categories: string[];
  categoryRules: CategoryRule[];
  namingRules: Record<string, NamingRule>;
  /** Minimum pause between moves in cloud-sync folders (ms). */
  cloudDelayMs: number;
  lastAutoBackupAt?: number;
  /** v0.2: quick-triage letter keys → tag or field value. */
  triageKeys?: TriageKey[];
  /** v0.2: vault file location and idle lock (the master password is never stored). */
  vaultPath?: string;
  vaultIdleMinutes?: number;
  vaultClipboardSeconds?: number;
  /** v0.2: show Windows notifications for reminders. */
  notifyReminders?: boolean;
  /** v0.4: 知识库 entry types (the six defaults plus the ones the user added). */
  kbTypes?: string[];
  /** v0.4: optional AI model (off by default; the API key is NOT here — it is encrypted in its own file). */
  ai?: AiConfig;
  /** Interface theme (look only). Missing = the build default. */
  theme?: ThemeId;
  /** Interface language ('zh' | 'en'). Defaults to 'zh'. */
  locale?: Locale;
  /** Default view opened on startup ('home' | 'workbench' | 'inbox' | 'all'). */
  startupView?: StartupView;
  /** v0.5: desktop entry (global quick search & tray behavior). */
  quickSearchEnabled?: boolean;
  quickSearchShortcut?: string;
  minimizeToTray?: boolean;
  /** v0.5: 10-minute first-run onboarding state. */
  onboardingCompleted?: boolean;
  onboardingTemplate?: string;
}

export interface TriageKey {
  key: string;
  type: 'tag' | 'field';
  tag?: string;
  fieldId?: number;
  value?: string;
}

export const DEFAULT_TRIAGE_KEYS: TriageKey[] = [
  { key: 'q', type: 'tag', tag: '好镜头' },
  { key: 'w', type: 'tag', tag: '待剪' },
  { key: 'e', type: 'tag', tag: '重点客户' },
  { key: 'r', type: 'tag', tag: '沙特' },
];

export function defaultConfig(): AppConfig {
  return {
    categories: [...CATEGORIES],
    categoryRules: JSON.parse(JSON.stringify(DEFAULT_CATEGORY_RULES)),
    namingRules: JSON.parse(JSON.stringify(DEFAULT_NAMING_RULES)),
    cloudDelayMs: 300,
    triageKeys: JSON.parse(JSON.stringify(DEFAULT_TRIAGE_KEYS)),
    vaultIdleMinutes: 5,
    vaultClipboardSeconds: 30,
    notifyReminders: true,
    theme: BUILD_DEFAULT_THEME,
    locale: 'zh',
    startupView: 'home',
    quickSearchEnabled: true,
    quickSearchShortcut: 'Alt+Space',
    minimizeToTray: true,
    onboardingCompleted: false,
  };
}

/** Per-folder content indexing: off, text layer / document text only, or text + OCR of images and scans. */
export type ContentMode = 'off' | 'text' | 'ocr';

export interface RootRec {
  id: number;
  path: string;
  mode: 'managed' | 'readonly';
  label: string;
  online: boolean;
  lastScan: number | null;
  addedAt: number;
  cloud: string | null;
  fileCount?: number;
  contentMode: ContentMode;
}

export interface FileRow {
  id: number;
  rootId: number;
  path: string;
  relPath: string;
  name: string;
  ext: string;
  kind: string;
  size: number;
  mtime: number;
  hashPartial: string | null;
  hashFull: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  category: string | null;
  suggestedCategory: string | null;
  status: 'inbox' | 'filed';
  inboxReason: string | null;
  originalName: string;
  note: string;
  favorite: boolean;
  thumb: string;
  thumbFrames: number;
  addedAt: number;
  lastOpened: number | null;
  rootOnline: boolean;
  versionCount: number;
  tags: string[];
  fields: Record<string, string>;
  /** v0.2: content-index state ('ok' | 'empty' | 'error' | 'unsupported' | null = not processed). */
  textStatus: string | null;
  /** v0.2: matching excerpt from the document text when a search term hit the content. */
  snippet?: string;
  /** v0.2: social publish records (platform + status) for badges. */
  publish: { platform: string; status: string; date: string }[];
}

export interface TagInfo {
  id: number;
  name: string;
  parentId: number | null;
  aliases: string[];
  /** Files carrying this exact tag. */
  count: number;
  /** Files carrying this tag or any descendant. */
  total: number;
  /** Path from the root ("中东 > 沙特"). */
  path: string;
  depth: number;
}

export type UnfinishedKind = 'untagged' | 'uncategorized' | 'missing-required' | 'missing-dates';

export interface MetaSnapshot {
  fileId: number;
  category: string | null;
  tags: string[];
  fields: Record<number, string>;
}

export interface FieldFilter {
  fieldId: number;
  op: 'eq' | 'contains' | 'empty' | 'notempty' | 'gte' | 'lte';
  value?: string;
}

export interface QueryFilter {
  q?: string;
  view?: 'all' | 'inbox' | 'favorites' | 'recent';
  category?: string | null;
  kind?: string;
  rootId?: number;
  dateFrom?: string;
  dateTo?: string;
  tags?: string[];
  fieldFilters?: FieldFilter[];
  sort?: 'mtime_desc' | 'mtime_asc' | 'name_asc' | 'size_desc' | 'added_desc' | 'opened_desc';
  allVersions?: boolean;
  ids?: number[];
  limit?: number;
  /** v0.2: "not finished" smart views. */
  unfinished?: UnfinishedKind;
  /** v0.2: search document text too (default true when a content index is attached). */
  content?: boolean;
}

/** Search hook into the separate document-text index. */
export interface ContentSearch {
  search(term: string): number[];
  snippets(ids: number[], terms: string[]): Map<number, string>;
  remove(ids: number[]): void;
  get?(id: number): { text: string; method: string } | null | undefined;
}

export const SCHEMA_VERSION = 4;

export interface SmartFolder {
  id: number;
  name: string;
  filter: QueryFilter;
}

export interface BatchRec {
  id: string;
  rootId: number;
  createdAt: number;
  status: string;
  moved: number;
  skipped: number;
}

export interface VersionGroupInfo {
  id: number;
  name: string;
  currentFileId: number;
  members: { fileId: number; versionNo: number; mark: string; note: string; name: string; path: string; mtime: number; size: number }[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS roots (id INTEGER PRIMARY KEY, path TEXT UNIQUE, mode TEXT NOT NULL, label TEXT, online INTEGER DEFAULT 1, last_scan INTEGER, added_at INTEGER, cloud TEXT);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY, root_id INTEGER NOT NULL, path TEXT UNIQUE NOT NULL, rel_path TEXT, name TEXT, ext TEXT, kind TEXT,
  size INTEGER, mtime INTEGER, hash_partial TEXT, hash_full TEXT, width INTEGER, height INTEGER, duration REAL,
  category TEXT, suggested_category TEXT, status TEXT DEFAULT 'inbox', inbox_reason TEXT, original_name TEXT,
  note TEXT DEFAULT '', favorite INTEGER DEFAULT 0, thumb TEXT DEFAULT 'none', thumb_frames INTEGER DEFAULT 0,
  added_at INTEGER, last_opened INTEGER);
CREATE INDEX IF NOT EXISTS ix_files_root ON files(root_id);
CREATE INDEX IF NOT EXISTS ix_files_hash ON files(hash_partial);
CREATE INDEX IF NOT EXISTS ix_files_cat ON files(category);
CREATE INDEX IF NOT EXISTS ix_files_mtime ON files(mtime);
CREATE TABLE IF NOT EXISTS tags (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, dim TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS file_tags (file_id INTEGER, tag_id INTEGER, PRIMARY KEY(file_id, tag_id));
CREATE TABLE IF NOT EXISTS fields (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, type TEXT NOT NULL, options TEXT, categories TEXT, required INTEGER DEFAULT 0, patterns TEXT, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS field_values (file_id INTEGER, field_id INTEGER, value TEXT, PRIMARY KEY(file_id, field_id));
CREATE TABLE IF NOT EXISTS field_suggestions (file_id INTEGER, field_id INTEGER, value TEXT, source TEXT, PRIMARY KEY(file_id, field_id));
CREATE TABLE IF NOT EXISTS version_groups (id INTEGER PRIMARY KEY, name TEXT, current_file_id INTEGER, created_at INTEGER);
CREATE TABLE IF NOT EXISTS version_members (group_id INTEGER NOT NULL, file_id INTEGER UNIQUE NOT NULL, version_no INTEGER, mark TEXT DEFAULT '', note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS version_dismissed (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS smart_folders (id INTEGER PRIMARY KEY, name TEXT, filter TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS batches (id TEXT PRIMARY KEY, root_id INTEGER, created_at INTEGER, status TEXT, moved INTEGER, skipped INTEGER, log TEXT);
`;

/** Tables added in v0.2 (created after the v0.1 tables have been upgraded). */
const SCHEMA_V2 = `
CREATE INDEX IF NOT EXISTS ix_tags_parent ON tags(parent_id);
CREATE INDEX IF NOT EXISTS ix_files_text ON files(text_status);
CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY, file_id INTEGER, file_name TEXT DEFAULT '', title TEXT NOT NULL, due_date TEXT NOT NULL, remind TEXT DEFAULT '[]', note TEXT DEFAULT '', source TEXT DEFAULT '', created_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_reminders_file ON reminders(file_id);
CREATE TABLE IF NOT EXISTS reminder_state (key TEXT PRIMARY KEY, status TEXT, snooze_until TEXT, notified INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER DEFAULT 1, trigger TEXT NOT NULL, match TEXT DEFAULT 'all', conditions TEXT DEFAULT '[]', actions TEXT DEFAULT '[]', sort INTEGER DEFAULT 0, created_at INTEGER, last_run_at INTEGER, run_count INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS rule_log (id INTEGER PRIMARY KEY, rule_id INTEGER, rule_name TEXT, at INTEGER, trigger TEXT, files INTEGER, changes TEXT, undo TEXT, undone_at INTEGER);
CREATE TABLE IF NOT EXISTS rule_runs (rule_id INTEGER, file_id INTEGER, key TEXT, at INTEGER, PRIMARY KEY(rule_id, file_id, key));
CREATE TABLE IF NOT EXISTS organize_queue (file_id INTEGER PRIMARY KEY, rule_id INTEGER, rule_name TEXT, folder TEXT, name TEXT, keep_folder INTEGER DEFAULT 0, created_at INTEGER);
CREATE TABLE IF NOT EXISTS publish_records (id INTEGER PRIMARY KEY, file_id INTEGER, file_name TEXT DEFAULT '', platform TEXT, account TEXT DEFAULT '', publish_date TEXT, link TEXT DEFAULT '', status TEXT NOT NULL, note TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_publish_file ON publish_records(file_id);
CREATE INDEX IF NOT EXISTS ix_publish_date ON publish_records(publish_date);
`;

/**
 * Tables added in v0.4 (知识库). Schema number 3 is skipped on purpose: it belongs to the separate v0.3 line
 * (canvas / review centre), whose databases upgrade to 4 the same additive way.
 * kb_sources keeps the file's name and path so a source whose file left the index can still be shown as missing,
 * and the fingerprint / size / mtime / newest-version id it had when it was linked (staleness check).
 */
const SCHEMA_V4 = `
CREATE TABLE IF NOT EXISTS kb_entries (id INTEGER PRIMARY KEY, question TEXT NOT NULL, answer TEXT DEFAULT '', type TEXT DEFAULT '', owner TEXT DEFAULT 'unset', status TEXT DEFAULT 'active', origin TEXT DEFAULT 'manual', created_at INTEGER, updated_at INTEGER, confirmed_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_kb_entries_status ON kb_entries(status);
CREATE TABLE IF NOT EXISTS kb_sources (id INTEGER PRIMARY KEY, entry_id INTEGER NOT NULL, file_id INTEGER, file_name TEXT DEFAULT '', file_path TEXT DEFAULT '', snippet TEXT DEFAULT '', location TEXT DEFAULT '', fingerprint TEXT, file_size INTEGER, file_mtime INTEGER, latest_id INTEGER, linked_at INTEGER, sort INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_kb_sources_entry ON kb_sources(entry_id);
CREATE INDEX IF NOT EXISTS ix_kb_sources_file ON kb_sources(file_id);
CREATE TABLE IF NOT EXISTS kb_tags (entry_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, PRIMARY KEY(entry_id, tag_id));
`;

/** Tables for projects (canvas + note), ported from the B-line with Wave 2 extension columns. */
const SCHEMA_PROJECTS = `
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'active', color TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER, archived_at INTEGER, viewport TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS project_items (id TEXT NOT NULL, project_id INTEGER NOT NULL, type TEXT NOT NULL, file_id INTEGER, file_name TEXT DEFAULT '', file_path TEXT DEFAULT '', x REAL DEFAULT 0, y REAL DEFAULT 0, w REAL DEFAULT 200, h REAL DEFAULT 160, z INTEGER DEFAULT 0, color TEXT DEFAULT '', text TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER, PRIMARY KEY (project_id, id));
CREATE INDEX IF NOT EXISTS ix_pitems_file ON project_items(file_id);
CREATE TABLE IF NOT EXISTS project_edges (id TEXT NOT NULL, project_id INTEGER NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, label TEXT DEFAULT '', arrow TEXT DEFAULT 'end', color TEXT DEFAULT '', PRIMARY KEY (project_id, id));
CREATE TABLE IF NOT EXISTS project_notes (project_id INTEGER PRIMARY KEY, body TEXT DEFAULT '', updated_at INTEGER);
`;

/** Tables for v0.4.5+ administrative registry (supplies, seals/stamping, work phones & bound social accounts). */
const SCHEMA_ADMIN = `
CREATE TABLE IF NOT EXISTS admin_items (
  id INTEGER PRIMARY KEY, code TEXT DEFAULT '', name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '办公耗材',
  mode TEXT NOT NULL DEFAULT 'reusable', spec TEXT DEFAULT '', unit TEXT DEFAULT '件',
  total_qty INTEGER NOT NULL DEFAULT 1, available_qty INTEGER NOT NULL DEFAULT 1, min_stock INTEGER DEFAULT 0,
  location TEXT DEFAULT '', custodian TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'normal',
  file_id INTEGER, file_name TEXT DEFAULT '', note TEXT DEFAULT '',
  supplier TEXT DEFAULT '', unit_price TEXT DEFAULT '',
  seal_image TEXT DEFAULT '', seal_mm REAL DEFAULT 42, seal_pin_hash TEXT DEFAULT '',
  expire_date TEXT DEFAULT '',
  created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_admin_items_file ON admin_items(file_id);
CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL, action TEXT NOT NULL, qty INTEGER NOT NULL,
  person TEXT NOT NULL DEFAULT '', department TEXT DEFAULT '', purpose TEXT DEFAULT '', due_date TEXT DEFAULT '',
  returned_qty INTEGER NOT NULL DEFAULT 0, returned_at INTEGER, note TEXT DEFAULT '',
  file_id INTEGER, file_name TEXT DEFAULT '', batch_id TEXT DEFAULT '',
  counterparty TEXT DEFAULT '', tracking_no TEXT DEFAULT '', seal_meta TEXT DEFAULT '',
  sample_status TEXT DEFAULT '', follow_up_date TEXT DEFAULT '',
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_admin_logs_item ON admin_logs(item_id);
CREATE TABLE IF NOT EXISTS admin_phones (
  id INTEGER PRIMARY KEY, phone_number TEXT NOT NULL, label TEXT DEFAULT '', carrier TEXT DEFAULT '',
  region TEXT DEFAULT '中国大陆', plan_info TEXT DEFAULT '', real_name TEXT DEFAULT '', holder TEXT DEFAULT '',
  device_item_id INTEGER, device_label TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
  renew_date TEXT DEFAULT '', file_id INTEGER, file_name TEXT DEFAULT '', note TEXT DEFAULT '',
  created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_admin_phones_device ON admin_phones(device_item_id);
CREATE INDEX IF NOT EXISTS ix_admin_phones_file ON admin_phones(file_id);
CREATE TABLE IF NOT EXISTS admin_social_accounts (
  id INTEGER PRIMARY KEY, phone_id INTEGER NOT NULL, platform TEXT NOT NULL, account_name TEXT NOT NULL,
  handle TEXT DEFAULT '', profile_url TEXT DEFAULT '', brand TEXT DEFAULT '', bound_email TEXT DEFAULT '',
  operator TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', followers TEXT DEFAULT '',
  vault_hint TEXT DEFAULT '', note TEXT DEFAULT '', created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_admin_social_phone ON admin_social_accounts(phone_id);
CREATE TABLE IF NOT EXISTS publish_meta (
  publish_id INTEGER PRIMARY KEY, account_id INTEGER, brand TEXT DEFAULT '', caption TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_publish_meta_account ON publish_meta(account_id);
`;

let sqlPromise: Promise<SqlJsStatic> | null = null;
export function loadSql(wasmPath: string): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    const wasmBinary = fs.readFileSync(wasmPath);
    sqlPromise = initSqlJs({ wasmBinary: wasmBinary as unknown as ArrayBuffer });
  }
  return sqlPromise;
}

export function defaultWasmPath(): string {
  return path.resolve('node_modules/sql.js/dist/sql-wasm.wasm');
}

type Row = Record<string, SqlValue>;

const FILE_COLS = `f.id, f.root_id, f.path, f.rel_path, f.name, f.ext, f.kind, f.size, f.mtime, f.hash_partial, f.hash_full, f.width, f.height,
 f.duration, f.category, f.suggested_category, f.status, f.inbox_reason, f.original_name, f.note, f.favorite, f.thumb, f.thumb_frames,
 f.added_at, f.last_opened, f.text_status, r.online AS root_online,
 (SELECT COUNT(*) FROM version_members vm2 WHERE vm2.group_id = (SELECT group_id FROM version_members vm1 WHERE vm1.file_id = f.id)) AS version_count`;

export class Store {
  private saveTimer: NodeJS.Timeout | null = null;
  dirty = false;
  onChange: (() => void) | null = null;

  private constructor(public db: Database, public dbPath: string | null) {}

  /** Set when opening upgraded an older database (path of the safety copy, if one was written). */
  migratedFrom: { schema: number; backup: string | null } | null = null;
  /** Optional document-text index (separate database) used by search. */
  content: ContentSearch | null = null;

  static async open(dbPath: string | null, wasmPath = defaultWasmPath(), bytes?: Uint8Array): Promise<Store> {
    const SQL = await loadSql(wasmPath);
    let data = bytes;
    if (!data && dbPath && fs.existsSync(dbPath)) data = fs.readFileSync(dbPath);
    const db = new SQL.Database(data);
    const s = new Store(db, dbPath);
    s.migrate();
    return s;
  }

  /** Schema version stored in the database (0 = brand new). */
  schemaVersion(): number {
    const has = this.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'");
    if (!has) return 0;
    return Number(this.getKv('schema') ?? 0);
  }

  private hasColumn(table: string, col: string): boolean {
    return this.all<{ name: string }>(`PRAGMA table_info(${table})`).some((r) => r.name === col);
  }
  private addColumn(table: string, col: string, decl: string) {
    if (!this.hasColumn(table, col)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
  }

  private migrate() {
    this.db.exec('PRAGMA foreign_keys = OFF;');
    const before = this.schemaVersion();
    // Upgrading an existing database: keep a byte-for-byte copy of the old file first.
    if (before > 0 && before < SCHEMA_VERSION) {
      let backup: string | null = null;
      if (this.dbPath && fs.existsSync(this.dbPath)) {
        backup = `${this.dbPath}.v${before}-before-upgrade.bak`;
        if (!fs.existsSync(backup)) fs.copyFileSync(this.dbPath, backup);
      }
      this.migratedFrom = { schema: before, backup };
    }
    this.db.exec(SCHEMA);
    if (!this.getKv('config')) {
      // The theme is left out: it is only written once the user picks one (see setConfig).
      const { theme: _theme, ...initial } = defaultConfig();
      this.setKv('config', JSON.stringify(initial));
    }
    if (!this.getKv('fields_seeded')) {
      for (const f of DEFAULT_FIELDS) this.upsertField(f);
      this.setKv('fields_seeded', '1');
    }
    this.migrateV2();
    this.migrateV4();
    this.migrateProjects();
    this.migrateAdmin();
    this.setKv('schema', String(SCHEMA_VERSION));
  }

  /** v0.1 → v0.2: only additive changes (new columns with defaults, new tables). Nothing is dropped. */
  private migrateV2() {
    this.addColumn('roots', 'content_mode', "TEXT DEFAULT 'off'");
    this.addColumn('tags', 'parent_id', 'INTEGER');
    this.addColumn('tags', 'aliases', "TEXT DEFAULT '[]'");
    this.addColumn('fields', 'remind', "TEXT DEFAULT '[]'");
    this.addColumn('files', 'text_status', 'TEXT');
    this.addColumn('files', 'text_at', 'INTEGER');
    this.db.exec(SCHEMA_V2);
    if (!this.getKv('v2_seeded')) {
      // New default field for expiry reminders; an existing field with the same name is left alone.
      if (!this.get('SELECT 1 FROM fields WHERE name = ?', ['到期日'])) {
        this.upsertField({ name: '到期日', type: 'date', options: [], categories: ['合同单据'], required: false, patterns: [], sort: 8, remind: [30, 7, 1] });
      }
      const cfg = JSON.parse(this.getKv('config') || '{}');
      const d = defaultConfig();
      for (const k of ['triageKeys', 'vaultIdleMinutes', 'vaultClipboardSeconds', 'notifyReminders'] as const) if (cfg[k] === undefined) cfg[k] = d[k];
      this.setKv('config', JSON.stringify(cfg));
      this.setKv('v2_seeded', '1');
    }
  }

  /** v0.2 → v0.4: new tables only (知识库). No existing table or row is changed. */
  private migrateV4() {
    this.db.exec(SCHEMA_V4);
  }

  /** Projects (canvas + notes) and idempotent Wave 1/2 columns. Runs unconditionally so existing v4 DBs also upgrade. */
  private migrateProjects() {
    this.db.exec(SCHEMA_PROJECTS);
    this.addColumn('project_items', 'kb_id', 'INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS ix_pitems_kb ON project_items(kb_id)');
    this.addColumn('project_items', 'meta_json', "TEXT DEFAULT ''");
    this.addColumn('project_edges', 'kind', "TEXT DEFAULT 'normal'");
    this.addColumn('project_edges', 'meta_json', "TEXT DEFAULT ''");
  }

  /** v0.4.5+ administrative registry tables & idempotent v0.4.6 columns. Runs unconditionally so existing DBs upgrade cleanly. */
  private migrateAdmin() {
    this.db.exec(SCHEMA_ADMIN);
    this.addColumn('admin_items', 'supplier', "TEXT DEFAULT ''");
    this.addColumn('admin_items', 'unit_price', "TEXT DEFAULT ''");
    this.addColumn('admin_items', 'seal_image', "TEXT DEFAULT ''");
    this.addColumn('admin_items', 'seal_mm', 'REAL DEFAULT 42');
    this.addColumn('admin_items', 'seal_pin_hash', "TEXT DEFAULT ''");
    this.addColumn('admin_items', 'expire_date', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'file_id', 'INTEGER');
    this.addColumn('admin_logs', 'file_name', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'batch_id', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'counterparty', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'tracking_no', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'seal_meta', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'sample_status', "TEXT DEFAULT ''");
    this.addColumn('admin_logs', 'follow_up_date', "TEXT DEFAULT ''");
    this.db.exec('CREATE INDEX IF NOT EXISTS ix_admin_logs_file ON admin_logs(file_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS ix_admin_logs_batch ON admin_logs(batch_id)');
  }

  // ---------------------------------------------------------------- low level
  all<T = Row>(sql: string, params: SqlValue[] = []): T[] {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const out: T[] = [];
      while (st.step()) out.push(st.getAsObject() as T);
      return out;
    } finally {
      st.free();
    }
  }
  get<T = Row>(sql: string, params: SqlValue[] = []): T | undefined {
    return this.all<T>(sql, params)[0];
  }
  run(sql: string, params: SqlValue[] = []): void {
    this.db.run(sql, params);
    this.touch();
  }
  lastId(): number {
    return Number(this.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  touch() {
    this.dirty = true;
    if (this.dbPath && !this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        this.save();
      }, 1500);
    }
  }
  /** Atomic write of the whole database file. */
  save() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dbPath || !this.dirty) return;
    const bytes = this.db.export();
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, this.dbPath);
    this.dirty = false;
  }
  export(): Uint8Array {
    return this.db.export();
  }
  close() {
    this.save();
    this.db.close();
  }

  getKv(k: string): string | undefined {
    return this.get<{ v: string }>('SELECT v FROM kv WHERE k = ?', [k])?.v;
  }
  setKv(k: string, v: string) {
    this.run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', [k, v]);
  }

  // ---------------------------------------------------------------- config
  getConfig(): AppConfig {
    const c = { ...defaultConfig(), ...JSON.parse(this.getKv('config') || '{}') } as AppConfig;
    c.theme = normalizeTheme(c.theme);
    c.locale = normalizeLocale(c.locale);
    c.startupView = normalizeStartupView(c.startupView);
    return c;
  }
  setConfig(patch: Partial<AppConfig>): AppConfig {
    const stored = JSON.parse(this.getKv('config') || '{}') as Partial<AppConfig>;
    const c = { ...this.getConfig(), ...patch };
    c.theme = normalizeTheme(c.theme);
    c.locale = normalizeLocale(c.locale);
    c.startupView = normalizeStartupView(c.startupView);
    const save: Partial<AppConfig> = { ...c };
    // Only a theme the user picked is written down: saving another setting must not freeze the build default.
    if (patch.theme === undefined && stored.theme === undefined) delete save.theme;
    this.setKv('config', JSON.stringify(save));
    return c;
  }

  // ---------------------------------------------------------------- roots
  listRoots(): RootRec[] {
    return this.all<Row>(
      'SELECT r.*, (SELECT COUNT(*) FROM files f WHERE f.root_id = r.id) AS file_count FROM roots r ORDER BY r.id',
    ).map((r) => ({
      id: Number(r.id), path: String(r.path), mode: r.mode as RootRec['mode'], label: String(r.label ?? ''), online: !!r.online,
      lastScan: r.last_scan === null ? null : Number(r.last_scan), addedAt: Number(r.added_at), cloud: (r.cloud as string) ?? null,
      fileCount: Number(r.file_count), contentMode: ((r.content_mode as string) || 'off') as ContentMode,
    }));
  }
  getRoot(id: number): RootRec | undefined {
    return this.listRoots().find((r) => r.id === id);
  }
  addRoot(p: string, mode: 'managed' | 'readonly', label?: string, contentMode: ContentMode = 'off'): RootRec {
    const abs = path.resolve(p);
    for (const r of this.listRoots()) {
      if (isInside(r.path, abs) || isInside(abs, r.path)) {
        throw new Error(r.path === abs ? '这个文件夹已经关联过了' : `与已关联的文件夹「${r.path}」重叠，请选择不重叠的文件夹`);
      }
    }
    this.run('INSERT INTO roots (path, mode, label, online, added_at, cloud, content_mode) VALUES (?, ?, ?, 1, ?, ?, ?)', [
      abs, mode, label || path.basename(abs) || abs, Date.now(), detectCloudSync(abs), contentMode,
    ]);
    return this.getRoot(this.lastId())!;
  }
  updateRoot(id: number, patch: Partial<Pick<RootRec, 'mode' | 'label' | 'online' | 'lastScan' | 'contentMode'>>) {
    if (patch.contentMode) {
      if (!['off', 'text', 'ocr'].includes(patch.contentMode)) throw new Error('内容识别方式不正确');
      this.run('UPDATE roots SET content_mode = ? WHERE id = ?', [patch.contentMode, id]);
      // Files that were skipped because of the old mode get another chance.
      this.run("UPDATE files SET text_status = NULL WHERE root_id = ? AND text_status IN ('skipped', 'unsupported')", [id]);
    }
    if (patch.mode) this.run('UPDATE roots SET mode = ? WHERE id = ?', [patch.mode, id]);
    if (patch.label !== undefined) this.run('UPDATE roots SET label = ? WHERE id = ?', [patch.label, id]);
    if (patch.online !== undefined) this.run('UPDATE roots SET online = ? WHERE id = ?', [patch.online ? 1 : 0, id]);
    if (patch.lastScan !== undefined) this.run('UPDATE roots SET last_scan = ? WHERE id = ?', [patch.lastScan, id]);
  }
  /** Remove a folder from the index (files on disk are untouched). */
  removeRoot(id: number) {
    this.transaction(() => {
      const ids = this.all<{ id: number }>('SELECT id FROM files WHERE root_id = ?', [id]).map((r) => Number(r.id));
      this.deleteFileRecords(ids);
      this.db.run('DELETE FROM roots WHERE id = ?', [id]);
    });
    this.touch();
  }
  /** The folder moved (e.g. new drive letter after restoring a backup): rewrite all paths. */
  relocateRoot(id: number, newPath: string) {
    const root = this.getRoot(id);
    if (!root) throw new Error('文件夹不存在');
    const abs = path.resolve(newPath);
    this.transaction(() => {
      const rows = this.all<{ id: number; rel_path: string }>('SELECT id, rel_path FROM files WHERE root_id = ?', [id]);
      for (const r of rows) this.db.run('UPDATE files SET path = ? WHERE id = ?', [path.join(abs, ...String(r.rel_path).split(/[\\/]/)), r.id]);
      this.db.run('UPDATE roots SET path = ?, cloud = ? WHERE id = ?', [abs, detectCloudSync(abs), id]);
    });
    this.touch();
  }

  deleteFileRecords(ids: number[]) {
    for (const id of ids) {
      this.db.run('DELETE FROM file_tags WHERE file_id = ?', [id]);
      this.db.run('DELETE FROM field_values WHERE file_id = ?', [id]);
      this.db.run('DELETE FROM field_suggestions WHERE file_id = ?', [id]);
      // Reminders and publish history outlive the index entry (kept, just unlinked from the file).
      this.db.run('UPDATE reminders SET file_id = NULL WHERE file_id = ?', [id]);
      this.db.run('UPDATE publish_records SET file_id = NULL WHERE file_id = ?', [id]);
      // project canvases keep the card (shown as "no longer in the index") with the last known name/path.
      this.db.run("UPDATE project_items SET file_id = NULL, file_name = COALESCE((SELECT name FROM files WHERE id = ?), file_name), file_path = COALESCE((SELECT path FROM files WHERE id = ?), file_path) WHERE file_id = ?", [id, id, id]);
      this.db.run('DELETE FROM organize_queue WHERE file_id = ?', [id]);
      this.db.run('DELETE FROM rule_runs WHERE file_id = ?', [id]);
      // v0.4: knowledge entries keep the source (shown as missing) with the file's last known name and path.
      this.db.run('UPDATE kb_sources SET file_name = COALESCE((SELECT name FROM files WHERE id = ?), file_name), file_path = COALESCE((SELECT path FROM files WHERE id = ?), file_path), file_id = NULL WHERE file_id = ?', [id, id, id]);
      // v0.4.5+: administrative records keep their last known linked file name when the file leaves the index.
      this.db.run('UPDATE admin_items SET file_name = COALESCE((SELECT name FROM files WHERE id = ?), file_name), file_id = NULL WHERE file_id = ?', [id, id]);
      this.db.run('UPDATE admin_logs SET file_name = COALESCE((SELECT name FROM files WHERE id = ?), file_name), file_id = NULL WHERE file_id = ?', [id, id]);
      this.db.run('UPDATE admin_phones SET file_name = COALESCE((SELECT name FROM files WHERE id = ?), file_name), file_id = NULL WHERE file_id = ?', [id, id]);
      const g = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [id]);
      this.db.run('DELETE FROM version_members WHERE file_id = ?', [id]);
      if (g) this.fixGroup(Number(g.group_id));
      this.db.run('DELETE FROM files WHERE id = ?', [id]);
    }
    this.content?.remove(ids);
    this.touch();
  }

  // ---------------------------------------------------------------- fields
  listFields(): FieldDef[] {
    return this.all<Row>('SELECT * FROM fields ORDER BY sort, id').map((r) => ({
      id: Number(r.id), name: String(r.name), type: r.type as FieldType, options: JSON.parse(String(r.options || '[]')),
      categories: JSON.parse(String(r.categories || '[]')), required: !!r.required, patterns: JSON.parse(String(r.patterns || '[]')),
      sort: Number(r.sort), remind: r.remind === undefined ? [] : JSON.parse(String(r.remind || '[]')),
    }));
  }
  upsertField(f: NewFieldDef): FieldDef {
    const name = f.name.trim();
    if (!name) throw new Error('字段名不能为空');
    if (/[{}|?/\\]/.test(name)) throw new Error('字段名不能包含 { } | ? / \\');
    const clash = this.get<{ id: number }>('SELECT id FROM fields WHERE name = ?', [name]);
    if (clash && Number(clash.id) !== f.id) throw new Error(`已经有叫「${name}」的字段`);
    for (const p of f.patterns ?? []) {
      try {
        new RegExp(p);
      } catch {
        throw new Error(`自动提取规则不是有效的正则表达式：${p}`);
      }
    }
    const remind = f.type === 'date' ? normalizeRemindDays(f.remind ?? []) : [];
    const vals = [name, f.type, JSON.stringify(f.options ?? []), JSON.stringify(f.categories ?? []), f.required ? 1 : 0, JSON.stringify(f.patterns ?? []), f.sort ?? 0];
    const hasRemind = this.hasColumn('fields', 'remind');
    if (f.id) {
      this.run('UPDATE fields SET name=?, type=?, options=?, categories=?, required=?, patterns=?, sort=? WHERE id = ?', [...vals, f.id]);
      if (hasRemind) this.run('UPDATE fields SET remind = ? WHERE id = ?', [JSON.stringify(remind), f.id]);
      return this.listFields().find((x) => x.id === f.id)!;
    }
    this.run('INSERT INTO fields (name, type, options, categories, required, patterns, sort) VALUES (?,?,?,?,?,?,?)', vals);
    const id = this.lastId();
    if (hasRemind) this.run('UPDATE fields SET remind = ? WHERE id = ?', [JSON.stringify(remind), id]);
    return this.listFields().find((x) => x.id === id)!;
  }
  fieldUsage(id: number): number {
    return Number(this.get<{ n: number }>("SELECT COUNT(*) AS n FROM field_values WHERE field_id = ? AND value <> ''", [id])!.n);
  }
  deleteField(id: number) {
    this.run('DELETE FROM field_values WHERE field_id = ?', [id]);
    this.run('DELETE FROM field_suggestions WHERE field_id = ?', [id]);
    this.run('DELETE FROM fields WHERE id = ?', [id]);
  }
  /** Set (or clear with '') a field on many files. Returns the number of files changed. */
  setFieldValue(fileIds: number[], fieldId: number, raw: unknown): number {
    const field = this.listFields().find((f) => f.id === fieldId);
    if (!field) throw new Error('字段不存在');
    const v = normalizeFieldValue(field, raw);
    if (v === null) throw new Error(`「${field.name}」的值格式不对`);
    this.transaction(() => {
      for (const id of fileIds) {
        if (v === '' || v === '[]') this.db.run('DELETE FROM field_values WHERE file_id = ? AND field_id = ?', [id, fieldId]);
        else this.db.run('INSERT INTO field_values (file_id, field_id, value) VALUES (?,?,?) ON CONFLICT(file_id, field_id) DO UPDATE SET value = excluded.value', [id, fieldId, v]);
        this.db.run('DELETE FROM field_suggestions WHERE file_id = ? AND field_id = ?', [id, fieldId]);
      }
    });
    this.touch();
    this.refreshInbox(fileIds);
    return fileIds.length;
  }
  getFieldValues(fileId: number): Record<number, string> {
    const out: Record<number, string> = {};
    for (const r of this.all<Row>('SELECT field_id, value FROM field_values WHERE file_id = ?', [fileId])) out[Number(r.field_id)] = String(r.value);
    return out;
  }
  /** Field values by field name in display form, as used by naming templates. */
  fieldValuesByName(fileIds: number[]): Map<number, Record<string, string>> {
    const fields = new Map(this.listFields().map((f) => [f.id, f]));
    const out = new Map<number, Record<string, string>>();
    for (const id of fileIds) out.set(id, {});
    if (!fileIds.length) return out;
    for (const chunk of chunks(fileIds, 500)) {
      const rows = this.all<Row>(`SELECT file_id, field_id, value FROM field_values WHERE file_id IN (${chunk.map(() => '?').join(',')})`, chunk);
      for (const r of rows) {
        const f = fields.get(Number(r.field_id));
        if (!f) continue;
        out.get(Number(r.file_id))![f.name] = displayFieldValue(f.type, String(r.value));
      }
    }
    return out;
  }
  setSuggestions(fileId: number, list: { fieldId: number; value: string; source: string }[]) {
    for (const s of list) {
      const has = this.get('SELECT 1 FROM field_values WHERE file_id = ? AND field_id = ?', [fileId, s.fieldId]);
      if (has) continue;
      this.db.run('INSERT INTO field_suggestions (file_id, field_id, value, source) VALUES (?,?,?,?) ON CONFLICT(file_id, field_id) DO UPDATE SET value = excluded.value, source = excluded.source', [fileId, s.fieldId, s.value, s.source]);
    }
    this.touch();
  }
  getSuggestions(fileId: number): { fieldId: number; fieldName: string; value: string; source: string }[] {
    return this.all<Row>('SELECT s.field_id, s.value, s.source, f.name FROM field_suggestions s JOIN fields f ON f.id = s.field_id WHERE s.file_id = ? ORDER BY f.sort', [fileId]).map((r) => ({
      fieldId: Number(r.field_id), fieldName: String(r.name), value: String(r.value), source: String(r.source),
    }));
  }
  acceptSuggestions(fileIds: number[], fieldId?: number): number {
    let n = 0;
    const fields = new Map(this.listFields().map((f) => [f.id, f]));
    this.transaction(() => {
      for (const id of fileIds) {
        const rows = this.all<Row>('SELECT field_id, value FROM field_suggestions WHERE file_id = ?' + (fieldId ? ' AND field_id = ?' : ''), fieldId ? [id, fieldId] : [id]);
        for (const r of rows) {
          const f = fields.get(Number(r.field_id));
          if (!f) continue;
          const v = normalizeFieldValue(f, f.type === 'multiselect' ? [String(r.value)] : r.value);
          if (v) {
            this.db.run('INSERT INTO field_values (file_id, field_id, value) VALUES (?,?,?) ON CONFLICT(file_id, field_id) DO UPDATE SET value = excluded.value', [id, f.id, v]);
            n++;
          }
          this.db.run('DELETE FROM field_suggestions WHERE file_id = ? AND field_id = ?', [id, f.id]);
        }
      }
    });
    this.touch();
    this.refreshInbox(fileIds);
    return n;
  }
  dismissSuggestion(fileId: number, fieldId: number) {
    this.run('DELETE FROM field_suggestions WHERE file_id = ? AND field_id = ?', [fileId, fieldId]);
  }

  // ---------------------------------------------------------------- categories & inbox
  setCategory(fileIds: number[], category: string | null) {
    this.transaction(() => {
      for (const id of fileIds) this.db.run('UPDATE files SET category = ? WHERE id = ?', [category, id]);
    });
    this.touch();
    this.refreshInbox(fileIds);
  }
  acceptSuggestedCategory(fileIds: number[]): number {
    let n = 0;
    this.transaction(() => {
      for (const id of fileIds) {
        const r = this.get<Row>('SELECT suggested_category FROM files WHERE id = ?', [id]);
        if (r?.suggested_category) {
          this.db.run('UPDATE files SET category = suggested_category WHERE id = ?', [id]);
          n++;
        }
      }
    });
    this.touch();
    this.refreshInbox(fileIds);
    return n;
  }
  /** Inbox = category not confirmed, or a required field for its category is empty. */
  refreshInbox(fileIds: number[]) {
    const fields = this.listFields().filter((f) => f.required);
    this.transaction(() => {
      for (const id of fileIds) {
        const r = this.get<Row>('SELECT category, inbox_reason FROM files WHERE id = ?', [id]);
        if (!r) continue;
        const cat = r.category as string | null;
        let reason: string | null = null;
        if (!cat) reason = '待确认类别';
        else {
          const vals = this.getFieldValues(id);
          const missing = fields.filter((f) => fieldApplies(f, cat) && !vals[f.id]).map((f) => f.name);
          if (missing.length) reason = `必填字段未填：${missing.join('、')}`;
        }
        this.db.run('UPDATE files SET status = ?, inbox_reason = ? WHERE id = ?', [reason ? 'inbox' : 'filed', reason, id]);
      }
    });
    this.touch();
  }
  /** Keep a file in the inbox with an explanation (e.g. organizing needs a missing field). */
  sendToInbox(fileId: number, reason: string) {
    this.run("UPDATE files SET status = 'inbox', inbox_reason = ? WHERE id = ?", [reason, fileId]);
  }

  // ---------------------------------------------------------------- tags (hierarchy + aliases), notes, favourites
  private tagRows(): { id: number; name: string; parentId: number | null; aliases: string[] }[] {
    return this.all<Row>('SELECT id, name, parent_id, aliases FROM tags ORDER BY name').map((r) => ({
      id: Number(r.id), name: String(r.name), parentId: r.parent_id === null || r.parent_id === undefined ? null : Number(r.parent_id),
      aliases: parseJsonArray(r.aliases),
    }));
  }

  /** All tags with hierarchy, aliases and counts (own files and including descendants), in tree order. */
  listTags(): TagInfo[] {
    const rows = this.tagRows();
    const counts = new Map(this.all<Row>('SELECT tag_id, COUNT(*) AS n FROM file_tags GROUP BY tag_id').map((r) => [Number(r.tag_id), Number(r.n)]));
    const children = new Map<number | null, typeof rows>();
    for (const r of rows) {
      const p = r.parentId !== null && rows.some((x) => x.id === r.parentId) ? r.parentId : null;
      if (!children.has(p)) children.set(p, []);
      children.get(p)!.push(r);
    }
    // Distinct files under each tag (a file tagged both 中东 and 沙特 counts once for 中东).
    const fileSets = new Map<number, Set<number>>();
    for (const r of this.all<Row>('SELECT tag_id, file_id FROM file_tags')) {
      const t = Number(r.tag_id);
      if (!fileSets.has(t)) fileSets.set(t, new Set());
      fileSets.get(t)!.add(Number(r.file_id));
    }
    const out: TagInfo[] = [];
    const walk = (parent: number | null, prefix: string, depth: number, seen: Set<number>): Set<number> => {
      const all = new Set<number>();
      const list = (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      for (const t of list) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        const path = prefix ? `${prefix} > ${t.name}` : t.name;
        const info: TagInfo = { id: t.id, name: t.name, parentId: parent, aliases: t.aliases, count: counts.get(t.id) ?? 0, total: 0, path, depth };
        out.push(info);
        const mine = new Set(fileSets.get(t.id) ?? []);
        for (const f of walk(t.id, path, depth + 1, seen)) mine.add(f);
        info.total = mine.size;
        for (const f of mine) all.add(f);
      }
      return all;
    };
    walk(null, '', 0, new Set());
    return out;
  }

  /** Canonical tag for a name or alias (case-insensitive), or undefined. */
  resolveTag(name: string): { id: number; name: string } | undefined {
    const n = name.trim().toLowerCase();
    if (!n) return undefined;
    const rows = this.tagRows();
    const hit = rows.find((t) => t.name.toLowerCase() === n) ?? rows.find((t) => t.aliases.some((a) => a.toLowerCase() === n));
    return hit ? { id: hit.id, name: hit.name } : undefined;
  }

  /** Tag ids of the given tags (names or aliases) plus all their descendants. */
  expandTagIds(names: string[]): number[] {
    const rows = this.tagRows();
    const out = new Set<number>();
    const kids = (id: number) => rows.filter((r) => r.parentId === id);
    const add = (id: number) => {
      if (out.has(id)) return;
      out.add(id);
      for (const k of kids(id)) add(k.id);
    };
    for (const n of names) {
      const t = this.resolveTag(n);
      if (t) add(t.id);
    }
    return [...out];
  }

  /** Tag names (canonical) for a name/alias plus descendants — used by rule conditions. */
  expandTagNames(names: string[]): Set<string> {
    const ids = new Set(this.expandTagIds(names));
    return new Set(this.tagRows().filter((t) => ids.has(t.id)).map((t) => t.name));
  }

  /** Find or create a tag. "中东 > 沙特" creates/uses 中东 and makes 沙特 its child. Aliases resolve to their tag. */
  ensureTag(raw: string): number | null {
    const parts = raw.split('>').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    let parent: number | null = null;
    let id: number | null = null;
    for (const part of parts) {
      const hit = this.resolveTag(part);
      if (hit) {
        id = hit.id;
        if (parent !== null) {
          const cur = this.get<Row>('SELECT parent_id FROM tags WHERE id = ?', [id]);
          if ((cur?.parent_id === null || cur?.parent_id === undefined) && !this.isDescendant(parent, id)) this.db.run('UPDATE tags SET parent_id = ? WHERE id = ?', [parent, id]);
        }
      } else {
        this.db.run("INSERT INTO tags (name, parent_id, aliases) VALUES (?, ?, '[]')", [part, parent]);
        id = this.lastId();
      }
      parent = id;
    }
    return id;
  }

  /** Is `node` equal to or below `ancestor`? */
  private isDescendant(node: number, ancestor: number): boolean {
    let cur: number | null = node;
    for (let guard = 0; cur !== null && guard < 1000; guard++) {
      if (cur === ancestor) return true;
      const r: Row | undefined = this.get<Row>('SELECT parent_id FROM tags WHERE id = ?', [cur]);
      cur = r?.parent_id === null || r?.parent_id === undefined ? null : Number(r.parent_id);
    }
    return false;
  }

  addTags(fileIds: number[], names: string[]) {
    const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    this.transaction(() => {
      for (const name of clean) {
        const tid = this.ensureTag(name);
        if (tid === null) continue;
        for (const id of fileIds) this.db.run('INSERT OR IGNORE INTO file_tags (file_id, tag_id) VALUES (?, ?)', [id, tid]);
      }
    });
    this.touch();
  }
  removeTags(fileIds: number[], names: string[]) {
    this.transaction(() => {
      for (const name of names) {
        const t = this.resolveTag(name);
        if (!t) continue;
        for (const id of fileIds) this.db.run('DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?', [id, t.id]);
      }
      this.pruneTags();
    });
    this.touch();
  }
  /** Drop unused ad-hoc tags; tags that are part of a hierarchy, have aliases, or are used by a knowledge entry are kept. */
  pruneTags() {
    this.db.run(
      "DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM file_tags) AND id NOT IN (SELECT tag_id FROM kb_tags) AND parent_id IS NULL AND (aliases IS NULL OR aliases = '[]') AND id NOT IN (SELECT parent_id FROM tags WHERE parent_id IS NOT NULL)",
    );
  }

  /** Edit a tag: rename, move under another tag (null = top level), set aliases. */
  updateTag(id: number, patch: { name?: string; parentId?: number | null; aliases?: string[] }) {
    const tag = this.get<Row>('SELECT id, name FROM tags WHERE id = ?', [id]);
    if (!tag) throw new Error('标签不存在');
    const others = this.tagRows().filter((t) => t.id !== id);
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new Error('标签名不能为空');
      if (name.includes('>')) throw new Error('标签名不能包含 >');
      const clash = others.find((t) => t.name.toLowerCase() === name.toLowerCase() || t.aliases.some((a) => a.toLowerCase() === name.toLowerCase()));
      if (clash) throw new Error(`「${name}」已经是标签「${clash.name}」${clash.name.toLowerCase() === name.toLowerCase() ? '' : '的别名'}，可以用「合并」`);
      this.run('UPDATE tags SET name = ? WHERE id = ?', [name, id]);
    }
    if (patch.parentId !== undefined) {
      if (patch.parentId !== null) {
        if (!this.get('SELECT 1 FROM tags WHERE id = ?', [patch.parentId])) throw new Error('上级标签不存在');
        if (this.isDescendant(patch.parentId, id)) throw new Error('不能把标签放到它自己或它的下级下面');
      }
      this.run('UPDATE tags SET parent_id = ? WHERE id = ?', [patch.parentId, id]);
    }
    if (patch.aliases !== undefined) {
      const myName = String(this.get<Row>('SELECT name FROM tags WHERE id = ?', [id])!.name);
      const seen = new Set<string>([myName.toLowerCase()]);
      const aliases = patch.aliases.map((a) => a.trim()).filter((a) => a && !a.includes('>') && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
      for (const a of aliases) {
        const clash = others.find((t) => t.name.toLowerCase() === a.toLowerCase() || t.aliases.some((x) => x.toLowerCase() === a.toLowerCase()));
        if (clash) throw new Error(`别名「${a}」已被标签「${clash.name}」使用${clash.name.toLowerCase() === a.toLowerCase() ? '（可以用「合并」把两个标签合成一个）' : ''}`);
      }
      this.run('UPDATE tags SET aliases = ? WHERE id = ?', [JSON.stringify(aliases), id]);
    }
  }

  /** Create a structural tag (no files yet), optionally under a parent. */
  createTag(name: string, parentId: number | null = null): number {
    const n = name.trim();
    if (!n || n.includes('>')) throw new Error('标签名不能为空，也不能包含 >');
    if (this.resolveTag(n)) throw new Error(`已经有标签或别名叫「${n}」`);
    this.run("INSERT INTO tags (name, parent_id, aliases) VALUES (?, ?, '[]')", [n, parentId]);
    return this.lastId();
  }

  /** Merge tag `fromId` into `intoId`: files move over, its name becomes an alias, children are re-parented. */
  mergeTags(fromId: number, intoId: number) {
    if (fromId === intoId) return;
    const from = this.tagRows().find((t) => t.id === fromId);
    const into = this.tagRows().find((t) => t.id === intoId);
    if (!from || !into) throw new Error('标签不存在');
    if (this.isDescendant(intoId, fromId)) throw new Error('不能合并到自己的下级标签里');
    this.transaction(() => {
      this.db.run('INSERT OR IGNORE INTO file_tags (file_id, tag_id) SELECT file_id, ? FROM file_tags WHERE tag_id = ?', [intoId, fromId]);
      this.db.run('DELETE FROM file_tags WHERE tag_id = ?', [fromId]);
      this.db.run('INSERT OR IGNORE INTO kb_tags (entry_id, tag_id) SELECT entry_id, ? FROM kb_tags WHERE tag_id = ?', [intoId, fromId]);
      this.db.run('DELETE FROM kb_tags WHERE tag_id = ?', [fromId]);
      this.db.run('UPDATE tags SET parent_id = ? WHERE parent_id = ?', [intoId, fromId]);
      const aliases = [...new Set([...into.aliases, from.name, ...from.aliases])].filter((a) => a.toLowerCase() !== into.name.toLowerCase());
      this.db.run('UPDATE tags SET aliases = ? WHERE id = ?', [JSON.stringify(aliases), intoId]);
      this.db.run('DELETE FROM tags WHERE id = ?', [fromId]);
    });
    this.touch();
  }

  /** Delete a tag (metadata only): files lose it, its children move up one level. */
  deleteTag(id: number) {
    const t = this.get<Row>('SELECT parent_id FROM tags WHERE id = ?', [id]);
    if (!t) return;
    this.transaction(() => {
      this.db.run('UPDATE tags SET parent_id = ? WHERE parent_id = ?', [t.parent_id ?? null, id]);
      this.db.run('DELETE FROM file_tags WHERE tag_id = ?', [id]);
      this.db.run('DELETE FROM kb_tags WHERE tag_id = ?', [id]);
      this.db.run('DELETE FROM tags WHERE id = ?', [id]);
    });
    this.touch();
  }

  // ---------------------------------------------------------------- metadata snapshots (undo for triage and rules)
  snapshotMeta(fileIds: number[]): MetaSnapshot[] {
    return fileIds.map((id) => {
      const r = this.get<Row>('SELECT category FROM files WHERE id = ?', [id]);
      const tags = this.all<Row>('SELECT t.name FROM file_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.file_id = ? ORDER BY t.name', [id]).map((x) => String(x.name));
      return { fileId: id, category: (r?.category as string) ?? null, tags, fields: this.getFieldValues(id) };
    });
  }
  /** Put category, tags and field values back exactly as in the snapshot. */
  restoreMeta(snaps: MetaSnapshot[]) {
    this.transaction(() => {
      for (const s of snaps) {
        if (!this.get('SELECT 1 FROM files WHERE id = ?', [s.fileId])) continue;
        this.db.run('UPDATE files SET category = ? WHERE id = ?', [s.category, s.fileId]);
        this.db.run('DELETE FROM file_tags WHERE file_id = ?', [s.fileId]);
        for (const name of s.tags) {
          const tid = this.ensureTag(name);
          if (tid !== null) this.db.run('INSERT OR IGNORE INTO file_tags (file_id, tag_id) VALUES (?, ?)', [s.fileId, tid]);
        }
        this.db.run('DELETE FROM field_values WHERE file_id = ?', [s.fileId]);
        for (const [fid, v] of Object.entries(s.fields)) {
          if (this.get('SELECT 1 FROM fields WHERE id = ?', [Number(fid)])) this.db.run('INSERT INTO field_values (file_id, field_id, value) VALUES (?,?,?)', [s.fileId, Number(fid), v]);
        }
      }
      this.pruneTags();
    });
    this.touch();
    this.refreshInbox(snaps.map((s) => s.fileId));
  }

  setNote(fileId: number, note: string) {
    this.run('UPDATE files SET note = ? WHERE id = ?', [note, fileId]);
  }
  setFavorite(fileIds: number[], fav: boolean) {
    this.transaction(() => {
      for (const id of fileIds) this.db.run('UPDATE files SET favorite = ? WHERE id = ?', [fav ? 1 : 0, id]);
    });
    this.touch();
  }
  markOpened(fileId: number) {
    this.run('UPDATE files SET last_opened = ? WHERE id = ?', [Date.now(), fileId]);
  }
  setMedia(fileId: number, m: { width?: number | null; height?: number | null; duration?: number | null; thumb?: string; thumbFrames?: number }) {
    const sets: string[] = [];
    const vals: SqlValue[] = [];
    for (const [k, col] of [['width', 'width'], ['height', 'height'], ['duration', 'duration'], ['thumb', 'thumb'], ['thumbFrames', 'thumb_frames']] as const) {
      const v = (m as any)[k];
      if (v !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(v);
      }
    }
    if (sets.length) this.run(`UPDATE files SET ${sets.join(', ')} WHERE id = ?`, [...vals, fileId]);
  }

  // ---------------------------------------------------------------- queries
  private mapFile(r: Row): FileRow {
    return {
      id: Number(r.id), rootId: Number(r.root_id), path: String(r.path), relPath: String(r.rel_path), name: String(r.name), ext: String(r.ext ?? ''),
      kind: String(r.kind), size: Number(r.size), mtime: Number(r.mtime), hashPartial: (r.hash_partial as string) ?? null, hashFull: (r.hash_full as string) ?? null,
      width: r.width === null ? null : Number(r.width), height: r.height === null ? null : Number(r.height), duration: r.duration === null ? null : Number(r.duration),
      category: (r.category as string) ?? null, suggestedCategory: (r.suggested_category as string) ?? null, status: r.status as FileRow['status'],
      inboxReason: (r.inbox_reason as string) ?? null, originalName: String(r.original_name ?? r.name), note: String(r.note ?? ''), favorite: !!r.favorite,
      thumb: String(r.thumb ?? 'none'), thumbFrames: Number(r.thumb_frames ?? 0), addedAt: Number(r.added_at), lastOpened: r.last_opened === null ? null : Number(r.last_opened),
      rootOnline: r.root_online === null || r.root_online === undefined ? true : !!r.root_online, versionCount: Number(r.version_count ?? 0), tags: [], fields: {},
      textStatus: (r.text_status as string) ?? null, publish: [],
    };
  }

  getFile(id: number): FileRow | undefined {
    const r = this.get<Row>(`SELECT ${FILE_COLS} FROM files f LEFT JOIN roots r ON r.id = f.root_id WHERE f.id = ?`, [id]);
    if (!r) return undefined;
    const f = this.mapFile(r);
    this.attachExtras([f]);
    return f;
  }
  getFileByPath(p: string): FileRow | undefined {
    const r = this.get<{ id: number }>('SELECT id FROM files WHERE path = ?', [p]);
    return r ? this.getFile(Number(r.id)) : undefined;
  }

  private attachExtras(rows: FileRow[]) {
    if (!rows.length) return;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const fields = new Map(this.listFields().map((f) => [f.id, f]));
    for (const chunk of chunks(rows.map((r) => r.id), 900)) {
      const ph = chunk.map(() => '?').join(',');
      for (const t of this.all<Row>(`SELECT ft.file_id, t.name FROM file_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.file_id IN (${ph}) ORDER BY t.name`, chunk)) {
        byId.get(Number(t.file_id))?.tags.push(String(t.name));
      }
      for (const v of this.all<Row>(`SELECT file_id, field_id, value FROM field_values WHERE file_id IN (${ph})`, chunk)) {
        const f = fields.get(Number(v.field_id));
        const row = byId.get(Number(v.file_id));
        if (f && row) row.fields[String(f.id)] = String(v.value);
      }
      for (const p of this.all<Row>(`SELECT file_id, platform, status, publish_date FROM publish_records WHERE file_id IN (${ph}) ORDER BY publish_date`, chunk)) {
        byId.get(Number(p.file_id))?.publish.push({ platform: String(p.platform ?? ''), status: String(p.status), date: String(p.publish_date ?? '') });
      }
    }
  }

  /** SQL condition for a "not finished" view. */
  private unfinishedSql(kind: UnfinishedKind): { sql: string; params: SqlValue[] } {
    switch (kind) {
      case 'untagged':
        return { sql: 'NOT EXISTS (SELECT 1 FROM file_tags ft WHERE ft.file_id = f.id)', params: [] };
      case 'uncategorized':
        return { sql: 'f.category IS NULL', params: [] };
      case 'missing-required':
        return { sql: "f.category IS NOT NULL AND f.status = 'inbox' AND f.inbox_reason LIKE '必填字段未填%'", params: [] };
      case 'missing-dates': {
        // Date fields with reminders that apply to the file's category but are still empty.
        const parts: string[] = [];
        const params: SqlValue[] = [];
        for (const fd of this.listFields().filter((x) => x.type === 'date' && x.remind?.length && x.categories.length)) {
          parts.push(`(f.category IN (${fd.categories.map(() => '?').join(',')}) AND NOT EXISTS (SELECT 1 FROM field_values fv WHERE fv.file_id = f.id AND fv.field_id = ? AND fv.value <> ''))`);
          params.push(...fd.categories, fd.id);
        }
        return parts.length ? { sql: `(${parts.join(' OR ')})`, params } : { sql: '0', params: [] };
      }
    }
  }

  /** Tag ids matched exactly by a search term (name or alias), with descendants. */
  private tagIdsForTerm(term: string): number[] {
    return this.resolveTag(term) ? this.expandTagIds([term]) : [];
  }

  query(filter: QueryFilter = {}): FileRow[] {
    const where: string[] = ['1=1'];
    const params: SqlValue[] = [];
    if (filter.ids) {
      if (!filter.ids.length) return [];
      where.push(`f.id IN (${filter.ids.map(() => '?').join(',')})`);
      params.push(...filter.ids);
    }
    if (filter.view === 'inbox') where.push("f.status = 'inbox'");
    if (filter.view === 'favorites') where.push('f.favorite = 1');
    if (filter.view === 'recent') where.push('f.last_opened IS NOT NULL');
    if (filter.category === null) where.push('f.category IS NULL');
    else if (filter.category) {
      where.push('f.category = ?');
      params.push(filter.category);
    }
    if (filter.kind) {
      where.push('f.kind = ?');
      params.push(filter.kind);
    }
    if (filter.rootId) {
      where.push('f.root_id = ?');
      params.push(filter.rootId);
    }
    if (filter.dateFrom) {
      where.push('f.mtime >= ?');
      params.push(localDayStart(filter.dateFrom));
    }
    if (filter.dateTo) {
      where.push('f.mtime < ?');
      params.push(localDayStart(filter.dateTo) + 86400000);
    }
    for (const t of filter.tags ?? []) {
      // A parent tag includes its children; aliases resolve to their tag.
      const ids = this.expandTagIds([t]);
      if (!ids.length) {
        where.push('0');
        continue;
      }
      where.push(`EXISTS (SELECT 1 FROM file_tags ft WHERE ft.file_id = f.id AND ft.tag_id IN (${ids.join(',')}))`);
    }
    if (filter.unfinished) {
      const u = this.unfinishedSql(filter.unfinished);
      where.push(u.sql);
      params.push(...u.params);
    }
    for (const ff of filter.fieldFilters ?? []) {
      const sub = 'SELECT value FROM field_values fv WHERE fv.file_id = f.id AND fv.field_id = ?';
      switch (ff.op) {
        case 'empty':
          where.push(`NOT EXISTS (${sub} AND value <> '')`);
          params.push(ff.fieldId);
          break;
        case 'notempty':
          where.push(`EXISTS (${sub} AND value <> '')`);
          params.push(ff.fieldId);
          break;
        case 'eq':
          where.push(`EXISTS (${sub} AND (value = ? OR value LIKE ?))`);
          params.push(ff.fieldId, ff.value ?? '', `%"${(ff.value ?? '').replace(/"/g, '')}"%`);
          break;
        case 'contains':
          where.push(`EXISTS (${sub} AND value LIKE ?)`);
          params.push(ff.fieldId, `%${ff.value ?? ''}%`);
          break;
        case 'gte':
        case 'lte': {
          const num = ff.value !== undefined && ff.value !== '' && !Number.isNaN(Number(ff.value));
          where.push(`EXISTS (${sub} AND ${num ? 'CAST(value AS REAL)' : 'value'} ${ff.op === 'gte' ? '>=' : '<='} ?)`);
          params.push(ff.fieldId, num ? Number(ff.value) : ff.value ?? '');
          break;
        }
      }
    }
    const terms = (filter.q ?? '').trim().split(/\s+/).filter(Boolean);
    const useContent = !!this.content && filter.content !== false;
    const contentHits = new Map<string, Set<number>>();
    for (const term of terms) {
      // % and _ typed by the user are literal characters.
      const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const L = "LIKE ? ESCAPE '\\'";
      const parts = [
        `f.name ${L}`, `f.rel_path ${L}`, `f.original_name ${L}`, `f.note ${L}`, `f.category ${L}`,
        `EXISTS (SELECT 1 FROM file_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.file_id = f.id AND (t.name ${L} OR t.aliases ${L}))`,
        `EXISTS (SELECT 1 FROM field_values fv WHERE fv.file_id = f.id AND fv.value ${L})`,
      ];
      const ps: SqlValue[] = [like, like, like, like, like, like, like, like];
      // "中东" also finds files tagged 沙特 (child); "KSA" finds files tagged 沙特 (alias).
      const tagIds = this.tagIdsForTerm(term);
      if (tagIds.length) parts.push(`EXISTS (SELECT 1 FROM file_tags ft WHERE ft.file_id = f.id AND ft.tag_id IN (${tagIds.join(',')}))`);
      if (useContent) {
        const hits = this.content!.search(term).filter((n) => Number.isInteger(n));
        contentHits.set(term, new Set(hits));
        if (hits.length) parts.push(`f.id IN (${hits.join(',')})`);
      }
      const month = /^(\d{1,2})月$/.exec(term);
      if (month && Number(month[1]) >= 1 && Number(month[1]) <= 12) {
        parts.push("strftime('%m', f.mtime / 1000, 'unixepoch', 'localtime') = ?");
        ps.push(String(Number(month[1])).padStart(2, '0'));
      }
      const year = /^(20\d{2})年?$/.exec(term);
      if (year) {
        parts.push("strftime('%Y', f.mtime / 1000, 'unixepoch', 'localtime') = ?");
        ps.push(year[1]);
      }
      where.push(`(${parts.join(' OR ')})`);
      params.push(...ps);
    }
    if (!filter.allVersions) {
      where.push(
        'f.id NOT IN (SELECT vm.file_id FROM version_members vm JOIN version_groups g ON g.id = vm.group_id WHERE vm.file_id <> g.current_file_id)',
      );
    }
    const order = {
      mtime_desc: 'f.mtime DESC', mtime_asc: 'f.mtime ASC', name_asc: 'f.name COLLATE NOCASE ASC', size_desc: 'f.size DESC',
      added_desc: 'f.added_at DESC, f.id DESC', opened_desc: 'f.last_opened DESC',
    }[filter.sort ?? (filter.view === 'recent' ? 'opened_desc' : 'mtime_desc')];
    const sql = `SELECT ${FILE_COLS} FROM files f LEFT JOIN roots r ON r.id = f.root_id WHERE ${where.join(' AND ')} ORDER BY ${order}, f.id DESC${filter.limit ? ` LIMIT ${Math.floor(filter.limit)}` : ''}`;
    const rows = this.all<Row>(sql, params).map((r) => this.mapFile(r));
    this.attachExtras(rows);
    if (useContent && terms.length) {
      // Excerpts for files whose document text matched (first 300 results).
      const ids = rows.slice(0, 300).map((r) => r.id).filter((id) => terms.some((t) => contentHits.get(t)?.has(id)));
      if (ids.length) {
        const sn = this.content!.snippets(ids, terms);
        for (const r of rows) if (sn.has(r.id)) r.snippet = sn.get(r.id);
      }
    }
    return rows;
  }

  unfinishedCounts(): Record<UnfinishedKind, number> {
    const out = {} as Record<UnfinishedKind, number>;
    for (const k of ['untagged', 'uncategorized', 'missing-required', 'missing-dates'] as UnfinishedKind[]) {
      const u = this.unfinishedSql(k);
      out[k] = Number(this.get<Row>(`SELECT COUNT(*) AS n FROM files f WHERE ${u.sql}`, u.params)!.n);
    }
    return out;
  }

  counts(): { all: number; inbox: number; favorites: number; recent: number; categories: Record<string, number>; uncategorized: number; proposals: number; dupes: number; unfinished: Record<UnfinishedKind, number> } {
    const all = Number(this.get<Row>('SELECT COUNT(*) AS n FROM files')!.n);
    const inbox = Number(this.get<Row>("SELECT COUNT(*) AS n FROM files WHERE status = 'inbox'")!.n);
    const favorites = Number(this.get<Row>('SELECT COUNT(*) AS n FROM files WHERE favorite = 1')!.n);
    const recent = Number(this.get<Row>('SELECT COUNT(*) AS n FROM files WHERE last_opened IS NOT NULL')!.n);
    const categories: Record<string, number> = {};
    for (const r of this.all<Row>('SELECT category, COUNT(*) AS n FROM files WHERE category IS NOT NULL GROUP BY category')) categories[String(r.category)] = Number(r.n);
    const uncategorized = Number(this.get<Row>('SELECT COUNT(*) AS n FROM files WHERE category IS NULL')!.n);
    return { all, inbox, favorites, recent, categories, uncategorized, proposals: this.versionProposals().length, dupes: this.duplicates().length, unfinished: this.unfinishedCounts() };
  }

  // ---------------------------------------------------------------- duplicates
  /** Groups of files with the same fast fingerprint; `confirmed` once full hashes match. */
  duplicates(): { hash: string; confirmed: boolean; files: FileRow[] }[] {
    const hashes = this.all<Row>('SELECT hash_partial AS h FROM files WHERE hash_partial IS NOT NULL GROUP BY hash_partial HAVING COUNT(*) > 1');
    const out: { hash: string; confirmed: boolean; files: FileRow[] }[] = [];
    for (const h of hashes) {
      const ids = this.all<{ id: number }>('SELECT id FROM files WHERE hash_partial = ? ORDER BY mtime', [h.h]).map((r) => Number(r.id));
      const files = this.query({ ids, allVersions: true, sort: 'mtime_asc' });
      const fulls = new Set(files.map((f) => f.hashFull));
      out.push({ hash: String(h.h), confirmed: fulls.size === 1 && !fulls.has(null), files });
    }
    return out;
  }
  setFullHash(id: number, h: string) {
    this.run('UPDATE files SET hash_full = ? WHERE id = ?', [h, id]);
  }

  // ---------------------------------------------------------------- versions
  versionProposals(): VersionProposal[] {
    const inGroups = new Set(this.all<{ file_id: number }>('SELECT file_id FROM version_members').map((r) => Number(r.file_id)));
    const dismissed = new Set(this.all<{ key: string }>('SELECT key FROM version_dismissed').map((r) => String(r.key)));
    const files = this.all<Row>('SELECT id, path, name, ext, mtime, category FROM files').map((r) => ({
      id: Number(r.id), path: String(r.path), name: String(r.name), ext: String(r.ext ?? ''), mtime: Number(r.mtime), category: (r.category as string) ?? null,
    }));
    return proposeVersionGroups(files, { excludeIds: inGroups, dismissed });
  }
  dismissProposal(key: string) {
    this.run('INSERT OR IGNORE INTO version_dismissed (key) VALUES (?)', [key]);
  }
  /** Create a version group from files ordered oldest → newest; the newest becomes current. */
  createVersionGroup(fileIds: number[], name?: string): number {
    if (fileIds.length < 2) throw new Error('至少选择两个文件才能组成版本组');
    const rows = this.query({ ids: fileIds, allVersions: true });
    const order = fileIds.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);
    let gid = 0;
    this.transaction(() => {
      // Files already in another group are moved into the new one.
      for (const id of fileIds) {
        const g = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [id]);
        this.db.run('DELETE FROM version_members WHERE file_id = ?', [id]);
        if (g) this.fixGroup(Number(g.group_id));
      }
      const current = order[order.length - 1];
      this.db.run('INSERT INTO version_groups (name, current_file_id, created_at) VALUES (?, ?, ?)', [name || cleanBaseName(current.originalName || current.name) || current.name, current.id, Date.now()]);
      gid = this.lastId();
      order.forEach((f, i) => this.db.run('INSERT INTO version_members (group_id, file_id, version_no) VALUES (?, ?, ?)', [gid, f.id, i + 1]));
    });
    this.touch();
    return gid;
  }
  /** Keep a group consistent after a member left: dissolve if < 2, re-pick current if needed. */
  private fixGroup(groupId: number) {
    const members = this.all<Row>('SELECT file_id, version_no FROM version_members WHERE group_id = ? ORDER BY version_no', [groupId]);
    if (members.length < 2) {
      this.db.run('DELETE FROM version_members WHERE group_id = ?', [groupId]);
      this.db.run('DELETE FROM version_groups WHERE id = ?', [groupId]);
      return;
    }
    const g = this.get<Row>('SELECT current_file_id FROM version_groups WHERE id = ?', [groupId]);
    if (!members.some((m) => Number(m.file_id) === Number(g?.current_file_id))) {
      this.db.run('UPDATE version_groups SET current_file_id = ? WHERE id = ?', [Number(members[members.length - 1].file_id), groupId]);
    }
  }
  getVersionGroupOf(fileId: number): VersionGroupInfo | null {
    const m = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [fileId]);
    return m ? this.getVersionGroup(Number(m.group_id)) : null;
  }
  getVersionGroup(groupId: number): VersionGroupInfo | null {
    const g = this.get<Row>('SELECT * FROM version_groups WHERE id = ?', [groupId]);
    if (!g) return null;
    const members = this.all<Row>(
      'SELECT vm.file_id, vm.version_no, vm.mark, vm.note, f.name, f.path, f.mtime, f.size FROM version_members vm JOIN files f ON f.id = vm.file_id WHERE vm.group_id = ? ORDER BY vm.version_no DESC',
      [groupId],
    ).map((r) => ({
      fileId: Number(r.file_id), versionNo: Number(r.version_no), mark: String(r.mark ?? ''), note: String(r.note ?? ''), name: String(r.name), path: String(r.path),
      mtime: Number(r.mtime), size: Number(r.size),
    }));
    return { id: Number(g.id), name: String(g.name), currentFileId: Number(g.current_file_id), members };
  }
  listVersionGroups(): { id: number; name: string; currentFileId: number; members: { fileId: number; versionNo: number }[] }[] {
    const groups = this.all<Row>('SELECT id, name, current_file_id FROM version_groups');
    const members = this.all<Row>('SELECT group_id, file_id, version_no FROM version_members');
    return groups.map((g) => ({
      id: Number(g.id), name: String(g.name ?? ''), currentFileId: Number(g.current_file_id),
      members: members.filter((m) => Number(m.group_id) === Number(g.id)).map((m) => ({ fileId: Number(m.file_id), versionNo: Number(m.version_no) })),
    }));
  }
  setCurrentVersion(groupId: number, fileId: number) {
    const m = this.get('SELECT 1 FROM version_members WHERE group_id = ? AND file_id = ?', [groupId, fileId]);
    if (!m) throw new Error('这个文件不在该版本组里');
    this.run('UPDATE version_groups SET current_file_id = ? WHERE id = ?', [fileId, groupId]);
  }
  setVersionMeta(fileId: number, patch: { mark?: string; note?: string }) {
    if (patch.mark !== undefined) this.run('UPDATE version_members SET mark = ? WHERE file_id = ?', [patch.mark, fileId]);
    if (patch.note !== undefined) this.run('UPDATE version_members SET note = ? WHERE file_id = ?', [patch.note, fileId]);
  }
  /** Attach a derived artifact (e.g. stamped PDF) to the source file's version group, creating one if absent. */
  attachDerivedVersion(sourceFileId: number, derivedFileId: number, mark = '已盖章', note = ''): VersionGroupInfo {
    const existing = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [sourceFileId]);
    if (!existing) {
      const gid = this.createVersionGroup([sourceFileId, derivedFileId]);
      this.setVersionMeta(derivedFileId, { mark, note });
      return this.getVersionGroup(gid)!;
    }
    const groupId = Number(existing.group_id);
    this.transaction(() => {
      const prev = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [derivedFileId]);
      if (prev) {
        this.db.run('DELETE FROM version_members WHERE file_id = ?', [derivedFileId]);
        if (Number(prev.group_id) !== groupId) this.fixGroup(Number(prev.group_id));
      }
      const maxNo = Number(this.get<{ n: number }>('SELECT COALESCE(MAX(version_no), 0) AS n FROM version_members WHERE group_id = ?', [groupId])!.n);
      this.db.run('INSERT INTO version_members (group_id, file_id, version_no, mark, note) VALUES (?, ?, ?, ?, ?)', [groupId, derivedFileId, maxNo + 1, mark, note]);
      this.db.run('UPDATE version_groups SET current_file_id = ? WHERE id = ?', [derivedFileId, groupId]);
    });
    this.touch();
    return this.getVersionGroup(groupId)!;
  }
  removeFromGroup(fileId: number) {
    const g = this.get<{ group_id: number }>('SELECT group_id FROM version_members WHERE file_id = ?', [fileId]);
    if (!g) return;
    this.db.run('DELETE FROM version_members WHERE file_id = ?', [fileId]);
    this.fixGroup(Number(g.group_id));
    this.touch();
  }

  // ---------------------------------------------------------------- smart folders
  listSmartFolders(): SmartFolder[] {
    return this.all<Row>('SELECT * FROM smart_folders ORDER BY id').map((r) => ({ id: Number(r.id), name: String(r.name), filter: JSON.parse(String(r.filter)) }));
  }
  saveSmartFolder(name: string, filter: QueryFilter, id?: number): number {
    const clean = { ...filter };
    delete clean.ids;
    if (id) {
      this.run('UPDATE smart_folders SET name = ?, filter = ? WHERE id = ?', [name, JSON.stringify(clean), id]);
      return id;
    }
    this.run('INSERT INTO smart_folders (name, filter, created_at) VALUES (?, ?, ?)', [name, JSON.stringify(clean), Date.now()]);
    return this.lastId();
  }
  deleteSmartFolder(id: number) {
    this.run('DELETE FROM smart_folders WHERE id = ?', [id]);
  }

  // ---------------------------------------------------------------- organize batches
  saveBatch(log: OpLog) {
    this.run(
      'INSERT INTO batches (id, root_id, created_at, status, moved, skipped, log) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, moved = excluded.moved, skipped = excluded.skipped, log = excluded.log',
      [log.batchId, log.rootId, log.createdAt, log.status, log.entries.length, log.skipped.length, JSON.stringify(log)],
    );
  }
  listBatches(): BatchRec[] {
    return this.all<Row>('SELECT id, root_id, created_at, status, moved, skipped FROM batches ORDER BY created_at DESC').map((r) => ({
      id: String(r.id), rootId: Number(r.root_id), createdAt: Number(r.created_at), status: String(r.status), moved: Number(r.moved), skipped: Number(r.skipped),
    }));
  }
  getBatch(id: string): OpLog | null {
    const r = this.get<{ log: string }>('SELECT log FROM batches WHERE id = ?', [id]);
    return r ? (JSON.parse(String(r.log)) as OpLog) : null;
  }
  /** Update indexed paths after files were moved by organize/undo. */
  applyMoves(rootPath: string, moves: { fileId: number; to: string }[]) {
    this.transaction(() => {
      for (const m of moves) {
        const rel = path.relative(rootPath, m.to);
        this.db.run('UPDATE files SET path = ?, rel_path = ?, name = ? WHERE id = ?', [m.to, rel, path.basename(m.to), m.fileId]);
      }
    });
    this.touch();
  }
}

export function parseJsonArray(v: unknown): string[] {
  try {
    const a = JSON.parse(String(v ?? '[]'));
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
}

export function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export function localDayStart(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
}

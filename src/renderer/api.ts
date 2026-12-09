import type { SpreadsheetPreview } from '../core/content';
import type { FileRow, QueryFilter, RootRec, SmartFolder, AppConfig, VersionGroupInfo, BatchRec, TagInfo, UnfinishedKind, MetaSnapshot, ContentMode, TriageKey, StartupView } from '../core/store';
import type { FieldDef, NewFieldDef } from '../core/fields';
import type { Plan, OpLog, NamingRule } from '../core/organize';
import type { ReminderItem, NewReminder } from '../core/reminders';
import type { Rule, NewRule, FilePlan, RuleLogRec, QueueItem, Condition, Action, Trigger, Change } from '../core/rules';
import type { PublishRecord, NewPublishRecord, PublishStatus, StaleSocialAccount } from '../core/publish';
import type { VaultEntrySummary, VaultEntry, EntryInput, GenOptions } from '../core/vault';
import type { KbEntry, KbEntryInput, KbFilter, KbCounts, KbSource, KbSourceInput, KbOwner, KbSort, SourceDiff } from '../core/knowledge';
import {
  BOARD_PERSPECTIVES, RELATION_TYPES, computeSourceHash, isDerivedCardStale,
  type Board, type BoardItem, type BoardEdge, type BoardItemMeta, type BoardEdgeMeta, type EdgeKind,
  type RelationType, type BoardPerspective, type Viewport, type ProjectRec, type ProjectHit, type KbCard,
} from '../core/projects';
import type {
  AnalyzeRelationOpts, AnalyzeSynthesisOpts, BoardCardContext, ConflictResolution, DiscoverySuggestion,
  HarvestAnalyzeResult, HarvestApplyItem, HarvestApplyResult, HarvestCandidate, HarvestScope, HarvestSourceRef,
  RelationAnalyzeResponse, RelationResult, SynthesisAnalyzeResponse, SynthesisResult,
} from '../core/boardai';
import type { KbPrefill, CardPrefill } from '../core/kbcanvas';
import type { AskResult, EntryHit, PassageHit } from '../core/kbsearch';
import type { AiAnswer, ContextItem, ReconcileProposal } from '../core/kbai';
import type { AiConfig } from '../core/ai';
import type {
  ApplyFileAnalysisItem, FileAiConfidence, FileAiOwner, FileAnalysisBatchResult,
  FileAnalysisPreviewItem, FileAnalysisResult,
} from '../core/fileai';
import type { HandbookOptions } from '../core/kbexport';
import type { DailySummary, DailyDriveStat, DailyReminderBrief } from '../core/daily';
import type { OnboardingTemplate, OnboardingTemplateId, OwnerGuess, QuickFolderOption, OnboardingSummary, OnboardingResult } from '../core/onboarding';
import type { WorkLogRange, WorkLogAction, WorkLogOptions, WorkLogItem, WorkLogProjectGroup, WorkLogDay, WorkLogResult } from '../core/worklog';
import {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_LOG_ACTION_LABEL, ADMIN_PHONE_STATUS_LABEL,
  ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL, SAMPLE_STATUS_LABEL, formatAdminLogAction,
  type AdminItemMode, type AdminItemStatus, type AdminLogAction, type AdminPhoneStatus,
  type AdminSocialStatus, type SampleStatus, type SealMeta, type SealMode,
} from '../core/adminMeta';
import type {
  AdjustAdminItemInput, AdminItem, AdminItemInput, AdminLog, AdminPhone, AdminPhoneInput,
  AdminSocialAccount, AdminSocialAccountInput, AdminSummary, BatchCheckoutInput, BatchReturnInput,
  CheckoutInput, CounterpartyDossier, PersonHandover, RecordSealInput, SocialAccountSuggestion,
} from '../core/admin';
import type { CrossPageStampOption, StampPlacement } from '../core/stamp';
import { getCurrentLocale } from './i18n';

export type { SpreadsheetPreview, FileRow, QueryFilter, RootRec, SmartFolder, AppConfig, VersionGroupInfo, FieldDef, NewFieldDef, Plan, OpLog, NamingRule, BatchRec, StartupView };
export type { TagInfo, UnfinishedKind, MetaSnapshot, ContentMode, TriageKey, ReminderItem, NewReminder, Rule, NewRule, FilePlan, RuleLogRec, QueueItem, Condition, Action, Trigger, Change };
export type { PublishRecord, NewPublishRecord, PublishStatus, StaleSocialAccount, VaultEntrySummary, VaultEntry, EntryInput, GenOptions };
export type { KbEntry, KbEntryInput, KbFilter, KbCounts, KbSource, KbSourceInput, KbOwner, KbSort, SourceDiff, AskResult, EntryHit, PassageHit, AiAnswer, ContextItem, ReconcileProposal, AiConfig, HandbookOptions };
export type { Board, BoardItem, BoardEdge, BoardItemMeta, BoardEdgeMeta, EdgeKind, RelationType, BoardPerspective, Viewport, ProjectRec, ProjectHit, KbCard, KbPrefill, CardPrefill };
export type {
  AnalyzeRelationOpts, AnalyzeSynthesisOpts, BoardCardContext, ConflictResolution, DiscoverySuggestion,
  HarvestAnalyzeResult, HarvestApplyItem, HarvestApplyResult, HarvestCandidate, HarvestScope, HarvestSourceRef,
  RelationAnalyzeResponse, RelationResult, SynthesisAnalyzeResponse, SynthesisResult,
};
export { BOARD_PERSPECTIVES, RELATION_TYPES, computeSourceHash, isDerivedCardStale };
export type Confidence = 'high' | 'medium' | 'low';
export type BoardData = Board & { fileState: Record<number, 'ok' | 'offline' | 'missing'> };
export interface AiRequest { kind: 'ask' | 'summary' | 'extract' | 'classify'; fileIds?: number[]; projectId?: number; question?: string }
export interface AiPreview {
  host: string; model: string; provider: string;
  files: { fileId: number; name: string; chars: number; total: number; truncated: boolean }[];
  excluded: { id: number; name: string; reason: string }[];
  project: { name: string; noteChars: number; canvasChars: number } | null;
  totalChars: number; requests: number; sample: string; consented: boolean;
}
export interface AiResult {
  kind: AiRequest['kind']; text: string; cites?: number[]; files?: { id: number; name: string }[];
  excluded: { id: number; name: string; reason: string }[];
  results: { fileId: number; name: string; added: number; items: { label: string; value: string; confidence: Confidence; reason: string; quote?: string }[]; error?: string }[];
}
export type { ApplyFileAnalysisItem, FileAiConfidence, FileAiOwner, FileAnalysisBatchResult, FileAnalysisPreviewItem, FileAnalysisResult };
export type { DailySummary, DailyDriveStat, DailyReminderBrief };
export type { OnboardingTemplate, OnboardingTemplateId, OwnerGuess, QuickFolderOption, OnboardingSummary, OnboardingResult };
export type { WorkLogRange, WorkLogAction, WorkLogOptions, WorkLogItem, WorkLogProjectGroup, WorkLogDay, WorkLogResult };
export type {
  AdjustAdminItemInput, AdminItem, AdminItemInput, AdminItemMode, AdminItemStatus, AdminLog, AdminLogAction,
  AdminPhone, AdminPhoneInput, AdminPhoneStatus, AdminSocialAccount, AdminSocialAccountInput,
  AdminSocialStatus, AdminSummary, BatchCheckoutInput, BatchReturnInput, CheckoutInput, CounterpartyDossier,
  CrossPageStampOption, PersonHandover, RecordSealInput, SampleStatus, SealMeta, SealMode, SocialAccountSuggestion, StampPlacement,
};
export {
  ADMIN_ITEM_CATEGORIES, ADMIN_ITEM_STATUS_LABEL, ADMIN_LOG_ACTION_LABEL, ADMIN_PHONE_STATUS_LABEL,
  ADMIN_SOCIAL_PLATFORMS, ADMIN_SOCIAL_STATUS_LABEL, SAMPLE_STATUS_LABEL, formatAdminLogAction,
};

export interface QuickSearchStatus { enabled: boolean; shortcut: string; registered: boolean; error: string | null }
export interface QuickSearchResult { files: FileRow[]; kb: KbEntry[] }
export interface ShellMenuStatus { supported: boolean; enabled: boolean; command: string; error?: string }
export interface LoginItemStatus { supported: boolean; enabled: boolean; error?: string }

export interface AiStatus { config: AiConfig; ready: boolean; problem: string | null; hasKey: boolean; encryption: boolean; local: boolean }
export type DraftScope = { kind: 'files'; ids: number[] } | { kind: 'root'; rootId: number } | { kind: 'category'; category: string };
export interface DraftScopeInfo { files: { id: number; name: string; chars: number; total: number }[]; chars: number; requests: number; skipped: number; noText: number }
export interface DraftResult { created: number; duplicates: number; droppedClaims: number; droppedEntries: number; filesSent: number; filesSkipped: number; requests: number; badReplies: number; noText: number }
export interface KbListResult { entries: KbEntry[]; counts: KbCounts; types: string[] }
export interface KbExportResult { file: string; total: number; stale: number; paragraphs: number; tables: number }

export interface VaultStatus { file: string | null; exists: boolean; unlocked: boolean; name: string | null; count: number; idleMinutes: number; clipboardSeconds: number }
export interface ContentStatus {
  roots: { rootId: number; label: string; mode: ContentMode; total: number; done: number; ok: number; errors: number }[];
  total: number; done: number; paused: boolean; current: string | null; indexed: number;
}
export interface Dashboard {
  counts: AppState['counts'];
  reminders: ReminderItem[];
  /** Not-done reminders due within 60 days (the list shows the first 8). */
  reminderTotal: number;
  reminderBadge: number;
  /** Of those, how many are snoozed (listed, but not in the badge). */
  reminderSnoozed: number;
  recent: FileRow[];
  drives: { drive: string; labels: string[]; free: number; total: number; online: boolean }[];
  lastBackup: number | null;
  publish: { 待剪: number; 待发: number; thisWeek: PublishRecord[]; stale: { platform: string; last: string }[] };
  queue: number;
  content: ContentStatus;
  rules: number;
  projects: ProjectRec[];
  kb: KbCounts;
  admin: AdminSummary;
}

export interface AppState {
  version: string;
  platform: string;
  dataDir: string;
  roots: (RootRec & { scanning: boolean })[];
  config: AppConfig;
  categories: string[];
  fields: FieldDef[];
  tags: TagInfo[];
  smartFolders: SmartFolder[];
  counts: { all: number; inbox: number; favorites: number; recent: number; categories: Record<string, number>; uncategorized: number; proposals: number; dupes: number; unfinished: Record<UnfinishedKind, number> };
  kindLabels: Record<string, string>;
  fieldTypeLabels: Record<string, string>;
  builtinTokens: string[];
  historyDir: string;
  reminderBadge: number;
  queueCount: number;
  vault: Omit<VaultStatus, 'idleMinutes' | 'clipboardSeconds'>;
  platforms: string[];
  migratedFrom: { schema: number; backup: string | null } | null;
  projects: ProjectRec[];
  archivedProjects: number;
  kb: KbCounts;
  kbTypes: string[];
  admin: AdminSummary;
  ai: { enabled: boolean; ready: boolean };
}

export interface FileDetail {
  file: FileRow;
  root: RootRec | undefined;
  exists: boolean;
  suggestions: { fieldId: number; fieldName: string; value: string; source: string }[];
  group: VersionGroupInfo | null;
  dupes: { id: number; path: string }[];
  projects: { id: number; name: string; status: string; itemId: string }[];
}

export interface Proposal {
  key: string;
  name: string;
  fileIds: number[];
  files: FileRow[];
}

declare global {
  interface Window {
    suku: {
      call: (method: string, ...args: unknown[]) => Promise<any>;
      on: (cb: (evt: any) => void) => () => void;
      startDrag: (ids: number[]) => void;
      pathForFile: (f: File) => string;
      platform: string;
    };
  }
}

async function call<T = any>(method: string, ...args: unknown[]): Promise<T> {
  try {
    return await window.suku.call(method, ...args);
  } catch (e: any) {
    // Electron prefixes remote errors; keep only the human message.
    const msg = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(msg);
  }
}

export const api = {
  getState: () => call<AppState>('getState'),
  query: (f: QueryFilter) => call<FileRow[]>('query', f),
  getFile: (id: number) => call<FileDetail | null>('getFile', id),
  pickFolder: () => call<string | null>('pickFolder'),
  addRoot: (p: string, mode: 'managed' | 'readonly', contentMode: ContentMode = 'off') => call<RootRec>('addRoot', p, mode, contentMode),
  setRootMode: (id: number, mode: 'managed' | 'readonly') => call('setRootMode', id, mode),
  removeRoot: (id: number) => call('removeRoot', id),
  relocateRoot: (id: number) => call<boolean>('relocateRoot', id),
  rescan: (id?: number) => call('rescan', id),
  setCategory: (ids: number[], c: string | null) => call('setCategory', ids, c),
  acceptSuggestedCategory: (ids: number[]) => call<number>('acceptSuggestedCategory', ids),
  acceptSuggestions: (ids: number[], fieldId?: number) => call<number>('acceptSuggestions', ids, fieldId),
  dismissSuggestion: (fileId: number, fieldId: number) => call('dismissSuggestion', fileId, fieldId),
  addTags: (ids: number[], names: string[]) => call('addTags', ids, names),
  removeTags: (ids: number[], names: string[]) => call('removeTags', ids, names),
  setFieldValue: (ids: number[], fieldId: number, v: unknown) => call<number>('setFieldValue', ids, fieldId, v),
  setNote: (id: number, note: string) => call('setNote', id, note),
  setFavorite: (ids: number[], fav: boolean) => call('setFavorite', ids, fav),
  upsertField: (d: NewFieldDef) => call<FieldDef>('upsertField', d),
  fieldUsage: (id: number) => call<number>('fieldUsage', id),
  deleteField: (id: number) => call('deleteField', id),
  saveConfig: (patch: Partial<AppConfig>) => call<AppConfig>('saveConfig', patch),
  defaultRules: () => call<{ categoryRules: AppConfig['categoryRules']; namingRules: AppConfig['namingRules']; categories: string[] }>('defaultRules'),
  renderExample: (rule: NamingRule, category: string, sample: Record<string, string>) => call<{ ok: boolean; path: string; missing: string[] }>('renderExample', rule, category, sample),
  saveSmartFolder: (name: string, f: QueryFilter, id?: number) => call<number>('saveSmartFolder', name, f, id),
  deleteSmartFolder: (id: number) => call('deleteSmartFolder', id),
  versionProposals: () => call<Proposal[]>('versionProposals'),
  confirmProposal: (ids: number[], name?: string) => call<number>('confirmProposal', ids, name),
  dismissProposal: (key: string) => call('dismissProposal', key),
  createVersionGroup: (ids: number[]) => call<number>('createVersionGroup', ids),
  setCurrentVersion: (gid: number, fid: number) => call('setCurrentVersion', gid, fid),
  setVersionMeta: (fid: number, patch: { mark?: string; note?: string }) => call('setVersionMeta', fid, patch),
  removeFromGroup: (fid: number) => call('removeFromGroup', fid),
  duplicates: () => call<{ hash: string; confirmed: boolean; files: FileRow[] }[]>('duplicates'),
  confirmDuplicates: (ids: number[]) => call<{ hash: string; confirmed: boolean; files: FileRow[] }[]>('confirmDuplicates', ids),
  previewOrganize: (rootId: number, fromQueue = false) => call<{ plan: Plan; cloud: string | null }>('previewOrganize', rootId, fromQueue),
  executeOrganize: (planId: string) => call<OpLog>('executeOrganize', planId),
  listBatches: () => call<(BatchRec & { rootPath: string })[]>('listBatches'),
  getBatch: (id: string) => call<OpLog | null>('getBatch', id),
  undoOrganize: (id: string) => call<OpLog>('undoOrganize', id),
  thumbJobs: (n?: number) => call<{ id: number; kind: string; ext: string; mtime: number; size?: number }[]>('thumbJobs', n),
  saveThumb: (id: number, data: Record<string, unknown>) => call('saveThumb', id, data),
  openFile: (id: number) => call('openFile', id),
  showInFolder: (id: number) => call('showInFolder', id),
  openDataDir: (sub?: string) => call('openDataDir', sub),
  listAutoBackups: () => call<{ path: string; name: string; mtime: number; size: number }[]>('listAutoBackups'),
  backupNow: () => call<string | null>('backupNow'),
  exportBackup: () => call<string | null>('exportBackup'),
  importBackup: () => call<{ file: string; createdAt: number } | null>('importBackup'),
  // ---- v0.2
  dashboard: () => call<Dashboard>('dashboard'),
  updateTag: (id: number, patch: { name?: string; parentId?: number | null; aliases?: string[] }) => call('updateTag', id, patch),
  createTag: (name: string, parentId: number | null = null) => call<number>('createTag', name, parentId),
  mergeTags: (from: number, into: number) => call('mergeTags', from, into),
  deleteTag: (id: number) => call('deleteTag', id),
  snapshotMeta: (ids: number[]) => call<MetaSnapshot[]>('snapshotMeta', ids),
  restoreMeta: (s: MetaSnapshot[]) => call('restoreMeta', s),
  reminders: () => call<ReminderItem[]>('reminders'),
  remindersForFile: (id: number) => call<ReminderItem[]>('remindersForFile', id),
  reminderDone: (key: string) => call('reminderDone', key),
  reminderReopen: (key: string) => call('reminderReopen', key),
  reminderSnooze: (key: string, days: number) => call('reminderSnooze', key, days),
  addReminder: (r: NewReminder) => call<number>('addReminder', r),
  deleteReminder: (id: number) => call('deleteReminder', id),
  dailyCheck: (notify = true) => call<number>('dailyCheck', notify),
  listRules: () => call<Rule[]>('listRules'),
  saveRule: (r: NewRule) => call<Rule>('saveRule', r),
  deleteRule: (id: number) => call('deleteRule', id),
  setRuleEnabled: (id: number, on: boolean) => call('setRuleEnabled', id, on),
  dryRunRule: (r: NewRule) => call<{ matched: number; plans: FilePlan[] }>('dryRunRule', r),
  applyRule: (id: number) => call<{ logId: number | null; files: number }>('applyRule', id),
  ruleLog: () => call<RuleLogRec[]>('ruleLog'),
  undoRuleLog: (id: number) => call<number>('undoRuleLog', id),
  ruleTemplates: () => call<NewRule[]>('ruleTemplates'),
  organizeQueue: () => call<QueueItem[]>('organizeQueue'),
  clearOrganizeQueue: (ids?: number[]) => call('clearOrganizeQueue', ids),
  listPublish: (
    f: { status?: PublishStatus; platform?: string; fileId?: number; accountId?: number; brand?: string; operator?: string } = {},
  ) => call<PublishRecord[]>('listPublish', f),
  savePublish: (r: NewPublishRecord) => call<PublishRecord>('savePublish', r),
  savePublishBatch: (
    base: NewPublishRecord,
    targets: { accountId?: number | null; platform?: string; account?: string; brand?: string }[],
  ) => call<PublishRecord[]>('savePublishBatch', base, targets),
  setPublishStatus: (id: number, s: PublishStatus) => call('setPublishStatus', id, s),
  setPublishDate: (id: number, date: string) => call<PublishRecord>('setPublishDate', id, date),
  deletePublish: (id: number) => call('deletePublish', id),
  calendarMonth: (month: string) => call<Record<string, PublishRecord[]>>('calendarMonth', month),
  staleSocialAccounts: (staleDays = 14) => call<StaleSocialAccount[]>('staleSocialAccounts', staleDays),
  setRootContentMode: (id: number, m: ContentMode) => call('setRootContentMode', id, m),
  contentStatus: () => call<ContentStatus>('contentStatus'),
  pauseContent: (p: boolean) => call('pauseContent', p),
  getFileText: (id: number) => call<{ status: string | null; text: string; method: string }>('getFileText', id),
  redoContent: (id: number) => call('redoContent', id),
  previewText: (id: number) => call<{ text: string; truncated: boolean }>('previewText', id),
  previewTable: (id: number) => call<SpreadsheetPreview>('previewTable', id),
  vaultStatus: () => call<VaultStatus>('vaultStatus'),
  vaultPickFile: (mode: 'create' | 'open') => call<string | null>('vaultPickFile', mode),
  vaultCreate: (file: string, master: string) => call<VaultStatus>('vaultCreate', file, master),
  vaultOpen: (file: string | null, master: string) => call<VaultStatus>('vaultOpen', file, master),
  vaultLock: () => call('vaultLock'),
  vaultTouch: () => call('vaultTouch'),
  vaultList: (q = '') => call<VaultEntrySummary[]>('vaultList', q),
  vaultGet: (uuid: string) => call<VaultEntry & { files: { id: number; name: string }[] }>('vaultGet', uuid),
  vaultReveal: (uuid: string) => call<string>('vaultReveal', uuid),
  vaultSave: (e: EntryInput) => call<string>('vaultSave', e),
  vaultDelete: (uuid: string) => call('vaultDelete', uuid),
  vaultChangeMaster: (o: string, n: string) => call('vaultChangeMaster', o, n),
  vaultCopy: (uuid: string, field: 'Password' | 'UserName' | 'URL' = 'Password') => call<number>('vaultCopy', uuid, field),
  vaultGenerate: (opts: Partial<GenOptions> = {}) => call<string>('vaultGenerate', opts),
  vaultStrength: (pw: string) => call<{ label: string; bits: number }>('vaultStrength', pw),
  vaultForFile: (id: number) => call<VaultEntrySummary[]>('vaultForFile', id),
  // ---- v0.4 知识库
  kbList: (f: KbFilter = {}) => call<KbListResult>('kbList', f),
  kbGet: (id: number) => call<KbEntry | null>('kbGet', id),
  kbSave: (e: KbEntryInput) => call<KbEntry>('kbSave', e),
  kbDelete: (id: number) => call('kbDelete', id),
  kbConfirm: (id: number) => call<KbEntry>('kbConfirm', id),
  kbSourceDiff: (entryId: number) => call<SourceDiff[]>('kbSourceDiff', entryId),
  kbAiReconcile: (entryId: number) => call<ReconcileProposal>('kbAiReconcile', entryId),
  kbUseLatest: (sourceId: number) => call<KbEntry>('kbUseLatest', sourceId),
  kbForFile: (fileId: number) => call<KbEntry[]>('kbForFile', fileId),
  kbAddType: (name: string) => call<string[]>('kbAddType', name),
  kbRemoveType: (name: string) => call<string[]>('kbRemoveType', name),
  kbDraftConfirm: (id: number) => call<KbEntry>('kbDraftConfirm', id),
  kbAsk: (q: string) => call<AskResult>('kbAsk', q),
  kbAiAnswer: (q: string) => call<AiAnswer>('kbAiAnswer', q),
  kbDraftScope: (s: DraftScope) => call<DraftScopeInfo>('kbDraftScope', s),
  kbAiDraft: (s: DraftScope) => call<DraftResult>('kbAiDraft', s),
  kbExportPreview: (o: HandbookOptions = {}) => call<{ total: number; stale: number; personal: number }>('kbExportPreview', o),
  kbExport: (format: 'docx' | 'md', o: HandbookOptions = {}, target?: string) => call<KbExportResult | null>('kbExport', format, o, target),
  aiStatus: () => call<AiStatus>('aiStatus'),
  aiSaveConfig: (patch: Partial<AiConfig>) => call<AiStatus>('aiSaveConfig', patch),
  aiSetKey: (key: string) => call<AiStatus>('aiSetKey', key),
  aiClearKey: () => call<AiStatus>('aiClearKey'),
  aiTest: (patch: Partial<AiConfig> = {}, typedKey = '') => call<{ ms: number; reply: string; model: string }>('aiTest', patch, typedKey),
  aiListModels: (draft?: { baseUrl?: string }, typedKey = '') => call<string[]>('aiListModels', draft, typedKey),
  aiFileAnalyzePreview: (fileIds: number[]) => call<{ files: FileAnalysisPreviewItem[]; skipped: number; isLocal: boolean }>('aiFileAnalyzePreview', fileIds),
  aiAnalyzeFiles: (fileIds: number[], opts: { includeImages?: boolean } = {}) => call<FileAnalysisBatchResult>('aiAnalyzeFiles', fileIds, opts),
  aiApplyFileAnalyses: (items: ApplyFileAnalysisItem[]) => call<{ applied: number; queued: number; rootIds: number[] }>('aiApplyFileAnalyses', items),
  // ---- projects (board/canvas + notes)
  listProjects: (archived = false) => call<ProjectRec[]>('listProjects', archived),
  allProjects: () => call<ProjectRec[]>('allProjects'),
  getProject: (id: number) => call<ProjectRec | null>('getProject', id),
  createProject: (name: string, description = '', fileIds: number[] = []) => call<ProjectRec>('createProject', name, description, fileIds),
  updateProject: (id: number, patch: { name?: string; description?: string; color?: string }) => call<ProjectRec>('updateProject', id, patch),
  archiveProject: (id: number, archived: boolean) => call<ProjectRec>('archiveProject', id, archived),
  deleteProject: (id: number) => call('deleteProject', id),
  getBoard: (id: number) => call<BoardData>('getBoard', id),
  saveBoard: (id: number, b: { items: BoardItem[]; edges: BoardEdge[]; viewport?: Viewport | null }) => call<{ items: number; edges: number }>('saveBoard', id, b),
  saveViewport: (id: number, vp: Viewport) => call<void>('saveViewport', id, vp),
  addToProject: (id: number, fileIds: number[], at?: { x: number; y: number }) => call<{ added: number; skipped: number; itemIds: string[] }>('addToProject', id, fileIds, at),
  projectsForFile: (fileId: number) => call<{ id: number; name: string; status: string; itemId: string }[]>('projectsForFile', fileId),
  getProjectNote: (id: number) => call<{ body: string; updatedAt: number | null }>('getProjectNote', id),
  saveProjectNote: (id: number, body: string) => call<{ body: string; updatedAt: number | null }>('saveProjectNote', id, body),
  noteFiles: (id: number) => call<FileRow[]>('noteFiles', id),
  searchProjects: (q: string) => call<ProjectHit[]>('searchProjects', q),
  fileIdsByPaths: (paths: string[]) => call<{ ids: number[]; missing: string[] }>('fileIdsByPaths', paths),
  exportProject: (id: number, opts: { thumbnails?: boolean; snapshot?: string | null }) => call<string | null>('exportProject', id, opts),
  // ---- 画布 ↔ 知识库
  kbFromCards: (projectId: number, itemIds: string[]) => call<CardPrefill>('kbFromCards', projectId, itemIds),
  kbFromText: (text: string, fileIds: number[] = [], opts: { question?: string; quote?: string } = {}) => call<KbPrefill>('kbFromText', text, fileIds, opts),
  kbAddToProject: (projectId: number, entryIds: number[], at?: { x: number; y: number }) => call<{ added: number; skipped: number; itemIds: string[] }>('kbAddToProject', projectId, entryIds, at),
  projectsForEntry: (entryId: number) => call<{ id: number; name: string; status: string; itemId: string }[]>('projectsForEntry', entryId),
  kbQuick: (q: string, limit = 8) => call<{ id: number; question: string; type: string; owner: KbOwner; stale: boolean }[]>('kbQuick', q, limit),
  aiPreview: (req: AiRequest) => call<AiPreview>('aiPreview', req),
  aiRun: (runId: string, req: AiRequest) => call<AiResult>('aiRun', runId, req),
  aiCancel: (runId: string) => call('aiCancel', runId),
  // ---- 看板 AI
  boardHarvestAnalyze: (projectId: number, scope: HarvestScope) => call<HarvestAnalyzeResult>('boardHarvestAnalyze', projectId, scope),
  boardHarvestApply: (projectId: number, items: HarvestApplyItem[]) => call<HarvestApplyResult>('boardHarvestApply', projectId, items),
  boardAnalyzeRelation: (projectId: number, fromId: string, toId: string, opts: AnalyzeRelationOpts = {}) => call<RelationAnalyzeResponse>('boardAnalyzeRelation', projectId, fromId, toId, opts),
  boardAnalyzeSynthesis: (projectId: number, sourceItemIds: string[], opts: AnalyzeSynthesisOpts = {}) => call<SynthesisAnalyzeResponse>('boardAnalyzeSynthesis', projectId, sourceItemIds, opts),
  boardDiscoverConnections: (projectId: number) => call<DiscoverySuggestion[]>('boardDiscoverConnections', projectId),
  boardPromoteCardPrefill: (projectId: number, cardId: string) => call<CardPrefill>('boardPromoteCardPrefill', projectId, cardId),
  boardUpdateItemMeta: (projectId: number, itemId: string, patch: Partial<BoardItemMeta>) => call<BoardItem>('boardUpdateItemMeta', projectId, itemId, patch),
  // ---- v0.5 PRD v5 Batch 1
  dailySummary: () => call<DailySummary>('dailySummary'),
  inboxFromPath: (filePath: string) => call<{ file: FileRow; added: boolean }>('inboxFromPath', filePath),
  quickSearch: (q: string) => call<QuickSearchResult>('quickSearch', q),
  quickSearchShow: () => call<void>('quickSearchShow'),
  quickSearchHide: () => call<void>('quickSearchHide'),
  quickSearchToggle: () => call<void>('quickSearchToggle'),
  quickSearchStatus: () => call<QuickSearchStatus>('quickSearchStatus'),
  quickSearchOpenKb: (entryId: number) => call<void>('quickSearchOpenKb', entryId),
  quickSearchOpenFileInApp: (fileId: number, fileName?: string) => call<void>('quickSearchOpenFileInApp', fileId, fileName),
  shellMenuStatus: () => call<ShellMenuStatus>('shellMenuStatus'),
  setShellMenuEnabled: (enabled: boolean) => call<ShellMenuStatus>('setShellMenuEnabled', enabled),
  loginItemStatus: () => call<LoginItemStatus>('loginItemStatus'),
  setLoginItemEnabled: (enabled: boolean) => call<LoginItemStatus>('setLoginItemEnabled', enabled),
  worklog: (opts: WorkLogOptions = {}) => call<WorkLogResult>('worklog', opts),
  worklogReport: (opts: WorkLogOptions = {}) => call<string>('worklogReport', opts),
  exportWorklogReport: (opts: WorkLogOptions = {}, target?: string) => call<{ file: string; count: number } | null>('exportWorklogReport', opts, target),
  copyText: (text: string) => call<boolean>('copyText', text),
  onboardingTemplates: () => call<OnboardingTemplate[]>('onboardingTemplates'),
  onboardingQuickFolders: () => call<QuickFolderOption[]>('onboardingQuickFolders'),
  onboardingPreview: (folders: string[], templateId: string) => call<OnboardingSummary>('onboardingPreview', folders, templateId),
  onboardingApply: (folders: string[], templateId: string, contentMode: ContentMode = 'off') => call<OnboardingResult>('onboardingApply', folders, templateId, contentMode),
  // ---- v0.4.5+ 行政台账（物料登记领用 + 公章软件盖章 + 工作手机号及名下社媒账号）
  adminSummary: () => call<AdminSummary>('adminSummary'),
  adminListItems: (filter: { q?: string; category?: string; mode?: string; onlyLow?: boolean } = {}) => call<AdminItem[]>('adminListItems', filter),
  adminSaveItem: (input: AdminItemInput) => call<AdminItem>('adminSaveItem', input),
  adminDeleteItem: (id: number) => call<void>('adminDeleteItem', id),
  adminListLogs: (
    opts: {
      itemId?: number; person?: string; onlyOpenLoans?: boolean; action?: AdminLogAction; category?: string;
      batchId?: string; counterparty?: string; trackingNo?: string; q?: string; onlySamples?: boolean; limit?: number;
    } = {},
  ) => call<AdminLog[]>('adminListLogs', opts),
  adminCheckoutItem: (input: CheckoutInput) => call<{ item: AdminItem; log: AdminLog }>('adminCheckoutItem', input),
  adminReturnLoan: (logId: number, qty?: number, note = '', opts: { fileId?: number | null } = {}) => call<{ item: AdminItem; log: AdminLog }>('adminReturnLoan', logId, qty, note, opts),
  adminRestockItem: (itemId: number, qty: number, person = '', note = '', opts: { fileId?: number | null; supplier?: string; unitPrice?: string } = {}) => call<AdminItem>('adminRestockItem', itemId, qty, person, note, opts),
  adminAdjustItem: (input: AdjustAdminItemInput) => call<{ item: AdminItem; log: AdminLog }>('adminAdjustItem', input),
  adminRecordSeal: (input: RecordSealInput) => call<{ item: AdminItem; log: AdminLog }>('adminRecordSeal', input),
  adminBatchCheckout: (input: BatchCheckoutInput) => call<{ batchId: string; logs: AdminLog[] }>('adminBatchCheckout', input),
  adminBatchReturn: (input: BatchReturnInput) => call<{ returnedCount: number }>('adminBatchReturn', input),
  adminExportSealLedger: (opts: { itemId?: number } = {}) => call<string>('adminExportSealLedger', opts),
  adminExportSealLedgerCsv: (opts: { itemId?: number } = {}) => call<string>('adminExportSealLedgerCsv', opts),
  adminExportItemsCsv: () => call<string>('adminExportItemsCsv'),
  adminSaveCsv: (
    kind: 'seals' | 'items' | 'phones',
    opts: { itemId?: number; q?: string; status?: string; platform?: string; holder?: string } = {},
  ) => call<{ file: string; rows: number } | null>('adminSaveCsv', kind, opts),
  adminPickImageFile: () => call<{ name: string; dataUrl: string } | null>('adminPickImageFile'),
  adminPickStampFile: () => call<FileRow | null>('adminPickStampFile'),
  adminApplySeal: (input: {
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
  }) => call<{ file: FileRow; log: AdminLog; item: AdminItem; outPath: string }>('adminApplySeal', input),
  adminVerifySealFile: (input: { fileId?: number; filePath?: string }) =>
    call<{ fileName: string; filePath: string; sha256: string; matches: AdminLog[] }>('adminVerifySealFile', input),
  adminPickAndVerifySealFile: () =>
    call<{ fileName: string; filePath: string; sha256: string; matches: AdminLog[] } | null>('adminPickAndVerifySealFile'),
  adminListPhones: (filter: { q?: string; status?: string; platform?: string; holder?: string } = {}) => call<AdminPhone[]>('adminListPhones', filter),
  adminSavePhone: (input: AdminPhoneInput) => call<AdminPhone>('adminSavePhone', input),
  adminDeletePhone: (id: number) => call<void>('adminDeletePhone', id),
  adminSaveSocialAccount: (input: AdminSocialAccountInput) => call<AdminSocialAccount>('adminSaveSocialAccount', input),
  adminDeleteSocialAccount: (id: number) => call<void>('adminDeleteSocialAccount', id),
  adminSocialSuggestions: (platform?: string) => call<SocialAccountSuggestion[]>('adminSocialSuggestions', platform),
  adminUpdateSample: (
    logId: number,
    patch: { sampleStatus?: SampleStatus; followUpDate?: string; trackingNo?: string; counterparty?: string; note?: string },
  ) => call<AdminLog>('adminUpdateSample', logId, patch),
  adminCounterparties: (q?: string) => call<CounterpartyDossier[]>('adminCounterparties', q),
  adminListPeople: () => call<string[]>('adminListPeople'),
  adminPersonHandover: (person: string) => call<PersonHandover>('adminPersonHandover', person),
};

export const mediaUrl = (id: number) => `suku://app/media/${id}`;
export const thumbUrl = (id: number, v: number | string = '') => `suku://app/thumb/${id}.jpg?v=${v}`;
export const stripUrl = (id: number, v: number | string = '') => `suku://app/strip/${id}.jpg?v=${v}`;

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
export function fmtDate(ms: number | null | undefined, withTime = false): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, '0');
  const s = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return withTime ? `${s} ${p(d.getHours())}:${p(d.getMinutes())}` : s;
}
/** Today as YYYY-MM-DD (local time). */
export function today(): string {
  return fmtDate(Date.now());
}
export function daysText(n: number): string {
  if (getCurrentLocale() === 'en') {
    if (n < 0) return `${-n}d overdue`;
    if (n === 0) return 'Due today';
    return `In ${n}d`;
  }
  if (n < 0) return `已过期 ${-n} 天`;
  if (n === 0) return '今天到期';
  return `还有 ${n} 天`;
}
export function fmtDuration(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec)) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const p = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}

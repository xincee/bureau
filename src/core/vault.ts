import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as kdbxweb from 'kdbxweb';
import { argon2d, argon2id } from 'hash-wasm';

/**
 * Password vault stored as a standard KeePass KDBX 4 file (opens in KeePassXC / KeePass).
 * kdbxweb (MIT) does the file format; hash-wasm (MIT, WebAssembly, no native build) provides Argon2.
 * The master password is never stored or logged; while unlocked only the kdbxweb object lives in memory
 * (passwords inside it stay as XOR-protected ProtectedValue). Locking drops the object.
 */

let argonReady = false;
export function installArgon2() {
  if (argonReady) return;
  kdbxweb.CryptoEngine.setArgon2Impl(async (password, salt, memory, iterations, length, parallelism, type, version) => {
    if (version !== 0x13) throw new Error('只支持 Argon2 1.3 版本');
    const fn = type === kdbxweb.CryptoEngine.Argon2TypeArgon2id ? argon2id : argon2d;
    const out = await fn({
      password: new Uint8Array(password), salt: new Uint8Array(salt), memorySize: memory, iterations, hashLength: length, parallelism, outputType: 'binary',
    });
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  });
  argonReady = true;
}

export const LINK_FILES_FIELD = '素库关联文件';
export const LINK_ENTRIES_FIELD = '素库关联账号';

export interface VaultEntrySummary {
  uuid: string;
  title: string;
  username: string;
  url: string;
  group: string;
  hasPassword: boolean;
  modified: number;
  linkedFiles: number[];
}

export interface VaultEntry extends VaultEntrySummary {
  notes: string;
  linkedEntries: string[];
  /** Custom string fields (non-protected ones in clear, protected ones masked). */
  extra: { key: string; value: string; protected: boolean }[];
}

export interface EntryInput {
  uuid?: string;
  title: string;
  username?: string;
  /** undefined = keep the current password. */
  password?: string;
  url?: string;
  notes?: string;
  linkedFiles?: number[];
  linkedEntries?: string[];
}

export interface KdfOptions {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}
/** Similar cost to KeePassXC's defaults (64 MiB); ~0.5–1 s on a normal PC. */
export const DEFAULT_KDF: KdfOptions = { memoryKiB: 64 * 1024, iterations: 3, parallelism: 2 };

function fieldText(e: kdbxweb.KdbxEntry, k: string): string {
  const v = e.fields.get(k);
  if (v === undefined) return '';
  return typeof v === 'string' ? v : v.getText();
}

function parseIds(s: string): number[] {
  return s.split(/[\s,，]+/).map((x) => Number(x.split(':')[0])).filter((n) => Number.isInteger(n) && n > 0);
}

export class Vault {
  private db: kdbxweb.Kdbx | null = null;
  file: string | null = null;
  lastActivity = Date.now();

  constructor(private kdf: KdfOptions = DEFAULT_KDF) {
    installArgon2();
  }

  get unlocked(): boolean {
    return !!this.db;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  status() {
    return {
      file: this.file,
      exists: !!this.file && fs.existsSync(this.file),
      unlocked: this.unlocked,
      name: this.db?.meta.name ?? null,
      count: this.db ? this.entries().length : 0,
    };
  }

  /** Create a new vault file. Refuses to overwrite an existing file. */
  async create(file: string, master: string, name = '素库密码库'): Promise<void> {
    checkMaster(master);
    if (fs.existsSync(file)) throw new Error('这个位置已经有文件了，请换一个文件名，或用「打开已有密码库」');
    const db = kdbxweb.Kdbx.create(new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(master)), name);
    db.setVersion(4);
    db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
    const kp = db.header.kdfParameters!;
    kp.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(this.kdf.memoryKiB * 1024));
    kp.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(this.kdf.iterations));
    kp.set('P', kdbxweb.VarDictionary.ValueType.UInt32, this.kdf.parallelism);
    db.createRecycleBin();
    this.db = db;
    this.file = file;
    await this.save();
    this.touch();
  }

  /** Open (unlock) a vault file. Wrong passwords give a friendly error. */
  async open(file: string, master: string): Promise<void> {
    if (!fs.existsSync(file)) throw new Error('找不到密码库文件');
    const data = fs.readFileSync(file);
    try {
      this.db = await kdbxweb.Kdbx.load(new Uint8Array(data).buffer, new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(master)));
    } catch (e: any) {
      this.db = null;
      if (e?.code === kdbxweb.Consts.ErrorCodes.InvalidKey) throw new Error('主密码不对');
      if (e?.code === kdbxweb.Consts.ErrorCodes.BadSignature) throw new Error('这不是 KeePass 密码库文件（.kdbx）');
      if (e?.code === kdbxweb.Consts.ErrorCodes.InvalidVersion || e?.code === kdbxweb.Consts.ErrorCodes.Unsupported) throw new Error('不支持这个密码库的版本或加密方式');
      throw new Error('打不开密码库（文件可能已损坏，或需要密钥文件）');
    }
    this.file = file;
    this.touch();
  }

  lock() {
    this.db = null;
  }

  private need(): kdbxweb.Kdbx {
    if (!this.db) throw new Error('密码库已锁定，请先输入主密码解锁');
    this.touch();
    return this.db;
  }

  /** Atomic save; the previous file is kept as <name>.bak. */
  async save() {
    const db = this.need();
    if (!this.file) throw new Error('没有密码库文件');
    const bytes = Buffer.from(await db.save());
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, bytes);
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    fs.renameSync(tmp, this.file);
  }

  private entries(): kdbxweb.KdbxEntry[] {
    const db = this.db!;
    const bin = db.meta.recycleBinUuid ? db.getGroup(db.meta.recycleBinUuid) : undefined;
    const out: kdbxweb.KdbxEntry[] = [];
    const walk = (g: kdbxweb.KdbxGroup) => {
      if (bin && g === bin) return;
      out.push(...g.entries);
      for (const c of g.groups) walk(c);
    };
    walk(db.getDefaultGroup());
    return out;
  }

  private find(uuid: string): kdbxweb.KdbxEntry {
    const e = this.entries().find((x) => x.uuid.id === uuid);
    if (!e) throw new Error('条目不存在');
    return e;
  }

  private summary(e: kdbxweb.KdbxEntry): VaultEntrySummary {
    return {
      uuid: e.uuid.id, title: fieldText(e, 'Title'), username: fieldText(e, 'UserName'), url: fieldText(e, 'URL'), group: e.parentGroup?.name ?? '',
      hasPassword: !!fieldText(e, 'Password'), modified: e.times.lastModTime?.getTime() ?? 0, linkedFiles: parseIds(fieldText(e, LINK_FILES_FIELD)),
    };
  }

  list(q = ''): VaultEntrySummary[] {
    this.need();
    const term = q.trim().toLowerCase();
    return this.entries()
      .map((e) => this.summary(e))
      .filter((s) => !term || [s.title, s.username, s.url, s.group].some((x) => x.toLowerCase().includes(term)))
      .sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  }

  get(uuid: string): VaultEntry {
    this.need();
    const e = this.find(uuid);
    const std = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes', LINK_FILES_FIELD, LINK_ENTRIES_FIELD]);
    const extra: VaultEntry['extra'] = [];
    for (const [k, v] of e.fields) if (!std.has(k)) extra.push({ key: k, value: typeof v === 'string' ? v : '••••••', protected: typeof v !== 'string' });
    return {
      ...this.summary(e), notes: fieldText(e, 'Notes'),
      linkedEntries: fieldText(e, LINK_ENTRIES_FIELD).split(/\s+/).filter(Boolean), extra,
    };
  }

  /** The password in clear — only for copy-to-clipboard or an explicit "show". */
  reveal(uuid: string, key = 'Password'): string {
    this.need();
    return fieldText(this.find(uuid), key);
  }

  async upsert(input: EntryInput): Promise<string> {
    const db = this.need();
    if (!input.title?.trim()) throw new Error('请填写标题（如：TikTok 企业号）');
    let e: kdbxweb.KdbxEntry;
    if (input.uuid) {
      e = this.find(input.uuid);
      e.pushHistory();
    } else e = db.createEntry(db.getDefaultGroup());
    e.fields.set('Title', input.title.trim());
    if (input.username !== undefined) e.fields.set('UserName', input.username);
    if (input.password !== undefined) e.fields.set('Password', kdbxweb.ProtectedValue.fromString(input.password));
    if (input.url !== undefined) e.fields.set('URL', input.url.trim());
    if (input.notes !== undefined) e.fields.set('Notes', input.notes);
    if (input.linkedFiles !== undefined) {
      if (input.linkedFiles.length) e.fields.set(LINK_FILES_FIELD, input.linkedFiles.join(' '));
      else e.fields.delete(LINK_FILES_FIELD);
    }
    if (input.linkedEntries !== undefined) {
      const ids = input.linkedEntries.filter((u) => u !== e.uuid.id);
      if (ids.length) e.fields.set(LINK_ENTRIES_FIELD, ids.join(' '));
      else e.fields.delete(LINK_ENTRIES_FIELD);
    }
    e.times.update();
    await this.save();
    return e.uuid.id;
  }

  /** Move to the KeePass recycle bin (can be restored in KeePassXC). */
  async remove(uuid: string) {
    const db = this.need();
    const e = this.find(uuid);
    db.remove(e);
    await this.save();
  }

  async changeMaster(oldPw: string, newPw: string) {
    const db = this.need();
    checkMaster(newPw);
    const ok = await db.credentials.getHash().then(async (h) => {
      const probe = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(oldPw));
      const p = await probe.getHash();
      return Buffer.from(h).equals(Buffer.from(p));
    });
    if (!ok) throw new Error('原主密码不对');
    await db.credentials.setPassword(kdbxweb.ProtectedValue.fromString(newPw));
    await this.save();
  }

  /** Entries linked to a 素库 file (for the file detail panel). */
  entriesForFile(fileId: number): VaultEntrySummary[] {
    if (!this.db) return [];
    return this.list().filter((s) => s.linkedFiles.includes(fileId));
  }
}

export function checkMaster(pw: string) {
  if (typeof pw !== 'string' || pw.length < 8) throw new Error('主密码至少 8 位（建议 12 位以上，可以用一句好记的话）');
}

// ------------------------------------------------------------------------------------------------
// Password generator and strength

export interface GenOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  /** Leave out look-alikes (0 O o 1 l I |). */
  avoidAmbiguous: boolean;
}
export const DEFAULT_GEN: GenOptions = { length: 16, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true };

const SETS = { upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', lower: 'abcdefghijklmnopqrstuvwxyz', digits: '0123456789', symbols: '!@#$%^&*-_=+?.,:;~' };
const AMBIGUOUS = /[0Oo1lI|]/g;

/** Cryptographically random password with at least one character from each chosen set. */
export function generatePassword(o: Partial<GenOptions> = {}, randomInt: (max: number) => number = (m) => crypto.randomInt(m)): string {
  const opt = { ...DEFAULT_GEN, ...o };
  const length = Math.max(6, Math.min(128, Math.floor(opt.length)));
  const sets = (Object.keys(SETS) as (keyof typeof SETS)[]).filter((k) => opt[k]).map((k) => (opt.avoidAmbiguous ? SETS[k].replace(AMBIGUOUS, '') : SETS[k]));
  if (!sets.length) throw new Error('至少选一种字符');
  const all = sets.join('');
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Rough entropy estimate in bits and a label. */
export function passwordStrength(pw: string): { bits: number; label: '很弱' | '弱' | '中' | '强' | '很强' } {
  if (!pw) return { bits: 0, label: '很弱' };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 20;
  if (/[^\x00-\x7f]/.test(pw)) pool += 100;
  const unique = new Set(pw).size;
  const bits = Math.round(Math.log2(Math.max(pool, 2)) * Math.min(pw.length, unique * 2));
  const label = bits < 28 ? '很弱' : bits < 40 ? '弱' : bits < 60 ? '中' : bits < 90 ? '强' : '很强';
  return { bits, label };
}

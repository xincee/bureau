import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as kdbxweb from 'kdbxweb';
import { checkMaster, generatePassword, passwordStrength, Vault, LINK_FILES_FIELD } from '../src/core/vault';
import { tmpDir } from './helpers';

// Small Argon2 cost so tests run fast; the app uses DEFAULT_KDF (64 MiB).
const FAST = { memoryKiB: 1024, iterations: 2, parallelism: 2 };
const MASTER = '正确的主密码-horse-battery';

describe('KeePass vault', () => {
  it('creates a KDBX4 / Argon2id file, stores entries, never writes the password in clear, reopens', async () => {
    const file = path.join(tmpDir(), '素库密码库.kdbx');
    const v = new Vault(FAST);
    await v.create(file, MASTER);
    const uuid = await v.upsert({ title: 'TikTok 企业号', username: 'rayone_official', password: 'S3cret-TikTok-密码', url: 'https://www.tiktok.com', notes: '绑定手机 138xxxx', linkedFiles: [12, 34] });
    await v.upsert({ title: '阿里巴巴国际站', username: 'rayone', password: 'alibaba-pass-1' });
    expect(v.list().map((e) => e.title).sort()).toEqual(['TikTok 企业号', '阿里巴巴国际站'].sort());
    expect(v.list('tiktok')).toHaveLength(1);
    const e = v.get(uuid);
    expect(e).toMatchObject({ username: 'rayone_official', url: 'https://www.tiktok.com', notes: '绑定手机 138xxxx', linkedFiles: [12, 34], hasPassword: true });
    expect(JSON.stringify(e)).not.toContain('S3cret');
    expect(v.reveal(uuid)).toBe('S3cret-TikTok-密码');
    expect(v.entriesForFile(34).map((x) => x.title)).toEqual(['TikTok 企业号']);

    const bytes = fs.readFileSync(file);
    expect(bytes.readUInt32LE(0)).toBe(0x9aa2d903); // KeePass signature 1
    expect(bytes.readUInt32LE(4)).toBe(0xb54bfb67); // KDBX signature 2
    expect(bytes.readUInt16LE(10)).toBe(4); // major version 4
    for (const secret of ['S3cret', 'rayone_official', 'TikTok', MASTER, 'alibaba-pass']) {
      expect(bytes.includes(Buffer.from(secret, 'utf8'))).toBe(false);
      expect(bytes.includes(Buffer.from(secret, 'utf16le'))).toBe(false);
    }

    v.lock();
    expect(v.unlocked).toBe(false);
    expect(() => v.list()).toThrow(/锁定/);
    await expect(v.open(file, 'wrong password!')).rejects.toThrow('主密码不对');
    await v.open(file, MASTER);
    expect(v.reveal(uuid)).toBe('S3cret-TikTok-密码');

    // An independent reader (plain kdbxweb) sees standard KeePass fields and Argon2id parameters.
    const db = await kdbxweb.Kdbx.load(new Uint8Array(fs.readFileSync(file)).buffer, new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)));
    expect(db.header.kdfParameters!.get('$UUID')).toBeDefined();
    const kdf = kdbxweb.ByteUtils.bytesToBase64(db.header.kdfParameters!.get('$UUID') as ArrayBuffer);
    expect(kdf).toBe(kdbxweb.Consts.KdfId.Argon2id);
    const entry = db.getDefaultGroup().entries.find((x) => x.fields.get('Title') === 'TikTok 企业号')!;
    expect((entry.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('S3cret-TikTok-密码');
    expect(entry.fields.get(LINK_FILES_FIELD)).toBe('12 34');
  });

  it('edits keep history, keep the password when not given, delete goes to the recycle bin, master can be changed', async () => {
    const file = path.join(tmpDir(), 'v.kdbx');
    const v = new Vault(FAST);
    await v.create(file, MASTER);
    const a = await v.upsert({ title: 'A', username: 'u', password: 'p1' });
    const b = await v.upsert({ title: 'B', password: 'p2', linkedEntries: [a] });
    await v.upsert({ uuid: a, title: 'A2', username: 'u2' });
    expect(v.reveal(a)).toBe('p1');
    expect(v.get(b).linkedEntries).toEqual([a]);
    await v.remove(b);
    expect(v.list().map((x) => x.title)).toEqual(['A2']);
    expect(fs.existsSync(`${file}.bak`)).toBe(true);
    await expect(v.changeMaster('nope-nope-nope', 'another-master-1')).rejects.toThrow('原主密码不对');
    await v.changeMaster(MASTER, 'another-master-1');
    v.lock();
    await expect(v.open(file, MASTER)).rejects.toThrow('主密码不对');
    await v.open(file, 'another-master-1');
    expect(v.reveal(a)).toBe('p1');
  });

  it('refuses short master passwords, overwriting files, and non-KeePass files', async () => {
    const dir = tmpDir();
    const v = new Vault(FAST);
    expect(() => checkMaster('short')).toThrow(/8 位/);
    fs.writeFileSync(path.join(dir, 'x.kdbx'), 'not a vault');
    await expect(v.create(path.join(dir, 'x.kdbx'), MASTER)).rejects.toThrow(/已经有文件/);
    await expect(v.open(path.join(dir, 'x.kdbx'), MASTER)).rejects.toThrow(/不是 KeePass/);
    await expect(v.open(path.join(dir, 'missing.kdbx'), MASTER)).rejects.toThrow(/找不到/);
  });
});

describe('password generator', () => {
  it('honours length and character sets, contains each chosen set, avoids look-alikes', () => {
    for (let i = 0; i < 200; i++) {
      const p = generatePassword({ length: 20 });
      expect(p).toHaveLength(20);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/\d/);
      expect(p).toMatch(/[^A-Za-z0-9]/);
      expect(p).not.toMatch(/[0Oo1lI|]/);
    }
    expect(generatePassword({ length: 8, upper: false, symbols: false, digits: true, lower: false })).toMatch(/^[2-9]{8}$/);
    expect(generatePassword({ length: 3 })).toHaveLength(6);
    expect(() => generatePassword({ upper: false, lower: false, digits: false, symbols: false })).toThrow();
  });

  it('strength estimate', () => {
    expect(passwordStrength('123456').label).toBe('很弱');
    expect(passwordStrength('rayone2026').label).toBe('中');
    expect(passwordStrength(generatePassword({ length: 20 })).label).toBe('很强');
  });
});

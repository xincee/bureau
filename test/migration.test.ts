import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSION, Store } from '../src/core/store';
import { backupDbBytes, makeBackup, readBackup } from '../src/core/backup';
import { addReminder, listReminders } from '../src/core/reminders';
import { saveRule, listRules } from '../src/core/rules';
import { savePublish, listPublish } from '../src/core/publish';
import { tmpDir, WASM } from './helpers';

const FIX = path.resolve('test/fixtures');

function copyFixture(name: string) {
  const dir = tmpDir('suku-mig-');
  const p = path.join(dir, 'suku.db');
  fs.copyFileSync(path.join(FIX, name), p);
  return p;
}

/** Everything v0.1 stored, read with plain SQL so the comparison does not depend on v0.2 code paths. */
function v01Snapshot(s: Store) {
  const q = (sql: string) => JSON.stringify(s.all(sql));
  return {
    roots: q('SELECT id, path, mode, label, online, last_scan, added_at, cloud FROM roots ORDER BY id'),
    files: q('SELECT id, root_id, path, rel_path, name, ext, kind, size, mtime, hash_partial, hash_full, width, height, duration, category, suggested_category, status, inbox_reason, original_name, note, favorite, thumb, thumb_frames, added_at, last_opened FROM files ORDER BY id'),
    tags: q('SELECT id, name, dim FROM tags ORDER BY id'),
    fileTags: q('SELECT * FROM file_tags ORDER BY file_id, tag_id'),
    fields: q('SELECT id, name, type, options, categories, required, patterns, sort FROM fields ORDER BY id'),
    values: q('SELECT * FROM field_values ORDER BY file_id, field_id'),
    suggestions: q('SELECT * FROM field_suggestions ORDER BY file_id, field_id'),
    groups: q('SELECT * FROM version_groups ORDER BY id'),
    members: q('SELECT * FROM version_members ORDER BY file_id'),
    dismissed: q('SELECT * FROM version_dismissed ORDER BY key'),
    smart: q('SELECT * FROM smart_folders ORDER BY id'),
    batches: q('SELECT * FROM batches ORDER BY id'),
  };
}

describe('v0.1 → v0.2 database migration', () => {
  for (const fixture of ['v0.1-synthetic.db', 'v0.1-app-e2e.db']) {
    it(`${fixture}: keeps every v0.1 row, adds the v0.2 schema, keeps a copy of the old file`, async () => {
      const p = copyFixture(fixture);
      const raw = await Store.open(null, WASM, fs.readFileSync(p));
      // Opening from bytes also migrates; take the "before" picture from a pristine copy through SQL only.
      const SQL = (await import('sql.js')).default;
      const sql = await SQL({ wasmBinary: fs.readFileSync(WASM) as unknown as ArrayBuffer });
      const pristine = new sql.Database(fs.readFileSync(p));
      const schemaBefore = pristine.exec("SELECT v FROM kv WHERE k = 'schema'")[0].values[0][0];
      expect(schemaBefore).toBe('1');
      raw.close();

      const s = await Store.open(p, WASM);
      expect(s.migratedFrom?.schema).toBe(1);
      expect(s.migratedFrom?.backup).toBe(`${p}.v1-before-upgrade.bak`);
      expect(fs.readFileSync(s.migratedFrom!.backup!).equals(fs.readFileSync(path.join(FIX, fixture)))).toBe(true);
      expect(s.getKv('schema')).toBe(String(SCHEMA_VERSION));

      // Compare all v0.1 tables row by row with the untouched original.
      const before = await (async () => {
        const o = await Store.open(null, WASM, new Uint8Array(fs.readFileSync(path.join(FIX, fixture))));
        return v01Snapshot(o);
      })();
      const after = v01Snapshot(s);
      expect(after).toEqual(before);

      // Config from v0.1 survives and gains the new keys.
      const cfg = s.getConfig();
      expect(cfg.categories.length).toBeGreaterThanOrEqual(5);
      expect(cfg.triageKeys?.length).toBeGreaterThan(0);
      expect(cfg.vaultIdleMinutes).toBe(5);

      // New columns have safe defaults.
      for (const r of s.listRoots()) expect(r.contentMode).toBe('off');
      expect(s.all("SELECT COUNT(*) AS n FROM files WHERE text_status IS NOT NULL")[0].n).toBe(0);
      // The new 到期日 field is seeded with reminders, existing fields untouched.
      const due = s.listFields().find((f) => f.name === '到期日')!;
      expect(due.type).toBe('date');
      expect(due.remind).toEqual([30, 7, 1]);

      // New features work on the migrated database.
      const file = s.query({ allVersions: true })[0];
      addReminder(s, { fileId: file.id, title: '测试提醒', dueDate: '2030-01-01' });
      expect(listReminders(s, '2029-12-31').some((r) => r.title === '测试提醒')).toBe(true);
      saveRule(s, { name: '测试规则', enabled: true, trigger: { type: 'indexed' }, match: 'all', conditions: [], actions: [{ type: 'addTags', tags: ['x'] }] });
      expect(listRules(s)).toHaveLength(1);
      savePublish(s, { fileId: file.id, platform: 'TikTok', status: '待发', date: '2026-12-10' });
      expect(listPublish(s)).toHaveLength(1);
      expect(s.listTags().length).toBeGreaterThan(0);

      // Save, reopen: no second migration, data intact.
      s.dirty = true;
      s.close();
      const again = await Store.open(p, WASM);
      expect(again.migratedFrom).toBeNull();
      expect(v01Snapshot(again)).toEqual(after);
      expect(listRules(again)).toHaveLength(1);
      again.close();
    });
  }

  it('synthetic fixture: tags, fields, versions, smart folder, favourites are usable through the v0.2 API', async () => {
    const s = await Store.open(copyFixture('v0.1-synthetic.db'), WASM);
    const tags = s.listTags();
    expect(tags.map((t) => t.name).sort()).toEqual(['KSA', '沙特', '重点客户']);
    expect(s.query({ tags: ['沙特'], allVersions: true })).toHaveLength(2);
    const contract = s.query({ q: '销售合同' });
    expect(contract).toHaveLength(1); // version group shows only the current version
    expect(contract[0].versionCount).toBe(2);
    const exp = s.listFields().find((f) => f.name === '合同到期')!;
    expect(exp.remind).toEqual([]);
    // Turning on reminders for the old v0.1 date field makes its value show up in the reminder centre.
    s.upsertField({ ...exp, remind: [30, 7] });
    const items = listReminders(s, '2026-12-20');
    expect(items.find((i) => i.fieldName === '合同到期')?.daysLeft).toBe(26);
    expect(s.listSmartFolders()[0].name).toBe('沙特装车');
    expect(s.counts().favorites).toBe(1);
  });

  it('restoring a v0.1 backup file into v0.2 migrates it', async () => {
    const bytes = fs.readFileSync(path.join(FIX, 'v0.1-app-e2e.db'));
    const bak = makeBackup(bytes, '0.1.0');
    const data = readBackup(bak);
    expect(data.app).toBe('0.1.0');
    const s = await Store.open(null, WASM, backupDbBytes(data));
    expect(s.getKv('schema')).toBe(String(SCHEMA_VERSION));
    expect(s.counts().all).toBe(31);
    expect(s.listBatches()).toHaveLength(1);
  });

  it('a brand-new database starts at the current schema with no upgrade copy', async () => {
    const p = path.join(tmpDir(), 'suku.db');
    const s = await Store.open(p, WASM);
    expect(s.migratedFrom).toBeNull();
    expect(s.getKv('schema')).toBe(String(SCHEMA_VERSION));
    expect(s.listFields().some((f) => f.name === '到期日')).toBe(true);
    s.dirty = true;
    s.close();
    expect(fs.readdirSync(path.dirname(p))).toEqual(['suku.db']);
  });
});

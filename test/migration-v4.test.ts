import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSION, Store } from '../src/core/store';
import { backupDbBytes, makeBackup, readBackup } from '../src/core/backup';
import { confirmEntry, kbCounts, kbTypes, listEntries, saveEntry } from '../src/core/knowledge';
import { listReminders } from '../src/core/reminders';
import { listRules } from '../src/core/rules';
import { listPublish } from '../src/core/publish';
import { demo, demoLibrary, seedDemo } from './kbhelpers';
import { tmpDir, WASM } from './helpers';

const FIX = path.resolve('test/fixtures');

function copyFixture(name: string) {
  const p = path.join(tmpDir('suku-mig4-'), 'suku.db');
  fs.copyFileSync(path.join(FIX, name), p);
  return p;
}

/** Every table and row of a database file, read with plain SQL (no app code involved). */
async function dump(bytes: Uint8Array): Promise<Record<string, string>> {
  const SQL = (await import('sql.js')).default;
  const sql = await SQL({ wasmBinary: fs.readFileSync(WASM) as unknown as ArrayBuffer });
  const db = new sql.Database(bytes);
  const out: Record<string, string> = {};
  const tables = db.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")[0].values.map((r) => String(r[0]));
  for (const t of tables) {
    const r = db.exec(`SELECT * FROM "${t}"`)[0];
    out[t] = r ? JSON.stringify({ columns: r.columns, values: r.values.map((v) => JSON.stringify(v)).sort().map((v) => JSON.parse(v)) }) : 'null';
  }
  db.close();
  return out;
}

describe('v0.2 → v0.4 database migration', () => {
  it('schema number is 4 (3 belongs to the v0.3 line)', () => {
    expect(SCHEMA_VERSION).toBe(4);
  });

  for (const [fixture, from] of [['v0.2-app-e2e.db', 2], ['v0.1-app-e2e.db', 1], ['v0.1-synthetic.db', 1]] as const) {
    it(`${fixture}: upgrades in place, every existing row is kept, a copy of the old file stays next to it`, async () => {
      const p = copyFixture(fixture);
      const original = fs.readFileSync(path.join(FIX, fixture));
      const before = await dump(original);
      expect(Object.keys(before).some((t) => t.startsWith('kb_'))).toBe(false);

      const s = await Store.open(p, WASM);
      expect(s.migratedFrom).toMatchObject({ schema: from, backup: `${p}.v${from}-before-upgrade.bak` });
      expect(fs.readFileSync(`${p}.v${from}-before-upgrade.bak`).equals(original)).toBe(true);
      expect(s.getKv('schema')).toBe('4');
      const after = await dump(s.export());
      if (from === 2) {
        // Nothing that v0.2 stored is touched: same tables, same columns, same rows (kv only gets the new schema number).
        for (const t of Object.keys(before)) {
          if (t === 'kv') continue;
          expect(after[t], t).toBe(before[t]);
        }
        const kv = (d: Record<string, string>) => Object.fromEntries((JSON.parse(d.kv).values as [string, string][]).filter(([k]) => k !== 'schema'));
        expect(kv(after)).toEqual(kv(before));
      } else {
        // From v0.1 the v0.2 step adds columns; compare row counts of everything v0.1 had.
        for (const t of Object.keys(before)) {
          if (t === 'kv') continue;
          // (the v0.2 step seeds one field, 到期日 — nothing is ever removed)
          expect(JSON.parse(after[t])?.values.length ?? 0, t).toBe((JSON.parse(before[t])?.values.length ?? 0) + (t === 'fields' ? 1 : 0));
        }
      }
      for (const t of ['kb_entries', 'kb_sources', 'kb_tags']) expect(after[t], t).toBe('null'); // new and empty

      // The knowledge base works on the upgraded data, next to what was there.
      expect(kbCounts(s)).toEqual({ total: 0, stale: 0, missing: 0, attention: 0, drafts: 0 });
      expect(kbTypes(s)).toHaveLength(6);
      expect(s.getConfig().ai).toBeUndefined(); // AI stays off until the owner sets it up
      const files = s.query({ allVersions: true });
      const e = saveEntry(s, { question: '升级后新建的知识', answer: '可以 [1]', type: '流程', tags: [s.listTags()[0].name], sources: [{ fileId: files[0].id, snippet: '原文' }] });
      expect([e.sources[0].state, e.tags.length, e.stale]).toEqual(['ok', 1, false]);
      if (from === 2) {
        expect(listRules(s)).toHaveLength(2);
        expect(listPublish(s)).toHaveLength(3);
        expect(listReminders(s, '2026-12-04').length).toBeGreaterThan(0);
      }

      // Save and reopen: no second migration, old and new data intact.
      s.dirty = true;
      s.close();
      const again = await Store.open(p, WASM);
      expect(again.migratedFrom).toBeNull();
      expect(listEntries(again).map((x) => x.question)).toEqual(['升级后新建的知识']);
      const final = await dump(again.export());
      for (const t of Object.keys(before)) {
        if (t === 'kv' || t === 'tags') continue;
        expect(JSON.parse(final[t])?.values.length ?? 0, t).toBe((JSON.parse(before[t])?.values.length ?? 0) + (from === 1 && t === 'fields' ? 1 : 0));
      }
      again.close();
    });
  }

  it('a v0.2 backup file restores into v0.4', async () => {
    const data = readBackup(makeBackup(fs.readFileSync(path.join(FIX, 'v0.2-app-e2e.db')), '0.2.0'));
    const s = await Store.open(null, WASM, backupDbBytes(data));
    expect(s.getKv('schema')).toBe('4');
    expect(s.counts().all).toBeGreaterThan(30);
    expect(listEntries(s)).toEqual([]);
  });
});

describe('knowledge in backup / restore', () => {
  it('a backup contains the entries with sources, stamps, tags, types and drafts; restoring brings all of it back', async () => {
    const dir = tmpDir('suku-bak-');
    const lib = await demoLibrary(path.join(dir, 'suku.db'));
    const s = lib.store;
    seedDemo(lib);
    saveEntry(s, { question: 'AI 草稿', answer: 'x', status: 'draft', origin: 'ai', sources: [{ fileId: lib.file('踩坑记录.txt').id, snippet: '木托盘没有熏蒸标识' }] });
    saveEntry(s, { question: '自定类型的条目', type: '认证资料' });
    s.setConfig({ ai: { enabled: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen', budgetChars: 12000 } });
    const before = listEntries(s, { sort: 'created_asc' });
    const drafts = listEntries(s, { status: 'draft' });
    const bak = makeBackup(s.export(), '0.4.0');
    // The backup holds the AI address and model but there is no key anywhere in the database.
    const dbText = Buffer.from(backupDbBytes(readBackup(bak))).toString('latin1');
    expect(dbText).toContain('127.0.0.1:11434');
    expect(/api[_-]?key|sk-/i.test(dbText)).toBe(false);

    const r = await Store.open(null, WASM, backupDbBytes(readBackup(bak)));
    expect(r.migratedFrom).toBeNull();
    expect(listEntries(r, { sort: 'created_asc' })).toEqual(before);
    expect(listEntries(r, { status: 'draft' })).toEqual(drafts);
    expect(kbTypes(r)).toContain('认证资料');
    expect(kbCounts(r)).toEqual(kbCounts(s));
    expect(listEntries(r, { tags: ['沙特'] })).toHaveLength(2);
    expect(before).toHaveLength(demo.entries.length + 1);
    // Stamps travel with the backup: nothing is flagged just because of the restore…
    expect(listEntries(r, { state: 'attention' })).toEqual([]);
    // …and a change made before the backup is still flagged after it.
    const quote = listEntries(s, { q: '报价按什么' })[0];
    fs.appendFileSync(lib.file(demo.staleDemo.file).path, demo.staleDemo.append);
    await lib.rescan();
    const r2 = await Store.open(null, WASM, backupDbBytes(readBackup(makeBackup(s.export(), '0.4.0'))));
    expect(listEntries(r2, { state: 'stale' }).map((e) => e.id)).toEqual([quote.id]);
    expect(confirmEntry(r2, quote.id).stale).toBe(false);
  });
});

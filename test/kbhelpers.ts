import fs from 'node:fs';
import path from 'node:path';
import { ContentIndex, extractDocText } from '../src/core/content';
import { scanRoot } from '../src/core/indexer';
import { saveEntry, type KbEntry, type KbOwner } from '../src/core/knowledge';
import { Store, type FileRow, type RootRec } from '../src/core/store';
import demo from '../scripts/kb-demo.json';
import { tmpDir, WASM } from './helpers';

export { demo };

export interface DemoLib {
  root: string;
  store: Store;
  content: ContentIndex;
  r: RootRec;
  /** Indexed demo files by file name. */
  file: (name: string) => FileRow;
  /** Re-scan the folder and re-extract text of changed / new files (what the app does in the background). */
  rescan: () => Promise<void>;
}

/** The demo 岗位资料 folder on disk, indexed, with its text in a content index. */
export async function demoLibrary(dbPath: string | null = null): Promise<DemoLib> {
  const root = path.join(tmpDir('suku-kb-'), demo.folder);
  for (const d of demo.docs) {
    const p = path.join(root, ...d.path.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, d.text);
    const t = new Date(d.mtime);
    fs.utimesSync(p, t, t);
  }
  const store = await Store.open(dbPath, WASM);
  const content = await ContentIndex.open(null, WASM);
  store.content = content;
  const r = store.addRoot(root, 'readonly', undefined, 'text');
  const extract = async () => {
    for (const f of store.all<{ id: number; path: string; ext: string }>('SELECT id, path, ext FROM files WHERE text_status IS NULL')) {
      const text = await extractDocText(String(f.path), String(f.ext));
      if (text) content.set(Number(f.id), text, 'text');
      store.run('UPDATE files SET text_status = ? WHERE id = ?', [text ? 'ok' : 'empty', Number(f.id)]);
    }
  };
  const rescan = async () => {
    await scanRoot(store, store.getRoot(r.id)!);
    await extract();
  };
  await rescan();
  const file = (name: string) => {
    const f = store.query({ allVersions: true }).find((x) => x.name === name);
    if (!f) throw new Error(`demo file not indexed: ${name}`);
    return f;
  };
  return { root, store, content, r, file, rescan };
}

/** Save the demo knowledge entries (sources resolved by file name). */
export function seedDemo(lib: DemoLib): KbEntry[] {
  return demo.entries.map((e, i) =>
    saveEntry(lib.store, {
      question: e.question, answer: e.answer, type: e.type, owner: e.owner as KbOwner, tags: e.tags,
      sources: e.sources.map((s) => ({ fileId: lib.file(s.file).id, snippet: s.snippet, location: s.location })),
    }, Date.UTC(2026, 11, 1) + i * 60000),
  );
}

/** Overwrite a demo file with new content and a newer modification time. */
export function changeFile(lib: DemoLib, name: string, append: string) {
  const f = lib.file(name);
  fs.appendFileSync(f.path, append);
  const t = new Date(Date.now() + 5000);
  fs.utimesSync(f.path, t, t);
}

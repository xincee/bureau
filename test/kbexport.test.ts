import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { buildHandbook, handbookDocx, handbookMarkdown, selectForHandbook } from '../src/core/kbexport';
import { parseAnswer, answerPlain } from '../src/core/kbmark';
import { saveEntry } from '../src/core/knowledge';
import { changeFile, demo, demoLibrary, seedDemo, type DemoLib } from './kbhelpers';
import { tmpDir } from './helpers';

const NOW = new Date(2026, 11, 4, 9, 30);

/** Demo knowledge with one 可能过期 entry and one entry whose source file is gone. */
async function library(): Promise<DemoLib> {
  const lib = await demoLibrary();
  seedDemo(lib);
  changeFile(lib, demo.staleDemo.file, demo.staleDemo.append);
  fs.rmSync(lib.file('常见问题_售后.md').path);
  await lib.rescan();
  return lib;
}

function pythonDocx(file: string): { paragraphs: number; tables: number; headings: string[]; text: string; cells: string[] } | null {
  const code = `
import json, sys
try:
    import docx
except Exception:
    print("null"); sys.exit(0)
d = docx.Document(sys.argv[1])
print(json.dumps({
  "paragraphs": len(d.paragraphs), "tables": len(d.tables),
  "headings": [p.text for p in d.paragraphs if p.style.name.startswith("Heading")],
  "text": "\\n".join(p.text for p in d.paragraphs),
  "cells": [c.text for t in d.tables for r in t.rows for c in r.cells],
}))`;
  for (const cmd of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      return JSON.parse(execFileSync(cmd, ['-c', code, file], { encoding: 'utf8' }));
    } catch { /* try next */ }
  }
  return null;
}

describe('answer mini-markdown', () => {
  it('parses paragraphs, bullets, numbered items, headings, bold and [n] source markers', () => {
    const b = parseAnswer('先看 **合同** [1]\n接着排产\n\n- 定金 30% [2]\n* 尾款\n1、订舱\n2. 报关 [1][3]\n# 注意\n');
    expect(b.map((x) => x.type)).toEqual(['p', 'li', 'li', 'oli', 'oli', 'h']);
    expect(b[0].inlines).toEqual([{ t: 'text', s: '先看 ' }, { t: 'text', s: '合同', bold: true }, { t: 'text', s: ' ' }, { t: 'cite', n: 1 }, { t: 'text', s: '\n接着排产' }]);
    expect([b[3].n, b[4].n]).toEqual([1, 2]);
    expect(b[4].inlines.filter((i) => i.t === 'cite').map((i) => (i as { n: number }).n)).toEqual([1, 3]);
    expect(answerPlain('- 定金 **30%** [2]\n- 尾款 [1]')).toBe('定金 30% 尾款');
    expect(parseAnswer('')).toEqual([]);
  });
});

describe('导出岗位手册', () => {
  it('selection: 个人 is left out unless asked for; filters by 类型 / 标签 / 归属; drafts never', async () => {
    const lib = await library();
    saveEntry(lib.store, { question: 'AI 草稿', status: 'draft', origin: 'ai' });
    const q = (o: Parameters<typeof selectForHandbook>[1]) => selectForHandbook(lib.store, o).map((e) => e.question);
    expect(q({})).toHaveLength(demo.entries.length - 1);
    expect(q({})).not.toContain('我自己每周跟单的固定动作');
    expect(q({})).not.toContain('AI 草稿');
    expect(q({ includePersonal: true })).toHaveLength(demo.entries.length);
    expect(q({ owners: ['personal'] })).toEqual([]); // 个人 only through the explicit switch
    expect(q({ owners: [], includePersonal: true })).toEqual(['我自己每周跟单的固定动作']);
    expect(q({ owners: ['unset'] })).toEqual(['客户问保修多久，怎么回？']);
    expect(q({ types: ['流程'] })).toHaveLength(2);
    expect(q({ types: ['流程'], includePersonal: true })).toHaveLength(3);
    expect(q({ tags: ['沙特'] })).toHaveLength(2);
    expect(q({ types: ['踩过的坑'], tags: ['沙特'], owners: ['company'] })).toEqual(['发货和报关上踩过哪些坑？']);
    const h = buildHandbook(lib.store, { now: NOW });
    expect([h.title, h.generatedAt, h.total, h.stale, h.missing]).toEqual(['岗位手册', '2026-12-04 09:30', 8, 1, 1]);
    expect(h.groups.map((g) => [g.type, g.entries.length])).toEqual([['流程', 2], ['谁对接什么', 1], ['产品资料', 2], ['客户和供应商档案', 1], ['常见问答', 1], ['踩过的坑', 1]]);
    expect(h.scope).toContain('不含归属为「个人」的条目');
    expect(buildHandbook(lib.store, { includePersonal: true, title: ' 外贸跟单岗位手册 ' })).toMatchObject({ title: '外贸跟单岗位手册', total: 9 });
  });

  it('Markdown: title, contents by 类型, each entry with answer and 出处 (file + path + location), 可能过期 marked', async () => {
    const lib = await library();
    const md = handbookMarkdown(buildHandbook(lib.store, { now: NOW }));
    expect(md.startsWith('# 岗位手册\n')).toBe(true);
    expect(md).toContain('共 8 条知识，6 个类型；其中 1 条标为「可能过期」；1 条有出处缺失');
    expect(md).toContain('## 目录');
    expect(md).toContain('- 产品资料（2）');
    expect(md).toContain('### 1. 报价按什么价格条款，有效期多久？【可能过期】');
    expect(md).toContain('> 可能过期：出处文件在引用之后有变化，使用前请核对。报价规则_2026.txt（文件内容在引用之后改过）');
    expect(md).toContain('> 出处缺失：常见问题_售后.md 已不在库里。');
    expect(md).toContain(`1. 装柜与发货检查表.txt — ${lib.file('装柜与发货检查表.txt').path}；位置：`);
    expect(md).toContain('（文件已不在库里）原位置：');
    expect(md).toMatch(/\n {3}> .+\n/); // quoted snippets
    expect(md).not.toContain('我自己每周跟单的固定动作');
    expect(md.match(/^### /gm)).toHaveLength(8);
    expect(md.match(/^## /gm)).toHaveLength(7); // 目录 + 6 类型
    expect(md).not.toMatch(/\n{3,}/);
    const withMe = handbookMarkdown(buildHandbook(lib.store, { now: NOW, includePersonal: true }));
    expect(withMe).toContain('我自己每周跟单的固定动作');
    expect(handbookMarkdown(buildHandbook(lib.store, { types: ['没有的类型'] }))).toContain('（没有符合条件的知识条目）');
  });

  it('Word: a valid .docx whose paragraph and table counts match what was generated (checked with python-docx)', async () => {
    const lib = await library();
    saveEntry(lib.store, { question: '还没有出处的条目', answer: '', type: '常见问答', owner: 'company' });
    const h = buildHandbook(lib.store, { now: NOW });
    const d = await handbookDocx(h);
    expect(d.tables).toBe(8); // 9 entries, one without sources
    // Count what is really in the package: body-level paragraphs (outside tables) and tables.
    const zip = unzipSync(new Uint8Array(d.buffer));
    expect(Object.keys(zip)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']));
    const xml = strFromU8(zip['word/document.xml']);
    const body = xml.slice(xml.indexOf('<w:body>') + 8, xml.lastIndexOf('</w:body>'));
    const outside = body.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '');
    expect((outside.match(/<w:p[ >/]/g) ?? []).length).toBe(d.paragraphs);
    expect((body.match(/<w:tbl>/g) ?? []).length).toBe(d.tables);
    // Structure Word is strict about: the section properties are the last child of the body, a paragraph follows every table,
    // and inside a paragraph the properties come first.
    expect(body.trimEnd().endsWith('</w:sectPr>')).toBe(true);
    expect(body).not.toMatch(/<\/w:tbl>\s*<w:tbl>/);
    expect(body).not.toMatch(/<\/w:tbl>\s*<w:sectPr/);
    expect(xml).not.toMatch(/<\/w:r>\s*<w:pPr>/);
    expect(xml).not.toMatch(/<w:tc>(?:(?!<\/w:tc>)[\s\S])*<\/w:tbl>\s*<\/w:tc>/);
    // Every entry heading carries the bookmark its contents line points at.
    for (const g of h.groups) for (const e of g.entries) {
      expect(xml).toContain(`w:anchor="kb_${e.id}"`);
      expect(xml).toContain(`w:name="kb_${e.id}"`);
    }
    const file = path.join(tmpDir('suku-docx-'), '岗位手册.docx');
    fs.writeFileSync(file, d.buffer);
    const py = pythonDocx(file);
    expect(py, 'python-docx must be available for this check').not.toBeNull();
    expect([py!.paragraphs, py!.tables]).toEqual([d.paragraphs, d.tables]);
    expect(py!.headings.filter((x) => /^[一二三四五六七八九十]+、/.test(x))).toEqual(h.groups.map((g, i) => `${'一二三四五六'[i]}、${g.type}`));
    expect(py!.headings).toContain('目录');
    expect(py!.headings).toContain('1. 报价按什么价格条款，有效期多久？（可能过期）');
    expect(py!.text).toContain('岗位手册');
    expect(py!.text).toContain('可能过期：出处文件在引用之后有变化');
    expect(py!.text).toContain('（没有登记出处）');
    expect(py!.text).toContain('（还没有写回答）');
    expect(py!.text).not.toContain('我自己每周跟单的固定动作');
    expect(py!.cells).toEqual(expect.arrayContaining(['序号', '文件', '位置', '引用的原文']));
    expect(py!.cells.some((c) => c.includes(lib.file('踩坑记录.txt').path))).toBe(true);
    expect(py!.cells.some((c) => c.includes('常见问题_售后.md') && c.includes('已不在库里'))).toBe(true);
    const sources = h.groups.flatMap((g) => g.entries).reduce((n, e) => n + e.sources.length, 0);
    expect(py!.cells.length).toBe((sources + d.tables) * 4);
  });

  it('Word: an empty handbook is still a valid document', async () => {
    const lib = await demoLibrary();
    const d = await handbookDocx(buildHandbook(lib.store, { now: NOW }));
    const file = path.join(tmpDir('suku-docx-'), 'empty.docx');
    fs.writeFileSync(file, d.buffer);
    const py = pythonDocx(file);
    expect([py!.paragraphs, py!.tables, d.tables]).toEqual([d.paragraphs, 0, 0]);
    expect(py!.text).toContain('（没有符合条件的知识条目）');
  });
});

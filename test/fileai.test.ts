import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AiError, listModels } from '../src/core/ai';
import {
  analyzeSingleFile,
  applyFileAnalyses,
  buildFileContext,
  runFileAnalysisBatch,
  sanitizeFileStem,
  sanitizeFolderPath,
  type FileAnalysisInput,
} from '../src/core/fileai';
import { scanRoot } from '../src/core/indexer';
import { buildPlan, runPlan, undoBatch } from '../src/core/service';
import { Store } from '../src/core/store';
import { makeTree, tmpDir, WASM } from './helpers';

describe('fileai', () => {
  it('sanitizes Windows folder paths, file stems, and template tokens safely', () => {
    expect(sanitizeFolderPath('C:\\..\\品牌素材\\{客户}\\轮毂图*?')).toBe('品牌素材/客户/轮毂图');
    expect(sanitizeFolderPath('../../a/b/c/d/e/f')).toBe('a/b/c/d');
    expect(sanitizeFolderPath('')).toBe('待整理');

    expect(sanitizeFileStem('  轮毂海报_高清.png ', 'png', 'old.png')).toBe('轮毂海报_高清');
    expect(sanitizeFileStem('报价单:{客户}<v1>', 'xlsx', 'old.xlsx')).toBe('报价单_客户_v1');
    expect(sanitizeFileStem('', 'txt', '默认名字.txt')).toBe('默认名字');
  });

  it('extracts UTF-8 text preview and base64 image context cleanly', () => {
    const dir = tmpDir('suku-fileai-ctx-');
    const txtPath = path.join(dir, 'readme.md');
    fs.writeFileSync(txtPath, '# 轮毂规格书\n22寸锻造轮毂参数', 'utf8');

    const pngPath = path.join(dir, 'pic.png');
    fs.writeFileSync(
      pngPath,
      Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex',
      ),
    );

    const c1 = buildFileContext({ path: txtPath, ext: 'md', size: 40 });
    expect(c1.text).toContain('轮毂规格书');
    expect(c1.imageDataUrl).toBeNull();

    const c2 = buildFileContext({ path: pngPath, ext: 'png', size: 67 }, { includeImages: true });
    expect(c2.imageDataUrl).toMatch(/^data:image\/png;base64,/);

    const c3 = buildFileContext({ path: pngPath, ext: 'png', size: 67 }, { includeImages: false });
    expect(c3.imageDataUrl).toBeNull();
  });

  it('analyzes multimodal files, falls back to text-only if image_url is rejected, and handles per-file errors', async () => {
    const dir = tmpDir('suku-fileai-run-');
    const img = path.join(dir, 'img_001.png');
    fs.writeFileSync(
      img,
      Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
        'hex',
      ),
    );
    const input: FileAnalysisInput = {
      id: 1,
      name: 'img_001.png',
      path: img,
      relPath: 'img_001.png',
      ext: 'png',
      kind: 'image',
      size: 67,
      category: null,
      rootId: 1,
      rootLabel: '演练',
      rootMode: 'managed',
      note: '',
      tags: [],
    };

    let sawImage = false;
    const okRes = await analyzeSingleFile(input, ['品牌素材', '工作文件'], async (msgs) => {
      sawImage = Array.isArray(msgs[1].content) && msgs[1].content.some((p) => p.type === 'image_url');
      return JSON.stringify({
        summary: '锻造轮毂亮黑色实拍展示图',
        category: '品牌素材',
        owner: 'company',
        tags: ['轮毂', '实拍'],
        suggestedFolder: '品牌素材/轮毂图',
        suggestedName: '锻造轮毂亮黑实拍图',
        confidence: 'high',
        reason: '画面显示黑色轮毂产品图',
      });
    });
    expect(sawImage).toBe(true);
    expect(okRes.usedImage).toBe(true);
    expect(okRes.summary).toBe('锻造轮毂亮黑色实拍展示图');
    expect(okRes.category).toBe('品牌素材');
    expect(okRes.suggestedFolder).toBe('品牌素材/轮毂图');
    expect(okRes.suggestedName).toBe('锻造轮毂亮黑实拍图');

    // Text-only fallback when endpoint rejects image_url with 400 ('bad').
    let calls = 0;
    const fallbackRes = await analyzeSingleFile(input, ['品牌素材', '工作文件'], async (msgs) => {
      calls++;
      if (Array.isArray(msgs[1].content)) throw new AiError('不支持图片', 'bad');
      return '{"summary":"图片文件（纯文本模式推断）","category":"品牌素材","owner":"unset","tags":["图片"],"suggestedFolder":"品牌素材/图片","suggestedName":"品牌图片","confidence":"low","reason":"仅按文件名推断"}';
    });
    expect(calls).toBe(2);
    expect(fallbackRes.usedImage).toBe(false);
    expect(fallbackRes.confidence).toBe('low');

    // Batch keeps going on malformed JSON from one file.
    const batch = await runFileAnalysisBatch(
      [input, { ...input, id: 2, name: 'bad.png' }],
      ['品牌素材'],
      async (msgs) => {
        const s = JSON.stringify(msgs[1].content);
        if (s.includes('bad.png')) return 'not json at all';
        return '{"summary":"正常图片","category":"品牌素材","owner":"company","tags":[],"suggestedFolder":"品牌素材","suggestedName":"正常图片","confidence":"high","reason":"ok"}';
      },
      { local: true },
    );
    expect(batch.analyzed).toBe(1);
    expect(batch.failed).toBe(1);
    expect(batch.results[1].error).toBeTruthy();
  });

  it('applies AI analysis into store, queues moves in organize_queue, executes real move & undo cleanly', async () => {
    const dir = tmpDir('suku-fileai-e2e-');
    makeTree(dir, {
      '乱七八糟/0ea32ba8.png': 'fake-png-bytes',
      '乱七八糟/note_temp.txt': '立兴铝业 2026年5月 锻造轮毂毛坯报价单，单价 880 元',
    });

    const store = await Store.open(null, WASM);
    const root = store.addRoot(dir, 'managed', '演练库');
    await scanRoot(store, store.getRoot(root.id)!);

    const png = store.getFileByPath(path.join(dir, '乱七八糟', '0ea32ba8.png'))!;
    const txt = store.getFileByPath(path.join(dir, '乱七八糟', 'note_temp.txt'))!;

    const applied = applyFileAnalyses(store, [
      {
        fileId: png.id,
        applyCategory: true,
        category: '品牌素材',
        tags: ['轮毂', '素材'],
        summary: '黑色多幅锻造轮毂产品细节图',
        writeNote: true,
        owner: 'company',
        queueForOrganize: true,
        suggestedFolder: '品牌素材/轮毂图',
        suggestedName: '黑色多幅锻造轮毂细节图',
      },
      {
        fileId: txt.id,
        applyCategory: true,
        category: '合同单据',
        tags: ['报价', '立兴铝业'],
        summary: '立兴铝业 2026年5月 轮毂毛坯报价单',
        writeNote: true,
        owner: 'company',
        queueForOrganize: true,
        suggestedFolder: '合同单据/供应商报价',
        suggestedName: '立兴铝业_轮毂毛坯报价单_202605',
      },
    ]);

    expect(applied).toEqual({ applied: 2, queued: 2, rootIds: [root.id] });
    expect(store.getFile(png.id)?.note).toBe('黑色多幅锻造轮毂产品细节图');
    expect(store.getFile(txt.id)?.category).toBe('合同单据');

    const plan = await buildPlan(store, root.id, { fromQueue: true });
    expect(plan.skipped).toEqual([]);
    expect(plan.moves).toHaveLength(2);

    const log = await runPlan(store, plan);
    expect(log.entries).toHaveLength(2);
    const movedPng = path.join(dir, '品牌素材', '轮毂图', '黑色多幅锻造轮毂细节图.png');
    const movedTxt = path.join(dir, '合同单据', '供应商报价', '立兴铝业_轮毂毛坯报价单_202605.txt');
    expect(fs.existsSync(movedPng)).toBe(true);
    expect(fs.existsSync(movedTxt)).toBe(true);
    expect(fs.existsSync(png.path)).toBe(false);

    // Undo restores exact original paths & names.
    const undone = await undoBatch(store, log.batchId);
    expect(undone.status).toBe('undone');
    expect(fs.existsSync(png.path)).toBe(true);
    expect(fs.existsSync(txt.path)).toBe(true);
    expect(fs.existsSync(movedPng)).toBe(false);

    store.close();
  });

  it('lists models from OpenAI /models and Ollama /api/tags payloads', async () => {
    const models1 = await listModels('http://127.0.0.1:11434/v1', '', async () =>
      new Response(JSON.stringify({ data: [{ id: 'qwen2.5vl:7b' }, { id: 'qwen2.5:7b' }] }), { status: 200 }),
    );
    expect(models1).toEqual(['qwen2.5vl:7b', 'qwen2.5:7b']);

    const models2 = await listModels('http://127.0.0.1:11434/v1', '', async (url) => {
      if (url.endsWith('/models')) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ models: [{ name: 'qwen2.5vl:7b' }] }), { status: 200 });
    });
    expect(models2).toEqual(['qwen2.5vl:7b']);
  });
});

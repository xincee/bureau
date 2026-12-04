import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { defaultConfig, Store } from '../src/core/store';
import { BUILD_DEFAULT_THEME, isThemeId, normalizeTheme, THEME_IDS, THEME_LABEL, THEME_WINDOW_BG } from '../src/core/theme';
import { labelForText } from '../src/renderer/theme-labels';
import { tmpDir, WASM } from './helpers';

const read = (p: string) => fs.readFileSync(path.resolve(p), 'utf8');
const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;

describe('theme setting', () => {
  it('has exactly the three themes with the agreed names and neutral ids', () => {
    expect([...THEME_IDS]).toEqual(['standard', 'hazard-dark', 'hazard-light']);
    expect(THEME_IDS.map((t) => THEME_LABEL[t])).toEqual(['标准', 'EVA·深色', 'EVA·白色']);
    expect(THEME_WINDOW_BG['hazard-dark']).toBe('#000000');
    expect(THEME_WINDOW_BG['hazard-light']).toBe('#ffffff');
  });

  it('defaults to the standard theme in a plain build and ignores unknown values', () => {
    expect(BUILD_DEFAULT_THEME).toBe('standard');
    expect(defaultConfig().theme).toBe('standard');
    expect(normalizeTheme('hazard-dark')).toBe('hazard-dark');
    expect(normalizeTheme('neon')).toBe('standard');
    expect(normalizeTheme(undefined)).toBe('standard');
    expect(normalizeTheme(undefined, 'hazard-dark')).toBe('hazard-dark');
    expect(isThemeId('hazard-light')).toBe(true);
    expect(isThemeId('')).toBe(false);
  });

  it('saves the chosen theme and reads it back after reopening the database', async () => {
    const db = path.join(tmpDir(), 'suku.db');
    const a = await Store.open(db, WASM);
    expect(a.getConfig().theme).toBe('standard');
    expect(a.setConfig({ theme: 'hazard-dark' }).theme).toBe('hazard-dark');
    a.close();
    const b = await Store.open(db, WASM);
    expect(b.getConfig().theme).toBe('hazard-dark');
    b.setConfig({ cloudDelayMs: 500 });
    expect(b.getConfig().theme).toBe('hazard-dark');
    expect(b.setConfig({ theme: 'hazard-light' }).theme).toBe('hazard-light');
    expect(b.setConfig({ theme: 'standard' }).theme).toBe('standard');
    b.close();
    const c = await Store.open(db, WASM);
    expect(c.getConfig().theme).toBe('standard');
    expect(JSON.parse(c.getKv('config')!).theme).toBe('standard');
    c.close();
  });

  it('does not write a theme down until the user picks one (so a build default never overrides a later choice)', async () => {
    const s = await Store.open(null, WASM);
    s.setConfig({ notifyReminders: false });
    expect('theme' in JSON.parse(s.getKv('config')!)).toBe(false);
    expect(s.getConfig().theme).toBe('standard');
    s.setConfig({ theme: 'hazard-light' });
    s.setConfig({ notifyReminders: true });
    expect(JSON.parse(s.getKv('config')!).theme).toBe('hazard-light');
    s.close();
  });

  it('falls back to the default when the stored value is not a theme', async () => {
    const s = await Store.open(null, WASM);
    s.setKv('config', JSON.stringify({ theme: 'something-else', cloudDelayMs: 123 }));
    expect(s.getConfig().theme).toBe('standard');
    expect(s.getConfig().cloudDelayMs).toBe(123);
    s.close();
  });
});

describe('English heading labels', () => {
  it('maps headings by their own text, with prefixes for titles that carry a name', () => {
    expect(labelForText('首页')).toBe('DASHBOARD');
    expect(labelForText('到期提醒')).toBe('REMINDERS');
    expect(labelForText('未整理完 · 没打标签')).toBe('UNFINISHED');
    expect(labelForText('知识库')).toBe('KNOWLEDGE');
    expect(labelForText('AI 模型')).toBe('AI MODEL');
    expect(labelForText('选一段原文 · 客户档案.md')).toBe('PICK TEXT');
    expect(labelForText('引用它的知识')).toBe('CITED BY');
    expect(labelForText('一个没见过的标题')).toBeNull();
    expect(labelForText('')).toBeNull();
  });
});

describe('theme stylesheets', () => {
  const styles = read('src/renderer/styles.css');
  const hazard = read('src/renderer/theme/hazard.css');
  const rootBlock = styles.slice(styles.indexOf(':root {'), styles.indexOf('\n}\n') + 3);
  const rules = styles.slice(styles.indexOf('\n}\n') + 3);

  it('keeps the 14 original variables with their original standard values', () => {
    const base: Record<string, string> = {
      '--bg': '#f5f6f8', '--panel': '#ffffff', '--line': '#e4e7ec', '--line2': '#eef0f3', '--text': '#1f2430', '--muted': '#7a8394', '--primary': '#2563eb',
      '--primary-soft': '#e8efff', '--accent': '#0e9f6e', '--warn': '#b45309', '--warn-bg': '#fff7e6', '--danger': '#dc2626', '--radius': '8px',
      '--shadow': '0 1px 2px rgba(16, 24, 40, .06), 0 1px 3px rgba(16, 24, 40, .08)',
    };
    for (const [k, v] of Object.entries(base)) expect(rootBlock).toContain(`  ${k}: ${v};`);
  });

  it('has no hard-coded colour outside the variable block of styles.css', () => {
    expect(rules.match(COLOR) ?? []).toEqual([]);
  });

  it('keeps the knowledge-base stylesheet free of colours of its own (variables and color-mix only)', () => {
    const kb = read('src/renderer/knowledge.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(kb.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g) ?? []).toEqual([]);
    const hz = read('src/renderer/theme/hazard.css');
    for (const cls of ['.kb-banner', '.kb-pill.warn', '.kb-pill.danger', '.kb-list', '.kb-detail', '.kb-draft', '.kb-ai', '.ai-switch', '.kb-ref']) expect(hz.includes(cls), cls).toBe(true);
    // 「可能过期」 is a reminder: amber, never the danger stripes.
    for (const line of hz.split('\n').filter((l) => /\.kb-|\.ai-/.test(l))) expect(line.includes('--hz-stripes'), line).toBe(false);
  });

  it('defines every colour variable of the standard theme for the hazard themes too', () => {
    const names = [...rootBlock.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]).filter((n) => !n.startsWith('--sw-'));
    expect(names.length).toBeGreaterThan(150);
    const shared = hazard.slice(hazard.indexOf(':root[data-theme^="hazard"] {'));
    const missing = names.filter((n) => !new RegExp(`\\n\\s*${n}:`).test(shared));
    expect(missing).toEqual([]);
  });

  it('gives both hazard palettes the same set of colours', () => {
    const block = (id: string) => {
      const from = hazard.indexOf(`:root[data-theme="${id}"] {`);
      return [...hazard.slice(from, hazard.indexOf('\n}\n', from)).matchAll(/^\s*(--hz-[a-z0-9-]+):/gm)].map((m) => m[1]).sort();
    };
    expect(block('hazard-dark').length).toBeGreaterThan(40);
    expect(block('hazard-light')).toEqual(block('hazard-dark'));
  });

  it('keeps colours out of the components (inline colours go through variables)', () => {
    const dir = path.resolve('src/renderer');
    const offenders: string[] = [];
    for (const f of fs.readdirSync(dir).filter((n) => /\.tsx?$/.test(n))) {
      read(path.join('src/renderer', f)).split('\n').forEach((line, i) => {
        // thumbs.ts paints the white matte behind transparent pictures: file content, not interface colour.
        if (f === 'thumbs.ts' && line.includes("ctx.fillStyle = '#ffffff'")) return;
        // snapshot-colors.ts is the fixed palette of the exported canvas picture (a document on white paper).
        if (f === 'snapshot-colors.ts') return;
        if (/#[0-9a-fA-F]{3,8}\b/.test(line) || /rgba?\(/.test(line)) offenders.push(`${f}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('sets the theme in <head>, before the first paint and before the app bundle', () => {
    const html = read('src/renderer/index.html');
    const boot = html.indexOf('<script src="theme/boot.js"></script>');
    expect(boot).toBeGreaterThan(html.indexOf('theme/hazard.css'));
    expect(boot).toBeLessThan(html.indexOf('</head>'));
    expect(html.indexOf('<script src="app.js">')).toBeGreaterThan(html.indexOf('<body>'));
    const ids = [...read('src/renderer/theme/boot.js').matchAll(/hazard-[a-z]+/g)].map((m) => m[0]);
    expect([...new Set(ids)].sort()).toEqual(THEME_IDS.filter((t) => t !== 'standard').sort());
  });

  it('borrows a style only: the two theme names are the only place the style is named', () => {
    const files = ['src/renderer/theme/hazard.css', 'src/renderer/theme.ts', 'src/renderer/theme-labels.ts', 'src/core/theme.ts', 'src/renderer/theme/fonts/FONTS.txt', 'src/renderer/Settings.tsx'];
    for (const f of files) {
      const rest = read(f).replaceAll('EVA·深色', '').replaceAll('EVA·白色', '');
      expect(/\bEVA\b|\beva\b/.test(rest), f).toBe(false);
    }
  });
});

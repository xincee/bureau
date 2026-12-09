import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { isLocale, LOCALE_IDS, LOCALE_LABEL, normalizeLocale } from '../src/core/i18n';
import { defaultConfig, normalizeStartupView, Store } from '../src/core/store';
import { displayCategory, displayUnfinished, themeDisplayHint, themeDisplayLabel } from '../src/renderer/i18n';
import { tmpDir, WASM } from './helpers';

describe('i18n locale core & persistence', () => {
  it('supports Simplified Chinese and English with zh as default', () => {
    expect([...LOCALE_IDS]).toEqual(['zh', 'en']);
    expect(LOCALE_LABEL).toEqual({ zh: '简体中文', en: 'English' });
    expect(defaultConfig().locale).toBe('zh');
    expect(isLocale('zh')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('ja')).toBe(false);
    expect(normalizeLocale('en')).toBe('en');
    expect(normalizeLocale('fr')).toBe('zh');
    expect(normalizeLocale(undefined)).toBe('zh');
    expect(normalizeLocale(undefined, 'en')).toBe('en');
  });

  it('persists locale across Store reopen without overriding unset theme', async () => {
    const db = path.join(tmpDir(), 'i18n.db');
    const a = await Store.open(db, WASM);
    expect(a.getConfig().locale).toBe('zh');
    expect(a.setConfig({ locale: 'en' }).locale).toBe('en');
    expect('theme' in JSON.parse(a.getKv('config')!)).toBe(false);
    a.close();

    const b = await Store.open(db, WASM);
    expect(b.getConfig().locale).toBe('en');
    expect(b.getConfig().theme).toBe('standard');
    expect(b.setConfig({ locale: 'zh' }).locale).toBe('zh');
    b.close();

    const c = await Store.open(db, WASM);
    expect(c.getConfig().locale).toBe('zh');
    c.close();
  });

  it('normalizes and persists default startupView safely', async () => {
    expect(defaultConfig().startupView).toBe('home');
    expect(normalizeStartupView('workbench')).toBe('workbench');
    expect(normalizeStartupView('inbox')).toBe('inbox');
    expect(normalizeStartupView('all')).toBe('all');
    expect(normalizeStartupView('invalid-page')).toBe('home');
    expect(normalizeStartupView(undefined)).toBe('home');

    const db = path.join(tmpDir(), 'startup.db');
    const a = await Store.open(db, WASM);
    expect(a.getConfig().startupView).toBe('home');
    expect(a.setConfig({ startupView: 'workbench' }).startupView).toBe('workbench');
    expect('theme' in JSON.parse(a.getKv('config')!)).toBe(false);
    a.close();

    const b = await Store.open(db, WASM);
    expect(b.getConfig().startupView).toBe('workbench');
    b.close();
  });

  it('maps theme names, hints, categories, and unfinished labels cleanly by locale', () => {
    expect(themeDisplayLabel('standard', 'zh')).toBe('标准');
    expect(themeDisplayLabel('hazard-dark', 'zh')).toBe('EVA·深色');
    expect(themeDisplayLabel('hazard-light', 'zh')).toBe('EVA·白色');

    expect(themeDisplayLabel('standard', 'en')).toBe('Standard');
    expect(themeDisplayLabel('hazard-dark', 'en')).toBe('EVA · Crimson Dark');
    expect(themeDisplayLabel('hazard-light', 'en')).toBe('EVA · Tactical White');
    expect(themeDisplayHint('hazard-dark', 'en')).toContain('crimson');

    expect(displayCategory('原始视频', 'zh')).toBe('原始视频');
    expect(displayCategory('原始视频', 'en')).toBe('Raw Footage');
    expect(displayCategory('自定义类别', 'en')).toBe('自定义类别');
    expect(displayUnfinished('missing-required', 'zh')).toBe('缺必填字段');
    expect(displayUnfinished('missing-required', 'en')).toBe('Missing Required');
  });
});

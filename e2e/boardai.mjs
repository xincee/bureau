// E2E for v0.4.4 Board AI semantic links (cyan-blue relation & amber-gold synthesis),
// recursive linking, focus-chain mode, hidden-connection discovery, board->KB harvest,
// synthesis promotion with upstream evidence, and 3-theme screenshots (1440x900).
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMockAi } from './mock-ai.mjs';
import { THEMES, setThemeAttr } from './theme.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'boardai');
const workDir = path.join(runDir, 'work');
const dataDir = path.join(runDir, 'data');
const shotsDir = path.resolve(process.env.SUKU_BOARDAI_SHOTS_DIR || path.join(runDir, 'shots'));

fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

const saudiFile = path.join(workDir, '客户档案_沙特客户A.md');
const aluFile = path.join(workDir, '铝棒采购备忘.txt');
fs.writeFileSync(
  saudiFile,
  [
    '# 沙特客户A 业务档案',
    '- 主力产品：22寸锻造轮毂（亮黑电镀）',
    '- 认证要求：沙特 SABER 认证必须在装柜前两周开始办理，否则无法清关。',
    '- 付款条款：标准 30% 定金，70% 见提单副本。',
  ].join('\n'),
  'utf8',
);
fs.writeFileSync(
  aluFile,
  [
    '铝棒采购与备料记录',
    '常规备料周期 7 天，旺季要提前 15 天下采购单。',
    '近期原料铝锭价格上浮 12%，需重新核算出口报价单毛利。',
  ].join('\n'),
  'utf8',
);

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

async function shootThreeThemes(page, prefix) {
  const prev = await page.evaluate(() => document.documentElement.dataset.theme || 'standard');
  await page.evaluate(() => document.querySelector('.toasts')?.style.setProperty('visibility', 'hidden'));
  for (const [id, label] of THEMES) {
    await setThemeAttr(page, id);
    await page.waitForTimeout(160);
    await page.screenshot({ path: path.join(shotsDir, `${prefix}-${label}.png`) });
  }
  await setThemeAttr(page, prev);
  await page.evaluate(() => document.querySelector('.toasts')?.style.removeProperty('visibility'));
  console.log(`shot3 ${prefix}`);
}

async function dragBetween(page, fromBox, toBox, steps = 12) {
  const x1 = fromBox.x + fromBox.width / 2;
  const y1 = fromBox.y + fromBox.height / 2;
  const x2 = toBox.x + toBox.width / 2;
  const y2 = toBox.y + toBox.height / 2;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps });
  await page.mouse.up();
}

async function closeDetailIfOpen(page) {
  const closeBtn = page.locator('[data-testid="detail"] .icon-btn').first();
  if (await closeBtn.count()) {
    await closeBtn.click().catch(() => undefined);
    await page.waitForFunction(() => !document.querySelector('[data-testid="detail"]'), null, { timeout: 3000 }).catch(() => undefined);
  }
}

async function dragItemToCanvasPos(page, itemId, canvasBox, relX, relY) {
  // Clear selection via Escape so dragging one item never drags other previously-selected items.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(60);
  const loc = page.locator(`[data-item="${itemId}"]`);
  const b = await loc.boundingBox();
  if (!b) throw new Error(`missing boundingBox for item ${itemId}`);
  const x1 = b.x + b.width / 2;
  const y1 = b.y + b.height / 2;
  const x2 = canvasBox.x + relX;
  const y2 = canvasBox.y + relY;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  await closeDetailIfOpen(page);
}

const mock = await startMockAi();
let app;
try {
  app = await electron.launch({
    executablePath: require('electron'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', appDir],
    env: { ...process.env, SUKU_E2E: '1', SUKU_DATA_DIR: dataDir, SUKU_NO_OCR: '1', LANG: 'zh_CN.UTF-8' },
    timeout: 60000,
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text()));
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      w.setContentSize(1440, 900);
      w.center();
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  await page.getByText(/欢迎使用(文枢|素库)/).first().waitFor({ timeout: 30000 });

  const call = (m, ...a) => page.evaluate(([m, a]) => window.suku.call(m, ...a), [m, a]);

  // 1. Add folder with text extraction + seed 2 KB entries (for merge & conflict harvest checks)
  await call('addRoot', workDir, 'readonly', 'text');
  await call('rescan');
  await page.waitForFunction(async () => {
    const rows = await window.suku.call('query', { allVersions: true });
    if (rows.length < 2) return false;
    const texts = await Promise.all(rows.map((r) => window.suku.call('getFileText', r.id)));
    return texts.every((t) => t.status === 'ok' && t.text.length > 0);
  }, null, { timeout: 20000 });

  const allFiles = await call('query', { allVersions: true });
  const saudiRow = allFiles.find((f) => f.name === '客户档案_沙特客户A.md');
  const aluRow = allFiles.find((f) => f.name === '铝棒采购备忘.txt');

  const kbMergeTarget = await call('kbSave', {
    question: '沙特客户的标准付款与结算方式是什么？',
    answer: '标准订单为 30% 定金，出货前付清 70% 尾款。',
    type: '客户和供应商档案',
    owner: 'company',
    sources: [{ fileId: saudiRow.id, snippet: '标准 30% 定金，70% 见提单副本。', location: '提取文字第 4 行' }],
  });
  const kbConflictTarget = await call('kbSave', {
    question: '铝棒供应商的常规备料周期是几天？',
    answer: '常规下单后 7 天内完成备料交货。',
    type: '流程',
    owner: 'company',
    sources: [{ fileId: aluRow.id, snippet: '常规备料周期 7 天，旺季要提前 15 天下采购单。', location: '提取文字第 2 行' }],
  });
  const kbTotalStart = (await call('kbList', {})).entries.length;

  // Enable AI via Settings UI -> mock server
  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-ai').click();
  await page.getByTestId('ai-url').fill(mock.baseUrl);
  await page.getByTestId('ai-detect-models').click();
  await page.getByTestId('ai-detected-models').waitFor({ timeout: 5000 });
  await page.getByTestId('ai-detected-models').getByText('qwen2.5:7b').click();
  await page.getByTestId('ai-save').click();
  await page.locator('.ai-switch .switch').click();
  await page.getByRole('button', { name: '打开', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="ai-state"]')?.textContent?.includes('AI 已开启'));
  await page.locator('.modal-head .icon-btn').first().click();

  // 2. Open 「看板」, create a board, add file + KB + note cards
  await page.getByTestId('nav-projects').click();
  await page.getByTestId('projects-empty').waitFor({ timeout: 5000 });
  await page.getByTestId('projects-hub-new').click();
  await page.locator('.modal input').fill('沙特订单·语义洞察看板');
  await page.locator('.modal').getByRole('button', { name: '确定' }).click();
  await page.getByTestId('project-view').waitFor({ timeout: 5000 });
  await page.getByTestId('board-canvas').waitFor();

  // Add 2 file cards via drawer
  await page.getByTestId('board-add-files').click();
  await page.getByTestId('board-drawer').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawer-row"]').length === 2);
  await page.getByTestId('drawer-row').nth(0).click();
  await page.getByTestId('drawer-row').nth(1).click({ modifiers: ['Control'] });
  await page.getByTestId('drawer-add').click();
  await page.getByTestId('board-drawer').locator('.icon-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="board-item-file"]').length === 2);

  // Add 1 KB card via KB drawer
  await page.getByTestId('board-add-kb').click();
  await page.getByTestId('board-kb-drawer').waitFor();
  await page.locator('[data-testid="kb-drawer-row"]').filter({ hasText: '沙特客户的标准付款与结算方式是什么' }).click();
  await page.getByTestId('kb-drawer-add').click();
  await page.getByTestId('board-kb-drawer').locator('.icon-btn').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="board-item-knowledge"]').length === 1);

  // Fit all initial cards into view, zoom out slightly if needed so zoom <= 100%, then arrange cleanly
  await page.keyboard.press('Escape');
  await page.getByTestId('board-fit').click();
  await page.waitForTimeout(120);
  if (Number((await page.getByTestId('board-zoom').innerText()).replace('%', '')) > 100) {
    await page.locator('[data-testid="board-toolbar"] button[title="缩小"]').click();
    await page.waitForTimeout(100);
  }
  const canvasBox = await page.getByTestId('board-canvas').boundingBox();
  const fileItems = await page.locator('[data-testid="board-item-file"]').evaluateAll((els) =>
    els.map((el) => ({ id: el.getAttribute('data-item'), text: el.textContent || '' })),
  );
  const fSaudiId = fileItems.find((x) => x.text.includes('沙特客户A'))?.id;
  const fAluId = fileItems.find((x) => x.text.includes('铝棒采购'))?.id;
  const k1Id = await page.locator('[data-testid="board-item-knowledge"]').first().getAttribute('data-item');

  await dragItemToCanvasPos(page, fSaudiId, canvasBox, 160, 165);
  await dragItemToCanvasPos(page, fAluId, canvasBox, 160, 420);
  await dragItemToCanvasPos(page, k1Id, canvasBox, 160, 620);

  // Create 3 note cards via UI tool-note
  const addNoteAt = async (relX, relY, text) => {
    await page.keyboard.press('Escape');
    await page.getByTestId('tool-note').click();
    await page.mouse.click(canvasBox.x + relX, canvasBox.y + relY);
    const ta = page.locator('textarea.pb-edit');
    await ta.waitFor({ timeout: 5000 });
    await ta.fill(text);
    await ta.press('Control+Enter');
    await page.waitForFunction(() => !document.querySelector('textarea.pb-edit'));
    const selItem = await page.locator('.pb-item.sel').first().getAttribute('data-item');
    return selItem;
  };
  const n1Id = await addNoteAt(840, 165, '原料铝锭近期涨价 12%，沙特报价单尚未联动调价');
  const n2Id = await addNoteAt(500, 420, '旺季备料「常规备料周期 7 天，旺季要提前 15 天下采购单。」');
  const n3Id = await addNoteAt(500, 620, '出货前须完成出厂质检并加装防潮干燥剂');

  const baseCounts = await page.evaluate(() => ({
    files: document.querySelectorAll('[data-testid="board-item-file"]').length,
    notes: document.querySelectorAll('[data-testid="board-item-note"]').length,
    kb: document.querySelectorAll('[data-testid="board-item-knowledge"]').length,
  }));
  check(
    '打开看板并新建画布：添加文件卡 + 便签卡 + 知识卡',
    baseCounts.files === 2 && baseCounts.notes === 3 && baseCounts.kb === 1,
    JSON.stringify(baseCounts),
  );

  // Clear selection via Escape so no card is accidentally clicked
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);

  // 3. Cyan-blue 两两关联线 (edge-mode-relation drag + board-pair-analyze) -> 关联分析卡
  await page.getByTestId('edge-mode-relation').click();
  const fSaudiBox = await page.locator(`[data-item="${fSaudiId}"]`).boundingBox();
  const n1Box = await page.locator(`[data-item="${n1Id}"]`).boundingBox();
  await dragBetween(page, fSaudiBox, n1Box);
  await page.getByTestId('board-perspective-dialog').waitFor({ timeout: 5000 });
  await page.locator('.modal').getByRole('button', { name: '取消' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="board-perspective-dialog"]'));

  const cyanEdgeBeforeAnalyze = await page.locator('[data-testid="board-edge"][data-edge-kind="relation"]').count();
  const inlineAnalyzeVisible = await page.getByTestId('edge-inline-analyze').isVisible();
  check('青蓝·两两关联线：拖线生成青蓝语义连线与内联「AI 分析关联」入口', cyanEdgeBeforeAnalyze === 1 && inlineAnalyzeVisible);

  // Select the 2 cards and trigger board-pair-analyze
  await page.locator(`[data-item="${fSaudiId}"]`).click();
  await page.locator(`[data-item="${n1Id}"]`).click({ modifiers: ['Shift'] });
  await page.getByTestId('board-pair-analyze').waitFor({ timeout: 5000 });
  await page.getByTestId('board-pair-analyze').click();
  await page.getByTestId('board-perspective-dialog').waitFor();
  await page.getByTestId('perspective-opt-找商业机会').click();
  await page.getByTestId('board-perspective-custom').fill('是否会直接压缩本单毛利？');
  await page.getByTestId('board-perspective-submit').click();

  const relCardLoc = page.locator('[data-testid="board-item-note"][data-derived-kind="relation"]').first();
  await relCardLoc.waitFor({ timeout: 15000 });
  const r1Id = await relCardLoc.getAttribute('data-item');
  const relBadge = await relCardLoc.getByTestId('derived-type-badge').innerText();
  const relConclusion = await relCardLoc.getByTestId('derived-conclusion').innerText();
  const relDetailsVisible = await relCardLoc.getByTestId('derived-details').isVisible();
  const edgeLabelUpdated = await page.locator('[data-testid="board-edge"][data-edge-kind="relation"] [data-testid="edge-label-text"]').first().innerText();
  check(
    '青蓝关联分析卡：展示关系类型徽章、核心结论与依据要点',
    relBadge.includes('因果') && relConclusion.includes('侵蚀当前订单毛利') && relDetailsVisible && edgeLabelUpdated.includes('因果'),
    `${relBadge} | ${relConclusion.slice(0, 26)}`,
  );

  // Collapse / expand toggle
  await relCardLoc.getByTestId('card-toggle-collapse').click();
  await page.waitForFunction((id) => !document.querySelector(`[data-item="${id}"] [data-testid="derived-details"]`), r1Id);
  const collapsedBtnText = await relCardLoc.getByTestId('card-toggle-collapse').innerText();
  await relCardLoc.getByTestId('card-toggle-collapse').click();
  await relCardLoc.getByTestId('derived-details').waitFor();
  const expandedBtnText = await relCardLoc.getByTestId('card-toggle-collapse').innerText();
  check('关联分析卡：折叠/展开切换正常', collapsedBtnText === '展开' && expandedBtnText === '收起');

  // Lock toggle & lock protection
  await relCardLoc.getByTestId('card-toggle-lock').click();
  await page.waitForFunction((id) => document.querySelector(`[data-item="${id}"] [data-testid="card-toggle-lock"]`)?.textContent?.includes('已锁定'), r1Id);
  const reanalyzeDisabled = await relCardLoc.getByTestId('card-reanalyze').isDisabled();
  const projectId = await page.evaluate(async () => (await window.suku.call('listProjects'))[0].id);
  const lockedCall = await call('boardAnalyzeRelation', projectId, fSaudiId, n1Id, { force: false });
  await relCardLoc.getByTestId('card-toggle-lock').click();
  await page.waitForFunction((id) => document.querySelector(`[data-item="${id}"] [data-testid="card-toggle-lock"]`)?.textContent?.includes('可重算'), r1Id);
  const reanalyzeEnabledAfterUnlock = !(await relCardLoc.getByTestId('card-reanalyze').isDisabled());
  check(
    '关联分析卡：锁定开关防覆盖且解锁后恢复可重算',
    reanalyzeDisabled && lockedCall.locked === true && reanalyzeEnabledAfterUnlock,
  );

  // 4. Selecting 3+ cards -> Amber-gold 多点综合线 (board-multi-synthesis) -> 综合洞察卡 + recursive linking + focus-chain
  await page.locator(`[data-item="${fAluId}"]`).click();
  await page.locator(`[data-item="${n2Id}"]`).click({ modifiers: ['Shift'] });
  await page.locator(`[data-item="${k1Id}"]`).click({ modifiers: ['Shift'] });
  await page.getByTestId('board-multi-synthesis').waitFor({ timeout: 5000 });
  await page.getByTestId('board-multi-synthesis').click();
  await page.getByTestId('board-perspective-dialog').waitFor();
  await page.getByTestId('perspective-opt-提炼成SOP').click();
  await page.getByTestId('board-perspective-submit').click();

  await page.waitForFunction(() => document.querySelectorAll('[data-testid="board-item-note"][data-derived-kind="synthesis"]').length === 1, null, { timeout: 15000 });
  const s1Loc = page.locator('[data-testid="board-item-note"][data-derived-kind="synthesis"]').first();
  const s1Id = await s1Loc.getAttribute('data-item');
  const s1Badge = await s1Loc.getByTestId('derived-type-badge').innerText();
  const s1Conclusion = await s1Loc.getByTestId('derived-conclusion').innerText();
  const synthCurves = await page.locator('[data-testid="board-edge"][data-edge-kind="synthesis"] path.pb-edge-line').evaluateAll((els) =>
    els.map((e) => e.getAttribute('d') || ''),
  );
  check(
    '金橙·多点综合：生成综合洞察卡并绘制多条汇聚贝塞尔金橙曲线',
    s1Badge.includes('综合 3 张卡') && s1Conclusion.includes('沙特订单核心规律') && synthCurves.length === 3 && synthCurves.every((d) => /^M .+ C /.test(d)),
    `${s1Badge}, curves=${synthCurves.length}`,
  );

  // Recursive linking: select 2 derived cards (relation card r1 + synthesis card s1) -> higher-order recursive synthesis card s2
  await page.locator(`[data-item="${r1Id}"]`).click();
  await page.locator(`[data-item="${s1Id}"]`).click({ modifiers: ['Shift'] });
  await page.getByTestId('board-multi-synthesis').waitFor({ timeout: 5000 });
  await page.getByTestId('board-multi-synthesis').click();
  await page.getByTestId('board-perspective-dialog').waitFor();
  await page.getByTestId('perspective-opt-给以后自己生意复用').click();
  await page.getByTestId('board-perspective-submit').click();

  await page.waitForFunction(() => document.querySelectorAll('[data-testid="board-item-note"][data-derived-kind="synthesis"]').length === 2, null, { timeout: 15000 });
  const s2Id = await page.locator('[data-testid="board-item-note"][data-derived-kind="synthesis"]').evaluateAll(
    (els, firstId) => els.map((e) => e.getAttribute('data-item')).find((id) => id !== firstId) || '',
    s1Id,
  );
  const s2Loc = page.locator(`[data-item="${s2Id}"]`);
  const s2Conclusion = await s2Loc.getByTestId('derived-conclusion').innerText();
  const totalSynthEdges = await page.locator('[data-testid="board-edge"][data-edge-kind="synthesis"]').count();
  check(
    '递归综合连线：基于关联分析卡与综合洞察卡再生成高阶综合洞察卡',
    s2Conclusion.includes('递归高阶洞察') && totalSynthEdges === 5,
    `synthEdges=${totalSynthEdges}`,
  );

  // Edge filter pills & focus-chain mode
  await page.getByTestId('edge-filter-relation').click();
  const relOnlyCount = await page.locator('[data-testid="board-edge"]').count();
  await page.getByTestId('edge-filter-synthesis').click();
  const synOnlyCount = await page.locator('[data-testid="board-edge"]').count();
  await page.getByTestId('edge-filter-all').click();
  const allEdgeCount = await page.locator('[data-testid="board-edge"]').count();

  await page.locator(`[data-item="${s1Id}"]`).click();
  await page.getByTestId('board-focus-chain').click();
  await page.waitForTimeout(150);
  const focusState = await page.evaluate(([s1, n3]) => ({
    s1Dimmed: document.querySelector(`[data-item="${s1}"]`)?.classList.contains('dimmed'),
    n3Dimmed: document.querySelector(`[data-item="${n3}"]`)?.classList.contains('dimmed'),
  }), [s1Id, n3Id]);
  await page.getByTestId('board-focus-chain').click();
  const n3UnDimmed = await page.evaluate((n3) => !document.querySelector(`[data-item="${n3}"]`)?.classList.contains('dimmed'), n3Id);
  check(
    '连线过滤与链路聚焦：按语义类型过滤连线且聚焦模式仅虚化无关卡片',
    relOnlyCount === 1 && synOnlyCount === 5 && allEdgeCount === 6 && focusState.s1Dimmed === false && focusState.n3Dimmed === true && n3UnDimmed,
  );

  // Fit canvas cleanly and capture 3-theme screenshots of the full board semantic graph
  await closeDetailIfOpen(page);
  await page.keyboard.press('Escape');
  await page.getByTestId('board-fit').click();
  await page.waitForTimeout(250);
  await shootThreeThemes(page, 'boardai-01-看板双色语义连线与衍生卡');

  // 5. 「发现隐藏关联」 -> dashed preview suggestions appear and accepting one creates a real card
  const relCountBeforeDiscover = await page.locator('[data-testid="board-item-note"][data-derived-kind="relation"]').count();
  await page.getByTestId('board-discover-open').click();
  await page.getByTestId('board-discover-panel').waitFor({ timeout: 5000 });
  await page.getByTestId('discover-item').first().waitFor({ timeout: 15000 });
  const suggestedEdgeCount = await page.locator('[data-testid="suggested-edge"]').count();
  const discoverPanelCount = await page.getByTestId('discover-item').count();
  check(
    '发现隐藏关联：侧栏列出建议且画布同步出现虚线预览',
    suggestedEdgeCount >= 1 && discoverPanelCount >= 1,
    `panel=${discoverPanelCount}, dashed=${suggestedEdgeCount}`,
  );
  await shootThreeThemes(page, 'boardai-02-发现隐藏关联虚线预览');

  await page.locator('[data-testid="discover-item"][data-discover-kind="relation"] [data-testid="discover-accept"]').first().click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="board-item-note"][data-derived-kind="relation"]').length === n, relCountBeforeDiscover + 1, { timeout: 15000 });
  const relCountAfterDiscover = await page.locator('[data-testid="board-item-note"][data-derived-kind="relation"]').count();
  await page.getByTestId('discover-close').click();
  check('采纳隐藏关联：点击「采纳并生卡」生成真实关联分析卡', relCountAfterDiscover === relCountBeforeDiscover + 1);

  // 6. 「摘取知识整合」 -> create / merge / conflict candidates, apply, verify KB entries & card badges
  await page.getByTestId('board-harvest-open').click();
  await page.getByTestId('board-harvest-modal').waitFor({ timeout: 5000 });
  await page.getByTestId('harvest-review-list').waitFor({ timeout: 15000 });

  const harvestGroups = {
    create: await page.getByTestId('harvest-group-create').count(),
    merge: await page.getByTestId('harvest-group-merge').count(),
    conflict: await page.getByTestId('harvest-group-conflict').count(),
    conflictNote: await page.getByTestId('harvest-conflict-note').count(),
  };
  check(
    '摘取知识整合：分组展示「新建 / 合并补充 / 口径冲突」与冲突说明',
    harvestGroups.create === 1 && harvestGroups.merge === 1 && harvestGroups.conflict === 1 && harvestGroups.conflictNote === 1,
    JSON.stringify(harvestGroups),
  );

  // Choose 'replace' for conflict resolution and capture 3-theme screenshots of Harvest Modal
  await page.getByTestId('harvest-conflict-resolution').selectOption('replace');
  await page.waitForTimeout(120);
  await shootThreeThemes(page, 'boardai-03-摘取知识整合对比与冲突');

  await page.getByTestId('board-harvest-apply').click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="board-harvest-modal"]'), null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="card-kb-mark"]').length >= 1, null, { timeout: 10000 });

  const kbAfterHarvest = (await call('kbList', {})).entries;
  const createdEntry = kbAfterHarvest.find((e) => e.question.includes('质检与防潮包装'));
  const mergedEntry = kbAfterHarvest.find((e) => e.id === kbMergeTarget.id);
  const replacedEntry = kbAfterHarvest.find((e) => e.id === kbConflictTarget.id);
  const kbMarkCount = await page.getByTestId('card-kb-mark').count();
  check(
    '摘取知识整合入库：新建/合并/覆盖生效且画布卡片出现「知识」标记',
    kbAfterHarvest.length === kbTotalStart + 1 &&
      !!createdEntry &&
      mergedEntry?.answer.includes('30% 定金') &&
      mergedEntry?.answer.includes('90 天远期 LC') &&
      replacedEntry?.answer.includes('旺季铝棒备料及排产须提前 15 天下采购单') &&
      kbMarkCount >= 1,
    `kb=${kbTotalStart}->${kbAfterHarvest.length}, badges=${kbMarkCount}`,
  );

  // 7. 「升格进知识库」 on recursive synthesis card s2 -> KB editor prefills upstream file sources
  await s2Loc.getByTestId('card-promote-kb').click();
  await page.locator('.kb-editor').waitFor({ timeout: 10000 });
  const prefillQ = await page.getByTestId('kb-f-question').inputValue();
  const prefillA = await page.getByTestId('kb-f-answer').inputValue();
  const prefillSources = await page.locator('[data-testid="kb-f-source"]').evaluateAll((els) => els.map((e) => e.textContent || '').join('\n'));
  const sourceCount = await page.locator('[data-testid="kb-f-source"]').count();
  check(
    '升格进知识库：综合洞察卡打开编辑器并自动带出上游递归文件出处',
    prefillQ.includes('递归高阶洞察') &&
      prefillA.includes('上游关联分析揭示原料涨价') &&
      sourceCount >= 2 &&
      prefillSources.includes('客户档案_沙特客户A.md') &&
      prefillSources.includes('铝棒采购备忘.txt'),
    `sources=${sourceCount}`,
  );

  await page.getByTestId('kb-save').click();
  await page.waitForFunction(() => !document.querySelector('.kb-editor'), null, { timeout: 10000 });
  await s2Loc.getByTestId('card-open-promoted-kb').waitFor({ timeout: 10000 });
  await s2Loc.getByTestId('card-open-promoted-kb').click();
  await page.getByTestId('kb-peek').waitFor({ timeout: 5000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="kb-peek"]')?.textContent?.includes('递归高阶洞察'),
    null,
    { timeout: 10000 },
  );
  const peekText = await page.getByTestId('kb-peek').innerText();
  await page.locator('.modal-head .icon-btn').first().click();
  check('升格入库后：综合洞察卡变为「已入知识库」并可直接点开预览', peekText.includes('递归高阶洞察'));
} catch (e) {
  console.error('BOARDAI E2E ERROR', e);
  check('看板 AI E2E 流程无异常', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  if (app) await app.close().catch(() => undefined);
  await mock.close();
}

const failed = results.filter((r) => !r.ok);
fs.mkdirSync(path.join(appDir, 'e2e-tmp'), { recursive: true });
fs.writeFileSync(path.join(appDir, 'e2e-tmp', 'boardai-results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

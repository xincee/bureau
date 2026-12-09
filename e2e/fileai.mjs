// E2E for v0.4.3 AI file analysis + model detection + organize move & undo integration.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMockAi } from './mock-ai.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runDir = path.join(appDir, 'e2e-tmp', 'fileai');
const workDir = path.join(runDir, 'work');
const dataDir = path.join(runDir, 'data');

fs.rmSync(runDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

const pngPath = path.join(workDir, '0ea32ba8.png');
const txtPath = path.join(workDir, 'tmp_quote.txt');
fs.writeFileSync(
  pngPath,
  Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'),
);
fs.writeFileSync(txtPath, '沙特客户A 出口报价单：22寸锻造轮毂 100 件，FOB 宁波。', 'utf8');

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
};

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
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  await page.getByText(/欢迎使用(文枢|素库)/).first().waitFor({ timeout: 30000 });

  // Add managed folder directly via IPC + open Settings -> AI tab to test model detection & preset
  await page.evaluate(async (dir) => {
    await window.suku.call('addRoot', dir, 'managed', 'off');
    await window.suku.call('rescan');
  }, workDir);

  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-ai').click();
  await page.getByTestId('ai-url').fill(mock.baseUrl);
  await page.getByTestId('ai-detect-models').click();
  await page.getByTestId('ai-detected-models').waitFor({ timeout: 5000 });
  const detectedText = await page.getByTestId('ai-detected-models').innerText();
  await page.getByTestId('ai-detected-models').getByText('qwen2.5vl:7b').click();
  await page.getByTestId('ai-save').click();
  await page.locator('.ai-switch .switch').click();
  await page.getByRole('button', { name: '打开', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="ai-state"]')?.textContent?.includes('AI 已开启'));
  await page.locator('.modal-head .icon-btn').first().click();
  check('设置 AI 模型：检测本机模型并选中 qwen2.5vl:7b 保存开启', detectedText.includes('qwen2.5vl:7b'));

  // Navigate to Inbox & trigger AI analysis
  await page.getByTestId('nav-inbox').click();
  await page.getByTestId('inbox-ai-analyze').waitFor({ timeout: 5000 });
  await page.getByTestId('inbox-ai-analyze').click();
  await page.getByTestId('fileai-prep').waitFor();
  await page.getByTestId('fileai-start').click();
  await page.getByTestId('fileai-review').waitFor({ timeout: 15000 });

  const reviewText = await page.locator('[data-testid="fileai-review"]').innerText();
  const reviewInputs = await page.locator('[data-testid="fileai-review"] input').evaluateAll((els) => els.map((e) => e.value).join('\n'));
  const combinedReview = `${reviewText}\n${reviewInputs}`;
  check('AI 文件分析：多模态看图+读文本识别结果展示', combinedReview.includes('锻造轮毂展示图片') && combinedReview.includes('沙特客户报价与出口认证资料文档'));

  await page.getByTestId('fileai-apply').click();
  await page.getByTestId('fileai-applied').waitFor();
  await page.getByTestId('fileai-open-organize').click();

  await page.locator('.organize-modal').waitFor();
  await page.locator('.organize-modal').getByRole('button', { name: /生成预览/ }).click();
  await page.getByTestId('plan-summary').waitFor();
  await page.getByTestId('organize-execute').click();
  await page.locator('.modal').last().getByRole('button', { name: '确认执行' }).click();
  await page.getByTestId('organize-result').waitFor({ timeout: 10000 });

  const movedPng = path.join(workDir, '品牌素材', '轮毂展示图', '锻造轮毂产品展示图.png');
  const movedTxt = path.join(workDir, '合同单据', '客户报价', '沙特客户_出口报价单.txt');
  check('AI 联动自动整理：原文件真实移动到新位置并改名', fs.existsSync(movedPng) && fs.existsSync(movedTxt) && !fs.existsSync(pngPath) && !fs.existsSync(txtPath));

  // Verify Undo button restores original paths
  await page.locator('.organize-modal').getByRole('button', { name: /撤销这次整理/ }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="organize-result"]')?.textContent?.includes('已整批撤销'));
  check('AI 联动自动整理：一键整批撤销还原原路径与文件名', fs.existsSync(pngPath) && fs.existsSync(txtPath) && !fs.existsSync(movedPng));
} finally {
  if (app) await app.close().catch(() => undefined);
  await mock.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);

// Generate a realistic messy sample library for testing (videos via ffmpeg when available).
// Usage: node scripts/make-sample.mjs <targetDir>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const target = path.resolve(process.argv[2] || 'e2e-tmp/sample');
const lib = path.join(target, '素材总库');
const outside = path.join(target, '桌面资料');
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(lib, { recursive: true });
fs.mkdirSync(outside, { recursive: true });

const FONT = ['/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', 'C:/Windows/Fonts/msyh.ttc'].find((f) => fs.existsSync(f));
let hasFfmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfmpeg = false;
}

function setTime(p, iso) {
  const t = new Date(iso);
  fs.utimesSync(p, t, t);
}
function write(rel, content, iso = '2026-11-20T10:00:00', root = lib) {
  const p = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  setTime(p, iso);
  return p;
}
function text(label) {
  if (!FONT) return '';
  const esc = label.replace(/:/g, '\\:').replace(/'/g, '');
  const font = FONT.replace(/:/g, '\\:');
  return `,drawtext=fontfile='${font}':text='${esc}':fontsize=h/9:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=12:x=(w-text_w)/2:y=h-text_h-h/8`;
}
function video(rel, { src = 'testsrc2', size = '640x360', dur = 4, label = '', iso, codec = 'libx264', ext } = {}) {
  const p = path.join(lib, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (!hasFfmpeg) {
    fs.writeFileSync(p, `fake video ${rel}`);
  } else {
    const args = ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${src}=size=${size}:rate=25`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', String(dur), '-vf', `format=yuv420p${text(label)}`, '-c:v', codec, '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '64k', '-shortest'];
    if (codec === 'libx265') args.push('-tag:v', 'hvc1', '-x265-params', 'log-level=error');
    if (ext === 'mov') args.push('-f', 'mov');
    else args.push('-movflags', '+faststart', '-f', 'mp4');
    args.push(p);
    execFileSync('ffmpeg', args, { stdio: 'inherit' });
  }
  setTime(p, iso ?? '2026-11-28T10:00:00');
}
function image(rel, { src = 'smptebars', size = '800x600', label = '', iso } = {}) {
  const p = path.join(lib, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (!hasFfmpeg) {
    // 1x1 PNG
    fs.writeFileSync(p, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  } else {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${src}${src.includes('=') ? ':' : '='}size=${size}`, '-frames:v', '1', '-vf', `format=rgb24${text(label)}`, p], { stdio: 'inherit' });
  }
  setTime(p, iso ?? '2026-11-15T10:00:00');
}
const PDF = (title) => `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%${title}\n%%EOF\n`;
const OFFICE = (title) => Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.from(` placeholder office document: ${title} `.repeat(4))]);

// Factory footage with camera names
video('RY26-0832/装车/DJI_0042.MP4', { src: 'testsrc2', label: '装车 DJI_0042', iso: '2026-11-28T09:12:00' });
video('RY26-0832/装车/DJI_0043.MP4', { src: 'smptehdbars', label: '装车 DJI_0043', iso: '2026-11-28T09:20:00' });
video('RY26-0832/锻造车间/DJI_0050.MP4', { src: 'mandelbrot', label: '锻造 火花', iso: '2026-11-27T15:00:00' });
video('客户-沙特ABC/装车/VID_20261126_101500.mp4', { src: 'rgbtestsrc', label: '沙特 40尺柜', iso: '2026-11-26T10:15:00' });
video('机加工/GX010123.MP4', { src: 'testsrc', label: '机加工 GX010123', iso: '2026-11-25T11:00:00' });
video('质检/C0012.MP4', { src: 'cellauto', size: '640x360', label: '质检', iso: '2026-11-24T16:00:00' });
video('相机导入/DJI_0077.MOV', { src: 'testsrc2', label: 'HEVC 无法预览', iso: '2026-11-23T08:00:00', codec: 'libx265', ext: 'mov' });

// Social media finished assets
video('成品/TikTok/旋压特写_9x16.mp4', { src: 'testsrc2', size: '360x640', label: 'TikTok 旋压', iso: '2026-12-01T12:00:00' });
video('成品/YouTube/工厂宣传片_16x9.mp4', { src: 'smptebars', label: 'YouTube 宣传片', iso: '2026-11-30T12:00:00' });
image('成品/海报/中东展会海报.jpg', { src: 'testsrc2', size: '900x1200', label: '中东展会海报', iso: '2026-11-29T12:00:00' });
image('成品/Instagram/轮播图_01.png', { src: 'rgbtestsrc', size: '1080x1080', label: 'Instagram 轮播 1', iso: '2026-11-22T12:00:00' });

// Brand assets
image('品牌/Rayone_logo_白色_透明底.png', { src: 'color=c=0x1d4ed8', size: '600x300', label: 'RAYONE logo', iso: '2026-10-10T12:00:00' });
write('品牌/Rayone_logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" rx="16" fill="#0e9f6e"/><text x="160" y="76" font-size="44" text-anchor="middle" fill="#fff" font-family="Arial">RAYONE</text></svg>', '2026-10-10T12:00:00');
image('品牌/证书/ISO9001证书.jpg', { src: 'smptebars', size: '800x1100', label: 'ISO9001 证书', iso: '2026-09-01T12:00:00' });

// Contracts with revisions
write('合同.pdf', PDF('合同 v1'), '2026-11-21T09:00:00');
write('合同(1).pdf', PDF('合同 v2'), '2026-11-26T09:00:00');
write('合同/销售合同_某某贸易.docx', OFFICE('销售合同'), '2026-11-18T09:00:00');
write('合同/销售合同_某某贸易_修改版.docx', OFFICE('销售合同 修改'), '2026-11-19T09:00:00');
write('单据/PI-RY26-0832.pdf', PDF('PI'), '2026-11-17T09:00:00');

// Work files with "final" chaos
write('报价方案.xlsx', OFFICE('报价方案 v1'), '2026-11-20T09:00:00');
write('报价方案最终版.xlsx', OFFICE('报价方案 v2'), '2026-11-25T09:00:00');
write('报价方案最终版2.xlsx', OFFICE('报价方案 v3'), '2026-12-01T09:00:00');
write('中东展会/参展计划.pptx', OFFICE('参展计划'), '2026-11-10T09:00:00');
write('杂项/说明.txt', '这是说明文件', '2026-11-05T09:00:00');
write('杂项/机加工参数.csv', 'a,b\n1,2\n', '2026-11-06T09:00:00');

// Editing project folders (must stay untouched)
write('剪辑/中东展会宣传片/展会宣传片.prproj', 'premiere project', '2026-11-30T12:00:00');
video('剪辑/中东展会宣传片/素材/DJI_0100.MP4', { src: 'testsrc', label: '工程素材', iso: '2026-11-30T12:00:00', dur: 2 });
write('剪辑/剪映草稿/draft_content.json', '{}', '2026-11-30T12:00:00');
write('剪辑/剪映草稿/clip_01.mp4', 'jianying clip placeholder', '2026-11-30T12:00:00');

// Duplicate content
write('杂项/报价方案(备份).xlsx', OFFICE('报价方案 v1'), '2026-11-20T09:00:00');

// System / temp files that must be ignored
write('Thumbs.db', 'x');
write('desktop.ini', 'x');
write('~$旧报价单.xlsx', 'stale office lock file (ignored by the index)');
write('下载中.mp4.crdownload', 'x');

// Outside the managed folder
write('别动我.mp4', 'outside', '2026-11-01T10:00:00', outside);
write('桌面截图.png', 'png?', '2026-11-01T10:00:00', outside);

console.log(JSON.stringify({ lib, outside, ffmpeg: hasFfmpeg }));

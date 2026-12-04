// Builds OCR / PDF fixtures inside the running Electron app (Chromium renders Chinese text with the system CJK font):
// a PDF with a real text layer, a PNG with Chinese text, and an image-only ("scanned") PDF.
export async function makeContentFixtures(app) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const html = (body) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:40px;font-family:"Noto Sans CJK SC","Noto Serif CJK SC",sans-serif;color:#000;background:#fff}h1{font-size:46px}p{font-size:34px;line-height:1.6}</style></head><body>${body}</body></html>`)}`;
    const win = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { offscreen: true } });
    await win.loadURL(html('<h1>销售合同</h1><p>买方：沙特ABC公司</p><p>规格：18寸锻造轮毂，FOB宁波</p><p>合同编号 RY26-0832</p>'));
    const textPdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    await win.loadURL(html('<h1>质检报告</h1><p>锻造轮毂 批次 2026-11</p><p>检验结论：合格</p>'));
    await new Promise((r) => setTimeout(r, 400));
    const png = (await win.webContents.capturePage()).toPNG();
    await win.loadURL(html('<h1>营业执照</h1><p>统一社会信用代码 91330200</p><p>名称：宁波素库轮毂有限公司</p>'));
    await new Promise((r) => setTimeout(r, 400));
    const scanPng = (await win.webContents.capturePage()).toPNG();
    await win.loadURL(`data:text/html,${encodeURIComponent(`<html><body style="margin:0"><img style="width:100%" src="data:image/png;base64,${scanPng.toString('base64')}"></body></html>`)}`);
    const scanPdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    win.destroy();
    return { textPdf: textPdf.toString('base64'), png: png.toString('base64'), scanPdf: scanPdf.toString('base64') };
  });
}

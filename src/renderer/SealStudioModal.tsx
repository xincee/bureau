import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, today, type AdminItem, type AdminLog, type FileRow, type StampPlacement } from './api';
import { loadPdfjs } from './QuickLook';
import { compositeImageWithStamps, renderWatermarkPng } from './sealCutout';
import { attempt, Icon, Modal, toast } from './ui';

interface UiStamp extends StampPlacement {
  uid: string;
  sealItemId: number;
  sealName: string;
  sealImage: string;
}

const PT_TO_MM = 25.4 / 72;
const STAMP_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp']);
const LAST_AUDIT_KEY = 'bureau:seal-last-audit:v1';

function cleanAsciiDate(raw: string | undefined): string {
  return String(raw ?? '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 24);
}

function loadLastSealAudit(): { person: string; department: string; approver: string } {
  try {
    const raw = window.localStorage.getItem(LAST_AUDIT_KEY);
    if (!raw) return { person: '', department: '', approver: '' };
    const parsed = JSON.parse(raw);
    return {
      person: typeof parsed?.person === 'string' ? parsed.person : '',
      department: typeof parsed?.department === 'string' ? parsed.department : '',
      approver: typeof parsed?.approver === 'string' ? parsed.approver : '',
    };
  } catch {
    return { person: '', department: '', approver: '' };
  }
}

function saveLastSealAudit(audit: { person: string; department: string; approver: string }): void {
  try {
    window.localStorage.setItem(LAST_AUDIT_KEY, JSON.stringify(audit));
  } catch {
    // Ignore localStorage failures (disabled or quota exceeded).
  }
}

export function SealStudioModal({
  initialFile,
  initialSealId,
  onClose,
  onDone,
}: {
  initialFile?: FileRow | null;
  initialSealId?: number | null;
  onClose: () => void;
  onDone: (res: { file: FileRow; log: AdminLog; outPath: string }) => void | Promise<void>;
}) {
  const [seals, setSeals] = useState<AdminItem[]>([]);
  const [selectedSealId, setSelectedSealId] = useState<number>(initialSealId ?? 0);
  const [file, setFile] = useState<FileRow | null>(initialFile ?? null);
  const [fileQ, setFileQ] = useState('');
  const [fileHits, setFileHits] = useState<FileRow[]>([]);

  // Document stage state
  const [pageCount, setPageCount] = useState(1);
  const [pageIdx, setPageIdx] = useState(0); // 0-based
  const [pageWidthMm, setPageWidthMm] = useState(210);
  const [pageSizeText, setPageSizeText] = useState('A4 参考宽 210 mm');
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState('');
  const pdfDocRef = useRef<any>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);

  // Interactive placements
  const [stamps, setStamps] = useState<UiStamp[]>([]);
  const [activeUid, setActiveUid] = useState<string | null>(null);
  const [widthMm, setWidthMm] = useState(42);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [opacity, setOpacity] = useState(0.92);
  const [dateEnabled, setDateEnabled] = useState(false);
  const [dateValue, setDateValue] = useState(() => today());
  const [crossPage, setCrossPage] = useState(false);
  const [crossPageY, setCrossPageY] = useState(0.5);
  const [watermarkOn, setWatermarkOn] = useState(false);
  const [watermarkCustom, setWatermarkCustom] = useState('');

  // Audit form
  const [initialAudit] = useState(loadLastSealAudit);
  const [person, setPerson] = useState(initialAudit.person);
  const [department, setDepartment] = useState(initialAudit.department);
  const [counterparty, setCounterparty] = useState('');
  const [purpose, setPurpose] = useState('');
  const [approver, setApprover] = useState(initialAudit.approver);
  const [sealPin, setSealPin] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const dragRef = useRef<{ uid: string; offsetX: number; offsetY: number } | null>(null);

  useEffect(() => {
    void api.adminListItems({ category: '证件印章' }).then((all) => {
      const usable = all.filter((x) => x.status !== 'retired');
      setSeals(usable);
      const preferred =
        usable.find((x) => x.id === initialSealId && x.sealImage) ??
        usable.find((x) => x.sealImage) ??
        usable[0];
      if (preferred) {
        setSelectedSealId(preferred.id);
        setWidthMm(preferred.sealMm || 42);
      }
    });
  }, [initialSealId]);

  // Search files when modal opened without a preselected file (or user wants to switch file).
  useEffect(() => {
    if (file) return;
    let alive = true;
    const t = setTimeout(() => {
      void api.query({ q: fileQ, limit: 25 }).then((rows) => {
        if (alive) setFileHits(rows.filter((r) => STAMP_EXTS.has(r.ext.toLowerCase())));
      });
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [file, fileQ]);

  const selectedSeal = useMemo(() => seals.find((s) => s.id === selectedSealId) ?? null, [seals, selectedSealId]);
  const isPdf = !!file && file.ext.toLowerCase() === 'pdf';
  const activeStamp = useMemo(() => stamps.find((s) => s.uid === activeUid) ?? null, [stamps, activeUid]);

  // Sync seal default diameter when changing seal (for newly added stamps).
  const onPickSeal = (id: number) => {
    setSelectedSealId(id);
    const s = seals.find((x) => x.id === id);
    if (s) setWidthMm(s.sealMm || 42);
  };

  // Load PDF document when file changes.
  useEffect(() => {
    setDocError('');
    setPageCount(1);
    setPageIdx(0);
    setCrossPage(false);
    setStamps([]);
    setActiveUid(null);
    if (pdfDocRef.current) {
      void pdfDocRef.current.destroy().catch(() => undefined);
      pdfDocRef.current = null;
    }
    if (!file || file.ext.toLowerCase() !== 'pdf') {
      setPageWidthMm(210);
      setPageSizeText('图片按 A4 宽 210 mm 比例缩放');
      return;
    }
    let cancelled = false;
    let loadingTask: any = null;
    setDocLoading(true);
    (async () => {
      try {
        const lib = await loadPdfjs();
        const data = new Uint8Array(await (await fetch(mediaUrl(file.id))).arrayBuffer());
        if (cancelled) return;
        loadingTask = lib.getDocument({
          data,
          isEvalSupported: false,
          cMapUrl: 'suku://app/vendor/pdfjs/cmaps/',
          cMapPacked: true,
          standardFontDataUrl: 'suku://app/vendor/pdfjs/standard_fonts/',
          wasmUrl: 'suku://app/vendor/pdfjs/wasm/',
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          void doc.destroy().catch(() => undefined);
          return;
        }
        pdfDocRef.current = doc;
        setPageCount(doc.numPages);
        setPageIdx(0);
      } catch (e: any) {
        if (!cancelled) setDocError(`无法渲染 PDF：${e?.message ?? e}`);
      } finally {
        if (!cancelled) setDocLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      void loadingTask?.destroy().catch(() => undefined);
    };
  }, [file?.id]);

  // Render active PDF page onto canvas.
  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!isPdf || !doc || !canvas) return;
    let cancelled = false;
    let renderTask: any = null;
    (async () => {
      try {
        const page = await doc.getPage(pageIdx + 1);
        if (cancelled) return;
        const vp1 = page.getViewport({ scale: 1 });
        const wMm = Math.round(vp1.width * PT_TO_MM);
        const hMm = Math.round(vp1.height * PT_TO_MM);
        setPageWidthMm(wMm || 210);
        setPageSizeText(`第 ${pageIdx + 1}/${doc.numPages} 页 · ${wMm} × ${hMm} mm`);

        const targetDisplayWidth = 560;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const scale = (targetDisplayWidth / vp1.width) * dpr;
        const vp = page.getViewport({ scale });
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        canvas.style.width = `${Math.round(vp.width / dpr)}px`;
        canvas.style.height = `${Math.round(vp.height / dpr)}px`;
        renderTask = page.render({ canvasContext: canvas.getContext('2d')!, canvas, viewport: vp });
        await renderTask.promise;
      } catch (e: any) {
        if (!cancelled && !/cancelled/i.test(String(e?.message ?? e))) {
          setDocError(`渲染第 ${pageIdx + 1} 页失败：${e?.message ?? e}`);
        }
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel?.();
    };
  }, [isPdf, pageIdx, pageCount, docLoading]);

  // Drag handler for placed seals.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      const paper = paperRef.current;
      if (!drag || !paper) return;
      const rect = paper.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(0.04, Math.min(0.96, (e.clientX - drag.offsetX - rect.left) / rect.width));
      const ny = Math.max(0.04, Math.min(0.96, (e.clientY - drag.offsetY - rect.top) / rect.height));
      setStamps((prev) => prev.map((s) => (s.uid === drag.uid ? { ...s, xRatio: nx, yRatio: ny } : s)));
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const pageStamps = useMemo(() => stamps.filter((s) => s.pageIndex === pageIdx), [stamps, pageIdx]);

  const pickExternalFile = async () => {
    const picked = await attempt(() => api.adminPickStampFile());
    if (picked) setFile(picked);
  };

  const addStampAt = (xRatio: number, yRatio: number, targetPageIdx?: number) => {
    if (!selectedSeal?.sealImage) {
      toast('请先在印章配置中上传透明底图', 'error');
      return;
    }
    const pIdx = Math.max(0, Math.min(pageCount - 1, targetPageIdx ?? pageIdx));
    if (pIdx !== pageIdx) setPageIdx(pIdx);
    const uid = `st-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const activeDate = dateEnabled ? (dateValue.trim() || today()) : undefined;
    const next: UiStamp = {
      uid,
      sealItemId: selectedSeal.id,
      sealName: selectedSeal.name,
      sealImage: selectedSeal.sealImage,
      pageIndex: pIdx,
      xRatio,
      yRatio,
      widthMm,
      rotationDeg,
      opacity,
      ...(activeDate !== undefined ? { dateStamp: activeDate } : {}),
    };
    setStamps((prev) => [...prev, next]);
    setActiveUid(uid);
  };

  const onPaperClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!file || !paperRef.current) return;
    if (!selectedSeal?.sealImage) {
      toast('当前选择的印章还没有底图，请先去「公章与用印」卡片上传 PNG 透明图或白底抠图', 'error');
      return;
    }
    const rect = paperRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xRatio = Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width));
    const yRatio = Math.max(0.04, Math.min(0.96, (e.clientY - rect.top) / rect.height));
    if (activeStamp && activeStamp.pageIndex === pageIdx) {
      setStamps((prev) => prev.map((s) => (s.uid === activeStamp.uid ? { ...s, xRatio, yRatio } : s)));
    } else {
      addStampAt(xRatio, yRatio);
    }
  };

  const updateActiveOrGlobal = (patch: Partial<Pick<UiStamp, 'widthMm' | 'rotationDeg' | 'opacity'>>) => {
    if (patch.widthMm !== undefined) setWidthMm(patch.widthMm);
    if (patch.rotationDeg !== undefined) setRotationDeg(patch.rotationDeg);
    if (patch.opacity !== undefined) setOpacity(patch.opacity);
    if (activeUid) {
      setStamps((prev) => prev.map((s) => (s.uid === activeUid ? { ...s, ...patch } : s)));
    }
  };

  const isDateOn = activeStamp ? activeStamp.dateStamp !== undefined : dateEnabled;
  const shownDate = activeStamp && activeStamp.dateStamp !== undefined ? activeStamp.dateStamp : dateValue;

  const onToggleDate = (checked: boolean) => {
    setDateEnabled(checked);
    const nextDate = checked ? (dateValue.trim() || today()) : undefined;
    if (checked && !dateValue.trim()) setDateValue(today());
    if (activeUid) {
      setStamps((prev) => prev.map((s) => (s.uid === activeUid ? { ...s, dateStamp: nextDate } : s)));
    }
  };

  const onChangeDate = (val: string) => {
    setDateValue(val);
    if (activeUid && activeStamp?.dateStamp !== undefined) {
      setStamps((prev) => prev.map((s) => (s.uid === activeUid ? { ...s, dateStamp: val } : s)));
    }
  };

  const removeStamp = (uid: string) => {
    setStamps((prev) => prev.filter((s) => s.uid !== uid));
    if (activeUid === uid) setActiveUid(null);
  };

  const effectiveWatermark = watermarkOn
    ? (watermarkCustom.trim() || `仅供${counterparty.trim() || '指定对象'}办理${purpose.trim() || '业务'}使用 · ${today()} · 复印无效`)
    : '';

  const submit = async () => {
    if (!file) return toast('请先选择要盖章的 PDF 或图片文件', 'error');
    if (!selectedSeal) return toast('请先选择一个公章', 'error');
    if (!selectedSeal.sealImage) return toast('该印章尚未上传电子印章透明底图，请先到卡片编辑上传或抠图', 'error');
    if (!stamps.length && !(isPdf && crossPage && pageCount >= 2)) {
      return toast('请在左侧文档页面上点击放置至少一枚印章（或开启多页骑缝章）', 'error');
    }
    setSubmitting(true);
    try {
      const placements: (StampPlacement & { sealItemId?: number })[] = stamps.map(({ sealItemId: sid, pageIndex, xRatio, yRatio, widthMm: w, rotationDeg: rot, opacity: op, dateStamp: ds }) => {
        const cleanDate = cleanAsciiDate(ds);
        return {
          sealItemId: sid,
          pageIndex,
          xRatio,
          yRatio,
          widthMm: w,
          rotationDeg: rot,
          opacity: op,
          ...(cleanDate ? { dateStamp: cleanDate } : {}),
        };
      });
      const wmPng = effectiveWatermark ? renderWatermarkPng(effectiveWatermark) : undefined;
      let stampedImageBase64: string | undefined;
      if (!isPdf) {
        const imgPlacements = stamps.map((st, idx) => ({ ...placements[idx], sealImage: st.sealImage }));
        stampedImageBase64 = await compositeImageWithStamps(mediaUrl(file.id), selectedSeal.sealImage, imgPlacements, pageWidthMm, wmPng);
      }
      const res = await attempt(
        () =>
          api.adminApplySeal({
            sealItemId: selectedSeal.id,
            sourceFileId: file.id,
            person,
            department,
            counterparty,
            purpose,
            approver,
            sealPin: selectedSeal.hasSealPin ? sealPin : undefined,
            note,
            placements,
            crossPage: isPdf && crossPage && pageCount >= 2 ? { enabled: true, widthMm, yRatio: crossPageY, opacity } : undefined,
            stampedImageBase64,
            watermarkPngBase64: wmPng,
            watermarkText: effectiveWatermark || undefined,
          }),
        '已完成盖章、归档副本并记入用印台账',
      );
      if (res) {
        saveLastSealAudit({
          person: person.trim(),
          department: department.trim(),
          approver: approver.trim(),
        });
        await onDone(res);
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={<><Icon name="review" /> 软件内视觉盖章工作台</>}
      onClose={onClose}
      width={1060}
      className="v5-seal-studio-modal"
      footer={
        <>
          <span className="muted small">不覆盖原文件 · 自动归入版本组「已盖章」并写入用印流水</span>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={submitting}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={submitting || !file || !selectedSeal?.sealImage} data-testid="seal-studio-submit">
            {submitting ? '正在盖章归档…' : '确认盖章并归档'}
          </button>
        </>
      }
    >
      <div className="v5-seal-studio" data-testid="seal-studio">
        {/* Left: File & Interactive Stamp Placement Canvas */}
        <div className="v5-seal-left">
          {!file ? (
            <div className="v5-seal-picker">
              <div className="row between center gap">
                <h4 style={{ margin: 0 }}>第一步：选择要盖章的 PDF 或图片文件</h4>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={pickExternalFile}
                  data-testid="seal-pick-external"
                >
                  <Icon name="folderPlus" size={14} /> 从电脑选文件并盖章
                </button>
              </div>
              <input
                className="input"
                value={fileQ}
                onChange={(e) => setFileQ(e.target.value)}
                placeholder="输入文件名关键词搜索文枢中的 PDF / 图片…"
                autoFocus
                data-testid="seal-studio-file-search"
              />
              <div className="v5-seal-file-list">
                {fileHits.length === 0 ? (
                  <div className="muted small">暂无匹配的 PDF 或图片文件，可先将合同/报价单/图片收录进文枢。</div>
                ) : (
                  fileHits.map((f) => (
                    <div key={f.id} className="v5-seal-file-opt" onClick={() => setFile(f)} data-testid="seal-studio-file-opt">
                      <span className="pill mono">.{f.ext}</span>
                      <b className="grow">{f.name}</b>
                      <span className="muted small">{f.category || '未分类'}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="v5-seal-doc-bar">
                <div className="row gap center grow" style={{ minWidth: 0 }}>
                  <span className="pill mono">.{file.ext}</span>
                  <b className="truncate" title={file.name}>{file.name}</b>
                  <span className="muted small">{pageSizeText}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={pickExternalFile}
                  disabled={submitting}
                  data-testid="seal-pick-external"
                >
                  <Icon name="folderPlus" size={12} /> 从电脑选文件并盖章
                </button>
                {!initialFile && (
                  <button type="button" className="btn btn-xs" onClick={() => setFile(null)}>重选文件</button>
                )}
              </div>

              {isPdf && (
                <div className="v5-seal-page-bar">
                  <button type="button" className="btn btn-xs" disabled={pageIdx <= 0} onClick={() => setPageIdx((i) => Math.max(0, i - 1))} data-testid="seal-page-prev">
                    上一页
                  </button>
                  <span className="mono small" data-testid="seal-page-indicator">第 {pageIdx + 1} / {pageCount} 页</span>
                  <button type="button" className="btn btn-xs" disabled={pageIdx >= pageCount - 1} onClick={() => setPageIdx((i) => Math.min(pageCount - 1, i + 1))} data-testid="seal-page-next">
                    下一页
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.75, 0.78)} data-testid="seal-add-stamp">
                    <Icon name="plus" size={12} /> 在当前页放一枚印章
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.76, 0.80)} data-testid="seal-preset-br">
                    右下角落款
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.50, 0.50)} data-testid="seal-preset-center">
                    居中
                  </button>
                  {pageCount >= 2 && (
                    <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.76, 0.80, pageCount - 1)} data-testid="seal-preset-last">
                      末页右下角
                    </button>
                  )}
                  <span className="spacer" />
                  <span className="muted small">当前页 {pageStamps.length} 枚 · 点击页面定位或拖拽微调</span>
                </div>
              )}

              {!isPdf && (
                <div className="v5-seal-page-bar">
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.76, 0.78)} data-testid="seal-add-stamp">
                    <Icon name="plus" size={12} /> 加一枚印章
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.76, 0.80)} data-testid="seal-preset-br">
                    右下角落款
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => addStampAt(0.50, 0.50)} data-testid="seal-preset-center">
                    居中
                  </button>
                  <span className="spacer" />
                  <span className="muted small">点击图片放置或拖拽移动</span>
                </div>
              )}

              <div className="v5-seal-stage">
                {docError ? (
                  <div className="notice warn">{docError}</div>
                ) : (
                  <div
                    ref={paperRef}
                    className="v5-seal-paper"
                    onClick={onPaperClick}
                    data-testid="seal-studio-paper"
                  >
                    {isPdf ? (
                      <canvas ref={canvasRef} className="v5-seal-pdf-canvas" />
                    ) : (
                      <img src={mediaUrl(file.id)} alt={file.name} className="v5-seal-img-preview" draggable={false} />
                    )}

                    {/* Placed interactive stamps on the active page */}
                    {pageStamps.map((st) => {
                      const pctW = Math.max(4, Math.min(75, (st.widthMm / Math.max(80, pageWidthMm)) * 100));
                      const isSel = st.uid === activeUid;
                      return (
                        <div
                          key={st.uid}
                          className={`v5-seal-draggable ${isSel ? 'is-sel' : ''}`}
                          style={{
                            left: `${st.xRatio * 100}%`,
                            top: `${st.yRatio * 100}%`,
                            width: `${pctW}%`,
                            opacity: st.opacity ?? 0.92,
                            transform: `translate(-50%, -50%) rotate(${st.rotationDeg ?? 0}deg)`,
                          }}
                          data-testid="seal-placed-stamp"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveUid(st.uid);
                          }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            setActiveUid(st.uid);
                            const paper = paperRef.current;
                            if (!paper) return;
                            const rect = paper.getBoundingClientRect();
                            const curX = rect.left + st.xRatio * rect.width;
                            const curY = rect.top + st.yRatio * rect.height;
                            dragRef.current = { uid: st.uid, offsetX: e.clientX - curX, offsetY: e.clientY - curY };
                          }}
                        >
                          {st.sealImage && <img src={st.sealImage} alt={st.sealName || 'seal'} draggable={false} />}
                          {cleanAsciiDate(st.dateStamp) && (
                            <div className="v5-seal-date-overlay" data-testid="seal-date-overlay">
                              {cleanAsciiDate(st.dateStamp)}
                            </div>
                          )}
                          <button
                            type="button"
                            className="v5-seal-del"
                            title="移除这枚印章"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeStamp(st.uid);
                            }}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}

                    {effectiveWatermark && (
                      <div className="v5-seal-wm-preview" data-testid="seal-watermark-preview">
                        <span>{effectiveWatermark}</span>
                        <span>{effectiveWatermark}</span>
                        <span>{effectiveWatermark}</span>
                      </div>
                    )}

                    {/* Right-edge visual guide when multi-page 骑缝章 is enabled */}
                    {isPdf && crossPage && pageCount >= 2 && selectedSeal?.sealImage && (
                      <div
                        className="v5-seal-crosspage-guide"
                        style={{
                          top: `${crossPageY * 100}%`,
                          width: `${Math.max(1.5, ((widthMm / Math.max(80, pageWidthMm)) * 100) / pageCount)}%`,
                          aspectRatio: `${1 / pageCount}`,
                        }}
                        title={`骑缝章第 ${pageIdx + 1}/${pageCount} 切片预览`}
                      >
                        <img
                          src={selectedSeal.sealImage}
                          alt="cross-page"
                          style={{
                            width: `${pageCount * 100}%`,
                            maxWidth: 'none',
                            transform: `translateX(-${(pageIdx / pageCount) * 100}%)`,
                            opacity,
                          }}
                          draggable={false}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Right: Seal Config & Mandatory Audit Trail Form */}
        <div className="v5-seal-right">
          <div className="notice">
            <b>视觉电子章提示：</b>保留 PDF 原文字与排版并导出「-已盖章」新副本，不覆盖原文件；<b>不含第三方 CA 司法数字签名</b>，大额正式合同请盖实体章或走专业电子签。
          </div>

          <label className="form-row">
            <span>选择公章 / 印章 *</span>
            <select
              className="input"
              value={selectedSealId || ''}
              onChange={(e) => onPickSeal(Number(e.target.value))}
              data-testid="seal-studio-seal"
            >
              {!seals.length && <option value="">暂未登记「证件印章」条目</option>}
              {seals.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}{s.sealImage ? '' : '（未传印章图）'}{s.hasSealPin ? ' 🔒' : ''}
                </option>
              ))}
            </select>
          </label>

          {selectedSeal && !selectedSeal.sealImage && (
            <div className="notice warn">该印章还没上传 PNG 透明底图，请先到「行政台账 → 公章与用印 → 编辑」上传或用白底红章抠图。</div>
          )}

          <div className="v5-seal-controls">
            <div className="row between center small">
              <span>印章大小：<b className="mono">{activeStamp ? activeStamp.widthMm : widthMm} mm</b></span>
              <span>旋转：<b className="mono">{activeStamp ? (activeStamp.rotationDeg ?? 0) : rotationDeg}°</b></span>
              <span>浓淡：<b className="mono">{Math.round((activeStamp ? (activeStamp.opacity ?? 0.92) : opacity) * 100)}%</b></span>
            </div>
            <label className="form-row small">
              <span>印章尺寸 (15–80 mm)</span>
              <input
                type="range"
                min={15}
                max={80}
                step={1}
                value={activeStamp ? activeStamp.widthMm : widthMm}
                onChange={(e) => updateActiveOrGlobal({ widthMm: Number(e.target.value) })}
              />
            </label>
            <div className="row gap">
              <label className="form-row grow small">
                <span>旋转微调 (-30°~30°)</span>
                <input
                  type="range"
                  min={-30}
                  max={30}
                  step={1}
                  value={activeStamp ? (activeStamp.rotationDeg ?? 0) : rotationDeg}
                  onChange={(e) => updateActiveOrGlobal({ rotationDeg: Number(e.target.value) })}
                />
              </label>
              <label className="form-row grow small">
                <span>印泥透明度</span>
                <input
                  type="range"
                  min={50}
                  max={100}
                  step={5}
                  value={Math.round((activeStamp ? (activeStamp.opacity ?? 0.92) : opacity) * 100)}
                  onChange={(e) => updateActiveOrGlobal({ opacity: Number(e.target.value) / 100 })}
                />
              </label>
            </div>
            <div className="v5-seal-date-box">
              <label className="checkbox small">
                <input
                  type="checkbox"
                  checked={isDateOn}
                  onChange={(e) => onToggleDate(e.target.checked)}
                  data-testid="seal-date-toggle"
                />
                印章下方加盖日期
              </label>
              <input
                type="date"
                className="input input-sm"
                value={shownDate}
                onChange={(e) => onChangeDate(e.target.value)}
                data-testid="seal-date-input"
              />
            </div>
            {isPdf && (
              <div className="v5-seal-cross-box">
                <label className="checkbox small">
                  <input
                    type="checkbox"
                    disabled={pageCount < 2}
                    checked={crossPage && pageCount >= 2}
                    onChange={(e) => setCrossPage(e.target.checked)}
                    data-testid="seal-studio-crosspage"
                  />
                  加盖右侧骑缝章{pageCount < 2 ? '（需至少 2 页 PDF）' : `（自动均分切盖全 ${pageCount} 页）`}
                </label>
                {crossPage && pageCount >= 2 && (
                  <label className="form-row small" style={{ marginTop: 4 }}>
                    <span>骑缝章上下位置 ({Math.round(crossPageY * 100)}%)</span>
                    <input
                      type="range"
                      min={15}
                      max={85}
                      step={5}
                      value={Math.round(crossPageY * 100)}
                      onChange={(e) => setCrossPageY(Number(e.target.value) / 100)}
                    />
                  </label>
                )}
              </div>
            )}

            <div className="v5-seal-cross-box">
              <label className="checkbox small">
                <input
                  type="checkbox"
                  checked={watermarkOn}
                  onChange={(e) => setWatermarkOn(e.target.checked)}
                  data-testid="seal-watermark-toggle"
                />
                证照防盗用斜向水印（支持中文）
              </label>
              {watermarkOn && (
                <input
                  className="input input-sm"
                  style={{ marginTop: 4 }}
                  value={watermarkCustom}
                  onChange={(e) => setWatermarkCustom(e.target.value)}
                  placeholder={`仅供${counterparty.trim() || '指定对象'}办理${purpose.trim() || '业务'}使用 · ${today()} · 复印无效`}
                  data-testid="seal-watermark-text"
                />
              )}
            </div>
          </div>

          <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '6px 0' }} />

          <div className="row gap">
            <label className="form-row grow"><span>申请人 *</span>
              <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="经办同事姓名" data-testid="seal-studio-person" />
            </label>
            <label className="form-row grow"><span>部门</span>
              <input className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="业务部 / 采购组" />
            </label>
          </div>
          <label className="form-row"><span>对方单位 / 客户</span>
            <input className="input" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="如 沙特 KS Rock Trade LLC" data-testid="seal-studio-counterparty" />
          </label>
          <div className="row gap">
            <label className="form-row grow"><span>用印事由 *</span>
              <input className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="如 PI 形式发票签章确认" data-testid="seal-studio-purpose" />
            </label>
            <label className="form-row"><span>批准人</span>
              <input className="input" value={approver} onChange={(e) => setApprover(e.target.value)} placeholder="审批领导" style={{ width: 120 }} data-testid="seal-studio-approver" />
            </label>
          </div>
          {selectedSeal?.hasSealPin && (
            <label className="form-row"><span>用印口令 *（该章已启用口令保护）</span>
              <input className="input" type="password" value={sealPin} onChange={(e) => setSealPin(e.target.value)} placeholder="输入用印口令" data-testid="seal-studio-pin" />
            </label>
          )}
          <label className="form-row"><span>备注</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="审批单号、特殊说明…" />
          </label>
        </div>
      </div>
    </Modal>
  );
}

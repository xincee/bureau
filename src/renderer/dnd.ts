import type React from 'react';
import { api } from './api';

/** In-app drag of library files (to a project canvas or a project in the sidebar). */
export const DRAG_MIME = 'application/x-suku-ids';

export function setDragIds(e: React.DragEvent, ids: number[]) {
  e.dataTransfer.setData(DRAG_MIME, JSON.stringify(ids));
  e.dataTransfer.setData('text/plain', ids.map((i) => `#${i}`).join(' '));
  e.dataTransfer.effectAllowed = 'copyLink';
}

/** v0.5: in-app drag of knowledge entries (to a project canvas or a project in the sidebar). */
export const DRAG_KB_MIME = 'application/x-suku-kb';

export function setDragKb(e: React.DragEvent, ids: number[]) {
  e.dataTransfer.setData(DRAG_KB_MIME, JSON.stringify(ids));
  e.dataTransfer.effectAllowed = 'copyLink';
}

export function kbIdsFromDrop(e: React.DragEvent | DragEvent): number[] {
  const raw = e.dataTransfer?.getData(DRAG_KB_MIME);
  if (!raw) return [];
  try {
    return (JSON.parse(raw) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

export function canDrop(e: React.DragEvent | DragEvent): boolean {
  const t = e.dataTransfer?.types ?? [];
  return [...t].includes(DRAG_MIME) || [...t].includes(DRAG_KB_MIME) || [...t].includes('Files');
}

/**
 * Library file ids carried by a drop: our own drag, or files dragged from Explorer / from a card (the native drag
 * gives real paths) — only files already in the library count; nothing is imported or copied.
 */
export async function idsFromDrop(e: React.DragEvent | DragEvent): Promise<{ ids: number[]; missing: string[] }> {
  const dt = e.dataTransfer;
  if (!dt) return { ids: [], missing: [] };
  const raw = dt.getData(DRAG_MIME);
  if (raw) {
    try {
      const ids = (JSON.parse(raw) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      return { ids, missing: [] };
    } catch {
      return { ids: [], missing: [] };
    }
  }
  const paths = [...dt.files].map((f) => window.suku.pathForFile(f)).filter(Boolean);
  if (!paths.length) return { ids: [], missing: [] };
  return api.fileIdsByPaths(paths);
}

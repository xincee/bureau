import path from 'node:path';

const SEP = '[\\s_\\-.·]*';
// Suffix markers that indicate "another revision of the same file". Stripped repeatedly from the end.
const TRAILING: RegExp[] = [
  new RegExp(`${SEP}(?:-\\s*)?(?:副本|copy|拷贝)(?:\\s*\\(\\d+\\)|\\s*\\d+)?$`, 'i'),
  new RegExp(`${SEP}(?:真的|真·|真正的?)?(?:最最?终版?|终版|最后版?|定稿|final)(?:版)?\\d*$`, 'i'),
  new RegExp(`${SEP}(?:修改版?|改版|新版|更新版?|修订版?)\\d*$`, 'i'),
  new RegExp(`(?:^|[\\s_\\-.·\\d])(?:改|新)\\d*$`, 'i'),
  new RegExp(`${SEP}[vV](?:er)?\\.?\\d+(?:\\.\\d+)*$`),
  new RegExp(`${SEP}第?\\d+版$`),
  new RegExp(`\\s*[(（]\\d+[)）]$`),
  new RegExp(`${SEP}(?:19|20)\\d{2}[-.年]?(?:0?[1-9]|1[0-2])[-.月]?(?:0?[1-9]|[12]\\d|3[01])日?$`),
  new RegExp(`${SEP}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])$`),
];
// Dates anywhere in the name (as separate tokens).
const DATE_ANY = /(^|[\s_\-.])(?:19|20)\d{2}[-.年]?(?:0[1-9]|1[0-2])[-.月]?(?:0[1-9]|[12]\d|3[01])日?(?=$|[\s_\-.])/g;

/** Base name with revision markers (最终版, v2, (1), 副本, dates …) removed; used to group versions. */
export function normalizeBaseName(fileName: string): string {
  return cleanBaseName(fileName).replace(/[\s_\-.·]+/g, '_').toLowerCase();
}

/** Like normalizeBaseName but keeps case and separators ("报价方案最终版2.xlsx" → "报价方案"). */
export function cleanBaseName(fileName: string): string {
  let s = fileName.replace(/\.[^.]+$/, '').trim();
  s = s.replace(DATE_ANY, '$1');
  for (let guard = 0; guard < 12; guard++) {
    const before = s;
    for (const re of TRAILING) s = s.replace(re, '');
    s = s.replace(/[\s_\-.·]+$/, '');
    if (s === before) break;
  }
  s = s.replace(/^[\s_\-.·]+/, '').replace(/([\s_\-.·])[\s_\-.·]+/g, '$1');
  return s;
}

/** Explicit version hint in a name, for ordering ties (v3 → 3, (2) → 2, 最终版2 → 2). */
export function versionHint(fileName: string): number {
  const s = fileName.replace(/\.[^.]+$/, '');
  let m = /[vV](\d+)(?!.*[vV]\d)/.exec(s);
  if (m) return Number(m[1]);
  m = /[(（](\d+)[)）]\s*$/.exec(s);
  if (m) return Number(m[1]) + 1;
  m = /(?:最终版|终版|定稿|final)(\d+)$/i.exec(s);
  if (m) return Number(m[1]) + 1;
  if (/(最终|终版|定稿|final)/i.test(s)) return 1;
  return 0;
}

export interface VersionCandidate {
  id: number;
  path: string;
  name: string;
  ext: string;
  mtime: number;
  category: string | null;
}

export interface VersionProposal {
  key: string;
  name: string;
  /** Oldest first; the last one becomes the current version. */
  fileIds: number[];
}

/**
 * Propose version groups: files with the same normalised base name and extension that are
 * in the same folder or the same (confirmed) category.
 */
export function proposeVersionGroups(
  files: VersionCandidate[],
  opts: { excludeIds?: Set<number>; dismissed?: Set<string> } = {},
): VersionProposal[] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let p = parent.get(x) ?? x;
    while (p !== (parent.get(p) ?? p)) p = parent.get(p) ?? p;
    parent.set(x, p);
    return p;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const byKey = new Map<string, number>();
  const norm = new Map<number, string>();
  for (const f of files) {
    if (opts.excludeIds?.has(f.id)) continue;
    const base = normalizeBaseName(f.name);
    if (base.length < 2) continue;
    norm.set(f.id, base);
    parent.set(f.id, f.id);
    const ext = f.ext.toLowerCase();
    const k1 = `d|${path.dirname(f.path).toLowerCase()}|${base}|${ext}`;
    const k2 = f.category ? `c|${f.category}|${base}|${ext}` : null;
    for (const k of [k1, k2]) {
      if (!k) continue;
      const other = byKey.get(k);
      if (other !== undefined) union(f.id, other);
      else byKey.set(k, f.id);
    }
  }
  const groups = new Map<number, VersionCandidate[]>();
  for (const f of files) {
    if (!norm.has(f.id)) continue;
    const r = find(f.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(f);
  }
  const out: VersionProposal[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort((a, b) => a.mtime - b.mtime || versionHint(a.name) - versionHint(b.name) || a.name.localeCompare(b.name));
    const ids = members.map((m) => m.id);
    const key = [...ids].sort((a, b) => a - b).join(',');
    if (opts.dismissed?.has(key)) continue;
    out.push({ key, name: cleanBaseName(members[members.length - 1].name) || norm.get(members[0].id)!, fileIds: ids });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

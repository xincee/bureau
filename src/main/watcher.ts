import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { isExcludedDir, isExcludedFile } from '../core/kinds';

/** Network shares and removable drives do not deliver reliable change events: poll them. */
export function needsPolling(p: string): boolean {
  if (process.platform === 'win32') {
    if (p.startsWith('\\\\')) return true; // UNC network share
    const sys = (process.env.SystemDrive || 'C:').toUpperCase();
    return !p.toUpperCase().startsWith(sys);
  }
  return /^\/(media|mnt|run\/media|Volumes)\//.test(p);
}

export class RootWatcher {
  private watcher: FSWatcher | null = null;
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  paused = false;

  constructor(
    public rootPath: string,
    private onChanges: (paths: string[]) => void,
  ) {}

  start() {
    const polling = needsPolling(this.rootPath) || process.env.SUKU_FORCE_POLLING === '1';
    this.watcher = watch(this.rootPath, {
      ignoreInitial: true,
      persistent: true,
      usePolling: polling,
      interval: polling ? 5000 : 100,
      binaryInterval: polling ? 10000 : 300,
      awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 500 },
      ignored: (p: string, stats?: { isFile(): boolean; isDirectory(): boolean }) => {
        const base = path.basename(p);
        if (p === this.rootPath) return false;
        if (stats?.isDirectory()) return isExcludedDir(base);
        if (stats?.isFile()) return isExcludedFile(base);
        return false;
      },
    });
    const push = (p: string) => {
      this.pending.add(p);
      this.schedule();
    };
    this.watcher.on('add', push).on('change', push).on('unlink', push).on('addDir', push).on('unlinkDir', push);
    this.watcher.on('error', () => undefined);
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 1500);
  }

  flush() {
    this.timer = null;
    if (this.paused) {
      this.schedule();
      return;
    }
    const list = [...this.pending];
    this.pending.clear();
    if (list.length) this.onChanges(list);
  }

  /** Drop pending events (used after organizing, which rescans anyway). */
  discard() {
    this.pending.clear();
  }

  async stop() {
    if (this.timer) clearTimeout(this.timer);
    await this.watcher?.close();
    this.watcher = null;
  }
}

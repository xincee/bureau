import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('suku', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('suku:call', method, ...args),
  on: (cb: (evt: unknown) => void) => {
    const fn = (_e: unknown, evt: unknown) => cb(evt);
    ipcRenderer.on('suku:event', fn);
    return () => ipcRenderer.removeListener('suku:event', fn);
  },
  startDrag: (ids: number[]) => ipcRenderer.send('suku:drag', ids),
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  platform: process.platform,
});

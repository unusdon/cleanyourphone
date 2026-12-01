/**
 * The bridge between the window and the main process.
 *
 * Hand-authored CommonJS, because Electron requires a CommonJS preload when the
 * renderer is sandboxed, and we want it sandboxed. Nothing here does any work:
 * it forwards typed calls and nothing else. The window gets no access to Node,
 * the filesystem, or the device.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const IPC = {
  connect: 'cyp:connect',
  loadPlan: 'cyp:load-plan',
  run: 'cyp:run',
  undo: 'cyp:undo',
  listRestorePoints: 'cyp:list-restore-points',
  reportProblem: 'cyp:report-problem',
  appVersion: 'cyp:app-version',
  progress: 'cyp:progress',
};

contextBridge.exposeInMainWorld('cleanYourPhone', {
  connect: () => ipcRenderer.invoke(IPC.connect),
  loadPlan: (serial, includeUnknown) => ipcRenderer.invoke(IPC.loadPlan, serial, includeUnknown),
  run: (request) => ipcRenderer.invoke(IPC.run, request),
  undo: (request) => ipcRenderer.invoke(IPC.undo, request),
  listRestorePoints: () => ipcRenderer.invoke(IPC.listRestorePoints),
  reportProblem: (runId) => ipcRenderer.invoke(IPC.reportProblem, runId),
  appVersion: () => ipcRenderer.invoke(IPC.appVersion),
  onProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on(IPC.progress, handler);
    return () => ipcRenderer.removeListener(IPC.progress, handler);
  },
});

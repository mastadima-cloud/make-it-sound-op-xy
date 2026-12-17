const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("opxyDesktop", {
  platform: process.platform,
  startWasapiBridge: () => ipcRenderer.invoke("opxy:start-wasapi"),
  stopWasapiBridge: () => ipcRenderer.invoke("opxy:stop-wasapi"),
});

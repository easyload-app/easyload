'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(`el:${channel}`, ...args);

contextBridge.exposeInMainWorld('easyload', {
  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  analyze: call('analyze'),
  details: call('details'),
  download: call('download'),
  job: call('job'),
  retryEngine: call('engine:retry'),
  state: call('state'),
  readClipboard: call('clipboard:read'),
  pick: call('pick'),
  reveal: call('reveal'),
  showLog: call('log:show'),
});

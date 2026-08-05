/**
 * preload.js - contextBridge 暴露受限的 API 给渲染层。
 *
 * 渲染层通过 window.api.request / window.api.serverStatus / SSE 订阅
 * 与服务器通信，不直接发 HTTP。
 */

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("api", {
  /**
   * 发起 HTTP 请求（经主进程代理）。
   * @returns {Promise<{status:number, data:any}>}
   */
  request: (method, urlPath, body) =>
    ipcRenderer.invoke("api:request", method, urlPath, body),

  serverStatus: () => ipcRenderer.invoke("api:serverStatus"),

  /** 重启服务器（停掉旧进程 + 重新拉起 + 轮询健康检查）。 */
  restartServer: () => ipcRenderer.invoke("api:restartServer"),

  /** 解析拖入文件的绝对路径（Electron 32+ 替代已移除的 File.path）。 */
  getPathForFile: (file) => webUtils.getPathForFile(file),

  /**
   * 订阅某执行的日志 SSE 流。
   * @param {string} execId
   * @param {string=} stage 可选环节 id；传入则流式追踪该环节日志而非合并日志
   * @returns {Promise<{seq:number, channel:string}>}
   * 渲染层用 ipcRenderer.on(channel, cb) 接收事件，
   * 用 api.unsubscribeLogs(seq) 停止。
   */
  subscribeLogs: (execId, stage, offset) => ipcRenderer.invoke("api:subscribeLogs", execId, stage, offset),
  unsubscribeLogs: (seq) => ipcRenderer.invoke("api:unsubscribeLogs", seq),

  /** 暴露 ipcRenderer.on 供渲染层监听 SSE channel */
  on: (channel, cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});

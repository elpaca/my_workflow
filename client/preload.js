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

  /** 在 Finder 中显示文件夹（macOS）。 */
  openInFinder: (absPath) => ipcRenderer.invoke("shell:openInFinder", absPath),
  /** 用 VS Code 打开文件夹（未安装则回退 Finder）。 */
  openInVSCode: (absPath) => ipcRenderer.invoke("shell:openInVSCode", absPath),

  /** 暴露 ipcRenderer.on 供渲染层监听 SSE channel */
  on: (channel, cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },

  /** Bilibili 集成（主进程调 SDK + 持久化 cookie / 收藏）。 */
  bili: {
    getStatus: () => ipcRenderer.invoke("bili:getStatus"),
    importChromeCookie: () => ipcRenderer.invoke("bili:importChromeCookie"),
    setCookie: (cookieObj) => ipcRenderer.invoke("bili:setCookie", cookieObj),
    clearCookie: () => ipcRenderer.invoke("bili:clearCookie"),
    addFavorite: (user) => ipcRenderer.invoke("bili:addFavorite", user),
    removeFavorite: (mid) => ipcRenderer.invoke("bili:removeFavorite", mid),
    searchUsers: (keyword) => ipcRenderer.invoke("bili:searchUsers", keyword),
    getUserInfo: (uid) => ipcRenderer.invoke("bili:getUserInfo", uid),
    getUserVideos: (uid, params) => ipcRenderer.invoke("bili:getUserVideos", uid, params),
    checkSubtitles: (bvids) => ipcRenderer.invoke("bili:checkSubtitles", bvids),
    downloadSubtitle: (item) => ipcRenderer.invoke("bili:downloadSubtitle", item),
    downloadSubtitles: (items) => ipcRenderer.invoke("bili:downloadSubtitles", items),
    getFollowings: (uid, params) => ipcRenderer.invoke("bili:getFollowings", uid, params),
  },
});

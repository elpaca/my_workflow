import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Vite 构建 Electron renderer。
// - 生产：build -> dist/renderer/index.html，由 main.js 用 loadFile 加载（file:// 友好，base: './'）
// - 开发：vite dev server @ :5173，main.js 用 loadURL 加载（含 HMR）
export default defineConfig({
  plugins: [react()],
  // 相对路径，确保 file:// 加载时资源路径正确
  base: "./",
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    target: "es2022",
    // Electron 渲染层无需考虑旧浏览器，但保留合理 sourcemap
    sourcemap: true,
    rollupOptions: {
      input: resolve(__dirname, "index.html"),
    },
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});

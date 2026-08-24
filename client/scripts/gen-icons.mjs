#!/usr/bin/env node
/**
 * gen-icons.mjs - 生成应用图标与托盘图标（纯 Node 实现，无第三方依赖）。
 *
 * 输出（client/build/）：
 *   icon.png               1024x1024 应用图标（electron-builder 自动转换为 icns）
 *   trayTemplate.png        16x16  托盘模板图（macOS template image，仅 alpha 生效）
 *   trayTemplate@2x.png     32x32  Retina 托盘模板图
 *
 * 图形主题：工作流 -- 三个节点之字形连线（圆角方块底 + 渐变）。
 * 渲染方式：SDF（有向距离场）+ smoothstep 抗锯齿，逐像素覆盖合成。
 */

import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "build");

// ---------------------------------------------------------------------------
// PNG 编码（RGBA 8bit）
// ---------------------------------------------------------------------------

const crc32 =
  typeof zlib.crc32 === "function"
    ? (buf) => zlib.crc32(buf) >>> 0
    : (() => {
        // 兼容无 zlib.crc32 的旧 Node：纯 JS CRC32（PNG 规范多项式）
        const table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
          let c = n;
          for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
          table[n] = c >>> 0;
        }
        return (buf) => {
          let c = 0xffffffff;
          for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
          return (c ^ 0xffffffff) >>> 0;
        };
      })();

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function writePng(file, size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  const stride = size * 4;
  // 每行前置 filter byte 0 (None)
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const png = Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  fs.writeFileSync(file, png);
  console.log(`  ${path.relative(process.cwd(), file)}  (${size}x${size}, ${(png.length / 1024).toFixed(1)} KB)`);
}

// ---------------------------------------------------------------------------
// SDF 光栅化
// ---------------------------------------------------------------------------

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smoothstep = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0 || 1e-9));
  return t * t * (3 - 2 * t);
};

const sdCircle = (u, v, cx, cy, r) => Math.hypot(u - cx, v - cy) - r;

const sdCapsule = (u, v, ax, ay, bx, by, r) => {
  const pax = u - ax, pay = v - ay, bax = bx - ax, bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};

function sdRoundRect(u, v, cx, cy, hw, hh, r) {
  const dx = Math.abs(u - cx) - (hw - r);
  const dy = Math.abs(v - cy) - (hh - r);
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - r;
}

/**
 * 逐像素渲染图层（按顺序 source-over 覆盖合成）。
 * layer: { cov(u,v): 归一化 SDF（内负外正）, color(u,v): [r,g,b] 0..255 }
 */
function render(size, layers) {
  const rgba = Buffer.alloc(size * size * 4);
  const feather = 1.2 / size; // 约 1.2px 宽的抗锯齿过渡带
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      let r = 0, g = 0, b = 0, a = 0;
      for (const { cov, color } of layers) {
        const c = smoothstep(feather, -feather, cov(u, v));
        if (c <= 0) continue;
        const [cr, cg, cb] = color(u, v);
        r = cr * c + r * (1 - c);
        g = cg * c + g * (1 - c);
        b = cb * c + b * (1 - c);
        a = c + a * (1 - c);
      }
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(r);
      rgba[i + 1] = Math.round(g);
      rgba[i + 2] = Math.round(b);
      rgba[i + 3] = Math.round(a * 255);
    }
  }
  return rgba;
}

// ---------------------------------------------------------------------------
// 图形定义
// ---------------------------------------------------------------------------

/** 工作流图形：节点依次连线（capsule）+ 节点圆。 */
const flowGlyph = (nodes, capsuleR, nodeR) => (u, v) => {
  let d = Infinity;
  for (let i = 0; i < nodes.length - 1; i++) {
    const [ax, ay] = nodes[i];
    const [bx, by] = nodes[i + 1];
    d = Math.min(d, sdCapsule(u, v, ax, ay, bx, by, capsuleR));
  }
  for (const [cx, cy] of nodes) d = Math.min(d, sdCircle(u, v, cx, cy, nodeR));
  return d;
};

const lerp = (a, b, t) => a + (b - a) * t;

/** 应用图标：圆角方块 + 对角渐变（indigo -> violet）+ 白色工作流图形。 */
function appIconLayers() {
  const nodes = [
    [0.345, 0.355],
    [0.655, 0.5],
    [0.345, 0.645],
  ];
  return [
    {
      cov: (u, v) => sdRoundRect(u, v, 0.5, 0.5, 0.402, 0.402, 0.183),
      color: (u, v) => {
        const t = clamp01((u + v) / 2);
        return [lerp(79, 124, t), lerp(70, 58, t), lerp(229, 237, t)];
      },
    },
    {
      cov: flowGlyph(nodes, 0.017, 0.066),
      color: () => [255, 255, 255],
    },
  ];
}

/** 托盘图标（template image：macOS 只取 alpha，颜色填黑）。 */
function trayIconLayers() {
  // 小圆点 + 细连线：16px 下圆点直径约 3px、连线约 1.5px，避免挤成一团
  const nodes = [
    [0.27, 0.32],
    [0.73, 0.5],
    [0.27, 0.68],
  ];
  return [
    {
      cov: flowGlyph(nodes, 0.048, 0.105),
      color: () => [0, 0, 0],
    },
  ];
}

// ---------------------------------------------------------------------------

fs.mkdirSync(OUT_DIR, { recursive: true });
console.log("生成图标 ->", OUT_DIR);
writePng(path.join(OUT_DIR, "icon.png"), 1024, render(1024, appIconLayers()));
writePng(path.join(OUT_DIR, "trayTemplate.png"), 16, render(16, trayIconLayers()));
writePng(path.join(OUT_DIR, "trayTemplate@2x.png"), 32, render(32, trayIconLayers()));

/**
 * useScrollRestoration.ts - 路由级滚动位置记忆。
 *
 * 顶层滚动容器 `.content`（App.tsx 的 <main>）在路由切换时常驻不卸载，仅内部
 * 内容变化。从长列表点进详情页时，详情内容高度不同导致 `.content` 的 scrollTop
 * 被浏览器钳制丢失；返回列表时内容恢复但位置已回 0。本 hook 按 location.pathname
 * 记忆/恢复 `.content` 的 scrollTop，使「列表 -> 详情 -> 返回」能回到原滚动位置。
 *
 * 数据前提：列表用 React Query 缓存，返回时表格从缓存同步渲染，恢复时 scrollHeight
 * 已就绪，scrollTop 不会被钳制。首次进入无缓存的页面恢复为 0（无副作用）。
 *
 * 实现要点：
 *   - scroll 事件实时记录「当前 pathname」的位置 -> 离开页面前最后一刻的位置已存，
 *     避免 pathname 变化后 DOM 已切换、scrollTop 已被钳制时才存（那样存到的是错值）。
 *   - 程序设置 scrollTop 不触发 scroll 事件，故恢复不会污染记忆。
 *   - pathname 变化的 useLayoutEffect 在 commit 后同步执行，缓存数据已渲染、
 *     scrollHeight 已就绪，恢复立即生效且无闪烁。
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { useLocation } from "react-router-dom";

/** 模块级：每个 pathname 记一个 scrollTop。app 生命周期内有效。 */
const scrollPositions = new Map<string, number>();

export function useScrollRestoration(scrollRef: RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  // scroll 回调读 ref，避免闭包捕获旧 pathname。
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // 滚动时实时记录当前 pathname 的位置。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      scrollPositions.set(pathnameRef.current, el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  // pathname 变化时恢复该页的记忆位置（无记忆则置顶）。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = scrollPositions.get(pathname) ?? 0;
  }, [pathname, scrollRef]);
}

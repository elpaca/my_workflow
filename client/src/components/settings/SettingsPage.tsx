/**
 * SettingsPage.tsx - 设置页面（独立板块，独立于工作流 / Bilibili）。
 *
 * 两块：
 *   1. 环节并发上限：各类型 stage 的全局最大并发数（写回 config.json，
 *      即时重建信号量生效，无需重启服务器）。
 *   2. Bilibili 登录：cookie 凭据管理（从 Chrome 导入 / 手动填 / 清除），
 *      从 Bilibili 主页迁入此处。
 */
import { useSettings } from "@/api/hooks";
import { QueryState } from "@/components/common/QueryState";
import { BiliLoginSection } from "@/components/settings/BiliLoginSection";
import { ConcurrencySection } from "@/components/settings/ConcurrencySection";

export function SettingsPage() {
  const settingsQ = useSettings();

  return (
    <>
      <h1>设置</h1>

      <QueryState
        isLoading={settingsQ.isLoading}
        error={settingsQ.error}
        data={settingsQ.data}
      >
        {(data) => <ConcurrencySection initial={data.concurrency.by_type} />}
      </QueryState>

      <BiliLoginSection />
    </>
  );
}

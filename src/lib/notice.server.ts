// 定时任务的飞书提醒统一入口（0102.897，负责人 2027-01-02：每天只发一条）。
// 各任务不再自己发群，改成记一行 daily_notices；新加坡 08:00 由 /api/public/hooks/daily-digest-cron 合成一张卡片发出。
// 写表失败（例如 migration 20270102220000 还没跑）→ 退回原来的做法当场发，不丢消息。
// 没有当场发的例外（负责人 2027-01-02 选「全部等 8 点」）。新增定时任务的提醒一律用 notice()，不要再直接 POST FEISHU_BOT_WEBHOOK。
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminDb } from "@/lib/creator-orders.server";
import type { Detail, Level, Link } from "@/lib/daily-digest";

export type NoticeInput = {
  /** pg_cron 的 jobname，与 daily-digest.ts 的 TASKS 对应；日报据此避免同一任务重复列 */
  job: string;
  /** fail = ❌ 任务失败；warn = ❗ 任务正常但要人处理；ok = ✅ 结果 */
  level: Level;
  title: string;
  lines?: string[];
  links?: Link[];
  /** 整张表，原样放在日报最后 */
  detail?: Detail;
};

export async function postBot(payload: Record<string, unknown>): Promise<void> {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) throw new Error("服务端未配置 FEISHU_BOT_WEBHOOK");
  const r = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
  });
  const j = (await r.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
  const code = j.code ?? j.StatusCode ?? (r.ok ? 0 : r.status);
  if (code !== 0) throw new Error(`飞书机器人发送失败 code=${code}: ${j.msg ?? ""}`);
}

export async function notice(n: NoticeInput, db: SupabaseClient = adminDb()): Promise<"saved" | "sent" | "lost"> {
  try {
    const { error } = await db.from("daily_notices").insert({
      job: n.job, level: n.level, title: n.title.slice(0, 300), lines: (n.lines ?? []).slice(0, 80).map((x) => x.slice(0, 400)), links: n.links ?? [], detail: n.detail ?? null,
    });
    if (!error) return "saved";
    console.error("[notice] 写 daily_notices 失败，改为当场发", error.message);
  } catch (e) {
    console.error("[notice] 写 daily_notices 出错，改为当场发", (e as Error).message);
  }
  try {
    await postBot({
      msg_type: "post",
      content: { post: { zh_cn: { title: n.title, content: [
        ...(n.lines ?? []).map((text) => [{ tag: "text", text }]),
        ...(n.links?.length ? [n.links.map((l) => ({ tag: "a", text: `${l.text}　`, href: l.url }))] : []),
      ] } } },
    });
    return "sent";
  } catch (e) {
    console.error("[notice] 飞书也发送失败", (e as Error).message);
    return "lost";
  }
}

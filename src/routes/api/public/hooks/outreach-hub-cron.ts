// 达人建联第 3–5 步定时入口（负责人 2026-12-23）：
// - 默认：转调 Edge Function outreach-hub {action:"sync_step"} 一步（pg_cron outreach-hub-sync，新加坡 08:00–08:58 每 2 分钟）
// - {mode:"remind"}：重点达人跟进提醒（outreach-hub-remind，08:59）→ 取名单 → 记进次日飞书日报（src/lib/notice.server.ts）→ 记成功后才标「已提醒」
//   {mode:"remind", dry_run:true} 只返回内容，不记不标
// 只读 TikTok；不建计划、不给达人发消息。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { notice } from "@/lib/notice.server";
import { MAX_LINES } from "@/lib/daily-digest";
import { remindLine, type RemindItem } from "@/lib/key-creator-card";

const PAGE_URL = "https://ads-auth.lovable.app/outreach-plans";
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/outreach-hub-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const t0 = Date.now();
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const headers = {
          "Content-Type": "application/json",
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          "x-cron-key": request.headers.get("x-cron-key") ?? "",
        };
        const hub = async <T>(body: unknown): Promise<T> => {
          const r = await fetch(`${supabaseUrl}/functions/v1/outreach-hub`, { method: "POST", headers, body: JSON.stringify(body) });
          const j = (await r.json().catch(() => ({}))) as T & { error?: string };
          if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
          return j;
        };
        const body = (await request.json().catch(() => ({}))) as { mode?: string; dry_run?: boolean };
        const done = (x: Record<string, unknown>, status = 200) => jsonRes({ elapsed_ms: Date.now() - t0, ok: status === 200, ...x }, status);
        try {
          if (body.mode !== "remind") return done(await hub<Record<string, unknown>>({ action: "sync_step" }));
          const { off, items } = await hub<{ off?: boolean; items: RemindItem[] }>({ action: "remind_list" });
          if (off || !items.length) return done({ off: !!off, sent: 0 });
          const send = [...items].sort((a, b) => b.gmv - a.gmv).slice(0, MAX_LINES); // 没写进去的不标「已提醒」，次日接着发
          if (body.dry_run) return done({ dry_run: true, lines: send.map((x) => remindLine(x)) });
          if ((await notice({
            job: "outreach-hub-remind", level: "warn", title: `重点达人该跟进：${items.length} 位${items.length > send.length ? `（先列 ${send.length} 位，其余明天继续）` : ""}`,
            lines: send.map((x) => remindLine(x)), links: [{ text: "重点达人", url: PAGE_URL }],
          })) === "lost") throw new Error("提醒没记成功");
          await hub({ action: "remind_mark", items: send.map(({ shop_id, h, owner_bd }) => ({ shop_id, h, owner_bd })) });
          return done({ sent: send.length, total: items.length });
        } catch (e) {
          return done({ error: (e as Error).message }, 500);
        }
      },
    },
  },
});

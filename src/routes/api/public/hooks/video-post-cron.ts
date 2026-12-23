// 视频发布定时（1223.741）：新加坡 06:00–08:55 每 5 分钟 + 23:00 / 23:05 / 23:10，见 supabase/migrations/20261223110000。
// 失败 / 待核对 / 错过 / 预审未过 / 令牌失效 → 发飞书群（FEISHU_BOT_WEBHOOK）；都正常不发。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { runTick } from "@/lib/video-post.server";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/video-post-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const t0 = Date.now();
        if (!(await isCronCaller(request))) return json({ error: "未授权" }, 401);
        try {
          const { alerts, ...r } = await runTick(adminDb());
          let notice: string | undefined;
          const hook = process.env.FEISHU_BOT_WEBHOOK;
          if (alerts.length && hook) {
            try {
              const res = await fetch(hook, {
                method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
                body: JSON.stringify({ msg_type: "text", content: { text: `视频发布 ${alerts.length} 条需处理\n${alerts.slice(0, 20).join("\n")}` } }),
              });
              const j = (await res.json().catch(() => ({}))) as { code?: number; msg?: string };
              if (!res.ok || (j.code ?? 0) !== 0) notice = `飞书发送失败：${j.msg ?? res.status}`;
            } catch (e) { notice = `飞书发送失败：${(e as Error).message}`; }
          }
          return json({ ok: r.errors.length === 0 && !notice, elapsed_ms: Date.now() - t0, ...r, alerts: alerts.length, notice });
        } catch (e) {
          console.error("[video-post-cron]", (e as Error).message);
          return json({ ok: false, elapsed_ms: Date.now() - t0, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

// pg_cron `shopee-daily`（新加坡 04:42、04:52）：逐店刷新令牌 + 店铺信息 + 最近 4 天广告费；当天做完的店跳过。
// 04:52 那次收尾：还有失败，或授权 / Partner Key 快到期 → 记进每日飞书日报
import { createFileRoute } from "@tanstack/react-router";
import { adminDb } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { notice } from "@/lib/notice.server";
import { daily } from "@/lib/shopee.server";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const notify = async (level: "fail" | "warn", title: string, lines: string[]) => { await notice({ job: "shopee-daily", level, title, lines }); };

export const Route = createFileRoute("/api/public/hooks/shopee-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const start = Date.now();
        try {
          const r = await daily(adminDb(), notify, new Date().getUTCMinutes() >= 50);
          return jsonRes({ elapsed_ms: Date.now() - start, ok: true, ...r });
        } catch (e) {
          await notify("fail", `Shopee 每日同步失败：${(e as Error).message}`, []);
          return jsonRes({ elapsed_ms: Date.now() - start, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

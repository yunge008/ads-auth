// pg_cron `shopee-daily`（新加坡 04:42、04:52）：逐店刷新令牌 + 店铺信息 + 最近 4 天广告费；当天做完的店跳过。
// 04:52 那次收尾：还有失败，或授权 / Partner Key 快到期 → 发飞书一次
import { createFileRoute } from "@tanstack/react-router";
import { adminDb } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { daily } from "@/lib/shopee.server";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
async function notify(text: string) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) { console.error("[shopee-cron] 未配置 FEISHU_BOT_WEBHOOK：", text); return; }
  await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ msg_type: "text", content: { text } }) }).catch((e) => console.error("[shopee-cron] 飞书发送失败", (e as Error).message));
}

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
          await notify(`⚠️ Shopee 每日同步失败：${(e as Error).message}`);
          return jsonRes({ elapsed_ms: Date.now() - start, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

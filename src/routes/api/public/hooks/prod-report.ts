// 店铺「商品表现」：读一个站点一段日期的每日结果。money = 带金额（毛利率 TAB），仅管理员
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { loadProd } from "@/lib/prod-report.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const isDay = (v: unknown): v is string => typeof v === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(v);

export const Route = createFileRoute("/api/public/hooks/prod-report")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as { site?: string; from?: string; to?: string; money?: boolean };
          const db = adminDb(), money = b.money === true;
          const err = await checkCoPasscode(db, request, money ? "" : "prod-report", "商品表现");
          if (err) return jsonRes({ error: err }, 401);
          if (typeof b.site !== "string" || !isDay(b.from) || !isDay(b.to)) return jsonRes({ error: "缺站点或日期" }, 400);
          return jsonRes(await loadProd(db, b.site, b.from, b.to, money));
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});

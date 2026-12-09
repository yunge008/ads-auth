// GMV MAX 接口取数 每日定时（pg_cron `gmv-api-daily`：新加坡 03:15–05:58，每小时 :15–:28、:45–:58 每分钟；带 x-cron-key）。
// 逻辑见 src/lib/gmv-api-daily.server.ts；进度表 gmv_api_daily。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb } from "@/lib/creator-orders.server";
import { runDaily } from "@/lib/gmv-api-daily.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/gmv-api-daily-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const started = Date.now();
        try {
          const r = await runDaily(adminDb());
          return jsonRes({ ok: true, elapsed_ms: Date.now() - started, ...r });
        } catch (e) {
          return jsonRes({ ok: false, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

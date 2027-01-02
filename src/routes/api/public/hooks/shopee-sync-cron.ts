// pg_cron `shopee-sync`（新加坡 04:44–04:58 每 2 分钟，每日增量）、`shopee-backfill`（10:00–17:59 每分钟，补历史，补完自己注销）
import { createFileRoute } from "@tanstack/react-router";
import { adminDb } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { step } from "@/lib/shopee-sync.server";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/shopee-sync-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const start = Date.now();
        try {
          const r = await step(adminDb());
          return jsonRes({ elapsed_ms: Date.now() - start, ok: !r.err, ...r });
        } catch (e) {
          return jsonRes({ elapsed_ms: Date.now() - start, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

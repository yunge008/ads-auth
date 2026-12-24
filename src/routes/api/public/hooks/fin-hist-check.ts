// 财务历史月份与飞书核对（pg_cron，带 x-cron-key）；只读飞书，结论写 fin_hist_facts。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb } from "@/lib/creator-orders.server";
import { runHistCheck } from "@/lib/fin-hist.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/fin-hist-check")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const t0 = Date.now();
        try {
          const r = await runHistCheck(adminDb());
          return jsonRes({ ok: true, elapsed_ms: Date.now() - t0, ...r });
        } catch (e) {
          return jsonRes({ ok: false, elapsed_ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) }, 500);
        }
      },
    },
  },
});

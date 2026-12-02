// 设置 → 定时任务：pg_cron 任务列表 + 最近一次运行（只读，仅管理员）。数据来自库函数 cron_overview()（migration 20261203100000）。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/cron-overview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const db = adminDb();
        // tab 传 "" = 仅管理员
        const authErr = await checkCoPasscode(db, request, "", "设置");
        if (authErr) return jsonRes({ error: authErr }, 401);
        const { data, error } = await db.rpc("cron_overview");
        if (error)
          return jsonRes(
            {
              error: /cron_overview|schema cache|does not exist/i.test(error.message)
                ? "库函数 cron_overview 未创建（需执行 migration 20261203100000）"
                : error.message,
            },
            400,
          );
        return jsonRes({ jobs: data ?? [] });
      },
    },
  },
});

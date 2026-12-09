// GMV MAX监控规则 定时（pg_cron `gmv-max-monitor`：每小时 :17/:47 开一轮，:22/:27/:52/:57 续跑；带 x-cron-key）。
// 每次 ≤25 秒，游标存 gmm_settings（run_slot / run_cursor / run_tries）。逻辑见 src/lib/gmv-max-monitor.server.ts。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb } from "@/lib/creator-orders.server";
import { currentSlot, loadSettings, runSteps } from "@/lib/gmv-max-monitor.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/gmv-max-monitor-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const started = Date.now();
        const db = adminDb();
        try {
          const st = await loadSettings(db);
          const slot = currentSlot();
          let cursor = st.run_cursor;
          let tries = st.run_tries;
          if (!st.run_slot || Date.parse(st.run_slot) !== Date.parse(slot)) {
            cursor = 0; // 新一轮（上一轮没跑完的直接放弃，快照以本轮时刻为准）
            tries = 0;
          }
          if (cursor == null) return jsonRes({ ok: true, ms: Date.now() - started, slot, step: "本轮已完成" });
          // 先记一次尝试：同一步连续 2 次没跑完就跳过
          if (tries >= 2) cursor += 1;
          await db.from("gmm_settings").update({ run_slot: slot, run_cursor: cursor, run_tries: tries + 1 }).eq("id", 1);
          const r = await runSteps(db, slot, cursor, started + 25_000);
          await db.from("gmm_settings").update({ run_slot: slot, run_cursor: r.next, run_tries: 0 }).eq("id", 1);
          return jsonRes({ ok: true, ms: Date.now() - started, ...r });
        } catch (e) {
          return jsonRes({ ok: false, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

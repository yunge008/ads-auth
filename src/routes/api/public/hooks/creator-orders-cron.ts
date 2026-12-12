// 新加坡 06:00 每日一轮，08:55 最后一次检查。按广告户×天分步抓取，再按站点补名。
// 每步软预算 25 秒，游标存 co_settings，跨 UTC 午夜仍属于同一新加坡日期。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb, backfillDays, enrichNames, sgDate, syncAll } from "@/lib/creator-orders.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/creator-orders-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const started = Date.now();
        const hour = new Date(started + 8 * 3600_000).getUTCHours();
        if (hour < 6 || hour >= 9) return jsonRes({ ok: true, skipped: "不在每日同步时段" });
        const db = adminDb();
        try {
          const { data: st, error } = await db
            .from("co_settings")
            .select("sync_cursor,names_cursor,cycle_started_at,sync_tries")
            .eq("id", 1)
            .maybeSingle();
          if (error || !st) throw new Error(error?.message ?? "缺少达人出单调度状态");
          // 新一天的户×日期列表不同，不能沿用昨天的下标或失败次数。
          const fresh = !st.cycle_started_at || sgDate(0, Date.parse(st.cycle_started_at)) !== sgDate(0, started);
          const cycle = fresh ? new Date(started).toISOString() : st.cycle_started_at;
          let syncCursor: number | null = fresh ? 0 : st.sync_cursor;
          let namesCursor: number | null = fresh ? null : st.names_cursor;
          let step: unknown = "今日已完成";
          const deadline = started + 25_000;
          if (syncCursor != null) {
            // 先记一次尝试：若本次请求被中途掐断，下次同一步再失败就跳过（避免卡死在一个大户上）
            const tries = fresh ? 0 : (st.sync_tries ?? 0);
            const { error: startError } = await db
              .from("co_settings")
              .update({ sync_cursor: syncCursor, names_cursor: null, cycle_started_at: cycle, sync_tries: tries + 1 })
              .eq("id", 1);
            if (startError) throw new Error(startError.message);
            const r = await syncAll(db, {
              deadline,
              start: syncCursor,
              skipAt: tries >= 2 ? syncCursor : undefined,
            });
            step = r;
            syncCursor = r.next;
            if (syncCursor == null) namesCursor = 0;
          } else if (namesCursor != null) {
            // 06–09 点与评论采集错开，取数结束后的下一步即可补名。
            const r = await enrichNames(db, deadline, namesCursor);
            step = r;
            namesCursor = r.next;
          }
          const { error: saveError } = await db
            .from("co_settings")
            .update({
              sync_cursor: syncCursor,
              names_cursor: namesCursor,
              cycle_started_at: cycle,
              sync_tries: 0,
            })
            .eq("id", 1);
          if (saveError) throw new Error(saveError.message);
          // 历史回补（1203.476，负责人定补 90 天）：当日同步做完后，用达人出单自己的分钟槽
          // （:00–:14、:30–:44，API_RATE_LIMITS §7.2）逐户×天补；与日常同步同一路串行，不叠加 BC 报表调用。
          // 进度在 co_settings.bf_*（migration 20261203180000）；列未建时整段跳过。
          const minute = new Date().getUTCMinutes();
          if (syncCursor == null && namesCursor == null && minute % 30 < 15 && Date.now() < deadline - 3000) {
            const { data: bf, error: be } = await db
              .from("co_settings")
              .select("bf_from,bf_to,bf_cursor,bf_tries,bf_errors")
              .eq("id", 1)
              .maybeSingle();
            if (!be && bf?.bf_cursor != null && bf.bf_from && bf.bf_to) {
              const tries = (bf.bf_tries as number | null) ?? 0;
              await db.from("co_settings").update({ bf_tries: tries + 1 }).eq("id", 1);
              const r = await syncAll(db, {
                days: backfillDays(String(bf.bf_from), String(bf.bf_to)),
                deadline,
                start: bf.bf_cursor as number,
                skipAt: tries >= 2 ? (bf.bf_cursor as number) : undefined,
                backfill: true,
              });
              const errs = r.report.filter((x) => x.error && x.error !== "无授权，跳过").length;
              await db
                .from("co_settings")
                .update({
                  bf_cursor: r.next,
                  bf_tries: 0,
                  bf_total: r.total,
                  bf_updated_at: new Date().toISOString(),
                  bf_errors: errs ? (((bf as { bf_errors?: number }).bf_errors ?? 0) + errs) : undefined,
                })
                .eq("id", 1);
              step = { step, backfill: { done: r.next == null ? r.total : r.next, total: r.total, errors: errs } };
            }
          }
          return jsonRes({
            ok: true,
            ms: Date.now() - started,
            sync_cursor: syncCursor,
            names_cursor: namesCursor,
            step,
          });
        } catch (e) {
          return jsonRes({ ok: false, error: (e as Error).message }, 500);
        }
      },
    },
  },
});

// 新加坡 06:00 每日一轮（前天/昨天/今天），08:55 最后一次检查；1215.625 起 12:02、17:02 各加一轮只刷今天
// （跟在刻字跟进后，数据库已醒）。按广告户×天分步抓取，再按站点补名。
// 每步软预算 25 秒，游标存 co_settings；轮次 = 新加坡日期 + 时段（与 SQL public.co_slot 一致）。
// 同一时刻只允许一步在跑：co_settings.step_lease_until 租约 6 分钟（单步偶尔超跑到约 5 分钟）（列未建时不加租约，照旧）。
import { createFileRoute } from "@tanstack/react-router";
import { isCronCaller } from "@/lib/cron-caller.server";
import { adminDb, backfillDays, enrichNames, sgDate, syncAll } from "@/lib/creator-orders.server";

/** 轮次：新加坡日期 + d（06–08 点）/ n（12–16 点）/ e（17 点后），与 SQL public.co_slot 一致 */
function coSlot(ms: number): string {
  const h = new Date(ms + 8 * 3600_000).getUTCHours();
  return `${sgDate(0, ms)}|${h < 9 ? "d" : h < 17 ? "n" : "e"}`;
}

/** 历史回补一步：从 co_settings.bf_cursor 起按户×天补，直到 deadline；没有回补任务时返回 null */
async function backfillStep(db: ReturnType<typeof adminDb>, started: number, deadline: number) {
  const { data: bf, error: be } = await db
    .from("co_settings")
    .select("bf_from,bf_to,bf_cursor,bf_tries,bf_errors,bf_total")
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
      retry: tries > 0,
    });
    // 总步数和上次不同 = 户 × 天列表变了（如 1225.781 改顺序），旧游标对不上 → 从头开始，免得漏补
    const relisted = bf.bf_total != null && bf.bf_total !== r.total;
    const errs = r.report.filter((x) => x.error && x.error !== "无授权，跳过").length;
    // 可重试的失败（大户单日没跑完、接口报错；无授权不算）→ 跑完一遍后从头再走，只补缺的；bf_to 后 30 天内有效，防无限重跑
    const retryable = r.report.filter((x) => x.error && !/授权|无权限|permission|40001/i.test(x.error)).length;
    const failed = ((bf.bf_errors as number | null) ?? 0) + retryable;
    const again =
      !relisted && r.next == null && failed > 0 && started < Date.parse(String(bf.bf_to)) + 30 * 86400_000;
    await db
      .from("co_settings")
      .update({
        bf_cursor: relisted || again ? 0 : r.next,
        bf_tries: 0,
        bf_total: r.total,
        bf_updated_at: new Date().toISOString(),
        bf_errors: again ? 0 : failed,
      })
      .eq("id", 1);
    return { done: relisted || again ? 0 : (r.next ?? r.total), total: r.total, errors: errs };
  }
  return null;
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/creator-orders-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const started = Date.now();
        const hour = new Date(started + 8 * 3600_000).getUTCHours();
        // { backfill: true } = 白天只跑历史回补（creator-orders-backfill，1228.841）；避开日常轮次 06–08、12:00–12:24、17:00–17:24 与夜间任务
        const onlyBackfill = ((await request.json().catch(() => null)) as { backfill?: boolean } | null)?.backfill === true;
        if (onlyBackfill) {
          const min = new Date(started).getUTCMinutes();
          if (hour < 9 || hour > 21 || ((hour === 12 || hour === 17) && min < 25))
            return jsonRes({ ok: true, skipped: "不在回补时段" });
        } else if (!((hour >= 6 && hour < 9) || hour === 12 || hour === 17))
          return jsonRes({ ok: true, skipped: "不在同步时段" });
        const db = adminDb();
        const leaseUntil = new Date(started + 360_000).toISOString();
        const { data: leased, error: leaseErr } = await db
          .from("co_settings")
          .update({ step_lease_until: leaseUntil })
          .eq("id", 1)
          .or(`step_lease_until.is.null,step_lease_until.lt.${new Date(started).toISOString()}`)
          .select("id");
        if (!leaseErr && !leased?.length) return jsonRes({ ok: true, skipped: "上一步还在跑" });
        const hasLease = !leaseErr;
        try {
          if (onlyBackfill)
            return jsonRes({ ok: true, backfill: await backfillStep(db, started, started + 45_000), ms: Date.now() - started });
          const { data: st, error } = await db
            .from("co_settings")
            .select("sync_cursor,names_cursor,cycle_started_at,sync_tries")
            .eq("id", 1)
            .maybeSingle();
          if (error || !st) throw new Error(error?.message ?? "缺少达人出单调度状态");
          // 新一天的户×日期列表不同，不能沿用昨天的下标或失败次数。
          const fresh = !st.cycle_started_at || coSlot(Date.parse(st.cycle_started_at)) !== coSlot(started);
          const morning = coSlot(started).endsWith("|d");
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
              ...(morning ? {} : { days: [sgDate(0)], noTzFill: true }),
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
          if (morning && syncCursor == null && namesCursor == null && minute % 30 < 15 && Date.now() < deadline - 3000) {
            const backfill = await backfillStep(db, started, deadline);
            if (backfill) step = { step, backfill };
          }
          return jsonRes({
            ok: true,
            ms: Date.now() - started,
            slot: coSlot(started),
            sync_cursor: syncCursor,
            names_cursor: namesCursor,
            step,
          });
        } catch (e) {
          return jsonRes({ ok: false, error: (e as Error).message }, 500);
        } finally {
          if (hasLease) await db.from("co_settings").update({ step_lease_until: null }).eq("id", 1);
        }
      },
    },
  },
});

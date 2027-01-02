// 每日飞书日报（0102.897）：pg_cron `daily-digest` 新加坡 08:00 / 08:04 / 08:10（后两次只在没发成功时补发）。
// 统计范围 = 上一份日报之后到现在（首次 = 近 24 小时）。规则与排版见 src/lib/daily-digest.ts。
// body {dry_run:true}：只返回卡片，不发、不记。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { digestCard, digestItems, digestText, judgeCrawl, sqlFailures, type CrawlRun, type Item, type Notice, type Run, type SqlJob } from "@/lib/daily-digest";
import { postBot } from "@/lib/notice.server";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const DAY = 86400_000;

export const Route = createFileRoute("/api/public/hooks/daily-digest-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const t0 = Date.now();
        if (!(await isCronCaller(request))) return json({ error: "unauthorized" }, 401);
        const dry = ((await request.json().catch(() => ({}))) as { dry_run?: boolean }).dry_run === true;
        const db = adminDb();
        const day = new Date(t0 + 8 * 3600_000).toISOString().slice(0, 10);
        const done = (x: Record<string, unknown>, status = 200) => json({ ok: status === 200, elapsed_ms: Date.now() - t0, ...x }, status);

        const { data: prev, error: e0 } = await db.from("daily_digests").select("d,window_end,claimed_at,sent_at").order("d", { ascending: false }).limit(10);
        if (e0) return done({ error: e0.message }, 500);
        const mine = prev?.find((x) => x.d === day);
        if (!dry) {
          if (mine?.sent_at) return done({ skipped: "今天已发" });
          if (mine?.claimed_at && t0 - Date.parse(mine.claimed_at) < 3 * 60_000) return done({ skipped: "上一次还在发" });
          const { error } = await db.from("daily_digests").upsert({ d: day, claimed_at: new Date(t0).toISOString() });
          if (error) return done({ error: error.message }, 500);
        }

        const end = new Date(t0).toISOString();
        const since = prev?.find((x) => x.sent_at && x.d !== day)?.window_end ?? new Date(t0 - DAY).toISOString();
        const extra: Item[] = [];
        // 读不到的部分在日报里写明，不当成正常
        const read = async <T,>(label: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> => {
          const { data, error } = await q;
          if (error) { extra.push({ level: "fail", title: `日报读取${label}失败：${error.message.slice(0, 120)}` }); return []; }
          return (data ?? []) as T[];
        };
        const [notices, runs, sql, crawl] = await Promise.all([
          read<Notice>("任务提醒", db.from("daily_notices").select("job,level,title,lines,links,detail,created_at").gt("created_at", since).lte("created_at", end).order("created_at").limit(500)),
          read<Run>("运行记录", db.rpc("daily_digest_runs", { _since: new Date(t0 - DAY).toISOString() })),
          read<SqlJob>("数据库任务", db.rpc("daily_digest_sql_fails", { _since: new Date(t0 - DAY).toISOString() })),
          read<CrawlRun>("评价采集", db.from("review_crawl_runs").select("d,shop_key,ok,msg").gte("d", new Date(t0 + 8 * 3600_000 - 7 * DAY).toISOString().slice(0, 10)).limit(500)),
        ]);
        extra.push(...sqlFailures(sql));
        const c = judgeCrawl(crawl, day);
        if (c) extra.push(c);

        // 日报自己的运行记录不算
        const items = digestItems({ notices, runs: runs.filter((r) => r.job !== "daily-digest"), extra, now: t0 });
        const label = day.slice(5), card = digestCard(items, label);
        if (dry) return done({ dry_run: true, since, card });
        try {
          try { await postBot({ msg_type: "interactive", card }); } catch (e) {
            console.error("[daily-digest] 卡片被拒，改发文字", (e as Error).message);
            await postBot({ msg_type: "text", content: { text: digestText(items, label) } });
          }
        } catch (e) {
          await db.from("daily_digests").update({ claimed_at: null }).eq("d", day);
          return done({ error: (e as Error).message }, 500);
        }
        const { error } = await db.from("daily_digests").update({ sent_at: new Date().toISOString(), window_end: end, items: items.map(({ detail: _d, ...x }) => x) }).eq("d", day);
        await db.from("daily_notices").delete().lt("created_at", new Date(t0 - 60 * DAY).toISOString());
        return done({ items: items.length, fail: items.filter((x) => x.level === "fail").length, warn: items.filter((x) => x.level === "warn").length, ...(error ? { save_error: error.message } : {}) });
      },
    },
  },
});

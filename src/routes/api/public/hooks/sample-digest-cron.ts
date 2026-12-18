// 每日「快过期的推荐批准申样」飞书（负责人 2026-12-16 选：新加坡 08:40、发 FEISHU_BOT_WEBHOOK 群、48 小时内到期）。
//
// pg_cron `sample-digest`（UTC 00:40）带 x-cron-key 调本路由 → 逐店调 Edge Function tts-export
// {kind:"samples", lite:true}（只读：申样单 search + 库内建联表 / 归属表，不逐达人调接口）→
// 用页面同一套判定（src/lib/sampleRules.ts，默认规则 DEFAULT_RULES；页面上改的条件只存浏览器，不影响这里）
// 取「推荐批准」且审核截止在 48 小时内、平台可审批的申样单，每天发一条（没有也发一句，确认任务在跑）。
//
// 1218.679：同一路由兼做申样缓存预拉——body {mode:"prefetch"}（pg_cron sample-cache-prefetch，新加坡 07:10–07:58 每 2 分钟）
// 转调 tts-export samples_cache_step 一步。飞书汇总优先读当天预拉好的缓存（与页面同一份数据），缺的店才现读 lite。
//
// 1218.691（负责人 12-18）：群里只报总数 + 各站点数量 + 飞书表链接；逐 SKU 明细每轮整表覆盖写进
// 达人建联登记表 sheet ZEdQiY（最急在上，src/lib/sample-digest*.ts）。写表失败时群里照旧发逐达人明细兜底。
// body {dry_run:true}：只读数据、返回将发的正文和将写的行，不发群、不写表。
import { isCronCaller } from "@/lib/cron-caller.server";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_RULES, groupByCreator, parse, type Chunk, type SampleRaw } from "@/lib/sampleRules";
import { digestText, planColumns, sheetRows, type DigestItem } from "@/lib/sample-digest";
import { writeDigestSheet } from "@/lib/sample-digest-sheet.server";

const WITHIN_HOURS = 48;
const CONCURRENCY = 3;
const MAX_PAGES = 30;
const PAGE_URL = "https://ads-auth.lovable.app/outreach";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Shop = { shop_id: string; region: string | null; shop_name: string | null; app_code: string | null };

async function postFeishu(text: string) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) throw new Error("服务端未配置 FEISHU_BOT_WEBHOOK");
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "text", content: { text } }),
  });
  const j = (await r.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
  const code = j.code ?? j.StatusCode ?? (r.ok ? 0 : r.status);
  if (code !== 0) throw new Error(`飞书机器人发送失败 code=${code}: ${j.msg ?? ""}`);
}

const siteOf = (s: Shop) => (s.app_code && s.app_code !== "sea" ? s.app_code.toUpperCase() : (s.region ?? "").toUpperCase());

export const Route = createFileRoute("/api/public/hooks/sample-digest-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const admin = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: cronKey } = await admin.rpc("get_gmv_cron_secret");
        if (!cronKey) return jsonRes({ error: "missing vault secret gmv_max_cron_secret" }, 500);
        const fnHeaders = {
          "Content-Type": "application/json",
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          "x-cron-key": cronKey as string,
        };
        const body = (await request.json().catch(() => ({}))) as { mode?: string; dry_run?: boolean };
        if (body.mode === "prefetch") {
          const t0 = Date.now();
          const r = await fetch(`${supabaseUrl}/functions/v1/tts-export`, { method: "POST", headers: fnHeaders, body: JSON.stringify({ kind: "samples_cache_step" }) });
          const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
          return jsonRes({ elapsed_ms: Date.now() - t0, ok: r.ok, ...j }, r.ok ? 200 : 500);
        }
        const { data: shopRows, error } = await admin.from("tts_shops").select("shop_id,region,shop_name,app_code");
        if (error) return jsonRes({ error: error.message }, 500);
        const shops = (shopRows ?? []) as Shop[];

        const started = Date.now();
        const now = Date.now() / 1000;
        const until = now + WITHIN_HOURS * 3600;
        const errors: string[] = [];
        const items: DigestItem[] = [];

        // 当天（新加坡日期）读完的缓存直接用
        const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
        const { data: cacheRows } = await admin.from("sample_review_cache").select("shop_id,columns,rows,fetched_at").gte("fetched_at", `${today}T00:00:00+08:00`);
        const cache = new Map(((cacheRows ?? []) as { shop_id: string; columns: string[]; rows: Chunk["rows"] }[]).map((c) => [c.shop_id, c]));
        let fromCache = 0;
        const readShop = async (s: Shop): Promise<SampleRaw[]> => {
          const hit = cache.get(s.shop_id);
          if (hit) { fromCache++; return parse(hit.columns, hit.rows); }
          const raws: SampleRaw[] = [];
          let cursor: Record<string, unknown> | null = null;
          for (let page = 0; page < MAX_PAGES; page++) {
            const r = await fetch(`${supabaseUrl}/functions/v1/tts-export`, {
              method: "POST",
              headers: fnHeaders,
              body: JSON.stringify({ kind: "samples", shop_id: s.shop_id, lite: true, cursor }),
            });
            const c = (await r.json().catch(() => ({}))) as Chunk & { error?: string };
            if (!r.ok || !c.columns) throw new Error(c.error ?? `HTTP ${r.status}`);
            raws.push(...parse(c.columns, c.rows));
            if (c.errors?.length) errors.push(`${siteOf(s)}：${c.errors[0]}`);
            cursor = c.next_cursor;
            if (!cursor) break;
          }
          return raws;
        };

        const queue = [...shops];
        await Promise.all(
          Array.from({ length: CONCURRENCY }, async () => {
            for (let s = queue.shift(); s; s = queue.shift()) {
              try {
                const rows = groupByCreator(await readShop(s), DEFAULT_RULES).filter((r) => r.advice === "推荐批准");
                for (const r of rows) {
                  for (const a of r.apps) {
                    if (a.approvable === false || a.deadlineTs === null || a.deadlineTs <= now || a.deadlineTs > until) continue;
                    items.push({
                      site: siteOf(s), shop: s.shop_name ?? s.shop_id, username: r.username, nickname: r.nickname,
                      deadlineTs: a.deadlineTs, gmvUsd: r.gmvUsd, fulfill: r.fulfill, sku: a.merchantSku || a.sku || a.skuId,
                    });
                  }
                }
              } catch (e) {
                errors.push(`${siteOf(s)}：${(e as Error).message}`);
              }
            }
          }),
        );

        let sheetError: string | null = null;
        let sheet: Awaited<ReturnType<typeof writeDigestSheet>> | null = null;
        if (body.dry_run) {
          const text = digestText({ items, withinHours: WITHIN_HOURS, now, errors, sheetError: null, pageUrl: PAGE_URL });
          const plan = planColumns([]);
          return jsonRes({ ok: true, dry_run: true, elapsed_ms: Date.now() - started, text, header: plan.header, rows: sheetRows(items, plan.cols, now), errors });
        }
        if (items.length) {
          try { sheet = await writeDigestSheet(items, now); } catch (e) { sheetError = (e as Error).message; }
        } else {
          // 没有到期的也清空上一轮明细，免得表里留着过期的
          try { sheet = await writeDigestSheet([], now); } catch (e) { errors.push(`清空飞书明细表：${(e as Error).message}`); }
        }
        const text = digestText({ items, withinHours: WITHIN_HOURS, now, errors, sheetError, pageUrl: PAGE_URL });
        try {
          await postFeishu(text);
        } catch (e) {
          return jsonRes({ ok: false, elapsed_ms: Date.now() - started, error: (e as Error).message, sheet, sheet_error: sheetError }, 500);
        }
        return jsonRes({ ok: true, elapsed_ms: Date.now() - started, shops: shops.length, from_cache: fromCache, skus: items.length, sheet, sheet_error: sheetError, errors: errors.length });
      },
    },
  },
});

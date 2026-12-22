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
// body {dry_run:true}：只读数据、返回将发的卡片和将写的行，不发群、不写表。
// 1218.692（负责人 12-18）：群消息改交互卡片——一个站点一行（24小时内 / 24–48小时 / 总数，按 SKU 计）+ 底部「去批样」「飞书明细表」
// 文字链接（卡片被拒时改发富文本 post，同样带链接）；飞书表改一行一个达人，SKU 一格写「已通过：…」换行「待审批：…」。
// 数据：当天读完的店改读 sample_applications（1218.685 起申样单落这张表，sample_review_cache.rows 已删——上轮遗漏：
// 1218.685 之后本路由仍读 rows，查询报错后每家店都退回现读 lite）；已通过 = 同达人同店 3 天内批过的单（网页批或 TikTok 后台批）。
import { isCronCaller } from "@/lib/cron-caller.server";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { DEFAULT_RULES, groupByCreator, parse, type Chunk, type SampleRaw } from "@/lib/sampleRules";
import { creatorRows, digestCard, digestPost, isNoScopeError, planColumns, sheetRows, type ApprovedSku, type DigestItem } from "@/lib/sample-digest";
import { SITE_ORDER } from "@/lib/sites";
import { writeDigestSheet } from "@/lib/sample-digest-sheet.server";

const WITHIN_HOURS = 48;
const CONCURRENCY = 3;
const MAX_PAGES = 30;
const PAGE_URL = "https://ads-auth.lovable.app/outreach";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Shop = { shop_id: string; region: string | null; shop_name: string | null; app_code: string | null };

/** 1222.726：数据库接口单次最多回 1000 行（.limit(5000) 不生效），按 1000 一页翻到底；q 要带唯一定序 */
async function readAll(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const data: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await q(from, from + 999);
    if (r.error) return { data: [], error: r.error };
    const rows = (r.data ?? []) as unknown[];
    data.push(...rows);
    if (rows.length < 1000) return { data, error: null };
  }
}

async function postFeishu(payload: Record<string, unknown>) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) throw new Error("服务端未配置 FEISHU_BOT_WEBHOOK");
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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
        const noAuth = new Set<string>(); // 1219（负责人 12-19）：没授权的站点不报读取失败，只在卡片底部一行小字列出
        const readOk = new Set<string>();

        // 当天（新加坡日期）读完的店：待审单直接读 sample_applications（与页面同一份数据）
        const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
        const { data: cacheRows, error: cacheErr } = await admin.from("sample_review_cache").select("shop_id,columns,fetched_at").gte("fetched_at", `${today}T00:00:00+08:00`);
        if (cacheErr) errors.push(`读申样读取进度：${cacheErr.message}`);
        const cache = new Map(((cacheRows ?? []) as { shop_id: string; columns: string[] }[]).map((c) => [c.shop_id, c]));
        let columns: string[] | null = [...cache.values()].find((c) => c.columns?.length)?.columns ?? null;
        let fromCache = 0;
        const readShop = async (s: Shop): Promise<SampleRaw[]> => {
          const hit = cache.get(s.shop_id);
          if (hit?.columns?.length) {
            const { data, error: e } = await readAll((from, to) => admin.from("sample_applications").select("row").eq("shop_id", s.shop_id).eq("status", "PENDING")
              .not("row", "is", null).order("application_id").range(from, to));
            if (!e) { fromCache++; return parse(hit.columns, (data as { row: Chunk["rows"][number] }[]).map((x) => x.row)); }
            errors.push(`${siteOf(s)}：读申样单表失败，改为现读（${e.message.slice(0, 80)}）`);
          }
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
            columns ??= c.columns;
            raws.push(...parse(c.columns, c.rows));
            if (c.errors?.length) {
              if (isNoScopeError(c.errors[0])) noAuth.add(siteOf(s));
              else errors.push(`${siteOf(s)}：${c.errors[0]}`);
            }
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
                readOk.add(siteOf(s));
                for (const r of rows) {
                  for (const a of r.apps) {
                    if (a.approvable === false || a.deadlineTs === null || a.deadlineTs <= now || a.deadlineTs > until) continue;
                    items.push({
                      site: siteOf(s), shopId: s.shop_id, shop: s.shop_name ?? s.shop_id, creatorKey: r.openId || r.username,
                      username: r.username, nickname: r.nickname,
                      deadlineTs: a.deadlineTs, gmvUsd: r.gmvUsd, fulfill: r.fulfill, sku: a.merchantSku || a.sku || a.skuId,
                    });
                  }
                }
              } catch (e) {
                const m = (e as Error).message;
                if (isNoScopeError(m)) noAuth.add(siteOf(s));
                else errors.push(`${siteOf(s)}：${m}`);
              }
            }
          }),
        );

        // 已通过：这些达人同店 3 天内批过的单（网页批 review_result=APPROVED；TikTok 后台批 = 状态已批待发）
        const approved: ApprovedSku[] = [];
        const shopIds = [...new Set(items.map((x) => x.shopId))];
        if (shopIds.length) {
          const since = new Date(Date.now() - 3 * 86400_000).toISOString();
          const q = (cols: string) => readAll((from, to) => admin.from("sample_applications").select(cols).in("shop_id", shopIds)
            .or(`and(review_result.eq.APPROVED,reviewed_at.gte.${since}),and(status.in.(AWAITING_SHIPMENT,APPROVED),status_time.gte.${since})`).order("application_id").range(from, to));
          let res = await q("shop_id,row,creator_open_id,creator_handle,sku_id,sku_name");
          if (res.error && /creator_|sku_name/.test(res.error.message)) res = await q("shop_id,row,sku_id"); // 20261218140000 未执行时
          if (res.error) errors.push(`读已通过申样单：${res.error.message.slice(0, 120)}`);
          type A = { shop_id: string; row: Chunk["rows"][number] | null; creator_open_id?: string | null; creator_handle?: string | null; sku_id?: string | null; sku_name?: string | null };
          for (const a of res.data as A[]) {
            const p = a.row && columns ? parse(columns, [a.row])[0] : null;
            const creatorKey = p ? p.openId || p.username : a.creator_open_id || a.creator_handle || "";
            const sku = p ? p.merchantSku || p.sku || p.skuId : a.sku_name || a.sku_id || "";
            if (creatorKey && sku) approved.push({ shopId: a.shop_id, creatorKey, sku });
          }
        }
        const rows = creatorRows(items, approved);

        let sheetError: string | null = null;
        let sheet: Awaited<ReturnType<typeof writeDigestSheet>> | null = null;
        const order = (a: string, b: string) => {
          const ia = (SITE_ORDER as readonly string[]).indexOf(a), ib = (SITE_ORDER as readonly string[]).indexOf(b);
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
        };
        const dueSites = new Set(items.map((x) => x.site));
        const noAuthList = [...noAuth].filter((x) => !dueSites.has(x)).sort(order);
        const quietSites = [...readOk].filter((x) => !dueSites.has(x) && !noAuth.has(x)).sort(order);
        const input = () => ({ items, rows, withinHours: WITHIN_HOURS, now, errors, sheetError, pageUrl: PAGE_URL, noAuth: noAuthList, quietSites });
        if (body.dry_run) {
          const plan = planColumns([]);
          return jsonRes({ ok: true, dry_run: true, elapsed_ms: Date.now() - started, card: digestCard(input()), header: plan.header, rows: sheetRows(rows, plan.cols, now), errors });
        }
        // 没有到期的也写（= 清空上一轮明细，免得表里留着过期的）
        try { sheet = await writeDigestSheet(rows, now); } catch (e) {
          if (rows.length) sheetError = (e as Error).message;
          else errors.push(`清空飞书明细表：${(e as Error).message}`);
        }
        let sent: "card" | "post" = "card";
        try {
          try {
            await postFeishu({ msg_type: "interactive", card: digestCard(input()) });
          } catch (e) {
            console.error("[sample-digest-cron] 卡片发送失败，改发富文本", (e as Error).message);
            const p = digestPost(input());
            await postFeishu({ msg_type: "post", content: { post: { zh_cn: p } } });
            sent = "post";
          }
        } catch (e) {
          return jsonRes({ ok: false, elapsed_ms: Date.now() - started, error: (e as Error).message, sheet, sheet_error: sheetError }, 500);
        }
        return jsonRes({ ok: true, elapsed_ms: Date.now() - started, shops: shops.length, from_cache: fromCache, skus: items.length, creators: rows.length, approved: approved.length, sent, sheet, sheet_error: sheetError, errors: errors.length, no_auth: noAuthList, quiet_sites: quietSites });
      },
    },
  },
});

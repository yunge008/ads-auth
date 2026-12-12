// GMV MAX 素材数据自动抓取 阶段 B ①：每日定时（docs/AUTO_DATA_PLAN.md 第二节「阶段 B」）。
// 新加坡凌晨，每月 1 号跳过本月，5 号额外抓上月。pg_cron 依赖 notified_date 判断收尾完成。
//   fetch     复用对账同一套抓取（startBatch / stepBatch）取本月至今素材明细 + 户×天消耗
//   ident     VID 缺 handle / 发布时间的，用 TikTok Shop batch_performance 补进 co_vid（与达人出单共用）
//   build     gmv_api_upload_build → 一份 source='api' 的上传（来源开关未切到接口前是 STANDBY，不进归因）
//   reconcile 有 Excel 上传的 站点×月 自动对账；GMV 差 ≥10 USD、订单差 ≥5、接口花费比上传少 >1 USD → 飞书
// 每次调用 ≤45 秒，进度存 gmv_api_daily；全部结束后有问题才发一条飞书汇总。
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  retryFailed,
  reconcileBatch,
  startBatch,
  stepBatch,
} from "@/lib/gmv-max-material.server";
import { sgDate, shopsByCountry, ttsGet } from "@/lib/creator-orders.server";

const BUDGET_MS = 45_000;
const LEASE_MS = 120_000; // 单步抓取最长约 45 秒，调用可能超过 pg_net 的 60 秒；租约到期前下一分钟的调用直接跳过
const PREV_MONTH_REFETCH_DAY = 5; // 1206.588 负责人 12-06 定：只在每月 5 号重抓一次上月（原 1–3 号）；12-01～03 实测除 MX 三站 12-01 缺最后半天外 11 月金额不变
// 报错门槛（负责人 2026-11-30 定）
const ALERT_GMV = 10;
const ALERT_ORDERS = 5;
const ALERT_COST_SHORT = 1; // 接口花费比 Excel 少超过这个数 = 接口缺数据（反过来多是 Excel 截断/缺行，不报）

type Row = {
  run_date: string;
  country: string;
  month: string;
  phase: string;
  batch_id: string | null;
  upload_id: string | null;
  tries: number;
  error: string | null;
  detail: Record<string, unknown>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chunk = <T>(a: T[], n: number) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export function targetMonths(today: string): string[] {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  // 1 号本月还没有完整的一天（batch_performance 报 start_date_ge 须早于 end_date_lt）→ 不抓本月；
  // 上月只在 5 号重抓一次（之后归因快照 job 25 在新加坡 5 号 07:20 重算上月）
  const out = day === 1 ? [] : [month];
  if (day === PREV_MONTH_REFETCH_DAY) {
    const [y, m] = month.split("-").map(Number);
    const p = new Date(Date.UTC(y, m - 2, 1));
    out.unshift(`${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

async function ensureRows(db: SupabaseClient, runDate: string): Promise<Row[]> {
  const { data: advs, error } = await db.from("advertiser_countries").select("country").eq("active", true);
  if (error) throw new Error(error.message);
  const countries = [...new Set((advs ?? []).map((r) => String(r.country)))].sort();
  const months = targetMonths(runDate);
  const want = countries.flatMap((country) => months.map((month) => ({ run_date: runDate, country, month })));
  if (want.length) {
    const { error: e2 } = await db
      .from("gmv_api_daily")
      .upsert(want, { onConflict: "run_date,country,month", ignoreDuplicates: true });
    if (e2) throw new Error(e2.message);
  }
  const { data, error: e3 } = await db
    .from("gmv_api_daily")
    .select("*")
    .eq("run_date", runDate)
    .order("month")
    .order("country");
  if (e3) throw new Error(e3.message);
  return (data ?? []) as Row[];
}

async function save(db: SupabaseClient, r: Row, patch: Partial<Row>) {
  Object.assign(r, patch);
  const { error } = await db
    .from("gmv_api_daily")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("run_date", r.run_date)
    .eq("country", r.country)
    .eq("month", r.month);
  if (error) throw new Error(error.message);
}

/** 本批 VID 里 co_vid 缺 handle、且 20 小时内没查过的，用 batch_performance 补（每次 100 个，间隔 1 秒）。 */
async function fillIdentity(db: SupabaseClient, r: Row, deadline: number): Promise<{ done: boolean; note: string }> {
  const vids = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("gmv_max_material_agg")
      .select("item_id")
      .eq("batch_id", r.batch_id!)
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const x of data ?? []) if (/^\d{15,19}$/.test(String(x.item_id))) vids.add(String(x.item_id));
    if (!data || data.length < 1000) break;
  }
  const fresh = Date.now() - 20 * 3600_000;
  const missing: string[] = [];
  for (const part of chunk([...vids], 500)) {
    const { data, error } = await db.from("co_vid").select("vid::text,handle,checked_at").in("vid", part);
    if (error) throw new Error(error.message);
    const known = new Map(
      ((data ?? []) as { vid: string; handle: string | null; checked_at: string | null }[]).map((x) => [x.vid, x]),
    );
    for (const v of part) {
      const k = known.get(v);
      if (k?.handle) continue;
      if (k?.checked_at && Date.parse(k.checked_at) > fresh) continue;
      missing.push(v);
    }
  }
  if (!missing.length) return { done: true, note: `VID ${vids.size}，全部已有 handle 或今天已查过` };
  const shop = (await shopsByCountry(db)).get(r.country);
  if (!shop) return { done: true, note: `无 TikTok Shop 授权，${missing.length} 个 VID 无 handle` };
  const start = `${r.month}-01`;
  const today = sgDate(0);
  // batch_performance 区间最长约 60 天：上月从 1 号起、本月至今都在范围内
  let filled = 0,
    asked = 0;
  for (const part of chunk(missing, 100)) {
    if (Date.now() > deadline) return { done: false, note: `补 handle 进行中 ${asked}/${missing.length}` };
    const res = await ttsGet<{ videos?: { video_id?: string; video?: Record<string, unknown> }[] }>(
      shop,
      "/analytics/202609/shop_videos/batch_performance",
      { video_ids: part.join(","), start_date_ge: start, end_date_lt: today, currency: "LOCAL" },
    );
    if (res.code !== 0) throw new Error(`batch_performance：${res.message}`);
    const got = new Map((res.data?.videos ?? []).map((v) => [String(v.video_id ?? v.video?.id ?? ""), v.video ?? {}]));
    const now = new Date().toISOString();
    const up = part.map((vid) => {
      const v = got.get(vid);
      return v
        ? {
            vid,
            country: r.country,
            handle: (v.username ?? null) as string | null,
            posted_local: (v.video_post_time ?? null) as string | null,
            checked_at: now,
          }
        : { vid, country: r.country, checked_at: now };
    });
    const { error } = await db.from("co_vid").upsert(up, { onConflict: "vid" });
    if (error) throw new Error(error.message);
    asked += part.length;
    filled += up.filter((x) => "handle" in x && x.handle).length;
    await sleep(1000);
  }
  return { done: true, note: `需补 ${missing.length}，补到 ${filled}` };
}

function judge(report: Record<string, unknown>): string[] {
  const tot = (report.totals ?? {}) as Record<string, Record<string, number>>;
  const a = tot.api ?? {},
    u = tot.upload ?? {};
  if (!u.rows && !u.cost && !u.gross_revenue) return [];
  const d = (k: string) => Math.round(((a[k] ?? 0) - (u[k] ?? 0)) * 100) / 100;
  const out: string[] = [];
  if (Math.abs(d("gross_revenue")) >= ALERT_GMV) out.push(`GMV 差 ${d("gross_revenue")}`);
  if (Math.abs(d("orders")) >= ALERT_ORDERS) out.push(`订单差 ${d("orders")}`);
  if (d("cost") < -ALERT_COST_SHORT) out.push(`接口花费比 Excel 少 ${-d("cost")}`);
  return out;
}

/** 跑一次（≤45 秒）。返回本次做了什么；全部结束时返回 finished=true 与问题清单。 */
export async function runDaily(db: SupabaseClient) {
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  // 自防重入：上一次调用还没结束就直接返回
  const leaseUntil = new Date(started + LEASE_MS).toISOString();
  const { data: got, error: le } = await db
    .from("gmv_api_daily_state")
    .update({ lease_until: leaseUntil })
    .eq("id", 1)
    .or(`lease_until.is.null,lease_until.lt.${new Date(started).toISOString()}`)
    .select("*"); // 用 *：auth_missing 列（20261130180000）未建时也能跑
  if (le) throw new Error(le.message);
  if (!got?.length) return { skipped: "上一次调用仍在进行" };

  const runDate = sgDate(0);
  const log: string[] = [];
  try {
    const rows = await ensureRows(db, runDate);
    for (const r of rows) {
      if (r.phase === "done" || r.phase === "failed") continue;
      if (Date.now() > deadline) break;
      const tag = `${r.country} ${r.month}`;
      try {
        if (r.phase === "fetch") {
          if (!r.batch_id) {
            const b = await startBatch(db, r.country, r.month, `cron:${runDate}`);
            await save(db, r, { batch_id: b.batch_id });
          }
          let res: Awaited<ReturnType<typeof stepBatch>> | null = null;
          // 一步最多 30 次调用、约 45 秒：只在本次开始 10 秒内起新的一步，保证整次 ≤ 约 60 秒
          while (Date.now() - started < 10_000) {
            res = await stepBatch(db, r.batch_id!);
            if (res.done) break;
          }
          if (!res?.done) {
            log.push(`${tag} 抓取进行中`);
            break;
          }
          const { data: b } = await db
            .from("gmv_max_material_batches")
            .select("advertisers")
            .eq("id", r.batch_id!)
            .single();
          type Adv = { name: string; status: string; error?: string; active?: boolean };
          const advs = (b?.advertisers ?? []) as Adv[];
          // 已停用、且没有任何授权连接能读的旧户（如 ECO-awhale-*，旧户移出 BC）：取不到也不阻断，记进 detail。
          // 启用户取不到一律阻断 + 飞书（数据不全会少算）。
          const isNoConn = (a: Adv) =>
            a.status !== "DONE" && !a.active && /没有任何授权连接|条授权都无法读取/.test(a.error ?? "");
          const skipped = advs.filter(isNoConn);
          if (skipped.length) {
            const keep = advs.filter((a) => !isNoConn(a));
            const { error: ue } = await db
              .from("gmv_max_material_batches")
              .update({ advertisers: keep })
              .eq("id", r.batch_id!);
            if (ue) throw new Error(ue.message);
            await save(db, r, { detail: { ...r.detail, skipped_inactive_no_connection: skipped.map((a) => a.name) } });
          }
          const failed = advs.filter((a) => a.status !== "DONE" && !isNoConn(a));
          if (failed.length) {
            if (r.tries < 2) {
              await retryFailed(db, r.batch_id!);
              await save(db, r, { tries: r.tries + 1 });
              log.push(`${tag} ${failed.length} 户失败，重试第 ${r.tries} 次`);
              break;
            }
            await save(db, r, {
              phase: "failed",
              error: `广告户取数失败：${failed.map((a) => `${a.name}（${(a.error ?? "").slice(0, 80)}）`).join("；")}`,
            });
            continue;
          }
          await save(db, r, { phase: "ident" });
        }
        if (r.phase === "ident") {
          const f = await fillIdentity(db, r, deadline - 5_000);
          await save(db, r, { detail: { ...r.detail, ident: f.note }, ...(f.done ? { phase: "build" } : {}) });
          if (!f.done) {
            log.push(`${tag} ${f.note}`);
            break;
          }
        }
        if (r.phase === "build") {
          const { data, error } = await db.rpc("gmv_api_upload_build", { _batch_id: r.batch_id });
          if (error) throw new Error(`生成接口上传失败：${error.message}`);
          const info = data as { upload_id: string };
          await save(db, r, { upload_id: info.upload_id, detail: { ...r.detail, build: data }, phase: "reconcile" });
        }
        if (r.phase === "reconcile") {
          const { count } = await db
            .from("ad_uploads")
            .select("id", { count: "exact", head: true })
            .eq("country", r.country)
            .eq("month", r.month)
            .eq("source", "excel")
            .in("status", ["READY", "STANDBY"]);
          let issues: string[] = [];
          if (count) {
            const rep = (await reconcileBatch(db, r.batch_id!)) as unknown as Record<string, unknown>;
            issues = judge(rep);
          }
          await save(db, r, {
            phase: "done",
            error: issues.length ? issues.join("；") : null,
            detail: { ...r.detail, reconciled: !!count },
          });
        }
        log.push(`${tag} ${r.phase}`);
      } catch (e) {
        const msg = (e as Error).message.slice(0, 500);
        const tries = r.tries + 1;
        await save(db, r, tries >= 3 ? { phase: "failed", error: msg, tries } : { error: msg, tries });
        log.push(`${tag} 出错：${msg}`);
        break;
      }
    }

    // save 同步更新本轮 rows。仍有未完成的分片时，不重复查广告户、插入任务、读全表。
    // 全部终态才再核对一次，覆盖抓取期间新启用的站点，避免提前标记完成。
    if (rows.some((r) => r.phase !== "done" && r.phase !== "failed")) {
      return { run_date: runDate, ms: Date.now() - started, log, finished: false, notified: false };
    }
    const all = await ensureRows(db, runDate);
    const finished = all.every((r) => r.phase === "done" || r.phase === "failed");
    let notified = false;
    if (finished && got[0].notified_date !== runDate) {
      const bad = all.filter((r) => r.phase === "failed" || r.error);
      const auth = await authCoverage(db, (got[0].auth_missing ?? []) as string[]);
      if (bad.length || auth.newly.length) {
        await notifyFeishu(runDate, bad, auth.newly);
        notified = true;
      }
      if ("auth_missing" in got[0]) // 列未建时不写（下次仍按「新缺口」提醒）
        await db.from("gmv_api_daily_state").update({ auth_missing: auth.missing }).eq("id", 1);
      const { error } = await db.from("gmv_api_daily_state").update({ notified_date: runDate }).eq("id", 1);
      if (error) throw new Error(`保存每日抓取完成日期失败：${error.message}`);
    }
    return { run_date: runDate, ms: Date.now() - started, log, finished, notified };
  } finally {
    await db.from("gmv_api_daily_state").update({ lease_until: null }).eq("id", 1);
  }
}

/** 授权覆盖：设置里登记的广告户（含停用）有哪些不在任何授权连接里。只对「新出现的缺口」发飞书，避免每天重复。 */
async function authCoverage(db: SupabaseClient, before: string[]) {
  const [{ data: advs, error: e1 }, { data: conns, error: e2 }] = await Promise.all([
    db.from("advertiser_countries").select("advertiser_id, advertiser_name, country, active"),
    db.from("tiktok_connections").select("advertiser_ids"),
  ]);
  if (e1) throw new Error(e1.message);
  if (e2) throw new Error(e2.message);
  const covered = new Set(
    ((conns ?? []) as { advertiser_ids: string[] | null }[]).flatMap((c) => c.advertiser_ids ?? []).map(String),
  );
  const missing = ((advs ?? []) as { advertiser_id: string; advertiser_name: string; country: string; active: boolean }[])
    .filter((a) => !covered.has(String(a.advertiser_id)))
    .map((a) => `${a.country} ${a.advertiser_name}${a.active ? "（启用中）" : ""}`)
    .sort();
  const prev = new Set(before);
  return { missing, newly: missing.filter((m) => !prev.has(m)) };
}

async function notifyFeishu(runDate: string, bad: Row[], authNew: string[] = []) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) throw new Error("服务端未配置 FEISHU_BOT_WEBHOOK");
  const lines = [
    ...bad.map((r) => `${r.country} ${r.month}：${r.phase === "failed" ? "失败 · " : ""}${r.error ?? ""}`),
    ...authNew.map((a) => `无授权连接：${a}（取不到该户数据，需重新授权）`),
  ];
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      msg_type: "post",
      content: {
        post: {
          zh_cn: {
            title: `GMV MAX 接口取数 ${runDate}：${lines.length} 项需处理`,
            content: lines.map((t) => [{ tag: "text", text: t }]),
          },
        },
      },
    }),
  });
  const j = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
  const code = j.code ?? j.StatusCode ?? (res.ok ? 0 : res.status);
  if (code !== 0) throw new Error(`飞书机器人发送失败 code=${code}: ${j.msg ?? ""}`);
}

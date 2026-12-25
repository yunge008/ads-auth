// TikTok Shop 订单 / 财务结算 每日增量入库驱动（负责人 2026-11-25：先按天更新，先 PH、TH）。
//
// 调用方：
//   ① pg_cron `tts-daily-sync`（每天 3 次，新加坡 07:00/14:00/20:00 前完成，每时段两次续跑）：带 x-cron-key；
//   ② 管理员手动：带 x-admin-passcode / x-admin-name，body 可选 {shop_ids?: string[], parts?: ("orders"|"finance")[]}。
// 范围：tts_shops.daily_sync = true 的店铺（migration 20261125120000 先开 PH、TH）。
// 每店每部分循环调 Edge Function tts-export kind=sync 直到 finished 或本轮时间用完（下轮从 tts_sync_state.cursor 续跑）。
// 飞书（FEISHU_BOT_WEBHOOK）只发需要处理的，规则见 src/lib/sync-alerts.ts；其余写进返回体 problems 与 tts_sync_state.unknown_fields。
// 空间监控（负责人 2026-11-25：明细永久保存，到 80% 提示）：每轮查数据库大小，≥ 上限 80% 时发飞书，每天最多一次。
//   上限 = 环境变量 DB_DISK_LIMIT_BYTES，未设时 7.6e9（Lovable Cloud 数据盘 8GB − 约 0.4GB 非数据库开销）。
import { isCronCaller } from "@/lib/cron-caller.server";
import { checkCoPasscode } from "@/lib/creator-orders.server";
import { dailySyncTables } from "@/lib/fin-panel.server";
import { failAlerts, fieldAlert } from "@/lib/sync-alerts";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";

const HARD_BUDGET_MS = 8 * 60 * 1000;
// Lovable Cloud 截图（负责人 2026-11-25）：Database storage「3.49 GB of 8 GB used」，同时 pg_database_size=3.34e9；
// 磁盘另含 WAL 等开销约 0.15–0.4GB，按保守值从 8GB 扣 0.4GB，保证告警不晚于后台 80%
const DISK_LIMIT_BYTES = Number(process.env.DB_DISK_LIMIT_BYTES) || 7.6e9;
const DISK_ALERT_RATIO = 0.8;
const PARTS = ["orders", "finance"] as const;
const PART_NAME: Record<string, string> = { orders: "订单", finance: "结算" };

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type SyncResult = { part: string; finished: boolean; done?: number; total?: number; tx?: number; errors?: string[]; new_unknown?: string[] };

async function postFeishu(title: string, lines: string[]) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  }).catch((e) => console.error("[tts-sync-cron] 飞书发送失败", (e as Error).message));
}

export const Route = createFileRoute("/api/public/hooks/tts-sync-cron")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const supabaseUrl = process.env.SUPABASE_URL!;
        const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY ?? "";
        const db = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });
        const body = (await request.json().catch(() => ({}))) as { shop_ids?: string[]; parts?: string[] };
        const passcode = request.headers.get("x-admin-passcode") ?? "";

        let authHeaders: Record<string, string>;
        if (passcode) {
          // 先在本路由校验管理员口令再读 tts_shops（1202.448 安全扫描修：原来任意非空口令就能拿到店铺名）；tts-export 仍会再校验一次
          const authErr = await checkCoPasscode(db, request, "", "管理员");
          if (authErr) return jsonRes({ error: authErr }, 401);
          authHeaders = { "x-admin-passcode": passcode, "x-admin-name": request.headers.get("x-admin-name") ?? "" };
        } else {
          if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
          const { data: cronKey, error } = await db.rpc("get_gmv_cron_secret");
          if (error || !cronKey) return jsonRes({ error: "missing vault secret gmv_max_cron_secret" }, 500);
          authHeaders = { "x-cron-key": cronKey as string };
        }

        let q = db.from("tts_shops").select("shop_id,shop_name,region").eq("daily_sync", true).eq("status", "ACTIVE");
        if (body.shop_ids?.length) q = q.in("shop_id", body.shop_ids);
        const { data: shops, error: shopErr } = await q;
        if (shopErr) return jsonRes({ error: shopErr.message }, 500);
        const parts = PARTS.filter((p) => !body.parts?.length || body.parts.includes(p));

        const started = Date.now();
        const report: Array<{ shop: string; part: string; finished: boolean; rounds: number; summary: string }> = [];
        const problems: string[] = [];
        const alerts: string[] = [];
        // 营收利润表的飞书配置每天存一份（1226.802），约 3 秒，放最前面不受入库耗时影响；第二轮（06:52）只在没成功时重试
        if (!passcode) {
          const f = await dailySyncTables(db).catch((e) => ({ error: `营收利润表飞书配置：${(e as Error).message}`, alert: undefined }));
          if (f.error) problems.push(f.error);
          if (f.alert) alerts.push(f.alert);
        }
        // 1222.738 追平的店先跑：已有 watermark（回补完成、只跑增量）的店铺部分先跑到完成——PH 每天增量要 5–6 次调用、约 5 分钟，
        // 保证当天数据；剩余时间再给回补中的店：先每店每部分最多 FIRST_PASS_MS，再把余下时间给没跑完的。
        // （1222.737 一律 45 秒一轮时，12-23 两轮 PH 订单增量都没跑完。单次 tts-export 调用约 30–40 秒。）
        const FIRST_PASS_MS = 45 * 1000;
        const { data: marks } = await db.from("tts_sync_state").select("shop_id,kind,watermark,unknown_fields").in("kind", [...PARTS]);
        const seenFields = new Set((marks ?? []).flatMap((m) => Object.keys((m as { unknown_fields: Record<string, unknown> | null }).unknown_fields ?? {})));
        const caughtUp = new Set(((marks ?? []) as Array<{ shop_id: string; kind: string; watermark: string | null }>)
          .filter((m) => m.watermark).map((m) => `${m.shop_id}|${m.kind}`));
        type Job = { label: string; shop_id: string; part: string; rounds: number; last: SyncResult | null; done: boolean; error: string };
        const jobs: Job[] = [];
        for (const s of (shops ?? []) as Array<{ shop_id: string; shop_name: string | null; region: string | null }>) {
          for (const part of parts) jobs.push({ label: `${s.region ?? ""} ${s.shop_name ?? s.shop_id}`, shop_id: s.shop_id, part, rounds: 0, last: null, done: false, error: "" });
        }
        const runJob = async (j: Job, untilMs: number) => {
          while (!j.done && Date.now() < untilMs && Date.now() - started < HARD_BUDGET_MS) {
            j.rounds++;
            try {
              const r = await fetch(`${supabaseUrl}/functions/v1/tts-export`, {
                method: "POST",
                headers: { "Content-Type": "application/json", apikey: anonKey, Authorization: `Bearer ${anonKey}`, ...authHeaders },
                body: JSON.stringify({ kind: "sync", part: j.part, shop_id: j.shop_id }),
              });
              const text = await r.text();
              let res: SyncResult & { error?: string };
              try { res = JSON.parse(text); } catch { res = { part: j.part, finished: false, error: text.slice(0, 300) }; }
              if (!r.ok || res.error) throw new Error(res.error ?? `HTTP ${r.status}`);
              j.last = res;
              for (const e of res.errors ?? []) problems.push(`${j.label} ${j.part}：${e}`);
              j.error = res.errors?.[0] ?? "";
              for (const u of res.new_unknown ?? []) {
                problems.push(`${j.label} ${j.part} 接口字段变化：${u}`);
                const a = fieldAlert(u, `${j.label} ${PART_NAME[j.part] ?? j.part}`, seenFields);
                if (a) alerts.push(a);
              }
              if (res.finished || (res.errors?.length ?? 0) > 0) j.done = true;
            } catch (e) {
              j.error = (e as Error).message;
              problems.push(`${j.label} ${j.part}：${j.error}`);
              j.done = true;
            }
          }
        };
        const isInc = (j: Job) => caughtUp.has(`${j.shop_id}|${j.part}`);
        for (const j of jobs.filter(isInc)) await runJob(j, started + HARD_BUDGET_MS);
        const backfill = jobs.filter((j) => !isInc(j));
        for (const j of backfill) await runJob(j, Date.now() + FIRST_PASS_MS);
        for (const j of backfill) await runJob(j, started + HARD_BUDGET_MS);
        for (const j of jobs) {
          report.push({
            shop: j.label, part: j.part, finished: !!j.last?.finished, rounds: j.rounds,
            summary: j.part === "orders" ? `订单 ${j.last?.done ?? 0}` : `结算单 ${j.last?.done ?? 0}/${j.last?.total ?? 0}、交易 ${j.last?.tx ?? 0}`,
          });
        }
        // 空间监控：≥ 80% 每天提醒一次（状态存 tts_sync_state shop_id='_global' kind='db_size'）
        let dbUsage: { bytes: number; ratio: number } | null = null;
        try {
          const { data: bytes } = await db.rpc("db_size_bytes" as never);
          if (typeof bytes === "number" || typeof bytes === "string") {
            const b = Number(bytes);
            dbUsage = { bytes: b, ratio: b / DISK_LIMIT_BYTES };
            const today = new Date().toISOString().slice(0, 10);
            const { data: st } = await db.from("tts_sync_state").select("cursor").eq("shop_id", "_global").eq("kind", "db_size").maybeSingle();
            const lastAlert = (st?.cursor as { last_alert_date?: string } | null)?.last_alert_date;
            const alert = dbUsage.ratio >= DISK_ALERT_RATIO && lastAlert !== today;
            if (alert) {
              await postFeishu("数据库空间告警", [
                `当前约 ${(b / 1e9).toFixed(2)} GB，占上限 ${(DISK_LIMIT_BYTES / 1e9).toFixed(2)} GB 的 ${(dbUsage.ratio * 100).toFixed(0)}%（阈值 80%）。`,
                "请在 Lovable Cloud 查看实际磁盘占用，并决定清理或扩容（订单/财务明细按负责人要求永久保存）。",
              ]);
            }
            await db.from("tts_sync_state").upsert({
              shop_id: "_global", kind: "db_size", last_run_at: new Date().toISOString(),
              cursor: { bytes: b, limit: DISK_LIMIT_BYTES, ratio: Number(dbUsage.ratio.toFixed(4)), last_alert_date: alert ? today : (lastAlert ?? null) },
            }, { onConflict: "shop_id,kind" });
          }
        } catch (e) {
          console.error("[tts-sync-cron] 空间检查失败", (e as Error).message);
        }
        // 连续失败计数只由定时任务累计（手动跑的人直接看返回结果）；回补中的店没跑完是正常的，只算报错
        if (!passcode) {
          const { data: fs, error: fsErr } = await db.from("tts_sync_state").select("cursor").eq("shop_id", "_global").eq("kind", "sync_fail").maybeSingle();
          const f = failAlerts((fs?.cursor ?? {}) as Record<string, number>, jobs.map((j) => ({
            key: `${j.shop_id}|${j.part}`, label: `${j.label} ${PART_NAME[j.part] ?? j.part}`,
            failed: !!j.error || (isInc(j) && !j.last?.finished), reason: j.error ? j.error.slice(0, 300) : "时间用完没跑完",
          })));
          const { error: saveErr } = await db.from("tts_sync_state").upsert(
            { shop_id: "_global", kind: "sync_fail", cursor: f.next, last_run_at: new Date().toISOString() }, { onConflict: "shop_id,kind" });
          alerts.push(...f.alerts);
          // 计数读写不了就退回「有报错就发」，不静默
          if (fsErr || saveErr) alerts.push(...jobs.filter((j) => j.error).map((j) => `${j.label} ${PART_NAME[j.part] ?? j.part}：${j.error.slice(0, 300)}`));
        }
        if (alerts.length) {
          await postFeishu("TikTok Shop 订单/结算入库：需处理", [
            ...alerts.slice(0, 30),
            ...(alerts.length > 30 ? [`……共 ${alerts.length} 条`] : []),
          ]);
        }
        return jsonRes({ ok: problems.length === 0, elapsed_ms: Date.now() - started, problems, alerts, report, db_usage: dbUsage });
      },
    },
  },
});

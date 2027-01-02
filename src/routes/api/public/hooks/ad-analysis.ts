// 投放分析接口（0102.864）。
// 页面（x-admin-passcode，需「投放分析」权限 material-performance 或管理员）：
//   {action:"query", start, end}   整页数据（库内按日期范围缓存，达人出单同步后才重算）
//   {action:"prefs"} / {action:"save_prefs", limits}   本账号的门槛
//   {action:"media", vids}         封面 / 播放地址，与达人出单同一个函数
// 定时（x-cron-key，pg_cron ad-auth-sheet 新加坡 08:13）：{dry_run?:true} → 需要授权素材写飞书「素材重新授权」，结果记进每日飞书日报。
import { createFileRoute } from "@tanstack/react-router";
import { analysisText, readPrefs, savePrefs, syncAuthSheet } from "@/lib/ad-analysis.server";
import { adminDb, checkCoPasscode, fetchMedia } from "@/lib/creator-orders.server";
import { isCronCaller } from "@/lib/cron-caller.server";
import { notice } from "@/lib/notice.server";
import { AUTH_SHEET } from "@/lib/auth-sheet";

const TAB = "material-performance";
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export const Route = createFileRoute("/api/public/hooks/ad-analysis")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const t0 = Date.now();
        const db = adminDb();
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        if (request.headers.get("x-cron-key")) {
          if (!(await isCronCaller(request))) return jsonRes({ error: "unauthorized" }, 401);
          try {
            const r = await syncAuthSheet(db, body.dry_run === true);
            if (!body.dry_run && r.appended) await notice({ job: "ad-auth-sheet", level: "warn", title: `素材需要重新授权：新增 ${r.appended} 条`, links: [{ text: "素材重新授权表", url: AUTH_SHEET.url }] }, db);
            return jsonRes({ elapsed_ms: Date.now() - t0, ok: true, ...r });
          } catch (e) {
            const m = (e as Error).message;
            await notice({ job: "ad-auth-sheet", level: "fail", title: `素材重新授权表写飞书失败：${m}` }, db);
            return jsonRes({ elapsed_ms: Date.now() - t0, ok: false, error: m }, 500);
          }
        }
        const err = await checkCoPasscode(db, request, TAB, "投放分析");
        if (err) return jsonRes({ error: err }, 401);
        let who = (request.headers.get("x-admin-name") ?? "").trim();
        try { who = decodeURIComponent(who); } catch { /* 原样 */ }
        who ||= "(root)";
        try {
          switch (body.action) {
            case "query": {
              if (!isDate(body.start) || !isDate(body.end)) return jsonRes({ error: "start / end 需为 YYYY-MM-DD" }, 400);
              return new Response(await analysisText(db, body.start, body.end), { headers: { "Content-Type": "application/json", "Server-Timing": `total;dur=${Date.now() - t0}` } });
            }
            case "prefs":
              return jsonRes(await readPrefs(db, who));
            case "save_prefs":
              await savePrefs(db, who, body.limits);
              return jsonRes({ ok: true });
            case "media": {
              const vids = (Array.isArray(body.vids) ? body.vids : []).filter((p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2).slice(0, 300).map(([a, b]) => [String(a), String(b)] as [string, string]);
              return jsonRes(await fetchMedia(db, vids, [], Date.now() + 15_000));
            }
            default:
              return jsonRes({ error: "未知 action" }, 400);
          }
        } catch (e) {
          return jsonRes({ error: (e as Error).message }, 500);
        }
      },
    },
  },
});

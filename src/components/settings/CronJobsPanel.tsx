// 设置 → 定时任务（1203.470，负责人 2026-12-03）：每天的 pg_cron 任务，按新加坡时间从早 8 点排起。
// 数据：服务端路由 /api/public/hooks/cron-overview → 库函数 cron_overview()（仅管理员）。
import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { getAdminName, getPasscode } from "@/lib/api";

type Job = {
  jobid: number;
  jobname: string;
  schedule: string;
  active: boolean;
  command: string;
  last_start: string | null;
  last_end: string | null;
  last_status: string | null;
  last_message: string | null;
  runs_48h: number;
  fails_48h: number;
  logged?: boolean;
  http?: { at: string; status: number | null; timed_out: boolean | null; error: string | null; content: string | null; expired: boolean } | null;
  http_fails_48h?: number;
};

/** 接口返回摘要：JSON 里有 error 就显示 error，否则 ok + 耗时 / 进度等少量字段 */
function summarize(content: string | null): { ok: boolean | null; text: string } {
  if (!content) return { ok: null, text: "" };
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    if (j.error) return { ok: false, text: String(j.error) };
    const keys = Object.entries(j).filter(([k, v]) => k !== "ok" && v != null && typeof v !== "object").slice(0, 4);
    return { ok: j.ok === false ? false : true, text: keys.map(([k, v]) => `${k}=${v}`).join(" · ") };
  } catch {
    return { ok: null, text: content.slice(0, 200) };
  }
}

/** 任务说明（未列出的按调用地址显示） */
const DESC: Record<string, string> = {
  "creator-orders-step": "达人出单：同步 GMV Max 素材 × 商品（今天每小时 / 昨天每 6 小时 / 前天 2 次）",
  "xinpin-u-10min": "飞书建联登记表：新品 / 产品推广 U 列回写",
  "gmv-max-monitor": "GMV MAX 监控规则：当天累计快照（每 30 分钟一轮，分步续跑）",
  "gmv-api-daily": "GMV 归因：接口取前一天素材数据 → 虚拟上传",
  "tts-daily-sync": "TikTok Shop 订单 / 财务入库",
  "authorize-daily": "素材授权：每日自动授权",
  "sea-inventory": "SEA 库存监控同步",
  "balance-alert": "账户余额预警：刷新余额 + 飞书卡片",
  "feishu-sync-nightly": "飞书同步：达人登记 / GMV 目标 / 站点交接 / 发样统计",
  "attribution-snapshot-nightly": "GMV 归因：每晚快照（最近第 1 个月）",
  "attribution-snapshot-nightly-2": "GMV 归因：每晚快照（最近第 2 个月）",
  "attribution-snapshot-nightly-3": "GMV 归因：每晚快照（最近第 3 个月）",
  "reviews-nightly": "评论：评分同步 + 差评提示",
  "tts-token-refresh": "TikTok Shop token 刷新",
};
const descOf = (j: Job) =>
  DESC[j.jobname] ??
  (j.command.match(/(?:hooks|functions\/v1)\/([\w-]+)/)?.[1] ?? j.command.slice(0, 60));

// ── cron（UTC）→ 新加坡时间（UTC+8）──
function field(f: string, lo: number, hi: number): Set<number> {
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const [rng, stepS] = part.split("/");
    const step = stepS ? Number(stepS) : 1;
    let a = lo,
      b = hi;
    if (rng !== "*") {
      const [x, y] = rng.split("-").map(Number);
      a = x;
      b = y ?? (stepS ? hi : x);
    }
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}
/** 一天内的触发时刻（新加坡时间，分钟数 0–1439）；日/月/周字段非 * 时另给提示 */
function fireTimes(schedule: string): { mins: number[]; note: string } {
  const p = schedule.trim().split(/\s+/);
  if (p.length < 5) return { mins: [], note: schedule };
  const ms = field(p[0], 0, 59),
    hs = field(p[1], 0, 23);
  const mins: number[] = [];
  for (const h of hs) for (const m of ms) mins.push((((h + 8) % 24) * 60 + m) % 1440);
  mins.sort((a, b) => a - b);
  const note = p[2] !== "*" || p[3] !== "*" || p[4] !== "*" ? `日/月/周：${p.slice(2).join(" ")}` : "";
  return { mins, note };
}
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** 从早 8 点起算的序位（8:00 = 0，次日 7:59 = 1439） */
const from8 = (m: number) => (m - 480 + 1440) % 1440;
function timeText(mins: number[]): string {
  if (!mins.length) return "—";
  if (mins.length <= 6) return [...mins].sort((a, b) => from8(a) - from8(b)).map(hhmm).join("、");
  const gaps = new Set(mins.slice(1).map((m, i) => m - mins[i]));
  if (mins.length >= 24 * 2 && gaps.size === 1) return `全天每 ${[...gaps][0]} 分钟`;
  const hours = new Set(mins.map((m) => Math.floor(m / 60)));
  if (hours.size === 24) return `全天每小时 ${mins.length / 24} 次（:${[...new Set(mins.map((m) => String(m % 60).padStart(2, "0")))].join(" :")}）`;
  const s = [...mins].sort((a, b) => from8(a) - from8(b));
  return `${hhmm(s[0])}–${hhmm(s[s.length - 1])} 共 ${mins.length} 次`;
}
const fmtTime = (s: string | null) =>
  s ? new Date(s).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Singapore", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";

export function CronJobsPanel() {
  const [jobs, setJobs] = React.useState<Job[] | null>(null);
  const [err, setErr] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const load = React.useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetch("/api/public/hooks/cron-overview", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
        body: "{}",
      });
      const j = (await res.json()) as { jobs?: Job[]; error?: string };
      if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
      setJobs(j.jobs ?? []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  React.useEffect(() => { load(); }, [load]);

  const rows = React.useMemo(
    () =>
      (jobs ?? [])
        .map((j) => {
          const { mins, note } = fireTimes(j.schedule);
          // 「全天」= 24 个小时都跑；只在某几个小时密集跑的（如 03:15–05:58）按首个时刻排（1203.478 修）
          const full = new Set(mins.map((m) => Math.floor(m / 60))).size === 24;
          return { j, mins, note, key: full ? -1 : mins.length ? Math.min(...mins.map(from8)) : 9999 };
        })
        .sort((a, b) => a.key - b.key || a.j.jobname.localeCompare(b.j.jobname)),
    [jobs],
  );

  return (
    <TooltipProvider delayDuration={120}>
      <div className="rounded-lg border">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="text-sm font-medium">定时任务</span>
          <Help label="定时任务说明" text={["时间 = 新加坡时间，从早 8 点排到次日 7:59；全天多次的排最前", "log = 接口实际返回：HTTP 状态 + 返回内容摘要（报错时显示报错）", "接口返回只保留约 6 小时，更早的只显示「已发出」", "未启动 = 定时器没能发起调用（多为数据库太忙）；接口失败 = 返回 4xx/5xx、超时或 ok=false", "后台任务（如归因快照）本身跑完与否看对应页面"]} />
          <Button size="sm" variant="outline" className="ml-auto h-7" onClick={load} disabled={loading} aria-label="刷新">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
        </div>
        {err ? (
          <div className="px-3 py-6 text-sm text-destructive">{err}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr className="[&>th]:whitespace-nowrap [&>th]:px-3 [&>th]:py-2 [&>th]:text-left [&>th]:font-medium">
                  <th className="w-10">序号</th>
                  <th>时间</th>
                  <th>内容</th>
                  <th>上次运行</th>
                  <th>上次运行 log</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ j, mins, note }, i) => {
                  const ok = j.last_status === "succeeded";
                  return (
                    <tr key={j.jobid} className={`border-t align-top [&>td]:px-3 [&>td]:py-1.5 ${j.active ? "" : "text-muted-foreground"}`}>
                      <td className="tabular-nums">{i + 1}</td>
                      <td className="whitespace-nowrap tabular-nums">
                        {timeText(mins)}
                        {note && <div className="text-[11px] text-muted-foreground">{note}</div>}
                      </td>
                      <td>
                        <div>{descOf(j)}{!j.active && <span className="ml-1 rounded bg-muted px-1 text-[11px]">已停用</span>}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{j.jobname}</div>
                      </td>
                      <td className="whitespace-nowrap tabular-nums">
                        {fmtTime(j.last_start)}
                        {j.last_start && j.last_end && <div className="text-[11px] text-muted-foreground">用时 {((Date.parse(j.last_end) - Date.parse(j.last_start)) / 1000).toFixed(1)}s</div>}
                      </td>
                      <td className="max-w-[30rem]">
                        {j.http && !j.http.expired ? (() => {
                          const sm = summarize(j.http.content);
                          const bad = j.http.timed_out || !!j.http.error || (j.http.status ?? 0) >= 400 || sm.ok === false;
                          return (
                            <>
                              <span className={bad ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}>
                                {j.http.timed_out ? "超时" : j.http.error ? "请求失败" : `HTTP ${j.http.status}`}{sm.ok === false ? " · 报错" : ""}
                              </span>
                              <span className="ml-2 text-[11px] text-muted-foreground tabular-nums">48h {j.runs_48h} 次{j.fails_48h ? ` · 未启动 ${j.fails_48h}` : ""}{j.http_fails_48h ? ` · 接口失败 ${j.http_fails_48h}` : ""}</span>
                              <div className={`truncate font-mono text-[11px] ${bad ? "text-destructive" : "text-muted-foreground"}`} title={j.http.error ?? j.http.content ?? ""}>
                                {j.http.error ?? sm.text ?? ""}
                              </div>
                            </>
                          );
                        })() : (
                          <>
                            <span className={ok ? "text-emerald-700 dark:text-emerald-400" : j.last_status ? "text-destructive" : "text-muted-foreground"}>
                              {ok ? "已发出" : j.last_status ?? "—"}
                            </span>
                            <span className="ml-2 text-[11px] text-muted-foreground tabular-nums">48h {j.runs_48h} 次{j.fails_48h ? ` · 未启动 ${j.fails_48h}` : ""}</span>
                            <div className="truncate text-[11px] text-muted-foreground" title={j.last_message ?? ""}>
                              {!j.logged ? "未接调用记录（命令不是单条 net.http_post，或未跑 migration 20261203200000）" : j.http?.expired ? "接口返回已过期（只保留约 6 小时）" : (j.last_message ?? "")}
                            </div>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={5} className="py-10 text-center text-muted-foreground">{loading ? "读取中…" : "没有任务"}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

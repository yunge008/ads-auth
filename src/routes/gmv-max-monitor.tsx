import * as React from "react";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { Download, Play, RefreshCw } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { getAdminName, getPasscode } from "@/lib/api";
import { ListingTitle } from "@/components/ListingTitle";
import { exportName } from "@/lib/exportName";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/gmv-max-monitor")({
  head: () => ({ meta: [{ title: "AR看板 - 投放" }] }),
  component: MonitorPage,
});

// GMV MAX监控规则（docs/GMV_MAX_MONITOR_PLAN.md）。只出预警 / 建议，不改广告。
type Alert = {
  rule: number;
  advertiser_id: string;
  campaign_id: string;
  campaign_name: string;
  pid: string;
  pid_more: number;
  title: string;
  sku: string;
  sku_feishu: string;
  vid: string;
  nick: string;
  handle: string;
  c: number;
  g: number;
  o: number;
  roi: number | null;
  bc?: number;
  bg?: number;
  bo?: number;
  share_c?: number;
  share_g?: number;
  threshold?: number;
  tag?: string;
};
type Group = {
  name: string;
  tier: string;
  pids: { pid: string; title: string; sku: string; from: string; c: number; roi: number | null }[];
  c: number;
  roi_min: number | null;
  roi_max: number | null;
  moved: number;
};
type Params = Record<string, number | string>;
type Resp = {
  country: string;
  error?: string;
  timezone?: string;
  today?: string;
  data_days?: string[];
  snaps?: { advertiser_id: string; now?: string; yday?: string; local?: string; error?: string | null }[];
  campaigns?: { total: number; enabled: number; info_missing: number };
  params: Params;
  countries: string[];
  alerts: Alert[];
  regroup: { advertiser_id: string; groups: Group[]; source_groups: { campaign_id: string; name: string; n: number }[]; days: number }[];
  coverage?: Record<string, number>;
};

async function api<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/public/hooks/gmv-max-monitor", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-admin-passcode": getPasscode(),
      "x-admin-name": encodeURIComponent(getAdminName()),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

const RULES: Record<number, { name: string; cls: string }> = {
  1: { name: "低ROI高消耗", cls: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300" },
  2: { name: "建议拆分", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" },
  3: { name: "建议合并", cls: "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  5: { name: "素材爆款", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" },
  6: { name: "素材衰退", cls: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300" },
  7: { name: "建议加热", cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300" },
};

const f = (n: number | null | undefined, dp = 2) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: dp });
const chg = (a: number, b?: number) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / b) * 100)}%` : "");

const Help = ({ text }: { text: string[] }) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        type="button"
        aria-label={`说明：${text.join("；")}`}
        className="ml-1 inline-grid h-[15px] w-[15px] place-items-center rounded-full border border-muted-foreground text-[10px] text-muted-foreground"
      >
        ?
      </button>
    </TooltipTrigger>
    <TooltipContent className="max-w-72 text-xs">
      <ul className="list-disc space-y-0.5 pl-3">{text.map((t) => <li key={t}>{t}</li>)}</ul>
    </TooltipContent>
  </Tooltip>
);

/** 对比列：每条规则看的数字不同 */
function detail(a: Alert) {
  switch (a.rule) {
    case 1:
      return `ROI ${f(a.roi)} < ${f(a.threshold)} · ${a.tag ?? ""}`;
    case 2:
      return `${a.tag ? `${a.tag} · ` : ""}花费占 ${f(a.share_c, 0)}% · GMV 占 ${f(a.share_g, 0)}%（门槛 ${f(a.threshold, 0)}%）`;
    case 3:
      return `每天 < ${f(a.threshold)} · ${a.tag ?? ""}`;
    case 5:
    case 6:
      return a.tag
        ? a.tag
        : `昨同时段 花费 ${f(a.bc)} ${chg(a.c, a.bc)} · GMV ${f(a.bg)} ${chg(a.g, a.bg)} · 单 ${f(a.bo, 0)} ${chg(a.o, a.bo)}`;
    case 7:
      return a.tag ?? "";
    default:
      return "";
  }
}

// 导出防公式注入：= + - @ 开头的文本前加 '
const safe = (v: unknown) => (typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : v);

function MonitorPage() {
  const isAdmin = useIsAdmin(); // 1221.713：刷新 / 回补 / 保存只给管理员
  const [tab, setTab] = React.useState<"alerts" | "regroup" | "set" | "help">("alerts");
  const [country, setCountry] = React.useState("MX-AR");
  const [data, setData] = React.useState<Resp | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [running, setRunning] = React.useState("");
  const [rule, setRule] = React.useState<number | 0>(0);
  const [draft, setDraft] = React.useState<Params | null>(null);
  const [countriesText, setCountriesText] = React.useState("");

  const load = React.useCallback(
    async (params?: Params) => {
      setLoading(true);
      setErr("");
      try {
        const r = await api<Resp>({ action: "compute", country, params });
        setData(r);
        if (!params) {
          setDraft(r.params);
          setCountriesText(r.countries.join(","));
        }
        if (r.error) toast.error(r.error);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [country],
  );
  React.useEffect(() => {
    void load();
  }, [load]);

  const runNow = async () => {
    let cursor = 0;
    try {
      for (;;) {
        setRunning(`抓取中 ${cursor}…`);
        const r = await api<{ next: number | null; total: number; report: { step: string; ok: boolean; error?: string }[] }>({ action: "run_step", cursor });
        for (const x of r.report) if (!x.ok) toast.error(`${x.step}：${x.error}`);
        if (r.next == null) break;
        cursor = r.next;
        setRunning(`抓取中 ${cursor}/${r.total}`);
      }
      toast.success("已抓取");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRunning("");
    }
  };

  const backfill = async (n: number) => {
    const today = data?.today;
    if (!today) return;
    const days = Array.from({ length: n }, (_, i) =>
      new Date(Date.parse(`${today}T00:00:00Z`) - (n - i) * 86400_000).toISOString().slice(0, 10),
    );
    let cursor = 0;
    try {
      for (;;) {
        setRunning(`回补中 ${cursor}…`);
        const r = await api<{ next: number | null; total: number; report: { advertiser: string; day: string; error?: string }[] }>({ action: "backfill_step", country, days, cursor });
        for (const x of r.report) if (x.error) toast.error(`${x.advertiser} ${x.day}：${x.error}`);
        if (r.next == null) break;
        cursor = r.next;
        setRunning(`回补中 ${cursor}/${r.total}`);
      }
      toast.success(`已回补 ${days[0]} ~ ${days[days.length - 1]}`);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRunning("");
    }
  };

  const save = async () => {
    try {
      await api({ action: "settings", params: draft, countries: countriesText.split(/[,，\s]+/).filter(Boolean) });
      toast.success("已保存");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const alerts = data?.alerts ?? [];
  const shown = rule ? alerts.filter((a) => a.rule === rule) : alerts;
  // 分页（全站规范 12-19 / 12-24）：原为整表滚动
  const pg = usePagedRows(shown, { fallbackRow: 41, reset: [rule, data] });
  const counts = new Map<number, number>();
  for (const a of alerts) counts.set(a.rule, (counts.get(a.rule) ?? 0) + 1);

  const exportXlsx = () => {
    const rows = shown.map((a) => ({
      规则: RULES[a.rule]?.name ?? a.rule,
      广告组名称: a.campaign_name,
      广告组ID: a.campaign_id,
      PID: a.pid,
      其他商品数: a.pid_more || "",
      listing名称: a.title,
      SKU: a.sku,
      飞书表SKU: a.sku_feishu,
      VID: a.vid,
      达人昵称: a.nick,
      达人用户名: a.handle,
      花费: a.c,
      GMV: a.g,
      订单: a.o,
      ROI: a.roi == null ? "" : Number(a.roi.toFixed(2)),
      对比: detail(a),
    }));
    const groups = (data?.regroup ?? []).flatMap((r) =>
      r.groups.flatMap((g) => g.pids.map((p) => ({ 广告户: r.advertiser_id, 建议组: g.name, PID: p.pid, listing名称: p.title, SKU: p.sku, 现所在组: p.from, 花费: p.c, ROI: p.roi == null ? "" : Number(p.roi.toFixed(2)) }))),
    );
    const clean = <T extends Record<string, unknown>>(xs: T[]) => xs.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, safe(v)])));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(clean(rows)), "预警");
    if (groups.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(clean(groups)), "重分组建议");
    XLSX.writeFile(wb, exportName(`GMV_MAX监控_${country}_${(data?.snaps?.[0]?.local ?? data?.today ?? "").replace(/[: ]/g, "")}.xlsx`));
  };

  const snap = data?.snaps?.[0];
  const tabBtn = (t: typeof tab, label: string) => (
    <button
      key={t}
      type="button"
      onClick={() => setTab(t)}
      className={`-mb-px border-b-2 px-0.5 pb-2 pt-1 text-sm ${tab === t ? "border-primary font-medium" : "border-transparent text-muted-foreground"}`}
    >
      {label}
    </button>
  );
  const chip = (on: boolean) =>
    `h-6 rounded-full border px-2.5 text-xs ${on ? "border-primary bg-primary/10 font-medium text-primary" : "bg-background hover:bg-muted"}`;
  const th = "whitespace-nowrap px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-1 align-top";

  return (
    <TooltipProvider delayDuration={150}>
      <div className="mx-auto grid max-w-[1760px] gap-3 p-4">
        <PageLoading show={loading || !!running} text={running ? `${running.replace(/…$/, "")}，请稍后…` : undefined} error={err} onRetry={() => void load()} />
        <div className={`flex flex-wrap items-end gap-5 border-b ${ABOVE_MASK}`}>
          {tabBtn("alerts", `预警${alerts.length ? ` ${alerts.length}` : ""}`)}
          {tabBtn("regroup", "重分组")}
          {tabBtn("set", "设置")}
          {tabBtn("help", "说明")}
          <div className="ml-auto flex items-center gap-2 pb-1.5 text-xs text-muted-foreground">
            <select aria-label="站点" className="h-7 rounded border bg-background px-1 text-xs" value={country} onChange={(e) => setCountry(e.target.value)}>
              {(data?.countries?.length ? data.countries : ["MX-AR"]).map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <span title={data?.timezone ?? ""}>
              {snap?.local ? `当地 ${snap.local}` : "无快照"}
              {snap?.now && !snap?.yday ? " · 缺昨天同时段" : ""}
              {snap?.error ? ` · ${snap.error}` : ""}
            </span>
            <button type="button" aria-label="重新计算" onClick={() => load()} disabled={loading} className="grid h-7 w-7 place-items-center rounded border hover:bg-muted">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button type="button" onClick={runNow} disabled={!!running || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} className="flex h-7 items-center gap-1 rounded border px-2 hover:bg-muted">
              <Play className="h-3.5 w-3.5" />
              {running || "立即抓取"}
            </button>
            <button type="button" aria-label="导出 Excel" onClick={exportXlsx} disabled={!alerts.length} className="grid h-7 w-7 place-items-center rounded border hover:bg-muted">
              <Download className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {tab === "alerts" && (
          <>
            <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label="规则">
              <button type="button" className={chip(rule === 0)} onClick={() => setRule(0)}>
                全部 {alerts.length}
              </button>
              {[1, 2, 3, 5, 6, 7].map((r) => (
                <button key={r} type="button" className={chip(rule === r)} onClick={() => setRule(r)}>
                  {RULES[r].name} {counts.get(r) ?? 0}
                </button>
              ))}
            </div>
            <div ref={pg.wrapRef} className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs">
                <thead className="bg-muted/60">
                  <tr>
                    <th className={th}>规则</th>
                    <th className={th}>广告组</th>
                    <th className={th}>PID</th>
                    <th className={th}>listing</th>
                    <th className={th}>
                      SKU
                      <Help text={["接口第一个 SKU，取 AR/NE+数字", "与飞书「SKU匹配表-TK」该 PID 第一行不同 → 标红并显示飞书值"]} />
                    </th>
                    <th className={th}>VID</th>
                    <th className={th}>昵称 / 用户名</th>
                    <th className={`${th} text-right`}>花费</th>
                    <th className={`${th} text-right`}>GMV</th>
                    <th className={`${th} text-right`}>订单</th>
                    <th className={`${th} text-right`}>ROI</th>
                    <th className={th}>
                      对比
                      <Help text={["①⑤⑥ 今天截至此刻（广告户时区）", "⑤⑥ 对比 = 昨天同一时刻的累计", "②③⑦ 完整日，PID 归到现在所在的启用组"]} />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pg.rows.map((a, i) => (
                    <tr key={pg.offset + i} className="border-t hover:bg-muted/30">
                      <td className={td}>
                        <span className={`whitespace-nowrap rounded px-1.5 py-px ${RULES[a.rule]?.cls ?? ""}`}>{RULES[a.rule]?.name}</span>
                      </td>
                      <td className={td}>
                        <div className="max-w-56 truncate" title={a.campaign_name}>{a.campaign_name}</div>
                        <div className="text-[11px] text-muted-foreground tabular-nums">{a.campaign_id}</div>
                      </td>
                      <td className={`${td} tabular-nums`}>
                        {a.pid}
                        {a.pid_more ? <span className="text-muted-foreground"> +{a.pid_more}</span> : null}
                      </td>
                      <td className={td}>
                        <div className="max-w-64 truncate" title={a.title}><ListingTitle title={a.title} /></div>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>
                        {a.sku}
                        {a.sku_feishu && a.sku && a.sku !== a.sku_feishu ? (
                          <span className="ml-1 text-red-600" title="飞书表第一行 SKU">≠{a.sku_feishu}</span>
                        ) : !a.sku && a.sku_feishu ? (
                          <span className="text-muted-foreground">{a.sku_feishu}</span>
                        ) : null}
                      </td>
                      <td className={`${td} tabular-nums`}>{a.vid}</td>
                      <td className={td}>
                        <div className="max-w-40 truncate" title={a.nick}>{a.nick}</div>
                        {a.handle && <div className="text-[11px] text-muted-foreground">@{a.handle}</div>}
                      </td>
                      <td className={`${td} text-right tabular-nums`}>{f(a.c)}</td>
                      <td className={`${td} text-right tabular-nums`}>{f(a.g)}</td>
                      <td className={`${td} text-right tabular-nums`}>{f(a.o, 0)}</td>
                      <td className={`${td} text-right tabular-nums`}>{f(a.roi)}</td>
                      <td className={`${td} whitespace-nowrap text-muted-foreground`}>{detail(a)}</td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={12} className="p-6 text-center text-muted-foreground">
                        {loading ? "" : err ? "读取失败" : "无"}
                      </td>
                    </tr>
                  )}
                  <PadRows n={pg.pad} cols={12} h={pg.rowHeight} className="border-t" />
                </tbody>
              </table>
            </div>
            <PagerBar {...pg.nav} info={`共 ${shown.length} 条`} />
          </>
        )}

        {tab === "regroup" && (
          <div className="grid gap-4">
            {(data?.regroup ?? []).map((r) => (
              <div key={r.advertiser_id} className="grid gap-2">
                <div className="text-xs text-muted-foreground">
                  户 {r.advertiser_id} · 参与 {r.source_groups.map((s) => `${s.name}(${s.n})`).join("、")} · 近 {r.days} 天
                </div>
                <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                  {r.groups.map((g) => (
                    <div key={g.name + g.pids[0]?.pid} className="rounded-lg border bg-card">
                      <div className="flex items-baseline gap-2 border-b px-3 py-1.5 text-sm">
                        <b>{g.name}</b>
                        <span className="text-xs text-muted-foreground">
                          {g.pids.length} 个 · 花费 {f(g.c)} · 需移动 {g.moved}
                        </span>
                      </div>
                      <table className="w-full text-xs">
                        <tbody>
                          {g.pids.map((p) => (
                            <tr key={p.pid} className="border-t first:border-t-0">
                              <td className="px-2 py-0.5 tabular-nums">{p.pid}</td>
                              <td className="px-2 py-0.5">{p.sku}</td>
                              <td className="max-w-48 truncate px-2 py-0.5 text-muted-foreground" title={p.title}><ListingTitle title={p.title} /></td>
                              <td className="max-w-32 truncate px-2 py-0.5 text-muted-foreground" title={p.from}>{p.from}</td>
                              <td className="px-2 py-0.5 text-right tabular-nums">{f(p.c)}</td>
                              <td className="px-2 py-0.5 text-right tabular-nums">{f(p.roi)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {!data?.regroup?.length && <div className="p-6 text-center text-sm text-muted-foreground">没有商品数 ≥ {String(data?.params?.r4_min_group ?? 6)} 的启用组</div>}
          </div>
        )}

        {tab === "set" && draft && (
          <div className="grid max-w-4xl gap-4 text-sm">
            <label className="flex items-center gap-2">
              <span className="w-28 text-muted-foreground">站点</span>
              <input className="h-8 w-64 rounded border bg-background px-2" value={countriesText} onChange={(e) => setCountriesText(e.target.value)} />
            </label>
            {(
              [
                ["① 低ROI高消耗", [["r1_window", "窗口天数（0=今天截至此刻）"], ["r1_mode", "阈值方式"], ["r1_pct", "目标ROI ×%"], ["r1_roi", "固定ROI"], ["r1_cost", "花费 >"]]],
                ["② 建议拆分", [["r2_days", "近N天"], ["r2_big_n", "组内品数 ≥"], ["r2_share", "时占比 ≥%"], ["r2_share_small", "不足时占比 ≥%"], ["r2_min_cost", "组花费 ≥"]]],
                ["③ 建议合并", [["r3_days", "连续N天"], ["r3_cost", "每天花费 <"]]],
                ["④ 重分组", [["r4_days", "近N天"], ["r4_min_group", "组内商品 ≥"], ["r4_size_min", "每组最少"], ["r4_size_max", "每组最多"], ["r4_low_cost", "近N天花费 < 进低消耗池"], ["r4_tiers", "消耗分档"]]],
                ["⑤ 素材爆款", [["r5_pct", "比昨天同时段 +%"], ["r5_min_orders", "今天订单 ≥"], ["r5_min_cost", "或花费 ≥"]]],
                ["⑥ 素材衰退", [["r6_pct", "比昨天同时段 −%"], ["r6_min_base_orders", "昨天同时段订单 ≥"]]],
                ["⑦ 建议加热", [["r7_days", "近N天"], ["r7_roi", "ROI ≥"], ["r7_cost_min", "花费 ≥"], ["r7_cost_max", "花费 ≤"], ["r7_min_orders", "订单 ≥"]]],
              ] as [string, [string, string][]][]
            ).map(([title, fields]) => (
              <fieldset key={title} className="rounded-lg border p-3">
                <legend className="px-1 text-xs font-medium">{title}</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {fields.map(([k, label]) =>
                    k === "r1_mode" ? (
                      <label key={k} className="flex items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground">{label}</span>
                        <select className="h-7 rounded border bg-background px-1" value={String(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}>
                          <option value="target">组目标ROI ×%</option>
                          <option value="fixed">固定ROI</option>
                        </select>
                      </label>
                    ) : (
                      <label key={k} className="flex items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground">{label}</span>
                        <input type="number" min={0} step="any" className="h-7 w-20 rounded border bg-background px-1.5 tabular-nums" value={String(draft[k] ?? "")} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />
                      </label>
                    ),
                  )}
                </div>
              </fieldset>
            ))}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={save} disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} className="h-8 rounded bg-primary px-4 text-primary-foreground disabled:opacity-60">保存</button>
              <button type="button" onClick={() => { void load(draft).then(() => setTab("alerts")); }} className="h-8 rounded border px-4 hover:bg-muted">试算（不保存）</button>
              <span className="mx-2 border-l" />
              <button type="button" disabled={!!running || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => backfill(14)} className="h-8 rounded border px-4 hover:bg-muted">
                回补近 14 天
              </button>
              <Help text={["已有完整日：" + (data?.data_days?.length ? `${data.data_days[0]} ~ ${data.data_days[data.data_days.length - 1]}（${data.data_days.length} 天）` : "无"), "③④⑦ 需要足够天数", "写入达人出单同一张日表（含换户前旧户）"]} />
            </div>
          </div>
        )}

        {tab === "help" && (
          <div className="grid max-w-3xl gap-3 text-sm">
            <details>
              <summary className="cursor-pointer font-medium">口径</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>只出预警 / 建议，不改 TikTok 广告</li>
                <li>自动监控已停，历史快照只反映抓取时的情况</li>
                <li>日期、时刻 = 广告户时区；金额 = 广告户币种</li>
                <li>ROI = GMV ÷ 花费；GMV、订单含自然流量（GMV Max 报表口径）</li>
                <li>完整日数据 = 达人出单日表（站点内全部广告户合计）</li>
                <li>只看启用组；全店组参与 ①②（不在任何指定商品组的 PID 归全店组），不参与 ③④</li>
                <li>昵称：Shop 接口 → 广告后台导出表（归因上传）兜底</li>
                <li>SKU：商品详情接口第一个 SKU；飞书表第一行不同标红</li>
              </ul>
            </details>
            <details>
              <summary className="cursor-pointer font-medium">规则</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                <li>① 组：花费 &gt; 阈值 且 ROI &lt; 组目标 ROI × % 或固定值</li>
                <li>② 组内 PID：花费占比 或 GMV 占比 ≥ 40%（组内 ≥5 个品）/ ≥ 80%（2–4 个品）；组花费 ≥ 下限</li>
                <li>③ 单品组（组里只有 1 个 PID）：连续 N 个完整日每天花费 &lt; X</li>
                <li>④ 户：商品数 ≥ 下限的组合并后，按花费分档、档内按 ROI 排序切块</li>
                <li>⑤ 素材：花费 / GMV / 订单任一 ≥ 昨天同时段 ×(1+%)；昨天为 0 标出</li>
                <li>⑥ 素材：订单或 GMV ≤ 昨天同时段 ×(1−%)</li>
                <li>⑦ 素材：近 N 天 ROI ≥ X、花费在区间内、订单 ≥ 下限；已列爆款的不重复</li>
              </ul>
            </details>
            {data?.coverage && (
              <details>
                <summary className="cursor-pointer font-medium">字段覆盖</summary>
                <pre className="mt-2 text-xs text-muted-foreground">{JSON.stringify({ campaigns: data.campaigns, coverage: data.coverage, snaps: data.snaps }, null, 2)}</pre>
              </details>
            )}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

import * as React from "react";
import { Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateRangePicker } from "@/components/DateRangePicker";
import { BlockLoading, LoadingText, PageLoading } from "@/components/Loading";
import { roleOf, useCurrentAccount } from "@/lib/account";
import { sgToday, shiftDay } from "@/lib/date-range";
import {
  add, daysTo, groupBy, hub, KIND, pct, sgDay, siteList, usd, whoText, zero,
  type Combo, type CommLine, type CommRes, type CommShop, type Group, type GroupBy, type Kind, type Plan, type PlansRes, type TcSet, type VidRow,
} from "@/lib/outreachHub";
import { CommRules } from "@/components/outreach/CommRules";
import { Help, HubTable, saveXlsx, Select, SEL, SubTabs, SyncStatus, Two, type Col } from "@/components/outreach/HubParts";

/** 定向计划（第 3 步，1223.744）：只看不改 TikTok。按商品 / 按达人两种切法同一批订单行，合计相等 */
type View = "plan" | "pid" | "handle" | "plans" | "comm" | "set";
const UNOWNED = "未归属", UNSET = "未登记";
const SRC: Record<Plan["creator_src"], string> = { name: "计划名写了姓名", alias: "计划名简称", site: "该站点只有一位负责人", manual: "管理员指定", none: "计划名认不出" };

export function PlansPanel() {
  const level = roleOf(useCurrentAccount()), admin = level === "admin";
  const yesterday = shiftDay(sgToday(), -1);
  const [view, setView] = React.useState<View>("plan");
  const [from, setFrom] = React.useState(() => shiftDay(yesterday, -29));
  const [to, setTo] = React.useState(yesterday);
  const [site, setSite] = React.useState("");
  const [bd, setBd] = React.useState("");
  const [kind, setKind] = React.useState("");
  const [q, setQ] = React.useState("");
  const [res, setRes] = React.useState<PlansRes | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [staff, setStaff] = React.useState<string[]>([]);

  const load = React.useCallback(async () => {
    setBusy(true);
    setErr("");
    try {
      setRes(await hub<PlansRes>("plans", { from, to }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [from, to]);
  React.useEffect(() => { void load(); }, [load]);
  React.useEffect(() => { if (admin) hub<{ staff: string[] }>("settings_get").then((r) => setStaff(r.staff)).catch(() => setStaff([])); }, [admin]);

  const d = React.useMemo(() => {
    const sites = res?.sites ?? {}, plans = new Map((res?.plans ?? []).map((p) => [p.tc_id, p]));
    return { sites, plans, bdOf: new Map((res?.plans ?? []).map((p) => [p.tc_id, p.creator_bd])), sku: res?.sku ?? {} };
  }, [res]);
  const siteOf = (shop: string) => d.sites[shop] ?? shop;
  const planName = React.useCallback((r: Combo) => (r[1] === "TC" ? d.plans.get(r[2])?.name || `计划 ${r[2]}` : r[1] === "TAP" ? `TAP ${r[2]}` : KIND[r[1]]), [d]);

  // 筛选只减少订单行；商品 / 达人两张表都从同一批行汇总
  const rows = React.useMemo(() => {
    const t = q.trim().toLowerCase().replace(/^@/, "");
    return (res?.rows ?? []).filter((r) => (!site || (d.sites[r[0]] ?? r[0]) === site)
      && (view === "plan" ? r[1] === "TC" : !kind || KIND[r[1]] === kind)
      && (!bd || (r[5] || UNOWNED) === bd || (r[1] === "TC" && (d.bdOf.get(r[2]) || UNSET) === bd))
      && (!t || r[4].includes(t) || r[3].includes(t) || (d.sku[r[3]] ?? "").toLowerCase().includes(t) || planName(r).toLowerCase().includes(t)));
  }, [res, d, site, kind, bd, q, planName, view]);
  const samples = React.useMemo(() => {
    if (!site && !kind && !bd && !q.trim()) return res?.samples ?? [];
    const hs = new Set(rows.map((r) => `${r[0]}|${r[4]}`));
    return (res?.samples ?? []).filter((s) => hs.has(`${s[0]}|${s[2]}`));
  }, [res, rows, site, kind, bd, q]);
  const groups = React.useMemo(() => (view === "handle" ? groupBy(rows, samples, "handle") : view === "pid" ? groupBy(rows, samples, "pid") : view === "plan" ? groupBy(rows, samples, "plan") : []), [rows, samples, view]);
  const sum = React.useMemo(() => rows.reduce(add, zero()), [rows]);

  const planRows = React.useMemo(() => {
    const by = new Map<string, ReturnType<typeof zero>>();
    for (const r of res?.rows ?? []) if (r[1] === "TC") by.set(r[2], add(by.get(r[2]) ?? zero(), r));
    const t = q.trim().toLowerCase();
    return (res?.plans ?? []).filter((p) => (!site || (d.sites[p.shop_id] ?? p.shop_id) === site) && (!bd || (p.creator_bd || UNSET) === bd)
      && (!t || p.name.toLowerCase().includes(t) || p.tc_id.includes(t))).map((p) => ({ ...p, sum: by.get(p.tc_id) ?? zero() }));
  }, [res, d, site, bd, q]);

  const sites = siteList(d.sites, [...(res?.rows ?? []).map((r) => r[0]), ...(res?.plans ?? []).map((p) => p.shop_id)]);
  const bds = [...new Set([...(res?.rows ?? []).map((r) => r[5] || UNOWNED), ...(res?.plans ?? []).map((p) => p.creator_bd || UNSET)])].sort((a, b) => a.localeCompare(b, "zh"));
  const badDays = res?.days ?? [];

  function exportRows() {
    const range = `${from}_${to}`;
    const line = (r: Combo) => ({
      站点: siteOf(r[0]), 计划类型: KIND[r[1]], 计划: planName(r), 计划ID: r[2], 计划建立人: r[1] === "TC" ? d.bdOf.get(r[2]) || UNSET : "", 商品ID: r[3], 款号: d.sku[r[3]] ?? "", 达人: r[4], 归属: r[5] || UNOWNED,
      订单行: r[6], 有效订单行: r[7], 件数: r[8], GMV_USD: r[9], 计佣金额_USD: r[10], 自然佣金_USD: r[11], 广告佣金_USD: r[12], 两种佣金都有的行: r[13],
    });
    const sumLine = (g: Group) => ({
      订单行: g.sum.n, 有效订单行: g.sum.ok, 件数: g.sum.qty, GMV_USD: +g.sum.gmv.toFixed(2), 佣金_USD: +g.sum.comm.toFixed(2), 佣金率: pct(g.sum.comm, g.sum.base), 寄样: g.samples,
    });
    if (view === "plans") {
      saveXlsx(`定向计划_${sgToday()}`, { 计划: planRows.map((p) => ({ 站点: siteOf(p.shop_id), 计划: p.name, 计划ID: p.tc_id, 建立人: p.creator_bd || UNSET, 识别方式: SRC[p.creator_src], 开始: sgDay(p.start_at), 结束: sgDay(p.end_at), 邀请达人: p.invited ?? "", 已挂车: p.showcase ?? "", 已发内容: p.content ?? "", 商品数: p.products ?? "", 有效订单行: p.sum.ok, GMV_USD: +p.sum.gmv.toFixed(2) })) });
      return;
    }
    if (view === "plan") {
      saveXlsx(`定向计划_按定向计划_${range}`, {
        汇总: groups.map((g) => { const { 寄样: _, ...s } = sumLine(g), p = d.plans.get(g.id); return { 站点: siteOf(g.shop), 计划: planName(g.rows[0]), 计划ID: g.id, 建立人: p?.creator_bd || UNSET, 结束: sgDay(p?.end_at), 出单商品数: g.pids.size, 出单达人数: g.others.size, 归属: [...g.owners].join("、"), ...s }; }),
        明细: rows.map(line),
      });
      return;
    }
    const pid = view === "pid";
    saveXlsx(`定向计划_${pid ? "按商品" : "按达人"}_${range}`, {
      汇总: groups.map((g) => ({ 站点: siteOf(g.shop), ...(pid ? { 款号: d.sku[g.id] ?? "", 商品ID: g.id } : { 达人: g.id }), 定向计划数: g.plans.size, [pid ? "达人数" : "商品数"]: g.others.size, 归属: [...g.owners].join("、"), ...sumLine(g) })),
      明细: rows.map(line),
    });
  }

  const money: Col<Group>[] = [
    { k: "ok", title: "有效订单", w: "9%", right: true, sort: (g) => g.sum.ok, cell: (g) => <Two a={g.sum.ok.toLocaleString("en-US")} b={g.sum.n > g.sum.ok ? `取消/全退 ${g.sum.n - g.sum.ok}` : ""} /> },
    { k: "gmv", title: "GMV", w: "9%", right: true, sort: (g) => g.sum.gmv, cell: (g) => usd(g.sum.gmv) },
    { k: "comm", title: "预计佣金", w: "10%", right: true, sort: (g) => g.sum.comm, cell: (g) => <Two a={usd(g.sum.comm)} b={pct(g.sum.comm, g.sum.base)} /> },
    { k: "samples", title: "寄样", w: "6%", right: true, sort: (g) => g.samples, cell: (g) => g.samples || "—" },
  ];
  const owners = (g: Group) => <span className="line-clamp-2" title={[...g.owners].join("、")}>{[...g.owners].join("、") || <span className="text-muted-foreground">{UNOWNED}</span>}</span>;
  const pidCols: Col<Group>[] = [
    { k: "site", title: "站点", w: "6%", sort: (g) => siteOf(g.shop), cell: (g) => siteOf(g.shop) },
    { k: "id", title: "商品", cell: (g) => <Two a={<span className="font-medium">{d.sku[g.id] ?? "未匹配款号"}</span>} b={<span className="select-all">{g.id}</span>} /> },
    { k: "plans", title: "定向计划", w: "9%", right: true, sort: (g) => g.plans.size, cell: (g) => g.plans.size || "—" },
    { k: "others", title: "出单达人", w: "9%", right: true, sort: (g) => g.others.size, cell: (g) => g.others.size || "—" },
    { k: "owners", title: "归属", w: "16%", cell: owners }, ...money,
  ];
  const planCols: Col<Group>[] = [
    { k: "site", title: "站点", w: "6%", sort: (g) => siteOf(g.shop), cell: (g) => siteOf(g.shop) },
    { k: "id", title: "计划", cell: (g) => <Two title={planName(g.rows[0])} a={<span className="font-medium">{planName(g.rows[0])}</span>} b={<span className="select-all">{g.id}</span>} /> },
    { k: "bd", title: "建立人", w: "9%", sort: (g) => d.bdOf.get(g.id) ?? "", cell: (g) => d.bdOf.get(g.id) || <span className="text-muted-foreground">{UNSET}</span> },
    { k: "pids", title: "出单商品", w: "9%", right: true, sort: (g) => g.pids.size, cell: (g) => g.pids.size || "—" },
    { k: "others", title: "出单达人", w: "9%", right: true, sort: (g) => g.others.size, cell: (g) => g.others.size || "—" },
    { k: "owners", title: "归属", w: "14%", cell: owners }, ...money.filter((c) => c.k !== "samples"),
  ];
  const handleCols: Col<Group>[] = [
    { k: "site", title: "站点", w: "6%", sort: (g) => siteOf(g.shop), cell: (g) => siteOf(g.shop) },
    { k: "id", title: "达人", cell: (g) => <span className="font-medium">{g.id ? `@${g.id}` : "订单没给达人名"}</span> },
    { k: "plans", title: "定向计划", w: "9%", right: true, sort: (g) => g.plans.size, cell: (g) => g.plans.size || "—" },
    { k: "others", title: "出单商品", w: "9%", right: true, sort: (g) => g.others.size, cell: (g) => g.others.size || "—" },
    { k: "owners", title: "归属", w: "16%", cell: owners }, ...money,
  ];

  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <SubTabs label="定向计划视图" value={view} onChange={(v) => setView(v as View)}
          items={[["plan", "按定向计划"], ["pid", "按商品"], ["handle", "按达人"], ["plans", "计划到期"], ...(level === "user" ? [] : [["comm", "佣金核对"] as [string, string]]), ["set", "设置"]]} />
        <SyncStatus admin={admin} onDone={() => void load()} />
      </div>
      {view !== "set" && view !== "comm" && (
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePicker className="h-9" start={from} end={to} max={yesterday} onChange={(s, e) => { setFrom(s); setTo(e); }} />
          <Select label="站点" value={site} onChange={setSite} options={sites} all="全部站点" />
          <>
            {!res?.own_only && <Select label="BD" value={bd} onChange={setBd} options={bds} all="全部 BD" />}
            {view !== "plans" && view !== "plan" && <Select label="计划类型" value={kind} onChange={setKind} options={Object.values(KIND)} all="全部类型" />}
            <Input aria-label="搜索" placeholder={view === "plans" ? "计划名 / ID" : "达人 / 款号 / 商品 ID / 计划名"} value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
            <Button size="sm" variant="outline" className="h-9" onClick={exportRows} disabled={!res} aria-label="导出"><Download className="h-4 w-4" /></Button>
          </>
          <Button size="sm" variant="outline" className="h-9" onClick={() => void load()} disabled={busy} aria-label="刷新"><RotateCw className="h-4 w-4" /></Button>
          <Help text={[
            "来源：TikTok 联盟订单 + 定向计划接口 · 每天新加坡 08:00–08:58 同步，截到昨天",
            "一个订单行只算一次；按商品、按达人合计相等；按定向计划只含走定向计划的订单",
            "归属 = 出单当天该达人的归属人",
            "「计划 A · 归属 B」= 订单走 A 建的计划，但达人归 B",
            "公开计划 = 订单没带定向计划；TAP = 机构计划",
            "有效订单 = 去掉取消、全退",
            "预计佣金 = 计佣金额 × 佣金率；自然、广告都有时只算自然",
            "寄样 = 期内寄出的样品单（按达人 + 商品，不分计划）",
            "GMV 按设置里的汇率换成美元",
          ]} />
          {res && view !== "plans" && (
            <span className="ml-auto text-sm tabular-nums">
              有效订单 {sum.ok.toLocaleString("en-US")} · GMV {usd(sum.gmv)} · 佣金 {usd(sum.comm)}（{pct(sum.comm, sum.base)}）
              {!!badDays.length && <span className="ml-2 text-red-700" title={badDays.map((x) => `${siteOf(x[0])} ${x[1]}：接口 ${x[2] ?? "—"} 行 / 入库 ${x[3] ?? "—"} 行`).join("\n")}>{badDays.length} 天订单数对不上</span>}
              {!!res.total?.no_rate && <span className="ml-2 text-red-700" title="该币种没有汇率，GMV 没有计入">{res.total.no_rate} 行缺汇率</span>}
            </span>
          )}
        </div>
      )}
      {view === "plan" && <HubTable key="plan" cols={planCols} rows={groups} rowKey={(g) => g.key} initSort="gmv" empty={busy ? "" : "无出单"}
        expand={(g) => <Combos g={g} by="plan" from={from} to={to} planName={planName} bdOf={d.bdOf} sku={d.sku} />} />}
      {view === "pid" && <HubTable key="pid" cols={pidCols} rows={groups} rowKey={(g) => g.key} initSort="gmv" empty={busy ? "" : "无出单"}
        expand={(g) => <Combos g={g} by="pid" from={from} to={to} planName={planName} bdOf={d.bdOf} sku={d.sku} />} />}
      {view === "handle" && <HubTable key="handle" cols={handleCols} rows={groups} rowKey={(g) => g.key} initSort="gmv" empty={busy ? "" : "无出单"}
        expand={(g) => <Combos g={g} by="handle" from={from} to={to} planName={planName} bdOf={d.bdOf} sku={d.sku} />} />}
      {view === "plans" && <PlanList rows={planRows} siteOf={siteOf} expire={res?.expire_days ?? 7} admin={admin} staff={staff} busy={busy}
        onOwner={(id, x) => setRes((r) => r && { ...r, plans: r.plans.map((p) => (p.tc_id === id ? { ...p, ...x } : p)) })} />}
      {view === "comm" && <CommView from={from} to={to} site={site} sites={sites} onSite={setSite} onRange={(a, z) => { setFrom(a); setTo(z); }} max={yesterday} />}
      {view === "set" && <TcSettings admin={admin} onSaved={() => void load()} />}
    </div>
  );
}

/** 展开一层：计划 × 对方（达人或商品）；再点「内容」看到视频 */
function Combos({ g, by, from, to, planName, bdOf, sku }: { g: Group; by: GroupBy; from: string; to: string; planName: (r: Combo) => string; bdOf: Map<string, string>; sku: Record<string, string> }) {
  const cols: Col<Combo>[] = [
    by === "plan"
      ? { k: "pid", title: "商品", cell: (r) => <Two a={sku[r[3]] ?? "未匹配款号"} b={r[3]} /> }
      : { k: "plan", title: "计划", cell: (r) => <Two title={planName(r)} a={planName(r)} b={r[1] === "TC" ? r[2] : ""} /> },
    by !== "handle"
      ? { k: "other", title: "达人", w: "20%", cell: (r) => (r[4] ? `@${r[4]}` : "—") }
      : { k: "other", title: "商品", w: "20%", cell: (r) => <Two a={sku[r[3]] ?? "未匹配款号"} b={r[3]} /> },
    { k: "who", title: "归属", w: "20%", cell: (r) => <span title={whoText(r, bdOf)}>{whoText(r, bdOf)}</span> },
    { k: "ok", title: "有效订单", w: "10%", right: true, sort: (r) => r[7], cell: (r) => r[7] },
    { k: "gmv", title: "GMV", w: "10%", right: true, sort: (r) => r[9], cell: (r) => usd(r[9]) },
    { k: "comm", title: "预计佣金", w: "12%", right: true, sort: (r) => r[11] + r[12], cell: (r) => <Two a={usd(r[11] + r[12], 2)} b={`${pct(r[11] + r[12], r[10])}${r[12] > 0 && r[11] > 0 ? " · 含广告" : r[12] > 0 ? " · 广告" : ""}`} /> },
  ];
  return <HubTable cols={cols} rows={g.rows} rowKey={(r) => r.slice(1, 6).join("|")} initSort="gmv" size={8} expand={(r) => <Vids r={r} from={from} to={to} />} />;
}

function Vids({ r, from, to }: { r: Combo; from: string; to: string }) {
  const [rows, setRows] = React.useState<VidRow[] | null>(null);
  const [err, setErr] = React.useState("");
  React.useEffect(() => {
    let on = true;
    hub<{ rows: VidRow[] }>("vids", { from, to, shop_id: r[0], kind: r[1], plan: r[2], pid: r[3], handle: r[4] }).then((x) => on && setRows(x.rows)).catch((e) => on && setErr((e as Error).message));
    return () => { on = false; };
  }, [r, from, to]);
  if (err) return <span className="text-sm text-red-700">读取失败：{err}</span>;
  if (!rows) return <LoadingText />;
  const TYPE: Record<string, string> = { VIDEO: "视频", LIVE: "直播", SHOWCASE: "橱窗" };
  const cols: Col<VidRow>[] = [
    { k: "id", title: "内容", cell: (v) => <Two a={v.content_id && v.content_type === "VIDEO" && r[4]
      ? <a className="text-primary hover:underline" href={`https://www.tiktok.com/@${r[4]}/video/${v.content_id}`} target="_blank" rel="noreferrer">{v.content_id}</a> : v.content_id || "—"} b={TYPE[v.content_type ?? ""] ?? v.content_type ?? ""} /> },
    { k: "ok", title: "有效订单", w: "15%", right: true, sort: (v) => v.ok, cell: (v) => v.ok },
    { k: "gmv", title: "GMV", w: "15%", right: true, sort: (v) => v.gmv, cell: (v) => usd(v.gmv, 2) },
    { k: "comm", title: "预计佣金", w: "15%", right: true, sort: (v) => v.comm, cell: (v) => usd(v.comm, 2) },
  ];
  return <HubTable cols={cols} rows={rows} rowKey={(v) => `${v.content_id}|${v.content_type}|${v.bd}`} initSort="gmv" size={8} />;
}

type PlanRow = Plan & { sum: ReturnType<typeof zero> };
function PlanList({ rows, siteOf, expire, admin, staff, busy, onOwner }: {
  rows: PlanRow[]; siteOf: (s: string) => string; expire: number; admin: boolean; staff: string[]; busy: boolean;
  onOwner: (id: string, x: Pick<Plan, "creator_bd" | "creator_src">) => void;
}) {
  const [st, setSt] = React.useState("进行中");
  const [saving, setSaving] = React.useState("");
  const left = (p: Plan) => (p.end_at ? daysTo(p.end_at) : null);
  const state = (p: Plan) => { const n = left(p); return !p.live || (n !== null && n <= 0) ? "已结束" : "进行中"; };
  const match = (p: Plan, s: string) => {
    const n = left(p), live = state(p) === "进行中";
    if (s === "进行中") return live;
    if (s === "即将到期") return live && n !== null && n <= expire;
    if (s === "认不出建立人") return live && !p.creator_bd;
    return !live;
  };
  const shown = React.useMemo(() => rows.filter((p) => match(p, st)), [rows, st, expire]); // eslint-disable-line react-hooks/exhaustive-deps

  async function assign(p: Plan, bd: string) {
    setSaving(p.tc_id);
    try {
      const r = await hub<Pick<Plan, "creator_bd" | "creator_src">>("plan_owner", { tc_id: p.tc_id, bd });
      onOwner(p.tc_id, r);
      toast.success(bd ? `已指定 ${bd}` : "已改回自动识别");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving("");
    }
  }
  const n = (v: number | null) => (v === null ? "—" : v.toLocaleString("en-US"));
  const cols: Col<PlanRow>[] = [
    { k: "site", title: "站点", w: "6%", sort: (p) => siteOf(p.shop_id), cell: (p) => siteOf(p.shop_id) },
    { k: "name", title: "计划", cell: (p) => <Two title={p.name} a={<span className="font-medium">{p.name}</span>} b={<span className="select-all">{p.tc_id}</span>} /> },
    {
      k: "bd", title: "建立人", w: "13%", sort: (p) => p.creator_bd, help: ["按计划名里的姓名或简称识别 · 简称在「设置」维护", "站点只有一位负责人时算该负责人", "认不出的由管理员指定，指定后同步不会覆盖"],
      cell: (p) => (admin
        ? <select aria-label={`${p.name} 建立人`} className={`${SEL} h-8 w-full ${p.creator_bd ? "" : "border-amber-500"}`} value={p.creator_bd} disabled={saving === p.tc_id} title={SRC[p.creator_src]} onChange={(e) => void assign(p, e.target.value)}>
            <option value="">{p.creator_src === "manual" ? "改回自动识别" : UNSET}</option>{[...new Set([p.creator_bd, ...staff].filter(Boolean))].map((s) => <option key={s}>{s}</option>)}
          </select>
        : <span title={SRC[p.creator_src]}>{p.creator_bd || UNSET}</span>),
    },
    {
      k: "end", title: "到期", w: "12%", sort: (p) => (p.end_at ? Date.parse(p.end_at) : 9e15),
      cell: (p) => {
        const d = left(p), warn = p.live && d !== null && d > 0 && d <= expire;
        return <Two a={p.end_at ? sgDay(p.end_at) : "长期"} b={d === null ? "" : <span className={warn ? "font-medium text-red-700" : ""}>{d > 0 ? `剩 ${d} 天` : `已结束 ${-d} 天`}</span>} />;
      },
    },
    { k: "invited", title: "邀请 / 挂车 / 发内容", w: "15%", right: true, sort: (p) => p.invited ?? 0, cell: (p) => `${n(p.invited)} / ${n(p.showcase)} / ${n(p.content)}` },
    { k: "products", title: "商品", w: "6%", right: true, sort: (p) => p.products ?? 0, cell: (p) => n(p.products) },
    { k: "ok", title: "有效订单", w: "9%", right: true, sort: (p) => p.sum.ok, cell: (p) => p.sum.ok || "—" },
    { k: "gmv", title: "GMV", w: "8%", right: true, sort: (p) => p.sum.gmv, cell: (p) => (p.sum.gmv ? usd(p.sum.gmv) : "—") },
  ];
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="计划状态" className="flex flex-wrap gap-1">
        {["进行中", "即将到期", "认不出建立人", "已结束"].map((s) => (
          <button key={s} type="button" role="radio" aria-checked={st === s} onClick={() => setSt(s)} title={s === "即将到期" ? `${expire} 天内` : undefined}
            className={`h-8 rounded-full border px-3 text-xs tabular-nums ${st === s ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}>{s}{busy ? "" : ` ${rows.filter((p) => match(p, s)).length}`}</button>
        ))}
      </div>
      <HubTable key={st} cols={cols} rows={shown} rowKey={(p) => p.tc_id} initSort={st === "已结束" ? "end" : "-end"} empty={busy ? "" : "无计划"} />
    </div>
  );
}

/** 佣金核对（站长 / 管理员）：默认看佣金率不在默认范围的计划商品；订单对账是同步数据自检 */
function CommView({ from, to, site, sites, onSite, onRange, max }: { from: string; to: string; site: string; sites: string[]; onSite: (s: string) => void; onRange: (a: string, z: string) => void; max: string }) {
  const [tab, setTab] = React.useState("rule");
  const nav = <SubTabs label="佣金核对视图" value={tab} onChange={setTab} items={[["rule", "异常商品"], ["def", "默认值"], ["order", "订单对账"]]} />;
  const pick = <Select label="站点" value={site} onChange={onSite} options={sites} all="全部站点" />;
  if (tab !== "order") return <CommRules view={tab as "rule" | "def"} site={site} nav={nav} pick={pick} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">{nav}{pick}<DateRangePicker className="h-9" start={from} end={to} max={max} onChange={onRange} />
        <Help text={["查 TikTok 给的佣金金额算得对不对，不查佣金率设得高低", "佣金率 × 计佣金额 应 = 接口预计佣金", "例：计佣 100、佣金率 15%、接口给 12 → 列为「算不平」", "「两种都有」= 同一行自然、广告佣金都有，只按自然算"]} />
      </div>
      <CommCheck from={from} to={to} site={site} />
    </div>
  );
}

/** 订单佣金对账：接口给的佣金率 × 计佣金额 是否 = 接口给的预计佣金；计划里的佣金率是否 = 订单上的 */
function CommCheck({ from, to, site }: { from: string; to: string; site: string }) {
  const [res, setRes] = React.useState<CommRes | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [tab, setTab] = React.useState("diff");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setRes(await hub<CommRes>("comm", { from, to })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, [from, to]);
  React.useEffect(() => { void load(); }, [load]);
  const siteOf = (s: string) => res?.sites[s] ?? s;
  const keep = <T extends { shop_id: string }>(xs: T[] | undefined) => (xs ?? []).filter((x) => !site || siteOf(x.shop_id) === site);
  const shops = React.useMemo(() => keep(res?.shops), [res, site]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = React.useMemo(() => keep(tab === "both" ? res?.both : res?.diff), [res, site, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const rate = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v / 100}%`);
  const okCell = (ok: number, n: number, ratio?: number | null) => (n ? <span className={ok < n ? "text-red-700" : "text-emerald-700"} title={ratio ? `接口 ÷ 我们算的 中位数 ${ratio}` : undefined}>{pct(ok, n)}<span className="ml-1 text-xs text-muted-foreground">{ok}/{n}</span></span> : "—");
  const both = shops.reduce((s, x) => s + x.both_n, 0), all = shops.reduce((s, x) => s + x.n, 0);

  const shopCols: Col<CommShop>[] = [
    { k: "site", title: "站点", w: "10%", sort: (x) => siteOf(x.shop_id), cell: (x) => siteOf(x.shop_id) },
    { k: "n", title: "订单行", right: true, sort: (x) => x.n, cell: (x) => x.n.toLocaleString("en-US") },
    { k: "nat", title: "自然佣金一致", right: true, help: ["计佣金额 × 佣金率 vs 接口预计佣金", "差 ≤1% 或 1 个最小币值算一致"], cell: (x) => okCell(x.nat_ok, x.nat, x.nat_ratio) },
    { k: "ads", title: "广告佣金一致", right: true, cell: (x) => okCell(x.ads_ok, x.ads, x.ads_ratio) },
    { k: "plan", title: "计划佣金率一致", right: true, help: ["定向计划里设的佣金率 vs 订单上的佣金率", "计划改过佣金率时，旧订单会不同"], cell: (x) => okCell(x.plan_ok, x.plan_n) },
    { k: "both", title: "两种都有", right: true, help: ["同一订单行既有自然佣金又有广告佣金", "这些行只算自然佣金"], sort: (x) => x.both_n, cell: (x) => (x.both_n ? <Two a={x.both_n.toLocaleString("en-US")} b={pct(x.both_n, x.n, 2)} /> : "0") },
    { k: "none", title: "都没有", right: true, sort: (x) => x.none_n, cell: (x) => x.none_n.toLocaleString("en-US") },
  ];
  const num = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));
  const lineCols: Col<CommLine>[] = [
    { k: "site", title: "站点", w: "6%", cell: (x) => siteOf(x.shop_id) },
    { k: "date", title: "日期", w: "9%", sort: (x) => x.order_date, cell: (x) => x.order_date },
    { k: "order", title: "订单 / SKU ID", w: "19%", cell: (x) => <Two a={<span className="select-all">{x.order_id}</span>} b={<span className="select-all">{x.sku_id}</span>} /> },
    { k: "handle", title: "达人", cell: (x) => <Two a={x.handle ? `@${x.handle}` : "—"} b={KIND[x.kind as Kind]} /> },
    { k: "base", title: "计佣金额", w: "11%", right: true, sort: (x) => x.est_base ?? 0, cell: (x) => <Two a={num(x.est_base)} b={x.currency} /> },
    { k: "nat", title: "自然佣金", w: "13%", right: true, cell: (x) => <Two a={num(x.nat_est)} b={`${rate(x.nat_rate)}${x.calc_nat !== undefined && x.calc_nat !== null ? ` → ${num(x.calc_nat)}` : ""}`} /> },
    { k: "ads", title: "广告佣金", w: "13%", right: true, cell: (x) => <Two a={num(x.est_ads)} b={`${rate(x.ads_rate)}${x.calc_ads !== undefined && x.calc_ads !== null ? ` → ${num(x.calc_ads)}` : ""}`} /> },
    ...(tab === "diff" ? [{ k: "plan", title: "计划 / 订单佣金率", w: "13%", right: true, cell: (x: CommLine) => `${rate(x.plan_rate)} / ${rate(x.rate)}` }] : []),
  ];
  return (
    <div className="relative min-h-40 space-y-3">
      <BlockLoading show={busy} error={err} onRetry={() => void load()} />
      {res && <>
        <HubTable cols={shopCols} rows={shops} rowKey={(x) => x.shop_id} initSort="n" size={12} />
        <div className="flex flex-wrap items-center gap-2">
          <SubTabs label="订单行" value={tab} onChange={setTab} items={[["diff", "算不平的行"], ["both", `两种佣金都有 ${pct(both, all, 2)}`]]} />
          <Help text={["各显示最近 500 行", "「15% → 3.2」= 接口佣金率 15%，按计佣金额算出 3.2"]} />
          <Button size="sm" variant="outline" className="ml-auto h-9" disabled={!lines.length} aria-label="导出"
            onClick={() => saveXlsx(`佣金核对_${from}_${to}`, { [tab === "both" ? "两种佣金都有" : "算不平"]: lines.map((x) => ({ 站点: siteOf(x.shop_id), 日期: x.order_date, 订单ID: x.order_id, SKU_ID: x.sku_id, 商品ID: x.product_id, 达人: x.handle, 类型: KIND[x.kind], 计划: x.plan ?? "", 币种: x.currency, 计佣金额: x.est_base ?? "", 佣金率: rate(x.nat_rate), 接口自然佣金: x.nat_est, 我们算的自然佣金: x.calc_nat ?? "", 广告佣金率: rate(x.ads_rate), 接口广告佣金: x.est_ads ?? "", 我们算的广告佣金: x.calc_ads ?? "", 计划佣金率: rate(x.plan_rate) })) })}>
            <Download className="h-4 w-4" />
          </Button>
        </div>
        <HubTable key={tab} cols={lineCols} rows={lines} rowKey={(x) => `${x.order_id}|${x.sku_id}|${x.product_id}`} initSort="date" empty="无" />
      </>}
    </div>
  );
}

function TcSettings({ admin, onSaved }: { admin: boolean; onSaved: () => void }) {
  const [days, setDays] = React.useState("");
  const [al, setAl] = React.useState<[string, string][]>([]);
  const [staff, setStaff] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try {
      const r = await hub<{ tc_plan: TcSet; staff: string[] }>("settings_get");
      setDays(String(r.tc_plan.expire_days)); setAl(Object.entries(r.tc_plan.aliases)); setStaff(r.staff);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  async function save() {
    setBusy(true);
    try {
      const r = await hub<{ reparsed: number }>("settings_set", { key: "tc_plan", value: { expire_days: Number(days), aliases: Object.fromEntries(al.filter(([a, b]) => a.trim() && b)) } });
      toast.success(`已保存${r.reparsed ? ` · ${r.reparsed} 个计划的建立人已更新` : ""}`);
      onSaved();
      await load();
    } catch (e) { toast.error((e as Error).message); setBusy(false); }
  }
  const set = (i: number, j: 0 | 1, v: string) => setAl((xs) => xs.map((x, n) => (n === i ? (j ? [x[0], v] : [v, x[1]]) : x)));
  return (
    <div className="relative min-h-40 max-w-xl space-y-4">
      <BlockLoading show={busy} error={err} onRetry={() => void load()} />
      <fieldset disabled={!admin} className="space-y-4 disabled:opacity-60" title={admin ? undefined : "仅管理员可改"}>
        <label className="flex items-center gap-2 text-sm">即将到期 = 剩余 <Input type="number" min={1} max={60} value={days} onChange={(e) => setDays(e.target.value)} className="h-9 w-20" /> 天内</label>
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-sm font-medium">计划名简称 <Help text={["计划名里出现简称 → 算该同事建的", "例：「llh-热销-…」→ 林丽洪", "姓名全名不用填，自动识别", "保存后旧计划重新识别；管理员指定过的不变"]} /></div>
          {al.map(([a, b], i) => (
            <div key={i} className="flex items-center gap-2">
              <Input aria-label={`简称 ${i + 1}`} value={a} onChange={(e) => set(i, 0, e.target.value)} className="h-9 w-32" />
              <select aria-label={`简称 ${i + 1} 对应同事`} className={SEL} value={b} onChange={(e) => set(i, 1, e.target.value)}>
                <option value="">选择同事</option>{[...new Set([b, ...staff].filter(Boolean))].map((s) => <option key={s}>{s}</option>)}
              </select>
              <Button size="sm" variant="ghost" onClick={() => setAl((xs) => xs.filter((_, n) => n !== i))}>移除</Button>
            </div>
          ))}
          <Button size="sm" variant="outline" onClick={() => setAl((xs) => [...xs, ["", ""]])}>加一个</Button>
        </div>
        <Button size="sm" onClick={() => void save()}>保存</Button>
      </fieldset>
    </div>
  );
}

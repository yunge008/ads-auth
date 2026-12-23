import * as React from "react";
import { Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { BlockLoading, PageLoading } from "@/components/Loading";
import { useIsAdmin } from "@/lib/account";
import { sgToday } from "@/lib/date-range";
import { daysAgo, daysTo, hub, pct, sgDay, sgTime, siteList, usd, type KeyRow, type KeySet } from "@/lib/outreachHub";
import { Help, HubTable, saveXlsx, Select, SEL, SubTabs, SyncStatus, Two, type Col } from "@/components/outreach/HubParts";

/** 重点达人（第 5 步，1223.744）：近 N 天发样、出单达到门槛的达人；门槛在本 TAB 的「设置」改 */
const UNOWNED = "未归属";
const ago = (n: number | null) => (n === null ? "" : n <= 0 ? "今天" : `${n} 天前`);

export function KeyCreatorsPanel({ onChat }: { onChat: (handle: string) => void }) {
  const admin = useIsAdmin();
  const [view, setView] = React.useState("list");
  const [res, setRes] = React.useState<{ rows: KeyRow[]; sites: Record<string, string>; settings: KeySet; own_only: boolean } | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [site, setSite] = React.useState("");
  const [bd, setBd] = React.useState("");
  const [q, setQ] = React.useState("");
  const [quiet, setQuiet] = React.useState(false);
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setRes(await hub("key_list")); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const k = res?.settings, siteOf = (s: string) => res?.sites[s] ?? s;
  const isQuiet = (r: KeyRow) => !!k && (daysAgo(r.out_at) ?? 9999) >= k.quiet_days;
  const base = React.useMemo(() => (res?.rows ?? []).filter((r) => (!site || siteOf(r.shop_id) === site) && (!bd || (r.owner_bd || UNOWNED) === bd) && (!q.trim() || r.h.includes(q.trim().toLowerCase().replace(/^@/, "")))), [res, site, bd, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = React.useMemo(() => (quiet ? base.filter(isQuiet) : base), [base, quiet]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols: Col<KeyRow>[] = [
    { k: "site", title: "站点", w: "6%", sort: (r) => siteOf(r.shop_id), cell: (r) => siteOf(r.shop_id) },
    { k: "h", title: "达人", w: "17%", cell: (r) => <a className="font-medium hover:underline" href={`https://www.tiktok.com/@${r.h}`} target="_blank" rel="noreferrer">@{r.h}</a> },
    { k: "bd", title: "归属", w: "8%", sort: (r) => r.owner_bd || "~", cell: (r) => r.owner_bd || <span className="text-muted-foreground">{UNOWNED}</span> },
    { k: "samples", title: "发样", w: "8%", right: true, sort: (r) => r.samples, cell: (r) => <Two a={r.samples} b={ago(daysAgo(r.sample_at))} /> },
    { k: "orders", title: "出单", w: "8%", right: true, sort: (r) => r.orders, cell: (r) => <Two a={r.orders.toLocaleString("en-US")} b={r.order_at?.slice(5)} /> },
    { k: "gmv", title: "GMV", w: "8%", right: true, sort: (r) => r.gmv, cell: (r) => <Two a={usd(r.gmv)} b={`佣金 ${pct(r.comm, r.gmv)}`} title={`佣金 ${usd(r.comm, 2)} ÷ GMV`} /> },
    { k: "plans", title: "定向计划", w: "10%", right: true, sort: (r) => r.plans, cell: (r) => <Two a={r.plans || "无"} b={r.plan_end ? `最近到期 剩 ${daysTo(r.plan_end)} 天` : ""} /> },
    { k: "out", title: "上次联系", w: "9%", right: true, sort: (r) => (r.out_at ? -Date.parse(r.out_at) : 9e15), cell: (r) => <span className={isQuiet(r) ? "font-medium text-amber-700" : ""} title={sgTime(r.out_at)}>{ago(daysAgo(r.out_at)) || "无记录"}</span> },
    { k: "in", title: "达人最近说", sort: (r) => (r.in_at ? Date.parse(r.in_at) : 0), cell: (r) => (
      <button type="button" className="block w-full text-left hover:text-primary" onClick={() => onChat(r.h)} title={r.in_text ?? "看聊天记录"}>
        <Two a={r.in_text || <span className="text-muted-foreground">看聊天</span>} b={ago(daysAgo(r.in_at))} />
      </button>) },
  ];

  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <SubTabs label="重点达人视图" value={view} onChange={setView} items={[["list", "名单"], ["set", "设置"]]} />
        <SyncStatus admin={admin} onDone={() => void load()} />
      </div>
      {view === "list" && <>
        <div className="flex flex-wrap items-center gap-2">
          <Select label="站点" value={site} onChange={setSite} options={siteList(res?.sites ?? {}, (res?.rows ?? []).map((r) => r.shop_id))} all="全部站点" />
          {!res?.own_only && <Select label="归属" value={bd} onChange={setBd} options={[...new Set((res?.rows ?? []).map((r) => r.owner_bd || UNOWNED))].sort((a, b) => a.localeCompare(b, "zh"))} all="全部归属" />}
          <Input aria-label="搜索达人" placeholder="达人" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-44" />
          <label className="flex h-9 items-center gap-1.5 text-sm"><input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} />{k ? `${k.quiet_days} 天没联系` : "很久没联系"}{res && ` ${base.filter(isQuiet).length}`}</label>
          <Button size="sm" variant="outline" className="h-9" disabled={!rows.length} aria-label="导出"
            onClick={() => saveXlsx(`重点达人_${sgToday()}`, { 重点达人: rows.map((r) => ({ 站点: siteOf(r.shop_id), 达人: r.h, 归属: r.owner_bd || UNOWNED, 发样: r.samples, 最近发样: sgDay(r.sample_at), 出单: r.orders, 最近出单: r.order_at ?? "", GMV_USD: r.gmv, 佣金_USD: r.comm, 进行中定向计划: r.plans, 最近到期: sgDay(r.plan_end), 上次联系: sgTime(r.out_at), 达人最近消息时间: sgTime(r.in_at), 达人最近消息: r.in_text ?? "", 上次提醒: sgTime(r.reminded) })) })}>
            <Download className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="outline" className="h-9" onClick={() => void load()} disabled={busy} aria-label="刷新"><RotateCw className="h-4 w-4" /></Button>
          <Help text={[
            ...(k ? [`当前条件：近 ${k.days} 天 ${rule(k)}`] : []),
            "统计到昨天；按站点分开算，同一达人在两个站点是两行",
            "发样 = 已寄出的样品订单数（店铺申样单）；BD 线下寄的不在内",
            "出单 = 有效联盟订单数，取消 / 全退不算",
            "佣金 % = 预计佣金 ÷ GMV，佣金率来自联盟订单接口",
            "上次联系 = 店铺最近一次给该达人发消息，橙色 = 太久没联系",
          ]} />
          {k && <span className="ml-auto text-sm tabular-nums">近 {k.days} 天 {rule(k)} · {rows.length} 位</span>}
        </div>
        <HubTable cols={cols} rows={rows} rowKey={(r) => `${r.shop_id}|${r.h}`} initSort="gmv" empty={busy || err ? "" : "没有达人达到门槛"} />
      </>}
      {view === "set" && <KeySettings admin={admin} onSaved={() => void load()} />}
    </div>
  );
}

const rule = (k: KeySet) => [k.min_samples && `发样≥${k.min_samples}`, k.min_orders && `出单≥${k.min_orders}`, k.min_gmv && `GMV≥$${k.min_gmv}`].filter(Boolean).join(k.mode === "and" ? " 且 " : " 或 ");

function KeySettings({ admin, onSaved }: { admin: boolean; onSaved: () => void }) {
  const [v, setV] = React.useState<KeySet | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setV((await hub<{ key_creator: KeySet }>("settings_get")).key_creator); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  async function save() {
    setBusy(true);
    try {
      const r = await hub<{ value: KeySet }>("settings_set", { key: "key_creator", value: v });
      setV(r.value);
      toast.success("已保存");
      onSaved();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  const num = (k: "days" | "min_samples" | "min_orders" | "min_gmv" | "remind_days" | "quiet_days", label: string, min: number) => (
    <Input type="number" aria-label={label} min={min} value={String(v![k])} onChange={(e) => setV({ ...v!, [k]: Number(e.target.value) })} className="h-9 w-24" />
  );
  const row = "grid grid-cols-[7rem_1fr] items-center gap-3 text-sm";
  return (
    <div className="relative min-h-40 max-w-xl">
      <BlockLoading show={busy} error={err} onRetry={() => void load()} />
      {v && (
        <fieldset disabled={!admin} className="space-y-3 disabled:opacity-60" title={admin ? undefined : "仅管理员可改"}>
          <div className={row}><span>统计天数</span><span className="flex items-center gap-2">近 {num("days", "统计天数", 1)} 天</span></div>
          <div className={row}><span className="flex items-center gap-1">发样门槛 <Help text={["填 0 = 不看这一项", "三项至少填一项"]} /></span><span className="flex items-center gap-2">≥ {num("min_samples", "发样门槛", 0)} 单</span></div>
          <div className={row}><span>出单门槛</span><span className="flex items-center gap-2">≥ {num("min_orders", "出单门槛", 0)} 单</span></div>
          <div className={row}><span>GMV 门槛</span><span className="flex items-center gap-2">≥ {num("min_gmv", "GMV 门槛", 0)} 美元</span></div>
          <div className={row}>
            <span>多个门槛</span>
            <select aria-label="多个门槛" className={`${SEL} w-40`} value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value as KeySet["mode"] })}>
              <option value="and">全部达到</option><option value="or">任一达到</option>
            </select>
          </div>
          <div className={row}><span>多久没联系</span><span className="flex items-center gap-2">≥ {num("quiet_days", "未联系天数", 0)} 天</span></div>
          <div className={row}>
            <span className="flex items-center gap-1">飞书提醒 <Help text={["每天新加坡 08:59 发群，按归属 BD 分组", "只提醒太久没联系的重点达人", "同一位达人隔够天数才会再提醒", "只提醒同事，不会给达人发消息"]} /></span>
            <span className="flex items-center gap-3">
              <Switch aria-label="飞书提醒" checked={v.remind} disabled={!admin} onCheckedChange={(x) => setV({ ...v, remind: x })} />
              {v.remind && <span className="flex items-center gap-2">同一达人每 {num("remind_days", "提醒间隔", 1)} 天最多一次</span>}
            </span>
          </div>
          <Button size="sm" onClick={() => void save()}>保存</Button>
        </fieldset>
      )}
    </div>
  );
}

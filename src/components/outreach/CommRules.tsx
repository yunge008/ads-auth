import * as React from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageLoading } from "@/components/Loading";
import { sgToday } from "@/lib/date-range";
import { hub, sgDay, type CommPlanRow, type CommPlans, type CommRange, type CommRule } from "@/lib/outreachHub";
import { Help, HubTable, saveXlsx, Select, Two, type Col } from "@/components/outreach/HubParts";

const NONE: CommRange = { nat_lo: null, nat_hi: null, ads_lo: null, ads_hi: null };
const ALL = "全部站点";
const rate = (v: number | null) => (v === null ? "未设" : `${v / 100}%`);
const span = (lo: number | null, hi: number | null) => (lo === null && hi === null ? "不检查" : lo === null ? `≤${hi}%` : hi === null ? `≥${lo}%` : lo === hi ? `${lo}%` : `${lo}–${hi}%`);
const isSet = (r: CommRule) => [r.all, ...Object.values(r.sites)].some((x) => Object.values(x).some((v) => v !== null));

/** 佣金规则（负责人 12-23）：进行中定向计划里，自然 / 广告佣金率不在默认范围的商品。站长、管理员可看可改 */
export function CommRules({ view, site, nav, pick }: { view: "rule" | "def"; site: string; nav: React.ReactNode; pick: React.ReactNode }) {
  const [res, setRes] = React.useState<CommPlans | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [bd, setBd] = React.useState("");
  const [kind, setKind] = React.useState("");
  const [q, setQ] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setRes(await hub<CommPlans>("comm_plans")); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const rows = React.useMemo(() => {
    const t = q.trim().toLowerCase();
    return (res?.rows ?? []).filter((r) => (!site || r.site === site) && (!bd || (r.bd || "未登记") === bd)
      && (!kind || (kind === "自然佣金" ? r.out_nat : r.out_ads))
      && (!t || r.name.toLowerCase().includes(t) || r.tc_id.includes(t) || r.pid.includes(t) || (res?.sku[r.pid] ?? "").toLowerCase().includes(t)));
  }, [res, site, bd, kind, q]);
  const bds = [...new Set((res?.rows ?? []).map((r) => r.bd || "未登记"))].sort((a, b) => a.localeCompare(b, "zh"));
  const cell = (v: number | null, out: boolean, lo: number | null, hi: number | null) => <Two a={<span className={out ? "font-medium text-red-700" : ""}>{rate(v)}</span>} b={`默认 ${span(lo, hi)}`} />;
  const cols: Col<CommPlanRow>[] = [
    { k: "site", title: "站点", w: "7%", sort: (r) => r.site, cell: (r) => r.site },
    { k: "plan", title: "计划", sort: (r) => r.name, cell: (r) => <Two title={r.name} a={<span className="font-medium">{r.name}</span>} b={<span className="select-all">{r.tc_id}</span>} /> },
    { k: "bd", title: "建立人", w: "9%", sort: (r) => r.bd, cell: (r) => r.bd || <span className="text-muted-foreground">未登记</span> },
    { k: "pid", title: "商品", w: "22%", sort: (r) => res?.sku[r.pid] ?? "", cell: (r) => <Two title={r.title ?? undefined} a={res?.sku[r.pid] ?? r.title ?? "未匹配款号"} b={<span className="select-all">{r.pid}</span>} /> },
    { k: "nat", title: "自然佣金", w: "12%", right: true, sort: (r) => r.rate ?? 0, cell: (r) => cell(r.rate, r.out_nat, r.range.nat_lo, r.range.nat_hi) },
    { k: "ads", title: "广告佣金", w: "12%", right: true, sort: (r) => r.ads_rate ?? 0, cell: (r) => cell(r.ads_rate, r.out_ads, r.range.ads_lo, r.range.ads_hi) },
    { k: "end", title: "到期", w: "10%", sort: (r) => r.end_at ?? "9", cell: (r) => (r.end_at ? sgDay(r.end_at) : "长期") },
  ];
  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        {nav}
        {view === "rule" && <>
          {pick}
          <Select label="建立人" value={bd} onChange={setBd} options={bds} all="全部建立人" />
          <Select label="超出项" value={kind} onChange={setKind} options={["自然佣金", "广告佣金"]} all="自然或广告超出" />
          <Input aria-label="搜索" placeholder="计划 / 款号 / 商品 ID" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
          <Button size="sm" variant="outline" className="h-9" disabled={!rows.length} aria-label="导出"
            onClick={() => saveXlsx(`定向计划佣金异常_${sgToday()}`, { 异常商品: rows.map((r) => ({ 站点: r.site, 计划: r.name, 计划ID: r.tc_id, 建立人: r.bd || "未登记", 到期: r.end_at ? sgDay(r.end_at) : "长期", 款号: res?.sku[r.pid] ?? "", 商品ID: r.pid, 商品名: r.title ?? "", 自然佣金: rate(r.rate), 自然默认: span(r.range.nat_lo, r.range.nat_hi), 广告佣金: rate(r.ads_rate), 广告默认: span(r.range.ads_lo, r.range.ads_hi), 超出: [r.out_nat && "自然", r.out_ads && "广告"].filter(Boolean).join("、") })) })}>
            <Download className="h-4 w-4" />
          </Button>
          <Help text={["只查进行中的定向计划 · 佣金率取接口", "红字 = 不在默认范围；默认范围在「默认值」里设", "例：默认自然 15–17%，计划里设 12% → 列出", "没设广告佣金按 0% 算", "计划数据每天 08:00–08:58 更新"]} />
          {res && isSet(res.rule) && <span className="ml-auto text-sm tabular-nums">异常 {rows.length.toLocaleString("en-US")} · 已查 {res.plans.toLocaleString("en-US")} 个计划 / {res.total.toLocaleString("en-US")} 个商品
            {!!res.unread && <span className="ml-2 text-amber-700">{res.unread} 个计划还没读到商品</span>}</span>}
        </>}
      </div>
      {view === "rule" && <HubTable cols={cols} rows={rows} rowKey={(r) => `${r.tc_id}|${r.pid}`} initSort="nat" empty={busy || !res ? "" : isSet(res.rule) ? "无异常" : "先在「默认值」里设范围"} />}
      {view === "def" && res && <Defaults res={res} onSaved={load} />}
    </div>
  );
}

function Defaults({ res, onSaved }: { res: CommPlans; onSaved: () => Promise<void> }) {
  type Draft = Record<string, Record<keyof CommRange, string>>;
  const toDraft = (r: CommRange) => Object.fromEntries(Object.entries({ ...NONE, ...r }).map(([k, v]) => [k, v === null ? "" : String(v)])) as Record<keyof CommRange, string>;
  const [d, setD] = React.useState<Draft>(() => Object.fromEntries([[ALL, toDraft(res.rule.all)], ...res.sites.map((s) => [s, toDraft(res.rule.sites[s] ?? NONE)])]));
  const [saving, setSaving] = React.useState(false);
  async function save() {
    setSaving(true);
    try {
      const { [ALL]: all, ...sites } = d;
      await hub("settings_set", { key: "tc_comm", value: { all, sites } });
      toast.success("已保存");
      await onSaved();
    } catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  }
  const box = (s: string, k: keyof CommRange, name: string) => (
    <Input type="number" min={0} max={100} step="0.1" aria-label={`${s} ${name}`} value={d[s][k]} placeholder={s === ALL ? "" : d[ALL][k]}
      onChange={(e) => setD((x) => ({ ...x, [s]: { ...x[s], [k]: e.target.value } }))} className="h-8 w-20 text-right" />
  );
  return (
    <div className="max-w-4xl space-y-3">
      <table className="w-full rounded-md border bg-background text-sm">
        <thead className="bg-muted/50 text-left"><tr>
          <th className="p-2 font-medium">站点</th><th className="p-2 font-medium">自然佣金 %</th><th className="p-2 font-medium">广告佣金 %</th>
          <th className="p-2 font-medium"><span className="inline-flex items-center gap-1">现有计划最多的组合 <Help text={["自然 / 广告 · 商品数，取进行中的定向计划", "站点留空 = 用「全部站点」的范围", "两格都空 = 该项不检查；只填一格 = 只限下限或上限", "要求固定值：两格填一样，如 15–15"]} /></span></th>
        </tr></thead>
        <tbody>{[ALL, ...res.sites].map((s) => (
          <tr key={s} className="border-t">
            <td className="p-2 font-medium">{s}</td>
            <td className="p-2"><span className="inline-flex items-center gap-1">{box(s, "nat_lo", "自然下限")}–{box(s, "nat_hi", "自然上限")}</span></td>
            <td className="p-2"><span className="inline-flex items-center gap-1">{box(s, "ads_lo", "广告下限")}–{box(s, "ads_hi", "广告上限")}</span></td>
            <td className="p-2 tabular-nums text-muted-foreground">{(res.usual[s] ?? []).map(([a, b, n]) => `${a / 100} / ${b / 100} · ${n.toLocaleString("en-US")}`).join("　") || "—"}</td>
          </tr>
        ))}</tbody>
      </table>
      <Button size="sm" disabled={saving} onClick={() => void save()}>保存</Button>
    </div>
  );
}

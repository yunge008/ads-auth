import * as React from "react";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { PadRows, PagerBar } from "@/components/PagedTable";
import * as XLSX from "xlsx";
import { Download, HelpCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PageNav } from "@/components/PageNav";
import { DateRangePicker } from "@/components/DateRangePicker";
import { lastDays, sgToday, shiftDay } from "@/lib/date-range";
import { invokeFn } from "@/lib/api";
import { saveNote, SAMPLE_NOTE_EVENT, type SampleNoteEvent } from "@/lib/sampleAdvice";
import { SkuNotes } from "@/components/outreach/SampleAdvicePanel";
import { exportName } from "@/lib/exportName";
import { PageLoading } from "@/components/Loading";

/** 寄样跟踪（1218.687，负责人 12-18 选：达人建联页新开 TAB）：已批申样单的寄送 / 收货 / 出素材进度，方便 BD 跟进 */
type Row = {
  application_id: string; shop_id: string; site: string; status: string; status_time: string | null; created_at: string | null;
  /** 1222.735 样品订单真实时间（订单接口 collection_time / delivery_time）；SQL 20261222140000 未执行时没有 */
  shipped_at?: string | null; delivered_at?: string | null;
  creator_handle: string | null; creator_nickname: string | null; product_id: string | null; product_title: string | null;
  sku_id: string | null; sku_name: string | null; merchant_sku: string; order_id: string | null; tracking_number: string | null;
  shipment_deadline: string | null; fulfillment_status: string | null; review_result: string | null; reviewed_by: string | null;
  reviewed_at: string | null; review_via: string | null; owner_bd: string;
  /** 1218.690 申样备注（申样审核页写，这里只读）；备注 SQL / 函数未更新时没有这三个字段 */
  note?: string | null; note_by?: string | null; note_at?: string | null;
};
type Res = { rows: Row[]; capped: boolean; sync: Record<string, { at: string | null; error: string | null }>; days: number };

/** 跟进阈值（天）：收货后多久没出素材、寄出后多久没收货算「需跟进」 */
const CONTENT_DAYS = 14;
const SHIP_DAYS = 14;
const EXTRA_PRESETS = [lastDays(60), lastDays(90)];

type Stage = "待发货" | "已寄出" | "已收货" | "已出素材" | "未履约" | "已取消";
const STAGE: Record<string, Stage> = {
  AWAITING_SHIPMENT: "待发货", APPROVED: "待发货", SHIPPED: "已寄出", CONTENT_PENDING: "已收货",
  COMPLETED: "已出素材", OPS_COMPLETED: "已出素材", UNFULFILL_CANCELLED: "未履约", OPS_FAILED: "未履约",
  SELLER_NOT_SHIP_CANCELLED: "已取消", UNFULFILLABLE_CANCELLED: "已取消", OPS_CANCELLED: "已取消",
};
const STAGE_CLS: Record<Stage, string> = {
  待发货: "text-amber-700", 已寄出: "text-sky-700", 已收货: "text-violet-700", 已出素材: "text-emerald-700", 未履约: "text-red-700", 已取消: "text-muted-foreground",
};
const FUL: Record<string, string> = {
  PENDING: "待履约", ONGOING: "评估中", SUCCEED: "已达标", FAILED: "不达标", OVERDUE: "超时", SUSPEND: "暂停", CANCELLED: "取消", EXEMPTED: "豁免",
};
const sgTime = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(5, 16).replace("T", " ") : "");
const sgDate = (iso: string | null) => sgTime(iso).slice(0, 5);
const daysSince = (iso: string | null) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 864e5) : null);

/** 需跟进原因（空 = 不用跟进） */
function alertOf(r: Row): string {
  const st = STAGE[r.status];
  if (st === "待发货" && r.shipment_deadline) {
    const h = (Date.parse(r.shipment_deadline) - Date.now()) / 3600e3;
    if (h <= 0) return "发货已超时";
    if (h <= 24) return `发货剩 ${Math.max(1, Math.round(h))} 小时`;
  }
  // 1222.735 按订单接口真实寄出 / 签收时间算；还没补到时退回申样单更新时间
  const ds = daysSince(r.shipped_at ?? r.status_time), dd = daysSince(r.delivered_at ?? r.status_time);
  if (st === "已寄出" && ds !== null && ds > SHIP_DAYS) return `寄出 ${ds} 天未收货`;
  if (st === "已收货" && dd !== null && dd > CONTENT_DAYS) return `收货 ${dd} 天未出素材`;
  return "";
}

/** 1222.721 按订单合并（负责人 12-22）：同店同订单 ID 一行；待发货还没订单 ID 的，同店同达人合成一行 */
type Grp = { key: string; rs: Row[]; h: Row; stage: Stage; alert: string };
function groupRows(rows: Row[]): Grp[] {
  const m = new Map<string, Row[]>();
  for (const r of rows) {
    const st = STAGE[r.status] ?? "已取消";
    const k = r.order_id ? `${r.shop_id}|o|${r.order_id}` : st === "待发货" ? `${r.shop_id}|p|${r.creator_handle ?? r.application_id}` : `a|${r.application_id}`;
    const l = m.get(k);
    if (l) l.push(r); else m.set(k, [r]);
  }
  return [...m.entries()].map(([key, rs]) => {
    rs.sort((a, b) => (b.status_time ?? "").localeCompare(a.status_time ?? "") || a.merchant_sku.localeCompare(b.merchant_sku));
    const h = rs[0];
    return { key, rs, h, stage: STAGE[h.status] ?? "已取消", alert: rs.map(alertOf).find(Boolean) ?? "" };
  });
}
/** 天数按进度写清起点：待发货 = 批准后、已寄出 = 寄出后、已收货 = 签收后；没有订单真实时间时写「约」（按申样单更新时间） */
function stageDays(g: Grp): string {
  const h = g.h;
  const [real, iso] = g.stage === "待发货" ? [!!h.reviewed_at, h.reviewed_at ?? h.status_time]
    : g.stage === "已寄出" ? [!!h.shipped_at, h.shipped_at ?? h.status_time]
    : g.stage === "已收货" ? [!!h.delivered_at, h.delivered_at ?? h.status_time] : [true, null];
  const d = daysSince(iso);
  if (d === null) return "";
  const w = g.stage === "待发货" ? "批准" : g.stage === "已寄出" ? "寄出" : "收货";
  return ` · ${w}${real ? "" : "约"} ${d} 天`;
}

function Help({ text }: { text: string[] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="说明" className="text-muted-foreground hover:text-foreground"><HelpCircle className="h-4 w-4" /></button>
      </PopoverTrigger>
      <PopoverContent className="text-xs w-80"><ul className="list-disc pl-4 space-y-1">{text.map((t) => <li key={t}>{t}</li>)}</ul></PopoverContent>
    </Popover>
  );
}

export function SampleTrackPanel() {
  const [res, setRes] = React.useState<Res | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [from, setFrom] = React.useState(() => shiftDay(sgToday(), -59));
  const [to, setTo] = React.useState(() => sgToday());
  const [site, setSite] = React.useState("");
  const [stage, setStage] = React.useState(""); // 1219.702 默认「全部」（需跟进排最前）：需跟进为 0 时默认页像没数据
  const [bd, setBd] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(0);
  // 1219.704 分页规范（负责人 12-19）：一页 = 整屏放得下的行数，不用下滑
  const { wrapRef, pageSize: PAGE, rowHeight } = useFitPageSize();

  async function load() {
    setBusy(true);
    setErr("");
    try {
      setRes(await invokeFn<Res>("tts-export", { kind: "samples_track_list", days: Math.round((Date.now() - Date.parse(`${from}T00:00:00+08:00`)) / 864e5) + 1 }, { timeout: 60_000 }));
    } catch (e) {
      const m = (e as Error).message;
      setErr(/samples_track_list|kind 只能是/.test(m) ? "后台函数 tts-export 尚未部署新版（待 Lovable 部署）" : /does not exist|column/.test(m) ? "寄样跟踪 SQL 未执行（20261218140000）" : m);
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => { void load(); }, [from]); // eslint-disable-line react-hooks/exhaustive-deps
  // 1219.708 备注可在这里改，和申样审核页同步（负责人 12-19）
  React.useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<SampleNoteEvent>).detail, ids = new Set(d.ids);
      setRes((x) => x && { ...x, rows: x.rows.map((r) => (r.shop_id === d.shopId && ids.has(r.application_id) ? { ...r, note: d.note[0], note_by: d.note[1], note_at: d.note[2] } : r)) });
    };
    window.addEventListener(SAMPLE_NOTE_EVENT, on);
    return () => window.removeEventListener(SAMPLE_NOTE_EVENT, on);
  }, []);

  const all = res?.rows ?? [];
  const sites = [...new Set(all.map((r) => r.site))].sort();
  const bds = [...new Set(all.map((r) => r.owner_bd || "未归属"))].sort();
  const base = all.filter((r) => (!site || r.site === site) && (!bd || (r.owner_bd || "未归属") === bd)
    && (!q.trim() || `${r.creator_handle ?? ""} ${r.creator_nickname ?? ""} ${r.merchant_sku} ${r.tracking_number ?? ""} ${r.order_id ?? ""} ${r.note ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())));
  // 订单内任一 SKU 的 申请 / 批样 / 状态时间 落在所选日期（新加坡自然日）→ 整单显示，不拆单
  const inRange = (iso: string | null) => { if (!iso) return false; const d = sgToday(Date.parse(iso)); return d >= from && d <= to; };
  const groups = groupRows(base).filter((g) => g.rs.some((r) => inRange(r.created_at) || inRange(r.reviewed_at) || inRange(r.status_time)));
  const count = (s: string) => groups.filter((g) => (s === "需跟进" ? !!g.alert : g.stage === s)).length;
  const grs = groups
    .filter((g) => !stage || (stage === "需跟进" ? !!g.alert : g.stage === stage))
    .sort((a, b) => Number(!!b.alert) - Number(!!a.alert) || (b.h.status_time ?? "").localeCompare(a.h.status_time ?? ""));
  const rows = grs.flatMap((g) => g.rs);
  const pages = Math.max(1, Math.ceil(grs.length / PAGE));
  React.useEffect(() => { setPage(0); }, [site, stage, bd, q, from, to]);
  React.useEffect(() => { setPage((p) => Math.min(p, pages - 1)); }, [pages]);
  const shown = grs.slice(page * PAGE, page * PAGE + PAGE);

  const syncs = Object.entries(res?.sync ?? {});
  const oldest = syncs.map(([, v]) => v.at).filter(Boolean).sort()[0] ?? null;
  const syncErr = syncs.filter(([, v]) => v.error);

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => ({
      店铺: r.site, 达人用户名: r.creator_handle ?? "", 达人昵称: r.creator_nickname ?? "", 商家SKU: r.merchant_sku, SKU名称: r.sku_name ?? "",
      商品: r.product_title ?? "", 进度: STAGE[r.status] ?? r.status, 需跟进: alertOf(r), 状态时间: sgTime(r.status_time), 寄出时间: sgTime(r.shipped_at ?? null), 签收时间: sgTime(r.delivered_at ?? null),
      运单号: r.tracking_number ?? "", 样品订单号: r.order_id ?? "", 发货截止: sgTime(r.shipment_deadline), 履约: FUL[r.fulfillment_status ?? ""] ?? r.fulfillment_status ?? "",
      批样人: r.reviewed_by || r.review_via || "", 批样时间: sgTime(r.reviewed_at), 归因BD: r.owner_bd, 备注: r.note ?? "", 申请时间: sgTime(r.created_at), 申样单ID: r.application_id,
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "寄样跟踪");
    XLSX.writeFile(wb, exportName(`寄样跟踪_${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)}.xlsx`));
  }

  const sel = "h-9 rounded-md border bg-background px-2 text-sm";
  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker className="h-9" start={from} end={to} extra={EXTRA_PRESETS} onChange={(s, e) => { setFrom(s); setTo(e); }} />
        <select aria-label="店铺" className={sel} value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">全部店铺</option>{sites.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="归因 BD" className={sel} value={bd} onChange={(e) => setBd(e.target.value)}>
          <option value="">全部 BD</option>{bds.map((s) => <option key={s}>{s}</option>)}
        </select>
        <Input aria-label="搜索达人 / SKU / 订单 ID / 运单号 / 备注" placeholder="达人 / SKU / 订单 / 运单" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy} aria-label="刷新"><RotateCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} /></Button>
        <Button size="sm" variant="outline" onClick={exportXlsx} disabled={!rows.length} aria-label="导出"><Download className="h-4 w-4" /></Button>
        <Help text={[
          "数据：TikTok 申样单，每天 07:10–07:58 自动更新",
          "流程：待发货 → 已寄出 → 已收货 → 已出素材",
          "已收货：达人已签收，还没发视频",
          "已出素材：达人已发视频",
          "未履约：收样后没按期发视频，TikTok 已判未履约",
          "已取消：没发货就取消（超时未发、无法履约等）",
          `需跟进：发货截止 ≤24 小时或已超时`,
          `需跟进：寄出 >${SHIP_DAYS} 天未收货`,
          `需跟进：收货 >${CONTENT_DAYS} 天未出素材`,
          "一行 = 一个样品订单，多个 SKU 合并；待发货没订单 ID 的按同店同达人合并",
          "寄出 / 签收日期：样品订单的快递揽收、签收时间（订单接口，每天早上补）",
          "批准 / 寄出 / 收货 N 天：从批样、揽收、签收到今天",
          "「约 N 天」「更新」：订单时间还没补到，按申样单最后更新时间",
          "履约：TikTok 判定结果（评估中 / 已达标 / 不达标）",
          "批样：网页批 = 账号名；后台批 = TikTok后台",
          "归因 BD：当前归属表，按用户名、同站点",
          "备注：按 SKU 分别保存，多个 SKU 逐个列出；和申样审核页同步",
        ]} />
        {res && (
          <span className={`text-sm ml-auto tabular-nums ${syncErr.length ? "text-red-700" : "text-muted-foreground"}`}
            title={syncs.map(([k, v]) => `${k} ${v.at ? sgTime(v.at) : "未同步"}${v.error ? ` · ${v.error}` : ""}`).join("\n")}>
            {oldest ? `更新于 ${sgTime(oldest)}` : "未同步"}{syncErr.length ? ` · ${syncErr.length} 店失败` : ""}{res.capped ? " · 已截到 20,000 条" : ""}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="进度">
        {["需跟进", "", "待发货", "已寄出", "已收货", "已出素材", "未履约", "已取消"].map((s) => (
          <Button key={s || "all"} size="sm" variant={stage === s ? "default" : "outline"} className="h-7 px-2 text-xs" role="tab" aria-selected={stage === s}
            onClick={() => setStage(s)}>
            {s || "全部"} {res ? (s ? count(s) : groups.length) : "—"}
          </Button>
        ))}
      </div>
      <div ref={wrapRef} className="overflow-auto border rounded-md">
        <table className="w-full text-sm table-fixed [&_td]:overflow-hidden [&_td]:text-ellipsis">
          {/* 1219.706 固定列宽：翻页不跳（负责人 12-19）；1222.721 加订单 ID 列 */}
          <colgroup>
            {["4%", "12%", "15%", "10%", "10%", "6%", "7%", "6%", "24%", "6%"].map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-2">店铺</th><th className="p-2">达人</th><th className="p-2">SKU</th><th className="p-2">订单 ID</th><th className="p-2">寄样进度</th>
              <th className="p-2">履约</th><th className="p-2">批样</th><th className="p-2">归因 BD</th><th className="p-2">备注</th><th className="p-2">申请</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((g) => {
              const r = g.h, st = g.stage, al = g.alert;
              const skus = g.rs.map((x) => x.merchant_sku || x.sku_name || x.sku_id || "").join(" / ");
              const names = g.rs.map((x) => x.sku_name).filter(Boolean).join(" / ");
              const created = g.rs.map((x) => x.created_at).filter(Boolean).sort()[0] ?? null;
              return (
                <tr key={g.key} data-row className="border-t align-top">
                  <td className="p-2 whitespace-nowrap">{r.site}</td>
                  <td className="p-2">
                    <div className="font-medium truncate" title={`@${r.creator_handle ?? ""}`}>@{r.creator_handle}</div>
                    {r.creator_nickname && <div className="text-xs text-muted-foreground truncate" title={r.creator_nickname}>{r.creator_nickname}</div>}
                  </td>
                  <td className="p-2">
                    <div className="truncate" title={g.rs.map((x) => [x.merchant_sku, x.sku_name, x.product_title].filter(Boolean).join(" · ")).join("\n")}>
                      {g.rs.length > 1 && <span className="text-xs text-muted-foreground mr-1">{g.rs.length} 个</span>}{skus}
                    </div>
                    {names && <div className="text-xs text-muted-foreground truncate" title={names.split(" / ").join("\n")}>{names}</div>}
                  </td>
                  <td className="p-2 tabular-nums">
                    {r.order_id ? <div className="truncate select-all" title={r.order_id}>{r.order_id}</div> : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="p-2 whitespace-nowrap">
                    <div className={`font-medium ${STAGE_CLS[st]}`}>{st}{stageDays(g)}</div>
                    {al ? <div className="text-xs text-red-700">{al}</div>
                      : st === "待发货" && r.shipment_deadline ? <div className="text-xs text-muted-foreground">截止 {sgTime(r.shipment_deadline)}</div>
                      : r.shipped_at || r.delivered_at
                        ? <div className="text-xs text-muted-foreground tabular-nums" title={[r.shipped_at && `寄出（快递揽收）${sgTime(r.shipped_at)}`, r.delivered_at && `签收 ${sgTime(r.delivered_at)}`].filter(Boolean).join("\n")}>
                            {[r.shipped_at && `寄出 ${sgDate(r.shipped_at)}`, r.delivered_at && `签收 ${sgDate(r.delivered_at)}`].filter(Boolean).join(" · ")}
                          </div>
                        : <div className="text-xs text-muted-foreground tabular-nums" title="TikTok 申样单最后更新时间，不是收货 / 出素材时间">更新 {sgTime(r.status_time)}</div>}
                    {r.tracking_number && <div className="text-xs text-muted-foreground tabular-nums select-all">运单 {r.tracking_number}</div>}
                  </td>
                  <td className="p-2 whitespace-nowrap">{FUL[r.fulfillment_status ?? ""] ?? r.fulfillment_status ?? ""}</td>
                  <td className="p-2 whitespace-nowrap">
                    <div>{r.reviewed_by || r.review_via || ""}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">{sgTime(r.reviewed_at)}</div>
                  </td>
                  <td className="p-2 whitespace-nowrap">{r.owner_bd || <span className="text-muted-foreground">—</span>}</td>
                  <td className="p-2">
                    <SkuNotes who={`@${r.creator_handle ?? ""}`}
                      items={g.rs.map((x) => ({ id: x.application_id, sku: x.merchant_sku || x.sku_name || x.sku_id || "", note: x.note_at ? [x.note ?? "", x.note_by ?? "", x.note_at] : undefined }))}
                      onSave={(id, t) => saveNote(r.shop_id, id, t)} />
                  </td>
                  <td className="p-2 whitespace-nowrap tabular-nums">{sgDate(created)}</td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">{busy ? "" : res ? "无记录" : "读取失败"}</td></tr>}
            <PadRows n={PAGE - Math.max(1, shown.length)} cols={10} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <PagerBar page={page} pages={pages} onPage={setPage} />
    </div>
  );
}

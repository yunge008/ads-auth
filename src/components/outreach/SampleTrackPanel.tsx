import * as React from "react";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import * as XLSX from "xlsx";
import { Download, HelpCircle, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PageNav } from "@/components/PageNav";
import { DateRangePicker } from "@/components/DateRangePicker";
import { lastDays, sgToday, shiftDay } from "@/lib/date-range";
import { invokeFn } from "@/lib/api";
import { saveNote, SAMPLE_NOTE_EVENT, type SampleNoteEvent } from "@/lib/sampleAdvice";
import { NoteCell } from "@/components/outreach/SampleAdvicePanel";
import { exportName } from "@/lib/exportName";

/** 寄样跟踪（1218.687，负责人 12-18 选：达人建联页新开 TAB）：已批申样单的寄送 / 收货 / 出素材进度，方便 BD 跟进 */
type Row = {
  application_id: string; shop_id: string; site: string; status: string; status_time: string | null; created_at: string | null;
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
  const d = daysSince(r.status_time);
  if (st === "已寄出" && d !== null && d > SHIP_DAYS) return `寄出 ${d} 天未收货`;
  if (st === "已收货" && d !== null && d > CONTENT_DAYS) return `收货 ${d} 天未出素材`;
  return "";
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
  const [busy, setBusy] = React.useState(false);
  const [from, setFrom] = React.useState(() => shiftDay(sgToday(), -59));
  const [to, setTo] = React.useState(() => sgToday());
  const [site, setSite] = React.useState("");
  const [stage, setStage] = React.useState(""); // 1219.702 默认「全部」（需跟进排最前）：需跟进为 0 时默认页像没数据
  const [bd, setBd] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(0);
  // 1219.704 分页规范（负责人 12-19）：一页 = 整屏放得下的行数，不用下滑
  const { wrapRef, pageSize: PAGE } = useFitPageSize();

  async function load() {
    setBusy(true);
    try {
      setRes(await invokeFn<Res>("tts-export", { kind: "samples_track_list", days: Math.round((Date.now() - Date.parse(`${from}T00:00:00+08:00`)) / 864e5) + 1 }, { timeout: 60_000 }));
    } catch (e) {
      const m = (e as Error).message;
      toast.error(/samples_track_list|kind 只能是/.test(m) ? "后台函数 tts-export 尚未部署新版（待 Lovable 部署）" : /does not exist|column/.test(m) ? "寄样跟踪 SQL 未执行（20261218140000）" : m);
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

  // 申请 / 批样 / 状态变化任一时间落在所选日期（新加坡自然日）内
  const inRange = (iso: string | null) => { if (!iso) return false; const d = sgToday(Date.parse(iso)); return d >= from && d <= to; };
  const all = (res?.rows ?? []).filter((r) => inRange(r.created_at) || inRange(r.reviewed_at) || inRange(r.status_time));
  const sites = [...new Set(all.map((r) => r.site))].sort();
  const bds = [...new Set(all.map((r) => r.owner_bd || "未归属"))].sort();
  const base = all.filter((r) => (!site || r.site === site) && (!bd || (r.owner_bd || "未归属") === bd)
    && (!q.trim() || `${r.creator_handle ?? ""} ${r.creator_nickname ?? ""} ${r.merchant_sku} ${r.tracking_number ?? ""} ${r.order_id ?? ""} ${r.note ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())));
  const count = (s: string) => base.filter((r) => (s === "需跟进" ? !!alertOf(r) : STAGE[r.status] === s)).length;
  const rows = base
    .filter((r) => !stage || (stage === "需跟进" ? !!alertOf(r) : STAGE[r.status] === stage))
    .sort((a, b) => Number(!!alertOf(b)) - Number(!!alertOf(a)) || (b.status_time ?? "").localeCompare(a.status_time ?? ""));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  React.useEffect(() => { setPage(0); }, [site, stage, bd, q, from, to]);
  React.useEffect(() => { setPage((p) => Math.min(p, pages - 1)); }, [pages]);
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);

  const syncs = Object.entries(res?.sync ?? {});
  const oldest = syncs.map(([, v]) => v.at).filter(Boolean).sort()[0] ?? null;
  const syncErr = syncs.filter(([, v]) => v.error);

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => ({
      店铺: r.site, 达人用户名: r.creator_handle ?? "", 达人昵称: r.creator_nickname ?? "", 商家SKU: r.merchant_sku, SKU名称: r.sku_name ?? "",
      商品: r.product_title ?? "", 进度: STAGE[r.status] ?? r.status, 需跟进: alertOf(r), 状态时间: sgTime(r.status_time),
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
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker className="h-9" start={from} end={to} extra={EXTRA_PRESETS} onChange={(s, e) => { setFrom(s); setTo(e); }} />
        <select aria-label="店铺" className={sel} value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">全部店铺</option>{sites.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="归因 BD" className={sel} value={bd} onChange={(e) => setBd(e.target.value)}>
          <option value="">全部 BD</option>{bds.map((s) => <option key={s}>{s}</option>)}
        </select>
        <Input aria-label="搜索达人 / SKU / 运单号 / 备注" placeholder="达人 / SKU / 运单号" value={q} onChange={(e) => setQ(e.target.value)} className="w-48" />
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
          "天数：距 TikTok 最后一次状态变化（无签收时间）",
          "履约：TikTok 判定结果（评估中 / 已达标 / 不达标）",
          "批样：网页批 = 账号名；后台批 = TikTok后台",
          "归因 BD：当前归属表，按用户名、同站点",
          "备注：点格子直接改，回车保存，和申样审核页同步",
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
            {s || "全部"} {s ? count(s) : base.length}
          </Button>
        ))}
      </div>
      <div ref={wrapRef} className="overflow-auto border rounded-md">
        <table className="w-full text-sm table-fixed [&_td]:overflow-hidden [&_td]:text-ellipsis">
          {/* 1219.706 固定列宽：翻页不跳（负责人 12-19） */}
          <colgroup>
            {["5%", "15%", "20%", "12%", "7%", "9%", "8%", "16%", "8%"].map((w, i) => <col key={i} style={{ width: w }} />)}
          </colgroup>
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-2">店铺</th><th className="p-2">达人</th><th className="p-2">SKU</th><th className="p-2">寄样进度</th>
              <th className="p-2">履约</th><th className="p-2">批样</th><th className="p-2">归因 BD</th><th className="p-2">备注</th><th className="p-2">申请</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const st = STAGE[r.status] ?? "已取消";
              const al = alertOf(r);
              const d = daysSince(r.status_time);
              return (
                <tr key={r.application_id} data-row className="border-t align-top">
                  <td className="p-2 whitespace-nowrap">{r.site}</td>
                  <td className="p-2">
                    <div className="font-medium truncate" title={`@${r.creator_handle ?? ""}`}>@{r.creator_handle}</div>
                    {r.creator_nickname && <div className="text-xs text-muted-foreground truncate">{r.creator_nickname}</div>}
                  </td>
                  <td className="p-2">
                    <div className="truncate" title={[r.merchant_sku, r.sku_name, r.product_title].filter(Boolean).join("\n")}>{r.merchant_sku || r.sku_name || r.sku_id}</div>
                    {r.sku_name && r.merchant_sku && <div className="text-xs text-muted-foreground truncate">{r.sku_name}</div>}
                  </td>
                  <td className="p-2 whitespace-nowrap">
                    <div className={`font-medium ${STAGE_CLS[st]}`}>{st}{d !== null && st !== "已出素材" && st !== "已取消" ? ` · ${d} 天` : ""}</div>
                    {al ? <div className="text-xs text-red-700">{al}</div>
                      : st === "待发货" && r.shipment_deadline ? <div className="text-xs text-muted-foreground">截止 {sgTime(r.shipment_deadline)}</div>
                      : <div className="text-xs text-muted-foreground tabular-nums">{sgTime(r.status_time)}</div>}
                    {r.tracking_number && <div className="text-xs text-muted-foreground tabular-nums select-all" title={r.order_id ? `样品订单 ${r.order_id}` : undefined}>运单 {r.tracking_number}</div>}
                  </td>
                  <td className="p-2 whitespace-nowrap">{FUL[r.fulfillment_status ?? ""] ?? r.fulfillment_status ?? ""}</td>
                  <td className="p-2 whitespace-nowrap">
                    <div>{r.reviewed_by || r.review_via || ""}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">{sgTime(r.reviewed_at)}</div>
                  </td>
                  <td className="p-2 whitespace-nowrap">{r.owner_bd || <span className="text-muted-foreground">—</span>}</td>
                  <td className="p-2">
                    <NoteCell key={r.application_id} className="min-w-0" label={`@${r.creator_handle ?? ""} 备注`}
                      notes={[r.note_at ? [r.note ?? "", r.note_by ?? "", r.note_at] : undefined]}
                      onSave={async (t) => { await saveNote(r.shop_id, [r.application_id], t); }} />
                  </td>
                  <td className="p-2 whitespace-nowrap tabular-nums">{sgDate(r.created_at)}</td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">{busy ? "…" : "无记录"}</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && <PageNav page={page} pages={pages} onPage={setPage} />}
    </div>
  );
}

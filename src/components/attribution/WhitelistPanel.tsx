import * as React from "react";
import { ExternalLink, Eye, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Help } from "@/components/reviews/shared";
import { feishuAction } from "@/lib/attributionApi";
import { SITE_ORDER } from "@/lib/sites";
import { LoadingText, PageLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";

type Dim = "VID" | "NICKNAME" | "HANDLE";
type Act = "ASSIGN" | "EXCLUDE";
type WlRow = {
  id?: string;
  dim: Dim;
  match_value: string;
  match_key?: string;
  country: string;
  action: Act;
  staff_name: string;
  month_from: string | null;
  month_to: string | null;
  enabled: boolean;
  reason: string | null;
  created_by: string | null;
  updated_at?: string;
};
const DIM_LABEL: Record<Dim, string> = { VID: "VID", NICKNAME: "达人昵称", HANDLE: "达人用户名" };
const ACT_LABEL: Record<Act, string> = { ASSIGN: "归给", EXCLUDE: "不归给" };
const nk = (r: WlRow) => `${r.dim}|${r.match_key ?? ""}|${r.country}|${r.action}|${r.staff_name}`;
const EMPTY: WlRow = { dim: "VID", match_value: "", country: "", action: "ASSIGN", staff_name: "", month_from: null, month_to: null, enabled: true, reason: null, created_by: null };
const sel = "h-8 rounded-md border bg-background px-2 text-sm";
type Preview = {
  months: string[];
  handles: string[];
  accounts: Array<{ country: string; account: string; vids: number; gmv: Record<string, number>; total: number }>;
  totals: Record<string, number>;
  total: number;
};
const usd = (v: number | undefined) => (v ? v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "–");

/** 归因管理 → 人工白名单：最高优先级；飞书「人工归因意见」为主表，网页改动先读飞书再整表写回 */
export function WhitelistPanel() {
  const [rows, setRows] = React.useState<WlRow[]>([]);
  const [staff, setStaff] = React.useState<string[]>([]);
  const [lastSync, setLastSync] = React.useState<{ note?: string; last_synced_at?: string } | null>(null);
  const [sheetUrl, setSheetUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [edit, setEdit] = React.useState<{ key: string | null; row: WlRow } | null>(null);
  const [pv, setPv] = React.useState<{ title: string; data: Preview | null; error?: string } | null>(null);

  const load = React.useCallback(async () => {
    const r = await feishuAction<{ rows: WlRow[]; last_sync: typeof lastSync; sheet_url: string }>("whitelist-list");
    setRows(r.rows);
    setLastSync(r.last_sync);
    setSheetUrl(r.sheet_url);
  }, []);
  const first = React.useCallback(() => {
    setLoading(true);
    setErr("");
    load().catch((e) => setErr((e as Error).message)).finally(() => setLoading(false));
  }, [load]);
  React.useEffect(() => {
    first();
    feishuAction<{ staff: Array<{ name: string }> }>("list-staff").then((r) => setStaff(r.staff.map((s) => s.name))).catch(() => undefined);
  }, [first]);

  const run = async (label: string, fn: () => Promise<{ note?: string; errors?: Array<{ line: number; error: string }> }>) => {
    setBusy(true);
    try {
      const r = await fn();
      toast.success(`${label}：${r.note ?? "完成"}`);
      setEdit(null);
      await load();
    } catch (e) {
      toast.error(`${label}失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const sync = () => run("从飞书同步", () => feishuAction("sync-whitelist"));
  const save = () => edit && run("保存", () => feishuAction("whitelist-save", { wl_key: edit.key, wl_row: edit.row }));
  const remove = (r: WlRow) => run("删除", () => feishuAction("whitelist-save", { wl_key: nk(r), wl_row: null }));

  const preview = async (r: WlRow) => {
    const title = `${DIM_LABEL[r.dim]} ${r.match_value}${r.country ? ` · ${r.country}` : ""}`;
    setPv({ title, data: null });
    try {
      const data = await feishuAction<Preview>("whitelist-preview", { wl_row: r });
      setPv({ title, data });
    } catch (e) {
      setPv({ title, data: null, error: (e as Error).message });
    }
  };

  const set = (p: Partial<WlRow>) => setEdit((e) => (e ? { ...e, row: { ...e.row, ...p } } : e));
  const editor = edit ? (
    <TableRow className="bg-muted/40">
      <TableCell>
        <select aria-label="维度" className={sel} value={edit.row.dim} onChange={(e) => set({ dim: e.target.value as Dim })}>
          {(Object.keys(DIM_LABEL) as Dim[]).map((d) => <option key={d} value={d}>{DIM_LABEL[d]}</option>)}
        </select>
      </TableCell>
      <TableCell><Input aria-label="值" className="h-8 w-48 font-mono text-xs" value={edit.row.match_value} onChange={(e) => set({ match_value: e.target.value })} /></TableCell>
      <TableCell>
        <select aria-label="站点" className={sel} value={edit.row.country} onChange={(e) => set({ country: e.target.value })}>
          <option value="">全部</option>
          {SITE_ORDER.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </TableCell>
      <TableCell>
        <select aria-label="动作" className={sel} value={edit.row.action} onChange={(e) => set({ action: e.target.value as Act, ...(e.target.value === "ASSIGN" && edit.row.staff_name === "任何人" ? { staff_name: "" } : {}) })}>
          <option value="ASSIGN">归给</option>
          <option value="EXCLUDE">不归给</option>
        </select>
      </TableCell>
      <TableCell>
        <select aria-label="同事" className={sel} value={edit.row.staff_name} onChange={(e) => set({ staff_name: e.target.value })}>
          <option value="">选择</option>
          {edit.row.action === "EXCLUDE" && <option value="任何人">任何人</option>}
          {staff.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </TableCell>
      <TableCell className="whitespace-nowrap">
        <Input aria-label="起始月" type="month" className="inline-block h-8 w-36" value={edit.row.month_from ?? ""} onChange={(e) => set({ month_from: e.target.value || null })} />
        <span className="mx-1 text-muted-foreground">~</span>
        <Input aria-label="结束月" type="month" className="inline-block h-8 w-36" value={edit.row.month_to ?? ""} onChange={(e) => set({ month_to: e.target.value || null })} />
      </TableCell>
      <TableCell><input aria-label="启用" type="checkbox" checked={edit.row.enabled} onChange={(e) => set({ enabled: e.target.checked })} /></TableCell>
      <TableCell><Input aria-label="原因" className="h-8 w-40" value={edit.row.reason ?? ""} onChange={(e) => set({ reason: e.target.value || null })} /></TableCell>
      <TableCell className="text-xs text-muted-foreground">{edit.row.created_by ?? ""}</TableCell>
      <TableCell className="whitespace-nowrap">
        <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="预览命中" title="预览命中" disabled={!edit.row.match_value.trim()} onClick={() => preview(edit.row)}><Eye className="h-3.5 w-3.5" /></Button>
        <Button size="sm" className="h-7" disabled={busy || !edit.row.match_value.trim() || !edit.row.staff_name} onClick={save}>保存</Button>
        <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => setEdit(null)}>取消</Button>
      </TableCell>
    </TableRow>
  ) : null;

  // Help 用的是 Radix Tooltip，必须包在 TooltipProvider 里（缺了整页报错，1201.425 线上事故）
  // 分页（全站规范 12-19 / 12-24）
  const pg = usePagedRows(rows, { fallbackRow: 45, reset: [rows.length] });
  return (
    <TooltipProvider delayDuration={150}>
    <div className="space-y-3">
      <PageLoading show={loading || busy} text={busy ? "正在同步飞书，请稍后…" : undefined} error={err} onRetry={first} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy || !!edit} onClick={() => setEdit({ key: null, row: { ...EMPTY } })}><Plus className="mr-1 h-4 w-4" />新增</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={sync}><RefreshCw className={`mr-1 h-4 w-4 ${busy ? "animate-spin" : ""}`} />从飞书同步</Button>
        {sheetUrl && (
          <a className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" href={sheetUrl} target="_blank" rel="noreferrer">
            飞书「人工归因意见」<ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
        <Help label="白名单规则说明" text={[
          "优先级最高：先于 VID 登记、建联归属、别名与站点交接",
          "归给 A：A 没登记过也归 A",
          "不归给 B：B 登记了也不算 B → 按其余来源判，都没有 = 无建联",
          "同一行命中多条「归给」：VID > 用户名 > 昵称；同一级指向多人 = 不生效 + 进审查",
          "「归给」与「不归给」同一人同时命中：归给优先",
          "不归给「任何人」：这条 VID/达人不算给任何同事 → 无建联；它所在维度 ≥ 归给的维度时压过归给",
          "用户名经 建联登记的用户名↔昵称、视频接口的 VID↔用户名 展开匹配",
          "值末尾 * = 前缀通配：winfamily* → 所有 winfamily 开头的用户名/昵称；VID 不支持",
          "预览命中 = 最近 3 个月已入库广告数据按同一规则匹配的账号与 GMV（USD），未保存也能看",
          "站点空 = 全部站点；起止月空 = 不限；按快照月份判断",
          "改完下次重算快照生效（每天 07:00，或页面重算）",
          "飞书为主表：网页改动先读飞书再整表写回；每晚 23:00 只读飞书",
        ]} />
        <span className="ml-auto text-xs text-muted-foreground">
          {lastSync?.last_synced_at ? `上次同步 ${new Date(lastSync.last_synced_at).toLocaleString("zh-CN", { hour12: false })} · ${lastSync.note ?? ""}` : "尚未同步"}
        </span>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>维度</TableHead><TableHead>值</TableHead><TableHead>站点</TableHead><TableHead>动作</TableHead><TableHead>同事</TableHead>
              <TableHead>生效月</TableHead><TableHead>状态</TableHead><TableHead>原因</TableHead><TableHead>填写人</TableHead><TableHead className="w-32" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {edit?.key === null && editor}
            {pg.rows.map((r) =>
              edit?.key === nk(r) ? <React.Fragment key={nk(r)}>{editor}</React.Fragment> : (
                <TableRow key={nk(r)} className={r.enabled ? "" : "opacity-50"}>
                  <TableCell>{DIM_LABEL[r.dim]}</TableCell>
                  <TableCell className="max-w-[16rem] truncate font-mono text-xs" title={r.match_value}>{r.match_value}</TableCell>
                  <TableCell>{r.country || "全部"}</TableCell>
                  <TableCell className={r.action === "ASSIGN" ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}>{ACT_LABEL[r.action]}</TableCell>
                  <TableCell>{r.staff_name}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{r.month_from || r.month_to ? `${r.month_from ?? "…"} ~ ${r.month_to ?? "…"}` : "不限"}</TableCell>
                  <TableCell className="text-xs">{r.enabled ? "启用" : "停用"}</TableCell>
                  <TableCell className="max-w-[14rem] truncate text-xs" title={r.reason ?? ""}>{r.reason}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.created_by}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="预览命中" title="预览命中" onClick={() => preview(r)}><Eye className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="编辑" disabled={busy || !!edit} onClick={() => setEdit({ key: nk(r), row: { ...r } })}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="删除" disabled={busy || !!edit} onClick={() => remove(r)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </TableCell>
                </TableRow>
              ),
            )}
            {!rows.length && !edit && (
              <TableRow><TableCell colSpan={10} className="py-8 text-center text-sm text-muted-foreground">暂无规则</TableCell></TableRow>
            )}
            {!pv && !edit && <PadRows n={pg.pad} cols={10} h={pg.rowHeight} />}
          </TableBody>
        </Table>
      </div>
      <PagerBar {...pg.nav} info={`共 ${rows.length} 条`} />
      {pv && (
        <section aria-label="预览命中" className="space-y-2 rounded-md border p-3">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{pv.title}</span>
            {pv.data && (
              <span className="text-muted-foreground" title={pv.data.handles.join("\n")}>
                {pv.data.accounts.length} 个账号 · {usd(pv.data.total)}{pv.data.handles.length ? ` · 用户名 ${pv.data.handles.length}` : ""}
              </span>
            )}
            <Button size="icon" variant="ghost" className="ml-auto h-7 w-7" aria-label="关闭预览" onClick={() => setPv(null)}><X className="h-3.5 w-3.5" /></Button>
          </div>
          {!pv.data && !pv.error && <LoadingText />}
          {pv.error && <p className="text-sm text-red-600 dark:text-red-400">{pv.error}</p>}
          {pv.data && (
            <div className="max-h-96 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>站点</TableHead><TableHead>账号</TableHead><TableHead className="text-right">VID</TableHead>
                    {pv.data.months.map((m) => <TableHead key={m} className="text-right">{m}</TableHead>)}
                    <TableHead className="text-right">合计</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow className="font-medium">
                    <TableCell colSpan={3}>合计</TableCell>
                    {pv.data.months.map((m) => <TableCell key={m} className="text-right tabular-nums">{usd(pv.data!.totals[m])}</TableCell>)}
                    <TableCell className="text-right tabular-nums">{usd(pv.data.total)}</TableCell>
                  </TableRow>
                  {pv.data.accounts.map((a) => (
                    <TableRow key={`${a.country}|${a.account}`}>
                      <TableCell>{a.country}</TableCell>
                      <TableCell className="max-w-[16rem] truncate" title={a.account}>{a.account}</TableCell>
                      <TableCell className="text-right tabular-nums">{a.vids}</TableCell>
                      {pv.data!.months.map((m) => <TableCell key={m} className="text-right tabular-nums">{usd(a.gmv[m])}</TableCell>)}
                      <TableCell className="text-right tabular-nums">{usd(a.total)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}
    </div>
    </TooltipProvider>
  );
}

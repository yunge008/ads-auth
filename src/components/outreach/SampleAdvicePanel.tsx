import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Download, HelpCircle, RotateCw } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Bullets, HelpTip } from "@/components/gmv-max/HelpTip";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { useNavigate } from "@tanstack/react-router";
import type { TtsShop } from "@/lib/ttsApi";
import { roleOf, useCurrentAccount } from "@/lib/account";
import {
  approvableApps, approveSamples, fetchApproveDuty, CACHE_HOURS, cached, markReviewed, saveNote, SAMPLE_NOTE_EVENT, type SampleNoteEvent, type Note, type Review, type Cond, DEFAULT_RULES, downloadSampleXlsx, fetchSamples, groupByCreator, isFresh, pullServerCache,
  type CreatorGmv, fetchCreatorGmv, jumpToCreatorOrders, normHandle,
  type CreatorDetail, type Classified, type Mark, type RegItem, type ReviewResult, type SampleCreatorRow, type SampleRaw, type SampleRules,
} from "@/lib/sampleAdvice";
import { PageLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";

const ADVICE_STYLE: Record<string, string> = {
  "推荐批准": "bg-green-600 text-white", "待审核": "bg-amber-500 text-white", "不批准": "bg-red-600 text-white",
};
const MARK_STYLE: Record<Mark, string> = { pass: "bg-green-50 text-green-700 font-medium", fail: "bg-red-50 text-red-700 font-medium", none: "" };
const fmt = (v: number | null, d = 0) => (v === null || Number.isNaN(v) ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: d }));
const SHOP_KEY = "sample-advice-shop";
/** 可排序列：取值为 null 的排最后；截止取该达人最早的一张申样单；发样列按飞书发样次数 */
const SORT_KEYS: Record<string, (r: SampleCreatorRow) => number | null> = {
  "截止": (r) => { const t = r.apps.map((a) => a.deadlineTs).filter((x): x is number => x !== null); return t.length ? Math.min(...t) : null; },
  "粉丝": (r) => r.followers,
  "GMV(USD)": (r) => r.gmvUsd,
  "销量": (r) => r.units,
  "履约率": (r) => r.fulfill,
  "发样/出素材/未出": (r) => r.regSamples,
};
const RULES_KEY = "outreach-sample-rules-v2";
/** 申样单已过审核截止（接口 approve_expiration_time） */
const isExpired = (a: { deadlineTs: number | null }) => a.deadlineTs !== null && a.deadlineTs * 1000 < Date.now();
function loadRules(): SampleRules {
  try { return { ...DEFAULT_RULES, ...JSON.parse(localStorage.getItem(RULES_KEY) ?? "{}") }; } catch { return { ...DEFAULT_RULES }; }
}

function CondInput({ c, onChange, pre, post, w = "w-16" }: { c: Cond; onChange: (c: Cond) => void; pre: string; post?: string; w?: string }) {
  return (
    <label className="flex items-center gap-1 whitespace-nowrap">
      <Checkbox checked={c.on} onCheckedChange={(v) => onChange({ ...c, on: v === true })} />
      <span className={c.on ? "" : "text-muted-foreground"}>{pre}</span>
      <Input type="number" className={`h-7 ${w} px-1.5`} value={c.v} disabled={!c.on} onChange={(e) => onChange({ ...c, v: Number(e.target.value) })} />
      {post && <span className={c.on ? "" : "text-muted-foreground"}>{post}</span>}
    </label>
  );
}

/** 待审申样：一行一个达人，按店铺切换；条件在本页勾选/修改，立即在浏览器内重新分类，不重新读接口 */
export function SampleAdvicePanel({ shops }: { shops: TtsShop[] }) {
  // 选中店铺记在本浏览器，切 TAB / 刷新后不回到默认站点（负责人 12-16）
  const [shopId, setShopIdState] = React.useState(() => { try { return localStorage.getItem(SHOP_KEY) ?? ""; } catch { return ""; } });
  const setShopId = (id: string) => { setShopIdState(id); try { localStorage.setItem(SHOP_KEY, id); } catch { /* 隐私模式忽略 */ } };
  const [raws, setRaws] = React.useState<SampleRaw[]>([]);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [diag, setDiag] = React.useState<{ stale: boolean; missing: string[] }>({ stale: false, missing: [] });
  const [loading, setLoading] = React.useState(false);
  const [pulling, setPulling] = React.useState(false); // 正在取服务器缓存
  const [loadErr, setLoadErr] = React.useState("");
  const [prog, setProg] = React.useState<{ done: number; total: number | null }>({ done: 0, total: null });
  const [fetchedAt, setFetchedAt] = React.useState<number | null>(null);
  const [filter, setFilter] = React.useState("全部");
  const [sort, setSort] = React.useState<{ k: string; asc: boolean } | null>(null);
  // 第一次点：截止 = 最早到期在前，其余 = 大的在前；第二次反向；第三次取消
  const clickSort = (k: string) => setSort((o) => {
    const first = k === "截止";
    return !o || o.k !== k ? { k, asc: first } : o.asc === first ? { k, asc: !first } : null;
  });
  const [rules, setRulesState] = React.useState<SampleRules>(loadRules);
  const [, tick] = React.useReducer((x: number) => x + 1, 0);
  // 批样通过：已处理结果（申样单 ID → 结果，页面内保留）、多选
  const [done, setDone] = React.useState<Record<string, ReviewResult & { sheet?: string | null }>>({});
  // 1216.633（负责人 12-16）：勾选与审批按申样单（= 一个 SKU）；点「通过」弹窗立即关闭，后台排队串行处理（防同时写建联表撞行），
  // 结果回到各 SKU 行；失败进右下角常驻提示，手动关闭
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [confirm, setConfirm] = React.useState<Classified[] | null>(null);
  const [busy, setBusy] = React.useState<Set<string>>(new Set());
  const shopIdRef = React.useRef("");
  const [fails, setFails] = React.useState<Fail[]>([]);
  const queue = React.useRef<Promise<void>>(Promise.resolve());
  React.useEffect(() => { setPicked(new Set()); }, [shopId]);
  React.useEffect(() => { const t = setInterval(tick, 30_000); return () => clearInterval(t); }, []);
  React.useEffect(() => { if (shops.length && !shops.some((x) => x.shop_id === shopId)) setShopId(shops[0].shop_id); }, [shops, shopId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 1222.727（负责人 12-22）：一般用户只能批自己负责站点的样品，站长 / 管理员全部可批；后端同样校验
  const role = roleOf(useCurrentAccount());
  const [duty, setDuty] = React.useState<{ shopId: string; allowed: boolean; tip: string } | null>(null);
  React.useEffect(() => {
    if (!shopId || role !== "user") return;
    let off = false;
    fetchApproveDuty(shopId)
      .then((d) => { if (!off) setDuty({ shopId, allowed: d.allowed, tip: `仅 ${d.site} 站点负责人可批${d.staff.length ? `：${d.staff.join("、")}` : ""}` }); })
      .catch((e) => { if (!off) setDuty({ shopId, allowed: false, tip: `批样权限读取失败：${(e as Error).message}` }); });
    return () => { off = true; };
  }, [shopId, role]);
  const mayApprove = role !== "user" || (duty?.shopId === shopId && duty.allowed);
  const lockTip = mayApprove ? undefined : duty?.shopId === shopId ? duty.tip : "正在读取批样权限";

  const setRules = (r: SampleRules) => {
    setRulesState(r);
    try { localStorage.setItem(RULES_KEY, JSON.stringify(r)); } catch { /* 隐私模式忽略 */ }
  };
  // 1218.682 / 1218.685：审核记录（库表 sample_applications：已通过 / 已拒绝 / 过期 / 撤回 · 操作人 · 时间），审过的单留在表里
  const [reviews, setReviews] = React.useState<Record<string, Review>>({});
  // 1218.690（负责人 12-18）：「理由」列改为可编辑「备注」，存申样单表，寄样跟踪只读显示
  const [notes, setNotes] = React.useState<Record<string, Note>>({});
  React.useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<SampleNoteEvent>).detail;
      if (d.shopId === shopIdRef.current) setNotes((x) => ({ ...x, ...Object.fromEntries(d.ids.map((id) => [id, d.note])) }));
    };
    window.addEventListener(SAMPLE_NOTE_EVENT, on);
    return () => window.removeEventListener(SAMPLE_NOTE_EVENT, on);
  }, []);
  const showCache = (id: string) => {
    const c = cached(id);
    setReviews({ ...(c?.reviews ?? {}) });
    setNotes({ ...(c?.notes ?? {}) });
    setRaws(c?.raws ?? []); setErrors(c?.errors ?? []); setFetchedAt(c?.complete ? c.fetchedAt : null);
    setDiag({ stale: !!c?.staleBackend, missing: c?.missingCurrencies ?? [] });
    setProg(c ? { done: c.raws.length, total: c.raws.length } : { done: 0, total: null });
  };
  const load = async (id: string, force: boolean) => {
    if (!id || loading) return;
    if (!force && isFresh(cached(id))) { showCache(id); return; }
    setLoading(true); setLoadErr(""); setRaws([]); setErrors([]); setProg({ done: 0, total: null }); setFetchedAt(null);
    try {
      const e = await fetchSamples(id, (all, p, errs) => {
        setRaws([...all]); setErrors([...errs]); setProg(p);
        const c = cached(id);
        setDiag({ stale: !!c?.staleBackend, missing: [...(c?.missingCurrencies ?? [])] });
      });
      setFetchedAt(e.fetchedAt);
      if (shopIdRef.current === id) showCache(id); // 现读完换成服务器那份（含 3 天内已审核的单）
      setProg({ done: e.raws.length, total: e.raws.length });
    } catch (e) {
      setLoadErr((e as Error).message);
    } finally { setLoading(false); }
  };
  // 选店（1218.679）：先显示本浏览器缓存 → 取服务器缓存（更新就替换）→ 都超过 1 天 / 没有才自动现读
  React.useEffect(() => {
    shopIdRef.current = shopId;
    if (!shopId) return;
    let off = false;
    showCache(shopId);
    setLoadErr("");
    setPulling(true);
    void (async () => {
      try { if (await pullServerCache(shopId) && !off) showCache(shopId); } catch { /* 服务器缓存不可用 → 按本地 / 现读 */ }
      if (!off) setPulling(false);
      if (!off && !isFresh(cached(shopId))) void load(shopId, false);
    })();
    return () => { off = true; };
  }, [shopId]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = React.useMemo(() => groupByCreator(raws, rules), [raws, rules]);
  // 出单 7/30 天（1218.680）：读完后按本店全部达人用户名取一次达人出单数据
  const [coGmv, setCoGmv] = React.useState<Record<string, CreatorGmv> | null>(null);
  const handleKey = React.useMemo(() => [...new Set(raws.map((r) => normHandle(r.username)).filter(Boolean))].sort().join(","), [raws]);
  React.useEffect(() => {
    if (loading || !handleKey) return;
    let off = false;
    setCoGmv(null);
    fetchCreatorGmv(handleKey.split(",")).then((g) => { if (!off) setCoGmv(g); }).catch(() => { if (!off) setCoGmv({}); });
    return () => { off = true; };
  }, [handleKey, loading]);
  const navigate = useNavigate();
  const openCo = (h: string) => { jumpToCreatorOrders(h); void navigate({ to: "/creator-orders" }); };
  // 已过期：该达人全部申样单都过了审核截止 → 排最后、单独筛选（负责人 12-16）；排序与其他行相同
  // TikTok 后台读到的「过期」不算已处理，仍归「已过期」（1218.685）
  const isReviewed = (a: { appId: string }) => (!!reviews[a.appId] && reviews[a.appId][0] !== "EXPIRED") || !!done[a.appId]?.ok;
  // 已处理 = 该达人全部申样单都已在本系统审过（负责人 12-18）：排在待审之后、已过期之前，单独筛选
  const reviewedRows = rows.filter((r) => r.apps.every(isReviewed));
  const expiredRows = rows.filter((r) => !r.apps.every(isReviewed) && r.apps.every((a) => isReviewed(a) || isExpired(a)));
  const live = rows.filter((r) => !r.apps.every((a) => isReviewed(a) || isExpired(a)));
  // 列排序（负责人 12-16）：点表头切换顺序 → 反向 → 取消；空值始终排最后；已过期仍在最后
  const sorter = (list: SampleCreatorRow[]) => {
    if (!sort) return list;
    const f = sort.k === CO_COL ? (r: SampleCreatorRow) => (coGmv ? coGmv[normHandle(r.username)]?.[1] ?? 0 : null) : SORT_KEYS[sort.k];
    return [...list].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return sort.asc ? x - y : y - x;
    });
  };
  const shown = filter === "全部" ? [...sorter(live), ...sorter(reviewedRows), ...sorter(expiredRows)] : filter === "已过期" ? sorter(expiredRows)
    : filter === "已处理" ? sorter(reviewedRows) : sorter(live.filter((r) => r.advice === filter));
  // 分页（全站规范 12-19 / 12-24）：整屏行数、不满一页空行占位、翻页条在右下角；原为整表滚动
  const pg = usePagedRows(shown, { fallbackRow: 64, reset: [filter, sort, rows] });
  const openApps = (r: SampleCreatorRow) => approvableApps(r).filter((a) => !isReviewed(a) && !busy.has(a.appId) && !isExpired(a));
  /** 本账号可批的单（没有批样权限的站点为空 → 勾选、按钮都变灰） */
  const pendingApps = (r: SampleCreatorRow) => (mayApprove ? openApps(r) : []);
  const pickedApps = rows.flatMap(pendingApps).filter((a) => picked.has(a.appId));
  const recApps = live.filter((r) => r.advice === "推荐批准").flatMap(openApps);
  const batch = !mayApprove ? [] : pickedApps.length ? pickedApps : recApps;
  const togglePick = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); for (const k of ids) { if (on) n.add(k); else n.delete(k); } return n; });
  const addFail = (f: Omit<Fail, "id">) => setFails((x) => [...x, { ...f, id: `${Date.now()}-${Math.random()}` }]);
  const enqueue = (apps: Classified[]) => {
    if (!apps.length) return;
    const shop = shopId, ids = apps.map((a) => a.appId);
    setBusy((b) => new Set([...b, ...ids]));
    setPicked((p) => { const n = new Set(p); for (const k of ids) n.delete(k); return n; });
    const label = (a: Classified) => `@${a.username}（${a.merchantSku || a.sku || a.skuId}）`;
    queue.current = queue.current.then(async () => {
      for (let i = 0; i < apps.length; i += 50) {
        const part = apps.slice(i, i + 50);
        try {
          const r = await approveSamples(shop, part);
          setDone((d) => ({ ...d, ...Object.fromEntries(r.results.map((x) => [x.application_id, { ...x, sheet: r.sheet }])) }));
          const by = new Map(part.map((a) => [a.appId, a]));
          for (const x of r.results.filter((x) => !x.ok)) { const a = by.get(x.application_id); addFail({ who: a ? label(a) : x.application_id, text: `批样失败：${x.error ?? "未知原因"}` }); }
          const okApps = r.results.filter((x) => x.ok).map((x) => by.get(x.application_id)).filter(Boolean) as Classified[];
          markReviewed(shop, okApps.map((a) => a.appId), "APPROVED");
          if (shop === shopIdRef.current) setReviews({ ...(cached(shop)?.reviews ?? {}) });
          if (r.register_error && okApps.length) addFail({ who: okApps.map(label).join("、"), text: `TikTok 已通过，登记「建联-自动」失败，请手动登记：${r.register_error}` });
        } catch (e) {
          setDone((d) => ({ ...d, ...Object.fromEntries(part.map((a) => [a.appId, { application_id: a.appId, ok: false, error: (e as Error).message }])) }));
          addFail({ who: part.map(label).join("、"), text: `批样请求失败（TikTok 是否已通过未知，重新读取核对）：${(e as Error).message}` });
        } finally {
          setBusy((b) => { const n = new Set(b); for (const a of part) n.delete(a.appId); return n; });
        }
      }
    });
  };
  const count = (a: string) => live.filter((r) => r.advice === a).length;
  const pct = prog.total ? Math.min(100, Math.round((prog.done / prog.total) * 100)) : loading ? 2 : raws.length ? 100 : 0;
  const shop = shops.find((s) => s.shop_id === shopId);
  const set = (k: keyof SampleRules) => (c: Cond) => setRules({ ...rules, [k]: c });

  return (
    <Card>
      <CardContent className="space-y-2 pt-4">
        {/* 读出第一批前盖整页；之后边读边显示，剩余进度看下面的进度条 */}
        <PageLoading show={(loading || pulling) && !raws.length} error={loadErr} onRetry={() => void load(shopId, true)}
          text={prog.done || prog.total ? `正在读取申样，请稍后… ${prog.done}${prog.total ? ` / ${prog.total}` : ""}` : undefined} />
        {/* 第 1 行：店铺 / 读取 / 导出 / 说明 */}
        <div className="flex flex-wrap items-center gap-2">
          <select className="h-8 rounded-md border bg-background px-2 text-sm" value={shopId} disabled={loading} onChange={(e) => setShopId(e.target.value)}>
            {shops.map((s) => <option key={s.shop_id} value={s.shop_id}>{s.region} · {s.shop_name ?? s.shop_id}</option>)}
          </select>
          <Button size="sm" onClick={() => load(shopId, true)} disabled={loading || !shopId}
            title="重新从 TikTok 读取">
            <RotateCw className={`h-4 w-4 mr-1 ${loading ? "animate-spin" : ""}`} />{loading ? "读取中" : "重新读取"}
          </Button>
          <Button size="sm" variant="outline" disabled={loading || !raws.length} onClick={() => downloadSampleXlsx(raws, rules, shop?.region ?? shopId)}>
            <Download className="h-4 w-4 mr-1" />导出
          </Button>
          {fetchedAt && <span className="text-xs text-muted-foreground">读取于 {new Date(fetchedAt).toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>}
          <Popover>
            <PopoverTrigger asChild><Button size="sm" variant="ghost" className="h-8 w-8 p-0"><HelpCircle className="h-4 w-4" /></Button></PopoverTrigger>
            <PopoverContent className="w-96 text-xs space-y-2">
              <div className="font-medium">判定顺序</div>
              <div>① 勾选的「不批准」条件任一命中 → <b>不批准</b>；② 否则勾选的「推荐」条件<b>全部满足</b> → <b>推荐批准</b>；③ 其余 → <b>待审核</b>。未勾选的条件不参与。同一达人申请多个商品时取最保守的结论。</div>
              <div>表格里绿色 = 满足该条件，红色 = 不满足或命中不批准，无色 = 未勾选相关条件。</div>
              <div className="font-medium">数据来源</div>
              <div>粉丝、GMV、销量、履约率：TikTok 接口（GMV 为本币，按「设置 → 汇率设置」折美元；统计窗口以平台为准，未核验是否近 30 天）。</div>
              <div>发样 / 出素材：飞书建联表（同站点池所有同事，PH/PH2/PHL 合并），每晚同步；发样超过 14 天仍无 VID 算「未出素材」。</div>
              <div>商家 SKU：飞书「SKU匹配表-TK」，每晚同步。</div>
              <div>改条件立即重新分类，不重新读接口。数据缓存 {CACHE_HOURS} 小时：每天新加坡 07:10–07:58 服务器预拉全部店铺；点「重新读取」现读并更新服务器缓存（其他人打开即看到）。</div>
              <div className="font-medium">截止 · 批样</div>
              <div>批样按 SKU（申样单）：行首勾选 = 该达人全部 SKU；点「通过」后台排队处理，失败在右下角，需手动关闭。</div>
              <div>已过期 = 全部申样单过了审核截止，排最后、不计入推荐 / 待审核 / 不批准。</div>
              <div>达人列悬停：达人广场接口的等级、视频 GPM、渠道 / 类目占比、粉丝画像等；没返回的项不显示。</div>
              <div>截止：新加坡时间，24 小时内标红。</div>
              <div>批样权限：一般用户只能批自己负责的站点（飞书绩效配置表当前在任），站长 / 管理员全部站点。</div>
              <div>备注：按 SKU 分别保存，一位达人多个 SKU 时逐个列出。</div>
              <div>批样：「通过」只批平台可审批的申样单；勾选 → 批准所选，不勾 → 批准全部「推荐批准」。通过后每张申样单在「建联-自动」末尾登记一行（负责同事 = 自动，备注 = 网页批样 · 操作人）（一行一个 SKU，发样日期 = 新加坡今天，联系渠道 = 已通过样品中心申请）；建联表登记失败不会撤回批样，按提示手动补。</div>
            </PopoverContent>
          </Popover>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <span title={lockTip}>
              <Button size="sm" className="h-7 px-2 bg-green-600 hover:bg-green-700 text-white" disabled={!batch.length || loading}
                onClick={() => setConfirm(batch)}>
                <Check className="h-3.5 w-3.5 mr-1" />{pickedApps.length ? `批准所选 ${pickedApps.length}` : `按推荐批准 ${recApps.length}`}
              </Button>
            </span>
            <span className="mx-1 h-5 w-px bg-border" />
            {["全部", "推荐批准", "待审核", "不批准", "已处理", "已过期"].map((f) => (
              <Button key={f} size="sm" className="h-7 px-2" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)}>
                {f} {f === "全部" ? rows.length : f === "已过期" ? expiredRows.length : f === "已处理" ? reviewedRows.length : count(f)}
              </Button>
            ))}
          </div>
        </div>

        {/* 进度条 */}
        <div className="flex items-center gap-2">
          <Progress value={pct} className="h-2.5 flex-1" />
          <span className="text-xs text-muted-foreground whitespace-nowrap">
            {loading ? `读取中 · 已处理 ${prog.done}${prog.total ? `/${prog.total}` : ""} 条 · ${rows.length} 位达人` : raws.length ? `${raws.length} 条申样 · ${rows.length} 位达人` : "未读取"} · {pct}%
          </span>
        </div>

        {/* 条件（勾选才生效） */}
        <div className="rounded-md border px-3 py-2 space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="font-medium text-red-700 w-24">不批准（任一）</span>
            <label className="flex items-center gap-1 whitespace-nowrap">
              <Checkbox checked={rules.rejectNotApprovable} onCheckedChange={(v) => setRules({ ...rules, rejectNotApprovable: v === true })} />平台不可审批
            </label>
            <CondInput c={rules.rejectFulfillBelow} onChange={set("rejectFulfillBelow")} pre="履约率 <" post="%" />
            <CondInput c={rules.rejectUnfulfilled} onChange={set("rejectUnfulfilled")} pre="发样未出素材 ≥" post="次" />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="font-medium text-green-700 w-24">推荐（全部满足）</span>
            <CondInput c={rules.okFulfill} onChange={set("okFulfill")} pre="履约率 ≥" post="%" />
            <label className="flex items-center gap-1 whitespace-nowrap text-muted-foreground">
              <Checkbox checked={rules.okNoFulfillPass} disabled={!rules.okFulfill.on} onCheckedChange={(v) => setRules({ ...rules, okNoFulfillPass: v === true })} />无履约记录算满足
            </label>
            <CondInput c={rules.okGmvUsd} onChange={set("okGmvUsd")} pre="GMV ≥ $" w="w-20" />
            <CondInput c={rules.okFollowers} onChange={set("okFollowers")} pre="粉丝 ≥" w="w-20" />
            <CondInput c={rules.okUnits} onChange={set("okUnits")} pre="销量 ≥" post="件" />
            <Button size="sm" variant="ghost" className="h-7 px-2 ml-auto" onClick={() => setRules({ ...DEFAULT_RULES })}>恢复默认</Button>
          </div>
        </div>

        {diag.stale && <p className="text-xs text-red-600">后台函数 tts-export 还是旧版本（没有 GMV 美元、建联表、商家 SKU 等新列），请让 Lovable 重新部署 tts-export 后再「重新读取」。</p>}
        {diag.missing.length > 0 && <p className="text-xs text-red-600">「设置 → 汇率设置」缺少或未启用这些币种的汇率：{diag.missing.join("、")}，对应达人的 GMV 无法折美元（表里显示本币，标黄）。</p>}
        {errors.length > 0 && <p className="text-xs text-red-600">有 {errors.length} 处读取失败，首条：{errors[0]}</p>}

        <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs">
            {/* 表头不透明 + 置顶层：之前半透明，滚动时与数据行重叠（负责人 12-15） */}
            <thead className="bg-muted text-muted-foreground sticky top-0 z-10 shadow-[0_1px_0_hsl(var(--border))]">
              <tr>
                <th className="px-2 py-1.5 w-8">
                  <Checkbox aria-label="全选当前列表" checked={shown.some((r) => pendingApps(r).length) && shown.flatMap(pendingApps).every((a) => picked.has(a.appId))}
                    onCheckedChange={(v) => setPicked(v === true ? new Set(shown.flatMap(pendingApps).map((a) => a.appId)) : new Set())} />
                </th>
                {["意见", "达人", "截止", "粉丝", "GMV(USD)", CO_COL, "销量", "履约率", "发样/出素材/未出", "视频均播", "备注", "申样 SKU · 批样"].map((h) => (
                  <th key={h} className="px-2 py-1.5 text-left font-medium whitespace-nowrap"
                    aria-sort={sort?.k === h ? (sort.asc ? "ascending" : "descending") : SORT_KEYS[h] || h === CO_COL ? "none" : undefined}>
                    <span className="inline-flex items-center gap-1">
                      {SORT_KEYS[h] || h === CO_COL ? (
                        <button type="button" className="inline-flex items-center gap-0.5 hover:text-foreground" onClick={() => clickSort(h)}
                          aria-label={`按${h}排序`}>
                          {h}
                          {sort?.k === h ? (sort.asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ArrowUpDown className="h-3 w-3 opacity-40" />}
                        </button>
                      ) : h}
                      {h === "发样/出素材/未出" && <RegHelp />}
                      {h === CO_COL && <CoHelp />}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pg.rows.map((r) => (
                <tr key={r.appIds[0]} data-row className="border-t align-top hover:bg-muted/30">
                  <td className="px-2 py-1.5">
                    <Checkbox aria-label={`选择 ${r.username} 全部 SKU`} disabled={!pendingApps(r).length}
                      checked={pendingApps(r).length > 0 && pendingApps(r).every((a) => picked.has(a.appId)) ? true : pendingApps(r).some((a) => picked.has(a.appId)) ? "indeterminate" : false}
                      onCheckedChange={(v) => togglePick(pendingApps(r).map((a) => a.appId), v === true)} />
                  </td>
                  {/* 分类原因（原「理由」列，1218.690 撤列）：悬停 / 聚焦意见标签查看 */}
                  <td className="px-2 py-1.5">
                    <HoverCard openDelay={150}>
                      <HoverCardTrigger asChild>
                        <span tabIndex={r.reasons ? 0 : -1} aria-label={r.reasons ? `${r.advice}：${r.reasons}` : r.advice}
                          className={`rounded px-1.5 py-0.5 whitespace-nowrap ${r.reasons ? "cursor-help" : ""} ${ADVICE_STYLE[r.advice] ?? ""}`}>{r.advice}</span>
                      </HoverCardTrigger>
                      {r.reasons && <HoverCardContent align="start" className="w-72 p-2 text-xs">{r.reasons}</HoverCardContent>}
                    </HoverCard>
                  </td>
                  <td className={`px-2 py-1.5 ${r.marks.approvable === "fail" ? MARK_STYLE.fail : ""}`}>
                    <div className="flex items-center gap-2 min-w-44">
                      {r.avatar ? <img src={r.avatar} alt="" className="h-7 w-7 rounded-full object-cover" referrerPolicy="no-referrer" /> : <div className="h-7 w-7 rounded-full bg-muted" />}
                      {/* 固定三行：昵称 / 用户名 / ID（负责人 12-15） */}
                      <CreatorDetailHover d={r.detail} label={`@${r.username} 达人详情`}>
                        <div className="font-medium text-foreground truncate" title={r.nickname}>{r.nickname || "—"}</div>
                        <div className="text-muted-foreground truncate">@{r.username}</div>
                        <div className="text-muted-foreground tabular-nums whitespace-nowrap">{r.ttUid ? `ID ${r.ttUid}` : "ID —"}</div>
                      </CreatorDetailHover>
                    </div>
                  </td>
                  <td className="px-2 py-1.5 whitespace-nowrap">{r.apps.every(isReviewed) ? <ReviewedMark rv={lastReview(r.apps.map((a) => reviews[a.appId]))} /> : <Deadline ts={r.deadlineTs} local={r.deadline} />}</td>
                  <td className={`px-2 py-1.5 whitespace-nowrap ${MARK_STYLE[r.marks.followers]}`}>{fmt(r.followers)}</td>
                  <td className={`px-2 py-1.5 whitespace-nowrap ${MARK_STYLE[r.marks.gmv]}`} title={r.gmvLocal !== null ? `${fmt(r.gmvLocal, 2)} ${r.currency}` : "接口未返回 GMV"}>
                    {r.gmvUsd !== null ? `$${fmt(r.gmvUsd)}` : r.gmvLocal !== null ? <span className="rounded bg-amber-100 px-1 text-amber-800">{fmt(r.gmvLocal)} {r.currency || "本币"}</span> : "—"}
                  </td>
                  <td className="px-2 py-1.5 whitespace-nowrap"><CoGmvCell g={coGmv ? coGmv[normHandle(r.username)] ?? null : undefined} handle={r.username} onOpen={openCo} /></td>
                  <td className={`px-2 py-1.5 ${MARK_STYLE[r.marks.units]}`}>{fmt(r.units)}</td>
                  <td className={`px-2 py-1.5 ${MARK_STYLE[r.marks.fulfill]}`}>{r.fulfill === null ? "无" : `${r.fulfill}%`}</td>
                  <td className={`px-2 py-1.5 whitespace-nowrap ${MARK_STYLE[r.marks.unfulfilled]}`}>
                    <HoverCard openDelay={150}>
                      <HoverCardTrigger asChild>
                        <span className="cursor-help underline decoration-dotted underline-offset-2">
                          {r.regSamples} / {r.regVid} / {r.regOpen}
                          {r.apiOnly > 0 && <span className="ml-1 rounded bg-amber-100 px-1 text-amber-800 no-underline" aria-label={`接口发样 ${r.apiOnly} 次，飞书未登记`}>接口+{r.apiOnly}</span>}
                          {/* 副行：归因 BD（无则建联表同事）+ 右侧上次互动日期；都没有则空白（负责人 12-16：不另设归因列） */}
                          {(r.ownerBd || r.regStaff || r.actDate) && (
                            <div className="font-normal whitespace-nowrap">
                              <span className={r.ownerBd ? "text-foreground" : "text-muted-foreground"}>{r.ownerBd || r.regStaff}</span>
                              {r.actDate && <span className={`ml-1.5 tabular-nums ${r.actType.includes("接口") ? "text-amber-700" : "text-foreground"}`}>{r.actDate.slice(5)}</span>}
                            </div>
                          )}
                        </span>
                      </HoverCardTrigger>
                      <HoverCardContent align="start" className="w-auto max-w-[800px] p-2">
                        {/* 归因依据 + 上次互动并入同一个悬浮窗（负责人 12-18：原副行另有一个小提示，两窗重叠） */}
                        {(r.ownerWhy || r.actType) && (
                          <div className="mb-2 border-b px-1 pb-2 text-xs leading-5">
                            {r.ownerWhy && r.ownerWhy.split("\n").map((l, i) => <div key={i} className={i ? "" : "font-medium"}>{l}</div>)}
                            {/* 归因依据最后一行已是同一天的互动时不重复显示（1219） */}
                            {r.actType && !(r.ownerWhy && r.actDate && r.ownerWhy.includes(r.actDate)) && <div className="text-muted-foreground">上次互动 {r.actDate} {r.actType}</div>}
                          </div>
                        )}
                        <RegHistory items={r.regItems} />
                      </HoverCardContent>
                    </HoverCard>
                  </td>
                  <td className="px-2 py-1.5">{fmt(r.plays)}</td>
                  <td className="px-2 py-1.5 min-w-56">
                    <SkuNotes who={`@${r.username}`} items={r.apps.map((a) => ({ id: a.appId, sku: a.merchantSku || a.sku || a.skuId, note: notes[a.appId] }))}
                      onSave={(id, t) => saveNote(shopId, id, t)} />
                  </td>
                  {/* 申样 SKU · 批样：一个申样单一行，SKU 右侧即该 SKU 的批样按钮（负责人 12-16） */}
                  <td className="px-2 py-1.5 whitespace-nowrap"><ApproveCell r={r} done={done} reviews={reviews} busy={busy} picked={picked} multi={r.apps.length > 1} lockTip={lockTip}
                    onPick={(id, on) => togglePick([id], on)} onApprove={(a) => setConfirm([a])} /></td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={14} className="px-2 py-6 text-center text-muted-foreground">{loading ? "" : loadErr ? "读取失败" : "暂无数据"}</td></tr>}
              <PadRows n={pg.pad} cols={14} h={pg.rowHeight} className="border-t" />
            </tbody>
          </table>
        </div>
        <PagerBar {...pg.nav} info={`共 ${shown.length.toLocaleString("en-US")} 个达人`} />
      </CardContent>
      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>批样通过 {confirm?.length ?? 0} 个 SKU</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1 text-sm">
                <div>{new Set(confirm?.map((a) => a.openId || a.username)).size} 位达人 · 登记到「建联-自动」</div>
                <div className="max-h-40 overflow-auto text-xs text-muted-foreground">{confirm?.map((a) => `@${a.username}（${a.merchantSku || a.sku || a.skuId}）`).join("，")}</div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm) enqueue(confirm); setConfirm(null); }}>通过</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <FailStack fails={fails} onClose={(id) => setFails((x) => x.filter((f) => f.id !== id))} />
    </Card>
  );
}

const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");

/** 备注（1222.727，负责人 12-22）：按 SKU（= 申样单）存；合并成一行的几个 SKU 逐个列出，各改各的 */
export function SkuNotes({ who, items, onSave }: { who: string; items: { id: string; sku: string; note?: Note }[]; onSave: (id: string, t: string) => Promise<unknown> }) {
  const multi = items.length > 1;
  return (
    <div className="space-y-0.5">
      {items.map((x) => (
        <div key={x.id} className="flex items-start gap-1">
          {multi && <span aria-hidden className="w-24 shrink-0 truncate py-1 text-xs leading-4 text-muted-foreground" title={x.sku}>{x.sku}</span>}
          <NoteCell label={`${who} ${x.sku} 备注`} note={x.note} onSave={(t) => onSave(x.id, t)} />
        </div>
      ))}
    </div>
  );
}

/** 一个 SKU 的备注：失焦或回车保存，Shift+回车换行，Esc 放弃；悬停看最后修改人、时间 */
function NoteCell({ label, note: last, onSave }: { label: string; note?: Note; onSave: (t: string) => Promise<unknown> }) {
  const value = last?.[0] ?? "";
  const [t, setT] = React.useState(value);
  const [st, setSt] = React.useState<"idle" | "saving" | "err">("idle");
  const skip = React.useRef(false);
  React.useEffect(() => { setT(value); }, [value]);
  const commit = async () => {
    if (skip.current) { skip.current = false; return; }
    const v = t.trim();
    if (v === value) { setT(value); return; }
    setSt("saving");
    try { await onSave(v); setSt("idle"); } catch (e) { setSt("err"); toast.error(`备注保存失败：${(e as Error).message}`); }
  };
  return (
    <textarea aria-label={label} rows={1} maxLength={500} value={t} disabled={st === "saving"}
      title={st === "err" ? "保存失败，离开输入框即重试" : last ? `${last[0] ? "" : "已清空 · "}${last[1] || "—"} · ${sgTime(last[2])}` : undefined}
      onChange={(e) => { setT(e.target.value); if (st === "err") setSt("idle"); }}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === "Escape") { skip.current = true; setT(value); e.currentTarget.blur(); }
      }}
      className={`block w-full min-w-0 max-h-24 resize-y [field-sizing:content] rounded border bg-transparent px-1.5 py-1 text-xs leading-4 outline-none focus:ring-1 focus:ring-ring
        ${st === "err" ? "border-red-400" : t ? "border-border" : "border-gray-200 bg-gray-50/50 hover:border-border"} ${st === "saving" ? "opacity-60" : ""}`} />
  );
}
/** 多张申样单取最后一次审核 */
const lastReview = (xs: (Review | undefined)[]) => xs.filter((x): x is Review => !!x).sort((a, b) => (a[2] < b[2] ? 1 : -1))[0];
/** 审核结果 → 文字、颜色（1218.685：TikTok 后台的拒绝 / 过期 / 达人撤回也读回来） */
const RV_LABEL: Record<string, [string, string]> = {
  APPROVED: ["已通过", "text-green-700"], REJECTED: ["已拒绝", "text-red-700"],
  EXPIRED: ["已过期", "text-muted-foreground"], WITHDRAWN: ["达人撤回", "text-muted-foreground"], CANCELLED: ["已取消", "text-muted-foreground"],
};
const rvLabel = (rv: Review) => RV_LABEL[rv[0]] ?? RV_LABEL.CANCELLED;
/** 截止列：全部申样单已审 → 已通过 / 已拒绝 / 已过期 / 达人撤回 + 副行操作人（TikTok 后台审的显示「TikTok后台」）、时间（新加坡）（负责人 12-18） */
function ReviewedMark({ rv }: { rv?: Review }) {
  if (!rv) return <span className="text-green-700 font-medium">已通过</span>;
  const [text, cls] = rvLabel(rv);
  return (
    <div>
      <div className={`font-medium ${cls}`}>{text}</div>
      <div className="text-muted-foreground tabular-nums">{rv[1] || "—"} {sgTime(rv[2])}</div>
    </div>
  );
}

/** 审核截止：新加坡时间；24 小时内红色；悬停看店铺当地时间 */
function Deadline({ ts, local }: { ts: number | null; local: string }) {
  if (!ts) return <span className="text-muted-foreground">—</span>;
  const d = new Date((ts + 8 * 3600) * 1000).toISOString();
  const left = (ts * 1000 - Date.now()) / 86400_000;
  return (
    <div title={local ? `店铺当地 ${local}` : undefined} className={left < 1 ? "text-red-700 font-medium" : ""}>
      <div className="tabular-nums">{d.slice(5, 10)} {d.slice(11, 16)}</div>
      <div className={left < 1 ? "" : "text-muted-foreground"}>{left <= 0 ? "已过期" : left < 1 ? `剩 ${Math.max(1, Math.round(left * 24))} 小时` : `剩 ${Math.floor(left)} 天`}</div>
    </div>
  );
}

/** 批样列（1216.633 按 SKU）：每个申样单一行 — 可审 → [勾选] 通过 SKU；处理中；✓ 第 N 行；✗ 失败可重试；已过期 / 不可审批 */
function ApproveCell({ r, done, reviews, busy, picked, multi, lockTip, onPick, onApprove }: {
  r: SampleCreatorRow; done: Record<string, ReviewResult & { sheet?: string | null }>; reviews: Record<string, Review>; busy: Set<string>; picked: Set<string>; multi: boolean;
  /** 有值 = 本账号不能批这个站点（悬停显示原因） */
  lockTip?: string;
  onPick: (id: string, on: boolean) => void; onApprove: (a: Classified) => void;
}) {
  return (
    <div className="space-y-1">
      {r.apps.map((a) => {
        const sku = a.merchantSku || a.sku || a.skuId;
        const res = done[a.appId];
        const rv = reviews[a.appId];
        const can = a.approvable !== false && !isExpired(a) && !res?.ok && !rv && !busy.has(a.appId);
        return (
          <div key={a.appId} className="h-6 flex items-center gap-1.5">
            {multi && <Checkbox aria-label={`选择 @${r.username} ${sku}`} disabled={!can || !!lockTip} checked={can && picked.has(a.appId)} onCheckedChange={(v) => onPick(a.appId, v === true)} />}
            {!multi && <span className="w-4 shrink-0" aria-hidden />}
            <span className="w-40 shrink-0 truncate" title={[sku, a.product].filter(Boolean).join("\n")}>{sku}</span>
            {busy.has(a.appId) ? <span className="text-muted-foreground">处理中…</span>
              : res?.ok ? <span className="text-green-700" title={res.row ? `${res.sheet ?? ""} 第 ${res.row} 行` : "未登记建联表"}>✓ {res.row ? `第 ${res.row} 行` : "未登记"}</span>
              : rv ? <span className={rvLabel(rv)[1]} title={`${rv[1] || "—"} · ${sgTime(rv[2])}`}>{rv[0] === "APPROVED" ? "✓ " : rv[0] === "REJECTED" ? "✗ " : ""}{rvLabel(rv)[0]}</span>
              : can ? (
                <span title={lockTip}>
                  <Button size="sm" variant="outline" className="h-6 px-2 text-xs border-green-600 text-green-700 hover:bg-green-50" onClick={() => onApprove(a)}
                    disabled={!!lockTip} aria-label={`批样通过 @${r.username} ${sku}`}>通过</Button>
                </span>
              ) : <span className="text-muted-foreground" title={a.disReasons || undefined}>{isExpired(a) ? "已过期" : "不可审批"}</span>}
            {res && !res.ok && !busy.has(a.appId) && <span className="text-red-700" title={res.error}>✗</span>}
          </div>
        );
      })}
    </div>
  );
}

type Fail = { id: string; who: string; text: string };
/** 右下角失败提示：不自动消失、手动关闭、新的在下面往上叠；悬停 / 聚焦展开全文 */
function FailStack({ fails, onClose }: { fails: Fail[]; onClose: (id: string) => void }) {
  if (!fails.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex max-h-[70vh] w-96 flex-col gap-2 overflow-auto" role="alert" aria-live="assertive">
      {fails.map((f) => (
        <div key={f.id} tabIndex={0} className="group rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 shadow-md outline-none focus:ring-2 focus:ring-red-400">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium truncate group-hover:whitespace-normal group-focus:whitespace-normal">{f.who}</div>
              <div className="line-clamp-1 group-hover:line-clamp-none group-focus:line-clamp-none">{f.text}</div>
            </div>
            <button type="button" aria-label="关闭" className="shrink-0 rounded px-1 text-red-700 hover:bg-red-100" onClick={() => onClose(f.id)}>×</button>
          </div>
        </div>
      ))}
    </div>
  );
}

const CO_COL = "出单 7/30天";
const usd = (c: number) => { const v = c / 100; return v >= 10000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v).toLocaleString()}`; };
function CoHelp() {
  return (
    <HelpTip label={CO_COL}>
      <div className="pb-4"><Bullets items={[
        "= 达人出单页同一数据 · GMV Max 素材 GMV（USD）· 全部站点",
        "按达人用户名匹配 · 商品卡不算",
        "7 天 = 新加坡今天往回 7 天（含今天）· 第二行 = 订单数",
        "悬停 = GMV 前三站点 / SKU · 点击 → 达人出单（近 30 天）搜该达人",
      ]} /></div>
    </HelpTip>
  );
}
/** 出单 7/30 天：g = undefined 读取中 / null 无出单 */
function CoGmvCell({ g, handle, onOpen }: { g: CreatorGmv | null | undefined; handle: string; onOpen: (h: string) => void }) {
  if (g === undefined) return <span className="text-muted-foreground">…</span>;
  if (!g) return <span className="text-muted-foreground">—</span>;
  const [g7, g30, o7, o30, sites, skus, nSite, nSku] = g;
  const list = (title: string, xs: [string, number, number][], n: number) => (
    <table className="tabular-nums">
      <thead className="text-muted-foreground"><tr>
        <th className="pr-3 text-left font-medium">{title}{n > 3 ? ` · 前 3 / ${n}` : ""}</th><th className="pr-3 text-right font-medium">7 天</th><th className="text-right font-medium">30 天</th>
      </tr></thead>
      <tbody>{xs.map(([k, a30, a7]) => <tr key={k}><td className="pr-3">{k}</td><td className="pr-3 text-right">{usd(a7)}</td><td className="text-right">{usd(a30)}</td></tr>)}</tbody>
    </table>
  );
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild>
        <button type="button" className="tabular-nums text-left underline decoration-dotted underline-offset-2 hover:text-primary" onClick={() => onOpen(handle)}
          aria-label={`@${handle} 近 7 天 ${usd(g7)}、近 30 天 ${usd(g30)}，打开达人出单`}>
          <div>{usd(g7)} <span className="text-muted-foreground">/</span> {usd(g30)}</div>
          <div className="text-muted-foreground">{o7} / {o30} 单</div>
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-auto p-2 text-xs space-y-2">
        {list("站点", sites, nSite)}
        {list("SKU", skus, nSku)}
      </HoverCardContent>
    </HoverCard>
  );
}

const ST_STYLE: Record<string, string> = { "已出素材": "text-green-700", "未出素材": "text-red-700", "拍摄中": "text-amber-700" };
/** 悬停：飞书建联表发样明细，固定 6 列，按发样日期倒序 */
const SRC_STYLE: Record<string, string> = { "飞书": "bg-muted text-muted-foreground", "接口": "bg-amber-100 text-amber-800", "两边": "bg-green-100 text-green-800" };
/** 「发样/出素材/未出」列标题旁的说明（负责人 12-16：放列标题，不放每个悬停框） */
function RegHelp() {
  return (
    <HelpTip label="发样/出素材/未出">
      <div className="pb-4"><Bullets items={[
        "数字 = 飞书发样次数 / 出素材 / 未出素材",
        "飞书：同一次发样（日期 + SKU + 同事）合并一行",
        "发样超 14 天无 VID = 未出素材",
        "「接口+N」= 申样单接口已发样、BD 未登记 N 次 · 不计入数字和「未出素材」条件",
        "接口：日期 = 申请日，状态取申样单",
        "两边 = 同 SKU · 飞书发样日在申请日 -3～+30 天",
        "副行 BD = 归因 BD（同 GMV 归因口径）· 灰字 = 无归因时的建联表同事",
        "副行日期 = 上次发样 / 回素材 · 橙色 = 来自接口",
      ]} /></div>
    </HelpTip>
  );
}

function RegHistory({ items }: { items: RegItem[] }) {
  if (!items.length) return <div className="text-xs text-muted-foreground px-1">飞书建联表（同站点池）和本店申样单都没有该达人的发样记录</div>;
  return (
    <div className="max-h-72 overflow-y-auto overflow-x-hidden">
      <table className="text-xs">
        <thead className="text-muted-foreground sticky top-0 bg-popover">
          <tr>{["来源", "日期", "SKU", "同事", "状态", "VID", "视频发布"].map((h) => <th key={h} className="px-2 py-1 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {items.map((x, i) => {
            // 一次发样多条素材：VID 与发布日各占一行、行高一致，两列逐行对齐；其他列只在首行（负责人 12-16）
            const vs = x.vids?.length ? x.vids : x.vid ? [{ v: x.vid, p: x.post }] : [];
            return (
              <tr key={i} className="border-t align-top leading-5">
                <td className="px-2 py-1 whitespace-nowrap"><span className={`rounded px-1 ${SRC_STYLE[x.src ?? "飞书"]}`} title={x.api ? `接口状态：${x.api}` : undefined}>{x.src === "接口" ? "接口·未登记" : x.src ?? "飞书"}</span></td>
                <td className="px-2 py-1 whitespace-nowrap tabular-nums">{x.d}</td>
                <td className="px-2 py-1 max-w-48 break-all">{x.sku || "—"}</td>
                <td className="px-2 py-1 whitespace-nowrap">{x.staff}</td>
                <td className={`px-2 py-1 whitespace-nowrap font-medium ${ST_STYLE[x.st] ?? ""}`}>{x.st}{vs.length > 1 ? ` ×${vs.length}` : ""}</td>
                <td className="px-2 py-1 whitespace-nowrap tabular-nums">
                  {vs.length ? vs.map((v) => <div key={v.v} className="h-5 leading-5"><a className="underline" href={`https://www.tiktok.com/@artphro/video/${v.v}`} target="_blank" rel="noreferrer">{v.v}</a></div>) : <div className="h-5 leading-5">—</div>}
                </td>
                <td className="px-2 py-1 whitespace-nowrap tabular-nums">
                  {vs.length ? vs.map((v) => <div key={v.v} className="h-5 leading-5">{v.p || "—"}</div>) : <div className="h-5 leading-5">—</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// 达人广场一级类目（PH 店 /product/202309/categories 2026-12-16 实取，parent_id=0；其他站点 ID 是否相同未核验，查不到显示 ID）
const TOP_CATEGORY: Record<string, string> = {
  "600001": "家居用品", "600024": "厨具", "600154": "家纺布艺", "600942": "家用电器", "601152": "女装和内衣", "601303": "穆斯林时尚", "601352": "鞋靴",
  "601450": "美妆个护", "601739": "手机和电子产品", "601755": "电脑和办公设备", "602118": "宠物用品", "602284": "母婴用品", "603014": "运动与户外",
  "604206": "玩具和爱好", "604453": "家具", "604579": "工具及五金", "604968": "家居装修", "605196": "汽车和摩托车相关", "605248": "时尚配饰",
  "700437": "食品饮料", "700645": "健康保健", "801928": "图书、杂志和音乐", "802184": "童装", "824328": "男装与男士内衣", "824584": "箱包",
  "856720": "二手", "951432": "收藏品", "953224": "珠宝配饰和衍生品",
};

/** 达人列悬停 / 键盘聚焦 / 点按：达人广场接口补充字段（负责人 12-16 选「只加悬停」）；接口没返回的行不显示 */
function CreatorDetailHover({ d, label, children }: { d: CreatorDetail | null; label: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const timer = React.useRef<number | undefined>(undefined);
  const box = <div className="leading-tight min-w-0 max-w-60">{children}</div>;
  if (!d) return box;
  const pct = (v?: number) => (v === undefined ? undefined : `${v}%`);
  const num = (v?: number) => (v === undefined ? undefined : v.toLocaleString());
  const lines: [string, string | undefined][] = [
    ["等级", d.lv !== undefined ? `LV${d.lv}${d.rising ? " · 潜力新星" : ""}` : undefined],
    ["样品分", d.sample !== undefined ? String(d.sample) : undefined],
    ["90 天履约分", d.ful90 !== undefined ? String(d.ful90) : undefined],
    ["视频 GPM", d.vgpm !== undefined ? `${d.vgpm.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${d.gpmCur ?? ""}`.trim() : undefined],
    ["带货视频 / 推广商品", d.vids !== undefined || d.prods !== undefined ? `${num(d.vids) ?? "—"} / ${num(d.prods) ?? "—"}` : undefined],
    ["品牌合作", num(d.brands)],
    ["GMV 渠道", [d.video !== undefined && `视频 ${d.video}%`, d.live && `直播 ${d.live}%`, d.card && `商品卡 ${d.card}%`].filter(Boolean).join(" · ") || undefined],
    ["主类目", d.cat ? `${TOP_CATEGORY[d.cat.id ?? ""] ?? d.cat.id} ${d.cat.pct}%` : undefined],
    ["粉丝", [d.female !== undefined && `女 ${pct(d.female)}`, d.male !== undefined && `男 ${pct(d.male)}`, d.age && `${d.age.k} 岁 ${d.age.pct}%`].filter(Boolean).join(" · ") || undefined],
    ["视频均赞 / 评 / 转", d.like !== undefined ? `${num(d.like)} / ${num(d.cmt) ?? "—"} / ${num(d.shr) ?? "—"}` : undefined],
    ["视频互动率", d.eng],
    ["平均佣金率", d.comm !== undefined ? `${Number(d.comm) / 100}%` : undefined],
    ["卖家评分", d.rating !== undefined ? String(d.rating) : undefined],
    ["GMV 区间", d.gmvRange],
    ["客单价", d.aov],
  ];
  const shown = lines.filter(([, v]) => v);
  const enter = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(true), 150); };
  const leave = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 120); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className="text-left cursor-help rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          onMouseEnter={enter} onMouseLeave={leave} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
          {box}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[360px] p-2 text-xs" onMouseEnter={enter} onMouseLeave={leave}
        onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {shown.map(([k, v]) => (
            <React.Fragment key={k}><dt className="text-muted-foreground whitespace-nowrap">{k}</dt><dd className="tabular-nums">{v}</dd></React.Fragment>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

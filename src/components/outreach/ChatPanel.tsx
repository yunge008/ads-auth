import * as React from "react";
import { Download, RotateCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateRangePicker } from "@/components/DateRangePicker";
import { BlockLoading, LoadError } from "@/components/Loading";
import { useIsAdmin } from "@/lib/account";
import { sgToday, shiftDay } from "@/lib/date-range";
import { hub, pct, sgTime, type ChatMsg, type ChatRes, type ChatStat } from "@/lib/outreachHub";
import { Help, HubTable, saveXlsx, SEL, SubTabs, SyncStatus, type Col } from "@/components/outreach/HubParts";

/** 对话分析（第 4 步，1223.744）：每天同步一次，只读；不能在这里回复 */
type View = "bd" | "tpl" | "month" | "find";
const NONE = "未识别";
const wait = (min: number | null) => (min === null ? "—" : min < 60 ? `${min} 分钟` : min < 2880 ? `${(min / 60).toFixed(1)} 小时` : `${(min / 1440).toFixed(1)} 天`);

/** find = 从别的 TAB 点过来要看的达人 */
export function ChatPanel({ find }: { find: { handle: string; at: number } | null }) {
  const admin = useIsAdmin();
  const yesterday = shiftDay(sgToday(), -1);
  const [view, setView] = React.useState<View>(find ? "find" : "bd");
  const [from, setFrom] = React.useState(() => shiftDay(yesterday, -29));
  const [to, setTo] = React.useState(yesterday);
  const [shop, setShop] = React.useState("");
  const [data, setData] = React.useState<{ key: string; rows: ChatStat[]; own_only: boolean } | null>(null);
  const [sites, setSites] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const seq = React.useRef(0);
  React.useEffect(() => { if (find) setView("find"); }, [find]);

  const key = `${view}|${from}|${to}|${shop}`;
  const load = React.useCallback(async () => {
    if (view === "find") return;
    const my = ++seq.current;
    setBusy(true); setErr("");
    try {
      const r = await hub<{ rows: ChatStat[]; sites: Record<string, string>; own_only: boolean }>("chat_stats", { from, to, group: view, ...(shop && { shop_id: shop }) });
      if (my === seq.current) { setData({ key, rows: r.rows, own_only: r.own_only }); setSites(r.sites); }
    } catch (e) {
      if (my === seq.current) setErr((e as Error).message);
    } finally {
      if (my === seq.current) setBusy(false);
    }
  }, [view, from, to, shop, key]);
  React.useEffect(() => { void load(); }, [load]);

  const rows = React.useMemo(() => (data?.key === key ? data.rows : []), [data, key]);
  const convs = rows.reduce((s, r) => s + r.convs, 0), unk = rows.filter((r) => !r.bd).reduce((s, r) => s + r.convs, 0);
  const rate = (v: (r: ChatStat) => number): Pick<Col<ChatStat>, "right" | "sort" | "cell"> => ({
    right: true, sort: (r) => (r.convs ? v(r) / r.convs : 0),
    cell: (r) => <span title={`${v(r)} / ${r.convs}`}>{pct(v(r), r.convs)}</span>,
  });
  const nums: Col<ChatStat>[] = [
    { k: "convs", title: "触达达人", w: "9%", right: true, sort: (r) => r.convs, cell: (r) => r.convs.toLocaleString("en-US") },
    { k: "msgs", title: "发出消息", w: "9%", right: true, sort: (r) => r.msgs, cell: (r) => r.msgs.toLocaleString("en-US") },
    { k: "rep", title: "回复率", w: "9%", ...rate((r) => r.replied) },
    { k: "med", title: "回复用时", w: "10%", right: true, sort: (r) => r.med_min ?? 9e9, cell: (r) => wait(r.med_min) },
    { k: "sm", title: "申样率", w: "9%", ...rate((r) => r.sm) },
    { k: "sc", title: "挂车率", w: "9%", ...rate((r) => r.sc) },
    { k: "od", title: "出单率", w: "9%", ...rate((r) => r.od) },
  ];
  const bdCol: Col<ChatStat> = { k: "bd", title: "发送人", w: view === "tpl" ? "10%" : undefined, sort: (r) => r.bd || "~", cell: (r) => r.bd || <span className="text-muted-foreground">{NONE}</span> };
  const cols: Col<ChatStat>[] = view === "tpl"
    ? [{ k: "text", title: "话术", cell: (r) => <Text t={r.text ?? ""} /> }, bdCol, ...nums]
    : view === "month" ? [{ k: "g", title: "月份", w: "12%", sort: (r) => r.g, cell: (r) => r.g }, bdCol, ...nums] : [bdCol, ...nums];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SubTabs label="对话分析视图" value={view} onChange={(v) => setView(v as View)} items={[["bd", "按 BD"], ["tpl", "按话术"], ["month", "按月"], ["find", "查聊天"]]} />
        <SyncStatus admin={admin} onDone={() => void load()} />
      </div>
      {/* 查聊天保持挂载：切回统计再回来，查到的记录还在 */}
      <div hidden={view !== "find"}><FindChat find={find} /></div>
      {view !== "find" && (
        <div className="relative min-h-60 space-y-3">
          <BlockLoading show={busy} error={err} onRetry={() => void load()} />
          <div className="flex flex-wrap items-center gap-2">
            <DateRangePicker className="h-9" start={from} end={to} max={yesterday} onChange={(s, e) => { setFrom(s); setTo(e); }} />
            <select aria-label="站点" className={SEL} value={shop} onChange={(e) => setShop(e.target.value)}>
              <option value="">全部站点</option>{Object.entries(sites).sort((a, b) => a[1].localeCompare(b[1])).map(([id, s]) => <option key={id} value={id}>{s}</option>)}
            </select>
            <Button size="sm" variant="outline" className="h-9" disabled={!rows.length} aria-label="导出"
              onClick={() => saveXlsx(`对话分析_${view === "bd" ? "按BD" : view === "tpl" ? "按话术" : "按月"}_${from}_${to}`, { 对话分析: rows.map((r) => ({ ...(view === "month" && { 月份: r.g }), ...(view === "tpl" && { 话术: r.text ?? "" }), 发送人: r.bd || NONE, 触达达人: r.convs, 发出消息: r.msgs, 回复: r.replied, 回复率: pct(r.replied, r.convs), 回复用时中位数_分钟: r.med_min ?? "", 申样: r.sm, 挂车: r.sc, 出单: r.od })) })}>
              <Download className="h-4 w-4" />
            </Button>
            <Button size="sm" variant="outline" className="h-9" onClick={() => void load()} disabled={busy} aria-label="刷新"><RotateCw className="h-4 w-4" /></Button>
            <Help text={[
              "来源：TikTok 达人私信 · 每天新加坡 08:00–08:58 同步，正文留 6 个月",
              "TikTok 不给发送人；按 插件群发记录 → 计划卡片的建立人 识别",
              `对不上的算「${NONE}」，不猜到某个人头上`,
              "触达 = 期内给该达人发过消息，一位达人算一次",
              "回复率：第一条消息后 7 天内达人回了",
              "申样率、出单率：第一条消息后 14 天内有申样 / 有效订单",
              "挂车率：该达人在任一定向计划里已挂车",
              "话术 = 同一句话发给 ≥5 位达人",
              "最近几天的数会偏低：7 天 / 14 天还没到",
            ]} />
            {!!convs && !data?.own_only && <span className="ml-auto text-sm tabular-nums">触达 {convs.toLocaleString("en-US")} · {NONE} {pct(unk, convs)}</span>}
          </div>
          <HubTable key={view} cols={cols} rows={rows} rowKey={(r) => `${r.g}|${r.bd}`} initSort={view === "month" ? "g" : "convs"} empty={busy || err ? "" : "无记录"} />
        </div>
      )}
    </div>
  );
}

function Text({ t }: { t: string }) {
  const [open, setOpen] = React.useState(false);
  return <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`w-full break-words text-left ${open ? "whitespace-pre-wrap" : "line-clamp-2"}`}>{t}</button>;
}

const TYPE: Record<string, string> = { TARGET_COLLABORATION_CARD: "定向计划卡片", PRODUCT_CARD: "商品卡片", FREE_SAMPLE_CARD: "样品卡片", IMAGE: "图片", VIDEO: "视频", EMOTICONS: "表情" };
const SRC = { plugin: "插件群发记录", card: "计划卡片的建立人", none: "" };

function FindChat({ find }: { find: { handle: string; at: number } | null }) {
  const [h, setH] = React.useState("");
  const [res, setRes] = React.useState<ChatRes | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [shop, setShop] = React.useState("");
  const seq = React.useRef(0);
  const go = React.useCallback(async (v: string) => {
    if (!v.trim()) return;
    const my = ++seq.current;
    setBusy(true); setErr("");
    try {
      const r = await hub<ChatRes>("chat_creator", { handle: v });
      if (my === seq.current) { setRes(r); setShop(r.rows[0]?.shop_id ?? ""); }
    } catch (e) {
      if (my === seq.current) setErr((e as Error).message);
    } finally {
      if (my === seq.current) setBusy(false);
    }
  }, []);
  React.useEffect(() => { if (find) { setH(find.handle); void go(find.handle); } }, [find, go]);

  const shops = [...new Set((res?.rows ?? []).map((m) => m.shop_id))];
  const msgs = (res?.rows ?? []).filter((m) => m.shop_id === shop).reverse();
  const owner = res?.owners[shop] ?? "";
  const boxRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight; }, [res, shop]);

  return (
    <div className="relative min-h-60 space-y-3">
      <BlockLoading show={busy} />
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void go(h); }}>
        <Input aria-label="达人用户名" placeholder="达人用户名" value={h} onChange={(e) => setH(e.target.value)} className="h-9 w-56" />
        <Button size="sm" className="h-9" type="submit" disabled={busy || !h.trim()} aria-label="查询"><Search className="h-4 w-4" /></Button>
        {shops.length > 1 && <SubTabs label="站点" value={shop} onChange={setShop} items={shops.map((s) => [s, res!.sites[s] ?? s])} />}
        <Help text={["最近 300 条 · 只读，回复去 TikTok 后台", "发送人灰字「可能是」= 该达人当前归属人，TikTok 没给、系统也对不上", "一般用户只看得到：归属自己、自己负责站点、自己发过消息的达人"]} />
      </form>
      {err && <LoadError error={err} onRetry={() => void go(h)} />}
      {res && !msgs.length && <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">{res.hidden ? `@${res.handle} 的聊天不在你的查看范围` : `@${res.handle} 没有聊天记录`}</p>}
      {!!msgs.length && (
        <div ref={boxRef} role="log" aria-label={`@${res!.handle} 聊天记录`} className="max-h-[calc(100vh-15rem)] space-y-3 overflow-y-auto rounded-md border bg-muted/20 p-4">
          {msgs.map((m, i) => <Msg key={m.id} m={m} handle={res!.handle} owner={owner} day={i === 0 || sgTime(m.at).slice(0, 5) !== sgTime(msgs[i - 1].at).slice(0, 5)} />)}
        </div>
      )}
    </div>
  );
}

function Msg({ m, handle, owner, day }: { m: ChatMsg; handle: string; owner: string; day: boolean }) {
  const t = sgTime(m.at), body = m.content || `[${TYPE[m.type] ?? m.type}]${m.ref ? ` ${m.ref}` : ""}`;
  return (
    <>
      {day && <div className="text-center text-xs text-muted-foreground tabular-nums">{t.slice(0, 5)}</div>}
      {m.who === "system"
        ? <div className="mx-auto max-w-lg text-center text-xs text-muted-foreground">{body} · {t.slice(6)}</div>
        : (
          <div className={m.who === "shop" ? "ml-auto max-w-[70%] text-right" : "max-w-[70%]"}>
            <div className="mb-0.5 text-xs text-muted-foreground tabular-nums">
              {m.who === "creator" ? `@${handle}`
                : m.bd ? <span className="font-medium text-foreground" title={`识别自${SRC[m.src ?? "none"]}`}>{m.bd}</span>
                : <span className="opacity-70">{owner ? `可能是 ${owner}` : NONE}</span>} · {t.slice(6)}
            </div>
            <div className={`inline-block whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-left text-sm ${m.who === "shop" ? "bg-primary/10" : "bg-background"}`}>{body}</div>
          </div>
        )}
    </>
  );
}

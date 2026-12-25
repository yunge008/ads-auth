// 回写飞书：先预检（不写），弹窗列出具体范围，确认后才写；只写页面显示的 月份 × 站点
import * as React from "react";
import { ExternalLink, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { BlockLoading } from "@/components/Loading";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { canWriteback, HIST_TIP } from "@/lib/fin-panel/writeback";
import type { FeeName } from "@/lib/fin-panel/fees";
import type { WritebackDone } from "@/lib/fin-panel.server";
import { finWriteback } from "@/lib/finPanelApi";

const FEES: FeeName[] = ["广告费", "仓储费", "税筹"];
const byMonth = (keys: string[]): [string, string[]][] => {
  const m = new Map<string, string[]>();
  for (const k of keys) { const [ym, ...rest] = k.split(" "); m.set(ym, [...(m.get(ym) ?? []), rest.join(" ")]); }
  return [...m].sort((a, b) => b[0].localeCompare(a[0]));
};

function Rows({ title, keys, warn }: { title: string; keys: string[]; warn?: boolean }) {
  if (!keys.length) return null;
  return (
    <div className={warn ? "text-destructive" : undefined}>
      <div className="font-medium">{title} <span className="tabular-nums">{keys.length}</span></div>
      {byMonth(keys).map(([ym, sites]) => <div key={ym} className="tabular-nums">{ym} · {sites.join("、")}</div>)}
    </div>
  );
}

function SheetCard({ url, name, id, children }: { url: string; name: string; id: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label={name}>
      {id
        ? <a href={`${url}?sheet=${id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">{name}<ExternalLink className="h-3.5 w-3.5" aria-hidden /></a>
        : <div className="font-medium text-destructive">飞书没有「{name}」</div>}
      {children}
    </section>
  );
}

/** 选的全是历史月份：按钮变灰；用 aria-disabled 而不是 disabled，悬停、键盘聚焦、点按才能出提示 */
function LockedButton() {
  const [open, setOpen] = React.useState(false);
  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <Button size="sm" variant="outline" className="h-8 cursor-not-allowed text-muted-foreground opacity-50 hover:bg-background hover:text-muted-foreground" aria-disabled onClick={(e) => { e.preventDefault(); setOpen(true); }}>
            <Upload className="mr-1 h-4 w-4" />回写飞书
          </Button>
        </TooltipTrigger>
        <TooltipContent>{HIST_TIP}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** 回写按最新飞书算；onOpen 让页面同时现读一次飞书，避免页面数字和写进去的不一样 */
export function WritebackButton({ months: shown, sites, disabled, onOpen }: { months: string[]; sites: string[]; disabled: boolean; onOpen: () => void }) {
  const isAdmin = useIsAdmin();
  const months = shown.filter(canWriteback);
  const locked = shown.filter((m) => !canWriteback(m)).sort();
  const [open, setOpen] = React.useState(false);
  const [plan, setPlan] = React.useState<WritebackDone | null>(null);
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  /** 往月缺费用时要勾选才能写；每次打开重置 */
  const [accept, setAccept] = React.useState(false);
  const run = React.useRef(0);

  const preview = async () => {
    const id = ++run.current;
    setOpen(true); setPlan(null); setErr(""); setAccept(false);
    try { const r = await finWriteback(months, sites, true); if (id === run.current) setPlan(r); }
    catch (e) { if (id === run.current) setErr((e as Error).message); }
  };
  const write = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await finWriteback(plan.months, plan.sites, false, accept);
      toast.success(`已回写：${r.summary.sheet} ${r.summary.updated.length + r.summary.appended.length} 组，${r.tk.map((t) => `${t.sheet} ${t.updated.length} 行`).join("，")}`);
      setOpen(false);
    } catch (e) {
      setPlan(null);
      setErr((e as Error).message);
    } finally { setBusy(false); }
  };

  const s = plan?.summary;
  const off = disabled || !months.length || !sites.length;
  if (locked.length && !months.length) return <LockedButton />;
  return (
    <>
      <Button size="sm" variant="outline" className="h-8" disabled={off || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => { onOpen(); void preview(); }}>
        <Upload className="mr-1 h-4 w-4" />回写飞书
      </Button>
      <Dialog open={open} onOpenChange={(o) => { if (!busy) { setOpen(o); if (!o) run.current++; } }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>回写飞书</DialogTitle>
            <DialogDescription className="tabular-nums">{[...months].sort().join("、")} · {sites.length} 个站点</DialogDescription>
            {locked.length > 0 && <p className="text-sm tabular-nums text-muted-foreground">不写 {locked.join("、")}：{HIST_TIP}</p>}
          </DialogHeader>
          <div className="relative min-h-[160px] space-y-3 text-sm">
            <BlockLoading show={!plan && !err} error={err} onRetry={preview} />
            {plan && s && (
              <>
                {plan.missing.length > 0 && (
                  <section role="alert" className="space-y-2 rounded-md border border-destructive p-3">
                    {FEES.map((f) => <Rows key={f} title={`飞书没填${f}`} keys={plan.missing.filter((m) => m.fee === f).map((m) => `${m.ym} ${m.site}`)} warn />)}
                    <label className="flex items-center gap-2 border-t pt-2 font-medium">
                      <Checkbox checked={accept} onCheckedChange={(v) => setAccept(v === true)} disabled={busy} />缺这些费用也回写
                    </label>
                  </section>
                )}
                {s.blockers.length > 0 && <div role="alert" className="rounded-md border border-destructive p-3 text-destructive">{s.blockers.map((b) => <div key={b}>{b}</div>)}</div>}
                <SheetCard url={plan.url} name={s.sheet} id={s.sheetId}>
                  <Rows title="覆盖已有行" keys={s.updated} />
                  <Rows title="末尾新增" keys={s.appended} />
                  {s.keptRate.length > 0 && <div><div className="font-medium">保留表内汇率 <span className="tabular-nums">{s.keptRate.length}</span></div>{s.keptRate.map((k) => <div key={k} className="tabular-nums">{k}</div>)}</div>}
                </SheetCard>
                {plan.tk.map((t) => (
                  <SheetCard key={t.sheet} url={plan.url} name={t.sheet} id={t.sheetId}>
                    <Rows title="覆盖已有行" keys={t.updated} />
                    <Rows title="表里没有，需先在飞书新增" keys={t.skipped} warn />
                  </SheetCard>
                ))}
                <Rows title="结算率不到 99%，数字还会变" keys={plan.unsettled} warn />
                <Rows title="数据超过 30 小时未更新" keys={plan.stale} />
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>取消</Button>
            <Button disabled={busy || !plan || !!s?.blockers.length || (plan.missing.length > 0 && !accept)} onClick={write}>{busy ? "写入中…" : "确认回写"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

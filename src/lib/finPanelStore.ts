// 营收利润表取数缓存：打开先显示上次结果（本浏览器 IndexedDB），后台读库后替换；切月份只读缺的月份。
// 飞书配置每天早上同步一份进库（fin_feishu_snapshot），平时只读这一份；点刷新才现读飞书。
import * as React from "react";
import { accountStore } from "@/lib/account";
import type { FactsPayload, PanelPayload, TablesPayload } from "@/lib/fin-panel.server";
import { refMonth } from "@/lib/fin-panel/forecast";
import type { FeishuTables, SiteMonth } from "@/lib/fin-panel/types";
import { loadFinFacts, loadFinTables } from "@/lib/finPanelApi";

/** 停在页面上时，超过这么久切月份会顺带在后台重读库 */
export const FRESH_MS = 60 * 60_000;
/** 本机缓存最多留 7 天 */
const KEEP_MS = 7 * 86400_000;

type Month = { at: number; rows: SiteMonth[]; adBc: Record<string, number> };
export type FinCache = {
  owner: string; savedAt: number; tables: FeishuTables; tablesAt: number;
  /** 这份飞书配置是什么时候从飞书读的 */
  syncedAt: string;
  base: Pick<FactsPayload, "months" | "shops" | "pending" | "settings">; facts: Record<string, Month>;
};

/** 没选月份 = 最近 3 个月，同服务端 loadFacts */
const wanted = (c: FinCache, months: string[]) => (months.length ? months.filter((m) => c.base.months.includes(m)) : c.base.months.slice(0, 3));

/** 缓存够拼出所选月份 → 页面数据；缺月份 → null */
export function assemble(c: FinCache | null, months: string[], now: number): (PanelPayload & { syncedAt: string }) | null {
  if (!c) return null;
  const want = wanted(c, months);
  const refYm = refMonth(want, c.base.months, now);
  if ([...want, ...(refYm ? [refYm] : [])].some((m) => !c.facts[m])) return null;
  return {
    ...c.base, refYm, tables: c.tables, syncedAt: c.syncedAt,
    facts: want.flatMap((m) => c.facts[m].rows),
    refFacts: refYm && !want.includes(refYm) ? c.facts[refYm].rows : [],
    adBc: Object.assign({}, ...want.map((m) => c.facts[m].adBc)),
  };
}

export function merge(c: FinCache | null, owner: string, at: number, f: FactsPayload, t?: TablesPayload): FinCache {
  const facts = { ...(c?.facts ?? {}) };
  for (const r of [...f.facts, ...f.refFacts]) if (!facts[r.ym] || facts[r.ym].at !== at) facts[r.ym] = { at, rows: [], adBc: {} };
  for (const r of [...f.facts, ...f.refFacts]) facts[r.ym].rows.push(r);
  for (const [k, v] of Object.entries(f.adBc)) { const m = facts[k.split("__")[0]]; if (m) m.adBc[k] = v; }
  const { months, shops, pending, settings } = f;
  return { owner, savedAt: Date.now(), facts, base: { months, shops, pending, settings }, tables: t?.tables ?? c!.tables, syncedAt: t?.syncedAt ?? c!.syncedAt, tablesAt: t ? at : c!.tablesAt };
}

// ── 本机存取：存不了（无痕模式、空间满）就当没有缓存 ──
function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    try {
      const o = indexedDB.open("fin-panel", 1);
      o.onupgradeneeded = () => o.result.createObjectStore("cache");
      o.onerror = () => resolve(undefined);
      o.onsuccess = () => {
        const t = o.result.transaction("cache", mode);
        const r = fn(t.objectStore("cache"));
        t.oncomplete = () => { o.result.close(); resolve(r.result as T); };
        t.onerror = t.onabort = () => { o.result.close(); resolve(undefined); };
      };
    } catch { resolve(undefined); }
  });
}

let mem: FinCache | null = null;
let hydrated: Promise<void> | null = null;
const owner = () => accountStore.get()?.id ?? "";

export function clearFinCache() {
  mem = null;
  hydrated = null;
  void idb("readwrite", (s) => s.delete("panel"));
}
// 登录失效 / 换账号：清掉，不留给下一个人；点「退出登录」会重载页面，由 PasscodeGate 清
let last = owner();
accountStore.subscribe(() => { if (owner() !== last) { last = owner(); clearFinCache(); } });

/** 本机存的一律当过期：每次打开页面都会在后台读一次最新 */
const hydrate = () => (hydrated ??= idb<FinCache>("readonly", (s) => s.get("panel")).then((c) => {
  if (!c || mem) return;
  if (c.owner !== owner() || Date.now() - c.savedAt > KEEP_MS) { void idb("readwrite", (s) => s.delete("panel")); return; }
  mem = { ...c, tablesAt: 0, facts: Object.fromEntries(Object.entries(c.facts).map(([k, m]) => [k, { ...m, at: 0 }])) };
}));

/** ver 变化 = 点了刷新：月份重读、飞书现读，盖蒙版 */
export function useFinPanel(months: string[], ver: number) {
  const [snap, setSnap] = React.useState<FinCache | null>(mem);
  const [state, setState] = React.useState({ busy: true, force: false, err: "" });
  const key = months.join(",");
  const seen = React.useRef(ver);

  React.useEffect(() => {
    let gone = false;
    const force = seen.current !== ver;
    seen.current = ver;
    const pick = key ? key.split(",") : [];
    setState({ busy: true, force, err: "" });
    (async () => {
      await hydrate();
      if (gone) return;
      setSnap(mem);
      const now = Date.now(), who = owner();
      const ready = assemble(mem, pick, now);
      const old = (at: number) => now - at > FRESH_MS;
      const needTables = force || !mem || old(mem.tablesAt);
      const needFacts = force || !ready || [...ready.facts, ...ready.refFacts].some((r) => old(mem!.facts[r.ym].at));
      if (needFacts || needTables) {
        // 表和月份一起换上，不出现「新月份 + 旧费用」的中间状态
        const [f, t] = await Promise.all([loadFinFacts(pick), needTables ? loadFinTables(force) : undefined]);
        if (who !== owner()) return;
        // 后发先至时不让旧结果盖掉新结果
        if (t && mem && mem.tablesAt > now) mem = merge(mem, who, now, f);
        else mem = merge(mem, who, now, f, t);
        void idb("readwrite", (s) => s.put(mem, "panel"));
      }
      if (!gone) { setSnap(mem); setState({ busy: false, force: false, err: "" }); }
    })().catch((e: Error & { status?: number }) => {
      if (e.status === 401) { clearFinCache(); if (!gone) setSnap(null); }
      if (!gone) setState({ busy: false, force: false, err: e.message });
    });
    return () => { gone = true; };
  }, [key, ver]);

  const data = React.useMemo(() => assemble(snap, key ? key.split(",") : [], Date.now()), [snap, key]);
  // 换到没读过的月份时先留着原来的表，盖蒙版
  const shown = React.useRef<ReturnType<typeof assemble>>(null);
  if (data || !snap) shown.current = data;
  const masked = state.busy && (state.force || !data);
  return { data: data ?? shown.current, masked, updating: state.busy && !masked, err: state.err };
}

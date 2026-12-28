// SP 营收利润表取数与上传：文件在浏览器解析，只传计算用到的列
import * as React from "react";
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import { FIN_FIELDS, type ParsedBatch, type SpSite } from "@/lib/sp-fin/types";
import type { AdLine } from "@/lib/sp-fin/parse";
import type { BatchHead, SpPayload, StageResult } from "@/lib/sp-fin.server";

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/public/hooks/sp-fin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw Object.assign(new Error(j.error ?? `HTTP ${res.status}`), { status: res.status });
  return j;
}
/** 写暂存、重算可重复执行：网络断或 5xx 再试两次 */
async function retry<T>(body: Record<string, unknown>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await post<T>(body); } catch (e) {
      const s = (e as { status?: number }).status;
      if (i >= 2 || (s && s < 500)) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

export const loadSpPanel = (live: boolean) => post<SpPayload>({ action: "panel", live });
export const loadBatches = () => post<{ batches: BatchHead[] }>({ action: "batches" }).then((r) => r.batches);
export const spAction = (action: "chain" | "discard" | "adsClear" | "rates" | "lock" | "unlock", body: Record<string, unknown>) => post<{ ok: true }>({ action, ...body });

/** 逐个站点月重算；中断后页面会继续算剩下的 */
export async function refreshDirty(dirty: [SpSite, string][], onStep?: (done: number, all: number) => void) {
  for (let i = 0; i < dirty.length; i++) { onStep?.(i, dirty.length); await retry({ action: "refresh", site: dirty[i][0], ym: dirty[i][1] }); }
}

const CHUNK = 2000;
export async function sha256(buf: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
/** 传到暂存区；返回与现用版本的差异。same = 内容和现用版本完全相同 */
export async function stageBatch(p: ParsedBatch, hash: string, onStep: (pct: number) => void): Promise<StageResult | "same"> {
  const rows = p.kind === "ord"
    ? p.orders!.map((o, i) => [i + 1, o.order_id, o.d, o.sku, o.qty, o.flags, o.v, o.sub, o.act, o.est])
    : p.income!.map((o, i) => [i + 1, o.order_id, o.d, ...FIN_FIELDS.map((_, k) => (o.f[k] ? r4(o.f[k]) : null))]);
  const adj = (p.adjust ?? []).map((a, i) => [i + 1, a.dim, a.order_id, a.fee_type, a.scene, a.amount, a.note]);
  const b = await post<{ id?: number; same?: boolean }>({ action: "begin", site: p.site, kind: p.kind, key: p.key, file: p.file, hash, lines: rows.length, meta: { ...p.meta, adjust_lines: adj.length } });
  if (b.same) return "same";
  const jobs = [...split(rows).map((r) => ({ rows: r })), ...split(adj).map((r) => ({ rows: r, part: "adjust" }))];
  for (let i = 0; i < jobs.length; i++) { onStep(i / jobs.length); await retry({ action: "stage", id: b.id, ...jobs[i] }); }
  onStep(1);
  return retry<StageResult>({ action: "done", id: b.id });
}
const split = <T,>(a: T[]) => Array.from({ length: Math.ceil(a.length / CHUNK) }, (_, i) => a.slice(i * CHUNK, (i + 1) * CHUNK));
export const loadOverlap = (id: number) => post<{ overlap: StageResult["overlap"] }>({ action: "overlap", id }).then((r) => r.overlap);
export const activateBatches = (ids: number[], replace: number[], off: number[]) => post<{ dirty: [SpSite, string][] }>({ action: "activate", ids, replace, off });
export const saveAdDays = async (rows: AdLine[], file: string) => { for (const r of split(rows)) await post({ action: "ads", rows: r.map((x) => [x.site, x.day, x.usd]), file }); };

/** 页面数据；ver 变化 = 点了刷新（现读飞书） */
let mem: SpPayload | null = null;
export function useSpPanel(ver: number, enabled: boolean) {
  const [data, setData] = React.useState(mem);
  const [state, setState] = React.useState({ busy: !mem, err: "" });
  const load = React.useCallback(async (live: boolean) => {
    setState({ busy: true, err: "" });
    try { mem = await loadSpPanel(live); setData(mem); setState({ busy: false, err: "" }); } catch (e) { setState({ busy: false, err: (e as Error).message }); }
  }, []);
  const seen = React.useRef(ver);
  React.useEffect(() => { if (enabled) { void load(seen.current !== ver); seen.current = ver; } }, [ver, enabled, load]);
  return { data, masked: state.busy, err: state.err, reload: () => load(false) };
}

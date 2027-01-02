// 设置 → Shopee授权 的运行状态：放在页面外，切到别的页面也继续跑，结果留到下一次操作
import * as React from "react";
import { toast } from "sonner";
import { shopeeApi } from "@/lib/shopeeApi";

type Log = { at: number; text: string; ok: boolean };
type State = { step: string; pulling: boolean; log: Log | null; rev: number };
const KEY = "shopee-run-log";
const saved = (): Log | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; } };
const EMPTY: State = { step: "", pulling: false, log: null, rev: 0 };
const PULL = "shopee-run-pull"; // 正在读的标记：刷新页面后据此接着读
const mark = (on: boolean) => { try { if (on) sessionStorage.setItem(PULL, "1"); else sessionStorage.removeItem(PULL); } catch { /* 存不了就不自动接着读 */ } };
/** 刷新前正在读 → 回到页面接着读 */
export const wasPulling = (): boolean => { try { return sessionStorage.getItem(PULL) === "1"; } catch { return false; } };
let S: State = EMPTY, booted = false, stop = false;
const subs = new Set<() => void>();
const set = (v: Partial<State>) => { S = { ...S, ...v }; subs.forEach((f) => f()); };
const now = () => { if (!booted && typeof window !== "undefined") { booted = true; S = { ...S, log: saved() }; } return S; };
export const useShopeeRun = () => React.useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, now, () => EMPTY);
export const setStep = (step: string) => set({ step });

/** fn 返回要显示的结果；bad 不为空 = 有失败 */
export async function run(what: string, fn: () => Promise<{ text: string; bad?: string[] }>): Promise<void> {
  if (S.step) return;
  set({ step: what, log: null });
  let log: Log;
  try { const r = await fn(); log = { at: Date.now(), ok: !r.bad?.length, text: [r.text, ...(r.bad ?? [])].filter(Boolean).join("；") }; }
  catch (e) { log = { at: Date.now(), ok: false, text: `${what}失败：${(e as Error).message}` }; }
  try { sessionStorage.setItem(KEY, JSON.stringify(log)); } catch { /* 存不了就只在本页显示 */ }
  set({ step: "", pulling: false, log, rev: S.rev + 1 });
  if (log.ok) toast.success(log.text); else toast.error(log.text);
}

export const stopPull = () => { stop = true; mark(false); set({ step: "停止中，等这一轮读完" }); };
/** 手动接着读订单、结算、到账，每轮约 45 秒；断点在库里。连续出错 3 次或连续 4 次没活可干才停 */
export const pull = (todo: number, wait = 30_000) => run("正在读取", async () => {
  stop = false; mark(true); set({ pulling: true });
  let left = todo, errs = 0, idle = 0;
  const end = (why: string, bad?: string[]) => ({ text: `${why}，读完 ${Math.max(0, todo - left)} 段，还剩 ${left} 段`, bad });
  while (!stop) {
    let err = "", pages = 0;
    try { const x = await shopeeApi.step(); left = x.left; pages = x.pages; err = x.err ?? ""; } catch (e) { err = (e as Error).message; }
    if (!left && !err) { mark(false); return { text: "订单、结算全部读完" }; }
    errs = err ? errs + 1 : 0; idle = pages || err ? 0 : idle + 1;
    if (errs >= 3) { mark(false); return end("读取中断", [err]); }
    if (idle >= 4) { mark(false); return end("另一个任务正在读，本次先停"); }
    if (stop) break;
    set({ step: err ? "出错，重试中" : "正在读取", rev: S.rev + 1 });
    if (err || !pages) await new Promise((ok) => setTimeout(ok, wait));
  }
  return end("已停止");
});

/** 总进度：全部来自库里的任务段，手动读、自动读都算，刷新页面不丢 */
export function progress(sync: Record<number, { all: number; todo: number; bad: number; at: string | null }>, on: (id: number) => boolean, t = Date.now()) {
  const xs = Object.entries(sync).filter(([id]) => on(Number(id))).map(([, x]) => x), sum = (f: (x: (typeof xs)[0]) => number) => xs.reduce((a, x) => a + f(x), 0);
  const all = sum((x) => x.all), left = sum((x) => x.todo), at = xs.reduce<string | null>((a, x) => (x.at && (!a || Date.parse(x.at) > Date.parse(a)) ? x.at : a), null);
  const h = (new Date(t).getUTCHours() + 8) % 24;
  return { all, left, done: all - left - sum((x) => x.bad), at, live: !!left && !!at && t - Date.parse(at) < 180_000, auto: h >= 10 && h < 18, next: h < 10 ? "今天 10:00" : "明天 10:00" };
}

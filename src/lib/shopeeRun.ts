// 设置 → Shopee授权 的运行状态：放在页面外，切到别的页面也继续跑，结果留到下一次操作
import * as React from "react";
import { toast } from "sonner";
import { shopeeApi } from "@/lib/shopeeApi";

type Log = { at: number; text: string; ok: boolean };
type State = { step: string; pulling: boolean; log: Log | null; rev: number };
const KEY = "shopee-run-log";
const saved = (): Log | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; } };
const EMPTY: State = { step: "", pulling: false, log: null, rev: 0 };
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

export const stopPull = () => { stop = true; set({ step: "停止中，等这一轮读完" }); };
/** 手动接着读订单、结算、到账，每轮约 45 秒；断点在库里。连续出错 3 次或连续 4 次没活可干才停 */
export const pull = (todo: number, wait = 30_000) => run(`读取订单、结算，还剩 ${todo} 段`, async () => {
  stop = false; set({ pulling: true });
  let left = todo, errs = 0, idle = 0;
  const end = (why: string, bad?: string[]) => ({ text: `${why}，读完 ${Math.max(0, todo - left)} 段，还剩 ${left} 段`, bad });
  while (!stop) {
    let err = "", pages = 0;
    try { const x = await shopeeApi.step(); left = x.left; pages = x.pages; err = x.err ?? ""; } catch (e) { err = (e as Error).message; }
    if (!left && !err) return { text: "订单、结算全部读完" };
    errs = err ? errs + 1 : 0; idle = pages || err ? 0 : idle + 1;
    if (errs >= 3) return end("读取中断", [err]);
    if (idle >= 4) return end("另一个任务正在读，本次先停");
    if (stop) break;
    set({ step: `读取订单、结算，还剩 ${left} 段${err ? "，出错重试中" : ""}`, rev: S.rev + 1 });
    if (err || !pages) await new Promise((ok) => setTimeout(ok, wait));
  }
  return end("已停止");
});

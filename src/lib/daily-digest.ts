// 每日飞书日报（0102.897，负责人 2027-01-02：一天只发一条，新加坡 08:00，✅ / ❌ / ❗ 分段）。纯函数，无 IO。
// 输入两类：①各任务写进 daily_notices 的提醒（src/lib/notice.server.ts）②定时任务的运行记录 cron_req_log。
// ② 能抓到「整个任务崩了、自己没来得及发提醒」的情况，例如 2027-01-01 23:00 飞书同步 503/1102 当时群里没有任何消息。
// 单测：node --experimental-strip-types src/lib/daily-digest.test.ts

export type Level = "fail" | "warn" | "ok";
export type Link = { text: string; url: string };
export type Notice = { job: string; level: Level; title: string; lines: string[]; links: Link[]; created_at: string; detail?: Detail | null };
/** 整张表原样放在日报最后（目前只有余额表）；text 供卡片被拒时兜底 */
export type Detail = { name: string; elements: Record<string, unknown>[]; text: string[] };
export type Run = { job: string; at: string; status: number | null; timed_out: boolean | null; error: string | null; content: string | null };
export type Item = { level: Level; title: string; lines?: string[]; links?: Link[]; group?: string; detail?: Detail };

type Task = {
  label: string;
  group: "数据" | "归因与报表" | "达人";
  /** 同一件事的几个定时任务（补跑、分时段） */
  jobs: string[];
  /** 没有任何运行记录就报 ❌；没开的任务（如 Shopee 每周）不设 */
  must?: boolean;
  /** 分很多步跑的任务：窗口内任一步返回匹配到才算做完；没设 = 看最后一次 */
  done?: RegExp;
  /** 任一个 job 成功就算成功（首跑失败、补跑成功） */
  any?: boolean;
  /** 成功时不在 ✅ 里列名（结果已经由 notice 写出来了） */
  quiet?: boolean;
  /** 08:00 之后才跑，日报里是昨天那次 */
  yesterday?: boolean;
};

export const TASKS: Task[] = [
  { label: "飞书基础数据同步", group: "数据", jobs: ["feishu-sync-nightly"], must: true },
  { label: "TikTok 店铺授权刷新", group: "数据", jobs: ["tts-token-refresh"], must: true },
  { label: "GMV Max 取数", group: "数据", jobs: ["gmv-api-daily", "gmv-api-daily-overflow"], must: true, done: /"finished":true/ },
  { label: "评论同步", group: "数据", jobs: ["reviews-nightly"], must: true, done: /"finished":true/ },
  { label: "Shopee 授权与广告费", group: "数据", jobs: ["shopee-daily"] },
  { label: "Shopee 订单结算入库", group: "数据", jobs: ["shopee-sync"] },
  { label: "达人出单", group: "数据", jobs: ["creator-orders-step"], must: true },
  { label: "TikTok 订单结算入库", group: "数据", jobs: ["tts-daily-sync"], must: true },
  { label: "归因快照", group: "归因与报表", jobs: ["attribution-snapshot-nightly", "attribution-snapshot-retry"], must: true, any: true },
  { label: "上月归因重算", group: "归因与报表", jobs: ["attribution-snapshot-nightly-2"], yesterday: true },
  { label: "归因毛利", group: "归因与报表", jobs: ["attr-margin-daily-2"], must: true, yesterday: true, done: /"left":0,"errors":\[\]/ },
  { label: "素材授权", group: "达人", jobs: ["authorize-daily-1900-bjt"], must: true, quiet: true },
  { label: "广告余额", group: "达人", jobs: ["balance-alert-daily"], must: true, quiet: true },
  { label: "申样预读", group: "达人", jobs: ["sample-cache-prefetch"], must: true, done: /"pending":0,"tracking":0/ },
  { label: "申样到期提醒", group: "达人", jobs: ["sample-digest"], must: true, quiet: true },
  { label: "素材重新授权表", group: "达人", jobs: ["ad-auth-sheet"], quiet: true },
  { label: "定向计划与达人聊天", group: "达人", jobs: ["outreach-hub-sync"], must: true, yesterday: true, done: /"idle":true/ },
  { label: "重点达人提醒", group: "达人", jobs: ["outreach-hub-remind"], quiet: true },
];

const RUNNING_MS = 15 * 60_000;
const sg = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(11, 16);

/** 一次运行的结果；running = 发出不到 15 分钟还没返回，不算失败 */
export function runState(r: Run, now: number): { state: "ok" | "bad" | "running" | "unknown"; why: string } {
  if (r.timed_out) return { state: "unknown", why: "等返回超时，结果未确认" };
  if (r.status === null && !r.error) {
    return now - Date.parse(r.at) < RUNNING_MS ? { state: "running", why: "还在跑" } : { state: "unknown", why: "没有收到返回" };
  }
  if (r.error) return { state: "bad", why: r.error.slice(0, 120) };
  const c = r.content ?? "";
  if ((r.status ?? 0) >= 400) {
    if (/1102/.test(c)) return { state: "bad", why: "服务器超出资源上限（1102），整个任务没跑" };
    let msg = c;
    try { const j = JSON.parse(c) as { error?: string; message?: string }; msg = j.error ?? j.message ?? c; } catch { /* 截断的 JSON 原样显示 */ }
    return { state: "bad", why: `HTTP ${r.status} ${msg.trim().slice(0, 120)}` };
  }
  return { state: "ok", why: "" };
}

/** 各任务 → 一条 Item；正常且 quiet 的返回 null */
export function judgeTask(t: Task, runs: Run[], notices: Notice[], now: number): Item | null {
  const mine = runs.filter((r) => t.jobs.includes(r.job)).sort((a, b) => a.at.localeCompare(b.at));
  const told = notices.some((n) => t.jobs.includes(n.job) && n.level !== "ok");
  const when = (r: Run) => `${t.yesterday ? "昨 " : ""}${sg(r.at)}`;
  const ok: Item | null = t.quiet ? null : { level: "ok", group: t.group, title: t.label + (t.yesterday ? "（昨）" : "") };
  if (!mine.length) return t.must ? { level: "fail", title: `${t.label}：没有运行记录` } : null;
  const last = mine[mine.length - 1];
  const s = runState(last, now);
  const allTimedOut = () => mine.every((r) => runState(r, now).state !== "ok");
  if (t.done) {
    if (mine.some((r) => t.done!.test(r.content ?? ""))) return ok;
    if (told) return null;
    if (s.state === "running") return { level: "warn", title: `${t.label}：${when(last)} 还在跑，结果明天报` };
    return { level: allTimedOut() ? "fail" : "warn", title: `${t.label}：没跑完（最后一次 ${when(last)}${s.why ? `，${s.why}` : ""}）` };
  }
  if (t.any && mine.some((r) => runState(r, now).state === "ok" && !/"ok":false/.test(r.content ?? ""))) return ok;
  switch (s.state) {
    case "ok":
      // 返回 200 但 ok:false：任务自己写过提醒就不重复；订单入库首轮失败会自动续跑，规则见 sync-alerts.ts
      if (/"ok":false/.test(last.content ?? "") && !told && t.jobs[0] !== "tts-daily-sync") return { level: "fail", title: `${t.label}（${when(last)}）：${(/"error":"([^"]{1,120})/.exec(last.content ?? "")?.[1]) ?? "有报错，见 设置 → 定时任务"}` };
      return told ? null : ok;
    case "running": return { level: "warn", title: `${t.label}：${when(last)} 还在跑，结果明天报` };
    case "unknown": return told ? null : { level: "warn", title: `${t.label}（${when(last)}）：${s.why}` };
    case "bad": return { level: "fail", title: `${t.label}（${when(last)}）：${s.why}` };
  }
}

/** 没登记在 TASKS 里的任务：只在最后一次报错时列出，新任务漏登记也不会静默 */
export function otherFailures(runs: Run[], now: number): Item[] {
  const known = new Set(TASKS.flatMap((t) => t.jobs));
  const last = new Map<string, Run>();
  for (const r of [...runs].sort((a, b) => a.at.localeCompare(b.at))) if (!known.has(r.job)) last.set(r.job, r);
  return [...last.values()].flatMap((r) => {
    const s = runState(r, now);
    return s.state === "bad" ? [{ level: "fail" as const, title: `${r.job}（${sg(r.at)}）：${s.why}` }] : [];
  });
}

export type CrawlRun = { d: string; shop_key: string; ok: boolean; msg: string | null };
/** 紫鸟评价采集：跑在负责人电脑上，结果写 review_crawl_runs。应有的店 = 近 7 天跑过的店 */
export function judgeCrawl(rows: CrawlRun[], today: string): Item | null {
  const shops = [...new Set(rows.map((r) => r.shop_key))].sort();
  if (!shops.length) return null;
  const mine = rows.filter((r) => r.d === today);
  if (!mine.length) return { level: "fail", title: "评价采集（紫鸟电脑）：今天没有任何记录，看电脑是否开机、紫鸟是否能打开", lines: ["review-crawl --reopen"] };
  const bad = shops.flatMap((k) => { const r = mine.find((x) => x.shop_key === k); return r?.ok ? [] : [{ k, msg: r?.msg ?? "没跑到" }]; });
  if (!bad.length) return { level: "ok", group: "数据", title: `评价采集 ${shops.length} 店` };
  return {
    level: "fail", title: `评价采集（紫鸟电脑）：${bad.length} 店失败，${shops.length - bad.length} 店成功`,
    lines: [...bad.map((b) => `${b.k}：${b.msg.slice(0, 100)}`), `补跑：review-crawl --reopen --site ${bad.map((b) => b.k).join(",")}`],
  };
}

export type SqlJob = { jobname: string; last_start: string; message: string | null };
/** 只在数据库里跑的定时任务（营收利润表重算等），库函数只返回最后一次失败的 */
export const sqlFailures = (rows: SqlJob[]): Item[] =>
  rows.map((r) => ({ level: "fail", title: `数据库任务 ${r.jobname}（${sg(r.last_start)}）：${(r.message ?? "执行失败").slice(0, 120)}` }));

/** 同一任务、同一标题一天多次（如重试）只留最新一条 */
export function dedupe(notices: Notice[]): Notice[] {
  const m = new Map<string, Notice>();
  for (const n of [...notices].sort((a, b) => a.created_at.localeCompare(b.created_at))) { const k = `${n.job}|${n.title}`; m.delete(k); m.set(k, n); }
  return [...m.values()];
}

export type DigestInput = { notices: Notice[]; runs: Run[]; extra: Item[]; now: number };
export function digestItems({ notices, runs, extra, now }: DigestInput): Item[] {
  const ns = dedupe(notices);
  return [
    ...ns.map((n) => ({ level: n.level, title: n.title, lines: n.lines, links: n.links, ...(n.detail ? { detail: n.detail } : {}) })),
    ...TASKS.flatMap((t) => judgeTask(t, runs, ns, now) ?? []),
    ...extra,
    ...otherFailures(runs, now),
  ];
}

/** 一条提醒最多列这么多行；调用方不要把没列出来的标成「已提醒」 */
export const MAX_LINES = 20;
const MARK: Record<Level, string> = { fail: "❌", warn: "❗", ok: "✅" };
const body = (x: Item): string[] => {
  const ls = x.lines ?? [];
  return [...ls.slice(0, MAX_LINES).map((l) => `　${l}`), ...(ls.length > MAX_LINES ? [`　另 ${ls.length - MAX_LINES} 条未列出`] : [])];
};
const links = (x: Item) => (x.links?.length ? ["　" + x.links.map((l) => `[${l.text}](${l.url})`).join("　")] : []);
/** 店名、报错里的 * _ ~ ` < > 会被飞书当格式，换成全角 */
const esc = (s: string) => s.replace(/[*_~`<>]/g, (c) => ({ "*": "＊", _: "＿", "~": "～", "`": "｀", "<": "＜", ">": "＞" })[c]!);

export function digestTitle(items: Item[], day: string): string {
  const n = (l: Level) => items.filter((x) => x.level === l).length;
  return [`每日汇总 ${day}`, n("fail") ? `❌ ${n("fail")}` : "", n("warn") ? `❗ ${n("warn")}` : "", `✅ ${n("ok")}`].filter(Boolean).join("　");
}

/** 三段：失败 / 需要关注 / 正常；正常里有结果的各占一行，纯任务按类合并成一行 */
export function digestSections(items: Item[]): string[] {
  const out: string[] = [];
  for (const [level, name] of [["fail", "失败"], ["warn", "需要关注"]] as const) {
    const xs = items.filter((x) => x.level === level);
    if (xs.length) out.push([`**${name}**`, ...xs.flatMap((x) => [`${MARK[level]} ${esc(x.title)}`, ...body(x).map(esc), ...links(x)])].join("\n"));
  }
  const oks = items.filter((x) => x.level === "ok");
  if (oks.length) {
    const groups = [...new Set(oks.flatMap((x) => x.group ?? []))];
    out.push(["**正常**",
      ...oks.filter((x) => !x.group).flatMap((x) => [`✅ ${esc(x.title)}`, ...body(x).map(esc), ...links(x)]),
      ...groups.map((g) => `✅ ${g}：${oks.filter((x) => x.group === g).map((x) => esc(x.title)).join("、")}`)].join("\n"));
  }
  return out;
}

/** 同一张表一天生成多次只放最新的 */
const details = (items: Item[]) => [...new Map(items.flatMap((x) => (x.detail ? [[x.detail.name, x.detail] as const] : []))).values()];

export function digestCard(items: Item[], day: string): Record<string, unknown> {
  const level = items.some((x) => x.level === "fail") ? "red" : items.some((x) => x.level === "warn") ? "orange" : "green";
  const elements = digestSections(items).flatMap((content, i) => [...(i ? [{ tag: "hr" }] : []), { tag: "markdown", content }]);
  for (const d of details(items)) elements.push({ tag: "hr" }, { tag: "markdown", content: `**${d.name}**` }, ...(d.elements as typeof elements));
  return { config: { wide_screen_mode: true }, header: { template: level, title: { tag: "plain_text", content: digestTitle(items, day) } }, elements };
}

/** 卡片被拒时的兜底 */
export const digestText = (items: Item[], day: string) => [digestTitle(items, day), ...digestSections(items), ...details(items).map((d) => [d.name, ...d.text].join("\n"))].join("\n\n").replace(/\*\*/g, "");

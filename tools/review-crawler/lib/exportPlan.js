// 手动批量下载（export.mjs）的日期与文件名计算：纯函数，不碰页面，单元测试见 test/exportPlan.test.mjs。
// 日期一律用 "YYYY-MM-DD" 字符串（店铺页面所在时区的日历日）。

const DAY = 86400_000;
const t = (s) => Date.parse(`${s}T00:00:00Z`);
const d = (ms) => new Date(ms).toISOString().slice(0, 10);
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const addDays = (s, n) => d(t(s) + n * DAY);
export const days = (a, b) => Math.round((t(b) - t(a)) / DAY) + 1; // 含首尾
export const monthStart = (s) => `${s.slice(0, 7)}-01`;
export const monthEnd = (s) => { const [y, m] = s.split("-").map(Number); return d(Date.UTC(y, m, 0)); };
export const nextMonth = (s) => addDays(monthEnd(s), 1);
export const isMonthEnd = (s) => monthEnd(s) === s;
export const yymmdd = (s) => s.slice(2).replace(/-/g, "");
const fromYymmdd = (x) => `20${x.slice(0, 2)}-${x.slice(2, 4)}-${x.slice(4, 6)}`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 文件名（照负责人文件夹里现有命名）
export const ordersName = (site, from, to) => `${site} 订单 ${yymmdd(from)}-${yymmdd(to)}.xlsx`;
export const financeName = (site, from, to) => `${site} 财务 ${yymmdd(from)}-${yymmdd(to)}.xlsx`;
export const affiliateName = (site, month, type) => `${month.slice(2, 4)}.${Number(month.slice(5, 7))}月${type} ${site}.xlsx`;

// 解析「{站点} {财务|订单} yymmdd-yymmdd.xlsx」；站点必须完全相同（PH 不会认成 PH2 / PHL）
export function parseRangeFile(name, site, kind) {
  const m = new RegExp(`^${esc(site)} ${esc(kind)} (\\d{6})-(\\d{6})\\.(xlsx|csv)$`, "i").exec(String(name).trim());
  if (!m) return null;
  const from = fromYymmdd(m[1]), to = fromYymmdd(m[2]);
  return DATE.test(from) && DATE.test(to) && from <= to && !Number.isNaN(t(from)) && !Number.isNaN(t(to)) ? { from, to, name } : null;
}

// 不带 --only 时下哪几类表（负责人 2027-01-02）：1～15 日 = 月初，订单 + 联盟 + GMV Max（0102.904 并入）；16 日起 = 20 号左右那次，财务
export const defaultKinds = (today) => (Number(today.slice(8, 10)) <= 15 ? ["orders", "affiliate", "gmvmax"] : ["finance"]);

// 订单表日期段：本年 1 月 1 日起；站点设了 orders_from（如 PH 2026-08-01）且更晚就从它起；结束 = 今天（可指定更早）
// 1 月（没指定 --from / --to）：上一年整年（负责人 2027-01-02）。例：2027-01-02 → TH 260101-261231、PH 260801-261231；
// 站点的 orders_from 在今年（去年还没有数据）就仍从 orders_from 到今天
export function ordersRange({ today, siteFrom, from, to }) {
  if (!from && !to && today.slice(5, 7) === "01") {
    const y = Number(today.slice(0, 4)) - 1, yStart = `${y}-01-01`, yEnd = `${y}-12-31`;
    if (!siteFrom || siteFrom <= yEnd) return { from: siteFrom > yStart ? siteFrom : yStart, to: yEnd };
  }
  const end = to || today;
  let start = from;
  if (!start) {
    start = `${end.slice(0, 4)}-01-01`;
    if (siteFrom && siteFrom > start) start = siteFrom;
  }
  if (!DATE.test(start) || !DATE.test(end) || start > end) throw new Error(`订单日期段无效：${start} ~ ${end}`);
  if (end > today) throw new Error(`订单结束日 ${end} 晚于今天 ${today}`);
  return { from: start, to: end };
}

// 订单太多一次导不出（平台上限 20 万条）时拆段：按 单数 ÷ 上限 算要几段，按整月均分（不满两个月按天均分）；
// 拆完某段仍超，轮到那段时会再拆。只有一天、拆不了返回 null
// 例：260101-261231 有 27 万单、上限 20 万 → 260101-260630 + 260701-261231
export function splitRange({ from, to, count, max }) {
  const want = Math.max(2, Math.ceil(count / max));
  const units = [];
  for (let m = from; m <= to; m = nextMonth(m)) units.push([m, monthEnd(m) < to ? monthEnd(m) : to]);
  if (units.length < 2) { units.length = 0; for (let x = from; x <= to; x = addDays(x, 1)) units.push([x, x]); }
  if (units.length < 2) return null;
  const n = Math.min(want, units.length);
  return Array.from({ length: n }, (_, i) => ({ from: units[Math.floor((i * units.length) / n)][0], to: units[Math.floor(((i + 1) * units.length) / n) - 1][1] }));
}

// 财务表要下载哪些段（平台一次最多 90 天）—— 负责人 12-17 定：
// 1) 只认「结束日是月底」的已有文件（整月文件）；结束日不是月底的是截断文件（如 261001-261118），不算覆盖，会被重新下载替换
//    → 从「整月文件连续覆盖到的最后一个月」的下个月起重下（例：260801-260930 + 261001-261118 → 从 10 月起）
//    目录里一个整月文件都没有：有截断文件就从最早截断文件所在月起，没有文件就从 start 所在月起
// 2) 到上个月底为止的整月，按 2～3 个月一段（每段 ≤ maxMonths 个月且 ≤ maxDays 天，如 7～9 月 92 天只能 2 个月一段）
// 3) 本月 1 日 ~ 今天单独一个文件
// 4) superseded：被本次新文件完整覆盖的截断文件（本次新文件全部下载成功后由 export.mjs 删除；与本次目标同名的不算）
// 返回 { ranges:[{from,to,partial}], coveredUntil, gaps:[更早缺的整月 YYYY-MM，不自动补], superseded:[文件名] }
export function financePlan({ files = [], site, today, start, maxMonths = 3, maxDays = 90 }) {
  const all = files.map((n) => parseRangeFile(n, site, "财务")).filter(Boolean);
  const have = all.filter((r) => isMonthEnd(r.to));
  const covered = (from, to) => { // [from,to] 是否被整月文件的并集覆盖
    let cur = from;
    for (const r of [...have].sort((a, b) => (a.from < b.from ? -1 : 1))) {
      if (r.from > cur) break;
      if (r.to >= cur) cur = addDays(r.to, 1);
      if (cur > to) return true;
    }
    return cur > to;
  };
  const curMonth = monthStart(today);
  let begin, lastFull = null;
  const gaps = [];
  if (have.length) {
    const first = monthStart(have.map((r) => r.from).sort()[0]);
    for (let m = first; m < curMonth; m = nextMonth(m)) if (covered(m, monthEnd(m))) lastFull = m;
    if (lastFull) {
      for (let m = first; m < lastFull; m = nextMonth(m)) if (!covered(m, monthEnd(m))) gaps.push(m.slice(0, 7));
      begin = nextMonth(lastFull);
    } else begin = first;
  } else if (all.length) begin = monthStart(all.map((r) => r.from).sort()[0]);
  else begin = monthStart(start || `${today.slice(0, 4)}-01-01`);
  if (begin > today) begin = curMonth;
  const ranges = [];
  let m = begin;
  while (m < curMonth) {
    let end = monthEnd(m), n = 1;
    while (n < maxMonths && nextMonth(end) < curMonth && days(m, monthEnd(nextMonth(end))) <= maxDays) { end = monthEnd(nextMonth(end)); n++; }
    ranges.push({ from: m, to: end, partial: false });
    m = nextMonth(end);
  }
  ranges.push({ from: curMonth, to: today, partial: !isMonthEnd(today) });
  const targets = new Set(ranges.map((r) => financeName(site, r.from, r.to)));
  // 截断文件：落在本次新下载范围里，或已被现有整月文件完整覆盖（例：261001-261130 已在，261001-261118 就该删；1217.651 补上后一种）
  const superseded = all.filter((r) => !isMonthEnd(r.to) && !targets.has(r.name) && ((r.from >= begin && r.to <= today) || covered(r.from, r.to))).map((r) => r.name);
  return { ranges, coveredUntil: lastFull ? monthEnd(lastFull) : null, gaps, superseded };
}

// 联盟订单：上一个整月
export function lastMonth(today) {
  const from = monthStart(addDays(monthStart(today), -1));
  return { from, to: monthEnd(from), month: from.slice(0, 7) };
}

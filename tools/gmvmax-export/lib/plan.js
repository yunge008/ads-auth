// 参数、月份、输出目录、文件名。
import fs from "node:fs";
import path from "node:path";

export const SITE_ORDER = ["PH", "PH2", "TH", "VN", "MY", "SG", "JP", "US", "MX-AR", "MX-NE", "MX-SJ"];

export function parseArgs(argv, extraFlags = []) {
  const o = { month: null, sites: null, plan: false, force: false, config: null, accounts: null, help: false, parallel: null };
  for (const f of extraFlags) o[f.replace(/^--/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase())] = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v == null || v.startsWith("--")) throw new Error(`${a} 后面要跟一个值`); return v; };
    if (a === "--plan") o.plan = true;
    else if (a === "--force") o.force = true;
    else if (a === "--month") o.month = val();
    else if (a === "--site") o.sites = [...(o.sites ?? []), ...val().split(/[,，\s]+/).filter(Boolean).map((s) => s.toUpperCase())];
    else if (a === "--config") o.config = val();
    else if (a === "--accounts") o.accounts = val();
    else if (a === "--parallel") { const n = Number(val()); if (!Number.isInteger(n) || n < 1) throw new Error(`--parallel 要写正整数，收到 ${argv[i]}`); o.parallel = n; }
    else if (a === "--help" || a === "-h") o.help = true;
    else if (extraFlags.includes(a)) o[a.replace(/^--/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
    else throw new Error(`不认识的参数：${a}`);
  }
  if (o.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(o.month)) throw new Error(`--month 格式要像 2026-12，收到 ${o.month}`);
  return o;
}

/** 上一个整月（按这台电脑的本地日期）。 */
export function previousMonth(now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth(); // m: 0-11 = 本月
  const py = m === 0 ? y - 1 : y, pm = m === 0 ? 12 : m;
  return `${py}-${String(pm).padStart(2, "0")}`;
}

export function monthRange(month) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { startDate: `${y}-${mm}-01`, endDate: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

// 0102.896 负责人「文件名不对」：沿用文件夹里原有手动导出的叫法「站点 MAX YYYYMM.xlsx」（例：MX-NE MAX 202612.xlsx）。
// 网页导出 = 主文件（和原来手动下载的同一种表）；接口版、对照加后缀。广告户 ID 不再进文件名（accounts.json 一个站点一个户）。
const ym = (d) => d.slice(0, 7).replace("-", ""); // 2026-12-01 → 202612
export const fileName = (site, startDate, endDate, advertiserId) => `${site} MAX ${ym(startDate)} 接口.xlsx`;
export const webFileName = (site, startDate, endDate, advertiserId, ext = ".xlsx") => `${site} MAX ${ym(startDate)}${ext}`;
export const compareFileName = (site, startDate, endDate, advertiserId) => `${site} MAX ${ym(startDate)} 对照.xlsx`;

/** 保存目录 = exports.orders_dir 的上一级 /「1. GMV MAX素材维度」。 */
export function outputDir(cfg) {
  const orders = cfg?.exports?.orders_dir;
  if (!orders || typeof orders !== "string") throw new Error("config.json 的 exports.orders_dir 没填");
  const trimmed = orders.replace(/[\\/]+$/, "");
  return path.join(path.dirname(trimmed), "1. GMV MAX素材维度");
}

export function readJson(file, what) {
  if (!fs.existsSync(file)) throw new Error(`找不到${what}：${file}`);
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  try { return JSON.parse(text); } catch (e) { throw new Error(`${what}不是有效 JSON（${file}）：${e.message}`); }
}

/** 读 accounts.json → [{site, advertiser_id, name}]，按固定站点顺序；ID 必须是字符串形式的纯数字。 */
export function loadAccounts(file) {
  const raw = readJson(file, "广告户清单 accounts.json");
  const list = [];
  for (const [site, v] of Object.entries(raw)) {
    const id = typeof v === "object" && v ? v.advertiser_id : v;
    if (typeof id !== "string" || !/^\d+$/.test(id)) throw new Error(`accounts.json 里 ${site} 的 advertiser_id 要写成带引号的数字字符串，收到 ${JSON.stringify(id)}`);
    const shop = typeof v === "object" && v ? v.shop_id : undefined;
    if (shop != null && (typeof shop !== "string" || !/^\d+$/.test(shop))) throw new Error(`accounts.json 里 ${site} 的 shop_id 要写成带引号的数字字符串，收到 ${JSON.stringify(shop)}`);
    list.push({ site: site.toUpperCase(), advertiser_id: id, name: (typeof v === "object" && v?.name) || "", shop_id: shop || "" });
  }
  const rank = (s) => { const i = SITE_ORDER.indexOf(s); return i < 0 ? 99 : i; };
  return list.sort((a, b) => rank(a.site) - rank(b.site));
}

export function selectSites(accounts, sites) {
  if (!sites) return accounts;
  const known = new Set(accounts.map((a) => a.site));
  const bad = sites.filter((s) => !known.has(s));
  if (bad.length) throw new Error(`accounts.json 里没有站点 ${bad.join(", ")}（有：${accounts.map((a) => a.site).join(" ")}）`);
  return accounts.filter((a) => sites.includes(a.site));
}

/** 中英文混排的显示宽度（中文算 2）。 */
export function width(s) {
  let w = 0;
  for (const ch of String(s)) w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return w;
}
export function table(headers, rows, rightAlign = new Set()) {
  const w = headers.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i] ?? ""))));
  const pad = (s, i) => { const t = String(s ?? ""); const sp = " ".repeat(w[i] - width(t)); return rightAlign.has(i) ? sp + t : t + sp; };
  const line = (r) => r.map(pad).join("  ");
  return [line(headers), w.map((n) => "-".repeat(n)).join("  "), ...rows.map(line)].join("\n");
}

// 手动批量下载（export.mjs）的终端显示：颜色、按显示宽度对齐的表格、各店铺已有数据时间线（1217.651，负责人 12-17）。
// 终端支持颜色时：要下载的文件 / 状态用亮色，过程提示用灰色；写进日志文件的是去掉颜色的纯文本。
import fs from "node:fs";
import { parseRangeFile, addDays, monthStart, nextMonth } from "./exportPlan.js";

const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (a, b) => (s) => (useColor ? `\x1b[${a}m${s}\x1b[${b}m` : String(s));
export const c = {
  bold: wrap(1, 22), dim: wrap(90, 39), red: wrap(91, 39), green: wrap(92, 39), yellow: wrap(93, 39),
  cyan: wrap(96, 39), blue: wrap(94, 39), white: wrap(97, 39),
};
const ANSI = /\x1b\[[0-9;]*m/g;
export const plain = (s) => String(s).replace(ANSI, "");

// 显示宽度：中日韩文字、全角符号占 2 格
export function dw(s) {
  let w = 0;
  for (const ch of plain(s)) {
    const cp = ch.codePointAt(0);
    w += (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x20000)) ? 2 : 1;
  }
  return w;
}
export const pad = (s, w) => String(s) + " ".repeat(Math.max(0, w - dw(s)));

// rows：二维数组（单元格可带颜色）；返回已对齐的行
export function table(headers, rows, { indent = "  ", gap = 2 } = {}) {
  const all = [headers, ...rows];
  const ws = headers.map((_, i) => Math.max(...all.map((r) => dw(r[i] ?? ""))));
  const line = (r, f = (x) => x) => indent + r.map((x, i) => (i === r.length - 1 ? f(x ?? "") : pad(f(x ?? ""), ws[i]))).join(" ".repeat(gap));
  return [line(headers.map((h) => c.dim(h))), ...rows.map((r) => line(r))];
}

// 输出：同时写日志文件（纯文本）。
// 底部固定区（footer，1217.662）：终端里把进度矩阵钉在最下面，新日志行打在它上面，每 5 秒刷新一次（1217.664 起，原每秒）；有新日志时也会顺带刷新
export function makeOut(logFile) {
  const ts = () => { const d = new Date(), p = (x) => String(x).padStart(2, "0"); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const tty = !!process.stdout.isTTY;
  let footer = null, drawn = 0, timer = null;
  const rowsOf = (lines) => { const cols = process.stdout.columns || 200; return lines.reduce((n, l) => n + Math.max(1, Math.ceil(dw(l) / cols)), 0); };
  const erase = () => { if (drawn) { process.stdout.write(`\x1b[${drawn}F\x1b[0J`); drawn = 0; } };
  const draw = () => { if (!footer) return; const ls = footer(); process.stdout.write(ls.join("\n") + "\n"); drawn = rowsOf(ls); };
  const write = (s) => { erase(); console.log(s); fs.appendFileSync(logFile, plain(s) + "\n"); draw(); };
  return {
    // fn() 返回要钉在底部的行；传 null 收起（收起时不留痕迹，最后的矩阵由调用方正常打印一次进日志）
    setFooter: (fn) => {
      if (!tty) return;
      erase(); footer = fn; clearInterval(timer); timer = null;
      if (fn) { draw(); timer = setInterval(() => { erase(); draw(); }, 5000); /* 每 5 秒（负责人 12-17） */ timer.unref?.(); }
    },
    line: write,
    blank: () => write(""),
    // 过程提示：灰色、带时间、缩进
    note: (msg, indent = "      ") => write(c.dim(`${indent}${ts()} ${msg}`)),
    warn: (msg, indent = "      ") => write(`${indent}${c.dim(ts())} ${c.yellow(msg)}`),
    head: (title) => { write(""); write(c.bold(c.cyan(`━━ ${title} ${"━".repeat(Math.max(4, 70 - dw(title)))}`))); },
    sub: (title) => write(`  ${c.bold(title)}`),
  };
}

// ── 进度矩阵（负责人 12-17：行 = 站点，列 = 订单表、财务表1、财务表2、联盟表1、联盟表2、联盟表3（如有）；状态 执行中（秒数）/ 失败 / 成功）
const md = (s) => s.slice(5).replace("-", ""); // 2026-12-01 → 1201
const shortType = (t) => String(t).replace(/订单$/, "");
function cell(t, now) {
  if (!t) return c.dim("—");
  const yr = t.from && t.to && t.from.slice(0, 4) !== t.to.slice(0, 4); // 跨年时带上年份
  const label = t.kind === "affiliate" ? shortType(t.type) : yr ? `${t.from.slice(2).replace(/-/g, "")}-${t.to.slice(2).replace(/-/g, "")}` : `${md(t.from)}-${md(t.to)}`;
  const st = t.state === "run" ? c.cyan(`执行中 ${t.t0 ? Math.round((now - t.t0) / 1000) : 0}秒`)
    : t.state === "ok" ? c.green("成功")
      : t.state === "fail" ? c.red("失败")
        : t.state === "exists" ? c.green("成功·已有")
          : t.state === "skip" ? c.dim(t.msg && /0 单/.test(t.msg) ? "成功·0单" : "跳过")
            : c.white("待执行");
  return `${c.dim(label)} ${st}`;
}
// sites：[{ site, tasks, err }]；返回对齐好的行
export function matrix(sites, { now = Date.now(), indent = "  " } = {}) {
  const by = (s, k) => (s.tasks || []).filter((t) => t.kind === k);
  const nO = Math.max(1, ...sites.map((s) => by(s, "orders").length));
  const nF = Math.max(1, ...sites.map((s) => by(s, "finance").length));
  const nA = Math.max(1, ...sites.map((s) => by(s, "affiliate").length));
  const heads = ["站点", ...Array.from({ length: nO }, (_, i) => (nO > 1 ? `订单表${i + 1}` : "订单表")), ...Array.from({ length: nF }, (_, i) => `财务表${i + 1}`), ...Array.from({ length: nA }, (_, i) => `联盟表${i + 1}`)];
  const rows = sites.map((s) => {
    if (s.err && !s.tasks?.length) return [c.bold(s.site), c.red(`失败：${String(s.err).slice(0, 40)}`)];
    const col = (k, n) => Array.from({ length: n }, (_, i) => cell(by(s, k)[i], now));
    return [c.bold(s.site), ...col("orders", nO), ...col("finance", nF), ...col("affiliate", nA)];
  });
  return table(heads, rows, { indent, gap: 3 });
}
export const tally = (tasks) => {
  const n = (f) => tasks.filter(f).length;
  return `${c.cyan(`执行中 ${n((t) => t.state === "run")}`)}  ${c.green(`成功 ${n((t) => ["ok", "exists"].includes(t.state) || (t.state === "skip" && /0 单/.test(t.msg || "")))}`)}  ${c.red(`失败 ${n((t) => t.state === "fail")}`)}  ${c.dim(`待执行 ${n((t) => t.state === "todo")}`)}`;
};

// 状态文字（固定宽度，便于对齐）
export const status = {
  todo: () => c.white("待下载"),
  exists: () => c.dim("已存在"),
  run: () => c.cyan("下载中"),
  ok: () => c.green("✓ 已保存"),
  skip: () => c.dim("– 跳过"),
  fail: () => c.red("✗ 失败"),
  del: () => c.yellow("待删除"),
  deleted: () => c.green("✓ 已删除"),
  kept: () => c.dim("保留"),
};

// ── 已有数据时间线
const mergeRanges = (rs) => {
  const out = [];
  for (const r of [...rs].sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const last = out.at(-1);
    if (last && r.from <= addDays(last.to, 1)) { if (r.to > last.to) last.to = r.to; last.n++; }
    else out.push({ from: r.from, to: r.to, n: 1 });
  }
  return out;
};
const ym = (m) => `${m.slice(2, 4)}.${m.slice(5, 7)}`;
function monthRuns(months) {
  const ms = [...new Set(months)].sort();
  if (!ms.length) return { text: "", gaps: [] };
  const runs = [], gaps = [];
  let a = ms[0], b = ms[0];
  for (const m of ms.slice(1)) {
    if (nextMonth(`${b}-01`).slice(0, 7) === m) b = m;
    else { runs.push([a, b]); for (let x = nextMonth(`${b}-01`).slice(0, 7); x < m; x = nextMonth(`${x}-01`).slice(0, 7)) gaps.push(x); a = b = m; }
  }
  runs.push([a, b]);
  return { text: runs.map(([x, y]) => (x === y ? ym(x) : `${ym(x)}~${ym(y)}`)).join("、"), gaps };
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 某站点三个目录里已有的文件 → 时间线文字行（[标签, 内容]） */
export function coverage(site, dirs) {
  const list = (d) => (d && fs.existsSync(d) ? fs.readdirSync(d) : []);
  const rows = [];
  if (dirs.orders) {
    const rs = list(dirs.orders).map((n) => parseRangeFile(n, site, "订单")).filter(Boolean);
    const mr = mergeRanges(rs);
    rows.push(["订单", rs.length ? `${mr.map((r) => c.white(`${r.from} ~ ${r.to}`)).join(c.dim(" │ "))}  ${c.dim(`${rs.length} 个文件`)}` : c.dim("没有文件")]);
  }
  if (dirs.finance) {
    const rs = list(dirs.finance).map((n) => parseRangeFile(n, site, "财务")).filter(Boolean);
    const full = rs.filter((r) => r.to === monthEndOf(r.to));
    const cut = rs.filter((r) => r.to !== monthEndOf(r.to));
    const mr = mergeRanges(full);
    const holes = [];
    for (let i = 1; i < mr.length; i++) holes.push(`${mr[i - 1].to.slice(0, 7)} 之后缺到 ${addDays(mr[i].from, -1)}`);
    rows.push(["财务", rs.length
      ? `${mr.map((r) => c.white(`${r.from} ~ ${r.to}`)).join(c.dim(" │ ")) || c.dim("没有整月文件")}${cut.length ? c.dim(`  未满月：${cut.map((r) => `${r.from.slice(5)}~${r.to.slice(5)}`).join("、")}`) : ""}  ${c.dim(`${rs.length} 个文件`)}`
      : c.dim("没有文件")]);
  }
  if (dirs.affiliate) {
    const re = new RegExp(`^(\\d{2})\\.(\\d{1,2})月(.+) ${esc(site)}\\.(xlsx|csv)$`, "i");
    const by = new Map();
    for (const n of list(dirs.affiliate)) {
      const m = re.exec(n.trim());
      if (!m) continue;
      const month = `20${m[1]}-${String(m[2]).padStart(2, "0")}`;
      if (!by.has(m[3])) by.set(m[3], []);
      by.get(m[3]).push(month);
    }
    // 每个订单类型一行（类型多时一行放不下会折行，1217.652）
    if (!by.size) rows.push(["联盟", c.dim("没有文件")]);
    const tw = Math.max(0, ...[...by.keys()].map(dw));
    [...by].forEach(([type, months], i) => { const r = monthRuns(months); rows.push([i ? "" : "联盟", `${c.dim(pad(type, tw))}  ${c.white(r.text)}${r.gaps.length ? c.yellow(`（缺 ${r.gaps.map(ym).join("、")}）`) : ""}`]); });
  }
  return rows;
}
function monthEndOf(s) { const [y, m] = s.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }
export { monthStart };

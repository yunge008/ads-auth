#!/usr/bin/env node
// 常驻调度：双击 run.bat 启动（最小化窗口），每天到 config.json 的 schedule.times 时间执行一次完整采集
// （crawl.mjs：关普通紫鸟 → 自动化采集并入库 → 重开紫鸟）。
// - 首次运行把自己加入 Windows「启动」文件夹（开机/登录后自动常驻），schedule.autostart=false 可关闭
// - 只允许一个实例（scheduler.lock 记 PID）；配置每分钟重读，改时间不用重启
// - 到点时电脑在睡眠：醒来后晚于计划时间不超过 schedule.catch_up_hours（默认 1 小时）就补跑，超过则今天不跑（避免白天突然关掉你的紫鸟）
// - 刚启动调度时，今天已过的时间点不补跑
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfgPath = path.join(here, "config.json");
const stateFile = path.join(here, "logs", "scheduler-state.json");
const lockFile = path.join(here, "scheduler.lock");
fs.mkdirSync(path.join(here, "logs"), { recursive: true });
const log = (m) => {
  const line = `${new Date().toLocaleString()} [调度] ${m}`;
  console.log(line);
  fs.appendFileSync(path.join(here, "logs", "scheduler.log"), line + "\n");
};

// ── 单实例 ──
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (fs.existsSync(lockFile)) {
  const pid = Number(fs.readFileSync(lockFile, "utf8"));
  if (pid && pid !== process.pid && alive(pid)) { log(`已有调度在运行（PID ${pid}），本窗口退出`); process.exit(0); }
}
fs.writeFileSync(lockFile, String(process.pid));
const cleanup = () => { try { if (Number(fs.readFileSync(lockFile, "utf8")) === process.pid) fs.unlinkSync(lockFile); } catch { /* 忽略 */ } };
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

const readCfg = () => JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const sched = (cfg) => ({ times: ["03:20"], catch_up_hours: 1, autostart: true, ...(cfg.schedule || {}) });

// ── 开机自启：在「启动」文件夹放一个最小化启动本目录 run.bat 的脚本 ──
function ensureAutostart(on) {
  if (process.platform !== "win32") return;
  const dir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  const file = path.join(dir, "评价自动采集.bat");
  if (!on) { if (fs.existsSync(file)) { fs.unlinkSync(file); log("已从开机启动移除"); } return; }
  const body = `@echo off\r\nchcp 65001 >nul\r\nstart "" /min "${path.join(here, "run.bat")}"\r\n`;
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === body) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, body);
  log(`已加入开机启动：${file}`);
}

const pad = (n) => String(n).padStart(2, "0");
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 1));

let busy = false;
function runCrawl(slot) {
  busy = true;
  log(`开始执行（计划 ${slot}）`);
  const child = spawn(process.execPath, [path.join(here, "crawl.mjs")], { cwd: here, stdio: "inherit", windowsHide: false });
  child.on("exit", (code) => {
    busy = false;
    log(`执行结束（退出码 ${code}；0 = 全部成功，1 = 有站点失败，详见 logs\\run-*.log 与系统「紫鸟爬取记录」）`);
    const st = readState();
    st[slot] = { ...(st[slot] || {}), exit: code, finished_at: new Date().toISOString() };
    writeState(st);
  });
}

function tick() {
  let cfg;
  try { cfg = readCfg(); } catch (e) { log(`config.json 读取失败：${e.message}`); return; }
  const s = sched(cfg);
  if (busy) return;
  const now = new Date();
  const st = readState();
  for (const t of s.times) {
    if (!/^\d{1,2}:\d{2}$/.test(t)) { log(`schedule.times 格式应为 "HH:MM"：${t}`); continue; }
    const [h, m] = t.split(":").map(Number);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
    const slot = `${today(now)} ${pad(h)}:${pad(m)}`;
    const late = (now - at) / 3600_000;
    if (late < 0 || st[slot]) continue;
    if (late > Number(s.catch_up_hours)) { st[slot] = { skipped: `错过 ${late.toFixed(1)} 小时，超过补跑上限` }; writeState(st); log(`${slot} 已错过 ${late.toFixed(1)} 小时，今天不补跑`); continue; }
    st[slot] = { started_at: now.toISOString() };
    writeState(st);
    runCrawl(slot);
    return;
  }
}

// ── 启动 ──
let cfg0;
try { cfg0 = readCfg(); } catch (e) { log(`缺少或无法读取 config.json：${e.message}`); process.exit(2); }
const s0 = sched(cfg0);
ensureAutostart(s0.autostart !== false);
{ // 今天已过的时间点：启动时不补跑
  const now = new Date(), st = readState();
  for (const t of s0.times) {
    if (!/^\d{1,2}:\d{2}$/.test(t)) continue;
    const [h, m] = t.split(":").map(Number);
    const slot = `${today(now)} ${pad(h)}:${pad(m)}`;
    if (new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m) <= now && !st[slot]) st[slot] = { skipped: "调度启动时已过" };
  }
  writeState(st);
}
log(`调度已启动（PID ${process.pid}）：每天 ${s0.times.join("、")} 执行；窗口可最小化，关掉窗口 = 停止调度`);
if (process.argv.includes("--now")) runCrawl(`${today()} 手动`);
tick();
setInterval(tick, 30_000);

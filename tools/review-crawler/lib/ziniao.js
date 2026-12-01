// 紫鸟客户端 WebDriver 模式（本地 HTTP JSON 接口）。
// 接口形态参照第三方 SDK yuehua-ziniao-webdriver 0.1.24 源码（官方文档 open.ziniao.com 本会话打不开，⚠️ 未对照官方核验）：
//   启动：ziniao.exe --run_type=web_driver --ipc_type=http --port=<port>
//   POST http://127.0.0.1:<port>  body JSON：{ action, requestId, company, username, password, ... }
//   getBrowserList → { statusCode:0, browserList:[{ browserName, browserOauth, browserId, ... }] }
//   startBrowser（browserOauth / browserId）→ { statusCode:0, debuggingPort, ... }
//   stopBrowser（browserOauth）；statusCode -10003 = 登录信息错误
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (err, stdout) => resolve(err ? "" : String(stdout))));

export function ziniao({ client_path, port = 16851, company, username, password, extra_exe = [] }) {
  const exe = path.basename(client_path || "ziniao.exe");
  const isWin = process.platform === "win32";
  /** 紫鸟进程是否在运行（任何模式） */
  // 结束紫鸟主进程树 + config.ziniao.extra_exe 列出的其他紫鸟进程（店铺窗口若是独立进程名，在任务管理器里看到后填进来）
  const killAll = async () => { for (const name of [exe, ...extra_exe]) await run("taskkill", ["/IM", name, "/T", "/F"]); };
  const running = async () => (isWin ? (await run("tasklist", ["/FI", `IMAGENAME eq ${exe}`, "/NH"])).toLowerCase().includes(exe.toLowerCase()) : false);
  const base = `http://127.0.0.1:${port}`;
  const user = { company, username, password };
  const post = async (data, timeoutMs = 120000) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(base, { method: "POST", body: JSON.stringify({ requestId: randomUUID(), ...user, ...data }), signal: ctl.signal });
      const j = await res.json();
      if (j?.statusCode === -10003) throw new Error(`紫鸟登录失败（企业名/用户名/密码）：${j.err || j.message || ""}`);
      return j;
    } finally { clearTimeout(timer); }
  };
  const alive = async () => { try { await post({ action: "getBrowserList" }, 8000); return true; } catch (e) { if (/登录失败/.test(e.message)) throw e; return false; } };

  return {
    running,
    /**
     * 自动化前：普通模式的紫鸟开着（进程在、WebDriver 接口不应答）就关掉，返回是否关过（跑完据此重开）。
     * 关闭 = 结束紫鸟整个进程树（taskkill /T /F），未保存的操作会丢；店铺 Cookie 由紫鸟云端同步，不受影响（⚠️ 未核验）。
     */
    async closeNormal(log) {
      if (!isWin) return false;
      if (await alive()) return false; // 已是 WebDriver 模式
      if (!(await running())) return false;
      log(`关闭普通模式的紫鸟（${exe}）以启动自动化模式`);
      await killAll();
      for (let i = 0; i < 30 && (await running()); i++) await sleep(1000);
      await sleep(3000);
      return true;
    },
    /** 自动化后：退出 WebDriver 模式的紫鸟 */
    async exitWebdriver(log) {
      try { await post({ action: "exit" }, 20000); } catch { /* 已退出或不支持 */ }
      for (let i = 0; i < 20 && (await running()); i++) await sleep(1000);
      if (isWin && (await running())) await killAll();
      await sleep(2000);
      log("已退出自动化模式的紫鸟");
    },
    /** 以普通模式打开紫鸟（和双击桌面图标一样） */
    openNormal(log) {
      if (!client_path) { log("config 未填 ziniao.client_path，无法重新打开紫鸟"); return; }
      spawn(client_path, [], { detached: true, stdio: "ignore", cwd: path.dirname(client_path) }).unref();
      log("已重新打开紫鸟（普通模式）");
    },
    async start(log) {
      if (await alive()) { log("紫鸟 WebDriver 接口已在运行"); return; }
      if (!client_path) throw new Error("紫鸟 WebDriver 接口没响应，且 config 未填 ziniao.client_path");
      log(`启动紫鸟（WebDriver 模式，端口 ${port}）`);
      const child = spawn(client_path, ["--run_type=web_driver", "--ipc_type=http", `--port=${port}`], { detached: true, stdio: "ignore" });
      child.unref();
      for (let i = 0; i < 90; i++) { await sleep(2000); if (await alive()) return; }
      throw new Error("紫鸟启动 3 分钟后接口仍无响应：确认已开通 WebDriver 权限，且普通模式的紫鸟没有同时开着");
    },
    async list() {
      const j = await post({ action: "getBrowserList" });
      if (j.statusCode !== 0) throw new Error(`getBrowserList 失败：statusCode=${j.statusCode} ${j.err || j.message || ""}`);
      return j.browserList || [];
    },
    async open(store) {
      const data = { action: "startBrowser", isHeadless: 0, isWaitPluginUpdate: 0, isWebDriverReadOnlyMode: 0, cookieTypeLoad: 0, cookieTypeSave: 0, runMode: "1", isLoadUserPlugin: false, pluginIdType: 1, privacyMode: 0 };
      if (store.browserOauth) data.browserOauth = store.browserOauth; else data.browserId = store.browserId;
      const j = await post(data, 300000);
      if (j.statusCode !== 0 || !j.debuggingPort) throw new Error(`打开店铺「${store.browserName}」失败：statusCode=${j.statusCode} ${j.err || j.message || ""}`);
      return j.debuggingPort;
    },
    async close(store) {
      try { await post({ action: "stopBrowser", browserOauth: store.browserOauth || store.browserId }, 60000); } catch { /* 关不掉不影响结果 */ }
    },
  };
}

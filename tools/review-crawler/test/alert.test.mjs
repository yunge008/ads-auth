// 飞书提醒：首跑 + 补跑合并（假紫鸟、假入库、假 webhook、假 powershell，不需要浏览器）：node --test test/alert.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mergeRows, buildAlert, reason } from "../lib/alert.js";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CAP = "采集失败：遇到滑动验证码，跳过本站点（原错误：连续 3 分钟没有采集进度（页面或接口无响应））";

test("12-30 截图：首跑 3 店滑动验证，补跑成功 1 失败 2 → 一张卡片", () => {
  const first = mergeRows([], [{ site: "PH", ok: true }, ...["MX-AR", "MX-NE", "MX-SJ"].map((site) => ({ site, ok: false, msg: CAP }))]);
  const { card, cmd } = buildAlert(mergeRows(first, [{ site: "MX-AR", ok: true }, { site: "MX-NE", ok: false, msg: CAP }, { site: "MX-SJ", ok: false, msg: CAP }]), "12-30");
  assert.equal(card.header.title.content, "评价采集 12-30 · 失败 2 · 成功 2");
  assert.equal(card.header.template, "orange");
  assert.deepEqual(card.elements[0].rows.map((r) => [r.site, r.result[0].text, r.result[0].color]), [["MX-NE", "滑动验证", "red"], ["MX-SJ", "滑动验证", "red"], ["MX-AR", "补跑成功", "green"]]);
  assert.equal(cmd, "review-crawl --reopen --site MX-NE,MX-SJ");
});
test("补跑全成功 → 不发", () => assert.equal(buildAlert(mergeRows([{ site: "MY", ok: false, msg: CAP }], [{ site: "MY", ok: true }]), "12-30"), null));
test("紫鸟启动失败 → 一行「全部」，命令不带 --site", () => {
  const a = buildAlert(["PH", "MY"].map((site) => ({ site, ok: false, msg: "启动失败：紫鸟启动 3 分钟后接口仍无响应" })), "12-30");
  assert.equal(a.card.elements[0].rows.length, 1);
  assert.equal(a.cmd, "review-crawl --reopen");
});
test("原因短说法", () => {
  assert.equal(reason("采集失败：评价页跳到了登录页（x）").text, "登录过期");
  assert.equal(reason("采集失败：连续 3 分钟没有采集进度（页面或接口无响应）").text, "页面卡住");
  assert.deepEqual(reason("启动失败：reviews meta：HTTP 403 无权限"), { text: "采集失败", todo: "reviews meta：HTTP 403 无权限" });
});

/** 临时目录里跑真的 crawl.mjs；ps = 假 powershell 输出（null = 任务不存在）；reject = webhook 拒收的 msg_type */
async function env(t, { ps, reject = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rc-"));
  for (const f of ["crawl.mjs", "package.json", "lib", "vendor", "node_modules"]) fs.symlinkSync(path.join(src, f), path.join(dir, f));
  fs.unlinkSync(path.join(dir, "crawl.mjs")); fs.copyFileSync(path.join(src, "crawl.mjs"), path.join(dir, "crawl.mjs"));
  const sent = [], st = { ps, reject };
  const srv = http.createServer((q, r) => {
    let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => {
      const j = JSON.parse(b); let out = {};
      if (q.url === "/hook") { const bad = st.reject.includes(j.msg_type); if (!bad) sent.push(j); out = { code: bad ? 11246 : 0 }; }
      else if (j.action === "getBrowserList") out = { statusCode: 0, browserList: [{ browserName: "MX", browserOauth: "1" }] };
      else if (j.action === "startBrowser") out = { statusCode: 5, err: "x" };
      r.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const port = srv.address().port, url = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ ziniao: { port, reopen_after: false }, ads_auth: { functions_url: url }, feishu_webhook: `${url}/hook`, stores: ["MX-AR", "MX-NE"].map((site) => ({ site, ziniao_store: "MX" })) }));
  const bin = path.join(dir, "bin"); fs.mkdirSync(bin);
  const run = (...a) => new Promise((res) => {
    fs.writeFileSync(path.join(bin, "powershell.exe"), st.ps == null ? "#!/bin/sh\nexit 1\n" : `#!/bin/sh\necho ${st.ps}\n`, { mode: 0o755 });
    const c = spawn(process.execPath, ["crawl.mjs", ...a], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    let o = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (o += d)); c.on("exit", (code) => res({ code, o }));
  });
  return { run, sent, st, has: (f) => fs.existsSync(path.join(dir, "logs", f)) };
}
const opts = { skip: process.platform === "win32" };

test("首跑失败 → 先不发；补跑后只发一张", opts, async (t) => {
  const e = await env(t, { ps: 170 });
  await e.run();
  assert.equal(e.sent.length, 0); assert.ok(e.has("alert-pending.json"));
  await e.run("--site", "MX-AR"); assert.equal(e.sent.length, 0); // 补跑前手动重跑仍失败：不另发
  await e.run("--retry-failed");
  assert.equal(e.sent.length, 1); assert.equal(e.sent[0].msg_type, "interactive"); assert.ok(!e.has("alert-pending.json"));
  await e.run("--retry-failed"); assert.equal(e.sent.length, 1);
});
test("补跑任务不存在 → 首跑当场发", opts, async (t) => {
  const e = await env(t, { ps: null });
  await e.run(); assert.equal(e.sent.length, 1); assert.ok(!e.has("alert-pending.json"));
});
test("补跑没启动 → 下一次定时运行开头补发", opts, async (t) => {
  const e = await env(t, { ps: 170 });
  await e.run(); await e.run();
  assert.equal(e.sent.length, 1); assert.ok(e.has("alert-pending.json")); // 新一晚的仍待发
});
test("卡片被拒 → 文字；都发不出 → 留着补发", opts, async (t) => {
  const e = await env(t, { ps: null, reject: ["interactive"] });
  await e.run(); assert.equal(e.sent[0].msg_type, "text");
  e.st.reject = ["interactive", "text"]; await e.run(); assert.ok(e.has("alert-pending.json"));
  e.st.reject = []; await e.run("--retry-failed"); assert.equal(e.sent.length, 2);
});

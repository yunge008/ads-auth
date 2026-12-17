// 飞书 token 缓存与 99991663 重试（1217.658）：模拟 D1 与 fetch，node fstoken.test.mjs
import assert from "node:assert/strict";
import { fsToken, fs, tick } from "./worker.js";

const rows = new Map(); const runlog = [];
const DB = {
  prepare(sql) {
    const st = { args: [], bind(...a) { st.args = a; return st; },
      async run() {
        if (/^insert into cfg/.test(sql)) rows.set(st.args[0], { v: st.args[1], at: st.args[2] });
        else if (/delete from cfg where k = 'fs_token'/.test(sql)) rows.delete("fs_token");
        else if (/^insert or replace into runlog/.test(sql)) runlog.push(st.args);
        else throw new Error("未模拟 SQL " + sql);
      },
      async all() {
        if (/^select k, v, at from cfg/.test(sql)) return { results: [...rows].map(([k, r]) => ({ k, ...r })) };
        throw new Error("未模拟 SQL " + sql);
      } };
    return st;
  },
};
const env = { DB, FEISHU_APP_ID: "a", FEISHU_APP_SECRET: "s" };
let clock = 1_000_000;
Date.now = () => clock * 1000;
let issued = []; // 飞书返回的 token 序列：[token, expire]
let sheetDown = false; let valid = new Set(); let calls = { token: 0, api: 0 };
globalThis.fetch = async (url, init) => {
  if (url.endsWith("/auth/v3/tenant_access_token/internal")) {
    calls.token++;
    const [t, e] = issued.shift();
    return { json: async () => ({ code: 0, tenant_access_token: t, expire: e }) };
  }
  calls.api++;
  if (sheetDown && url.includes("/values/")) return { status: 200, json: async () => ({ code: 91403, msg: "sheet down" }) };
  const tok = init.headers.Authorization.slice(7);
  return { status: 200, json: async () => valid.has(tok) ? { code: 0, data: { ok: tok } } : { code: 99991663, msg: "Invalid access token for authorization." } };
};
const cfgOf = () => Object.fromEntries([...rows].map(([k, v]) => [k, v]));

// ① 取到的是剩余 1800 秒的旧 token：按 expire 存，1500 秒内复用，1500 秒后（剩不到 5 分钟）重新取
issued.push(["OLD", 1800]); valid.add("OLD");
assert.equal(await fsToken(env, cfgOf()), "OLD");
assert.equal(JSON.parse(rows.get("fs_token").v).exp, clock + 1800);
clock += 1400; assert.equal(await fsToken(env, cfgOf()), "OLD"); assert.equal(calls.token, 1);
clock += 200; issued.push(["NEW", 7200]); valid.add("NEW");
assert.equal(await fsToken(env, cfgOf()), "NEW"); assert.equal(calls.token, 2);
// 旧代码这里会继续用 OLD 到 5400 秒，OLD 在 1800 秒就失效 → 99991663（事故情形）

// ② 缓存里的 token 被提前作废：99991663 → 清缓存、重取、重试一次成功
valid.delete("NEW"); issued.push(["NEW2", 7200]); valid.add("NEW2");
assert.deepEqual(await fs(env, cfgOf(), "POST", "/sheets/v2/x/values_append", {}), { ok: "NEW2" });
assert.equal(calls.token, 3); assert.equal(calls.api, 2);
assert.equal(JSON.parse(rows.get("fs_token").v).t, "NEW2");

// ③ 重试后仍无效：只重试一次，抛出原错误
valid.delete("NEW2"); issued.push(["BAD", 7200]);
await assert.rejects(fs(env, cfgOf(), "GET", "/sheets/v2/x/values"), /99991663/);
assert.equal(calls.token, 4); assert.equal(calls.api, 4);

// ④ 部署前 D1 里的旧格式（纯 token 字符串）：视为不知道到期，重新取
rows.set("fs_token", { v: "t-plain", at: clock }); issued.push(["FRESH", 7200]);
assert.equal(await fsToken(env, cfgOf()), "FRESH"); assert.equal(calls.token, 5);

// ⑤ 正常 token 不重复取
valid.add("FRESH");
for (let i = 0; i < 5; i++) { clock += 60; await fs(env, cfgOf(), "GET", "/x"); }
assert.equal(calls.token, 5);

// ⑥ 话术表读失败、没有旧缓存：tick 不抛错，记 runlog 后结束本轮（旧代码直接抛出，runlog 无记录）
sheetDown = true; rows.delete("tpl");
const r6 = await tick(env);
assert.match(r6.error, /读话术表.*91403/);
assert.equal(runlog.length, 1); assert.match(runlog[0][1], /91403/);

// ⑦ 话术表读失败、有过期旧缓存：沿用旧缓存继续跑（这里无店铺令牌，走到下一步即说明没中断）
rows.set("tpl", { v: JSON.stringify({ mode: "只登记", list: [] }), at: clock - 3600 });
const r7 = await tick(env);
assert.equal(r7.error, "无店铺令牌");
console.log("fstoken.test 7 组通过");

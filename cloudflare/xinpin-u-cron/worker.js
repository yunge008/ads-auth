// Cloudflare 免费 Worker：只做准点闹钟和反向监控，不碰飞书数据（1213.610）。
// - "5,20,35,50 0-13 * * *"（新加坡 08:05–21:05 每小时，排在 Lovable 整点写表之后）：调 GitHub workflow_dispatch 启动 xinpin-u；失败发飞书
//   模式取变量 DISPATCH_MODE，没设 = dryrun（只和表里 Lovable 写的结果逐格比对、记日志，不写表；负责人 12-13 定并行一周）。
//   切换时在 Cloudflare 后台把 DISPATCH_MODE 设为 write，再停 Lovable 的 xinpin-u-10min。
// - "40 2 * * *"（新加坡 10:40）：查 GitHub 上 xinpin-u 最近一次成功运行，超过 24 小时发飞书；
//   同时启动 xinpin-u-monitor（看各建联表 U1）。GitHub 自带 schedule 12-14 晚了 15 小时才跑，只作备份（1215.623）
// Secrets（Cloudflare 后台 → Workers → xinpin-u-cron → Settings → Variables and Secrets）：
//   GH_TOKEN（fine-grained，只授权 yunge008/ads-auth 的 Actions: Read and write）、FEISHU_BOT_WEBHOOK
const REPO = "yunge008/ads-auth";
const WF = "xinpin-u.yml";

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "xinpin-u-cron",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {}),
    },
  });
}

async function bot(env, title, lines) {
  if (!env.FEISHU_BOT_WEBHOOK) return;
  await fetch(env.FEISHU_BOT_WEBHOOK, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  });
}

async function dispatch(env) {
  const r = await gh(env, `/actions/workflows/${WF}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { mode: env.DISPATCH_MODE || "dryrun" } }),
  });
  if (r.status !== 204) {
    const t = (await r.text()).slice(0, 300);
    await bot(env, "建联表 U 列：Cloudflare 启动 GitHub 失败", [`HTTP ${r.status} ${t}`, "检查 GH_TOKEN 是否过期"]);
    throw new Error(`dispatch ${r.status} ${t}`);
  }
}

async function check(env) {
  const m = await gh(env, `/actions/workflows/xinpin-u-monitor.yml/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
  if (m.status !== 204) await bot(env, "建联表 U 列监控：Cloudflare 启动 GitHub 监控失败", [`HTTP ${m.status} ${(await m.text()).slice(0, 300)}`]);
  const r = await gh(env, `/actions/workflows/${WF}/runs?status=success&per_page=1`);
  if (!r.ok) {
    await bot(env, "建联表 U 列监控：读 GitHub 运行记录失败", [`HTTP ${r.status}`]);
    return;
  }
  const j = await r.json();
  const last = j.workflow_runs?.[0]?.updated_at;
  const age = last ? (Date.now() - Date.parse(last)) / 3600e3 : Infinity;
  if (age > 24) {
    await bot(env, "建联表 U 列超过 24 小时没成功刷新（GitHub 侧）", [
      last ? `最近一次成功：${new Date(Date.parse(last) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ")}（新加坡）` : "没有成功记录",
      `https://github.com/${REPO}/actions/workflows/${WF}`,
    ]);
  }
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "40 2 * * *") ctx.waitUntil(check(env));
    else ctx.waitUntil(dispatch(env));
  },
  // 手动测试：GET /?run=dispatch 或 ?run=check，并带 &key=TEST_KEY（Worker 里没设 TEST_KEY 就禁用）
  async fetch(req, env) {
    const u = new URL(req.url);
    if (!env.TEST_KEY || u.searchParams.get("key") !== env.TEST_KEY) return new Response("ok");
    if (u.searchParams.get("run") === "dispatch") await dispatch(env);
    if (u.searchParams.get("run") === "check") await check(env);
    return new Response("done");
  },
};

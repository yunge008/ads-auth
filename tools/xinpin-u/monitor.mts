// U 列刷新监控（1213.610）：读各「建联-*」表 U 列第 1 行「上次刷新 MMDD HH:MM」（新加坡时间），
// 任一表超过 MAX_AGE_HOURS（默认 24）没刷新就发飞书。只看结果，不管是谁在刷（Lovable / GitHub），所以能抓到静默中断。
// 用法：node tools/xinpin-u/monitor.mts；环境变量同 run.mts，另 MAX_AGE_HOURS 可选。
(globalThis as any).Deno = { env: { get: (k: string) => process.env[k] } };
const { getTenantAccessToken, listSheets, readRange } = await import("../../supabase/functions/_shared/feishu.ts");

const maxAge = Number(process.env.MAX_AGE_HOURS ?? 24);
const ss = process.env.XINPIN_DATA_SPREADSHEET ?? "";

async function bot(title: string, lines: string[]) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) { console.warn("FEISHU_BOT_WEBHOOK 未配置，只打日志"); return; }
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  });
  console.log("飞书提醒", r.status, (await r.text()).slice(0, 200));
}

const nowSg = new Date(Date.now() + 8 * 3600e3); // 用 UTC 字段读出新加坡时间
function parse(s: string): Date | null {
  const m = String(s ?? "").match(/上次刷新\s*(\d{2})(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return null;
  let y = nowSg.getUTCFullYear();
  let d = new Date(Date.UTC(y, +m[1] - 1, +m[2], +m[3], +m[4]));
  if (d.getTime() > nowSg.getTime() + 3600e3) d = new Date(Date.UTC(y - 1, +m[1] - 1, +m[2], +m[3], +m[4])); // 跨年
  return d;
}

const problems: string[] = [];
try {
  const token = await getTenantAccessToken();
  const sheets = (await listSheets(token, ss)) as Array<{ sheet_id: string; title: string }>;
  const bd = sheets.filter((x) => /^建联-/.test(x.title.trim()));
  let checked = 0;
  for (const x of bd) {
    const rows = await readRange(token, ss, `${x.sheet_id}!A1:AZ2`);
    const col = (rows[1] ?? []).findIndex((v: unknown) => String(v ?? "").trim() === "其他同事已建联");
    if (col < 0) continue;
    checked++;
    const raw = String(rows[0]?.[col] ?? "");
    const t = parse(raw);
    const age = t ? (nowSg.getTime() - t.getTime()) / 3600e3 : Infinity;
    console.log(x.title.trim(), raw || "(空)", t ? `${age.toFixed(1)}h` : "无法解析");
    if (age > maxAge) problems.push(`${x.title.trim()}：${raw || "第 1 行没有刷新时间"}${t ? `（${age.toFixed(0)} 小时前）` : ""}`);
  }
  if (!checked) problems.push("一张带「其他同事已建联」列的建联表都没找到");
} catch (e) {
  problems.push(`监控本身读飞书失败：${(e as Error).message}`);
}
if (problems.length) {
  await bot(`建联表 U 列超过 ${maxAge} 小时没刷新`, [...problems, "检查 GitHub Actions「xinpin-u」运行记录与 Cloudflare 定时 Worker"]);
  process.exit(1);
}
console.log("全部正常");

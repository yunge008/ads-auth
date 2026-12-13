// 飞书「达人建联登记表」U 列（其他同事已建联）刷新，在 GitHub Actions 里跑（1213.610，负责人 12-13 定迁出 Lovable）。
// 与 Edge Function xinpin-tuiguang-calc 共用 supabase/functions/_shared/xinpin-run.ts，算法不复制。
// 用法：node tools/xinpin-u/run.mts [write|dryrun|compute]
// 环境变量：FEISHU_APP_ID、FEISHU_APP_SECRET、XINPIN_DATA_SPREADSHEET、XINPIN_ALLOW_SOURCE_WRITE、FEISHU_BOT_WEBHOOK（失败提醒，可选）
(globalThis as any).Deno = { env: { get: (k: string) => process.env[k] } };
const { runXinpin } = await import("../../supabase/functions/_shared/xinpin-run.ts");

const mode = process.argv[2] ?? "write";

async function bot(title: string, lines: string[]) {
  const url = process.env.FEISHU_BOT_WEBHOOK;
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  }).catch(() => {});
}

try {
  const r = await runXinpin({ mode, tables: ["u"] }, { isCron: false, env: (k) => process.env[k] });
  const u = (r.report as any).u ?? {};
  const skipped = Object.entries(u).filter(([, v]: any) => v?.skipped).map(([k]) => k);
  if (mode === "dryrun") {
    for (const [k, v] of Object.entries(u) as any) {
      console.log(k, `rows=${v.rows} same=${v.same} diff=${v.diff_count}`);
      for (const d of v.diffs ?? []) console.log(`  ${k}!${d[0]} 表里=${JSON.stringify(d[1])} 脚本=${JSON.stringify(d[2])}`);
    }
    const total = Object.values(u).reduce((a: number, v: any) => a + (v.diff_count ?? 0), 0);
    console.log(`DRYRUN_SUMMARY rows=${Object.values(u).reduce((a: number, v: any) => a + (v.rows ?? 0), 0)} diff=${total}`);
  } else {
    for (const [k, v] of Object.entries(u) as any) console.log(k, JSON.stringify(v));
  }
  console.log(`ok mode=${mode} elapsed=${r.elapsed_ms}ms calc=${r.calc_ms}ms feishu_api=${r.feishu_api_calls} skipped=${skipped.join(",") || "-"}`);
} catch (e) {
  const msg = (e as Error).message;
  console.error(`失败：${msg}`);
  if (mode === "write") await bot("建联表 U 列刷新失败（GitHub Actions）", [msg.slice(0, 500), `${process.env.GITHUB_SERVER_URL ?? ""}/${process.env.GITHUB_REPOSITORY ?? ""}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`]);
  process.exit(1);
}

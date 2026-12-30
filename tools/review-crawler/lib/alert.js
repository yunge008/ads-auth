// 采集提醒（1230，负责人 12-30：首跑 + 补跑合并成一张飞书卡片，表格列店铺情况，最后只放补跑命令）。
// 行：{ site, ok, msg, first? }；first = 首跑失败原因（补跑成功的店铺也要列出来，所以单独留着）。纯函数，发送在 adsauth.js。

/** 失败原因 → [表格里的短说法, 你要做什么]。顺序有意义：验证码消息里带着原错误，要先判。 */
const REASONS = [
  [/滑动验证码/, "滑动验证", "打开评价页过验证"],
  [/登录页/, "登录过期", "登录 Seller Center"],
  [/找不到店铺/, "紫鸟无此店铺", "改 config 店铺名"],
  [/紫鸟登录失败/, "紫鸟登录失败", "核对 config 账号"],
  [/^启动失败.*(紫鸟|getBrowserList)/, "紫鸟启动失败", "关掉紫鸟"],
  [/打开紫鸟店铺失败|窗口重开失败|重开紫鸟店铺失败/, "店铺打不开", "关掉该店铺窗口"],
  [/^入库失败/, "入库失败", "直接补跑"],
  [/分钟没有采集进度|分钟未完成/, "页面卡住", "直接补跑"],
  [/^未跑到/, "未跑到", "直接补跑"],
];
export function reason(msg) {
  const hit = REASONS.find(([re]) => re.test(msg || ""));
  return hit ? { text: hit[1], todo: hit[2] } : { text: "采集失败", todo: String(msg || "看日志").replace(/^(采集失败|启动失败)：/, "").slice(0, 40) };
}

/** 本次结果并进首跑的行：重跑过的站点用新结果，没重跑到的保留原失败。 */
export function mergeRows(prev, results) {
  const now = new Map(results.map((r) => [r.site, r]));
  const rows = prev.map((p) => {
    const r = now.get(p.site);
    now.delete(p.site);
    if (!r) return p;
    const first = p.first ?? (p.ok ? undefined : p.msg);
    return { site: p.site, ok: r.ok, msg: r.ok ? "" : r.msg, ...(first ? { first } : {}) };
  });
  return [...rows, ...[...now.values()].map((r) => ({ site: r.site, ok: r.ok, msg: r.ok ? "" : r.msg }))];
}

/** 卡片 + 兜底文字；没有仍失败的店铺返回 null（不用发）。day 如 "12-30"。 */
export function buildAlert(rows, day) {
  const failed = rows.filter((r) => !r.ok);
  if (!failed.length) return null;
  const all = failed.length === rows.length;
  const reasons = failed.map((r) => reason(r.msg));
  // 全部店铺同一个原因（紫鸟启动失败）：一行「全部」，命令不带 --site
  const same = all && rows.length > 1 && reasons.every((x) => x.text === reasons[0].text && x.todo === reasons[0].todo);
  const table = same
    ? [{ site: "全部", ok: false, ...reasons[0] }]
    : [
        ...failed.map((r, i) => ({ site: r.site, ok: false, ...reasons[i] })),
        ...rows.filter((r) => r.ok && r.first).map((r) => ({ site: r.site, ok: true, text: "补跑成功", todo: "—" })),
      ];
  const cmd = `review-crawl --reopen${same ? "" : ` --site ${failed.map((r) => r.site).join(",")}`}`;
  const title = `评价采集 ${day} · 失败 ${failed.length} · 成功 ${rows.length - failed.length}`;
  const card = {
    config: { wide_screen_mode: true },
    header: { template: all ? "red" : "orange", title: { tag: "plain_text", content: title } },
    elements: [
      {
        tag: "table",
        page_size: 10,
        row_height: "low",
        header_style: { background_style: "grey", bold: true },
        columns: [
          { name: "site", display_name: "店铺", data_type: "text" },
          { name: "result", display_name: "结果", data_type: "options" },
          { name: "todo", display_name: "处理", data_type: "text" },
        ],
        rows: table.map((r) => ({ site: r.site, result: [{ text: r.text, color: r.ok ? "green" : "red" }], todo: r.todo })),
      },
      { tag: "markdown", content: `\`\`\`\n${cmd}\n\`\`\`` },
    ],
  };
  const text = [title, ...table.map((r) => `${r.site}　${r.text}　${r.todo}`), cmd].join("\n");
  return { card, text, cmd };
}

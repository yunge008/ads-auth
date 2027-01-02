// 重点达人跟进提醒（1223.744；0102.897 起进每日飞书日报）：一位达人一行。纯函数，路由 outreach-hub-cron 调用。
export type RemindItem = {
  shop_id: string; site: string; h: string; owner_bd: string; samples: number; orders: number; gmv: number;
  out_at: string | null; in_at: string | null; in_text: string | null; plan_end: string | null;
};
/** 达人消息里的链接 / 格式符去掉，不在群里变成可点链接或 @ */
const clean = (s: string) => s.replace(/https?:\S+/g, "链接").replace(/[\s<>[\]()*_~`]+/g, " ").trim();
const ago = (iso: string | null, now: number) => (iso ? `${Math.floor((now - Date.parse(iso)) / 864e5)} 天前` : "无记录");

/** 日报里的一行：归属 BD + 达人 + 发样 / 出单 + 双方上次消息 */
export function remindLine(x: RemindItem, now = Date.now()): string {
  const said = x.in_text ? `「${clean(x.in_text).slice(0, 30)}」` : "";
  return `${clean(x.owner_bd) || "未归属"} · ${x.site} @${x.h} · 发样 ${x.samples} · 出单 ${x.orders} · $${Math.round(x.gmv).toLocaleString("en-US")} · 我方 ${ago(x.out_at, now)} · 达人 ${ago(x.in_at, now)}${said}`;
}

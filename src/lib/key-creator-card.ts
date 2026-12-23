// 重点达人跟进提醒飞书卡片（1223.744）：按归属 BD 分组，一位达人一段。纯函数，路由 outreach-hub-cron 调用。
export type RemindItem = {
  shop_id: string; site: string; h: string; owner_bd: string; samples: number; orders: number; gmv: number;
  out_at: string | null; in_at: string | null; in_text: string | null; plan_end: string | null;
};
/** 单张卡片最多写这么多位达人（飞书卡片体积上限）；没写进去的不标「已提醒」，次日接着发 */
export const MAX_ITEMS = 60;

/** 达人消息里的链接 / 格式符去掉，不在群里变成可点链接或 @ */
const clean = (s: string) => s.replace(/https?:\S+/g, "链接").replace(/[\s<>[\]()*_~`]+/g, " ").trim();
const ago = (iso: string | null, now: number) => (iso ? `${Math.floor((now - Date.parse(iso)) / 864e5)} 天前` : "无记录");

export function remindCard(items: RemindItem[], days: number, pageUrl: string, total = items.length, now = Date.now()): Record<string, unknown> {
  const by = new Map<string, RemindItem[]>();
  for (const x of items) {
    const k = x.owner_bd || "未归属";
    by.set(k, [...(by.get(k) ?? []), x]);
  }
  const elements: Record<string, unknown>[] = [];
  for (const [bd, xs] of [...by].sort((a, b) => b[1].length - a[1].length)) {
    const lines = [...xs].sort((a, b) => b.gmv - a.gmv).map((x) => {
      const said = x.in_text ? ` · 「${clean(x.in_text).slice(0, 30)}」` : "";
      return `${x.site} **@${x.h}**　发样 ${x.samples} · 出单 ${x.orders} · $${Math.round(x.gmv).toLocaleString("en-US")}\n上次我方消息 ${ago(x.out_at, now)} · 达人消息 ${ago(x.in_at, now)}${said}`;
    });
    elements.push({ tag: "markdown", content: [`**${clean(bd)} · ${xs.length} 位**`, ...lines].join("\n") }, { tag: "hr" });
  }
  if (total > items.length) elements.push({ tag: "note", elements: [{ tag: "plain_text", content: `另 ${total - items.length} 位明天继续发` }] });
  elements.push({ tag: "markdown", content: `[打开重点达人](${pageUrl})　　近 ${days} 天数据` });
  return {
    config: { wide_screen_mode: true },
    header: { template: "green", title: { tag: "plain_text", content: `重点达人待跟进 · ${total} 位` } },
    elements,
  };
}

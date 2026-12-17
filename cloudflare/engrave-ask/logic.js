// 刻字单自动询问·纯判定逻辑（无 I/O，node 可直接测：node cloudflare/engrave-ask/logic.test.mjs）。
// 规则见 Claude Doc「刻字单自动询问 · 代码计划（PH 试点）」§2–§4（负责人 2026-12-15 定两步走，这里是第 1 步：不接 AI）。

const PACK = /^(Bc\d+|B\d+|D\d+)$/i; // 包装段：Bc8 PVC 袋 / B4 礼盒 / B5 贺卡 / D8 …，不参与分组

export function isEngravedSku(sku) {
  return String(sku ?? "").split("+").some((c) => /-\d?K$/i.test(c.trim()));
}

/** 卖家 SKU → { key: 产品组（产品编号升序用 + 连接）, face: 正面 | 正反面 }；不是刻字 SKU 返回 null。
 *  例：AR807-2-2K+Bc8 → {key:"807", face:"正反面"}；AR183-B-K+AR333-B-K+B4 → {key:"183+333", face:"正面"}；
 *      AR333-A-K+AR333-B-K → {key:"333+333"}（同款金银两条，不去重） */
export function skuGroup(sku) {
  if (!isEngravedSku(sku)) return null;
  const codes = [];
  let two = false;
  for (const seg of String(sku).split("+").map((s) => s.trim()).filter(Boolean)) {
    if (PACK.test(seg)) continue;
    const m = seg.match(/^[A-Z]*?(\d+)/i);
    if (m) codes.push(String(Number(m[1])));
    if (/-2K$/i.test(seg)) two = true;
  }
  if (!codes.length) return null;
  return { key: codes.sort((a, b) => Number(a) - Number(b)).join("+"), face: two ? "正反面" : "正面" };
}

/** 话术表里写的产品组也按同样规则规范化（"333+183" 与 "183+333" 同组；"333A+333B" → "333+333"） */
export const normKey = (k) =>
  String(k ?? "").split("+").map((s) => s.match(/\d+/)?.[0]).filter(Boolean).map((s) => String(Number(s))).sort((a, b) => Number(a) - Number(b)).join("+");

/** 话术表刻字面列：正面 / 正反面；空着 = 任意面（如 3120 单条、3122+3123 一行写了两种情况） */
export const normFace = (f) => (/反/.test(String(f ?? "")) ? "正反面" : /正/.test(String(f ?? "")) ? "正面" : "*");

/** 查话术：先「站点|组|面」，再「站点|组|*」。值 = { one: 1 件话术, multi: 多件话术 } */
export function findTpl(tpl, site, g) {
  const [key, face] = g.split("|");
  return tpl.get(`${site}|${key}|${face}`) ?? tpl.get(`${site}|${key}|*`);
}

/** 有效行：去掉已取消行与赠品（与 _shared/engrave.ts countLines 同口径） */
const liveLines = (o) => (o.line_items ?? []).filter((li) => li.display_status !== "CANCELLED" && !li.is_gift);

/** 判定一张订单（不含聊天检查）。
 *  返回 null = 不是刻字单（不登记）；否则 { state, reason, groups, skus, msg }：
 *   state = "queue"（待查聊天）| "跳过·不在试点" | "跳过·有留言" | "跳过·有备注" | "跳过·话术未填"（查聊天后另有「跳过·客户已发消息」「跳过·不可发起」，见 worker.js）
 *  tpl: Map<"站点|产品组|刻字面(或 *)", {one, multi}>；试点 = 话术表里出现的组（话术可以先空着，只登记时照样排队）。
 *  同组刻字件数 > 1 且填了「多件话术」→ 用多件话术（负责人 12-15：多件要问清各件颜色 / 长度对应的内容）。 */
export function judgeOrder(o, site, tpl) {
  const eng = liveLines(o).filter((li) => isEngravedSku(li.seller_sku));
  if (!eng.length) return null;
  const skus = [...new Set(eng.map((li) => li.seller_sku))];
  const cnt = new Map(); // 组 → 刻字件数
  for (const li of eng) {
    const g = skuGroup(li.seller_sku);
    const id = g ? `${g.key}|${g.face}` : `?|${li.seller_sku}`;
    cnt.set(id, (cnt.get(id) ?? 0) + 1);
  }
  const groups = [...cnt.keys()];
  const base = { skus: skus.join(", "), groups: groups.map((g) => (cnt.get(g) > 1 ? `${g}×${cnt.get(g)}` : g)).join(" ; ") };
  const miss = groups.filter((g) => !findTpl(tpl, site, g));
  if (miss.length) return { ...base, state: "跳过·不在试点", reason: `未配置：${miss.join(" ; ")}`, msg: "" };
  if (String(o.buyer_message ?? "").trim()) return { ...base, state: "跳过·有留言", reason: String(o.buyer_message).slice(0, 200), msg: "" };
  if (String(o.seller_note ?? "").trim()) return { ...base, state: "跳过·有备注", reason: String(o.seller_note).slice(0, 200), msg: "" };
  // 一单多组合并成一条（Q1 默认）：话术去重后空行连接
  const texts = [...new Set(groups.map((g) => {
    const t = findTpl(tpl, site, g);
    return String((cnt.get(g) > 1 && String(t.multi ?? "").trim() ? t.multi : t.one) ?? "").trim();
  }).filter(Boolean))];
  return { ...base, state: "queue", reason: "", msg: texts.join("\n\n") };
}

/** 客户在窗口内是否发过消息（第 1 步只看「有没有」，不看内容）。
 *  算：sender.role = BUYER 且 is_visible ≠ false，且不是进入会话的系统事件（BUYER_ENTER_FROM_*）、不是 NOTIFICATION。
 *  客户发的商品卡 / 订单卡也算（宁可少发）。系统、机器人、客服（SHOP / CUSTOMER_SERVICE / ROBOT / SYSTEM）都不算。 */
export function buyerSpoke(messages, sinceSec) {
  for (const m of messages ?? []) {
    if (Number(m.create_time ?? 0) < sinceSec) continue;
    if (m.is_visible === false) continue;
    if (String(m.sender?.role ?? "").toUpperCase() !== "BUYER") continue;
    const t = String(m.type ?? "").toUpperCase();
    if (t.startsWith("BUYER_ENTER_FROM") || t === "NOTIFICATION") continue;
    return { at: Number(m.create_time), type: t, text: textOf(m).slice(0, 120) };
  }
  return null;
}

/** 建会话失败的归类。平台按买家条件拒绝发起会话（45109003「did not meet the criteria for initiating conversations」）
 *  是这一单的永久结果，不是系统故障：记「跳过·不可发起」，不算本轮错误、不发飞书提醒（12-17 起 PH 两单遇到）。
 *  其他错误码仍算「失败」。返回 { state, reason }。 */
export const CONV_REFUSED = new Set([45109003]);
export function convFail(code, message) {
  if (CONV_REFUSED.has(code)) return { state: "跳过·不可发起", reason: `平台不允许对该买家发起会话（${code}）` };
  return { state: "失败", reason: `建会话 ${code} ${message}`.slice(0, 200) };
}

export function textOf(m) {
  try {
    const c = JSON.parse(m.content ?? "{}");
    return String(c.content ?? c.text ?? m.type ?? "");
  } catch {
    return String(m.content ?? "");
  }
}

/** 新加坡时间文本 */
export const sgt = (sec) => (sec ? new Date(Number(sec) * 1000 + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ") : "");

// ───────────── 未发货自动取消临期预警（1217.673，负责人 12-17）─────────────
// 两轮：新加坡 08:05 早晨预警（剩余 < B1 小时，默认 30）；12:05 复查早晨那批，仍未发货且剩余 < B2 小时（默认 26）做最后预警。
// 自动取消时间 = 订单上 cancel_order_sla_time（平台给的自动取消时间）与 shipping_due_time（此前未进入 AWAITING_COLLECTION 即自动取消）中较早的一个；
// 两个都没有的单不估算，只计数。

/** 新加坡日期 "YYYY-MM-DD" 与当天分钟数 */
export const sgtDay = (sec) => new Date(Number(sec) * 1000 + 8 * 3600e3).toISOString().slice(0, 10);
export const sgtMin = (sec) => { const d = new Date(Number(sec) * 1000 + 8 * 3600e3); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
/** "08:05" → 485；格式不对返回 dflt */
export const hhmm = (s, dflt) => { const m = String(s ?? "").match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : dflt; };

/** 预警小时数：表格单元格 → 正数；空 / 非数字 / ≤0 返回 dflt */
export function parseHours(v, dflt) {
  const n = Number(String(v ?? "").replace(/[^\d.]/g, ""));
  return String(v ?? "").trim() && Number.isFinite(n) && n > 0 ? n : dflt;
}

/** 这一分钟该跑哪一轮："am" | "pm" | null。st = D1 cfg.late（{day, amTry, pmTry, am, pm}），每轮最多试 3 次，成功记 "done"。
 *  到了中午还没跑早晨轮（如早上 Worker 没触发）→ 直接跑中午轮（中午轮没有早晨批次时自己重新查单）。 */
export function lateRound(nowSec, amMin, pmMin, st) {
  const day = sgtDay(nowSec), m = sgtMin(nowSec);
  const s = st?.day === day ? st : { day };
  if (m >= pmMin) return s.pm !== "done" && (s.pmTry ?? 0) < 3 ? "pm" : null;
  if (m >= amMin) return s.am !== "done" && (s.amTry ?? 0) < 3 ? "am" : null;
  return null;
}

/** 订单的自动取消时间 { at, field }；两个字段都没有返回 null */
export function deadlineOf(o) {
  const c = [["cancel_order_sla_time", Number(o.cancel_order_sla_time)], ["shipping_due_time", Number(o.shipping_due_time)]].filter(([, v]) => v > 0);
  if (!c.length) return null;
  const [field, at] = c.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { at, field };
}

/** 有效行的卖家 SKU × 件数，如 "AR807-1-2K+Bc8×2, AR141" */
export function skuText(o) {
  const n = new Map();
  for (const li of liveLines(o)) n.set(li.seller_sku ?? "?", (n.get(li.seller_sku ?? "?") ?? 0) + Number(li.quantity ?? 1));
  return [...n].map(([s, q]) => (q > 1 ? `${s}×${q}` : s)).join(", ");
}

/** 选出 AWAITING_SHIPMENT 且距自动取消 < hours 小时（已过时间也列，剩余为负）的单，按自动取消时间从早到晚排。
 *  返回 { rows: [{ order_id, shop_id, site, left, at, field, rts, create_time, skus }], noDeadline: 没有取消时间字段的单数 } */
export function lateRows(orders, nowSec, hours, site, shopId) {
  const rows = [];
  let noDeadline = 0;
  for (const o of orders ?? []) {
    if (o.status !== "AWAITING_SHIPMENT") continue;
    const d = deadlineOf(o);
    if (!d) { noDeadline++; continue; }
    const left = (d.at - nowSec) / 3600;
    if (left >= hours) continue;
    rows.push({ order_id: String(o.id), shop_id: String(shopId ?? ""), site, left: Math.round(left * 10) / 10, at: d.at, field: d.field,
      rts: Number(o.rts_sla_time) || 0, create_time: Number(o.create_time) || 0, skus: skuText(o) });
  }
  rows.sort((a, b) => a.at - b.at);
  return { rows, noDeadline };
}

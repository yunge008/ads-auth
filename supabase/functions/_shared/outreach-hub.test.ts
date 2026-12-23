import { dueDays, ownerAt, ownerOf, planCreator, toMsg, type OwnRow, cleanRule, commOut, NO_RANGE, rangeFor } from "./outreach-hub.ts";

const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); };
const P = (staff_name: string, country: string, start_date: string, end_date: string | null = null) => ({ staff_name, country, start_date, end_date });
const perms = [P("林丽洪", "TH", "2024-01-01"), P("林丽洪", "VN", "2024-10-09", "2026-01-31"), P("阿南", "VN", "2026-02-01"), P("林乐欣", "MY", "2026-07-01"),
  P("李汝华", "PH", "2026-07-01"), P("李汝华", "PH2", "2026-05-01"), P("陈晓桃", "PH", "2026-11-02"), P("何莎莎", "PH", "2026-09-15", "2026-10-15")];
const al = { llh: "林丽洪", cxt: "陈晓桃", li: "李汝华", lx: "林乐欣" };

Deno.test("计划建立人", () => {
  eq(planCreator("TH-AR141-20261105-林丽洪-01", "TH", "2026-11-05", perms, al), { bd: "林丽洪", src: "name" }, "全名");
  eq(planCreator("cxt-主推-15-5-261221-270201", "PH", "2026-12-21", perms, al), { bd: "陈晓桃", src: "alias" }, "简称");
  eq(planCreator("Li+主推+男+15-5+261202-270203", "PH", "2026-12-02", perms, al), { bd: "李汝华", src: "alias" }, "简称大小写");
  eq(planCreator("海外仓15%", "MY", "2026-07-15", perms, al), { bd: "林乐欣", src: "site" }, "单负责人站点");
  eq(planCreator("T队-3 15%", "PH", "2026-12-02", perms, al), { bd: "", src: "none" }, "多负责人");
  eq(planCreator("T队-3 15%", "PH", "2026-07-02", perms, al), { bd: "李汝华", src: "site" }, "当时只有一个负责人");
  eq(planCreator("lx 热销", "TH", "2026-07-02", perms, al), { bd: "林丽洪", src: "site" }, "别站点同事的简称不认");
  eq(planCreator("cxt li 合并", "PH", "2026-12-02", perms, al), { bd: "", src: "none" }, "两个简称");
});
Deno.test("下单当天归属", () => {
  const r: OwnRow = { country: "PH", match_key: "a", owner_bd: "李汝华", first_register_date: "2026-02-06", owner_last_register_date: "2026-12-22", evidence: { steps: [
    "2026-02-06 林乐欣 首次接触（非站点负责人，无保护期）", "2026-04-01 阿木 登记（林乐欣 无保护期） → 转给 阿木，保护到 2026-06-30",
    "2026-05-01 甲 登记：阿木 保护期到 2026-06-30 → 无效", "2026-08-17 李汝华 登记（站点交接后首次接触） → 转给 李汝华，保护到 2026-11-15", "2026-08-28 李汝华 再次互动（站点负责人）→ 保护期续到 2026-11-26"] } };
  eq(["2026-02-05", "2026-02-06", "2026-05-02", "2026-08-16", "2026-08-17"].map((d) => ownerAt(r, d)), ["", "林乐欣", "阿木", "阿木", "李汝华"], "逐段");
  eq(ownerAt({ ...r, owner_bd: "陈晓桃" }, "2026-12-01"), "陈晓桃", "人工改判");
  eq(ownerAt({ ...r, evidence: null }, "2026-02-05"), "", "无过程");
  const x = { ...r, evidence: null, owner_last_register_date: "2026-12-22" };
  eq(ownerOf([x, { ...x, owner_bd: "陈晓桃" }], "2026-12-23"), "待判定", "两人都符合");
  eq(ownerOf([x, { ...x, owner_bd: "陈晓桃", owner_last_register_date: "2026-12-01" }], "2026-12-23"), "李汝华", "取最近登记");
});
Deno.test("订单日重读", () => {
  const t = "2026-12-23";
  eq(dueDays(t, new Map(), 3), ["2026-12-22", "2026-12-21", "2026-12-20"], "首次");
  // 每天跑一轮，模拟 90 天：每个订单日正好读 5 次
  const read = new Map<string, string>(), n = new Map<string, number>();
  for (let i = 0; i < 90; i++) {
    const day = new Date(Date.parse("2026-09-01") + i * 864e5).toISOString().slice(0, 10);
    for (const d of dueDays(day, read)) { read.set(d, day); n.set(d, (n.get(d) ?? 0) + 1); }
  }
  eq(n.get("2026-09-10"), 5, "读 5 次");
  eq(dueDays("2026-11-30", read).length, 5, "平时每天 5 个订单日");
});
Deno.test("聊天归类", () => {
  const m = (type: string, content: string, sender_id: string) => toMsg("1", "C", { message_body: { id: "9", type, content, create_time: 5, sender_id } });
  eq(m("NOTIFICATION", '{"content":"im_threshold"}', "C")?.w, "system", "平台通知不算达人回复");
  eq(m("TEXT", '{"content":"hi"}', "C"), { id: "9", c: "1", t: 5, y: "TEXT", w: "creator", x: "hi", r: null }, "达人");
  eq(m("TARGET_COLLABORATION_CARD", '{"invitation_group_id":"77"}', "S"), { id: "9", c: "1", t: 5, y: "TARGET_COLLABORATION_CARD", w: "shop", x: null, r: "77" }, "计划卡片");
  eq(m("FREE_SAMPLE_CARD", '{"apply_id":"8"}', "S")?.w, "system", "申样卡片");
});
Deno.test("佣金默认范围", () => {
  const rule = cleanRule({ all: { nat_lo: "15", nat_hi: "17", ads_lo: 5, ads_hi: 6 }, sites: { PH: { nat_lo: 10, nat_hi: 12 }, TH: { nat_lo: "" }, XX: { nat_lo: 1 } } }, ["PH", "TH"]);
  eq(Object.keys(rule.sites), ["PH"], "全空 / 不认识的站点去掉");
  eq(rangeFor(rule, "PH"), { nat_lo: 10, nat_hi: 12, ads_lo: 5, ads_hi: 6 }, "站点只填自然 → 广告用全部站点的");
  eq([[1500, 500], [1700, 600], [1200, 500], [1500, null], [1701, 700]].map(([a, b]) => { const o = commOut(a as number, b, rangeFor(rule, "TH")); return [o.nat, o.ads]; }),
    [[false, false], [false, false], [true, false], [false, true], [true, true]], "边界含上下限；没设广告 = 0%");
  eq(commOut(9900, null, NO_RANGE), { nat: false, ads: false }, "没设范围不检查");
  let bad = ""; try { cleanRule({ all: { nat_lo: 9, nat_hi: 3 } }, []); } catch (e) { bad = (e as Error).message; }
  eq(bad, "全部站点：下限大于上限", "校验");
});

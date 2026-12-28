// SP（Shopee PH / TH）营收利润表：上传文件或接口 → 标准行 → 库内月度事实 → 浏览器合并计算。
// 口径来源：skill sp-finance-order-summary（business-rules / column-formulas），差异见 docs/SP_FIN.md。

export type SpSite = "PH" | "TH";
export const SP_SITES: SpSite[] = ["PH", "TH"];

/** 结算行金额字段：顺序 = 库内 f0…f39，只能往后加 */
export const FIN_FIELDS = [
  "商品原价", "商品折扣", "退款金額", "Shopee回扣金额", "卖家赞助的优惠券", "卖家赞助的合资优惠券", "卖家赞助的 Shopee 币回扣", "卖家赞助的合资 Shopee 币回扣",
  "买家支付运费", "Shopee运费补贴", "卖家支付运费", "退货运费", "退货给卖家的运费", "通过运费险计划节省下的运费总额",
  "物流+：海外免退服务-派送失败场景服务费", "物流+：海外免退服务-退货退款场景服务费", "联盟营销方案佣金", "佣金", "服务费",
  "SFD:CB Infrastructure Fee", "SFD:CB Platform Shipping Fee", "SFD:CB Seller Growth Support Fee", "SFD:其他",
  "平台基础设施费", "运费险计划活动服务费", "交易手续费", "关税", "Value-Added Tax (VAT)", "Import Duty", "技术支持费（营销支持）",
  "买家支付的安装费", "Actual Installation Fee", "Trade-in Bonus by Seller", "广告自动充值", "FBS Fee", "拨款金额", "损失赔偿",
  "退款给买家的现金金额", "退货/退款商品的按比例Shopee币抵消", "退货商品的按比例Shopee优惠券抵消",
] as const;
export type FinField = (typeof FIN_FIELDS)[number];

/** 订单行标志位（库内 flags）；SETTLED 不入库，汇总时按有没有结算行算 */
export const F = { SETTLED: 1, SHIPPED: 2, CANCEL: 4, FF: 24, ENG: 32, PAY: 192, RET: 256 } as const;
/** 履约方式：0 其他 1 跨境 2 Full 3 3PF */
export const ffOf = (f: number) => (f & F.FF) >> 3;
/** 付款：0 已付款或不涉及 1 确定没付款 2 没有付款时间但分不清是不是货到付款（PH 订单表没有付款方式列）3 货到付款 */
export const payOf = (f: number) => (f & F.PAY) >> 6;

/** 订单标准行；v / sub / act / est 是订单级金额，只放在该订单第一行，其余行为 null */
export type OrderLine = {
  order_id: string; d: string; sku: string; qty: number; flags: number;
  /** 商品小计 − 卖家券 */ v: number | null; /** 商品小计 */ sub: number | null;
  /** 订单表实际费用（负 = 支出） */ act: number | null; /** 预估运费 */ est: number | null;
};
export type IncomeLine = { order_id: string; d: string; f: number[] };
export type AdjLine = { dim: string; order_id: string; fee_type: string; scene: string; amount: number; note: string };
export type SpSummary = { income: number; expense: number; adjust: number; payout: number };

export type Check = { key: string; label: string; ok: boolean; detail: string; /** 不通过时不能生效 */ block: boolean };
/** 一份文件（PH 订单 zip = 一份）解析后的结果 */
export type ParsedBatch = {
  site: SpSite; kind: "fin" | "ord";
  /** fin = 文件内拨款日 YYYY-MM-DD；ord = 订单创建月 YYYY-MM */
  key: string;
  file: string; checks: Check[];
  meta: { summary?: SpSummary; order_min: string; order_max: string; orders: number; lines: number; payout?: number; v?: number; qty?: number; unpaid?: number; parts?: number; notes: string[];
    /** 订单距拨款日太久，需要选进不进结算周期 */ suspect?: boolean };
  orders?: OrderLine[]; income?: IncomeLine[]; adjust?: AdjLine[];
};

// ── 服务端给页面的数据 ──
/** 库内一份结算文件：facts[创建月] = [行数, f0…f39] */
export type FinBatch = { id: number; site: SpSite; paydate: string; file: string; off_chain: boolean; summary: SpSummary; facts: Record<string, number[]>; adjust: { scene: string; amount: number; order_id: string; note: string }[]; order_max: string; at: string; source: string };
/** 库内一个订单月：ord = [flags, 单数, v, sub, act, est]；sku = [SKU, flags, 件数] */
export type OrdFact = { site: SpSite; ym: string; doc: { ord: number[][]; sku: [string, number, number][] }; at: string; file: string; pruned: boolean };
export type RateRange = { site: SpSite; from: string; to: string | null; rate: number };
export type AdDay = { site: SpSite; ym: string; days: number; usd: number };
/** 飞书 SP 表快照：回款 [站点, 拨款日, USD, 文件名]；月广告费 [YYYY-MM, PH, TH]（null = 没填） */
export type SpFeishu = { payback: [string, string, number | null, string][]; ads: [string, number | null, number | null, string][] };
export type SpLock = { site: SpSite; ym: string; source: "calc" | "feishu"; result: { m: Cells; s: Cells }; costs: Record<string, number> | null; locked_at: string; locked_by: string };
/** 列字母 → 值；null 显示「-」 */
export type Cells = Record<string, number | null>;

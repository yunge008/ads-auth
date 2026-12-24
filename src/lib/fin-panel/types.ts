// TK 营收利润表面板：数据结构。口径同 finance-order 主汇总（按订单创建时间）。

/** [sku_id, seller_sku, sku_name(仅 seller_sku 为空时), 仓库名, flags, 件数]，由库函数 fin_refresh_month 生成 */
export type FactLine = [string, string, string, string, number, number];
export const F_SAMPLE = 1, F_ZERO = 2, F_CANCEL = 4, F_SHIPPED = 8, F_REFUND = 16, F_SETTLED = 32;

export type FactDoc = {
  orders: {
    orders: number; units: number; sample: number; cancel: number; cancel_ship: number; refund: number;
    gmv: number; nonsample_units: number; settled_orders: number;
    /** 会进结算的订单（只排除发货前取消）；1224 前算的数据没有 */
    settle_base?: number;
  };
  lines: FactLine[];
  /** {交易类型: {字段路径: 合计}} */
  fees: Record<string, Record<string, number>>;
};
export type PendingDoc = { rows: number; pos: number; neg: number };
export type SiteMonth = { site: string; ym: string; refreshed_at: string; doc: FactDoc };

export type FeeKey =
  | "gmv" | "refund" | "settlement" | "totalFees" | "importTax" | "affiliateCommission" | "affiliateAdsCommission"
  | "affiliatePartnerCommission" | "sfpServiceFee" | "shippingFee" | "platformCompensation";
export type Fees = Partial<Record<FeeKey, number>>;

export type SiteParam = {
  rate: number; headRmb: number; oversFee: number; domesticFee: number; pkgSpu: string; pkgCost: number;
  oversWh: string[]; domesticWh: string[];
};

/** 飞书里读来的原始二维表（服务端只裁剪 SKU 匹配表到用得到的 SKU ID） */
export type FeishuTables = {
  products: unknown[][];
  skuMap: unknown[][];
  config: unknown[][];
  adCost: unknown[][];
  otherFees: unknown[][];
  /** 「汇总数据回写」第 3、4 行 */
  layoutRows: unknown[][];
};

export type Row = {
  country: string; ym: string;
  o_orders: number; o_units: number; o_gmv: number; o_avg: number; o_effective: number;
  o_productOp: number; o_head: number; o_overs: number;
  /** 全部下单商品（含发货前取消）按财务侧口径的成本，RMB；推算未结算毛利用 */
  o_costAll: number;
  /** 会进结算的订单数 = 结算率分母 */
  o_settleBase: number;
  o_nonSampleUnits: number; o_customUnits: number; o_sample: number;
  o_cancel: number; o_cancelRate: number; o_cancelShip: number; o_refund: number; o_refundRate: number; o_localRate: number;
  o_byWh: Record<string, number>;
  f_orders: number; f_units: number; f_product: number; f_pkg: number; f_op: number; f_total: number; f_avg: number;
  s_head: number; s_overs: number; s_oversUnits: number;
  fees: Fees;
  rate: number; cnRate: number;
  /** USD；飞书没填且接口也没有为 undefined */
  adCost?: number;
  /** 广告费是 BC 接口花费（飞书还没登记） */
  adEst?: boolean;
  /** 本币正数 */
  storageLocal?: number;
  /** RMB 正数 */
  taxRmb?: number;
  /** 按日表：当月没登记，用最近登记月份的金额摊 */
  storageEst?: boolean; taxEst?: boolean;
};

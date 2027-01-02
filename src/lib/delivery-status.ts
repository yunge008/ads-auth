/** GMV Max 素材投放状态 creative_delivery_status → 中文（全站一份，页面不显示英文）。接口返回的拼写是 NOT_DELIVERYING。 */
export const DELIVERY_LABEL: Record<string, string> = {
  DELIVERING: "投放中",
  LEARNING: "学习中",
  IN_QUEUE: "排队中",
  NOT_DELIVERYING: "未投放",
  NOT_DELIVERING: "未投放",
  NOT_ACTIVE: "不活跃",
  AUTHORIZATION_NEEDED: "需要授权",
  UNAVAILABLE: "不可用",
  REJECTED: "已拒绝",
  EXCLUDED: "已排除",
};
/** 下拉 / 统计顺序；「未知」= 没记到状态，或接口新增了没登记的状态 */
export const DELIVERY_ORDER = ["投放中", "学习中", "排队中", "未投放", "不活跃", "需要授权", "不可用", "已拒绝", "已排除", "未知"];
export const deliveryLabel = (s: string | null | undefined) => DELIVERY_LABEL[String(s ?? "").toUpperCase()] ?? "未知";

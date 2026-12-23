// 口径说明（整页说明放 TAB，不常驻页面）
const ROWS: [string, string, string][] = [
  ["归月", "按订单创建时间（店铺当地时区）；结算、调整都归到订单创建月", "接口订单、结算"],
  ["总计", "当月全部已接入站点之和，不随站点筛选变化；不回写飞书", "—"],
  ["回写", "只写页面显示的 月份 × 站点；已有行原位覆盖、保留汇率与人工列；表里没有的月份追加到明细表末尾，总表没有的行只提示", "仅管理员"],
  ["广告费", "飞书「广告费」总计行；没填或当月各站点全是 0 → BC 接口 GMV Max 花费（截至当天 03:15 抓取），副行标「预估」；飞书登记后自动换回", "飞书广告费、BC 接口"],
  ["预估毛利", "没结算完的月份（月底后未满 15 天）：预计GMV = 销售GMV ×（1 − 发货前取消率），毛利 = 预计GMV ×（1 − 退款率 − 平台费率）− 本月下单商品成本 × 发货比例 − 广告费等；各比率取最近一个结算完的月份同站点实际。不写飞书、不导出", "同页数据"],
  ["范围", "2026-08 起；MX-NE、MX-SJ 缺订单接口权限，PHL 未授权，不在表内", "—"],
  ["更新", "每天新加坡 07:30 重算近 3 个月；更早月份每 7 天一次；飞书配置每次打开现读", "—"],
  ["财务GMV", "折扣前小计 + 商家折扣", "结算 revenue_breakdown"],
  ["财务退款", "折扣前退款小计 + 商家折扣退款", "结算 revenue_breakdown"],
  ["财务回款", "结算金额合计，含调整", "settlement_amount"],
  ["平台费用", "总费用 − 进口关税 − 三项佣金 − SFP − 尾程（MX 总费用本身不含尾程）", "fee_tax_amount、shipping_cost_amount"],
  ["SFP服务费", "sfp_service_fee；PH、PH2 另加物流服务费 dynamic_commission", "fee_tax_breakdown"],
  ["平台赔偿", "调整金额合计", "adjustment_amount"],
  ["产品 / 包装 / 操作", "件数 × 商品信息表成本；SKU 不自带包装才加包装费；件数 × 国内操作费", "飞书商品信息表、SKU匹配表-TK、默认配置表"],
  ["成本件数", "已结算且商家折扣后小计 ≠ 0 的订单行，加样品；发货前取消不计", "接口订单 × 结算"],
  ["匹配不到的 SKU", "产品成本按 AR000，另加包装和操作费", "见「待核对」"],
  ["头程 / 海外仓代发", "从海外仓发的件数 × 单价", "飞书默认配置表"],
  ["财务毛利", "回款 −（产品包装操作 + 头程 + 代发 + 税筹）÷ CN汇率 − 仓储费 − 广告费 × 0.955", "CN汇率 = 飞书默认配置表"],
  ["销售GMV", "折扣前小计 − 商家折扣；含平台补贴、取消单，不含买家运费", "接口订单"],
  ["订单毛利", "销售GMV ×（1 − 取消率 − 退货率）+ 平台各项费用 − 订单侧成本、税筹 ÷ CN汇率 − 仓储费 − 广告费 × 0.955", "订单侧成本 = 除发货前取消外全部订单行"],
  ["取消率 / 退货率", "订单数 ÷（订单量 − 样品）", "接口订单、退货单"],
  ["刻字", "商家 SKU 为 AR/NE 开头且含 K；排除 170、226、340、418、1062、169 与 AR333-/AR306- 的 A21K、B21K", "接口订单"],
  ["样品", "整单原价为 0", "接口订单"],
];

export function LogicTable() {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left">{["指标", "算法", "来源"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{ROWS.map((r) => <tr key={r[0]} className="border-b last:border-0"><th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium">{r[0]}</th><td className="px-3 py-2">{r[1]}</td><td className="px-3 py-2 text-muted-foreground">{r[2]}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

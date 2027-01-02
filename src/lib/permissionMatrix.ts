// 三级权限对照（负责人 2026-12-21，1221.713）：一般用户 / 站长 / 管理员。
// 设置 → 账号管理 顶部「权限对照」（默认折叠）按本表渲染；后端判定在 supabase/functions/_shared/auth.ts（ADMIN_ONLY_TABS / LEAD_KEY / seesAll）
// 与各函数里的 requireAdmin。改权限时两边一起改，本表就是对照文档。
// 取值：✓ 可用 · 自己 = 只看自己的数据（批样 = 只限自己负责的站点） · 全部 = 看所有同事 · 灰 = 按钮可见但变灰 · — = 页面不显示
// 一般用户、站长都要先在账号里勾该页面权限；管理员不用勾。

export type Cell = "✓" | "自己" | "全部" | "灰" | "—";
export type MatrixRow = { page: string; feature: string; user: Cell; lead: Cell; admin: Cell; note?: string };

export const PERMISSION_MATRIX: MatrixRow[] = [
  { page: "达人 · 达人建联", feature: "申样审核：查看、写备注", user: "✓", lead: "✓", admin: "✓" },
  { page: "达人 · 达人建联", feature: "申样审核：批样", user: "自己", lead: "全部", admin: "全部", note: "只能批自己负责的站点 = 飞书绩效配置表当前在任、账号名 = 同事名；没有负责人的站点（如 SG）只有站长 / 管理员能批" },
  { page: "达人 · 达人建联", feature: "寄样跟踪", user: "✓", lead: "✓", admin: "✓" },
  { page: "达人 · 群发及定向", feature: "达人筛选、导出、生成任务包", user: "自己", lead: "全部", admin: "全部", note: "一般用户：只有当前负责的站点，只能建给自己 · 站长 / 管理员：任意站点、任意 BD" },
  { page: "达人 · 群发及定向", feature: "导入 FastMoss 达人表", user: "灰", lead: "灰", admin: "✓" },
  { page: "达人 · 群发及定向", feature: "任务包进度、取消", user: "自己", lead: "全部", admin: "全部" },
  { page: "达人 · 群发及定向", feature: "群发记录、站点内重叠", user: "自己", lead: "全部", admin: "全部", note: "按发送 BD = 账号名" },
  { page: "达人 · 群发及定向", feature: "群发记录：改站点冷却天数", user: "灰", lead: "灰", admin: "✓" },
  { page: "达人 · 群发及定向", feature: "定向计划：按商品 / 按达人 / 计划到期、导出", user: "自己", lead: "全部", admin: "全部", note: "归属自己的达人，或自己建的计划" },
  { page: "达人 · 群发及定向", feature: "定向计划：佣金核对、改佣金默认值", user: "—", lead: "✓", admin: "✓" },
  { page: "达人 · 群发及定向", feature: "重点达人名单、对话分析", user: "自己", lead: "全部", admin: "全部", note: "按当前归属 BD / 识别出的发送人" },
  { page: "达人 · 群发及定向", feature: "查聊天（只读）", user: "自己", lead: "全部", admin: "全部", note: "归属自己、自己负责的站点、自己发过消息的达人" },
  { page: "达人 · 群发及定向", feature: "立即同步、改门槛 / 简称 / 提醒、指定计划建立人", user: "灰", lead: "灰", admin: "✓" },
  { page: "达人 · 发样与素材", feature: "发样 / 回收统计", user: "自己", lead: "全部", admin: "全部", note: "按登记同事 = 账号名" },
  { page: "达人 · 发样与素材", feature: "从飞书同步", user: "灰", lead: "灰", admin: "✓", note: "整表重写" },
  { page: "达人 · 达人出单", feature: "查看日报、封面 / 视频", user: "全部", lead: "全部", admin: "全部", note: "达人维度，非同事业绩" },
  { page: "达人 · 达人出单", feature: "各广告户同步、同步自有账号、改爆单门槛、导入飞书历史", user: "灰", lead: "灰", admin: "✓" },
  { page: "达人 · 达人出单", feature: "混剪登记：新增", user: "✓", lead: "✓", admin: "✓" },
  { page: "达人 · 达人出单", feature: "混剪登记：删除", user: "自己", lead: "全部", admin: "全部" },
  { page: "达人 · 达人管理", feature: "达人标签、导入 360", user: "—", lead: "—", admin: "✓" },
  { page: "投放 · 素材授权", feature: "读素材、执行授权、回写飞书", user: "✓", lead: "✓", admin: "✓", note: "可选任意 BD" },
  { page: "投放 · 投放分析", feature: "查看、导出、改自己的门槛", user: "✓", lead: "✓", admin: "✓", note: "门槛按账号保存；写飞书「素材重新授权」固定用默认门槛" },
  { page: "投放 · 新建广告组", feature: "建组、从账户复制、Excel 导入", user: "✓", lead: "✓", admin: "✓", note: "会真实建广告组" },
  { page: "投放 · 监控规则", feature: "查看建议、试算", user: "✓", lead: "✓", admin: "✓" },
  { page: "投放 · 监控规则", feature: "立即刷新、回补、保存设置", user: "灰", lead: "灰", admin: "✓" },
  { page: "投放 · 余额预警", feature: "查看、立即刷新余额、充值 / 调拨试算", user: "✓", lead: "✓", admin: "✓" },
  { page: "投放 · 余额预警", feature: "改阈值、开关账户、发送到飞书、ECO 验证", user: "灰", lead: "灰", admin: "✓" },
  { page: "业绩 · 归因结果", feature: "合计、站点、类别、未归因达人走势", user: "全部", lead: "全部", admin: "全部" },
  { page: "业绩 · 归因结果", feature: "同事业绩表、目标、只发样达人", user: "自己", lead: "全部", admin: "全部", note: "一般用户「VID 直接 / 达人 / 未登记 VID」占比只算自己" },
  { page: "业绩 · 归因结果", feature: "重算", user: "灰", lead: "灰", admin: "✓" },
  { page: "业绩 · 归因管理", feature: "上传、同步、白名单、审查、回写", user: "—", lead: "—", admin: "✓" },
  { page: "店铺 · 营收利润表", feature: "TK：主汇总、分月回写表、全站点汇总、导出；SP：月度汇总、复制用汇总、结算文件、导出", user: "全部", lead: "全部", admin: "全部", note: "公司整体毛利与成本，默认只有管理员能看；要给谁看在账号里勾" },
  { page: "店铺 · 营收利润表", feature: "SP：上传、撤下 / 恢复、日广告费、估算汇率、锁定", user: "灰", lead: "灰", admin: "✓" },
  { page: "店铺 · 商品表现", feature: "取消退货率", user: "全部", lead: "全部", admin: "全部" },
  { page: "店铺 · 商品表现", feature: "毛利率", user: "—", lead: "—", admin: "✓" },
  { page: "店铺 · 数据导出", feature: "订单 / 结算 / 联盟订单 / 商品导出", user: "✓", lead: "✓", admin: "✓" },
  { page: "店铺 · 评论查看", feature: "趋势、链接、评论内容、低分链接", user: "✓", lead: "✓", admin: "✓" },
  { page: "店铺 · 评论查看", feature: "改差评门槛、上传抓取表、手动同步、接口核对", user: "灰", lead: "灰", admin: "✓", note: "自动采集脚本上传：服务账号勾 review-upload" },
  { page: "店铺 · 评论查看", feature: "Judge.me 导出、撤销导出标记", user: "灰", lead: "灰", admin: "✓", note: "条数和重新下载有页面权限即可" },
  { page: "店铺 · SEA 库存", feature: "查看计划 / 链接库存 / 仓库 / 映射、导出清单", user: "✓", lead: "✓", admin: "✓" },
  { page: "店铺 · SEA 库存", feature: "生成 / 改 / 执行计划、发飞书、绑仓、同步 / 上传库存、刷新映射、改参数", user: "灰", lead: "灰", admin: "✓" },
  { page: "视频发布", feature: "授权 / 断开账号、新建、排程、发布、改每日上限", user: "✓", lead: "✓", admin: "✓", note: "勾了页面权限即可用全部账号；会真实公开发布" },
  { page: "设置", feature: "全部子 TAB（含账号管理）", user: "—", lead: "—", admin: "✓" },
  { page: "API 测试", feature: "直接调用后台函数", user: "—", lead: "—", admin: "✓" },
];

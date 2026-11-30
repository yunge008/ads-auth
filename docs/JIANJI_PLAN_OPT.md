# 剪辑素材登记表「剪辑计划」提速（2026-11-30）

源表 `EHmlsMg33heiiOtb4kZcvpg8nJg`（只读）；复制表 wiki `KFixwU1mLiv9WBkrokccNjy6nYe`。

## 口径（负责人 2026-11-30 定，均为**变更**）
- SKU：只看数字段，组合不分先后（同达人建联登记表）。
- 已完成数：开始日期 → 当月月底（原来是开始日期起不截止）。
- 只算小莫、王诗蔓；阿南/邹婷/温俊不再统计。
- 原 G「近期素材分布」+ H 合并成 G「近N天素材分布」，N 填在 G3。
- **第 4–339 行**（11 月以前的计划）固化成数字，按「开始日期起 30 天」（B 到 B+29）统计（负责人 2026-11-30 定）；**第 341 行起**按月统计（开始日期 → 当月月底），用公式；月底由负责人自己把上个月的行「复制 → 粘贴为值」。
- G 列（近 N 天）所有计划行都用公式动态更新（负责人定）；改一格到算完实测 14.3 秒（G 只放当月行时 5.8 秒）。
- 试过只在 G4 写一个 MAP 数组公式往下铺：飞书不会把结果铺到下面的格子（G5 起引用为空），放弃。
- 修 bug：原「诗蔓已完成」335 格全部引用了 '小莫'。

## 实测（复制表，改小莫一行 → 剪辑计划 A1:Q400 算完）
| 步骤 | 三次 | 中位数 |
|---|---|---|
| 现状 | 99.8 / 99.1 / 100.0 秒 | 100 秒 |
| ① 固化 334 行旧计划（1,710 格公式 → 数字） | 54.2 / 56.4 / 54.8 秒 | 55 秒 |
| ② 删 H 列 + 52 行当月计划换数组公式（不加辅助列） | 6.1 / 5.1 / 5.8 秒 | 5.8 秒 |
| ③ 剪辑师表 L 列 XLOOKUP 整列改固定范围 | 11.7（改完余波）/ 5.4 / 5.8 秒 | 无可测收益，不建议做 |

新公式 52 行 × 4 列 = 208 格与 Python 参考实现逐格一致（含新增测试行）。

## 公式（以第 4 行为例；删 H 列后的列位：G 近N天、J 小莫目标、K 小莫完成、L 诗蔓目标、M 诗蔓完成、P 完成情况）
G4：
=IF($C4="","",LET(t,TODAY()-$G$3,cs,FILTER(ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),","))),ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),",")))<>""),p,SPLIT(REGEXREPLACE(TRIM($C4&""),"[^0-9]+",","),","),ka,ARRAYFORMULA(","&REGEXREPLACE(TRIM('小莫'!$F$3:$F$8000&""),"[^0-9]+",",")&","),kb,ARRAYFORMULA(","&REGEXREPLACE(TRIM('王诗蔓'!$F$3:$F$8000&""),"[^0-9]+",",")&","),a,REDUCE(ARRAYFORMULA(--('小莫'!$C$3:$C$8000>t)),p,LAMBDA(z,x,ARRAYFORMULA(z*ISNUMBER(SEARCH(","&x&",",ka))))),b,REDUCE(ARRAYFORMULA(--('王诗蔓'!$C$3:$C$8000>t)),p,LAMBDA(z,x,ARRAYFORMULA(z*ISNUMBER(SEARCH(","&x&",",kb))))),da,ARRAYFORMULA(TRIM('小莫'!$D$3:$D$8000&"")),db,ARRAYFORMULA(TRIM('王诗蔓'!$D$3:$D$8000&"")),TEXTJOIN(CHAR(10),TRUE,MAP(cs,LAMBDA(c,c&":"&(SUM(a*(da=c))+SUM(b*(db=c))))))))

K4（小莫已完成）：
=IF($J4="","",LET(st,INT($B4),en,EOMONTH($B4,0),cs,FILTER(ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),","))),ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),",")))<>""),p,SPLIT(REGEXREPLACE(TRIM($C4&""),"[^0-9]+",","),","),k,ARRAYFORMULA(","&REGEXREPLACE(TRIM('小莫'!$F$3:$F$8000&""),"[^0-9]+",",")&","),d,'小莫'!$C$3:$C$8000,h,REDUCE(ARRAYFORMULA((d>=st)*(d<=en)),p,LAMBDA(z,x,ARRAYFORMULA(z*ISNUMBER(SEARCH(","&x&",",k))))),da,ARRAYFORMULA(TRIM('小莫'!$D$3:$D$8000&"")),res,MAP(cs,LAMBDA(c,LET(q,SUM(h*(da=c)),IF(q>0,c&":"&q,"")))),IF(TEXTJOIN("",TRUE,res)="",0,TEXTJOIN(CHAR(10),TRUE,res))))

M4（诗蔓已完成）：
=IF($L4="","",LET(st,INT($B4),en,EOMONTH($B4,0),cs,FILTER(ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),","))),ARRAYFORMULA(TRIM(SPLIT(SUBSTITUTE($E4&"","，",","),",")))<>""),p,SPLIT(REGEXREPLACE(TRIM($C4&""),"[^0-9]+",","),","),k,ARRAYFORMULA(","&REGEXREPLACE(TRIM('王诗蔓'!$F$3:$F$8000&""),"[^0-9]+",",")&","),d,'王诗蔓'!$C$3:$C$8000,h,REDUCE(ARRAYFORMULA((d>=st)*(d<=en)),p,LAMBDA(z,x,ARRAYFORMULA(z*ISNUMBER(SEARCH(","&x&",",k))))),da,ARRAYFORMULA(TRIM('王诗蔓'!$D$3:$D$8000&"")),res,MAP(cs,LAMBDA(c,LET(q,SUM(h*(da=c)),IF(q>0,c&":"&q,"")))),IF(TEXTJOIN("",TRUE,res)="",0,TEXTJOIN(CHAR(10),TRUE,res))))

P4（完成情况）：
=IF(COUNT($J4,$L4)=0,"无任务",IF(AND(IF($J4<>"",SUM(IFERROR(--TEXTAFTER(TEXTSPLIT($K4&"",CHAR(10)),":"),0))>=$J4,TRUE),IF($L4<>"",SUM(IFERROR(--TEXTAFTER(TEXTSPLIT($M4&"",CHAR(10)),":"),0))>=$L4,TRUE)),"已完成","未完成"))

注意：剪辑师表数据超过 8000 行时要把公式里的 8000 改大（小莫现 5629 行、王诗蔓 6028 行）。

## 已应用到源表（2026-11-30）
删 H 列、G2/G3（G3 改数字格式）、固化 1,316 格、G 列 385 行公式、第 341–394 行月度公式；逐格核对 G 385/385、固化 1,316/1,316、月度 156/156 全部一致。

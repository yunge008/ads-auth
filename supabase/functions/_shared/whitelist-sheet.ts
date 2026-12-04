// 人工归因白名单 ↔ 飞书「人工归因意见」sheet 的纯解析（无 IO，可单测）。
//
// 飞书是主表：网页改动 = 先读飞书 → 改这一行 → 整表写回 → 再按飞书重建数据库；
// 每晚 23:00 只读飞书重建数据库，不写飞书。数据库里只存校验通过的行，校验不过的留在飞书，K 列写原因。
//
// 列：A 维度 | B 值 | C 站点 | D 动作 | E 同事 | F 起始月 | G 结束月 | H 状态 | I 原因 | J 填写人 | K 系统校验
import { normalizeSiteCode, whitelistKey, whitelistPrefix, WL_ANYONE, type WhitelistAction, type WhitelistDim } from "./attribution.ts";

export const WL_HEADER = ["维度", "值", "站点", "动作", "同事", "起始月", "结束月", "状态", "原因", "填写人", "系统校验（系统写，勿填）"];
export const WL_DIM_LABEL: Record<WhitelistDim, string> = { VID: "VID", NICKNAME: "达人昵称", HANDLE: "达人用户名" };
export const WL_ACTION_LABEL: Record<WhitelistAction, string> = { ASSIGN: "归给", EXCLUDE: "不归给" };

export type WlRow = {
  dim: WhitelistDim;
  match_value: string;
  match_key: string;
  country: string;
  action: WhitelistAction;
  staff_name: string;
  month_from: string | null;
  month_to: string | null;
  enabled: boolean;
  reason: string | null;
  created_by: string | null;
};

const txt = (v: unknown): string => {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(txt).join("");
  if (typeof v === "object") return txt((v as { text?: unknown }).text ?? "");
  return String(v).trim();
};

export function parseDim(raw: string): WhitelistDim | null {
  const s = raw.replace(/\s+/g, "").toLowerCase();
  if (s === "vid" || s === "视频id") return "VID";
  if (s.includes("用户名") || s === "handle" || s === "username") return "HANDLE";
  if (s.includes("昵称") || s === "nickname") return "NICKNAME";
  return null;
}
export function parseAction(raw: string): WhitelistAction | null {
  const s = raw.replace(/\s+/g, "");
  if (/^(不归给|不归因给|不归|排除|不算)/.test(s)) return "EXCLUDE";
  if (/^(归给|归因给|归)/.test(s)) return "ASSIGN";
  return null;
}
export function parseMonth(raw: string): string | null | undefined {
  const s = raw.trim();
  if (!s) return null; // 空 = 不限
  const m = s.match(/^(\d{4})[-/.年]?(\d{1,2})月?$/) ?? s.match(/^(\d{4})-(\d{2})-\d{2}/);
  if (!m) return undefined; // 写错
  const mo = parseInt(m[2], 10);
  if (mo < 1 || mo > 12) return undefined;
  return `${m[1]}-${String(mo).padStart(2, "0")}`;
}

export function naturalKey(r: Pick<WlRow, "dim" | "match_key" | "country" | "action" | "staff_name">): string {
  return `${r.dim}|${r.match_key}|${r.country}|${r.action}|${r.staff_name}`;
}

/** 解析一行；全空返回 null；有错返回 { error }。staff = 人员表全部姓名。 */
export function parseWlRow(cells: unknown[], staff: Set<string>): null | { row: WlRow } | { error: string } {
  const c = Array.from({ length: 10 }, (_, i) => txt(cells[i]));
  if (c.slice(0, 7).every((x) => !x)) return null;
  const dim = parseDim(c[0]);
  if (!dim) return { error: `A 维度只能填 VID / 达人昵称 / 达人用户名（现为「${c[0]}」）` };
  const key = whitelistKey(dim, c[1]);
  if (!key) return { error: "B 值为空" };
  if (key.includes("*")) {
    if (dim === "VID") return { error: "VID 不支持通配符 *" };
    const p = whitelistPrefix(dim, key);
    if (p === null || p.includes("*")) return { error: `通配符 * 只能放在末尾（如 winfamily*），现为「${c[1]}」` };
    if (p.length < 3) return { error: `通配前缀至少 3 个字符，现为「${c[1]}」` };
  }
  if (dim === "VID" && !/^\d{15,22}$/.test(key)) return { error: `B 不是 VID（需 15–22 位数字，现为「${c[1]}」；注意设成文本格式防丢精度）` };
  const country = c[2] ? normalizeSiteCode(c[2]) : "";
  if (country && !/^[A-Z]{2,3}(-[A-Z]{2})?$/.test(country)) return { error: `C 站点写英文简写（PH/TH/MX-AR…），现为「${c[2]}」` };
  const action = parseAction(c[3]);
  if (!action) return { error: `D 动作只能填 归给 / 不归给（现为「${c[3]}」）` };
  const name = c[4];
  if (!name) return { error: "E 同事为空" };
  if (name === WL_ANYONE) {
    if (action !== "EXCLUDE") return { error: "「任何人」只能配「不归给」" };
  } else if (!staff.has(name)) return { error: `E 同事「${name}」不在人员表（不归给所有人填「任何人」）` };
  const mf = parseMonth(c[5]);
  const mt = parseMonth(c[6]);
  if (mf === undefined) return { error: `F 起始月写 YYYY-MM（现为「${c[5]}」）` };
  if (mt === undefined) return { error: `G 结束月写 YYYY-MM（现为「${c[6]}」）` };
  if (mf && mt && mf > mt) return { error: "F 起始月晚于 G 结束月" };
  const enabled = !/^(停用|否|0|关|off|false)$/i.test(c[7]);
  return {
    row: {
      dim,
      match_value: c[1],
      match_key: key,
      country,
      action,
      staff_name: name,
      month_from: mf,
      month_to: mt,
      enabled,
      reason: c[8] || null,
      created_by: c[9] || null,
    },
  };
}

/** 一行写回飞书的 A–J（K 由调用方给校验结果）。 */
export function toSheetCells(r: WlRow): string[] {
  return [
    WL_DIM_LABEL[r.dim],
    r.match_value, // B 列在飞书设为文本格式，VID 原样写不丢精度
    r.country,
    WL_ACTION_LABEL[r.action],
    r.staff_name,
    r.month_from ?? "",
    r.month_to ?? "",
    r.enabled ? "启用" : "停用",
    r.reason ?? "",
    r.created_by ?? "",
  ];
}

/**
 * 解析整张表：返回有效行（同自然键末行胜出）+ 每个数据行的校验结果（写回 K 列用）。
 * rows = 从第 2 行起的原始单元格。
 */
export function parseWlSheet(rows: unknown[][], staff: Set<string>): {
  valid: WlRow[];
  notes: string[]; // 与 rows 一一对应，空行为 ""
  errors: Array<{ line: number; error: string }>;
} {
  const notes: string[] = [];
  const errors: Array<{ line: number; error: string }> = [];
  const byKey = new Map<string, { row: WlRow; idx: number }>();
  rows.forEach((cells, i) => {
    const p = parseWlRow(cells ?? [], staff);
    if (!p) {
      notes.push("");
      return;
    }
    if ("error" in p) {
      notes.push(`✗ ${p.error}`);
      errors.push({ line: i + 2, error: p.error });
      return;
    }
    const k = naturalKey(p.row);
    const prev = byKey.get(k);
    if (prev) notes[prev.idx] = `✗ 与第 ${i + 2} 行重复，以后者为准`;
    byKey.set(k, { row: p.row, idx: i });
    notes.push(p.row.enabled ? "✓ 已生效" : "停用");
  });
  return { valid: [...byKey.values()].map((x) => x.row), notes, errors };
}

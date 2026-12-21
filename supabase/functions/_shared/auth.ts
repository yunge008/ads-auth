// Admin passcode gate + supabase admin client helper for edge functions.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

export type AppAccount = {
  id: string;
  name: string;
  isAdmin: boolean;
  tabs: string[];
};

const ROOT_ACCOUNT: AppAccount = {
  id: "root",
  name: "Root",
  isAdmin: true,
  tabs: [],
};

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function unauthorized(msg = "未授权：请输入正确的访问密码"): Error & { status: number } {
  const err = new Error(msg) as Error & { status: number };
  err.status = 401;
  return err;
}
function forbidden(msg = "无权限访问该功能"): Error & { status: number } {
  const err = new Error(msg) as Error & { status: number };
  err.status = 403;
  return err;
}

/**
 * Verify passcode header and return the account it belongs to.
 * - x-admin-name + x-admin-passcode matching one app_accounts row wins first
 *   (name unique; passcode may repeat; plaintext or legacy sha256).
 * - Else env ADMIN_PASSCODE works as rescue root admin.
 * - If requiredTab is supplied, non-admins must have the tab in tab_permissions
 *   (array = any one of them; 1221.712 起读数据的接口按页面权限放行，见 docs/WORKLOG).
 */
/** 只给管理员的页面键（1221.713，负责人 12-21）：与 src/lib/tabs.ts 中 adminOnly 的 TAB 一致。 */
export const ADMIN_ONLY_TABS = ["settings", "gmv-attribution-admin", "api-test", "creator-admin", "feishu-data", "comments"];

export async function verifyPasscode(
  req: Request,
  requiredTab?: string | string[],
): Promise<AppAccount> {
  const got = (req.headers.get("x-admin-passcode") ?? "").trim();
  const rawName = (req.headers.get("x-admin-name") ?? "").trim();
  let gotName = rawName;
  try { gotName = decodeURIComponent(rawName); } catch { /* keep raw */ }
  if (!got) throw unauthorized();
  const db = admin();
  const hash = await sha256Hex(got);

  // ① 数据库账号：用户名 + 密码一起校验（负责人 2026-11-30）：用户名唯一、密码可重复。
  // 按用户名参数化 .eq() 取唯一一行（不把口令拼进过滤串，见 2026-11-23 注入修复），再比对明文口令或旧 sha256。
  // 先于 env 口令判断：普通账号的密码即使与 ADMIN_PASSCODE 相同，也只得到该账号自己的权限。
  let inactive = false;
  if (gotName) {
    const { data, error } = await db
      .from("app_accounts")
      .select("id,name,is_admin,tab_permissions,active,passcode,passcode_hash")
      .eq("name", gotName)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data && (data.passcode === got || data.passcode_hash === hash)) {
      if (data.active) {
        const acc: AppAccount = {
          id: data.id,
          name: data.name,
          isAdmin: !!data.is_admin,
          tabs: Array.isArray(data.tab_permissions) ? data.tab_permissions : [],
        };
        const need = requiredTab ? (Array.isArray(requiredTab) ? requiredTab : [requiredTab]) : [];
        // 只给管理员的页面（ADMIN_ONLY_TABS）：库里即使勾了这些键，非管理员也不放行
        const usable = acc.tabs.filter((t) => !ADMIN_ONLY_TABS.includes(t));
        if (need.length && !acc.isAdmin && !need.some((t) => usable.includes(t))) {
          throw forbidden(need.every((t) => ADMIN_ONLY_TABS.includes(t)) ? "仅管理员可执行该操作" : `无权限访问 ${need.join(" / ")}`);
        }
        return acc;
      }
      inactive = true;
    }
  }

  // ② Root env passcode（救援口令，始终是管理员；库里没有管理员时补建一行，便于在账号管理里改名/改密码）。
  const envCode = Deno.env.get("ADMIN_PASSCODE");
  if (envCode && got === envCode) {
    const { count } = await db
      .from("app_accounts")
      .select("id", { count: "exact", head: true })
      .eq("is_admin", true);
    if (!count || count === 0) {
      const { data: created } = await db
        .from("app_accounts")
        .insert({
          name: gotName || ROOT_ACCOUNT.name,
          passcode_hash: hash,
          is_admin: true,
          tab_permissions: [],
          active: true,
        })
        .select("id,name,is_admin,tab_permissions,active")
        .single();
      if (created) {
        return { id: created.id, name: created.name, isAdmin: true, tabs: [] };
      }
    }
    return { ...ROOT_ACCOUNT, name: gotName || ROOT_ACCOUNT.name };
  }

  if (inactive) throw forbidden("账号已停用");
  if (!gotName) throw unauthorized("请输入用户名");
  throw unauthorized("用户名或密码错误");
}

/**
 * 三级权限（负责人 2026-12-21，1221.713）：一般用户 / 站长 / 管理员。
 * 站长 = tab_permissions 里有 LEAD_KEY；与一般用户同样的页面权限，但看得到所有同事的数据；
 * 不能做管理员才有的维护操作（重算、手动同步、改设置、导入、API 测试）。
 * 对照表：src/lib/permissionMatrix.ts（设置 → 权限对照）。
 */
export const LEAD_KEY = "site-lead";
export function seesAll(acc: { isAdmin?: boolean; tabs?: string[] } | null | undefined): boolean {
  return !!acc && (!!acc.isAdmin || (acc.tabs ?? []).includes(LEAD_KEY));
}
/** 同事名比较口径（与归因引擎 normalizeName 一致）。 */
export function sameName(a: unknown, b: unknown): boolean {
  const n = (s: unknown) => String(s ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return n(a) !== "" && n(a) === n(b);
}

/** Backward-compat: pass-through verify, throws on failure. */
export async function checkAdminPasscode(req: Request, requiredTab?: string | string[]) {
  await verifyPasscode(req, requiredTab);
}

export async function requireAdmin(req: Request): Promise<AppAccount> {
  const acc = await verifyPasscode(req);
  if (!acc.isAdmin) throw forbidden("仅管理员可执行该操作");
  return acc;
}

let _admin: SupabaseClient | null = null;
export function admin(): SupabaseClient {
  if (_admin) return _admin;
  const url = Deno.env.get("SUPABASE_URL")!;
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  _admin = createClient(url, key, { auth: { persistSession: false } });
  return _admin;
}

export type ConnRow = {
  id: string;
  label: string;
  access_token: string;
  bc_id: string | null;
  bc_name: string | null;
  advertiser_ids: string[];
  expires_at: string | null;
  updated_at: string;
  created_at: string;
};

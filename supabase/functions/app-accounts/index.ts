// CRUD for app_accounts (multi-passcode + per-tab permissions).
// op: "me" -> any active account; returns current account info.
// op: "change_password" { new_pass } -> 本人改密码（口令头 = 旧密码）；首次登录必须改（must_change，1230.854）
// 密码只存 sha256，不再写明文列 passcode。
// op: "list" | "create" | "update" | "delete" -> admin only.
import { corsHeaders } from "../_shared/feishu.ts";
import {
  admin,
  requireAdmin,
  sha256Hex,
  verifyPasscode,
} from "../_shared/auth.ts";

type AccountInput = {
  id?: string;
  name: string;
  passcode?: string; // raw, only on create/update-with-reset
  is_admin?: boolean;
  tab_permissions?: string[];
  active?: boolean;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = (await req.json().catch(() => ({}))) as {
      op?: string;
      account?: AccountInput;
      id?: string;
      new_pass?: string;
    };
    const op = body.op ?? "me";
    // 用户名唯一（app_accounts_name_key）；密码允许重复（负责人 2026-11-30）
    const dbErr = (m: string) =>
      new Error(/app_accounts_name_key|duplicate key/.test(m) ? "用户名已存在" : m);
    const db = admin();

    if (op === "me") {
      const me = await verifyPasscode(req);
      // 列还没建（SQL 未跑）时按不用改处理，不影响登录
      const { data } = me.id === "root" ? { data: null } : await db.from("app_accounts").select("must_change").eq("id", me.id).maybeSingle();
      return new Response(JSON.stringify({ account: { ...me, mustChange: !!data?.must_change } }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (op === "change_password") {
      const me = await verifyPasscode(req);
      if (me.id === "root") throw new Error("救援口令不能在这里改");
      const pass = String(body.new_pass ?? "").trim();
      if (pass.length < 8) throw new Error("新密码至少 8 位");
      if (pass === (req.headers.get("x-admin-passcode") ?? "").trim()) throw new Error("新密码不能与原密码相同");
      const { error } = await db.from("app_accounts").update({
        passcode: null, passcode_hash: await sha256Hex(pass), must_change: false, pwd_changed_at: new Date().toISOString(),
      }).eq("id", me.id);
      if (error) throw new Error(error.message);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // All remaining ops require admin.
    const who = await requireAdmin(req);

    if (op === "list") {
      const { data, error } = await db
        .from("app_accounts")
        .select("id,name,is_admin,tab_permissions,active,must_change,created_at,updated_at")
        .order("created_at", { ascending: true });
      if (error) throw new Error(error.message);
      return new Response(JSON.stringify({ accounts: data ?? [] }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (op === "create") {
      const a = body.account;
      const name = a?.name?.trim() ?? "";
      const pass = a?.passcode?.trim() ?? "";
      if (!name || !pass) throw new Error("名称与密码必填");
      const { data, error } = await db
        .from("app_accounts")
        .insert({
          name,
          passcode: null,
          passcode_hash: await sha256Hex(pass),
          must_change: true,
          is_admin: !!a?.is_admin,
          tab_permissions: a?.tab_permissions ?? [],
          active: a?.active ?? true,
        })
        .select("id,name,is_admin,tab_permissions,active")
        .single();
      if (error) throw dbErr(error.message);
      return new Response(JSON.stringify({ account: data }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (op === "update") {
      const a = body.account;
      if (!a?.id) throw new Error("缺少 id");
      const name = a.name?.trim() ?? "";
      if (!name) throw new Error("名称必填");
      const patch: Record<string, unknown> = {
        name,
        is_admin: !!a.is_admin,
        tab_permissions: a.tab_permissions ?? [],
        active: a.active ?? true,
      };
      if (a.passcode && a.passcode.trim()) {
        const pass = a.passcode.trim();
        patch.passcode = null;
        patch.passcode_hash = await sha256Hex(pass);
        patch.pwd_changed_at = new Date().toISOString();
        patch.must_change = a.id !== who.id; // 管理员代改 = 新的初始密码；改自己的不用再改
      }
      const { data, error } = await db
        .from("app_accounts")
        .update(patch)
        .eq("id", a.id)
        .select("id,name,is_admin,tab_permissions,active")
        .single();
      if (error) throw dbErr(error.message);
      return new Response(JSON.stringify({ account: data }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (op === "delete") {
      const id = body.id ?? body.account?.id;
      if (!id) throw new Error("缺少 id");
      const { error } = await db.from("app_accounts").delete().eq("id", id);
      if (error) throw new Error(error.message);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    throw new Error(`未知 op: ${op}`);
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    console.error("app-accounts", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

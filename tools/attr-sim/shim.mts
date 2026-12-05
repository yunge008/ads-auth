// 只读 PostgREST 仿真：把 supabase-js 查询链翻成 SQL，走 ai_db_query（只读）
import fs from "node:fs";
const src = fs.readFileSync(new URL("../../.env", import.meta.url), "utf8");
const KEY = (src.match(/(sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]{100,})/) ?? [])[1];
const ENDPOINT = "https://ifwyjsdvptbfuqhonnzd.supabase.co/rest/v1/rpc/ai_db_query";
export let QUERIES = 0;
export async function sql(q: string): Promise<any[]> {
  for (let i = 0; ; i++) {
    QUERIES++;
    const r = await fetch(ENDPOINT, { method: "POST", headers: { apikey: KEY!, "Content-Type": "application/json", "x-ai-db-key": "dummy" }, body: JSON.stringify({ q, max_rows: 2000 }) });
    const j: any = await r.json();
    if (Array.isArray(j)) return j;
    if (i >= 3) throw new Error(JSON.stringify(j) + " :: " + q.slice(0, 300));
    await new Promise((s) => setTimeout(s, 2000));
  }
}
const lit = (v: any) => v === null ? "null" : typeof v === "number" || typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
const col = (c: string) => c.split("->").map((p, i) => i === 0 ? `"${p.trim()}"` : `'${p.trim()}'`).join("->");
export const hooks: { rewrite?: (table: string, where: string[]) => string[]; local?: (table: string, where: string[]) => any[] | undefined } = {};
class Q {
  cols = "*"; where: string[] = []; ord: string[] = []; off = 0; lim: number | null = null; one = false;
  table: string;
  constructor(t: string) { this.table = t; }
  select(c: string) {
    this.cols = c.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
      let alias: string | null = null, expr = s;
      const m = s.match(/^([a-zA-Z_][\w]*):(?!:)(.+)$/); if (m) { alias = m[1]; expr = m[2]; }
      const cast = expr.match(/^(.+)::(\w+)$/);
      if (cast) return `${col(cast[1])}::${cast[2]} as "${alias ?? cast[1]}"`;
      return alias ? `${col(expr)} as "${alias}"` : col(expr);
    }).join(", ");
    return this;
  }
  eq(c: string, v: any) { this.where.push(`${col(c)} = ${lit(v)}`); return this; }
  neq(c: string, v: any) { this.where.push(`${col(c)} <> ${lit(v)}`); return this; }
  gte(c: string, v: any) { this.where.push(`${col(c)} >= ${lit(v)}`); return this; }
  lte(c: string, v: any) { this.where.push(`${col(c)} <= ${lit(v)}`); return this; }
  in(c: string, vs: any[]) { this.where.push(vs.length ? `${col(c)}::text in (${vs.map((v) => lit(String(v))).join(",")})` : "false"); return this; }
  ilike(c: string, p: string) { this.where.push(`${col(c)} ilike ${lit(p)}`); return this; }
  not(c: string, op: string, v: any) { if (op === "is" && v === null) this.where.push(`${col(c)} is not null`); else throw new Error("not " + op); return this; }
  order(c: string, o?: { ascending?: boolean }) { this.ord.push(`${col(c)} ${o?.ascending === false ? "desc" : "asc"}`); return this; }
  range(f: number, t: number) { this.off = f; this.lim = t - f + 1; return this; }
  limit(n: number) { this.lim = n; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  async run() {
    const where = hooks.rewrite ? hooks.rewrite(this.table, this.where) : this.where;
    const q = `select ${this.cols} from "${this.table}"${where.length ? " where " + where.join(" and ") : ""}${this.ord.length ? " order by " + this.ord.join(", ") : ""}${this.lim != null ? ` limit ${this.lim}` : ""}${this.off ? ` offset ${this.off}` : ""}`;
    const loc = hooks.local?.(this.table, where);
    if (loc) { const rows = this.lim != null ? loc.slice(this.off, this.off + this.lim) : loc; return { data: this.one ? rows[0] ?? null : rows, error: null }; }
    try {
      // 大页拆成 2000 行以内
      let rows: any[] = [];
      if (this.lim == null || this.lim > 2000) {
        for (let o = this.off; ; o += 2000) {
          const qq = `select ${this.cols} from "${this.table}"${where.length ? " where " + where.join(" and ") : ""} order by ${this.ord.length ? this.ord.join(", ") + ", " : ""}1 limit ${this.lim == null ? 2000 : Math.min(2000, this.off + this.lim - o)} offset ${o}`;
          const part = await sql(qq); rows.push(...part);
          if (part.length < 2000 || (this.lim != null && o + 2000 >= this.off + this.lim)) break;
        }
      } else rows = await sql(q);
      return { data: this.one ? rows[0] ?? null : rows, error: null };
    } catch (e) { return { data: null, error: { message: (e as Error).message } }; }
  }
  then(res: any, rej: any) { return this.run().then(res, rej); }
}
export const db: any = { from: (t: string) => new Q(t), rpc: () => { throw new Error("rpc not supported"); } };

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { invokeFn, setPasscode } from "@/lib/api";

/** 改自己的密码（1230.854）：首次登录强制页、左下角「修改密码」共用 */
export function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const bad = a && a.trim().length < 8 ? "至少 8 位" : b && a !== b ? "两次输入不一致" : "";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (bad || !a || !b) return;
    setBusy(true);
    try {
      await invokeFn("app-accounts", { op: "change_password", new_pass: a.trim() }, { timeout: 20_000 });
      setPasscode(a.trim());
      toast.success("密码已修改");
      onDone();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <Input type="password" autoComplete="new-password" autoFocus aria-label="新密码" placeholder="新密码（至少 8 位）" value={a} onChange={(e) => setA(e.target.value)} />
      <Input type="password" autoComplete="new-password" aria-label="再输一次新密码" placeholder="再输一次" value={b} onChange={(e) => setB(e.target.value)} />
      <p role="alert" className="min-h-4 text-xs text-destructive">{bad}</p>
      <Button type="submit" className="w-full" disabled={busy || !!bad || !a || !b}>{busy ? "保存中…" : "保存"}</Button>
    </form>
  );
}

// 查 Windows 计划任务「评价自动采集-补跑」还有几分钟运行；没建 / 已停用 / 查不到（含非 Windows）返回 null，调用方就不等补跑。
import { execFile } from "node:child_process";

const PS = "$ErrorActionPreference='Stop'; $n='评价自动采集-补跑'; if ((Get-ScheduledTask -TaskName $n).State -eq 'Disabled') { exit 1 }; [int]((Get-ScheduledTaskInfo -TaskName $n).NextRunTime - (Get-Date)).TotalMinutes";

export const retryDueMinutes = () => new Promise((resolve) => {
  // -EncodedCommand（UTF-16LE base64）：中文任务名不受命令行代码页影响
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(PS, "utf16le").toString("base64")], { timeout: 20_000, windowsHide: true },
    (err, out) => { const m = String(out ?? "").trim(); resolve(!err && /^\d+$/.test(m) ? Number(m) : null); });
});

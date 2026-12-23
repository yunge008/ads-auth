import { sgToday, shiftDay } from "@/lib/date-range";
import { scheduleError, SLOTS, slotIso } from "@/lib/video-post";
import { SEL } from "./shared";

/** 新加坡日期 + 固定时段；已过的时段不能选 */
export function SlotPicker({ date, slot, onChange, disabled }: { date: string; slot: string; onChange: (date: string, slot: string) => void; disabled?: boolean }) {
  const open = (d: string) => SLOTS.filter((s) => !scheduleError(slotIso(d, s)));
  const pickDay = (d: string) => { if (!d) return; const o = open(d); onChange(d, o.includes(slot) ? slot : o[0] ?? slot); };
  return (
    <div className="flex items-center gap-2">
      <input type="date" aria-label="发布日期（新加坡）" className={SEL} disabled={disabled} min={sgToday()} max={shiftDay(sgToday(), 59)} value={date} onChange={(e) => pickDay(e.target.value)} />
      <select aria-label="发布时间（新加坡）" className={`${SEL} tabular-nums`} disabled={disabled} value={slot} onChange={(e) => onChange(date, e.target.value)}>
        {SLOTS.map((s) => <option key={s} value={s} disabled={!!scheduleError(slotIso(date, s))}>{s}</option>)}
      </select>
      <span className="text-sm text-muted-foreground">新加坡</span>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { AlarmClock, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  combineLocalDateTimeToIso,
  getReminderTitle,
  isSameLocalDay,
  toLocalDateInputValue,
} from "@/lib/reminders";
import { cn } from "@/lib/utils";
import type { Todo } from "../../types";
import { DateTimeSegmentInput, type DateTimeParts } from "./DateTimeSegmentInput";

interface ReminderDialogProps {
  todo: Todo | null;
  onOpenChange: (open: boolean) => void;
  onSave: (todoId: string, remindAt: string | null) => Promise<void> | void;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function buildCalendarDays(year: number, month: number): Array<{ date: Date; inMonth: boolean }> {
  const firstDay = new Date(year, month, 1);
  const offset = (firstDay.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    return { date, inMonth: date.getMonth() === month };
  });
}

function dateToParts(date: Date): DateTimeParts {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

export function ReminderDialog({ todo, onOpenChange, onSave }: ReminderDialogProps) {
  const [parts, setParts] = useState<DateTimeParts>(() => dateToParts(new Date()));
  const [viewYear, setViewYear] = useState<number>(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(() => new Date().getMonth());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!todo) {
      return;
    }
    const raw = todo.remindAt
      ? new Date(todo.remindAt)
      : new Date(Date.now() + 15 * 60 * 1000);
    const base = Number.isNaN(raw.getTime())
      ? new Date(Date.now() + 15 * 60 * 1000)
      : raw;
    applyDateTime(base);
    setError(null);
  }, [todo]);

  function applyDateTime(target: Date) {
    setParts(dateToParts(target));
    setViewYear(target.getFullYear());
    setViewMonth(target.getMonth());
  }

  function handlePartsChange(next: DateTimeParts) {
    setParts(next);
    setViewYear(next.year);
    setViewMonth(next.month - 1);
    setError(null);
  }

  function applyPreset(kind: "15m" | "30m" | "1h" | "today18" | "tomorrow0930") {
    const now = new Date();
    let target = new Date(now);
    if (kind === "15m") {
      target = new Date(now.getTime() + 15 * 60 * 1000);
    } else if (kind === "30m") {
      target = new Date(now.getTime() + 30 * 60 * 1000);
    } else if (kind === "1h") {
      target = new Date(now.getTime() + 60 * 60 * 1000);
    } else if (kind === "today18") {
      target.setHours(18, 0, 0, 0);
    } else if (kind === "tomorrow0930") {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 30, 0, 0);
    }
    applyDateTime(target);
    setError(null);
  }

  function shiftMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  const selectedDate = useMemo(
    () => new Date(parts.year, parts.month - 1, parts.day),
    [parts.year, parts.month, parts.day],
  );
  const calendarDays = useMemo(
    () => buildCalendarDays(viewYear, viewMonth),
    [viewYear, viewMonth],
  );
  const today = new Date();

  async function handleSave() {
    if (!todo) {
      return;
    }
    const iso = combineLocalDateTimeToIso(
      toLocalDateInputValue(selectedDate),
      `${pad2(parts.hour)}:${pad2(parts.minute)}`,
    );
    if (!iso) {
      setError("请选择有效的日期和时间");
      return;
    }
    setSaving(true);
    try {
      await onSave(todo.id, iso);
      onOpenChange(false);
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    if (!todo) {
      return;
    }
    setSaving(true);
    try {
      await onSave(todo.id, null);
      onOpenChange(false);
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={Boolean(todo)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[340px] gap-3 border-easydo-border bg-easydo-surface p-4 text-easydo-cream">
        <DialogHeader className="gap-1">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <AlarmClock className="size-4 text-easydo-gold" />
            {todo?.remindAt ? "修改提醒" : "设置提醒"}
          </DialogTitle>
          {todo ? (
            <p className="truncate text-xs text-easydo-textMuted">
              {getReminderTitle(todo.detail)}
            </p>
          ) : null}
        </DialogHeader>

        {todo ? (
          <div className="space-y-3">
            {/* 分段键盘输入（24小时制，智能自动跳格 + Tab/方向键切换） */}
            <DateTimeSegmentInput
              value={parts}
              onChange={handlePartsChange}
              onSubmit={() => void handleSave()}
            />

            {/* 快捷时间 */}
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["15m", "15分钟后"],
                  ["30m", "30分钟后"],
                  ["1h", "1小时后"],
                  ["today18", "今天 18:00"],
                  ["tomorrow0930", "明天 09:30"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyPreset(key)}
                  className="rounded-md border border-easydo-border bg-easydo-bgSoft px-2 py-1 text-xs text-easydo-textSecondary transition hover:border-easydo-gold hover:text-easydo-cream"
                >
                  {label}
                </button>
              ))}
            </div>

            {/* shadcn 风格月历 */}
            <div className="rounded-lg border border-easydo-border bg-easydo-bgSoft/60 p-2.5">
              <div className="mb-2 flex items-center justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="上个月"
                  className="size-7 text-easydo-textMuted hover:bg-easydo-surfaceHover hover:text-easydo-cream"
                  onClick={() => shiftMonth(-1)}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <span className="text-xs font-medium tabular-nums text-easydo-cream">
                  {viewYear}年{viewMonth + 1}月
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="下个月"
                  className="size-7 text-easydo-textMuted hover:bg-easydo-surfaceHover hover:text-easydo-cream"
                  onClick={() => shiftMonth(1)}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>

              <div className="mb-1 grid grid-cols-7 text-center text-[11px] text-easydo-textMuted">
                {WEEKDAYS.map((day) => (
                  <span key={day} className="py-0.5">
                    {day}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-0.5">
                {calendarDays.map(({ date, inMonth }) => {
                  const selected = isSameLocalDay(date, selectedDate);
                  const isToday = isSameLocalDay(date, today);
                  return (
                    <button
                      key={toLocalDateInputValue(date)}
                      type="button"
                      onClick={() => {
                        handlePartsChange({
                          ...parts,
                          year: date.getFullYear(),
                          month: date.getMonth() + 1,
                          day: date.getDate(),
                        });
                      }}
                      className={cn(
                        "grid h-7 w-full place-items-center rounded-md text-xs tabular-nums transition-colors",
                        selected
                          ? "bg-easydo-gold font-semibold text-easydo-onAccent"
                          : isToday
                            ? "border border-easydo-gold/60 text-easydo-cream hover:bg-easydo-surfaceHover"
                            : inMonth
                              ? "text-easydo-cream hover:bg-easydo-surfaceHover"
                              : "text-easydo-textMuted/45 hover:bg-easydo-surfaceHover/60",
                      )}
                    >
                      {date.getDate()}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 24 小时制下拉辅助选择 */}
            <div className="flex items-center justify-end gap-1.5">
              <Select
                value={pad2(parts.hour)}
                onValueChange={(next) => handlePartsChange({ ...parts, hour: Number(next) })}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="小时"
                  className="w-[68px] border-easydo-border bg-easydo-bgSoft tabular-nums text-easydo-cream"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-56 min-w-[68px]">
                  {HOURS.map((value) => (
                    <SelectItem key={value} value={value} className="tabular-nums">
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="text-xs font-semibold text-easydo-textMuted">:</span>
              <Select
                value={pad2(parts.minute)}
                onValueChange={(next) => handlePartsChange({ ...parts, minute: Number(next) })}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="分钟"
                  className="w-[68px] border-easydo-border bg-easydo-bgSoft tabular-nums text-easydo-cream"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-56 min-w-[68px]">
                  {MINUTES.map((value) => (
                    <SelectItem key={value} value={value} className="tabular-nums">
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="flex-row items-center justify-between pt-1 sm:justify-between">
          {todo?.remindAt ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              className="text-easydo-danger hover:bg-easydo-surfaceHover hover:text-easydo-danger"
              onClick={() => void handleClear()}
            >
              清除提醒
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

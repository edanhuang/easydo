import { AlarmClock } from "lucide-react";
import { formatReminderTime, isReminderOverdue } from "@/lib/reminders";
import { cn } from "@/lib/utils";
import type { Todo } from "../../types";

interface ReminderBadgeProps {
  todo: Pick<Todo, "status" | "remindAt">;
  now: Date;
  className?: string;
}

export function ReminderBadge({ todo, now, className }: ReminderBadgeProps) {
  if (!todo.remindAt) {
    return null;
  }
  const label = formatReminderTime(todo.remindAt, now);
  if (!label) {
    return null;
  }
  const overdue = isReminderOverdue(todo, now);

  return (
    <span
      data-reminder-badge
      data-overdue={overdue || undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-[11px] leading-[18px] tabular-nums",
        overdue ? "font-medium text-easydo-danger" : "text-easydo-textMuted",
        className,
      )}
    >
      {overdue ? <AlarmClock data-reminder-overdue-icon className="size-3 shrink-0" strokeWidth={2.2} /> : null}
      <span>{label}</span>
    </span>
  );
}

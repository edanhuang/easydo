import type { Todo } from "../types";

export const REMINDER_LEAD_MS = 15 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function isSameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/**
 * 看板提醒时间格式：
 * - 今日：HH:mm
 * - 非今日：MM-dd HH:mm
 */
export function formatReminderTime(remindAt: string, now = new Date()): string {
  const target = new Date(remindAt);
  if (Number.isNaN(target.getTime())) {
    return "";
  }
  const time = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  if (isSameLocalDay(target, now)) {
    return time;
  }
  return `${pad2(target.getMonth() + 1)}-${pad2(target.getDate())} ${time}`;
}

export function isReminderOverdue(
  todo: Pick<Todo, "status" | "remindAt">,
  now = new Date(),
): boolean {
  if (todo.status !== "active" || !todo.remindAt) {
    return false;
  }
  const target = new Date(todo.remindAt).getTime();
  return !Number.isNaN(target) && target <= now.getTime();
}

/** 多行 Todo 提醒标题仅展示第一行非空内容 */
export function getReminderTitle(detail: string): string {
  const firstNonEmpty = detail
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstNonEmpty ?? detail.trim();
}

export function getReminderStage(
  remindAt: string,
  now = new Date(),
): "future" | "upcoming" | "due" {
  const diff = new Date(remindAt).getTime() - now.getTime();
  if (Number.isNaN(diff) || diff > REMINDER_LEAD_MS) {
    return "future";
  }
  return diff <= 0 ? "due" : "upcoming";
}

export function formatReminderCountdown(
  remindAt: string,
  now = new Date(),
): { label: string; isDue: boolean } {
  const diff = new Date(remindAt).getTime() - now.getTime();
  if (diff > 0) {
    const minutes = Math.max(1, Math.ceil(diff / 60000));
    return { label: `${minutes}分钟后`, isDue: false };
  }
  const overdueMinutes = Math.floor(-diff / 60000);
  if (overdueMinutes <= 0) {
    return { label: "现在", isDue: true };
  }
  return { label: `已超时 ${overdueMinutes} 分钟`, isDue: true };
}

export function toLocalDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function toLocalTimeInputValue(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function combineLocalDateTimeToIso(dateStr: string, timeStr: string): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    return null;
  }
  const date = new Date(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    0,
    0,
  );
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

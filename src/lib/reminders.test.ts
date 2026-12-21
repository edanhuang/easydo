import { describe, expect, it } from "vitest";
import {
  formatReminderCountdown,
  formatReminderTime,
  getReminderStage,
  getReminderTitle,
  isReminderOverdue,
} from "./reminders";

describe("reminders helpers", () => {
  const now = new Date(2026, 11, 21, 17, 45, 0); // 2026-12-21 17:45 local

  it("formats today reminders as HH:mm and other days as MM-dd HH:mm", () => {
    const todayRemind = new Date(2026, 11, 21, 18, 5, 0).toISOString();
    const tomorrowRemind = new Date(2026, 11, 22, 9, 30, 0).toISOString();

    expect(formatReminderTime(todayRemind, now)).toBe("18:05");
    expect(formatReminderTime(tomorrowRemind, now)).toBe("12-22 09:30");
  });

  it("detects overdue only for active todos past remindAt", () => {
    const past = new Date(2026, 11, 21, 17, 30, 0).toISOString();
    const future = new Date(2026, 11, 21, 18, 0, 0).toISOString();

    expect(isReminderOverdue({ status: "active", remindAt: past }, now)).toBe(true);
    expect(isReminderOverdue({ status: "done", remindAt: past }, now)).toBe(false);
    expect(isReminderOverdue({ status: "active", remindAt: future }, now)).toBe(false);
    expect(isReminderOverdue({ status: "active", remindAt: null }, now)).toBe(false);
  });

  it("extracts only the first non-empty line for multiline todo reminder titles", () => {
    expect(getReminderTitle("第一行标题\n第二行详细说明\n- [ ] 子任务")).toBe("第一行标题");
    expect(getReminderTitle("\n  实际标题  \n正文")).toBe("实际标题");
  });

  it("computes stages and dynamic countdown labels", () => {
    const in20m = new Date(2026, 11, 21, 18, 5, 0).toISOString();
    const in15m = new Date(2026, 11, 21, 18, 0, 0).toISOString();
    const dueNow = new Date(2026, 11, 21, 17, 45, 0).toISOString();
    const overdue8m = new Date(2026, 11, 21, 17, 37, 0).toISOString();

    expect(getReminderStage(in20m, now)).toBe("future");
    expect(getReminderStage(in15m, now)).toBe("upcoming");
    expect(getReminderStage(dueNow, now)).toBe("due");

    expect(formatReminderCountdown(in15m, now)).toEqual({ label: "15分钟后", isDue: false });
    expect(formatReminderCountdown(dueNow, now)).toEqual({ label: "现在", isDue: true });
    expect(formatReminderCountdown(overdue8m, now)).toEqual({ label: "已超时 8 分钟", isDue: true });
  });
});

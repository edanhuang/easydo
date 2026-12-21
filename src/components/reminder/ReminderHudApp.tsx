import { useEffect, useRef, useState } from "react";
import { AlarmClock, BellOff, Check, EyeOff } from "lucide-react";
import {
  completeTodo,
  disableReminderHud,
  dismissTodoReminder,
  getAppearanceSettings,
  hideReminderHudTemporarily,
  hideReminderPanelWindow,
  listActiveReminders,
  onReminderPanelMode,
  onRemindersChanged,
  resizeReminderHud,
  setReminderPanelMode,
} from "@/lib/api";
import {
  formatReminderCountdown,
  formatReminderTime,
  getReminderTitle,
} from "@/lib/reminders";
import { applyResolvedTheme, defaultAppearanceSettings, resolveThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { AppearanceSettings, Todo } from "../../types";

const EXIT_ANIMATION_MS = 170;

export function ReminderHudApp() {
  const [reminders, setReminders] = useState<Todo[]>([]);
  const [mode, setMode] = useState<"expanded" | "collapsed" | "menu">("expanded");
  const [visible, setVisible] = useState(true);
  const [renderedMode, setRenderedMode] = useState<"expanded" | "menu">("expanded");
  const [now, setNow] = useState(() => new Date());
  const [appearance, setAppearance] = useState<AppearanceSettings>(defaultAppearanceSettings);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    getAppearanceSettings()
      .then(setAppearance)
      .catch(() => setAppearance(defaultAppearanceSettings));
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches);
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    applyResolvedTheme(resolveThemeMode(appearance.mode, systemPrefersDark));
  }, [appearance.mode, systemPrefersDark]);

  useEffect(() => {
    let active = true;
    listActiveReminders()
      .then((items) => {
        if (active) {
          setReminders(items);
        }
      })
      .catch(() => undefined);

    let unlistenReminders: (() => void) | undefined;
    let unlistenMode: (() => void) | undefined;
    onRemindersChanged((items) => {
      if (active) {
        setReminders(items);
        setNow(new Date());
      }
    })
      .then((fn) => {
        if (active) unlistenReminders = fn;
        else fn();
      })
      .catch(() => undefined);

    onReminderPanelMode((nextMode) => {
      if (!active) return;
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setMode(nextMode);
      if (nextMode === "collapsed") {
        setVisible(false);
        hideTimerRef.current = window.setTimeout(() => {
          hideTimerRef.current = null;
          void hideReminderPanelWindow().catch(() => undefined);
        }, EXIT_ANIMATION_MS);
      } else {
        setRenderedMode(nextMode);
        setVisible(false);
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (active) setVisible(true);
          });
        });
      }
    })
      .then((fn) => {
        if (active) unlistenMode = fn;
        else fn();
      })
      .catch(() => undefined);

    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => {
      active = false;
      unlistenReminders?.();
      unlistenMode?.();
      window.clearInterval(timer);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (mode !== "menu") {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        void setReminderPanelMode("collapsed").catch(() => undefined);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mode]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || mode === "collapsed") {
      return;
    }
    const syncHeight = () => {
      const measured = Math.ceil(node.scrollHeight);
      if (measured > 0) {
        void resizeReminderHud(measured).catch(() => undefined);
      }
    };
    syncHeight();
    const raf = window.requestAnimationFrame(syncHeight);
    if (typeof ResizeObserver === "undefined") {
      return () => window.cancelAnimationFrame(raf);
    }
    const observer = new ResizeObserver(syncHeight);
    observer.observe(node);
    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [reminders, renderedMode, mode]);

  async function handleComplete(id: string) {
    setReminders((items) => items.filter((item) => item.id !== id));
    await completeTodo(id).catch(() => undefined);
  }

  async function handleDismiss(todo: Todo) {
    if (!todo.remindAt) {
      return;
    }
    const { isDue } = formatReminderCountdown(todo.remindAt, now);
    setReminders((items) => items.filter((item) => item.id !== todo.id));
    await dismissTodoReminder(todo.id, isDue ? "due" : "upcoming").catch(() => undefined);
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        "no-scrollbar flex max-h-[480px] w-full origin-top-right flex-col items-end gap-2 overflow-y-auto bg-transparent p-0 antialiased select-none transition-[opacity,transform] duration-[170ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        visible
          ? "translate-y-0 scale-100 opacity-100"
          : "pointer-events-none -translate-y-2 scale-[0.96] opacity-0",
      )}
    >
      {renderedMode === "menu" ? (
        <div
          data-pet-menu
          role="menu"
          className="w-32 rounded-lg border border-easydo-border bg-easydo-surface p-1 text-xs text-easydo-cream"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void hideReminderHudTemporarily().catch(() => undefined)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition-all duration-100 hover:bg-easydo-surfaceActive hover:text-easydo-cream active:scale-[0.97] active:bg-easydo-goldSoft"
          >
            <EyeOff className="size-3.5 text-easydo-textMuted" />
            <span>取消悬浮</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void disableReminderHud().catch(() => undefined)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-easydo-danger transition-all duration-100 hover:bg-[hsl(var(--easydo-danger)/0.14)] active:scale-[0.97] active:bg-[hsl(var(--easydo-danger)/0.22)]"
          >
            <BellOff className="size-3.5" />
            <span>不再提醒</span>
          </button>
        </div>
      ) : (
        <div className="flex w-full flex-col gap-2">
          {reminders.map((todo) => {
            if (!todo.remindAt) {
              return null;
            }
            const { label: countdownLabel, isDue } = formatReminderCountdown(todo.remindAt, now);
            const timeLabel = formatReminderTime(todo.remindAt, now);
            const title = getReminderTitle(todo.detail);

            return (
              <section
                key={todo.id}
                data-reminder-hud-card={todo.id}
                className={cn(
                  "flex flex-col rounded-xl border bg-easydo-surface p-3 text-easydo-cream shadow-none",
                  isDue
                    ? "border-[hsl(var(--easydo-danger)/0.45)]"
                    : "border-[hsl(var(--easydo-gold)/0.45)]",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        isDue ? "bg-easydo-danger" : "bg-easydo-gold",
                      )}
                    />
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                        isDue
                          ? "bg-[hsl(var(--easydo-danger)/0.14)] text-easydo-danger"
                          : "bg-[hsl(var(--easydo-gold)/0.18)] text-easydo-warning",
                      )}
                    >
                      {isDue ? <AlarmClock className="size-3 shrink-0" strokeWidth={2.2} /> : null}
                      <span>{countdownLabel}</span>
                    </span>
                    <span className="text-[11px] tabular-nums text-easydo-textMuted">
                      {timeLabel}
                    </span>
                  </div>
                </div>

                <p
                  className="mt-2 line-clamp-2 break-words text-[13px] font-medium leading-snug text-easydo-cream"
                  title={title}
                >
                  {title}
                </p>

                <div className="mt-2.5 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDismiss(todo)}
                    className="cursor-pointer rounded-md border border-easydo-border bg-easydo-bgSoft px-2.5 py-1 text-[11px] font-medium text-easydo-textSecondary transition-all duration-100 hover:border-easydo-textMuted hover:bg-easydo-surfaceActive hover:text-easydo-cream active:scale-95"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleComplete(todo.id)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-easydo-gold px-2.5 py-1 text-[11px] font-semibold text-easydo-onAccent transition-all duration-100 hover:brightness-105 active:scale-95 active:brightness-95"
                  >
                    <Check className="size-3" strokeWidth={2.8} />
                    完成
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { StewardPebble } from "@/components/steward/StewardPet";
import {
  getAppearanceSettings,
  listActiveReminders,
  moveReminderHud,
  onReminderPanelMode,
  onRemindersChanged,
  setReminderPanelMode,
} from "@/lib/api";
import { formatReminderCountdown } from "@/lib/reminders";
import { applyResolvedTheme, defaultAppearanceSettings, resolveThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { AppearanceSettings, Todo } from "../../types";

const DRAG_THRESHOLD = 4;

/**
 * 独立的小石头悬浮窗（固定 52×44，永不改变尺寸，彻底杜绝收起/展开时 WKWebView 重排闪烁）。
 * 点击：展开 / 收起下方待办面板；拖拽：同步移动小石头和下方待办面板；右键：展开菜单。
 */
export function ReminderPetApp() {
  const [reminders, setReminders] = useState<Todo[]>([]);
  const [panelMode, setPanelMode] = useState<"expanded" | "collapsed" | "menu">("expanded");
  const [now, setNow] = useState(() => new Date());
  const [appearance, setAppearance] = useState<AppearanceSettings>(defaultAppearanceSettings);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const dragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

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

    onReminderPanelMode((mode) => {
      if (active) {
        setPanelMode(mode);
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
    };
  }, []);

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      lastX: event.screenX,
      lastY: event.screenY,
      moved: false,
    };
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.screenX - drag.lastX;
    const dy = event.screenY - drag.lastY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) {
      return;
    }
    drag.moved = true;
    drag.lastX = event.screenX;
    drag.lastY = event.screenY;
    if (dx !== 0 || dy !== 0) {
      void moveReminderHud(dx, dy).catch(() => undefined);
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) {
      const next = panelMode === "expanded" ? "collapsed" : "expanded";
      setPanelMode(next);
      void setReminderPanelMode(next).catch(() => undefined);
    }
  }

  function handlePointerCancel(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null;
    }
  }

  const hasOverdue = reminders.some(
    (todo) => todo.remindAt && formatReminderCountdown(todo.remindAt, now).isDue,
  );

  return (
    <div className="flex h-full w-full items-center justify-end bg-transparent pr-0.5 pt-0.5 antialiased select-none">
      <button
        type="button"
        data-pet-trigger
        aria-label="小石头提醒"
        aria-expanded={panelMode === "expanded"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={(event) => {
          event.preventDefault();
          const next = panelMode === "menu" ? "collapsed" : "menu";
          setPanelMode(next);
          void setReminderPanelMode(next).catch(() => undefined);
        }}
        className="group relative flex h-9 w-11 cursor-grab items-center justify-center rounded-lg outline-none transition-transform duration-150 ease-out active:scale-95 active:cursor-grabbing"
      >
        <StewardPebble
          mood="idle"
          looking={panelMode === "expanded"}
          className="block h-[26px] w-[36px]"
        />
        {reminders.length > 0 ? (
          <span
            className={cn(
              "absolute right-0 top-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums",
              hasOverdue
                ? "bg-easydo-danger text-white"
                : "bg-easydo-gold text-easydo-onAccent",
            )}
          >
            {reminders.length}
          </span>
        ) : null}
      </button>
    </div>
  );
}

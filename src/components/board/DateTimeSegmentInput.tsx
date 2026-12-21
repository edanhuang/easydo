import { useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export type SegmentKey = "year" | "month" | "day" | "hour" | "minute";

const SEGMENTS: SegmentKey[] = ["year", "month", "day", "hour", "minute"];

export interface DateTimeParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
}

interface DateTimeSegmentInputProps {
  value: DateTimeParts;
  onChange: (next: DateTimeParts) => void;
  onSubmit?: () => void;
  className?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function clampDay(year: number, month: number, day: number): number {
  return Math.max(1, Math.min(day, daysInMonth(year, month)));
}

export function DateTimeSegmentInput({
  value,
  onChange,
  onSubmit,
  className,
}: DateTimeSegmentInputProps) {
  const [buffer, setBuffer] = useState<{ segment: SegmentKey; digits: string } | null>(null);
  const refs = useRef<Record<SegmentKey, HTMLSpanElement | null>>({
    year: null,
    month: null,
    day: null,
    hour: null,
    minute: null,
  });

  function focusSegment(segment: SegmentKey) {
    setBuffer(null);
    refs.current[segment]?.focus();
  }

  function focusNext(current: SegmentKey) {
    const index = SEGMENTS.indexOf(current);
    if (index >= 0 && index < SEGMENTS.length - 1) {
      focusSegment(SEGMENTS[index + 1]);
    } else {
      setBuffer(null);
    }
  }

  function focusPrev(current: SegmentKey) {
    const index = SEGMENTS.indexOf(current);
    if (index > 0) {
      focusSegment(SEGMENTS[index - 1]);
    }
  }

  function stepSegment(segment: SegmentKey, delta: 1 | -1) {
    setBuffer(null);
    if (segment === "year") {
      const year = Math.max(2000, Math.min(2099, value.year + delta));
      onChange({ ...value, year, day: clampDay(year, value.month, value.day) });
      return;
    }
    if (segment === "month") {
      const month = ((value.month - 1 + delta + 12) % 12) + 1;
      onChange({ ...value, month, day: clampDay(value.year, month, value.day) });
      return;
    }
    if (segment === "day") {
      const max = daysInMonth(value.year, value.month);
      const day = ((value.day - 1 + delta + max) % max) + 1;
      onChange({ ...value, day });
      return;
    }
    if (segment === "hour") {
      const hour = (value.hour + delta + 24) % 24;
      onChange({ ...value, hour });
      return;
    }
    const minute = (value.minute + delta + 60) % 60;
    onChange({ ...value, minute });
  }

  function handleDigit(segment: SegmentKey, digitChar: string) {
    const digit = Number(digitChar);
    const prevDigits = buffer?.segment === segment ? buffer.digits : "";

    if (segment === "year") {
      const nextDigits = (prevDigits + digitChar).slice(0, 4);
      if (nextDigits.length < 4) {
        setBuffer({ segment, digits: nextDigits });
        return;
      }
      const year = Math.max(2000, Math.min(2099, Number(nextDigits)));
      onChange({ ...value, year, day: clampDay(year, value.month, value.day) });
      focusNext("year");
      return;
    }

    if (segment === "month") {
      if (prevDigits.length === 0) {
        if (digit >= 2) {
          onChange({ ...value, month: digit, day: clampDay(value.year, digit, value.day) });
          focusNext("month");
        } else {
          setBuffer({ segment, digits: digitChar });
          if (digit === 1) {
            onChange({ ...value, month: 1, day: clampDay(value.year, 1, value.day) });
          }
        }
        return;
      }
      const combined = Number(prevDigits + digitChar);
      if (combined >= 1 && combined <= 12) {
        onChange({ ...value, month: combined, day: clampDay(value.year, combined, value.day) });
        focusNext("month");
      } else if (digit >= 2) {
        onChange({ ...value, month: digit, day: clampDay(value.year, digit, value.day) });
        focusNext("month");
      } else if (digit === 1) {
        setBuffer({ segment, digits: "1" });
        onChange({ ...value, month: 1, day: clampDay(value.year, 1, value.day) });
      }
      return;
    }

    if (segment === "day") {
      const maxDay = daysInMonth(value.year, value.month);
      const maxTens = Math.floor(maxDay / 10);
      if (prevDigits.length === 0) {
        if (digit > maxTens) {
          onChange({ ...value, day: digit });
          focusNext("day");
        } else {
          setBuffer({ segment, digits: digitChar });
          if (digit >= 1) {
            onChange({ ...value, day: digit });
          }
        }
        return;
      }
      const combined = Number(prevDigits + digitChar);
      if (combined >= 1 && combined <= maxDay) {
        onChange({ ...value, day: combined });
        focusNext("day");
      } else if (digit > maxTens) {
        onChange({ ...value, day: digit });
        focusNext("day");
      } else if (digit >= 1) {
        setBuffer({ segment, digits: digitChar });
        onChange({ ...value, day: digit });
      }
      return;
    }

    if (segment === "hour") {
      if (prevDigits.length === 0) {
        if (digit >= 3) {
          onChange({ ...value, hour: digit });
          focusNext("hour");
        } else {
          setBuffer({ segment, digits: digitChar });
          onChange({ ...value, hour: digit });
        }
        return;
      }
      const combined = Number(prevDigits + digitChar);
      if (combined <= 23) {
        onChange({ ...value, hour: combined });
        focusNext("hour");
      } else {
        onChange({ ...value, hour: digit });
        if (digit >= 3) {
          focusNext("hour");
        } else {
          setBuffer({ segment, digits: digitChar });
        }
      }
      return;
    }

    // minute (00..59)
    if (prevDigits.length === 0) {
      if (digit >= 6) {
        onChange({ ...value, minute: digit });
        setBuffer(null);
      } else {
        setBuffer({ segment, digits: digitChar });
        onChange({ ...value, minute: digit });
      }
      return;
    }
    const combined = Number(prevDigits + digitChar);
    if (combined <= 59) {
      onChange({ ...value, minute: combined });
      setBuffer(null);
    } else {
      onChange({ ...value, minute: digit });
      setBuffer(digit >= 6 ? null : { segment, digits: digitChar });
    }
  }

  function handleKeyDown(segment: SegmentKey, event: KeyboardEvent<HTMLSpanElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      handleDigit(segment, event.key);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusNext(segment);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusPrev(segment);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      stepSegment(segment, 1);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      stepSegment(segment, -1);
      return;
    }
    if (event.key === "Backspace") {
      event.preventDefault();
      if (buffer?.segment === segment && buffer.digits.length > 0) {
        setBuffer(null);
      } else {
        focusPrev(segment);
      }
      return;
    }
    if (event.key === "Enter" && onSubmit) {
      event.preventDefault();
      onSubmit();
    }
  }

  function displaySegment(segment: SegmentKey): string {
    if (buffer?.segment === segment) {
      if (segment === "year") {
        return buffer.digits.padEnd(4, "_");
      }
      return buffer.digits.padStart(2, "0");
    }
    switch (segment) {
      case "year":
        return pad4(value.year);
      case "month":
        return pad2(value.month);
      case "day":
        return pad2(value.day);
      case "hour":
        return pad2(value.hour);
      case "minute":
        return pad2(value.minute);
    }
  }

  const segmentClass =
    "inline-flex cursor-text items-center justify-center rounded px-1 py-0.5 tabular-nums outline-none transition-colors hover:bg-easydo-surfaceHover focus:bg-easydo-gold focus:font-semibold focus:text-easydo-onAccent";

  return (
    <div
      role="group"
      aria-label="日期与时间"
      className={cn(
        "flex h-9 items-center justify-center gap-0.5 rounded-lg border border-easydo-border bg-easydo-bgSoft/80 px-2.5 text-sm text-easydo-cream focus-within:border-easydo-gold",
        className,
      )}
    >
      <span
        ref={(node) => {
          refs.current.year = node;
        }}
        role="spinbutton"
        aria-label="年"
        aria-valuenow={value.year}
        tabIndex={0}
        onFocus={() => setBuffer(null)}
        onBlur={() => setBuffer((curr) => (curr?.segment === "year" ? null : curr))}
        onKeyDown={(e) => handleKeyDown("year", e)}
        className={cn(segmentClass, "min-w-[44px]")}
      >
        {displaySegment("year")}
      </span>
      <span className="select-none text-easydo-textMuted">-</span>
      <span
        ref={(node) => {
          refs.current.month = node;
        }}
        role="spinbutton"
        aria-label="月"
        aria-valuenow={value.month}
        tabIndex={0}
        onFocus={() => setBuffer(null)}
        onBlur={() => setBuffer((curr) => (curr?.segment === "month" ? null : curr))}
        onKeyDown={(e) => handleKeyDown("month", e)}
        className={cn(segmentClass, "min-w-[26px]")}
      >
        {displaySegment("month")}
      </span>
      <span className="select-none text-easydo-textMuted">-</span>
      <span
        ref={(node) => {
          refs.current.day = node;
        }}
        role="spinbutton"
        aria-label="日"
        aria-valuenow={value.day}
        tabIndex={0}
        onFocus={() => setBuffer(null)}
        onBlur={() => setBuffer((curr) => (curr?.segment === "day" ? null : curr))}
        onKeyDown={(e) => handleKeyDown("day", e)}
        className={cn(segmentClass, "min-w-[26px]")}
      >
        {displaySegment("day")}
      </span>

      <span className="w-2.5 select-none" />

      <span
        ref={(node) => {
          refs.current.hour = node;
        }}
        role="spinbutton"
        aria-label="时"
        aria-valuenow={value.hour}
        tabIndex={0}
        onFocus={() => setBuffer(null)}
        onBlur={() => setBuffer((curr) => (curr?.segment === "hour" ? null : curr))}
        onKeyDown={(e) => handleKeyDown("hour", e)}
        className={cn(segmentClass, "min-w-[26px]")}
      >
        {displaySegment("hour")}
      </span>
      <span className="select-none text-easydo-textMuted">:</span>
      <span
        ref={(node) => {
          refs.current.minute = node;
        }}
        role="spinbutton"
        aria-label="分"
        aria-valuenow={value.minute}
        tabIndex={0}
        onFocus={() => setBuffer(null)}
        onBlur={() => setBuffer((curr) => (curr?.segment === "minute" ? null : curr))}
        onKeyDown={(e) => handleKeyDown("minute", e)}
        className={cn(segmentClass, "min-w-[26px]")}
      >
        {displaySegment("minute")}
      </span>
    </div>
  );
}

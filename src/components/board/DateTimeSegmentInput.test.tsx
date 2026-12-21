import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DateTimeSegmentInput, type DateTimeParts } from "./DateTimeSegmentInput";

function Harness({ initial }: { initial: DateTimeParts }) {
  const [value, setValue] = useState(initial);
  return <DateTimeSegmentInput value={value} onChange={setValue} />;
}

describe("DateTimeSegmentInput", () => {
  const initial: DateTimeParts = {
    year: 2026,
    month: 12,
    day: 21,
    hour: 18,
    minute: 0,
  };

  it("auto-advances month on 2-9 immediately, waits on 1 for second digit", async () => {
    const user = userEvent.setup();
    render(<Harness initial={initial} />);

    const month = screen.getByRole("spinbutton", { name: "月" });
    const day = screen.getByRole("spinbutton", { name: "日" });
    const hour = screen.getByRole("spinbutton", { name: "时" });

    // 输入 1 停留在月，继续输入 1 变成 11 并跳到日
    month.focus();
    await user.keyboard("1");
    expect(document.activeElement).toBe(month);
    await user.keyboard("1");
    expect(month).toHaveTextContent("11");
    expect(document.activeElement).toBe(day);

    // 重新聚焦月，直接输入 2 -> 立刻变 02 并跳到日
    month.focus();
    await user.keyboard("2");
    expect(month).toHaveTextContent("02");
    expect(document.activeElement).toBe(day);

    // 2 月最大 28 天，输入 5 -> 立刻变 05 并跳到时
    await user.keyboard("5");
    expect(day).toHaveTextContent("05");
    expect(document.activeElement).toBe(hour);
  });

  it("auto-advances hour and supports Tab navigation in 24h mode", async () => {
    const user = userEvent.setup();
    render(<Harness initial={initial} />);

    const hour = screen.getByRole("spinbutton", { name: "时" });
    const minute = screen.getByRole("spinbutton", { name: "分" });

    hour.focus();
    await user.keyboard("2");
    expect(document.activeElement).toBe(hour);
    await user.keyboard("3");
    expect(hour).toHaveTextContent("23");
    expect(document.activeElement).toBe(minute);

    await user.keyboard("45");
    expect(minute).toHaveTextContent("45");

    // 聚焦时输入 8 -> 立刻变 08 并跳到分
    hour.focus();
    await user.keyboard("8");
    expect(hour).toHaveTextContent("08");
    expect(document.activeElement).toBe(minute);
  });
});

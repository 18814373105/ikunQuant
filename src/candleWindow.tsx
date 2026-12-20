import { startTransition, useMemo, useState } from "react";
import { Area, AreaChart, Brush, ComposedChart } from "recharts";
import { ChartContainer } from "@/components/ui/chart";
import type { Bar } from "./types";

export function lastYear(bars: Bar[]) {
  const cutoff = new Date(bars.at(-1)!.date + "T00:00:00Z");
  const month = cutoff.getUTCMonth();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  if (cutoff.getUTCMonth() !== month) cutoff.setUTCDate(0);
  const since = cutoff.toISOString().slice(0, 10);
  return {
    startIndex: bars.findIndex((b) => b.date >= since),
    endIndex: bars.length - 1,
  };
}

type Range = { startIndex: number; endIndex: number };

export function useCandleWindow(bars: Bar[], initial: () => Range) {
  const [range, change] = useState(initial);
  const { startIndex, endIndex } = range;
  const count = endIndex - startIndex + 1;
  const visible = useMemo(
    () => bars.slice(startIndex, endIndex + 1),
    [bars, startIndex, endIndex],
  );
  function show(first: number, length: number) {
    const startIndex = Math.max(
      0,
      Math.min(bars.length - length, Math.round(first)),
    );
    change({ startIndex, endIndex: startIndex + length - 1 });
  }
  function zoom(factor: number, date?: string) {
    const width = Math.min(
      bars.length,
      Math.max(
        factor > 1 ? count + 1 : Math.min(8, count),
        Math.round(count * factor),
      ),
    );
    const index = visible.findIndex((b) => b.date === date);
    const focus = index < 0 ? 0.5 : (index + 0.5) / count;
    show(startIndex + focus * (count - width), width);
  }
  function focus(day: string) {
    const i = bars.findIndex((b) => b.date === day);
    if (i >= 0 && (i < startIndex || i > endIndex)) show(i - count / 2, count);
  }
  return {
    range,
    change,
    visible,
    zoom,
    focus,
    latest: () => show(bars.length - count, count),
    pan: (offset: number) => show(startIndex + offset, count),
  };
}

const config = { close: { label: "收盘价", color: "var(--primary)" } };
export function CandleOverview({
  bars,
  range,
  change,
}: {
  bars: Bar[];
  range: Range;
  change: (value: Range) => void;
}) {
  if (bars.length < 2) return null;
  return (
    <ChartContainer
      config={config}
      className="h-10 w-full shrink-0 aspect-auto"
    >
      <ComposedChart
        data={bars}
        accessibilityLayer={false}
        margin={{ top: 0, bottom: 0, left: 0, right: 0 }}
      >
        <Brush
          {...range}
          dataKey="date"
          ariaLabel="日线区间，拖动两端缩放，拖动中间平移"
          onChange={(next) => startTransition(() => change(next))}
          height={38}
          travellerWidth={9}
          fill="var(--muted)"
          stroke="var(--primary)"
        >
          <AreaChart>
            <Area
              dataKey="close"
              stroke="var(--color-close)"
              fill="var(--color-close)"
              fillOpacity={0.12}
              isAnimationActive={false}
              dot={false}
            />
          </AreaChart>
        </Brush>
      </ComposedChart>
    </ChartContainer>
  );
}

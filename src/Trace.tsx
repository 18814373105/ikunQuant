import { Line, LineChart, YAxis } from "recharts";
import { ChartContainer } from "@/components/ui/chart";

export function Trace({ values }: { values: number[] }) {
  if (!values.length) return <>—</>;
  const color =
    values.at(-1) === values[0]
      ? "var(--muted-foreground)"
      : values.at(-1)! > values[0]
        ? "var(--positive)"
        : "var(--negative)";
  return (
    <ChartContainer
      aria-hidden="true"
      className="ml-auto aspect-auto h-6 w-20 shrink-0"
      config={{ value: { color } }}
      fixedSize={{ width: 80, height: 24 }}
    >
      <LineChart
        accessibilityLayer={false}
        data={values.map((value) => ({ value }))}
        margin={{ top: 3, right: 3, bottom: 3, left: 3 }}
      >
        <YAxis hide domain={["dataMin", "dataMax"]} />
        <Line
          dataKey="value"
          stroke="var(--color-value)"
          strokeWidth={1.6}
          isAnimationActive={false}
          dot={
            values.length === 1 ? { r: 2, fill: "var(--color-value)" } : false
          }
          activeDot={false}
        />
      </LineChart>
    </ChartContainer>
  );
}

import { marketClass } from "./marketColors";

export function Trace({ values }: { values: number[] }) {
  if (!values.length) return <>—</>;
  const min = Math.min(...values),
    range = Math.max(...values) - min;
  const coords = values.map((v, i) => [
    values.length === 1 ? 42 : 2 + (80 * i) / (values.length - 1),
    range ? 20 - (16 * (v - min)) / range : 12,
  ]);
  return (
    <svg
      className={"trace " + marketClass(values.at(-1)! - values[0])}
      viewBox="0 0 84 24"
      aria-hidden="true"
    >
      <path d="M0 20H84" stroke="#383c40" strokeDasharray="2 3" />
      {coords.length === 1 ? (
        <circle cx="42" cy="12" r="2" fill="currentColor" />
      ) : (
        <polyline
          points={coords.map((p) => p.join(",")).join(" ")}
          stroke="currentColor"
          strokeWidth="1.5"
          fill="none"
        />
      )}
    </svg>
  );
}

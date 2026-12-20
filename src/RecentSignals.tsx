import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { filterKinds, matchesKind } from "./monitorSignals";
import type { StrategySignal } from "./types";

export function DirectionFilter({
  value,
  change,
  signals,
}: {
  value: string;
  change: (side: string) => void;
  signals?: StrategySignal[];
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label="信号类型"
      value={value}
      size="sm"
      variant="outline"
      onValueChange={(v) => {
        if (v) change(v);
      }}
    >
      {filterKinds.map((label) => (
        <ToggleGroupItem key={label} value={label}>
          {label}
          {signals &&
            " " + signals.filter((item) => matchesKind(item, label)).length}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { PanelHead } from "./Sheets";
import { CandleControls } from "./CandleReadout";
import { useCandleWindow } from "./candleWindow";
import { PricePlot } from "./PricePlot";
import { type Bar, type Entry, px } from "./types";

export function SignalChart({
  bars,
  event,
  loading,
}: {
  bars: Bar[];
  event: Entry;
  loading: boolean;
}) {
  if (!bars.length)
    return (
      <Card>
        <PanelHead title="日 K 线" />
        <CardContent>
          {loading ? (
            <Skeleton
              role="status"
              aria-label="正在读取信号日线"
              className="min-h-60"
            />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyDescription>暂无日线快照</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </CardContent>
      </Card>
    );
  return (
    <SignalPrices
      key={event.code + "/" + event.day + "/" + bars.length}
      bars={bars}
      event={event}
    />
  );
}

function SignalPrices({ bars, event }: { bars: Bar[]; event: Entry }) {
  const i = bars.findIndex((b) => b.date === event.day);
  const nearSignal = () => ({
    startIndex: Math.max(0, i - 42),
    endIndex: i < 0 ? bars.length - 1 : Math.min(bars.length - 1, i + 3),
  });
  const { visible, range, change, pan, zoom, latest } = useCandleWindow(
    bars,
    nearSignal,
  );
  return (
    <Card>
      <PanelHead title="日 K 线">
        <CandleControls
          disabled={bars.length < 2}
          pan={pan}
          zoomIn={() => zoom(0.75, event.day)}
          zoomOut={() => zoom(1.3, event.day)}
        />
      </PanelHead>
      <CardContent className="signalPlot flex min-w-0 flex-col gap-3">
        <PricePlot
          bars={visible}
          name="信号"
          signal
          marked={event.day}
          selected={event}
          events={[event]}
          previousClose={bars[range.startIndex - 1]?.close}
        />
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        <small className="mr-auto text-muted-foreground">
          {event.day} · {event.kind} · {px(event.price)}
        </small>
        <Button
          size="sm"
          variant="outline"
          disabled={i < 0}
          onClick={() => change(nearSignal())}
        >
          定位信号
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={range.endIndex === bars.length - 1}
          onClick={latest}
        >
          最新日线
        </Button>
      </CardFooter>
    </Card>
  );
}

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { useEffect, useState } from "react";
import { invoke } from "./api";
import { px } from "./types";

type Quote = { price: number; previous: number | null; at: string };
type Quotes = Record<string, Quote>;
export type SpotFeed = { quotes: Quotes; status: string; now: number };
function session(time: number) {
  const d = new Date(time + 8 * 3600000),
    m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (
    d.getUTCDay() > 0 &&
    d.getUTCDay() < 6 &&
    ((m >= 555 && m <= 690) || (m >= 780 && m <= 901))
  );
}
export function useSpotQuotes(codes: string[]): SpotFeed {
  const key = [...new Set(codes)].sort().join(",");
  const [quotes, setQuotes] = useState<Quotes>({});
  const [status, setStatus] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let active = true,
      pending = false,
      lastRequest = 0;
    setQuotes({});
    setStatus("");
    if (!key) return;
    async function update(force: boolean) {
      if (document.hidden || !active) return;
      const time = Date.now();
      setNow(time);
      if (
        pending ||
        (!force && time - lastRequest < (session(time) ? 5000 : 300000))
      )
        return;
      pending = true;
      lastRequest = time;
      try {
        const result = await invoke<Quotes>("spot_quotes", {
          codes: key.split(","),
        });
        if (active) {
          setQuotes(result);
          setStatus(
            Object.keys(result).length === key.split(",").length
              ? ""
              : "部分标的暂无报价",
          );
        }
      } catch {
        if (active) {
          setQuotes({});
          setStatus("报价暂不可用，自动重试中");
        }
      } finally {
        pending = false;
      }
    }
    const resume = () => void update(true);
    resume();
    const timer = window.setInterval(() => void update(false), 5000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  }, [key]);
  return { quotes, status, now };
}
export function SpotPrice({ feed, code }: { feed: SpotFeed; code: string }) {
  const q = feed.quotes[code];
  if (!q) {
    if (!feed.status) return <Spinner aria-label="等待报价" />;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span aria-label={feed.status}>—</span>
        </TooltipTrigger>
        <TooltipContent>{feed.status}</TooltipContent>
      </Tooltip>
    );
  }
  const day = new Date(feed.now + 8 * 3600000).toISOString().slice(0, 10);
  const delayed =
    session(feed.now) &&
    feed.now - Date.parse(q.at.replace(" ", "T") + "+08:00") > 90000;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex flex-col items-end gap-0.5 whitespace-nowrap tabular-nums">
          <span>{px(q.price)}</span>
          <small>
            {day === q.at.slice(0, 10) ? q.at.slice(11) : q.at.slice(0, 10)}
          </small>
          {delayed && <Badge variant="warning">未更新</Badge>}
        </span>
      </TooltipTrigger>
      <TooltipContent>同花顺扶摇 · 北京时间 {q.at}</TooltipContent>
    </Tooltip>
  );
}

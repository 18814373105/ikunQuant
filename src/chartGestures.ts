/** Positions are fractions of the candle plot, excluding the price axis. */
export type ChangeView = (scale: number, from: number, to: number) => void;

export function bindChartGestures(svg: SVGSVGElement, change: ChangeView) {
  const area = () => {
    const box = svg.getBoundingClientRect();
    return {
      left: box.left + (box.width * 56) / 850,
      width: (box.width * 764) / 850,
    };
  };
  const fraction = (x: number) => {
    const plot = area();
    return Math.max(0, Math.min(1, (x - plot.left) / plot.width));
  };
  let lastX: number | undefined;
  let nativePinch: { scale: number; center: number } | null = null;
  const contacts = new Map<number, { x: number; y: number }>();
  const centerAndDistance = () => {
    const [a, b] = [...contacts.values()];
    return {
      center: fraction(b ? (a.x + b.x) / 2 : a.x),
      distance: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
    };
  };
  function down(e: PointerEvent) {
    if (e.button !== 0 || contacts.size >= 2) return;
    contacts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    lastX = e.clientX;
    if (!contacts.has(e.pointerId)) return;
    const before = centerAndDistance();
    contacts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (nativePinch) return;
    const after = centerAndDistance();
    const factor =
      before.distance > 2 && after.distance > 2
        ? before.distance / after.distance
        : 1;
    change(factor, before.center, after.center);
  }
  const end = (e: PointerEvent) => {
    contacts.delete(e.pointerId);
  };
  function wheel(e: WheelEvent) {
    const unit =
      e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? svg.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (nativePinch || contacts.size === 2) return;
      const anchor = fraction(e.clientX);
      change(
        Math.exp(Math.max(-0.4, Math.min(0.4, e.deltaY * unit * 0.009))),
        anchor,
        anchor,
      );
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      change(1, (e.deltaX * unit) / area().width, 0);
    }
    // Ordinary vertical scrolling belongs to the research pane.
  }
  type SafariGesture = Event & { scale: number; clientX: number };
  const gestureCenter = (e: SafariGesture) => {
    const box = svg.getBoundingClientRect();
    const x =
      e.clientX >= box.left && e.clientX <= box.right
        ? e.clientX
        : (lastX ?? box.left + box.width / 2);
    return fraction(x);
  };
  function gestureStart(e: Event) {
    e.preventDefault();
    const g = e as SafariGesture;
    nativePinch = { scale: g.scale || 1, center: gestureCenter(g) };
  }
  function gestureChange(e: Event) {
    e.preventDefault();
    const g = e as SafariGesture;
    if (!nativePinch || !(g.scale > 0)) return;
    const center = gestureCenter(g);
    change(nativePinch.scale / g.scale, nativePinch.center, center);
    nativePinch = { scale: g.scale, center };
  }
  function gestureEnd(e: Event) {
    e.preventDefault();
    nativePinch = null;
  }
  const controller = new AbortController();
  const options = { signal: controller.signal, passive: false };
  svg.addEventListener("wheel", wheel, options);
  svg.addEventListener("pointerdown", down, options);
  svg.addEventListener("pointermove", move, options);
  svg.addEventListener("lostpointercapture", end, options);
  svg.addEventListener("pointerup", end, options);
  svg.addEventListener("pointercancel", end, options);
  svg.addEventListener("gesturestart", gestureStart, options);
  svg.addEventListener("gesturechange", gestureChange, options);
  svg.addEventListener("gestureend", gestureEnd, options);
  return () => controller.abort();
}

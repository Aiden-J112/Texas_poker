import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const distanceBetween = (touches: TouchList) =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

export function PokerViewport({ stage, children }: { stage: string; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const [scale, setScale] = useState(1);
  const active = stage !== 'idle';

  function changeScale(value: number) {
    scaleRef.current = value;
    setScale(value);
  }

  useEffect(() => {
    if (!active) {
      changeScale(1);
      return;
    }
    const element = viewport.current;
    if (!element) return;
    let gesture: { distance: number; scale: number } | null = null;
    let suppressClickUntil = 0;

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      gesture = { distance: Math.max(1, distanceBetween(event.touches)), scale: scaleRef.current };
      event.preventDefault();
    };
    const onMove = (event: TouchEvent) => {
      if (!gesture) return;
      if (event.cancelable) event.preventDefault();
      if (event.touches.length !== 2) return;
      const next = gesture.scale * distanceBetween(event.touches) / gesture.distance;
      changeScale(Math.round(Math.min(1.6, Math.max(0.8, next)) * 100) / 100);
    };
    const onEnd = (event: TouchEvent) => {
      if (!gesture) return;
      if (event.cancelable) event.preventDefault();
      if (event.touches.length > 0) return;
      gesture = null;
      suppressClickUntil = performance.now() + 350;
    };
    const onClick = (event: MouseEvent) => {
      if (event.detail === 0 || (!gesture && performance.now() >= suppressClickUntil)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    element.addEventListener('touchstart', onStart, { passive: false });
    element.addEventListener('touchmove', onMove, { passive: false });
    element.addEventListener('touchend', onEnd, { passive: false });
    element.addEventListener('touchcancel', onEnd);
    element.addEventListener('click', onClick, true);
    return () => {
      element.removeEventListener('touchstart', onStart);
      element.removeEventListener('touchmove', onMove);
      element.removeEventListener('touchend', onEnd);
      element.removeEventListener('touchcancel', onEnd);
      element.removeEventListener('click', onClick, true);
    };
  }, [active]);

  const zoom = active ? scale : 1;
  return (
    <div className="poker-viewport" ref={viewport} data-zoom={zoom} data-active={active}>
      <div className="poker-game" data-stage={stage} style={{ '--poker-zoom': zoom } as CSSProperties}>
        {children}
      </div>
      {zoom !== 1 && (
        <button
          className="poker-zoom-reset"
          type="button"
          aria-label="恢复默认缩放"
          onClick={() => {
            changeScale(1);
            viewport.current?.scrollTo(0, 0);
          }}
        >
          {Math.round(zoom * 100)}% · 重置
        </button>
      )}
    </div>
  );
}

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const DEVICE_WIDTH = 414;
const DEVICE_HEIGHT = 868;

export function PhoneFrame({ children }: { children: ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const element = slot.current!;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setScale(Math.min(1, contentRect.width / DEVICE_WIDTH, contentRect.height / DEVICE_HEIGHT));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="phone-slot" ref={slot}>
      <div className="phone-footprint" style={{ '--phone-scale': scale } as CSSProperties}>
        <div className="phone-device">
          <div className="phone-camera" aria-hidden="true" />
          <div className="phone-display">{children}</div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef } from 'react';
import { useMotionValue, useSpring } from 'motion/react';

interface NumberTickerProps {
  value: number;
  className?: string;
  suffix?: string;
}

/** Magic UI NumberTicker, kept dependency-light for the existing Vite setup. */
export function NumberTicker({ value, className, suffix = '' }: NumberTickerProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const motionValue = useMotionValue(0);
  const springValue = useSpring(motionValue, { damping: 30, stiffness: 120 });

  useEffect(() => {
    motionValue.set(value);
  }, [motionValue, value]);

  useEffect(() => {
    return springValue.on('change', (latest) => {
      if (ref.current) {
        ref.current.textContent = `${Math.round(latest).toLocaleString('ru-RU')}${suffix}`;
      }
    });
  }, [springValue, suffix]);

  return <span ref={ref} className={className}>0{suffix}</span>;
}

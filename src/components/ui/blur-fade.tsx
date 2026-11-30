import { type ReactNode, useRef } from 'react';
import { motion, useInView } from 'motion/react';

interface BlurFadeProps {
  children: ReactNode;
  className?: string;
  delay?: number;
  direction?: 'up' | 'down' | 'left' | 'right';
}

/** Magic UI BlurFade, adapted to the project's CSS-based styling. */
export function BlurFade({ children, className, delay = 0, direction = 'up' }: BlurFadeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const isInView = useInView(ref, { once: true, margin: '-32px' });
  const axis = direction === 'left' || direction === 'right' ? 'x' : 'y';
  const offset = direction === 'right' || direction === 'down' ? -10 : 10;

  return (
    <motion.div
      ref={ref}
      className={className}
      initial={{ opacity: 0, filter: 'blur(6px)', [axis]: offset }}
      animate={isInView ? { opacity: 1, filter: 'blur(0px)', [axis]: 0 } : undefined}
      transition={{ duration: 0.38, delay, ease: 'easeOut' }}
    >
      {children}
    </motion.div>
  );
}

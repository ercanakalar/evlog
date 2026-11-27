import { useEffect, useRef, useState } from 'react';

/**
 * `value`, updated at most once every `ms` while it keeps changing. The
 * first change comes through at once and the last one is never dropped.
 */
export function useThrottledValue<T>(value: T, ms: number): T {
  const [throttled, setThrottled] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        last.current = Date.now();
        setThrottled(value);
      },
      Math.max(0, last.current + ms - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [value, ms]);
  return throttled;
}

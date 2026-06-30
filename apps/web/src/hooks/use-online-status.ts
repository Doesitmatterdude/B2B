import { useEffect, useState } from 'react';

/**
 * Tracks browser connectivity (`navigator.onLine` + the `online`/`offline`
 * events). Worker flows use this to surface an offline badge and to decide when
 * to drain the offline sync queue (queue drain itself lands in task 15).
 */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  return online;
}

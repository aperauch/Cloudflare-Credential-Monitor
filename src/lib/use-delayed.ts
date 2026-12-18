import { useEffect, useState } from "react";

/** True once `active` has stayed true for `ms`, so fast responses don't flash a skeleton (spec 11). */
export function useDelayed(active: boolean, ms = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const id = window.setTimeout(() => setShown(true), ms);
    return () => window.clearTimeout(id);
  }, [active, ms]);
  return shown;
}

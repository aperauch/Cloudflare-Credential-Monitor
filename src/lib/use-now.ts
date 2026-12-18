import { useEffect, useState } from "react";
import { now } from "./clock";

/** Current time (the fixed clock in fixtures), refreshed every minute so relative labels stay current. */
export function useNow(): number {
  const [value, setValue] = useState(now);
  useEffect(() => {
    const id = window.setInterval(() => setValue(now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return value;
}

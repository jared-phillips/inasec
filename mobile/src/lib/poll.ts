import { useEffect, useRef } from "react";
import { AppState } from "react-native";

/* Runs fn now, then every `ms` while the app is in front, and straight away when it comes back to the front. */
export function usePoll(fn: () => Promise<unknown>, ms: number, on = true) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined, stopped = false, running = false;
    const loop = async () => {
      if (stopped || running) return;
      running = true;
      if (AppState.currentState !== "background") await latest.current().catch(() => {});
      running = false;
      if (!stopped) { clearTimeout(timer); timer = setTimeout(loop, ms); }
    };
    loop();
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") { clearTimeout(timer); loop(); } });
    return () => { stopped = true; clearTimeout(timer); sub.remove(); };
  }, [ms, on]);
}

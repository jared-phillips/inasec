import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { get, message, setOnSignedOut } from "@/lib/api";
import { forgetPhone, registerPhone } from "@/lib/push";
import { readToken, recall, remember, writeToken } from "@/lib/store";
import { stopTracking } from "@/lib/tracking";
import type { AppConfig, Me, Tradie } from "@/lib/types";

/* Who's signed in, what the server says about them, and which part of the app that puts them in. */
export type Stage = "loading" | "error" | "welcome" | "apply" | "setup" | "blocked" | "app";
interface Session {
  stage: Stage; error: string | null; config: AppConfig | null; me: Me | null; tradie: Tradie | null; ready: boolean;
  signedIn: (token: string) => Promise<void>; signOut: () => Promise<void>; refresh: () => Promise<Me>; setMe: (m: Me) => void; skipSetup: () => void; retry: () => void;
}
const Ctx = createContext<Session | null>(null);
export function useSession() { const c = useContext(Ctx); if (!c) throw new Error("SessionProvider missing"); return c; }
/* For screens that only exist once someone is signed in with an account. */
export function useTradie() { const s = useSession(); return { ...s, config: s.config!, me: s.me!, tradie: s.tradie! }; }

export const isReady = (t: Tradie | null) => !!t && t.status === "active" && t.payouts_enabled;
const isBlocked = (t: Tradie) => ["rejected", "suspended", "left"].includes(t.status);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [skipped, setSkipped] = useState<string | null>(null);

  const refresh = useCallback(async () => { const m = await get<Me>("tradie/me"); setMe(m); return m; }, []);

  const start = useCallback(async () => {
    setError(null);
    try {
      const saved = await recall<AppConfig>("config");
      if (saved) setConfig(saved);
      const fresh = get<AppConfig>("app-config").then((c) => { setConfig(c); remember("config", c); });
      if (saved) fresh.catch(() => {}); else await fresh;
      setSkipped(await recall<string>("setup.skipped"));
      const token = await readToken();
      if (token) await refresh();
      setHasToken(!!(await readToken()));
    } catch (e) { setError(message(e)); }
  }, [refresh]);

  const clear = useCallback(async () => {
    await stopTracking();
    await writeToken(null);
    await remember("push.token", null);
    setMe(null); setHasToken(false); setError(null);
  }, []);

  useEffect(() => { setOnSignedOut(() => { clear(); }); start(); }, [start, clear]);

  const tradie = me?.tradie ?? null;
  const registered = useRef<string | null>(null);
  useEffect(() => {
    if (!tradie) { registered.current = null; return; }
    if (registered.current === tradie.id) return;
    registered.current = tradie.id;
    registerPhone().catch(() => { registered.current = null; });
  }, [tradie]);

  const stage: Stage = hasToken === false ? (config ? "welcome" : "error")
    : error && !me ? "error"
    : hasToken === null || !config || !me ? "loading"
    : !tradie ? "apply" : isBlocked(tradie) ? "blocked"
    : tradie.status === "active" || skipped === tradie.id ? "app" : "setup";

  const value = useMemo<Session>(() => ({
    stage, error, config, me, tradie, ready: isReady(tradie), refresh, setMe, retry: start,
    signedIn: async (token) => { await writeToken(token); await refresh(); setError(null); setHasToken(true); },
    signOut: async () => { await forgetPhone(); await clear(); },
    skipSetup: () => { if (tradie) { setSkipped(tradie.id); remember("setup.skipped", tradie.id); } },
  }), [stage, error, config, me, tradie, refresh, start, clear]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

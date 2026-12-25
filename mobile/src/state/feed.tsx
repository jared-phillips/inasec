import { useRouter } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, get, post } from "@/lib/api";
import { time } from "@/lib/format";
import { usePoll } from "@/lib/poll";
import { startTracking, stopTracking } from "@/lib/tracking";
import type { Feed, Job } from "@/lib/types";
import { buzz, useToast } from "@/ui";
import { useSession } from "./session";

/* The live state of a working tradie: new jobs, offers sent, the current job. Polled every 5 seconds while open. */
interface FeedState {
  feed: Feed | null; offline: boolean; done: Job | null;
  refresh: () => Promise<Feed>; apply: (f: Feed) => void; finish: (j: Job, f: Feed) => void; release: (f: Feed) => void; setOnline: (on: boolean) => Promise<void>;
  now: number; calledAt: (jobId: string) => number; markCalled: (jobId: string) => void;
}
const Ctx = createContext<FeedState | null>(null);
export function useFeed() { const c = useContext(Ctx); if (!c) throw new Error("FeedProvider missing"); return c; }

export function FeedProvider({ children }: { children: ReactNode }) {
  const { stage, ready, config, refresh: refreshMe } = useSession();
  const router = useRouter();
  const toast = useToast();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [offline, setOffline] = useState(false);
  const [done, setDone] = useState<Job | null>(null);
  const [now, setNow] = useState(Date.now());
  const [calls, setCalls] = useState<Record<string, number>>({});
  const prev = useRef<Feed | null>(null);
  const seq = useRef(0);
  const live = stage === "app" && ready;

  const apply = useCallback((f: Feed, finished = false) => {
    seq.current++;   // anything still in flight is older than this
    const was = prev.current;
    prev.current = f;
    setFeed(f); setOffline(false); setNow(Date.now());
    if (was && f.offers.some((o) => !was.offers.some((p) => p.id === o.id))) buzz.alert();
    if (was && f.job?.status === "booked" && was.job?.id !== f.job.id) {
      buzz.good();
      toast(`${f.job.customer_name || "The customer"} chose you`, `Arrive by ${time(f.job.arrive_by)}.`);
      router.push("/job");
    }
    // The job went away without this phone finishing it: cancelled by the customer, or closed by InaSec.
    if (was?.job && !f.job && !finished) toast("Job closed", "The customer cancelled, or the job was closed.");
  }, [router, toast]);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const f = await get<Feed>("tradie/feed");
      if (mine === seq.current) apply(f);
      return f;
    } catch (e) { if (e instanceof ApiError && e.code === "offline") setOffline(true); throw e; }
  }, [apply]);

  usePoll(refresh, 5000, live);
  // Not ready yet: watch for our team's approval, and for Stripe finishing in the background.
  usePoll(refreshMe, 15000, (stage === "app" && !ready) || stage === "setup");
  useEffect(() => { if (stage === "welcome") { prev.current = null; setFeed(null); setDone(null); } }, [stage]);
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [live]);

  // Share the drive only while driving. Permission is asked for on the job screen, never from here.
  const job = feed?.job, driving = job && (job.status === "on_way" || job.status === "close_by") ? job.id : null;
  useEffect(() => {
    if (!feed || !config) return;
    if (driving) startTracking(driving, config.tracking).catch(() => {}); else stopTracking();
  }, [driving, !feed, config]);

  const value = useMemo<FeedState>(() => ({
    feed, offline, done, refresh, now, apply: (f) => apply(f),
    finish: (j, f) => { setDone(j); apply(f, true); refreshMe().catch(() => {}); },
    release: (f) => apply(f, true),   // handed back: no job, and nothing to celebrate
    setOnline: async (online) => { apply(await post<Feed>("tradie/online", { online })); },
    calledAt: (id) => calls[id] || 0, markCalled: (id) => setCalls((c) => ({ ...c, [id]: Date.now() })),
  }), [feed, offline, done, refresh, now, apply, refreshMe, calls]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

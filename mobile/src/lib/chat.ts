import { useIsFocused } from "expo-router";
import { useCallback, useState } from "react";
import { get } from "./api";
import { usePoll } from "./poll";
import type { Messages } from "./types";

/* Messages for one job, checked every 6 seconds while the screen is in front. Numbers are never shared (api/_lib/relay.js). */
export function useMessages(jobId: string | undefined) {
  const [data, setData] = useState<Messages | null>(null);
  const focused = useIsFocused();
  const load = useCallback(async () => { if (jobId) setData(await get<Messages>(`tradie/jobs/${jobId}/messages`)); }, [jobId]);
  usePoll(load, 6000, !!jobId && focused);
  return { data, setData };
}

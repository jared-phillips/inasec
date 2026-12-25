import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { get, message } from "./api";

/* Fetch when a screen comes into view, keep what we had while refreshing. */
export function useLoad<X>(path: string) {
  const [data, setData] = useState<X | null>(null), [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await get<X>(path)); setError(null); } catch (e) { setError(message(e)); } }, [path]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  return { data, error, load };
}

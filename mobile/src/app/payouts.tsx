import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { get } from "@/lib/api";
import { setUpPayouts } from "@/lib/payouts";
import type { Me } from "@/lib/types";
import { useSession } from "@/state/session";
import { Loading, useToast } from "@/ui";

/* inasecpro://payouts?bank=done|retry: where Stripe hands back to the app when the browser sheet didn't catch it. */
export default function Payouts() {
  const { bank } = useLocalSearchParams<{ bank?: string }>();
  const { tradie, setMe, stage } = useSession();
  const router = useRouter(), toast = useToast();
  const ran = useRef(false);
  useEffect(() => {
    if (stage === "loading" || ran.current) return;
    ran.current = true;
    const leave = () => { if (router.canGoBack()) router.back(); else router.replace("/"); };
    if (!tradie) return leave();
    (bank === "retry" ? setUpPayouts() : get<Me>("tradie/payouts/status")).then(setMe).catch(() => toast("Couldn't check your payouts", "Pull down to refresh.")).finally(leave);
  }, [stage, tradie, bank, router, setMe, toast]);
  return <Loading note="Checking your payouts" />;
}

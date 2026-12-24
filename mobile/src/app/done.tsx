import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { post } from "@/lib/api";
import { money } from "@/lib/format";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { Banner, Btn, color, Icon, Line, Page, Stars, T } from "@/ui";

export default function Done() {
  const { done: j } = useFeed();
  const { config } = useTradie();
  const router = useRouter();
  const [stars, setStars] = useState(0);
  const back = () => router.replace("/");
  if (!j) return <Page top><Btn label="Back to jobs" onPress={back} /></Page>;
  const who = j.customer_name || "the customer";
  return (
    <Page top foot={<Btn label="Back to jobs" big style={{ flex: 1 }} onPress={back} />} gap={24}>
      <View style={{ gap: 12, marginTop: 20 }}>
        <Icon name="checkmark-circle" size={56} c={color.blue} />
        <T v="display">Job done</T>
        <T c={color.ink2}>{j.issue}, {j.suburb}</T>
      </View>
      {j.late ? <Banner tone="warn" icon="time-outline" title="You arrived late" text={`More than ${config.rules.late_grace_min} minutes after your time, so the call-out isn't paid to you.`} /> : null}
      <View>
        <Line title="Call-out" note={`Customer paid ${money(j.call_out)}`} value={money(j.late ? 0 : j.you_get)} last />
        <T v="small" c={color.muted}>Paid to your bank once {who} confirms, or after {config.rules.auto_release_hours} hours if they don't report a problem. It usually lands in {config.rules.payout_days}. Repair work is paid to you directly.</T>
      </View>
      <View style={{ gap: 10, alignItems: "center", backgroundColor: color.concrete, borderRadius: 16, padding: 20 }}>
        <T v="heading">{stars ? "Thanks" : `How was ${who}?`}</T>
        <Stars n={stars} size={36} onPick={(n) => { setStars(n); post(`tradie/jobs/${j.id}/rate-customer`, { rating: n }).catch(() => {}); }} />
        <T v="small" c={color.muted}>Only InaSec sees this.</T>
      </View>
    </Page>
  );
}

import Constants from "expo-constants";
import { useFocusEffect, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useState } from "react";
import { Linking, View } from "react-native";
import { message, SITE } from "@/lib/api";
import { day, initials, longDate } from "@/lib/format";
import { alertState, turnOnAlerts, type AlertState } from "@/lib/push";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { ask, Banner, color, Icon, Line, Page, Row, Section, T, useToast } from "@/ui";

const soon = (d: string | null) => (d ? Math.ceil((new Date(d).getTime() - Date.now()) / 86400000) : null);

export default function Account() {
  const { tradie: t, me, config, refresh, signOut } = useTradie();
  const { feed } = useFeed();
  const router = useRouter(), toast = useToast();
  const [alerts, setAlerts] = useState<AlertState>("unavailable");
  useFocusEffect(useCallback(() => { alertState().then(setAlerts).catch(() => {}); }, []));
  const zones = (me.territories ?? []).filter((z) => z.status === "active").length;
  const due = ([["Licence", t.licence_expiry], ["Insurance", t.insurance_expiry]] as const).map(([w, d]) => ({ w, d, n: soon(d) })).filter((x) => x.n !== null && x.n <= 30);
  const web = (p: string) => () => { WebBrowser.openBrowserAsync(`${SITE}/${p}`); };

  async function out() {
    if (feed?.job) return toast("Finish your job first", "You can sign out once your current job is done.");
    if (await ask("Sign out?", feed?.online ? "You're online. Go offline first if you don't want job texts." : "You won't get job alerts on this phone.", "Sign out")) await signOut();
  }
  return (
    <Page top onRefresh={refresh} gap={26}>
      <Row gap={16}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: color.ink, alignItems: "center", justifyContent: "center" }}><T v="title" c="#fff" accessibilityRole="text">{initials(t.first_name, t.last_name).toUpperCase()}</T></View>
        <View style={{ flex: 1, gap: 2 }}>
          <T v="title">{t.first_name} {t.last_name}</T>
          <T c={color.muted}>{t.business_name}</T>
          <Row gap={5}>{t.rating ? <Icon name="star" size={15} c={color.blue} /> : null}<T v="small" c={color.ink2}>{t.rating ? `${t.rating.toFixed(1)} (${t.rating_count}), ` : ""}{t.jobs_done} job{t.jobs_done === 1 ? "" : "s"}</T></Row>
        </View>
      </Row>
      {due.map((x) => <Banner key={x.w} tone="warn" icon="alert-circle-outline" title={x.n! < 0 ? `${x.w} expired ${day(x.d)}` : `${x.w} expires ${day(x.d)}`} text="Upload the new one and update the date." onPress={() => router.push("/documents")} />)}
      <Section title="Your work" gap={0}>
        <Line icon="construct-outline" title="Your details" note="Trades, days, vehicle, email" onPress={() => router.push("/details")} />
        <Line icon="map-outline" title="Your area" note={config.exclusive_territories ? (zones ? `${zones} postcode${zones > 1 ? "s" : ""} held` : "No postcodes yet") : config.zone} onPress={() => router.push("/area")} />
        <Line icon="document-text-outline" title="Documents" note="Licence, insurance, ID" onPress={() => router.push("/documents")} />
        <Line icon="star-outline" title="Reviews" note="What customers said, and your replies" onPress={() => router.push("/reviews")} />
        <Line icon="gift-outline" title="Refer a tradie" note="Earn free time on InaSec" onPress={() => router.push("/referrals")} last />
      </Section>
      <Section title="This phone" gap={0}>
        <Line icon="notifications-outline" title="Job alerts" last value={{ on: "On", ask: "Off", blocked: "Off", unavailable: "Not available" }[alerts]}
          onPress={alerts === "unavailable" ? undefined : alerts === "ask" ? () => { turnOnAlerts().then(setAlerts).catch((e) => toast("That didn't work", message(e))); } : () => { Linking.openSettings(); }} />
      </Section>
      <Section title="Help" gap={0}>
        <Line icon="call-outline" title="Call us" note={config.support_phone} onPress={() => { Linking.openURL(`tel:${config.support_phone.replace(/\s/g, "")}`).catch(() => {}); }} />
        <Line icon="mail-outline" title="Email us" note={config.tradie_email} onPress={() => { Linking.openURL(`mailto:${config.tradie_email}`).catch(() => {}); }} />
        <Line icon="reader-outline" title="Tradie terms" onPress={web("tradie-terms.html")} />
        <Line icon="lock-closed-outline" title="Privacy policy" onPress={web("privacy.html")} last />
      </Section>
      <View>
        <Line icon="log-out-outline" title="Sign out" onPress={out} />
        <Line icon="trash-outline" title="Close account" danger onPress={() => router.push("/close-account")} last />
      </View>
      <T v="small" c={color.muted}>Signed in as {me.phone.replace(/^\+61(\d{3})(\d{3})(\d{3})$/, "0$1 $2 $3")}. {t.saas_free_until ? `No subscription fee until ${longDate(t.saas_free_until)}. ` : ""}Version {Constants.expoConfig?.version}</T>
    </Page>
  );
}

import * as WebBrowser from "expo-web-browser";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { get, message } from "@/lib/api";
import { setUpPayouts } from "@/lib/payouts";
import { alertState, turnOnAlerts, type AlertState } from "@/lib/push";
import type { DocKind, Me } from "@/lib/types";
import { useTradie } from "@/state/session";
import { Banner, Btn, color, Icon, Loading, Logo, Page, Row, T, useToast } from "@/ui";
import { DocRow } from "@/ui/DocRow";

const ALL: DocKind[] = ["licence", "insurance", "id"];

/* The checklist between applying and taking jobs. Also where a closed, paused or declined account lands. */
export default function Setup() {
  const { stage, tradie: t, config, setMe, skipSetup, signOut } = useTradie();
  const router = useRouter(), toast = useToast();
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState<AlertState>("unavailable");
  useEffect(() => { alertState().then(setAlerts).catch(() => {}); }, []);
  if (!t) return <Loading />;

  const head = <Row style={{ justifyContent: "space-between" }}><Row gap={8}><Logo height={22} /><T v="strong" c={color.muted}>Pro</T></Row>
    {stage === "app" ? <Btn kind="link" small label="Close" onPress={() => router.back()} /> : <Btn kind="link" small label="Sign out" onPress={signOut} />}</Row>;
  const email = <T v="small" c={color.muted}>Questions? Email <T v="small" c={color.blue} accessibilityRole="link" onPress={() => Linking.openURL(`mailto:${config.tradie_email}`)}>{config.tradie_email}</T>.</T>;

  if (stage === "blocked") {
    const [title, text] = {
      rejected: ["We can't approve your application right now", "We've emailed you the reasons. Reply to that email if anything has changed."],
      suspended: ["Your account is paused", "You can't take jobs at the moment. Contact us to sort it out."],
      left: ["Your account is closed", "Anything we still owe you will be paid as normal. Email us if you'd like to come back."],
    }[t.status as "rejected" | "suspended" | "left"];
    return <Page top>{head}<View style={{ gap: 8, marginTop: 24 }}><T v="display">{title}</T><T c={color.ink2}>{text}</T></View>{email}</Page>;
  }

  const have = t.docs_received ?? [], missing = ALL.filter((k) => !have.includes(k));
  const steps: [boolean, string, string][] = [
    [true, "Application received", "We've got your details."],
    [t.verified, "ABN and licence checked", t.verified ? "Both current." : "Our team checks these. Nothing for you to do."],
    [!missing.length, "Documents uploaded", "Licence, certificate of currency and photo ID."],
    [t.status === "active", "Approved by our team", t.status === "active" ? "You're approved." : "Usually within one business day."],
    [t.payouts_enabled, "Payouts set up", t.payouts_enabled ? "We can pay you." : "About 5 minutes with Stripe, our payments partner."],
  ];
  async function payouts() {
    setBusy(true);
    try {
      const m = await setUpPayouts(); setMe(m);
      if (m.tradie?.payouts_enabled) toast("Payouts are set up", m.tradie.status === "active" ? "You can go online now." : "Next, we'll finish reviewing your application.");
      else toast("Payouts not finished yet", "If you finished, Stripe may still be checking. This updates by itself.");
    } catch (e) { toast("That didn't work", message(e)); }
    setBusy(false);
  }
  return (
    <Page top onRefresh={() => get<Me>("tradie/payouts/status").then(setMe)}>
      {head}
      <View style={{ gap: 6, marginTop: 12 }}>
        <T v="display">{t.status === "active" ? "Finish setting up" : "Thanks, you're nearly there"}</T>
        <T c={color.ink2}>Finish these steps and you can start taking jobs.</T>
      </View>
      <View>
        {steps.map(([done, title, note], i) => (
          <View key={title} style={{ flexDirection: "row", gap: 14 }} accessible accessibilityLabel={`${title}, ${done ? "done" : "not done"}. ${note}`}>
            <View style={{ alignItems: "center" }}>
              <Icon name={done ? "checkmark-circle" : "ellipse-outline"} size={26} c={done ? color.blue : "#B7BEC8"} />
              {i < steps.length - 1 ? <View style={{ flex: 1, width: 2, backgroundColor: done ? color.blue : color.concrete2, marginVertical: 2 }} /> : null}
            </View>
            <View style={{ flex: 1, gap: 2, paddingBottom: 20 }}><T v="strong">{title}</T><T v="small" c={color.muted}>{note}</T></View>
          </View>
        ))}
      </View>
      {alerts === "ask" ? <Banner icon="notifications-outline" title="Know when you're approved" text="Turn on alerts. You'll need them for new jobs too." onPress={() => turnOnAlerts().then(setAlerts).catch(() => {})} /> : null}
      {missing.length ? <View style={{ gap: 10 }}>{missing.map((k) => <DocRow key={k} kind={k} have={false} />)}</View> : null}
      <View style={{ gap: 10 }}>
        {!t.payouts_enabled ? <Btn label={t.has_stripe ? "Finish setting up payouts" : "Set up payouts"} icon="card-outline" busy={busy} onPress={payouts} /> : null}
        {t.status !== "active" && config.booking_page ? <Btn kind="quiet" label="Book a quick call (optional)" onPress={() => WebBrowser.openBrowserAsync(config.booking_page!)} /> : null}
        {stage === "setup" ? <Btn kind="link" label="Skip for now" onPress={skipSetup} /> : null}
      </View>
      {email}
    </Page>
  );
}

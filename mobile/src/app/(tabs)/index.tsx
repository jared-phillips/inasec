import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Linking, Platform, Pressable, Text, View } from "react-native";
import { message, post } from "@/lib/api";
import { clock, money, statusWord, time, tradeLabel, windowText } from "@/lib/format";
import { setUpPayouts } from "@/lib/payouts";
import { alertState, turnOnAlerts, type AlertState } from "@/lib/push";
import type { OpenJob } from "@/lib/types";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { ask, Banner, Btn, buzz, color, font, Icon, Line, Logo, Page, radius, Row, Section, Stats, T, Tag, useToast } from "@/ui";

function Pulse() {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => { const a = Animated.loop(Animated.timing(v, { toValue: 1, duration: 2200, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== "web" })); a.start(); return () => a.stop(); }, [v]);
  return (
    <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
      <Animated.View style={{ position: "absolute", width: 28, height: 28, borderRadius: 14, backgroundColor: color.blueOnInk, opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1.3] }) }] }} />
      <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: color.blueOnInk }} />
    </View>
  );
}

/* The one control that matters on this screen. Ink and live when online, quiet concrete when not. */
function OnlineCard() {
  const { tradie: t, ready, config } = useTradie();
  const { feed, setOnline } = useFeed();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const on = !!feed?.online, fg = on ? "#fff" : color.ink;
  const [title, sub] = !ready
    ? t.status !== "active" ? ["Not approved yet", "You can go online once we've approved you."] : ["Almost there", "Set up payouts to start taking jobs."]
    : on ? ["You're online", feed?.job ? "New jobs start again when this one's done." : feed?.offers.length ? "Send an offer before the time runs out." : `Listening for ${t.trades.map((x) => tradeLabel(config, x).toLowerCase()).join(", ")} jobs`]
    : ["You're offline", "Go online when you're free to take a job."];
  async function flip() {
    if (on && feed?.sent.length && !(await ask("Go offline?", "Offers you've already sent stay open. The customer can still choose you.", "Go offline"))) return;
    setBusy(true);
    try {
      await setOnline(!on); buzz.good();
      if (!on && (await alertState()) === "ask") await turnOnAlerts();
    } catch (e) { toast("That didn't work", message(e)); }
    setBusy(false);
  }
  return (
    <View style={{ backgroundColor: on ? color.ink : color.concrete, borderRadius: radius.lg, padding: 20, gap: 18 }}>
      <Row gap={12} style={{ alignItems: "flex-start" }}>
        {on && !feed?.job ? <Pulse /> : null}
        <View style={{ flex: 1, gap: 4 }}><T v="title" c={fg}>{title}</T><T c={on ? color.onInkMuted : color.ink2}>{sub}</T></View>
      </Row>
      <Btn label={on ? "Go offline" : "Go online"} kind={on ? "onInk" : "primary"} big={!on} busy={busy} disabled={!ready} onPress={flip} />
    </View>
  );
}

function NewJob({ o }: { o: OpenJob }) {
  const { config } = useTradie();
  const { now } = useFeed();
  const router = useRouter();
  const left = Math.max(0, Math.round((o.expires_at - now) / 1000));
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${o.issue}, ${o.suburb}. You get ${money(o.price?.you_get)}. ${left} seconds left`} onPress={() => { buzz.tap(); router.push(`/offer/${o.id}`); }}
      style={({ pressed }) => ({ borderRadius: radius.md, borderWidth: 2, borderColor: color.blue, padding: 16, gap: 10, backgroundColor: pressed ? color.blueSoft : color.paper, overflow: "hidden" })}>
      <View style={{ position: "absolute", left: 0, top: 0, height: 4, width: `${Math.min(100, (left / config.rules.offer_window_sec) * 100)}%`, backgroundColor: left < 30 ? color.warn : color.blue }} />
      <Row style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <View style={{ flex: 1, gap: 2 }}><T v="heading">{o.issue}</T><T v="small" c={color.muted}>{tradeLabel(config, o.trade)} in {o.suburb}</T></View>
        <Text style={{ fontFamily: font.bold, fontSize: 20, fontVariant: ["tabular-nums"], color: left < 30 ? color.warn : color.blue }}>{clock(left)}</Text>
      </Row>
      <Row style={{ justifyContent: "space-between" }}>
        <T v="small" c={color.ink2} style={{ flex: 1 }}>{o.window ? windowText(o.window) : o.when === "today" ? "Later today" : "Wants someone now"}</T>
        <T v="strong">You get {money(o.price?.you_get)}</T>
      </Row>
    </Pressable>
  );
}

export default function Jobs() {
  const { tradie: t, me, ready, setMe, refresh: refreshMe } = useTradie();
  const { feed, offline, refresh } = useFeed();
  const router = useRouter(), toast = useToast();
  const [alerts, setAlerts] = useState<AlertState>("unavailable"), [busy, setBusy] = useState(false);
  useFocusEffect(useCallback(() => { alertState().then(setAlerts).catch(() => {}); }, []));

  async function payouts() { setBusy(true); try { setMe(await setUpPayouts()); } catch (e) { toast("That didn't work", message(e)); } setBusy(false); }
  async function withdraw(id: string) {
    if (!(await ask("Withdraw this offer?", "The customer won't be able to choose you for this job.", "Withdraw", true))) return;
    try { await post(`tradie/offers/${id}/withdraw`); await refresh(); toast("Offer withdrawn", "You're still online."); } catch (e) { toast("That didn't work", message(e)); }
  }
  const s = me.stats, job = feed?.job;
  return (
    <Page top onRefresh={() => Promise.all([refreshMe(), ready ? refresh() : null])} gap={18}>
      <Row gap={8}><Logo height={22} /><T v="strong" c={color.muted}>Pro</T></Row>
      {offline ? <Banner tone="warn" icon="cloud-offline-outline" title="No connection" text="You won't see new jobs until your signal is back. Trying again." /> : null}
      {job ? (
        <Pressable accessibilityRole="button" onPress={() => { buzz.tap(); router.push("/job"); }} style={({ pressed }) => ({ backgroundColor: pressed ? color.bluePressed : color.blue, borderRadius: radius.lg, padding: 20, gap: 6 })}>
          <Row style={{ justifyContent: "space-between" }}><T v="small" c="#D6E0FF">Current job</T><Icon name="arrow-forward" c="#fff" /></Row>
          <T v="title" c="#fff" accessibilityRole="text">{job.address || job.suburb}</T>
          <T c="#fff">{job.issue}</T>
          <T v="strong" c="#fff" style={{ marginTop: 6 }}>{statusWord[job.status]}{job.arrive_by && job.status !== "arrived" ? `. Arrive by ${time(job.arrive_by)}` : ""}</T>
        </Pressable>
      ) : null}
      <OnlineCard />
      {!t.payouts_enabled ? <Banner icon="card-outline" busy={busy} title={t.has_stripe ? "Finish setting up payouts" : "Set up payouts"} text={t.status === "active" ? "You're approved. Add your bank details and you can start taking jobs." : "About 5 minutes with Stripe, our payments partner."} onPress={payouts} /> : null}
      {t.status !== "active" ? <Banner tone="plain" icon="time-outline" title="Waiting on approval" text="We're reviewing your application. See your checklist." onPress={() => router.push("/setup")} /> : null}
      {ready && (alerts === "ask" || alerts === "blocked") ? (
        <Banner icon="notifications-outline" title="Turn on job alerts" text={alerts === "ask" ? "So new jobs reach you when the app is closed. You have 2 minutes to answer." : "Alerts are off in your phone's settings. Tap to open them."}
          onPress={() => (alerts === "ask" ? turnOnAlerts().then(setAlerts).catch((e) => toast("That didn't work", message(e))) : Linking.openSettings())} />
      ) : null}
      {feed?.offers.length ? <Section title={feed.offers.length > 1 ? `${feed.offers.length} new jobs` : "New job"}>{feed.offers.map((o) => <NewJob key={o.id} o={o} />)}</Section> : null}
      {feed?.sent.length ? <Section title="Offers you've sent" gap={0}>
        {feed.sent.map((o, i) => <Line key={o.job_id} last={i === feed.sent.length - 1} title={o.issue} note={`${o.suburb}, ${o.eta_min} min. You get ${money(o.you_get)}`} right={<Btn small kind="link" label="Withdraw" onPress={() => withdraw(o.job_id)} />} />)}
      </Section> : null}
      <Stats items={[[money(Math.round(s?.today || 0)), "Today"], [money(Math.round(s?.pending || 0)), "On its way"], [`${s?.on_time ?? 100}%`, "On time"]]} />
      {feed?.waiting.length ? <Section title="Waiting on customers" gap={0}>
        {feed.waiting.map((j, i) => <Line key={j.id} last={i === feed.waiting.length - 1} title={j.issue} note={`${j.suburb}. ${j.status === "disputed" ? "The customer reported a problem. We'll be in touch." : "They still need to confirm."}`} value={money(j.late ? 0 : j.you_get)} />)}
      </Section> : null}
      {!ready ? null : !feed ? <Tag label="Checking for jobs" /> : null}
    </Page>
  );
}

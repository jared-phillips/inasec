import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { message, post } from "@/lib/api";
import { clock, etaLabel, money, time, tradeLabel, windowText } from "@/lib/format";
import type { OpenJob } from "@/lib/types";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { Btn, buzz, color, font, Loading, Page, radius, Row, T, useToast } from "@/ui";

const ETAS = [20, 30, 45, 60, 90, 120, 180, 240];

function Ring({ left, total }: { left: number; total: number }) {
  const r = 34, c = 2 * Math.PI * r, tone = left < 30 ? "#FF7A62" : color.blueOnInk;
  return (
    <View accessible accessibilityLabel={`${left} seconds left to answer`} style={{ width: 78, height: 78, alignItems: "center", justifyContent: "center" }}>
      <Svg width={78} height={78} style={{ position: "absolute", transform: [{ rotate: "-90deg" }] }}>
        <Circle cx={39} cy={39} r={r} stroke={color.ink700} strokeWidth={6} fill="none" />
        <Circle cx={39} cy={39} r={r} stroke={tone} strokeWidth={6} fill="none" strokeLinecap="round" strokeDasharray={`${c}`} strokeDashoffset={c * (1 - Math.min(1, left / total))} />
      </Svg>
      <Text allowFontScaling={false} style={{ fontFamily: font.bold, fontSize: 19, color: "#fff", fontVariant: ["tabular-nums"] }}>{clock(left)}</Text>
    </View>
  );
}

/* Two minutes to answer, often one-handed. What it is, where, what you'd be paid, when you can be there. */
export default function Offer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { config } = useTradie();
  const { feed, now, refresh } = useFeed();
  const router = useRouter(), toast = useToast();
  const live = feed?.offers.find((o) => o.id === id);
  const kept = useRef<OpenJob | undefined>(undefined);
  if (live) kept.current = live;
  const o = kept.current;
  const [eta, setEta] = useState(30), [busy, setBusy] = useState(false), [sending, setSending] = useState(false);
  const left = o ? Math.max(0, Math.round((o.expires_at - now) / 1000)) : 0;
  const leaving = useRef(false);
  const leave = () => { if (leaving.current) return; leaving.current = true; if (router.canGoBack()) router.back(); else router.replace("/"); };

  // It ran out, or someone else filled it, while this was open.
  useEffect(() => {
    if (!feed || sending || leaving.current) return;
    if (!live || left <= 0) { toast(o && left <= 0 ? "Time's up" : "Job no longer available", o && left <= 0 ? "You're still online for the next one." : "It closed, or another tradie filled it."); leave(); }
  });

  if (!o) return <Loading />;
  const open = ETAS.filter((m) => o.closes_in_min == null || m <= o.closes_in_min);
  const pick = open.includes(eta) ? eta : open[open.length - 1];
  async function send() {
    setBusy(true); setSending(true);
    try {
      await post(`tradie/offers/${id}`, o!.window ? {} : { eta_min: pick });
      buzz.good(); toast("Offer sent", `${o!.customer_name || "The customer"} is choosing from up to ${config.rules.max_offers} offers.`);
      await refresh().catch(() => {}); leave();
    } catch (e) { toast("That didn't work", message(e)); setSending(false); setBusy(false); refresh().catch(() => {}); }
  }
  async function pass() { setSending(true); leave(); await post(`tradie/offers/${id}/pass`).catch(() => {}); refresh().catch(() => {}); }

  return (
    <>
      <StatusBar style="light" />
      <Page top dark gap={24} foot={<><Btn label="Pass" kind="onInk" big style={{ flex: 1 }} disabled={busy} onPress={pass} /><Btn label="Send offer" big style={{ flex: 2 }} busy={busy} disabled={!o.window && !open.length} onPress={send} /></>}>
        <Row style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <View style={{ flex: 1, gap: 4 }}>
            <T c={color.onInkMuted}>New {tradeLabel(config, o.trade).toLowerCase()} job</T>
            <T v="display" c="#fff">{o.issue}</T>
          </View>
          <Ring left={left} total={config.rules.offer_window_sec} />
        </Row>
        <View style={{ gap: 4 }}>
          <T v="heading" c="#fff" accessibilityRole="text">{o.suburb}</T>
          <T c={color.onInkMuted}>{o.window ? `Wants you ${windowText(o.window)}` : o.when === "today" ? "Later today" : "Wants someone now"}</T>
        </View>
        {o.description ? <T c="#fff" style={{ borderLeftWidth: 3, borderLeftColor: color.blueOnInk, paddingLeft: 14 }}>{o.description}</T> : null}
        <View style={{ backgroundColor: color.ink700, borderRadius: radius.md, padding: 18, gap: 2 }}>
          <T v="small" c={color.onInkMuted}>You get</T>
          <T v="display" c="#fff" accessibilityRole="text" style={{ fontSize: 40, lineHeight: 46, fontVariant: ["tabular-nums"] }}>{money(o.price?.you_get)}</T>
          <T v="small" c={color.onInkMuted}>Customer pays {money(o.price?.price)} for the call-out, {(o.price?.label || "standard").toLowerCase()} rate. Repair work is extra and yours.</T>
        </View>
        {o.window ? null : (
          <View style={{ gap: 12 }} accessibilityRole="radiogroup">
            <T v="heading" c="#fff">How soon can you be there?</T>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {open.map((m) => {
                const on = m === pick;
                return (
                  <Pressable key={m} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${etaLabel(m)}, by ${time(now + m * 60000)}`} onPress={() => { buzz.tap(); setEta(m); }}
                    style={{ width: "23%", flexGrow: 1, minHeight: 62, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: on ? "#fff" : color.ink700 }}>
                    <Text maxFontSizeMultiplier={1.2} style={{ fontFamily: font.bold, fontSize: 17, color: on ? color.ink : "#fff" }}>{etaLabel(m)}</Text>
                    <Text maxFontSizeMultiplier={1.2} style={{ fontFamily: font.regular, fontSize: 13, color: on ? color.muted : color.onInkMuted }}>by {time(now + m * 60000)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}
        <T v="small" c={color.onInkMuted}>Your licence number goes with the offer. If you're more than {config.rules.late_grace_min} minutes late, the call-out isn't paid to you.</T>
      </Page>
    </>
  );
}

import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { message } from "@/lib/api";
import { day, longDate, money } from "@/lib/format";
import { useLoad } from "@/lib/load";
import { openStripeDashboard } from "@/lib/payouts";
import type { Earnings as Data } from "@/lib/types";
import { useTradie } from "@/state/session";
import { Btn, color, Empty, Failed, Line, Loading, Page, Row, Section, T, Tag, useToast } from "@/ui";

const TAG: Record<string, [string, "plain" | "ok" | "warn" | "blue"]> = {
  pending: ["On its way", "blue"], held: ["On hold", "warn"], released: ["Paid", "ok"], forfeited: ["Not paid, late", "warn"], failed: ["Payout problem", "warn"], reversed: ["Refunded", "warn"],
};
const KIND: Record<string, string> = { call_out: "Call-out", quote: "Extra work", cancel_fee: "Cancellation" };

export default function Earnings() {
  const { tradie } = useTradie();
  const { data: e, error, load } = useLoad<Data>("tradie/earnings");
  const router = useRouter(), toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!e) return error ? <Failed text={error} retry={load} /> : <Loading />;
  const cell = (label: string, n: number) => <View style={{ flex: 1, gap: 2 }}><T v="small" c={color.onInkMuted}>{label}</T><T v="heading" c="#fff" accessibilityRole="text" style={{ fontVariant: ["tabular-nums"] }}>{money(n)}</T></View>;
  return (
    <Page top onRefresh={load}>
      <T v="display">Earnings</T>
      <View style={{ backgroundColor: color.ink, borderRadius: 22, padding: 20, gap: 20 }}>
        <View style={{ gap: 2 }}><T c={color.onInkMuted}>On its way to you</T><T v="display" c="#fff" accessibilityRole="text" style={{ fontSize: 42, lineHeight: 48, fontVariant: ["tabular-nums"] }}>{money(e.totals.pending)}</T></View>
        <Row gap={12}>{cell("Last 7 days", e.totals.week)}{cell("This month", e.totals.month)}{cell("All time", e.totals.all_time)}</Row>
      </View>
      <View>
        {tradie.has_stripe ? <Line icon="card-outline" title="Bank details and payouts" note="Opens your Stripe dashboard" right={busy ? <Tag label="Opening" /> : undefined}
          onPress={async () => { setBusy(true); try { await openStripeDashboard(); } catch (x) { toast("That didn't work", message(x)); } setBusy(false); }} /> : null}
        <Line icon="list-outline" title="Your jobs" note="Everything you've been booked for" onPress={() => router.push("/history")} last />
      </View>
      <Section title="Payouts" gap={0}>
        {e.payouts.length ? e.payouts.map((p, i) => {
          const [label, tone] = TAG[p.status] || [p.status, "plain"];
          return <Line key={p.id} last={i === e.payouts.length - 1} title={p.issue}
            note={`${KIND[p.kind] || p.kind}, ${day(p.created_at)}. ${p.suburb}${p.status === "pending" && p.release_after ? `. Pays by ${day(p.release_after)} if not confirmed sooner` : ""}${p.note ? `. ${p.note}` : ""}`}
            right={<View style={{ alignItems: "flex-end", gap: 5 }}><T v="strong" style={{ fontVariant: ["tabular-nums"] }}>{money(p.amount)}</T><Tag label={label} tone={tone} /></View>} />;
        }) : <Empty icon="wallet-outline" title="No payouts yet" text="Go online to get your first job. You'll see what you're owed here as soon as it's done." />}
      </Section>
      <T v="small" c={color.muted}>{e.saas_free_until ? `No subscription fee until ${longDate(e.saas_free_until)}. ` : ""}These are the call-outs paid through InaSec, after our share. Repair work is paid to you directly.</T>
      {!e.payouts_enabled ? <Btn kind="quiet" label="Set up payouts" onPress={() => router.push("/setup")} /> : null}
    </Page>
  );
}

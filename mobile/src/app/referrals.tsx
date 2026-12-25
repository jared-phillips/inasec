import { Share, View } from "react-native";
import { SITE } from "@/lib/api";
import { useLoad } from "@/lib/load";
import type { Referrals as Data } from "@/lib/types";
import { Btn, color, Empty, Failed, Line, Loading, Page, Section, T, Tag } from "@/ui";

export default function Referrals() {
  const { data: d, error, load } = useLoad<Data>("tradie/referrals");
  if (!d) return error ? <Failed text={error} retry={load} /> : <Loading />;
  const share = () => Share.share({ message: `I'm taking emergency jobs through InaSec. No lead fees. Use my code ${d.code} when you apply: ${SITE}/tradies.html` }).catch(() => {});
  const got = d.per_reward - d.next_in;
  return (
    <Page onRefresh={load}>
      <View style={{ gap: 6 }}><T v="title">{d.reward_days} days free for every {d.per_reward} tradies you bring</T><T c={color.ink2}>They use your code when they apply. It counts once they're approved.</T></View>
      <View style={{ backgroundColor: color.ink, borderRadius: 22, padding: 22, gap: 18 }}>
        <View style={{ gap: 4 }}><T v="small" c={color.onInkMuted}>Your code</T><T v="display" c="#fff" selectable accessibilityRole="text" style={{ letterSpacing: 1.5 }}>{d.code}</T></View>
        <Btn label="Share your code" icon="share-outline" onPress={share} />
      </View>
      <View style={{ gap: 8 }} accessible accessibilityLabel={`${got} of ${d.per_reward} towards your next reward`}>
        <View style={{ flexDirection: "row", gap: 6 }}>{Array.from({ length: d.per_reward }, (_, i) => <View key={i} style={{ flex: 1, height: 10, borderRadius: 5, backgroundColor: i < got ? color.blue : color.concrete2 }} />)}</View>
        <T v="small" c={color.muted}>{d.next_in} more approved to earn {d.reward_days} days.{d.free_months ? ` You've earned this ${d.free_months} time${d.free_months > 1 ? "s" : ""}.` : ""}</T>
      </View>
      {d.referrals.length ? <Section title="Tradies who used your code" gap={0}>{d.referrals.map((r, i) => <Line key={r.id} last={i === d.referrals.length - 1} title={r.business_name} right={<Tag label={r.counted ? "Approved" : "Applied"} tone={r.counted ? "ok" : "plain"} />} />)}</Section>
        : <Empty icon="people-outline" title="Nobody yet" text="Know a good sparky or plumber? Send them your code." />}
    </Page>
  );
}

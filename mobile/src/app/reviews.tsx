import { useState } from "react";
import { View } from "react-native";
import { message, post } from "@/lib/api";
import { day } from "@/lib/format";
import { useLoad } from "@/lib/load";
import type { Reviews as Data } from "@/lib/types";
import { Btn, color, Empty, Failed, Field, Icon, Loading, Page, Row, Stars, T, useToast } from "@/ui";

export default function Reviews() {
  const { data: d, error, load } = useLoad<Data>("tradie/reviews");
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null), [reply, setReply] = useState(""), [busy, setBusy] = useState(false);
  if (!d) return error ? <Failed text={error} retry={load} /> : <Loading />;
  if (!d.reviews.length) return <Page onRefresh={load}><Empty icon="star-outline" title="No reviews yet" text="Customers rate you when they confirm a job. You can reply once to each review." /></Page>;
  const top = Math.max(1, ...d.counts.map((c) => c.n));
  async function send(id: string) {
    setBusy(true);
    try { await post(`tradie/reviews/${id}/reply`, { reply }); setOpen(null); setReply(""); await load(); toast("Reply posted", "The customer can see it."); } catch (e) { toast("Not posted", message(e)); }
    setBusy(false);
  }
  return (
    <Page onRefresh={load} gap={24}>
      <Row gap={24}>
        <View style={{ gap: 4 }}>
          <T v="display" accessibilityRole="text" style={{ fontSize: 48, lineHeight: 52 }}>{d.rating?.toFixed(1) ?? "–"}</T>
          <T v="small" c={color.muted}>{d.rating_count} rating{d.rating_count === 1 ? "" : "s"}</T>
          {d.google_rating ? <T v="small" c={color.muted}>Google {d.google_rating.toFixed(1)} ({d.google_count})</T> : null}
        </View>
        <View style={{ flex: 1, gap: 5 }}>{[...d.counts].reverse().map((c) => (
          <Row key={c.stars} gap={8}><T v="small" c={color.muted} style={{ width: 12 }}>{c.stars}</T><View style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: color.concrete }}><View style={{ width: `${(c.n / top) * 100}%`, height: 8, borderRadius: 4, backgroundColor: color.blue }} /></View></Row>
        ))}</View>
      </Row>
      {d.reviews.map((r) => (
        <View key={r.job_id} style={{ gap: 8, borderTopWidth: 1, borderTopColor: color.line, paddingTop: 18 }}>
          <Row style={{ justifyContent: "space-between" }}><Stars n={r.rating} /><T v="small" c={color.muted}>{day(r.at)}</T></Row>
          {r.review ? <T>{r.review}</T> : <T c={color.muted}>No written review.</T>}
          <T v="small" c={color.muted}>{r.issue}, {r.postcode}</T>
          {r.reply ? <Row gap={10} style={{ alignItems: "flex-start", backgroundColor: color.concrete, borderRadius: 14, padding: 14 }}><Icon name="return-down-forward-outline" size={18} c={color.muted} /><View style={{ flex: 1 }}><T v="small" c={color.muted}>You replied</T><T>{r.reply}</T></View></Row>
            : open === r.job_id ? <View style={{ gap: 10 }}>
              <Field label="Your reply" value={reply} onChangeText={setReply} multiline maxLength={600} autoFocus hint="The customer can see this. You can only reply once, and can't edit it." />
              <Row gap={10}><Btn small kind="quiet" label="Cancel" style={{ flex: 1 }} onPress={() => setOpen(null)} /><Btn small label="Post reply" style={{ flex: 1 }} busy={busy} disabled={!reply.trim()} onPress={() => send(r.job_id)} /></Row>
            </View> : r.review ? <Btn small kind="quiet" label="Reply" style={{ alignSelf: "flex-start" }} onPress={() => { setOpen(r.job_id); setReply(""); }} /> : null}
        </View>
      ))}
    </Page>
  );
}

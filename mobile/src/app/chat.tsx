import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { message, post } from "@/lib/api";
import { useMessages } from "@/lib/chat";
import { time } from "@/lib/format";
import { remember } from "@/lib/store";
import type { Messages } from "@/lib/types";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { buzz, color, Empty, font, Icon, Loading, T, useToast } from "@/ui";

export default function Chat() {
  const { feed } = useFeed();
  const { config } = useTradie();
  const inset = useSafeAreaInsets(), toast = useToast();
  const [job] = useState(feed?.job);   // stays on this job even if it closes while the chat is open
  const { data, setData } = useMessages(job?.id);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const list = data?.messages ?? [], lastId = list[list.length - 1]?.id;
  useEffect(() => { if (job && lastId) remember(`seen.${job.id}`, lastId); }, [job, lastId]);

  const who = job?.customer_name || "the customer";
  async function send() {
    const body = text.trim();
    if (!body || busy || !job) return;
    setBusy(true); buzz.tap();
    try { setData(await post<Messages>(`tradie/jobs/${job.id}/messages`, { body })); setText(""); } catch (e) { toast("Not sent", message(e)); }
    setBusy(false);
  }
  if (!job) return <Empty icon="chatbubbles-outline" title="No job right now" text="You can message a customer once they've booked you." />;
  if (!data) return <Loading />;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.paper }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={inset.top + 44}>
      <Stack.Screen options={{ title: job.customer_name || "Messages" }} />
      {list.length ? <FlatList inverted data={[...list].reverse()} keyExtractor={(m) => String(m.id)} keyboardDismissMode="interactive" contentContainerStyle={{ padding: 16, gap: 8 }}
        renderItem={({ item: m }) => {
          if (m.from === "system") return <T v="small" c={color.muted} style={{ textAlign: "center", paddingVertical: 6 }}>{m.body}</T>;
          const mine = m.from === "tradie";
          return (
            <View style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "82%", gap: 3 }}>
              <View style={{ backgroundColor: mine ? color.blue : color.concrete, borderRadius: 20, borderBottomRightRadius: mine ? 6 : 20, borderBottomLeftRadius: mine ? 20 : 6, paddingHorizontal: 15, paddingVertical: 10 }}><T c={mine ? "#fff" : color.ink}>{m.body}</T></View>
              <T v="small" c={color.muted} style={{ alignSelf: mine ? "flex-end" : "flex-start", fontSize: 12, marginHorizontal: 6 }}>{time(m.at)}{m.via === "sms" ? ", by text" : ""}</T>
            </View>
          );
        }} /> : <View style={{ flex: 1, justifyContent: "center" }}><Empty icon="chatbubbles-outline" title={`Message ${who}`} text="Let them know you're on the way, or ask anything you need before you arrive." /></View>}
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: Math.max(inset.bottom, 12), gap: 8 }}>
        <T v="small" c={color.muted} style={{ textAlign: "center" }}>{data.open ? `Your number stays private. They get this as a text too${data.texts_reply ? ", and can reply by text" : ""}.` : "Messages for this job have closed."}</T>
        {data.open ? (
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
            <TextInput accessibilityLabel="Message" value={text} onChangeText={setText} multiline maxLength={config.rules.max_message} placeholder="Type a message" placeholderTextColor="#8A93A0"
              style={{ flex: 1, maxHeight: 130, minHeight: 48, borderRadius: 24, borderWidth: 1.5, borderColor: color.line, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 12, fontFamily: font.regular, fontSize: 16, color: color.ink }} />
            <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!text.trim() || busy} onPress={send} style={{ width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: text.trim() && !busy ? color.blue : "#B9C6F2" }}><Icon name="arrow-up" c="#fff" size={24} /></Pressable>
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

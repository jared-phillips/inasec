import { useState } from "react";
import { View } from "react-native";
import { message, post } from "@/lib/api";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { ask, Btn, color, Line, Page, T, useToast } from "@/ui";

export default function CloseAccount() {
  const { signOut, config } = useTradie();
  const { feed } = useFeed();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function close() {
    if (!(await ask("Close your account?", "You'll stop getting jobs straight away.", "Close account", true))) return;
    setBusy(true);
    try { await post("tradie/close-account", { confirm: true }); await signOut(); toast("Account closed", "Thanks for working with us."); }
    catch (e) { toast("That didn't work", message(e)); setBusy(false); }
  }
  return (
    <Page foot={<Btn kind="danger" label="Close my account" style={{ flex: 1 }} busy={busy} disabled={!!feed?.job} onPress={close} />}>
      <T v="title">Before you go</T>
      <View>
        <Line icon="flash-off-outline" title="Jobs stop now" note="You go offline and any offers you've sent are withdrawn." />
        <Line icon="wallet-outline" title="You still get paid" note="Money you're already owed goes to your bank as normal." />
        <Line icon="trash-outline" title="We delete your ID now" note="Job, payment and licence records are kept only as long as the law and our privacy policy require." last />
      </View>
      {feed?.job ? <T c={color.warn}>Finish or hand back your current job first.</T> : null}
      <T v="small" c={color.muted}>Changed your mind later? Email {config.tradie_email}.</T>
    </Page>
  );
}

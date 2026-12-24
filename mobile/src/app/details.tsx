import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { http, message } from "@/lib/api";
import type { Me } from "@/lib/types";
import { useTradie } from "@/state/session";
import { Btn, Chips, color, Field, Line, Page, T, useToast } from "@/ui";

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]].map(([id, label]) => ({ id, label }));

export default function Details() {
  const { tradie: t, me, config, setMe } = useTradie();
  const router = useRouter(), toast = useToast();
  const [trades, setTrades] = useState(t.trades), [days, setDays] = useState(t.work_days ?? []), [vehicle, setVehicle] = useState(t.vehicle ?? ""), [email, setEmail] = useState(t.email);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  async function save() {
    if (!trades.length) return setError("Choose at least one trade.");
    setBusy(true); setError(null);
    try { setMe(await http<Me>("PATCH", "tradie/me", { trades, work_days: days, vehicle, email })); toast("Saved"); router.back(); } catch (e) { setError(message(e)); }
    setBusy(false);
  }
  return (
    <Page foot={<View style={{ flex: 1, gap: 10 }}>{error ? <T v="small" c={color.warn}>{error}</T> : null}<Btn label="Save changes" busy={busy} onPress={save} /></View>}>
      <Chips label="Your trades" multi options={config.trades} value={trades} onChange={setTrades} />
      <Chips label="Days you usually work" multi options={DAYS} value={days} onChange={setDays} hint="For planning. You still choose by going online." />
      <Field label="Vehicle and rego" value={vehicle} onChangeText={setVehicle} hint="Shown to customers so they know who's pulling up." />
      <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
      <View>
        <Line title="Mobile" value={me.phone.replace(/^\+61(\d{3})(\d{3})(\d{3})$/, "0$1 $2 $3")} />
        <Line title="ABN" value={t.abn} />
        <Line title="Licence number" value={t.licence_number} last />
        <T v="small" c={color.muted}>To change your name, mobile, ABN or licence number, email {config.tradie_email}.</T>
      </View>
    </Page>
  );
}

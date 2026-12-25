import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { http, message } from "@/lib/api";
import { money, suburbName, tradeLabel } from "@/lib/format";
import { useLoad } from "@/lib/load";
import type { Me, Territory } from "@/lib/types";
import { useTradie } from "@/state/session";
import { Btn, Chips, color, Empty, Failed, Line, Loading, Page, Section, T, Tag, useToast } from "@/ui";

/* With exclusive territories, jobs follow the postcodes a tradie holds. Without them, the postcodes they choose. */
export default function Area() {
  const { config } = useTradie();
  return config.exclusive_territories ? <Held /> : <Choose />;
}
function Held() {
  const { config } = useTradie();
  const { data, error, load } = useLoad<{ territories: Territory[]; monthly: number }>("tradie/territories");
  if (!data) return error ? <Failed text={error} retry={load} /> : <Loading />;
  const list = data.territories.filter((z) => z.status !== "cancelled");
  return (
    <Page onRefresh={load}>
      <T c={color.ink2}>You get the emergency jobs for your trade in every postcode you hold. The first tradie and any backups are all sent the job at the same time.</T>
      {list.length ? <Section title="Postcodes you hold" gap={0}>
        {list.map((z, i) => <Line key={z.id} last={i === list.length - 1} title={`${z.suburb || suburbName(config, z.postcode)} ${z.postcode}`} note={`${tradeLabel(config, z.trade)}. ${z.monthly_fee ? `${money(z.monthly_fee)} a month` : "No monthly fee"}`}
          right={<Tag label={z.status === "active" ? (z.tier === "primary" ? "Primary" : "Backup") : "Paused"} tone={z.status === "active" ? "blue" : "plain"} />} />)}
      </Section> : <Empty icon="map-outline" title="No postcodes yet" text="You need at least one to get jobs. Get in touch and we'll set yours up." />}
      <View><Btn kind="quiet" label={list.length ? "Ask about more postcodes" : "Ask for a postcode"} onPress={() => { Linking.openURL(`mailto:${config.tradie_email}?subject=${encodeURIComponent("Postcodes on InaSec")}`).catch(() => {}); }} /></View>
    </Page>
  );
}
function Choose() {
  const { config, tradie: t, setMe } = useTradie();
  const toast = useToast();
  const all = config.postcodes.map((p) => p.postcode);
  const [v, setV] = useState(t.postcodes.length ? t.postcodes : all), [busy, setBusy] = useState(false);
  useEffect(() => { setV(t.postcodes.length ? t.postcodes : all); }, [t.postcodes]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    setBusy(true);
    try { setMe(await http<Me>("PATCH", "tradie/me", { postcodes: v.length === all.length ? [] : v })); toast("Saved"); } catch (e) { toast("That didn't work", message(e)); }
    setBusy(false);
  }
  return (
    <Page foot={<Btn label="Save changes" style={{ flex: 1 }} busy={busy} disabled={!v.length} onPress={save} />}>
      <Chips label="Postcodes you'll travel to" multi options={config.postcodes.map((p) => ({ id: p.postcode, label: `${p.name} ${p.postcode}` }))} value={v} onChange={setV} hint={v.length ? undefined : "Choose at least one."} />
    </Page>
  );
}

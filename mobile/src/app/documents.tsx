import { useState } from "react";
import { View } from "react-native";
import { http, message } from "@/lib/api";
import { dateError, dateMask, isoToTyped } from "@/lib/format";
import type { DocKind, Me } from "@/lib/types";
import { useTradie } from "@/state/session";
import { Banner, Btn, color, Field, Page, Section, T, useToast } from "@/ui";
import { DocRow } from "@/ui/DocRow";

export default function Documents() {
  const { tradie: t, setMe } = useTradie();
  const toast = useToast();
  const [lic, setLic] = useState(isoToTyped(t.licence_expiry)), [ins, setIns] = useState(isoToTyped(t.insurance_expiry)), [busy, setBusy] = useState(false);
  const have = (k: DocKind) => (t.docs_received ?? []).includes(k);
  const changed = lic !== isoToTyped(t.licence_expiry) || ins !== isoToTyped(t.insurance_expiry);
  async function save() {
    if (dateError(lic) || dateError(ins)) return;
    setBusy(true);
    try { setMe(await http<Me>("PATCH", "tradie/me", { licence_expiry: lic || null, insurance_expiry: ins || null })); toast("Dates saved"); } catch (e) { toast("That didn't work", message(e)); }
    setBusy(false);
  }
  const date = (label: string, v: string, set: (v: string) => void) => <Field label={label} value={v} onChangeText={(x) => set(dateMask(x))} placeholder="DD/MM/YYYY" keyboardType="number-pad" error={v.length === 10 ? dateError(v) : null} />;
  return (
    <Page gap={28} foot={changed ? <Btn label="Save dates" style={{ flex: 1 }} busy={busy} disabled={!!(dateError(lic) || dateError(ins))} onPress={save} /> : undefined}>
      <Section title="Trade licence"><DocRow kind="licence" have={have("licence")} />{date("Licence expiry", lic, setLic)}</Section>
      <Section title="Insurance"><DocRow kind="insurance" have={have("insurance")} />{date("Insurance expiry", ins, setIns)}</Section>
      {t.id_check === "Passed"
        ? <Banner tone="plain" icon="checkmark-circle-outline" title="Photo ID checked" text="It passed. We don't need it again." />
        : <Section title="Photo ID">
          {t.id_check === "Failed" ? <Banner tone="warn" icon="alert-circle-outline" title="Your photo ID didn't pass" text="Upload a clear, current photo and we'll check it again." /> : null}
          <DocRow kind="id" have={have("id") && t.id_check !== "Failed"} />
        </Section>}
      <View><T v="small" c={color.muted}>Documents go straight to private storage in Sydney. Only the InaSec team member checking them can open them, and each time is logged.</T></View>
    </Page>
  );
}

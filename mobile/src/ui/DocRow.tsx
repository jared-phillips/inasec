import { useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Alert, Platform, Pressable, View } from "react-native";
import { http, message } from "@/lib/api";
import { pickFile, pickPhoto, uploadDocument, type Picked } from "@/lib/upload";
import type { DocKind, Me } from "@/lib/types";
import { useSession } from "@/state/session";
import { buzz, color, Icon, radius, T } from "./index";

export const DOCS: Record<DocKind, { label: string; note: string }> = {
  licence: { label: "Trade licence", note: "Photo or PDF, both sides if it has two" },
  insurance: { label: "Certificate of currency", note: "Your public liability insurance" },
  id: { label: "Photo ID", note: "Deleted once we've checked it, within 30 days at most" },
};

type Source = "camera" | "library" | "file";
function chooseSource(title: string): Promise<Source | null> {
  if (Platform.OS === "web") return Promise.resolve("file");
  const picks: [string, Source][] = [["Take a photo", "camera"], ["Choose a photo", "library"], ["Choose a file", "file"]];
  return new Promise((r) => {
    if (Platform.OS === "ios") ActionSheetIOS.showActionSheetWithOptions({ title, options: [...picks.map((p) => p[0]), "Cancel"], cancelButtonIndex: 3 }, (i) => r(picks[i]?.[1] ?? null));
    else Alert.alert(title, undefined, picks.map(([text, v]) => ({ text, onPress: () => r(v) })), { cancelable: true, onDismiss: () => r(null) });   // Android alerts hold three buttons; tap outside to cancel
  });
}

/* One document: pick it, upload it straight to private storage, and tell the server it arrived. */
export function DocRow({ kind, have, onDone }: { kind: DocKind; have: boolean; onDone?: () => void }) {
  const { tradie, setMe } = useSession();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  async function go() {
    setError(null);
    const from = await chooseSource(DOCS[kind].label);
    if (!from) return;
    try {
      const f: Picked | null = from === "file" ? await pickFile() : await pickPhoto(from);
      if (!f) return;
      setBusy(true);
      await uploadDocument(kind, f);
      if (tradie) setMe(await http<Me>("PATCH", "tradie/me", { docs_received: [...new Set([...(tradie.docs_received || []), kind])] }));
      buzz.good(); onDone?.();
    } catch (e) { setError(message(e)); }
    setBusy(false);
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${DOCS[kind].label}. ${have ? "Uploaded. Tap to replace" : "Tap to upload"}`} disabled={busy} onPress={() => { buzz.tap(); go(); }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: radius.md, borderWidth: 1.5, borderStyle: have ? "solid" : "dashed", borderColor: error ? color.warn : have ? color.line : "#B9B3A7", opacity: pressed ? 0.6 : 1 })}>
      {busy ? <ActivityIndicator color={color.blue} /> : <Icon name={have ? "checkmark-circle" : "cloud-upload-outline"} size={24} c={have ? color.ok : color.blue} />}
      <View style={{ flex: 1, gap: 2 }}>
        <T v="strong">{DOCS[kind].label}</T>
        <T v="small" c={error ? color.warn : color.muted}>{error || (busy ? "Uploading" : have ? "Uploaded securely" : DOCS[kind].note)}</T>
      </View>
      <T v="strong" c={color.blue}>{busy ? "" : have ? "Replace" : "Upload"}</T>
    </Pressable>
  );
}

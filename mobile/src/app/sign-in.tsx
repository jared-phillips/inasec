import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { ApiError, message, post } from "@/lib/api";
import { useSession } from "@/state/session";
import { Btn, color, Field, font, Page, radius, T } from "@/ui";

const e164 = (v: string) => {
  const d = v.replace(/[^\d+]/g, "");
  return /^\+614\d{8}$/.test(d) ? d : /^04\d{8}$/.test(d) ? "+61" + d.slice(1) : /^614\d{8}$/.test(d) ? "+" + d : null;
};

export default function SignIn() {
  const { signedIn } = useSession();
  const [phone, setPhone] = useState(""), [sentTo, setSentTo] = useState<string | null>(null), [code, setCode] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [wait, setWait] = useState(0);
  const checking = useRef(false);
  useEffect(() => { if (!wait) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);

  async function send() {
    const n = e164(phone);
    if (!n) return setError("Enter an Australian mobile, like 0400 000 000.");
    setBusy(true); setError(null); setCode("");
    try {
      const r = await post<{ dev_code?: string }>("auth/start", { phone: n });
      setSentTo(n); setWait(30);
      if (r.dev_code) setCode(r.dev_code);   // only when the server has no SMS provider (local development)
    } catch (e) { setError(message(e)); }
    setBusy(false);
  }
  async function verify(c = code) {
    if (c.length !== 6 || checking.current) return;
    checking.current = true; setBusy(true); setError(null);
    try {
      const r = await post<{ token: string }>("auth/verify", { phone: sentTo, code: c });
      await signedIn(r.token);
    } catch (e) {
      setError(message(e)); setCode("");
      if (e instanceof ApiError && ["code_expired", "no_code", "too_many"].includes(e.code)) setSentTo(null);
    }
    checking.current = false; setBusy(false);
  }

  if (!sentTo) return (
    <Page foot={<Btn label="Text me a code" style={{ flex: 1 }} busy={busy} onPress={send} />}>
      <View style={{ gap: 6 }}><T v="title">What's your mobile?</T><T c={color.muted}>Use the one you'll take jobs on. We'll text you a 6-digit code.</T></View>
      <Field label="Mobile" value={phone} onChangeText={setPhone} error={error} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" placeholder="0400 000 000" autoFocus onSubmitEditing={send} />
    </Page>
  );
  return (
    <Page foot={<Btn label="Continue" style={{ flex: 1 }} busy={busy} disabled={code.length !== 6} onPress={() => verify()} />}>
      <View style={{ gap: 6 }}><T v="title">Enter the code</T><T c={color.muted}>We texted it to {sentTo.replace(/^\+61(\d{3})(\d{3})(\d{3})$/, "0$1 $2 $3")}.</T></View>
      <TextInput accessibilityLabel="6-digit code" value={code} autoFocus keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} placeholder="000000" placeholderTextColor="#C5CBD3"
        onChangeText={(v) => { const d = v.replace(/\D/g, ""); setCode(d); if (d.length === 6) verify(d); }}
        style={{ fontFamily: font.bold, fontSize: 34, letterSpacing: 10, textAlign: "center", minHeight: 76, borderRadius: radius.md, borderWidth: 1.5, borderColor: error ? color.warn : color.line, color: color.ink }} />
      {error ? <T v="small" c={color.warn} accessibilityLiveRegion="polite">{error}</T> : null}
      <View style={{ gap: 4 }}>
        <Btn kind="link" small label={wait ? `Send a new code in ${wait}s` : "Send a new code"} disabled={wait > 0 || busy} onPress={send} />
        <Btn kind="link" small label="Use a different number" onPress={() => { setSentTo(null); setError(null); }} />
      </View>
    </Page>
  );
}

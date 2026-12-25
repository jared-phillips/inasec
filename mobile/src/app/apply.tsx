import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { http, message, post, SITE } from "@/lib/api";
import { dateError, dateMask } from "@/lib/format";
import { recall, remember } from "@/lib/store";
import type { DocKind, Me } from "@/lib/types";
import { useSession } from "@/state/session";
import { Btn, Chips, color, Field, Page, Row, T, Toggle, useToast } from "@/ui";
import { DocRow } from "@/ui/DocRow";

/* The 4-step application. Part-finished answers are saved on the server, so it can be finished here or on the web. */
const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]].map(([id, label]) => ({ id, label }));
const opts = (...a: string[]) => a.map((x) => ({ id: x, label: x }));
const TITLES = ["Your business", "Trades and area", "Licence and insurance", "Before you start"];
type Form = Record<string, string | string[]>;
const BLANK: Form = { trades: [], postcodes: [], work_days: ["mon", "tue", "wed", "thu", "fri"], years_operating: "3 to 5", team_size: "Just me" };

// The web form keeps dates as YYYY-MM-DD in a draft; here they're typed as DD/MM/YYYY. Convert so either can pick it up.
const DATES = ["licence_expiry", "insurance_expiry", "wc_expiry"];
const flip = (v: string) => v.split(/[-/]/).reverse();
function fromDraft(d?: Form): Form {
  return Object.fromEntries(Object.entries(d ?? {}).map(([k, v]) => [k, DATES.includes(k) && /^\d{4}-/.test(String(v)) ? flip(String(v)).join("/") : v]));
}
function toDraft(f: Form): Form {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, DATES.includes(k) ? (v && !dateError(String(v)) ? flip(String(v)).join("-") : "") : v]));
}

export default function Apply() {
  const { config, me, setMe, signOut } = useSession();
  const toast = useToast();
  const inset = useSafeAreaInsets();
  const draft = me?.draft;
  const [f, setF] = useState<Form>(() => ({ ...BLANK, postcodes: config?.postcodes.map((p) => p.postcode) ?? [], ...fromDraft(draft?.data as Form | undefined) }));
  const [step, setStep] = useState(Math.max(0, Math.min(3, draft?.step ?? 0)));
  const [docs, setDocs] = useState<DocKind[]>([]), [uploading, setUploading] = useState(0);
  const [agree, setAgree] = useState({ code_of_conduct: false, on_platform: false, terms: false });
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const docsKey = `docs.${me?.phone}`;
  useEffect(() => { recall<DocKind[]>(docsKey).then((d) => d && setDocs(d)); }, [docsKey]);

  const s = (k: string) => (f[k] as string) || "";
  const set = (k: string, v: string | string[]) => { setF((x) => ({ ...x, [k]: v })); setError(null); };
  const text = (k: string, label: string, more: object = {}) => <Field label={label} value={s(k)} onChangeText={(v: string) => set(k, v)} {...more} />;
  const one = (k: string, label: string, ...o: string[]) => <Chips label={label} options={opts(...o)} value={[s(k)]} onChange={([v]) => set(k, v)} />;
  const date = (k: string, label: string) => text(k, label, { placeholder: "DD/MM/YYYY", keyboardType: "number-pad", onChangeText: (v: string) => set(k, dateMask(v)), error: s(k).length === 10 ? dateError(s(k)) : null });

  const save = useCallback((at: number) => http("PUT", "tradie/draft", { data: toDraft(f), step: at }), [f]);
  const scrollKey = useRef(0);
  const goTo = useCallback((n: number) => { scrollKey.current++; setError(null); setStep(n); }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { if (step > 0) { goTo(step - 1); return true; } return false; });
    return () => sub.remove();
  }, [step, goTo]);

  function problem(): string | null {
    const need = (k: string, what: string) => (s(k).trim() ? null : `Add ${what} to continue.`);
    if (step === 0) return need("first_name", "your first name") || need("last_name", "your last name") || need("email", "your email")
      || (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s("email").trim()) ? null : "Check your email address.")
      || need("business_name", "your business name") || (s("abn").replace(/\D/g, "").length === 11 ? null : "An ABN is 11 digits.") || need("business_type", "your business type");
    if (step === 1) return !f.trades.length ? "Choose at least one trade." : !f.postcodes.length ? "Choose at least one postcode." : need("vehicle", "your vehicle");
    if (step === 2) return need("licence_number", "your licence number") || need("licence_type", "your licence type") || need("licence_expiry", "your licence expiry") || dateError(s("licence_expiry")) || need("insurer", "your insurer") || need("insurance_cover", "your cover amount")
      || need("insurance_expiry", "your insurance expiry") || dateError(s("insurance_expiry")) || (s("team_size") !== "Just me" ? dateError(s("wc_expiry")) : null)
      || (docs.length < 3 ? uploading ? "Your documents are still uploading. Give them a moment." : "Upload your licence, certificate of currency and photo ID." : null);
    return Object.values(agree).every(Boolean) ? null : "Agree to all three to apply.";
  }
  async function next() {
    const p = problem();
    if (p) return setError(p);
    if (step < 3) { save(step + 1).catch(() => {}); return goTo(step + 1); }
    setBusy(true);
    try {
      const all = f.postcodes.length === config?.postcodes.length;
      const m = await post<Me>("tradie/apply", { ...f, abn: s("abn").replace(/\D/g, ""), postcodes: all ? [] : f.postcodes, ...agree, docs_received: docs });
      await remember(docsKey, null);
      setMe(m);
      toast("Application sent", "We're checking your ABN and licence now.");
    } catch (e) { setError(message(e)); }
    setBusy(false);
  }
  async function later() {
    setBusy(true);
    try { await save(step); await signOut(); toast("Saved", "Sign in any time to pick up where you left off."); }
    catch (e) { setError(message(e)); }
    setBusy(false);
  }
  const link = (path: string, label: string) => <T v="body" c={color.blue} accessibilityRole="link" onPress={() => WebBrowser.openBrowserAsync(`${SITE}/${path}`)}>{label}</T>;

  return (
    <View style={{ flex: 1, backgroundColor: color.paper, paddingTop: inset.top }}>
      <View style={{ paddingHorizontal: 20, paddingTop: 12, gap: 12 }}>
        <Row style={{ justifyContent: "space-between" }}><T v="strong" c={color.muted}>Step {step + 1} of 4</T><T v="strong" c={color.blue} accessibilityRole="button" onPress={busy ? undefined : later}>Finish later</T></Row>
        <Row gap={6}>{TITLES.map((t, i) => <View key={t} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? color.blue : color.concrete2 }} />)}</Row>
      </View>
      <Page key={scrollKey.current} foot={<View style={{ flex: 1, gap: 10 }}>
        {error ? <T v="small" c={color.warn} accessibilityLiveRegion="polite">{error}</T> : null}
        <Row gap={10}>{step ? <Btn label="Back" kind="quiet" style={{ flex: 1 }} onPress={() => goTo(step - 1)} /> : null}<Btn label={step === 3 ? "Send application" : "Continue"} style={{ flex: 2 }} busy={busy} onPress={next} /></Row>
      </View>}>
        <T v="title">{TITLES[step]}</T>
        {step === 0 ? <>
          {text("first_name", "First name", { autoComplete: "given-name" })}
          {text("last_name", "Last name", { autoComplete: "family-name" })}
          {text("email", "Email", { keyboardType: "email-address", autoCapitalize: "none", autoComplete: "email" })}
          {text("business_name", "Business name", { autoComplete: "organization" })}
          {text("abn", "ABN", { keyboardType: "number-pad", placeholder: "11 digits" })}
          {one("business_type", "Business type", "Sole trader", "Company", "Partnership", "Trust")}
          {one("years_operating", "Years in business", "Less than 1", "1 to 3", "3 to 5", "5 to 10", "10+")}
          {one("team_size", "Team size", "Just me", "2 to 5", "6 to 20", "20+")}
          {text("google_profile", "Google Business Profile link (optional)", { keyboardType: "url", autoCapitalize: "none", hint: "We show your Google rating to customers." })}
        </> : step === 1 ? <>
          <Chips label="Your trades" multi options={config!.trades} value={f.trades as string[]} onChange={(v) => set("trades", v)} />
          <Chips label="Where you'd like to work" multi options={config!.postcodes.map((p) => ({ id: p.postcode, label: `${p.name} ${p.postcode}` }))} value={f.postcodes as string[]} onChange={(v) => set("postcodes", v)}
            hint={config!.exclusive_territories ? "Jobs go to the tradies who hold each postcode. We'll set yours up with you when you're approved." : `We're starting in the ${config!.zone}.`} />
          <Chips label="Days you usually work" multi options={DAYS} value={f.work_days as string[]} onChange={(v) => set("work_days", v)} hint="You choose when to go online. This helps us plan." />
          {text("vehicle", "Vehicle and rego", { placeholder: "White HiAce, ABC12D", hint: "Shown to customers so they know who's pulling up." })}
        </> : step === 2 ? <>
          {text("licence_number", "NSW licence number", { autoCapitalize: "characters" })}
          {one("licence_type", "Licence type", "Contractor", "Qualified supervisor", "Endorsed contractor")}
          {date("licence_expiry", "Licence expiry")}
          {text("insurer", "Public liability insurer")}
          {one("insurance_cover", "Cover", "$5M", "$10M", "$20M", "Other")}
          {date("insurance_expiry", "Insurance expiry")}
          {s("team_size") !== "Just me" ? <>{text("wc_policy", "Workers compensation policy number")}{date("wc_expiry", "Workers compensation expiry")}</> : null}
          <View style={{ gap: 10 }}>
            <T v="strong">Upload your documents</T>
            {(["licence", "insurance", "id"] as DocKind[]).map((k) => <DocRow key={k} kind={k} have={docs.includes(k)} onBusy={(b) => { setError(null); setUploading((n) => n + (b ? 1 : -1)); }} onDone={() => setDocs((d) => { const n = [...new Set([...d, k])]; remember(docsKey, n); return n; })} />)}
          </View>
        </> : <>
          <Toggle label="Code of conduct" value={agree.code_of_conduct} onChange={(v) => setAgree({ ...agree, code_of_conduct: v })}><T>I'll arrive by the time I promise, show my licence on request, and treat every home with respect.</T></Toggle>
          <Toggle label="Keep bookings on InaSec" value={agree.on_platform} onChange={(v) => setAgree({ ...agree, on_platform: v })}><T>Call-outs for customers I meet through InaSec are booked and paid through InaSec, and I'll contact them through the app.</T></Toggle>
          <Toggle label="Tradie terms and privacy policy" value={agree.terms} onChange={(v) => setAgree({ ...agree, terms: v })}><T>I agree to the {link("tradie-terms.html", "tradie terms")} and {link("privacy.html", "privacy policy")}.</T></Toggle>
          {one("referral", "How did you hear about us? (optional)", "Another tradie", "Social media", "Google", "Trade supplier", "We called you", "Other")}
          {text("code", "Promo or referral code (optional)", { autoCapitalize: "characters", autoCorrect: false })}
        </>}
      </Page>
    </View>
  );
}

import { useKeepAwake } from "expo-keep-awake";
import { useIsFocused, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { ApiError, message, post } from "@/lib/api";
import { useMessages } from "@/lib/chat";
import { directions } from "@/lib/directions";
import { distance, time } from "@/lib/format";
import { recall } from "@/lib/store";
import { askLocation, locationPermission, onTrack, startTracking, whereAmI } from "@/lib/tracking";
import type { Feed, Job, JobStatus, TrackReply } from "@/lib/types";
import { pickPhoto, uploadDoorPhoto } from "@/lib/upload";
import { useFeed } from "@/state/feed";
import { useTradie } from "@/state/session";
import { ask, Banner, Btn, buzz, color, Icon, Loading, Page, radius, Row, T, useToast } from "@/ui";

const STEPS: { at: JobStatus; label: string }[] = [{ at: "on_way", label: "On way" }, { at: "close_by", label: "Close" }, { at: "arrived", label: "Arrived" }, { at: "completed", label: "Done" }];
const FLOW: Partial<Record<JobStatus, { btn: string; next: JobStatus; note: string }>> = {
  booked: { btn: "On my way", next: "on_way", note: "Tap when you set off. The customer gets told." },
  on_way: { btn: "I've arrived", next: "arrived", note: "Tap at the door. This charges the customer's call-out." },
  close_by: { btn: "I've arrived", next: "arrived", note: "The customer knows you're close. Tap at the door: this charges their call-out." },
  arrived: { btn: "Job complete", next: "completed", note: "Quote any repair work to the customer directly. They pay you for it, not through the app." },
};

export default function CurrentJob() {
  const { feed, done } = useFeed();
  const router = useRouter();
  const focused = useIsFocused();
  const job = feed?.job, last = useRef<string | null>(null);
  if (job) last.current = job.id;
  // The one place that decides where to go when a job ends: finished here, or cancelled, handed back or closed.
  useEffect(() => {
    if (!feed || job || !focused) return;
    if (done && done.id === last.current) router.replace("/done");
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [feed, job, done, focused, router]);
  return job && FLOW[job.status] ? <Active key={job.id} j={job} /> : <Loading />;
}

function Active({ j }: { j: Job }) {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });   // the phone or browser can refuse, or let go first: not an error
  const { config } = useTradie();
  const { apply, finish, release, markCalled, calledAt, now } = useFeed();
  const router = useRouter(), toast = useToast();
  const { data: chat } = useMessages(j.id);
  const [busy, setBusy] = useState(false), [seen, setSeen] = useState(0), [showNa, setShowNa] = useState(false);
  const f = FLOW[j.status]!, at = STEPS.findIndex((s) => s.at === j.status), who = j.customer_name || "the customer";
  const stuck = j.status === "arrived" && (showNa || !!j.no_access_at);   // the evidence steps lead until they get in
  const driving = j.status === "on_way" || j.status === "close_by";
  useEffect(() => { recall<number>(`seen.${j.id}`).then((n) => setSeen(n || 0)); }, [j.id, chat]);
  const unread = (chat?.messages ?? []).filter((m) => m.from === "customer" && m.id > seen).length;

  async function advance() {
    if (f.next === "completed" && !(await ask("Mark the job complete?", "The customer will be asked to confirm.", "Job complete"))) return;
    setBusy(true);
    try {
      // Setting off is the moment sharing makes sense, so that's when we ask. Saying no doesn't stop the job.
      if (f.next === "on_way" && (await locationPermission()) === "ask") await askLocation();
      const fix = f.next === "arrived" ? await whereAmI(4000) : null;   // kept with the job in case the customer says nobody came
      const next = await post<Feed>(`tradie/jobs/${j.id}/status`, { status: f.next, ...fix });
      buzz.good();
      if (f.next === "completed") { finish(j, next); return; }
      apply(next);
    } catch (e) { toast("That didn't work", message(e)); }
    setBusy(false);
  }
  async function call() {
    try { const r = await post<{ message?: string }>(`tradie/jobs/${j.id}/call`); markCalled(j.id); toast(`Calling ${who}`, r.message || "Your phone will ring first."); }
    catch (e) {
      if (e instanceof ApiError && e.code === "calls_off") { toast("Message them instead", "Calling through the app is coming soon. Your message reaches them as a text."); router.push("/chat"); }
      else toast("That didn't work", message(e));
    }
  }
  async function handBack() {
    if (!(await ask("Hand this job back?", `${who[0].toUpperCase() + who.slice(1)} won't be charged and can choose another tradie. Hand-backs count against your reliability.`, "Hand it back", true))) return;
    try { release(await post<Feed>(`tradie/jobs/${j.id}/hand-back`)); toast("Job handed back", "The customer has been told."); } catch (e) { toast("That didn't work", message(e)); }
  }

  return (
    <Page foot={<View style={{ flex: 1, gap: 8 }}><Btn label={f.btn} big kind={stuck ? "quiet" : "primary"} busy={busy} onPress={advance} /><T v="small" c={color.muted} style={{ textAlign: "center" }}>{f.note}</T></View>}>
      <View style={{ flexDirection: "row", gap: 6 }} accessible accessibilityLabel={at < 0 ? "Booked, not set off yet" : `Step ${at + 1} of 4: ${STEPS[at].label}`}>
        {STEPS.map((s, i) => <View key={s.at} style={{ flex: 1, gap: 6 }}><View style={{ height: 5, borderRadius: 3, backgroundColor: i <= at ? color.blue : color.concrete2 }} /><T v="small" c={i <= at ? color.blue : color.muted} style={{ textAlign: "center" }}>{s.label}</T></View>)}
      </View>
      <View style={{ gap: 6 }}>
        <T v="title" selectable>{j.address || j.suburb}</T>
        <T c={color.ink2}>{[j.customer_name, j.access].filter(Boolean).join(". ")}</T>
      </View>
      {j.status !== "arrived" && j.arrive_by ? (
        <Row style={{ backgroundColor: now > j.arrive_by ? color.warnSoft : color.concrete, borderRadius: radius.md, padding: 16, justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}><T v="strong">Arrive by</T><T v="small" c={now > j.arrive_by ? color.warn : color.muted}>{now > j.arrive_by ? `Running late. You have until ${time(j.arrive_by + config.rules.late_grace_min * 60000)} to keep the call-out.` : `${Math.ceil((j.arrive_by - now) / 60000)} min from now`}</T></View>
          <T v="display" accessibilityRole="text" c={now > j.arrive_by ? color.warn : color.ink}>{time(j.arrive_by)}</T>
        </Row>
      ) : null}
      <Row gap={8}>
        {j.status !== "arrived" ? <Btn small kind="quiet" icon="navigate-outline" label="Directions" style={{ flex: 1, paddingHorizontal: 8 }} onPress={() => directions(j.address || j.suburb)} /> : null}
        <Btn small kind="quiet" icon={unread ? undefined : "chatbubble-outline"} label="Message" badge={unread} style={{ flex: 1, paddingHorizontal: 8 }} onPress={() => router.push("/chat")} />
        <Btn small kind="quiet" icon="call-outline" label="Call" style={{ flex: 1, paddingHorizontal: 8 }} onPress={call} />
      </Row>
      {driving ? <Sharing jobId={j.id} /> : null}
      <View style={{ gap: 4 }}><T v="strong">{j.issue}</T>{j.description ? <T c={color.ink2}>{j.description}</T> : null}</View>
      {j.status === "arrived"
        ? stuck
          ? <NoAccess j={j} tried={(chat?.messages ?? []).some((m) => m.from === "tradie" && m.at >= (j.no_access_at || Infinity) && !/^I'm at the door and can't get in/.test(m.body)) || calledAt(j.id) >= (j.no_access_at || Infinity)} onCall={call} />
          : <Btn kind="link" label="Can't get in" onPress={() => setShowNa(true)} />
        : <Btn kind="link" label="I can't make it" onPress={handBack} />}
      <T v="small" c={color.muted}>Job {j.id}. Calls and messages go through InaSec, so neither of you sees the other's number.</T>
    </Page>
  );
}

/* What the customer can see right now, in the tradie's own words. */
function Sharing({ jobId }: { jobId: string }) {
  const { config } = useTradie();
  const [p, setP] = useState<"granted" | "denied" | "ask" | null>(null), [r, setR] = useState<TrackReply | null>(null);
  const check = useCallback(() => { locationPermission().then(setP).catch(() => {}); }, []);
  useEffect(() => { check(); return onTrack(setR); }, [check]);
  if (!p) return null;
  if (p === "granted") {
    const where = r?.away_m != null ? `${distance(r.away_m)} away${r.eta_min ? `, about ${r.eta_min} min` : ""}. ` : "";
    return r?.at_door
      ? <Banner icon="location" title="Looks like you're there" text="Tap I've arrived when you're at the door." />
      : <Banner icon="navigate" title="Customer can see you coming" text={`${where}Keeps working with your phone locked. Stops when you arrive.`} />;
  }
  return (
    <Banner tone="plain" icon="navigate-outline" title="Let the customer see you coming"
      text={p === "ask" ? "Your location shows on their map while you drive, and stops when you arrive. Never between jobs." : "Location is off for InaSec Pro, so they only see your arrival time. Tap to open settings."}
      onPress={async () => { if (p === "denied") return Linking.openSettings(); if (await askLocation()) await startTracking(jobId, config.tracking); check(); }} />
  );
}

/* Keeping the call-out without getting in needs evidence: door photo, location, an attempt to reach them, and time. */
function NoAccess({ j, tried, onCall }: { j: Job; tried: boolean; onCall: () => void }) {
  const { config } = useTradie();
  const { apply, finish, now } = useFeed();
  const router = useRouter(), toast = useToast();
  const [photo, setPhoto] = useState(false), [busy, setBusy] = useState<"photo" | "go" | null>(null);
  const wait = config.rules.no_access_wait_min, started = !!j.no_access_at;
  const left = started ? Math.max(0, Math.ceil(wait - (now - j.no_access_at!) / 60000)) : wait;
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  async function takePhoto() {
    try { const f = await pickPhoto("camera"); if (!f) return; setBusy("photo"); await uploadDoorPhoto(j.id, f); setPhoto(true); buzz.good(); }
    catch (e) { toast("Photo didn't upload", message(e)); }
    setBusy(null);
  }
  async function atDoor() {
    setBusy("go");
    try {
      if ((await locationPermission()) === "ask") await askLocation();
      const fix = await whereAmI(10000);
      if (!fix) throw new Error("We need your location to confirm you're at the address. Turn it on for InaSec Pro, or call us.");
      apply(await post<Feed>(`tradie/jobs/${j.id}/no-access`, fix));
      toast("Customer told", `We've texted them. Keep trying, and wait ${wait} minutes.`);
    } catch (e) { toast("That didn't work", message(e)); }
    if (mounted.current) setBusy(null);
  }
  async function end() {
    if (!(await ask("Finish as a call-out?", "You keep the call-out. The customer can still tell us if they think that's wrong.", "Finish"))) return;
    setBusy("go");
    try { finish(j, await post<Feed>(`tradie/jobs/${j.id}/no-access`)); }
    catch (e) { toast("That didn't work", message(e)); setBusy(null); }
  }
  const step = (done: boolean, text: string) => <Row key={text} gap={10} style={{ alignItems: "flex-start" }}><Icon name={done ? "checkmark-circle" : "ellipse-outline"} c={done ? color.ok : color.muted} /><T style={{ flex: 1 }}>{text}</T></Row>;
  return (
    <View style={{ backgroundColor: color.concrete, borderRadius: radius.md, padding: 18, gap: 14 }}>
      <View style={{ gap: 4 }}><T v="heading">Can't get in?</T><T v="small" c={color.ink2}>To keep the call-out, we need a record that you were there and tried.</T></View>
      {step(photo || started, "Take a photo of the door or entrance")}
      {step(started, "Tap I'm at the door. We confirm your location and text the customer")}
      {step(tried, "Call or message the customer through the app")}
      {step(started && !left, started && left ? `Wait ${left} more minute${left === 1 ? "" : "s"}` : `Wait ${wait} minutes`)}
      {!started
        ? photo ? <Btn small label="I'm at the door" icon="location-outline" busy={busy === "go"} onPress={atDoor} /> : <Btn small label="Take a photo of the door" icon="camera-outline" busy={busy === "photo"} onPress={takePhoto} />
        : !tried ? <Row gap={8}><Btn small label="Message" style={{ flex: 1 }} onPress={() => router.push("/chat")} /><Btn small label="Call" style={{ flex: 1 }} onPress={onCall} /></Row>
        : <Btn small label={left ? `Finish as a call-out in ${left} min` : "Finish as a call-out"} disabled={!!left} busy={busy === "go"} onPress={end} />}
    </View>
  );
}

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { ApiError, post } from "./api";
import type { AppConfig, TrackReply } from "./types";

/*
  Sending the tradie's position while they drive to a job, including with the phone locked or Maps in front. This is
  the part the web app can't do (see app/lib/track.js).

  It only ever starts from a tap on "On my way" (or reopening the app mid-drive), needs only "While using the app"
  permission, and shows the system's own indicator while it runs: the blue pill on iPhone, a notification on Android.
  The server also refuses positions outside that part of a job, and the first refusal stops the tracking here too.
*/
const TASK = "inasec-drive";
const JOB = "drive.job", EVERY = "drive.every", FUZZ = "drive.maxAccuracy";
const native = Platform.OS !== "web";

export interface Fix { lat: number; lng: number; accuracy: number }
type Listener = (r: TrackReply | null) => void;
const listeners = new Set<Listener>();
export function onTrack(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; }

let lastSent = 0, sending = false;

async function send(jobId: string, loc: Location.LocationObject) {
  const { latitude: lat, longitude: lng, accuracy, heading, speed } = loc.coords;
  const body: Record<string, number> = { lat, lng, accuracy: Math.round(accuracy || 0) };
  if (heading != null && heading >= 0 && (speed || 0) > 0.7) body.heading = Math.round(heading);
  try {
    const r = await post<TrackReply>(`tradie/jobs/${jobId}/track`, body);
    listeners.forEach((l) => l(r));
  } catch (e) {
    // Arrived, cancelled, handed back or signed out: there's nothing left to track. A dropped signal isn't worth a message.
    if (e instanceof ApiError && [401, 404, 409].includes(e.status)) await stopTracking();
  }
}

if (native) {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
    const loc = !error && data?.locations?.[data.locations.length - 1];
    if (!loc || sending) return;
    sending = true;
    try {
      const [[, jobId], [, every], [, fuzz]] = await AsyncStorage.multiGet([JOB, EVERY, FUZZ]);
      if (!jobId) { await stopTracking(); return; }
      if (Date.now() - lastSent < Number(every || 20) * 1000) return;
      if ((loc.coords.accuracy || 0) > Number(fuzz || 2000)) return;
      lastSent = Date.now();
      await send(jobId, loc);
    } finally { sending = false; }
  });
}

export async function locationPermission(): Promise<"granted" | "denied" | "ask"> {
  const p = await Location.getForegroundPermissionsAsync();
  return p.granted ? "granted" : p.canAskAgain ? "ask" : "denied";
}
export async function askLocation(): Promise<boolean> {
  return (await Location.requestForegroundPermissionsAsync()).granted;
}

export async function startTracking(jobId: string, t: AppConfig["tracking"]): Promise<boolean> {
  if (!native) return false;
  if ((await locationPermission()) !== "granted") return false;
  const same = (await AsyncStorage.getItem(JOB)) === jobId;
  if (same && (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false))) return true;
  await AsyncStorage.multiSet([[JOB, jobId], [EVERY, String(t.ping_seconds)], [FUZZ, String(t.max_accuracy_metres)]]);
  lastSent = 0;
  await Location.startLocationUpdatesAsync(TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: t.ping_seconds * 1000,
    distanceInterval: 0,
    activityType: Location.ActivityType.AutomotiveNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: "Sharing your drive with the customer",
      notificationBody: "Stops when you arrive.",
      notificationColor: "#174BFF",
      killServiceOnDestroy: true,
    },
  });
  return true;
}

export async function stopTracking(): Promise<void> {
  if (!native) return;
  await AsyncStorage.removeItem(JOB).catch(() => {});
  if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(TASK).catch(() => {});
}

// One position, for "I've arrived" (recorded because that tap charges the customer) and "I'm at the door".
export async function whereAmI(timeoutMs: number): Promise<Fix | null> {
  try {
    if ((await locationPermission()) !== "granted") return null;
    const loc = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs)),
    ]);
    return loc && { lat: loc.coords.latitude, lng: loc.coords.longitude, accuracy: Math.round(loc.coords.accuracy || 0) };
  } catch { return null; }
}

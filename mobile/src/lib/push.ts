import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { post } from "./api";
import { recall, remember } from "./store";

/* Job alerts. The server sends to channel "jobs" (new jobs) or "updates" (everything else): see api/_lib/push.js. */
const native = Platform.OS !== "web";
const KEY = "push.token";
export type AlertState = "on" | "ask" | "blocked" | "unavailable";

if (native) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
}

async function channels() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("jobs", {
    name: "New jobs", description: "You have 2 minutes to send an offer.", importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [0, 300, 150, 300, 150, 300], lightColor: "#174BFF", sound: "default",
  });
  await Notifications.setNotificationChannelAsync("updates", { name: "Bookings and messages", importance: Notifications.AndroidImportance.HIGH, sound: "default" });
}

const projectId = (): string | undefined => Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

export async function alertState(): Promise<AlertState> {
  if (!native || !Device.isDevice) return "unavailable";
  const p = await Notifications.getPermissionsAsync();
  return p.granted ? "on" : p.canAskAgain ? "ask" : "blocked";
}

// Tell the server about this phone. Runs each time the app opens, so a changed token is never missed.
export async function registerPhone(): Promise<void> {
  if ((await alertState()) !== "on" || !projectId()) return;
  await channels();
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: projectId() });
  await post("push/device", { token, platform: Platform.OS });
  await remember(KEY, token);
}

export async function turnOnAlerts(): Promise<AlertState> {
  if (!native || !Device.isDevice) return "unavailable";
  await channels();   // Android 13+ only shows the permission question once a channel exists
  const p = await Notifications.requestPermissionsAsync();
  if (!p.granted) return p.canAskAgain ? "ask" : "blocked";
  await registerPhone();
  return "on";
}

export async function forgetPhone(): Promise<void> {
  const token = await recall<string>(KEY);
  if (token) await post("push/device/remove", { token }).catch(() => {});
  await remember(KEY, null);
}

import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { get, post } from "./api";
import type { Me } from "./types";

/*
  Bank details are entered with Stripe, in a secure browser sheet. Stripe sends people to /app/return.html, which opens
  inasecpro://payouts and closes the sheet. "retry" means the link had expired: get a new one and carry on.
*/
export async function setUpPayouts(): Promise<Me> {
  for (let i = 0; i < 3; i++) {
    const { url } = await post<{ url: string }>("tradie/payouts/setup", { return_to: "app" });
    const r = await WebBrowser.openAuthSessionAsync(url, "inasecpro://payouts");
    if (Platform.OS !== "ios" || r.type !== "success" || !/bank=retry/.test(r.url)) break;   // Android lands on app/payouts.tsx
  }
  return get<Me>("tradie/payouts/status");
}
export async function openStripeDashboard(): Promise<void> {
  const { url } = await post<{ url: string }>("tradie/payouts/dashboard");
  await WebBrowser.openBrowserAsync(url);
}

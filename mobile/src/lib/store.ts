import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/*
  The sign-in token lives in the Keychain / Android Keystore. AFTER_FIRST_UNLOCK matters: location updates are sent
  while the phone is locked on the dash, and the default setting can't be read then.
*/
const TOKEN = "inasec_token";
const opts = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export async function readToken(): Promise<string | null> {
  if (Platform.OS === "web") return AsyncStorage.getItem(TOKEN);
  try { return await SecureStore.getItemAsync(TOKEN, opts); } catch { return null; }
}
export async function writeToken(token: string | null): Promise<void> {
  if (Platform.OS === "web") return token ? AsyncStorage.setItem(TOKEN, token) : AsyncStorage.removeItem(TOKEN);
  if (token) await SecureStore.setItemAsync(TOKEN, token, opts);
  else await SecureStore.deleteItemAsync(TOKEN, opts);
}

// Small things that are nice to remember. Never anything the app can't do without.
export async function recall<T>(key: string): Promise<T | null> {
  try { const v = await AsyncStorage.getItem(key); return v === null ? null : (JSON.parse(v) as T); } catch { return null; }
}
export async function remember(key: string, value: unknown): Promise<void> {
  try { if (value === null) await AsyncStorage.removeItem(key); else await AsyncStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked storage */ }
}

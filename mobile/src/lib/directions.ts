import { ActionSheetIOS, Linking, Platform } from "react-native";

/* Hand navigation to whichever maps app the tradie uses. */
export function directions(address: string) {
  const q = encodeURIComponent(address);
  const google = `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving`;
  if (Platform.OS === "android") return Linking.openURL(`google.navigation:q=${q}`).catch(() => Linking.openURL(google));
  if (Platform.OS !== "ios") return Linking.openURL(google);
  const apps: [string, string][] = [["Apple Maps", `https://maps.apple.com/?daddr=${q}&dirflg=d`], ["Google Maps", google], ["Waze", `https://waze.com/ul?q=${q}&navigate=yes`]];
  ActionSheetIOS.showActionSheetWithOptions({ title: "Directions", options: [...apps.map((a) => a[0]), "Cancel"], cancelButtonIndex: apps.length }, (i) => { if (apps[i]) Linking.openURL(apps[i][1]); });
}

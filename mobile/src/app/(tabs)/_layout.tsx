import Constants from "expo-constants";
import { Tabs } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { olderThan } from "@/lib/format";
import { useFeed } from "@/state/feed";
import { useSession } from "@/state/session";
import { buzz, color, Empty, Failed, font, Icon, Loading } from "@/ui";

export default function TabsLayout() {
  const { stage, error, retry, config } = useSession();
  const { feed } = useFeed();
  const inset = useSafeAreaInsets();
  if (stage === "error") return <Failed text={error || "Something went wrong."} retry={retry} />;
  if (stage !== "app") return <Loading />;
  if (config?.min_app_version && olderThan(Constants.expoConfig?.version || "0", config.min_app_version)) {
    return <View style={{ flex: 1, justifyContent: "center", backgroundColor: color.paper }}><Empty icon="arrow-up-circle-outline" title="Update InaSec Pro" text="This version is too old to take jobs safely. Get the latest from the App Store or Google Play." /></View>;
  }
  const n = feed?.offers.length || 0;
  return (
    <Tabs screenListeners={{ tabPress: buzz.tap }} screenOptions={{
      headerShown: false, tabBarActiveTintColor: color.blue, tabBarInactiveTintColor: color.muted, sceneStyle: { backgroundColor: color.paper },
      tabBarStyle: { backgroundColor: color.paper, borderTopColor: color.line, height: 62 + inset.bottom, paddingTop: 6 }, tabBarLabelStyle: { fontFamily: font.semi, fontSize: 12, lineHeight: 16 }, tabBarAllowFontScaling: false,
    }}>
      <Tabs.Screen name="index" options={{ title: "Jobs", tabBarBadge: n || undefined, tabBarBadgeStyle: { backgroundColor: color.blue, color: "#fff" }, tabBarIcon: ({ color: c, focused }) => <Icon name={focused ? "flash" : "flash-outline"} c={String(c)} size={24} /> }} />
      <Tabs.Screen name="earnings" options={{ title: "Earnings", tabBarIcon: ({ color: c, focused }) => <Icon name={focused ? "wallet" : "wallet-outline"} c={String(c)} size={24} /> }} />
      <Tabs.Screen name="account" options={{ title: "Account", tabBarIcon: ({ color: c, focused }) => <Icon name={focused ? "person" : "person-outline"} c={String(c)} size={24} /> }} />
    </Tabs>
  );
}

import { Archivo_400Regular, Archivo_500Medium, Archivo_600SemiBold, Archivo_700Bold, Archivo_800ExtraBold, useFonts } from "@expo-google-fonts/archivo";
import { Stack, useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, type ReactElement } from "react";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "@/lib/tracking";   // registers the background location task before anything else runs
import { FeedProvider, useFeed } from "@/state/feed";
import { SessionProvider, useSession, type Stage } from "@/state/session";
import { color, font, Loading, ToastHost } from "@/ui";

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function Root() {
  const [fonts, fontError] = useFonts({ Archivo_400Regular, Archivo_500Medium, Archivo_600SemiBold, Archivo_700Bold, Archivo_800ExtraBold });
  if (!fonts && !fontError) return null;
  return (
    <SafeAreaProvider>
      <ToastHost>
        <SessionProvider>
          <FeedProvider>
            <StatusBar style="auto" />
            <Screens />
            {Platform.OS !== "web" ? <AlertTaps /> : null}
          </FeedProvider>
        </SessionProvider>
      </ToastHost>
    </SafeAreaProvider>
  );
}

const HOME: Record<Stage, "/" | "/welcome" | "/apply" | "/setup"> = { loading: "/", error: "/", welcome: "/welcome", apply: "/apply", setup: "/setup", blocked: "/setup", app: "/" };

/* These work signed out, or wait for the account themselves. Every other screen needs it loaded. */
const OPEN = ["(tabs)", "welcome", "sign-in", "apply", "payouts"];

/* The account can be missing on a screen that needs it: opened straight from a link or a refresh, or the sign-in ended while it was open. */
function NeedsAccount({ name, children }: { name: string; children: ReactElement }) {
  const { config, tradie } = useSession();
  return OPEN.includes(name) || (config && tradie) ? children : <Loading />;
}

function Screens() {
  const { stage } = useSession();
  const router = useRouter();
  const last = useRef<Stage>("loading");
  useEffect(() => {
    if (stage !== "loading") SplashScreen.hideAsync().catch(() => {});
    if (last.current === stage) return;
    // Moving between signed out, applying, setting up and working replaces the whole stack, so Back never crosses over.
    if (stage !== "loading" && !(stage === "app" && last.current === "loading")) {
      if (router.canDismiss()) router.dismissAll();
      router.replace(HOME[stage]);
    }
    last.current = stage;
  }, [stage, router]);

  return (
    <Stack screenLayout={({ route, children }) => <NeedsAccount name={route.name}>{children}</NeedsAccount>} screenOptions={{
      headerTitleStyle: { fontFamily: font.bold, fontSize: 17 }, headerTintColor: color.ink, headerShadowVisible: false,
      headerStyle: { backgroundColor: color.paper }, headerBackButtonDisplayMode: "minimal", contentStyle: { backgroundColor: color.paper },
    }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="welcome" options={{ headerShown: false, animation: "fade" }} />
      <Stack.Screen name="sign-in" options={{ title: "" }} />
      <Stack.Screen name="apply" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="setup" options={{ headerShown: false }} />
      <Stack.Screen name="payouts" options={{ headerShown: false }} />
      <Stack.Screen name="offer/[id]" options={{ headerShown: false, presentation: "fullScreenModal", animation: "slide_from_bottom" }} />
      <Stack.Screen name="job" options={{ title: "Current job" }} />
      <Stack.Screen name="chat" options={{ title: "Messages" }} />
      <Stack.Screen name="done" options={{ headerShown: false, gestureEnabled: false, animation: "fade" }} />
      <Stack.Screen name="history" options={{ title: "Your jobs" }} />
      <Stack.Screen name="details" options={{ title: "Your details" }} />
      <Stack.Screen name="documents" options={{ title: "Documents" }} />
      <Stack.Screen name="area" options={{ title: "Your area" }} />
      <Stack.Screen name="reviews" options={{ title: "Reviews" }} />
      <Stack.Screen name="referrals" options={{ title: "Refer a tradie" }} />
      <Stack.Screen name="close-account" options={{ title: "Close account" }} />
    </Stack>
  );
}

/* Someone tapped a notification: go to what it was about. The url and tag come from api/_lib/push.js. */
function AlertTaps() {
  const { stage } = useSession();
  const { refresh } = useFeed();
  const router = useRouter();
  const tap = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!tap || stage !== "app" || handled.current === tap.notification.request.identifier) return;
    handled.current = tap.notification.request.identifier;
    const { url = "", tag = "" } = (tap.notification.request.content.data || {}) as { url?: string; tag?: string };
    refresh().then((f) => {
      const id = String(tag).replace(/^(job|chat)-/, "");
      if (/#chat$/.test(url) && f.job) router.push("/chat");
      else if (/#earnings$/.test(url)) router.navigate("/earnings");
      else if (f.offers.some((o) => o.id === id)) router.push(`/offer/${id}`);
      else if (f.job?.id === id) router.push("/job");
      else router.navigate("/");
    }).catch(() => {});
  }, [tap, stage, refresh, router]);
  return null;
}

import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { useSession } from "@/state/session";
import { Btn, color, Icon, Logo, Page, Row, T } from "@/ui";

export default function Welcome() {
  const router = useRouter();
  const { config } = useSession();
  const points = [
    "Go online when you have a gap. New jobs come to your phone.",
    "Send an offer with your arrival time and see what you'll be paid first.",
    "The call-out is paid through the app. Repair work is yours to quote and charge.",
    `No lead fees. No subscription for your first ${config?.free_months ?? 6} months.`,
  ];
  return (
    <>
      <StatusBar style="light" />
      <Page top dark gap={28} foot={<Btn label="Sign in or apply with your mobile" big style={{ flex: 1 }} onPress={() => router.push("/sign-in")} />}>
        <Row gap={8} style={{ marginTop: 8 }}><Logo height={26} onDark /><T v="heading" c={color.onInkMuted}>Pro</T></Row>
        <T v="display" c="#fff" style={{ fontSize: 42, lineHeight: 45, letterSpacing: -1.4, marginTop: 32 }}>Paid emergency jobs, near you</T>
        <View style={{ gap: 18 }}>
          {points.map((p) => <Row key={p} gap={14} style={{ alignItems: "flex-start" }}><Icon name="checkmark-circle" c={color.blueOnInk} size={24} /><T c="#fff" style={{ flex: 1 }}>{p}</T></Row>)}
        </View>
      </Page>
    </>
  );
}

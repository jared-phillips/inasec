import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentProps, type ComponentRef, type ReactNode } from "react";
import {
  ActivityIndicator, Alert, Animated, Keyboard, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View,
  type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { color, font, gutter, radius } from "./theme";

export { color, font, gutter, radius } from "./theme";
export { Logo } from "./Logo";
export type IconName = ComponentProps<typeof Ionicons>["name"];

export const buzz = {
  tap: () => { if (Platform.OS !== "web") Haptics.selectionAsync().catch(() => {}); },
  good: () => { if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); },
  alert: () => { if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); },
};

/* ---------------------------------------------------------------- text */
const type = StyleSheet.create({
  display: { fontFamily: font.heavy, fontSize: 32, lineHeight: 36, letterSpacing: -0.8 },
  title: { fontFamily: font.heavy, fontSize: 25, lineHeight: 30, letterSpacing: -0.5 },
  heading: { fontFamily: font.bold, fontSize: 18, lineHeight: 23, letterSpacing: -0.2 },
  strong: { fontFamily: font.semi, fontSize: 16, lineHeight: 22 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 23 },
  small: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
});
export function T({ v = "body", c = color.ink, style, ...p }: TextProps & { v?: keyof typeof type; c?: string }) {
  const heading = v === "display" || v === "title" || v === "heading";
  return <Text maxFontSizeMultiplier={v === "display" ? 1.3 : 1.6} accessibilityRole={heading ? "header" : undefined} {...p} style={[type[v], { color: c }, style]} />;
}
export function Icon({ name, size = 22, c = color.ink }: { name: IconName; size?: number; c?: string }) {
  return <Ionicons name={name} size={size} color={c} aria-hidden importantForAccessibility="no" />;   // decoration: the label beside it says it
}

/*
  How much of this view the keyboard covers. Measured on screen, so it's right whatever sits above the view (a header,
  a progress bar, nothing). A fixed offset left a gap above the keyboard on screens that draw their own header.
*/
export function useKeyboardSpace() {
  const ref = useRef<ComponentRef<typeof View>>(null), top = useRef<number | null>(Keyboard.isVisible() ? Keyboard.metrics()?.screenY ?? null : null);
  const [space, setSpace] = useState(0);
  const measure = useCallback((before?: () => void) => {
    if (top.current === null) { before?.(); setSpace(0); return; }
    ref.current?.measureInWindow((_x, y, _w, h) => { before?.(); setSpace(top.current === null ? 0 : Math.max(0, Math.round(y + h - top.current))); });
  }, []);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const subs = [
      Keyboard.addListener(ios ? "keyboardWillChangeFrame" : "keyboardDidShow", (e) => { top.current = e.endCoordinates.screenY; measure(() => Keyboard.scheduleLayoutAnimation(e)); }),
      Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", (e) => { top.current = null; measure(() => Keyboard.scheduleLayoutAnimation(e)); }),
    ];
    return () => subs.forEach((x) => x.remove());
  }, [measure]);
  return { ref, space, onLayout: () => measure() };
}

/* ---------------------------------------------------------------- layout */
export function Page({ children, foot, onRefresh, top, dark, gap = 20 }: {
  children: ReactNode; foot?: ReactNode; onRefresh?: () => Promise<unknown>; top?: boolean; dark?: boolean; gap?: number;
}) {
  const inset = useSafeAreaInsets();
  const [pulling, setPulling] = useState(false);
  const kb = useKeyboardSpace();
  const bg = dark ? color.ink : color.paper;
  return (
    <View ref={kb.ref} onLayout={kb.onLayout} style={{ flex: 1, backgroundColor: bg, paddingBottom: kb.space }}>
      <ScrollView
        style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ padding: gutter, paddingTop: top ? inset.top + 12 : 12, paddingBottom: foot ? 24 : (kb.space ? 0 : inset.bottom) + 32, gap }}
        refreshControl={onRefresh ? (
          <RefreshControl refreshing={pulling} tintColor={color.blue} colors={[color.blue]} progressViewOffset={top ? inset.top : 0}
            onRefresh={() => { setPulling(true); onRefresh().catch(() => {}).finally(() => setPulling(false)); }} />
        ) : undefined}
      >{children}</ScrollView>
      {foot ? <View style={[s.foot, { paddingBottom: kb.space ? 12 : Math.max(inset.bottom, 12), backgroundColor: bg, borderTopColor: dark ? color.ink700 : color.line }]}>{foot}</View> : null}
    </View>
  );
}
export const Row = ({ children, gap = 12, style }: { children: ReactNode; gap?: number; style?: StyleProp<ViewStyle> }) => (
  <View style={[{ flexDirection: "row", alignItems: "center", gap }, style]}>{children}</View>
);
export function Section({ title, children, gap = 12 }: { title: string; children: ReactNode; gap?: number }) {
  return <View style={{ gap }}><T v="heading">{title}</T>{children}</View>;
}
export function Loading({ note }: { note?: string }) {
  return <View style={s.center}><ActivityIndicator color={color.blue} size="large" />{note ? <T v="small" c={color.muted}>{note}</T> : null}</View>;
}
export function Failed({ text, retry }: { text: string; retry: () => void }) {
  return <View style={s.center}><Icon name="cloud-offline-outline" size={40} c={color.muted} /><T style={{ textAlign: "center" }}>{text}</T><Btn label="Try again" kind="quiet" onPress={retry} /></View>;
}
export function Empty({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <View style={{ alignItems: "center", gap: 6, paddingVertical: 36, paddingHorizontal: 12 }}>
      <Icon name={icon} size={36} c={color.muted} />
      <T v="strong" style={{ textAlign: "center", marginTop: 4 }}>{title}</T>
      <T v="small" c={color.muted} style={{ textAlign: "center" }}>{text}</T>
    </View>
  );
}

/* ---------------------------------------------------------------- buttons */
type Kind = "primary" | "quiet" | "link" | "danger" | "onInk";
const kinds: Record<Kind, { bg: string; down: string; fg: string }> = {
  primary: { bg: color.blue, down: color.bluePressed, fg: "#fff" },
  quiet: { bg: color.concrete, down: color.concrete2, fg: color.ink },
  link: { bg: "transparent", down: color.concrete, fg: color.blue },
  danger: { bg: color.warnSoft, down: "#F5D6CF", fg: color.warn },
  onInk: { bg: color.ink700, down: "#27405F", fg: "#fff" },
};
export function Btn({ label, onPress, kind = "primary", icon, busy, disabled, big, small, style, badge }: {
  label: string; onPress: () => unknown; kind?: Kind; icon?: IconName; busy?: boolean; disabled?: boolean; big?: boolean; small?: boolean; style?: StyleProp<ViewStyle>; badge?: number;
}) {
  const k = kinds[kind], off = !!(disabled || busy);
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={badge ? `${label}, ${badge} new` : label} accessibilityState={{ disabled: off, busy: !!busy }} disabled={off} onPress={() => { buzz.tap(); onPress(); }}
      style={({ pressed }) => [s.btn, { minHeight: big ? 64 : small ? 44 : 54, backgroundColor: pressed ? k.down : k.bg, opacity: disabled && !busy ? 0.45 : 1 }, style]}
    >
      {busy ? <ActivityIndicator color={k.fg} /> : icon ? <Icon name={icon} size={small ? 18 : 20} c={k.fg} /> : null}
      <Text maxFontSizeMultiplier={1.4} style={{ fontFamily: font.semi, fontSize: big ? 20 : small ? 15 : 17, color: k.fg, textAlign: "center", flexShrink: 1 }}>{label}</Text>
      {badge ? <View style={s.badge}><Text style={{ fontFamily: font.bold, fontSize: 12, color: "#fff" }}>{badge}</Text></View> : null}
    </Pressable>
  );
}

/* A tappable line: title, note, value, chevron. */
export function Line({ title, note, value, onPress, icon, last, danger, right }: {
  title: string; note?: string; value?: string; onPress?: () => void; icon?: IconName; last?: boolean; danger?: boolean; right?: ReactNode;
}) {
  const body = (
    <>
      {icon ? <Icon name={icon} c={danger ? color.warn : color.ink2} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <T v="strong" c={danger ? color.warn : color.ink}>{title}</T>
        {note ? <T v="small" c={color.muted}>{note}</T> : null}
      </View>
      {value ? <T v="strong" style={{ fontVariant: ["tabular-nums"], maxWidth: "55%", textAlign: "right" }}>{value}</T> : null}
      {right}
      {onPress && !right ? <Icon name="chevron-forward" size={18} c={color.muted} /> : null}
    </>
  );
  const st = [s.line, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.line }];
  return onPress
    ? <Pressable accessibilityRole="button" onPress={() => { buzz.tap(); onPress(); }} style={({ pressed }) => [st, pressed && { opacity: 0.55 }]}>{body}</Pressable>
    : <View style={st}>{body}</View>;
}

export function Banner({ icon, title, text, onPress, tone = "blue", busy }: { icon: IconName; title: string; text: string; onPress?: () => unknown; tone?: "blue" | "warn" | "plain"; busy?: boolean }) {
  const bg = { blue: color.blueSoft, warn: color.warnSoft, plain: color.concrete }[tone], fg = { blue: color.blue, warn: color.warn, plain: color.ink2 }[tone];
  return (
    <Pressable accessibilityRole={onPress ? "button" : undefined} disabled={!onPress || busy} onPress={onPress && (() => { buzz.tap(); onPress(); })} style={({ pressed }) => [s.banner, { backgroundColor: bg, opacity: pressed ? 0.7 : 1 }]}>
      {busy ? <ActivityIndicator color={fg} /> : <Icon name={icon} size={24} c={fg} />}
      <View style={{ flex: 1, gap: 2 }}><T v="strong">{title}</T><T v="small" c={color.ink2}>{text}</T></View>
      {onPress ? <Icon name="chevron-forward" size={18} c={fg} /> : null}
    </Pressable>
  );
}

export function Tag({ label, tone = "plain" }: { label: string; tone?: "plain" | "ok" | "warn" | "blue" }) {
  const [bg, fg] = { plain: [color.concrete, color.ink2], ok: [color.okSoft, color.ok], warn: [color.warnSoft, color.warn], blue: [color.blueSoft, color.blue] }[tone];
  return <View style={{ backgroundColor: bg, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, alignSelf: "flex-start" }}><Text maxFontSizeMultiplier={1.4} style={{ fontFamily: font.semi, fontSize: 13, color: fg }}>{label}</Text></View>;
}
export function Stats({ items }: { items: [string, string][] }) {
  return (
    <View style={s.stats}>
      {items.map(([n, l], i) => (
        <View key={l} style={[{ flex: 1, gap: 2, paddingHorizontal: 12 }, i > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: "#CFC9BE" }]}>
          <T v="title" numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2} accessibilityRole="text" style={{ fontVariant: ["tabular-nums"] }}>{n}</T>
          <T v="small" c={color.muted}>{l}</T>
        </View>
      ))}
    </View>
  );
}
export function Stars({ n, size = 18, onPick }: { n: number; size?: number; onPick?: (n: number) => void }) {
  return (
    <View style={{ flexDirection: "row", gap: onPick ? 6 : 2 }} accessible={!onPick} accessibilityLabel={onPick ? undefined : `${n} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => {
        const star = <Icon name={i <= n ? "star" : "star-outline"} size={size} c={i <= n ? color.blue : "#B7BEC8"} />;
        return onPick ? <Pressable key={i} hitSlop={4} accessibilityRole="button" accessibilityLabel={`${i} star${i > 1 ? "s" : ""}`} onPress={() => { buzz.tap(); onPick(i); }} style={{ padding: 4 }}>{star}</Pressable> : <View key={i}>{star}</View>;
      })}
    </View>
  );
}

/* ---------------------------------------------------------------- form */
export function Field({ label, hint, error, style, ...p }: TextInputProps & { label: string; hint?: string; error?: string | null; style?: StyleProp<TextStyle> }) {
  const [on, setOn] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T v="strong">{label}</T>
      <TextInput
        accessibilityLabel={label} placeholderTextColor="#8A93A0" maxFontSizeMultiplier={1.5} {...p}
        onFocus={(e) => { setOn(true); p.onFocus?.(e); }} onBlur={(e) => { setOn(false); p.onBlur?.(e); }}
        style={[s.input, { borderColor: error ? color.warn : on ? color.blue : color.line }, p.multiline && { minHeight: 110, paddingTop: 14, textAlignVertical: "top" }, style]}
      />
      {error ? <T v="small" c={color.warn} accessibilityLiveRegion="polite">{error}</T> : hint ? <T v="small" c={color.muted}>{hint}</T> : null}
    </View>
  );
}
export function Chips<V extends string>({ label, hint, options, value, onChange, multi }: {
  label?: string; hint?: string; options: { id: V; label: string }[]; value: V[]; onChange: (v: V[]) => void; multi?: boolean;
}) {
  return (
    <View style={{ gap: 8 }}>
      {label ? <T v="strong">{label}</T> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {options.map((o) => {
          const on = value.includes(o.id);
          return (
            <Pressable key={o.id} accessibilityRole={multi ? "checkbox" : "radio"} accessibilityState={{ checked: on }} accessibilityLabel={o.label}
              onPress={() => { buzz.tap(); onChange(multi ? (on ? value.filter((x) => x !== o.id) : [...value, o.id]) : [o.id]); }}
              style={[s.chip, on && { backgroundColor: color.blue, borderColor: color.blue }]}>
              <Text maxFontSizeMultiplier={1.4} style={{ fontFamily: font.medium, fontSize: 15, color: on ? "#fff" : color.ink }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {hint ? <T v="small" c={color.muted}>{hint}</T> : null}
    </View>
  );
}
export function Toggle({ value, onChange, children, label, disabled }: { value: boolean; onChange: (v: boolean) => void; children: ReactNode; label: string; disabled?: boolean }) {
  return (
    <Row style={{ paddingVertical: 8, gap: 16 }}>
      <View style={{ flex: 1 }}>{children}</View>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={(v) => { buzz.tap(); onChange(v); }} trackColor={{ true: color.blue, false: "#C9CED5" }} thumbColor="#fff" ios_backgroundColor="#C9CED5" />
    </Row>
  );
}

/* ---------------------------------------------------------------- toast and confirm */
const ToastCtx = createContext<(title: string, text?: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastHost({ children }: { children: ReactNode }) {
  const inset = useSafeAreaInsets();
  const [msg, setMsg] = useState<{ title: string; text?: string } | null>(null);
  const y = useRef(new Animated.Value(-160)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((title: string, text?: string) => {
    setMsg({ title, text });
    const slide = (to: number) => Animated.spring(y, { toValue: to, useNativeDriver: Platform.OS !== "web", bounciness: 3 }).start();
    slide(0);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => slide(-220), 3800);
  }, [y]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <Animated.View pointerEvents="none" accessibilityLiveRegion="polite" style={[s.toast, { top: inset.top + 8, transform: [{ translateY: y }] }]}>
        {msg ? <><T v="strong" c="#fff">{msg.title}</T>{msg.text ? <T v="small" c={color.onInkMuted}>{msg.text}</T> : null}</> : null}
      </Animated.View>
    </ToastCtx.Provider>
  );
}
export function ask(title: string, text: string, yes: string, danger = false): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(window.confirm(`${title}\n\n${text}`));
  return new Promise((r) => Alert.alert(title, text, [
    { text: "Cancel", style: "cancel", onPress: () => r(false) },
    { text: yes, style: danger ? "destructive" : "default", onPress: () => r(true) },
  ], { cancelable: true, onDismiss: () => r(false) }));
}

const s = StyleSheet.create({
  foot: { flexDirection: "row", gap: 10, paddingHorizontal: gutter, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 32, backgroundColor: color.paper },
  btn: { borderRadius: radius.md, paddingHorizontal: 18, paddingVertical: 8, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: color.blue, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  line: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, minHeight: 52 },
  banner: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: radius.md },
  stats: { flexDirection: "row", backgroundColor: color.concrete, borderRadius: radius.md, paddingVertical: 14, paddingHorizontal: 4 },
  input: { minHeight: 54, borderWidth: 1.5, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 12, fontFamily: font.regular, fontSize: 17, letterSpacing: 0, color: color.ink, backgroundColor: color.paper },
  chip: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 22, borderWidth: 1.5, borderColor: color.line, backgroundColor: color.paper },
  toast: { position: "absolute", left: 14, right: 14, backgroundColor: color.ink, borderRadius: radius.md, paddingHorizontal: 18, paddingVertical: 14, gap: 2, boxShadow: "0 10px 30px rgba(11,27,46,0.3)" },
});

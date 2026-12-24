import type { ExpoConfig } from "expo/config";

/*
  EAS_PROJECT_ID: printed by `npx eas-cli init`. Job alerts (push) need it.
  EXPO_PUBLIC_API_BASE: which InaSec API the build talks to (see eas.json). Defaults to production.
*/
const projectId = process.env.EAS_PROJECT_ID;

const config: ExpoConfig = {
  name: "InaSec Pro",
  slug: "inasec-pro",
  scheme: "inasecpro",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "light",
  ios: {
    bundleIdentifier: "au.com.inasec.pro",
    supportsTablet: false,
    entitlements: { "com.apple.developer.usernotifications.time-sensitive": true },
    infoPlist: { ITSAppUsesNonExemptEncryption: false },
  },
  android: {
    package: "au.com.inasec.pro",
    adaptiveIcon: { foregroundImage: "./assets/android-foreground.png", monochromeImage: "./assets/android-foreground.png", backgroundColor: "#174BFF" },
    // From Firebase, for push on Android. Added when the file exists (see README).
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
    blockedPermissions: ["android.permission.RECORD_AUDIO"],
  },
  web: { favicon: "./assets/favicon.png", bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-web-browser",
    "expo-font",
    ["expo-secure-store", { faceIDPermission: false }],
    ["expo-splash-screen", { image: "./assets/splash.png", imageWidth: 140, backgroundColor: "#174BFF" }],
    ["expo-notifications", { icon: "./assets/notification.png", color: "#174BFF", defaultChannel: "updates", mode: "production" }],
    ["expo-location", {
      // "While using the app" is enough: tracking starts from a tap and shows the system indicator while it runs.
      // No "Always" permission is requested on either platform.
      locationWhenInUsePermission: "While you're driving to a job, your customer sees you coming on their map. It starts when you tap On my way and stops when you arrive.",
      locationAlwaysAndWhenInUsePermission: false,
      locationAlwaysPermission: false,
      motionUsagePermission: false,
      isIosBackgroundLocationEnabled: true,
      isAndroidBackgroundLocationEnabled: false,
      isAndroidForegroundServiceEnabled: true,
    }],
    ["expo-image-picker", {
      cameraPermission: "Take photos of your licence, insurance and ID, or of the door when you can't get in to a job.",
      photosPermission: "Choose photos of your licence, insurance and ID.",
      microphonePermission: false,
    }],
  ],
  experiments: { typedRoutes: false },
  extra: { ...(projectId ? { eas: { projectId } } : {}) },
};

export default config;

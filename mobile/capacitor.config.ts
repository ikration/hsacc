import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.husainishop.app",
  appName: "Husaini Shop",
  webDir: "dist",
  android: { allowMixedContent: false },
  plugins: {
    // Requests go through Android's own network stack (no browser CORS checks in the way).
    CapacitorHttp: { enabled: true },
    SplashScreen: { launchShowDuration: 1500, launchAutoHide: false, backgroundColor: "#ffffff", showSpinner: false },
  },
};

export default config;

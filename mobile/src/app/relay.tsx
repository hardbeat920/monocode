import { Redirect } from "expo-router";

// Deep links like pulsecode://relay?... are handled by ConnectionProvider;
// keep a route here so Expo Router never shows "Unmatched Route".
export default function RelayRoute() {
  return <Redirect href="/" />;
}

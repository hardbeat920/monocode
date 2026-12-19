import { Redirect } from "expo-router";

// Deep links like pulsecode://pair?i=... are handled by ConnectionProvider;
// keep a route here so Expo Router never shows "Unmatched Route".
export default function PairRoute() {
  return <Redirect href="/" />;
}

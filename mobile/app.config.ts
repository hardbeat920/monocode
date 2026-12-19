import fs from "node:fs";
import path from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const base = config as ExpoConfig;
  const googleServicesPath = path.join(__dirname, "google-services.json");
  const hasGoogleServices = fs.existsSync(googleServicesPath);
  const easProjectId =
    base.extra?.eas?.projectId ?? process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim();

  return {
    ...base,
    android: {
      ...base.android,
      ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
    },
    ...(easProjectId
      ? {
          extra: {
            ...base.extra,
            eas: {
              ...(base.extra?.eas ?? {}),
              projectId: easProjectId,
            },
          },
        }
      : base.extra
        ? { extra: base.extra }
        : {}),
  };
};

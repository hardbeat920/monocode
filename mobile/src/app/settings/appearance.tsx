import { Host as UniversalHost, Slider as UniversalSlider } from "@expo/ui";
import { Host, Picker, Slider, Text as NativeText } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams } from "expo-router";
import { Fragment, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";

import { BackgroundCropPreview } from "@/features/background/BackgroundCropPreview";
import { isDefaultFraming, ZOOM_RANGE } from "@/features/background/framing";
import {
  OPACITY_RANGE,
  useEmptyBackground,
} from "@/features/background/useEmptyBackground";
import {
  useAppearancePreference,
  type AppearancePreference,
} from "@/features/settings/appearance";
import { SettingsPage, SettingsRow } from "@/features/settings/SettingsUI";
import { useCollapsedToolCalls } from "@/features/settings/toolCalls";
import { projectForRoute } from "@/features/workspace/routing";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { Icon } from "@/ui/Icon";
import {
  ACCENTS,
  paletteFor,
  radii,
  setAccent,
  setTheme,
  themedStyles,
  THEMES,
  useAccent,
  useColors,
  useScheme,
  useTheme,
  type AccentName,
  type ThemeName,
} from "@/ui/theme";

// Appearance: the open project's empty-session background first, shown as it
// will look, then light, dark or the phone's own as a native segmented
// control, the theme both are drawn in as a list, and how the transcript
// shows tool calls. An accent can be picked over any theme's own.
export default function AppearanceScreen() {
  const styles = useStyles();
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  const project = projectForRoute(useWorkspace().projects, projectId);
  const [framingActive, setFramingActive] = useState(false);
  return (
    <SettingsPage scrollEnabled={!framingActive}>
      {project ? (
        <>
          <Text style={[styles.heading, styles.firstHeading]}>
            Background image
          </Text>
          <BackgroundSection
            projectId={project.id}
            onFramingInteractionChange={setFramingActive}
          />
        </>
      ) : null}
      <Text style={[styles.heading, !project && styles.firstHeading]}>
        Color scheme
      </Text>
      <SchemeControl />
      <ThemeList />
      <AccentPicker />
      <TranscriptSection />
    </SettingsPage>
  );
}

const SCHEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const satisfies { value: AppearancePreference; label: string }[];

/** Light, dark or the phone's own, as iOS's own segmented control. */
function SchemeControl() {
  const [preference, setPreference] = useAppearancePreference();
  const colors = useColors();
  const styles = useStyles();
  // SwiftUI's segmented picker has no Android view; a row of buttons stands in.
  if (Platform.OS === "android") return (
    <View style={styles.segments}>
      {SCHEMES.map((option) => {
        const selected = preference === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => {
              void Haptics.selectionAsync();
              setPreference(option.value);
            }}
            style={[styles.segment, selected && { backgroundColor: colors.surfaceRaised }]}
          >
            <Text style={styles.segmentLabel}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <Host matchContents={{ vertical: true }}>
      <Picker
        selection={preference}
        onSelectionChange={(value) => {
          void Haptics.selectionAsync();
          setPreference(value as AppearancePreference);
        }}
        modifiers={[pickerStyle("segmented")]}
      >
        {SCHEMES.map((option) => (
          <NativeText key={option.value} modifiers={[tag(option.value)]}>
            {option.label}
          </NativeText>
        ))}
      </Picker>
    </Host>
  );
}

const THEME_NAMES = Object.keys(THEMES) as ThemeName[];

function ThemeList() {
  const colors = useColors();
  const styles = useStyles();
  const theme = useTheme();
  // The tapped row checks at once; the app redraws in its theme a frame
  // later, so the tap answers before that work starts.
  const [tapped, setTapped] = useState<ThemeName | null>(null);
  const shown = tapped ?? theme;
  const pick = (name: ThemeName) => {
    if (name === shown) return;
    void Haptics.selectionAsync();
    setTapped(name);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setTheme(name);
        setTapped(null);
      }),
    );
  };
  return (
    <>
      <Text style={styles.heading}>Theme</Text>
      <View style={styles.card}>
        {THEME_NAMES.map((name, index) => (
          <Fragment key={name}>
            {index > 0 ? <View style={styles.divider} /> : null}
            <SettingsRow
              icon={<Swatch name={name} />}
              label={THEMES[name].label}
              showChevron={false}
              accessory={
                name === shown ? (
                  <Icon name="check" size={18} color={colors.accent} />
                ) : null
              }
              onPress={() => pick(name)}
            />
          </Fragment>
        ))}
      </View>
    </>
  );
}

const ACCENT_NAMES: AccentName[] = ["theme", ...(Object.keys(ACCENTS) as AccentName[])];

/** The accent over whatever theme is picked: the theme's own first, then a
 *  row of colours, each in the scheme in use. */
function AccentPicker() {
  const styles = useStyles();
  const scheme = useScheme();
  const theme = useTheme();
  const accent = useAccent();
  // As the theme list: the tap answers before the app redraws.
  const [tapped, setTapped] = useState<AccentName | null>(null);
  const shown = tapped ?? accent;
  const pick = (name: AccentName) => {
    if (name === shown) return;
    void Haptics.selectionAsync();
    setTapped(name);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setAccent(name);
        setTapped(null);
      }),
    );
  };
  return (
    <>
      <Text style={styles.heading}>Accent color</Text>
      <View style={[styles.card, styles.accents]}>
        {ACCENT_NAMES.map((name) => {
          const fill =
            name === "theme"
              ? paletteFor(scheme, theme, "theme").accent
              : ACCENTS[name][scheme];
          const label = name === "theme" ? `${THEMES[theme].label} (theme)` : ACCENTS[name].label;
          const selected = name === shown;
          return (
            <Pressable
              key={name}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: selected }}
              hitSlop={4}
              onPress={() => pick(name)}
              style={[styles.accentRing, selected && { borderColor: fill }]}
            >
              <View style={[styles.accentDot, { backgroundColor: fill }]}>
                {name === "theme" ? (
                  <View style={styles.accentThemeMark} />
                ) : selected ? (
                  <Icon name="check" size={14} color="#ffffff" />
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.note}>
        {shown === "theme"
          ? `Using ${THEMES[theme].label}'s own accent.`
          : `${ACCENTS[shown].label} over every theme.`}{" "}
        Buttons, links and your messages in a Mono chat take it.
      </Text>
    </>
  );
}

/** Tool calls folded to their phase's label until tapped, on by default. */
function TranscriptSection() {
  const colors = useColors();
  const styles = useStyles();
  const [collapsed, setCollapsed] = useCollapsedToolCalls();
  return (
    <>
      <Text style={styles.heading}>Transcript</Text>
      <View style={styles.card}>
        <SettingsRow
          icon="wrench"
          label="Collapse tool calls"
          onPress={() => setCollapsed(!collapsed)}
          accessory={
            <Switch
              value={collapsed}
              onValueChange={setCollapsed}
              trackColor={{ true: colors.accent }}
            />
          }
        />
      </View>
      <Text style={styles.note}>
        Show only the label of the step the agent is on. Tap a step to see its
        tool calls.
      </Text>
    </>
  );
}

/** A theme in both schemes at once: its light and dark backgrounds split
 *  across a circle, its accent at the centre. */
function Swatch({ name }: { name: ThemeName }) {
  const styles = useStyles();
  // The theme as it comes, before any accent picked over it.
  const light = paletteFor("light", name, "theme");
  const dark = paletteFor("dark", name, "theme");
  return (
    <View style={styles.swatch}>
      <View style={[styles.swatchHalf, { backgroundColor: light.surface }]} />
      <View style={[styles.swatchHalf, { backgroundColor: dark.surface }]} />
      <View style={[styles.swatchAccent, { backgroundColor: dark.accent }]} />
    </View>
  );
}

/** The project's empty-session background: interactive framing preview,
 *  picked, changed or removed here, zoom & visibility controls. */
function BackgroundSection({
  projectId,
  onFramingInteractionChange,
}: {
  projectId: string;
  onFramingInteractionChange?: (active: boolean) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const controls = useEmptyBackground(projectId);
  const { settings, sourceUri, background, framingReady, busy } = controls;
  const framing = {
    positionX: settings.positionX,
    positionY: settings.positionY,
    zoom: settings.zoom,
  };
  const framingIsDefault = isDefaultFraming(framing);
  return (
    <View style={[styles.card, styles.backgroundCard]}>
      <BackgroundCropPreview
        sourceUri={sourceUri}
        background={background}
        framingReady={framingReady}
        opacity={settings.opacity}
        framing={framing}
        busy={busy}
        onFramingChange={controls.setFraming}
        onChoosePhoto={() => void controls.pickImage()}
        onInteractionChange={onFramingInteractionChange}
      />

      <View style={styles.backgroundRows}>
        {settings.image ? (
          <>
            <View style={styles.sliderSection}>
              <View style={styles.sliderHeader}>
                <Text style={styles.sliderLabel}>Zoom</Text>
                <View style={styles.sliderHeaderRight}>
                  <Text style={styles.sliderValue}>
                    {Math.round(settings.zoom * 100)}%
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Reset framing"
                    disabled={framingIsDefault}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      controls.resetFraming();
                    }}
                    style={({ pressed }) => [
                      styles.resetButton,
                      framingIsDefault && styles.resetButtonDisabled,
                      pressed && !framingIsDefault && styles.pressed,
                    ]}
                  >
                    <Text style={styles.resetButtonLabel}>Reset</Text>
                  </Pressable>
                </View>
              </View>
              {Platform.OS === "android" ? (
                <UniversalHost style={styles.slider}>
                  <UniversalSlider
                    value={settings.zoom}
                    min={ZOOM_RANGE.min}
                    max={ZOOM_RANGE.max}
                    onValueChange={(nextZoom) =>
                      controls.setFraming({ ...framing, zoom: nextZoom })
                    }
                  />
                </UniversalHost>
              ) : (
                <Host style={styles.slider}>
                  <Slider
                    value={settings.zoom}
                    min={ZOOM_RANGE.min}
                    max={ZOOM_RANGE.max}
                    step={0.01}
                    onValueChange={(nextZoom) =>
                      controls.setFraming({ ...framing, zoom: nextZoom })
                    }
                    modifiers={[
                      tint(colors.accent),
                      accessibilityLabel("Background zoom"),
                    ]}
                  />
                </Host>
              )}
            </View>
            <View style={styles.divider} />
            <View style={styles.sliderSection}>
              <View style={styles.sliderHeader}>
                <Text style={styles.sliderLabel}>Visibility</Text>
                <Text style={styles.sliderValue}>
                  {Math.round(settings.opacity * 100)}%
                </Text>
              </View>
              {Platform.OS === "android" ? (
                <UniversalHost style={styles.slider}>
                  <UniversalSlider
                    value={settings.opacity}
                    min={OPACITY_RANGE.min}
                    max={OPACITY_RANGE.max}
                    onValueChange={controls.setOpacity}
                  />
                </UniversalHost>
              ) : (
                <Host style={styles.slider}>
                  <Slider
                    value={settings.opacity}
                    min={OPACITY_RANGE.min}
                    max={OPACITY_RANGE.max}
                    step={0.01}
                    onValueChange={controls.setOpacity}
                    modifiers={[
                      tint(colors.accent),
                      accessibilityLabel("Background visibility"),
                    ]}
                  />
                </Host>
              )}
            </View>
            <View style={styles.divider} />
          </>
        ) : null}
        <SettingsRow
          icon="image"
          label={settings.image ? "Change photo" : "Choose photo"}
          onPress={() => void controls.pickImage()}
        />
        {settings.image ? (
          <>
            <View style={styles.divider} />
            <SettingsRow
              icon="trash"
              label="Remove photo"
              showChevron={false}
              destructive
              onPress={controls.removeImage}
            />
          </>
        ) : null}
      </View>
    </View>
  );
}

const useStyles = themedStyles((colors) => ({
  heading: {
    color: colors.muted,
    fontSize: 15,
    marginTop: 24,
    marginBottom: 8,
    marginLeft: 16,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.card,
    borderCurve: "continuous",
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  // Inset to the rows' labels, past their icons.
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 40,
    backgroundColor: colors.stroke,
  },
  note: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
    marginHorizontal: 16,
  },
  firstHeading: {
    marginTop: 4,
  },
  pressed: {
    opacity: 0.7,
  },
  backgroundCard: {
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 4,
  },
  // Under the preview, in line with the other cards' rows.
  backgroundRows: {
    marginTop: 6,
    marginHorizontal: -2,
  },
  sliderSection: {
    paddingTop: 8,
    paddingBottom: 2,
    paddingHorizontal: 8,
  },
  sliderHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 2,
  },
  sliderHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sliderLabel: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "500",
  },
  sliderValue: {
    color: colors.muted,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  resetButton: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
  },
  resetButtonDisabled: {
    opacity: 0.35,
  },
  resetButtonLabel: {
    color: colors.content,
    fontSize: 12,
    fontWeight: "500",
  },
  swatch: {
    width: 24,
    height: 24,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.stroke,
  },
  swatchHalf: {
    flex: 1,
    alignSelf: "stretch",
  },
  swatchAccent: {
    position: "absolute",
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  accents: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 12,
    rowGap: 10,
  },
  // A ring that takes the accent's colour once it is the one picked.
  accentRing: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  accentDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  // The theme's own: a small hollow centre, so it reads as "default".
  accentThemeMark: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: "#ffffff",
  },
  slider: {
    height: 44,
  },
  segments: {
    flexDirection: "row",
    padding: 3,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  segment: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 8,
  },
  segmentLabel: {
    color: colors.content,
    fontSize: 14,
    fontWeight: "500",
  },
}));

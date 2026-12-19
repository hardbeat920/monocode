/**
 * What the web bundle resolves in place of `@expo/ui/swift-ui`.
 *
 * That package's entry calls `requireNativeViewManager` while it loads, which
 * throws on web and leaves the browser companion on a blank screen. Its views
 * are iOS-only anyway: every screen reaches for them behind
 * `Platform.OS === "ios"`, so on web these stand-ins are constructed by the
 * imports and never drawn. Metro maps the package to this file for web
 * (metro.config.js); iOS and Android still get the real views.
 */

const View = () => null;
const modifier = () => ({});

export const Host = View;
export const HStack = View;
export const VStack = View;
export const LazyVStack = View;
export const Text = View;
export const Image = View;
export const Label = View;
export const Menu = View;
export const Picker = View;
export const Spacer = View;
export const Section = View;
export const List = View;
export const Group = View;
export const Divider = View;
export const Rectangle = View;
export const Button = View;
export const Slider = View;
export const BottomSheet = View;
export const RNHostView = View;
export const NavigationStack = View;
export const NavigationLink = View;
export const NavigationDestination = View;
export const ProgressView = View;
export const ScrollView = View;

export const accessibilityLabel = modifier;
export const animation = modifier;
export const Animation = modifier;
export const background = modifier;
export const buttonStyle = modifier;
export const clipShape = modifier;
export const containerBackground = modifier;
export const contentShape = modifier;
export const controlSize = modifier;
export const disabled = modifier;
export const font = modifier;
export const foregroundStyle = modifier;
export const frame = modifier;
export const lineLimit = modifier;
export const listRowBackground = modifier;
export const listRowInsets = modifier;
export const listSectionSpacing = modifier;
export const listStyle = modifier;
export const monospacedDigit = modifier;
export const navigationBarTitleDisplayMode = modifier;
export const navigationTitle = modifier;
export const opacity = modifier;
export const padding = modifier;
export const pickerStyle = modifier;
export const presentationDetents = modifier;
export const presentationDragIndicator = modifier;
export const refreshable = modifier;
export const rotationEffect = modifier;
export const scrollContentBackground = modifier;
export const tag = modifier;
export const tint = modifier;
export const truncationMode = modifier;

/** `shapes.circle()` and friends: opaque shape values no web view reads. */
export const shapes = new Proxy<Record<string, () => object>>(
  {},
  { get: () => modifier },
);

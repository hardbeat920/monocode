import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ os: "android" as "android" | "web" }));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return env.os;
    },
    select: <T,>(obj: Record<string, T>) => obj[env.os] ?? obj.default,
  },
  StyleSheet: {
    hairlineWidth: 1,
    absoluteFillObject: {},
    create: <T,>(styles: T) => styles,
  },
  ActivityIndicator: () => <span data-spinner />,
  Alert: { alert: vi.fn(), prompt: vi.fn() },
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
  Linking: { openURL: vi.fn() },
  Modal: ({
    visible,
    children,
  }: {
    visible: boolean;
    children: ReactNode;
  }) => (visible ? <div data-modal>{children}</div> : null),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    disabled,
  }: {
    children: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
    disabled?: boolean;
  }) => (
    <button
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  TextInput: ({
    placeholder,
    value,
    onChangeText,
  }: {
    placeholder?: string;
    value?: string;
    onChangeText?: (v: string) => void;
  }) => (
    <input
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChangeText?.(e.target.value)}
    />
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// Metro parses React Native's Flow entry; Vitest cannot, so keep the package out.
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Medium: "medium" },
}));

vi.mock("@/ui/Icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("@/ui/LiquidView", () => ({
  LiquidView: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@/features/workspace/WorkspaceProvider", () => ({
  useWorkspace: () => ({
    renameSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
  }),
}));

vi.mock("@/ui/theme", () => ({
  withAlpha: (color: string) => color,
  useScheme: () => "dark",
  useColors: () => ({
    content: "#fff",
    muted: "#888",
    faint: "#444",
    accent: "#10b981",
    sheet: "#111",
    inverse: "#000",
    additions: "#22c55e",
    deletions: "#ef4444",
  }),
  themedStyles: (create: (colors: Record<string, string>) => object) => () =>
    create({
      content: "#fff",
      muted: "#888",
      faint: "#444",
      accent: "#10b981",
      sheet: "#111",
      inverse: "#000",
      additions: "#22c55e",
      deletions: "#ef4444",
    }),
}));

import { CommitSheet } from "@/features/changes/CommitSheet";
import { PairingLinkSheet } from "@/features/connection/PairingLinkSheet";
import { SessionErrorSheet } from "@/features/sessions/SessionErrorSheet";
import { SessionActionDialogs } from "@/features/sessions/SessionActionDialogs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("Cross-platform Android and Web sheets", () => {
  beforeEach(() => {
    env.os = "android";
  });

  for (const os of ["android", "web"] as const) {
    it(`renders CommitSheet, PairingLinkSheet, SessionErrorSheet, and SessionActionDialogs cleanly on ${os}`, () => {
      env.os = os;
      const container = document.createElement("div");
      const root = createRoot(container);
      act(() => {
        root.render(
          <>
            <CommitSheet
              isPresented
              onDismiss={() => {}}
              status={{
                branch: "main",
                files: 2,
                remote: true,
                upstream: true,
                defaultBranch: "main",
                ahead: 1,
                behind: 0,
                aheadOfDefault: 1,
                canGenerate: true,
                pr: null,
              }}
              error={null}
              staged={2}
              changed={3}
              additions={10}
              deletions={4}
              run={async () => ({})}
              onChanged={() => {}}
            />
            <PairingLinkSheet
              isPresented
              onDismiss={() => {}}
              onConnect={() => {}}
            />
            <SessionErrorSheet
              isPresented
              message="Authentication expired"
              onDismiss={() => {}}
            />
            <SessionActionDialogs
              renaming={{
                id: "s1",
                title: "Auth Bug",
                harness: "claude",
                model: "sonnet",
                branch: "main",
                busy: false,
                projectId: "p1",
                updatedAt: 1,
              }}
              actionSession={null}
              onCancelRename={() => {}}
              onSubmitRename={() => {}}
              onCloseActions={() => {}}
              onPickRename={() => {}}
              onPickDelete={() => {}}
            />
          </>,
        );
      });
      expect(container.textContent).toContain("Commit");
      expect(container.textContent).toContain("Paste a pairing link");
      expect(container.textContent).toContain("Authentication expired");
      expect(container.textContent).toContain("Rename session");
      expect(container.innerHTML).toContain('placeholder="pulsecode://pair…"');
      act(() => root.unmount());
    });
  }
});

import type { ReactNode } from "react";
import { Modal, Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { themedStyles, useColors } from "./theme";

export type AdaptiveBottomSheetProps = {
  isPresented: boolean;
  onDismiss: () => void;
  height?: number;
  containerColor?: string;
  children: ReactNode;
};

export function AdaptiveBottomSheet({
  isPresented,
  onDismiss,
  height,
  containerColor,
  children,
}: AdaptiveBottomSheetProps) {
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  if (!isPresented) return null;

  return (
    <Modal
      visible={isPresented}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onDismiss}
    >
      {/* The keyboard lifts the sheet rather than covering its inputs. */}
      <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close sheet"
          onPress={onDismiss}
          style={styles.backdrop}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: containerColor ?? colors.sheet },
            // Edge-to-edge navigation: the sheet's buttons stay above it.
            { paddingBottom: insets.bottom },
            height != null ? { minHeight: Math.min(height, 560) } : null,
          ]}
        >
          <View style={styles.handle} />
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = themedStyles((colors) => ({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: "hidden",
    maxHeight: "90%",
    width: "100%",
  },
  handle: {
    alignSelf: "center",
    marginTop: 8,
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.faint,
  },
}));

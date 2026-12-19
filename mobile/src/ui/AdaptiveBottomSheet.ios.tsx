import { BottomSheet, RNHostView } from "@expo/ui";
import { frame } from "@expo/ui/swift-ui/modifiers";
import type { AdaptiveBottomSheetProps } from "./AdaptiveBottomSheet";

export function AdaptiveBottomSheet({
  isPresented,
  onDismiss,
  height,
  containerColor,
  children,
}: AdaptiveBottomSheetProps) {
  if (height != null) {
    return (
      <BottomSheet
        isPresented={isPresented}
        onDismiss={onDismiss}
        snapPoints={[{ height }]}
        contentPadding={0}
        modifiers={[
          frame({
            maxWidth: Infinity,
            maxHeight: Infinity,
            alignment: "topLeading",
          }),
        ]}
      >
        <RNHostView>{<>{children}</>}</RNHostView>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet
      isPresented={isPresented}
      onDismiss={onDismiss}
      contentPadding={0}
      containerColor={containerColor}
    >
      <RNHostView matchContents={{ vertical: true }}>{<>{children}</>}</RNHostView>
    </BottomSheet>
  );
}

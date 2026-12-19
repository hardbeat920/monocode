import { router, Stack, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { HeaderBlur, HeaderButton } from "@/features/files/codeScreen";
import {
  ApprovalsScreen,
  type ApprovalParams,
} from "@/features/approvals/ApprovalsScreen";
import { useColors } from "@/ui/theme";

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

// A tool call waiting for approval, opened from a notification: its own
// screen over the app, with the request's details and Allow or Deny.
export default function ApprovalRoute() {
  const raw = useLocalSearchParams() as RawParams;
  const headerHeight = useHeaderHeight();
  const colors = useColors();
  const params: ApprovalParams = {
    projectId: first(raw.projectId),
    sessionId: first(raw.sessionId),
    conversationId: first(raw.conversationId),
    monoId: first(raw.monoId),
    requestId: first(raw.requestId),
    taskId: first(raw.taskId),
    command: first(raw.command),
    expiresAt: first(raw.expiresAt),
    intent: first(raw.intent),
  };
  return (
    <GestureHandlerRootView style={styles.root}>
      <Stack.Screen
        options={{
          title: "Approval",
          headerLeft: () => (
            <HeaderButton icon="close" label="Close" onPress={() => router.back()} />
          ),
        }}
      />
      <View
        style={[
          styles.content,
          { paddingTop: headerHeight, backgroundColor: colors.background },
        ]}
      >
        <ApprovalsScreen params={params} />
      </View>
      <HeaderBlur color={colors.background} />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
});

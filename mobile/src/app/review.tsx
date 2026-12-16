import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import {
  CodeHeaderTitle,
  HeaderBlur,
  HeaderButton,
} from "@/features/files/codeScreen";
import { SheetLayout } from "@/features/sessions/SessionScreen";
import { SessionReviewScreen } from "@/features/sessions/SessionReviewScreen";
import type { Project } from "@/features/workspace/types";
import { projectForRoute } from "@/features/workspace/routing";
import { useWorkspace } from "@/features/workspace/WorkspaceProvider";
import { useColors } from "@/ui/theme";

// A session's working copy as a read-only diff review, presented as a native
// modal over it (see the root layout).
export default function ReviewRoute() {
  const { projectId, sessionId, worktreePath, harness } = useLocalSearchParams<{
    projectId: string;
    sessionId?: string;
    worktreePath?: string;
    harness?: string;
  }>();
  const workspace = useWorkspace();
  // Router params arrive decoded, so the project's ID may come back as its
  // path; requests need the catalog's ID.
  const project =
    projectForRoute(workspace.allProjects, projectId) ??
    projectForRoute(workspace.projects, projectId);
  if (!project) return <Redirect href="/" />;
  return (
    <ProjectReview
      project={project}
      sessionId={sessionId || undefined}
      worktreePath={worktreePath || undefined}
      harness={harness || undefined}
    />
  );
}

function ProjectReview({
  project,
  sessionId,
  worktreePath,
  harness,
}: {
  project: Project;
  sessionId?: string;
  worktreePath?: string;
  harness?: string;
}) {
  const headerHeight = useHeaderHeight();
  const colors = useColors();
  return (
    // A modal is its own native view hierarchy, so its gestures need their own root.
    <GestureHandlerRootView style={styles.root}>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <CodeHeaderTitle name="Review changes">
              {project.branch || project.name}
            </CodeHeaderTitle>
          ),
          headerLeft: () => (
            <HeaderButton
              icon="close"
              label="Close"
              onPress={() => router.back()}
            />
          ),
        }}
      />
      <SheetLayout top={headerHeight}>
        <SessionReviewScreen
          projectId={project.id}
          sessionId={sessionId}
          worktreePath={worktreePath}
          harness={harness}
        />
      </SheetLayout>
      <HeaderBlur color={colors.background} />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

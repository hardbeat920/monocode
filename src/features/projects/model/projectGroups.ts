import { pathKey } from "../../../shared/lib/paths";
import { PROJECT_MASCOTS } from "./projectMascots";
import { TAB_GROUP_COLORS, tabGroupColor } from "../../workspace/model/tabGroups";
import { notifyProjectPathsChanged } from "./recents";
import { schedulePreferencesMirror } from "../../settings/model/kvPreferences";

const GROUPS_KEY = "pulsecode.projectGroups";
const ASSIGNMENTS_KEY = "pulsecode.projectGroupAssignments";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type ProjectGroup = {
  id: string;
  name: string;
  collapsed: boolean;
  colorIndex?: number;
  customColor?: string;
  mascot?: string;
};

function normalizeGroup(value: unknown): ProjectGroup | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<ProjectGroup>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.name !== "string" || !candidate.name.trim()) return null;

  const colorIndex =
    typeof candidate.colorIndex === "number" &&
    Number.isInteger(candidate.colorIndex) &&
    candidate.colorIndex >= 0 &&
    candidate.colorIndex < TAB_GROUP_COLORS.length
      ? candidate.colorIndex
      : undefined;
  const customColor =
    typeof candidate.customColor === "string" &&
    HEX_COLOR_RE.test(candidate.customColor)
      ? candidate.customColor.toLowerCase()
      : undefined;
  const mascot =
    typeof candidate.mascot === "string" &&
    PROJECT_MASCOTS.some((item) => item.name === candidate.mascot)
      ? candidate.mascot
      : undefined;

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    collapsed: candidate.collapsed === true,
    ...(customColor
      ? { customColor }
      : colorIndex == null
        ? {}
        : { colorIndex }),
    ...(mascot ? { mascot } : {}),
  };
}

export function loadProjectGroups(): ProjectGroup[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(GROUPS_KEY) ?? "[]",
    );
    if (!Array.isArray(parsed)) return [];
    const groups: ProjectGroup[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      const group = normalizeGroup(value);
      if (!group || seen.has(group.id)) continue;
      seen.add(group.id);
      groups.push(group);
    }
    return groups;
  } catch {
    return [];
  }
}

export function saveProjectGroups(groups: ProjectGroup[]): boolean {
  const normalized = groups.flatMap((group) => {
    const value = normalizeGroup(group);
    return value ? [value] : [];
  });
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(normalized));
    schedulePreferencesMirror();
    notifyProjectPathsChanged();
    return true;
  } catch {
    return false;
  }
}

export function loadProjectGroupAssignments(
  groups = loadProjectGroups(),
): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(ASSIGNMENTS_KEY) ?? "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const groupIds = new Set(groups.map((group) => group.id));
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          Boolean(entry[0]) &&
          typeof entry[1] === "string" &&
          groupIds.has(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

export function saveProjectGroupAssignments(
  assignments: Record<string, string>,
): boolean {
  try {
    localStorage.setItem(ASSIGNMENTS_KEY, JSON.stringify(assignments));
    schedulePreferencesMirror();
    notifyProjectPathsChanged();
    return true;
  } catch {
    return false;
  }
}

export function projectGroupIdForPath(
  path: string,
  assignments: Record<string, string>,
): string | undefined {
  return assignments[pathKey(path)];
}

export function setProjectGroupAssignment(
  path: string,
  groupId: string | null,
): Record<string, string> {
  const next = loadProjectGroupAssignments();
  const key = pathKey(path);
  if (groupId == null) delete next[key];
  else if (loadProjectGroups().some((group) => group.id === groupId)) {
    next[key] = groupId;
  }
  saveProjectGroupAssignments(next);
  return next;
}

export function removeProjectGroupAssignment(path: string): void {
  setProjectGroupAssignment(path, null);
}

export function rebaseProjectGroupAssignment(from: string, to: string): void {
  const next = loadProjectGroupAssignments();
  const oldKey = pathKey(from);
  const newKey = pathKey(to);
  if (oldKey === newKey || !(oldKey in next)) return;
  if (!(newKey in next)) next[newKey] = next[oldKey];
  delete next[oldKey];
  saveProjectGroupAssignments(next);
}

export function updateProjectGroup(
  id: string,
  update: (group: ProjectGroup) => ProjectGroup,
): void {
  const current = loadProjectGroups();
  if (!current.some((group) => group.id === id)) return;
  saveProjectGroups(
    current.map((group) => (group.id === id ? update(group) : group)),
  );
}

/** Reorders groups to match `ids`; groups missing from `ids` keep their place after it. */
export function reorderProjectGroups(ids: string[]): void {
  const current = loadProjectGroups();
  const byId = new Map(current.map((group) => [group.id, group]));
  const ordered = ids.flatMap((id) => {
    const group = byId.get(id);
    byId.delete(id);
    return group ? [group] : [];
  });
  saveProjectGroups([...ordered, ...byId.values()]);
}

/** Removes the group; its projects become ungrouped. */
export function deleteProjectGroup(id: string): boolean {
  const nextGroups = loadProjectGroups().filter((group) => group.id !== id);
  if (!saveProjectGroups(nextGroups)) return false;
  saveProjectGroupAssignments(loadProjectGroupAssignments(nextGroups));
  return true;
}

export function projectGroupColor(group: ProjectGroup): string {
  if (group.customColor) return group.customColor;
  if (
    group.colorIndex != null &&
    group.colorIndex >= 0 &&
    group.colorIndex < TAB_GROUP_COLORS.length
  ) {
    return TAB_GROUP_COLORS[group.colorIndex];
  }
  return tabGroupColor(group.id);
}

export function nextProjectGroupName(groups: ProjectGroup[]): string {
  const names = new Set(groups.map((group) => group.name.toLocaleLowerCase()));
  if (!names.has("new group")) return "New group";
  for (let suffix = 2; ; suffix += 1) {
    const name = `New group ${suffix}`;
    if (!names.has(name.toLocaleLowerCase())) return name;
  }
}

export function createProjectGroup(groups: ProjectGroup[]): ProjectGroup {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  return {
    id,
    name: nextProjectGroupName(groups),
    collapsed: false,
  };
}

import { hasReadableText } from "../../../../features/sessions/model/transcriptActivity";
import type { HarnessEvent } from "../../core/types";
import {
  asRecord,
  previewFromTool,
  stringField,
  textFromContent,
  toolKindFromName,
  toolTitle,
} from "./piProtocol";

export type AsyncAgentJobRef = {
  rowId: string;
  title: string;
  agentModel?: string;
};

type SnapshotRow = {
  rowId: string;
  entry: Record<string, unknown>;
  final: Record<string, unknown>;
  name: string;
  model?: string;
  status: "completed" | "failed" | "in_progress";
};

function snapshotRows(
  callId: string,
  input: Record<string, unknown>,
  result: unknown,
  completed: boolean,
  isError: boolean,
): {
  batch: boolean;
  rows: SnapshotRow[];
} | null {
  const details = asRecord(asRecord(result)?.details);
  if (!details) return null;
  const results = records(details.results);
  const progress = records(details.progress);
  const entries = progress.length ? progress : results;
  if (!entries.length) return null;
  const batch =
    entries.length > 1 ||
    Array.isArray(input.tasks) ||
    Array.isArray(input.chain);
  const background = asRecord(details.async)?.state === "running";
  const rows = entries.map((entry, index) => {
    const key = entry.index ?? index;
    const rowId = batch ? `${callId}:agent:${key}` : callId;
    const final = progress.length
      ? (results.find(
          (item) =>
            (item.id === entry.id && item.id != null) || item.index === key,
        ) ?? {})
      : entry;
    const failed =
      entry.status === "failed" ||
      entry.status === "aborted" ||
      final.aborted === true ||
      final.stopReason === "error" ||
      final.stopReason === "aborted" ||
      (typeof final.exitCode === "number" && final.exitCode > 0) ||
      (completed && isError && final.exitCode == null && entry.status == null);
    const name =
      stringField(entry, "description") ??
      stringField(entry, "task") ??
      stringField(entry, "agent") ??
      "Subagent";
    const model =
      stringField(entry, "model") ??
      stringField(final, "model") ??
      records(final.messages)
        .filter((message) => message.role === "assistant")
        .map((message) => stringField(message, "model"))
        .filter(Boolean)
        .slice(-1)[0];
    const status: SnapshotRow["status"] = failed
      ? "failed"
      : entry.status === "completed" || (completed && !background)
        ? "completed"
        : "in_progress";
    return {
      rowId,
      entry,
      final,
      name,
      model,
      status,
    };
  });
  return { batch, rows };
}

/** Track background omp `task` job ids so a later `wait` tool result can settle them. */
export function registerAsyncSubagentJobs(
  callId: string,
  input: Record<string, unknown>,
  result: unknown,
  completed: boolean,
  isError: boolean,
  jobs: Map<string, AsyncAgentJobRef>,
): void {
  const snapshot = snapshotRows(callId, input, result, completed, isError);
  if (!snapshot) return;
  for (const row of snapshot.rows) {
    const jobId = stringField(row.entry, "id") ?? stringField(row.final, "id");
    if (!jobId) continue;
    if (row.status === "in_progress") {
      jobs.set(jobId, {
        rowId: row.rowId,
        title: row.name,
        ...(row.model ? { agentModel: row.model } : {}),
      });
    } else {
      jobs.delete(jobId);
    }
  }
}

/** Update async subagent cards when `omp`'s `wait` tool reports completed or failed jobs. */
export function waitSubagentEvents(
  jobs: Map<string, AsyncAgentJobRef>,
  result: unknown,
): HarnessEvent[] {
  if (!jobs.size) return [];
  const details = asRecord(asRecord(result)?.details);
  if (!details) return [];
  const jobRecords = records(details.jobs);
  if (!jobRecords.length) return [];
  const events: HarnessEvent[] = [];
  for (const job of jobRecords) {
    const type = stringField(job, "type");
    if (type && type !== "task") continue;
    const jobId = stringField(job, "id");
    if (!jobId) continue;
    const tracked = jobs.get(jobId);
    if (!tracked) continue;
    const rawStatus = stringField(job, "status")?.toLowerCase();
    const status =
      rawStatus === "completed" || rawStatus === "success"
        ? ("completed" as const)
        : rawStatus === "failed" ||
            rawStatus === "error" ||
            rawStatus === "errored" ||
            rawStatus === "aborted" ||
            rawStatus === "cancelled" ||
            rawStatus === "canceled"
          ? ("failed" as const)
          : null;
    if (!status) continue;
    const agentModel =
      stringField(job, "resolvedModelIdentity") ??
      stringField(job, "resolvedModel") ??
      tracked.agentModel;
    const detail =
      extractTaskResultTag(stringField(job, "resultText")) ??
      stringField(job, "output") ??
      stringField(job, "errorMessage") ??
      stringField(job, "error") ??
      (status === "failed" ? "Subagent failed." : undefined);
    events.push({
      type: "tool.updated",
      callId: tracked.rowId,
      kind: "agent",
      title: tracked.title,
      status,
      ...(agentModel ? { agentModel } : {}),
      ...(detail ? { detail } : {}),
    });
    jobs.delete(jobId);
  }
  return events;
}

function extractTaskResultTag(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const outputMatch = /<output>\s*([\s\S]*?)\s*<\/output>/i.exec(raw);
  if (outputMatch?.[1]?.trim()) return outputMatch[1].trim();
  const errorMatch = /<error>\s*([\s\S]*?)\s*<\/error>/i.exec(raw);
  if (errorMatch?.[1]?.trim()) return errorMatch[1].trim();
  return raw;
}

/** Pi extension results and omp TaskToolDetails are cumulative snapshots. */
export function piSubagentEvents(
  callId: string,
  input: Record<string, unknown>,
  result: unknown,
  completed: boolean,
  isError = false,
): HarnessEvent[] {
  const snapshot = snapshotRows(callId, input, result, completed, isError);
  if (!snapshot) return [];
  const { batch, rows } = snapshot;
  const events: HarnessEvent[] = [];
  if (batch) {
    events.push({
      type: "tool.updated",
      callId,
      kind: "other",
      title: "Delegate subagents",
    });
  }
  rows.forEach(({ rowId, entry, final, name, model, status }) => {
    const agentType = stringField(entry, "agent");
    const report =
      stringField(final, "output") ??
      stringField(final, "errorMessage") ??
      stringField(final, "error") ??
      (status === "failed"
        ? (stringField(final, "stderr") ?? "Subagent failed.")
        : undefined);
    events.push({
      type: "tool.updated",
      callId: rowId,
      kind: "agent",
      title: name,
      status,
      ...(model ? { agentModel: model } : {}),
      ...(report ? { detail: report } : {}),
    });
    const emit = (
      step: Omit<
        Extract<HarnessEvent, { type: "agent.step" }>,
        "type" | "callId" | "agentName" | "agentType"
      >,
    ) => {
      events.push({
        type: "agent.step",
        callId: rowId,
        agentName: name,
        agentType,
        ...step,
      });
    };
    const messages = records(final.messages);
    const toolResults = new Map(
      records(final.messages)
        .filter((message) => message.role === "toolResult")
        .map((message) => [message.toolCallId, message]),
    );
    messages.forEach((message, messageIndex) => {
      if (message.role !== "assistant") return;
      records(message.content).forEach((part, partIndex) => {
        const stepId = `${rowId}:message:${messageIndex}:${partIndex}`;
        if (part.type === "text" || part.type === "thinking") {
          const text = stringField(
            part,
            part.type === "text" ? "text" : "thinking",
          );
          if (text && (part.type === "thinking" || hasReadableText(text)))
            emit({
              stepId,
              kind: part.type === "text" ? "message" : "reasoning",
              text,
            });
        } else if (part.type === "toolCall") {
          const id = stringField(part, "id");
          const tool = stringField(part, "name") ?? "tool";
          const args = asRecord(part.arguments) ?? {};
          const outcome = toolResults.get(id);
          const output = textFromContent(outcome?.content);
          emit({
            stepId: `${rowId}:tool:${id ?? `${messageIndex}:${partIndex}`}`,
            kind: "tool",
            text: toolTitle(tool, args),
            toolKind: toolKindFromName(tool),
            status: outcome
              ? outcome.isError
                ? "failed"
                : "completed"
              : status === "in_progress"
                ? "in_progress"
                : status,
            // Only a failure earns detail: a preview's output is never shown
            // on the row, so this is the one place the error can be read.
            ...(outcome?.isError && output ? { detail: output } : {}),
            preview: previewFromTool(tool, args, output),
          });
        }
      });
    });
    // omp reports newest-first bounded tails and an increasing toolCount.
    const count = typeof entry.toolCount === "number" ? entry.toolCount : 0;
    const current = stringField(entry, "currentTool");
    records(entry.recentTools)
      .slice()
      .reverse()
      .forEach((tool, index, all) => {
        const name = stringField(tool, "tool");
        if (!name) return;
        const number = count - (current ? 1 : 0) - all.length + index + 1;
        emit({
          stepId: `${rowId}:tool:${number}`,
          kind: "tool",
          text: [name, stringField(tool, "args")].filter(Boolean).join(" "),
          toolKind: toolKindFromName(name),
          status: "completed",
        });
      });
    if (current)
      emit({
        stepId: `${rowId}:tool:${count}`,
        kind: "tool",
        text: [current, stringField(entry, "currentToolArgs")]
          .filter(Boolean)
          .join(" "),
        toolKind: toolKindFromName(current),
        status,
      });
    const output = Array.isArray(entry.recentOutput)
      ? entry.recentOutput
          .filter((line): line is string => typeof line === "string")
          .slice()
          .reverse()
          .join("\n")
      : "";
    if (output)
      emit({
        stepId: `${rowId}:output:${entry.requests ?? count}`,
        kind: "message",
        text: output,
      });
  });
  return events;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.flatMap<Record<string, unknown>>((item) => asRecord(item) ?? [])
    : [];
}

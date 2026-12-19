import { applyCodebaseIndexToTurn } from "../../codebase/codebaseMentions";
import { applyFileMentionsToTurn } from "../../files/model/fileMentions";
import { applyNotesToTurn } from "../../notes";
import { applyProjectMemoryToTurn } from "../../rules/model/projectMemory";
import {
  applySkillsToTurn,
  warmNativeSkills,
  isNativeCommandPrompt,
  type SkillCatalogContext,
} from "../../skills/model/skills";
import { nativeCommandPrompt } from "../../../integrations/harness/core/nativeCommands";

export async function preparePrompt(
  text: string,
  context: SkillCatalogContext,
): Promise<string> {
  warmNativeSkills(context);
  if (isNativeCommandPrompt(text, context.harness))
    return nativeCommandPrompt(context.harness, text);
  const withFiles = await applyFileMentionsToTurn(text, context.cwd);
  const withCodebase = await applyCodebaseIndexToTurn(withFiles, context.cwd);
  const withNotes = await applyNotesToTurn(withCodebase);
  const withMemory = await applyProjectMemoryToTurn(withNotes, context.cwd);
  return applySkillsToTurn(withMemory, context);
}

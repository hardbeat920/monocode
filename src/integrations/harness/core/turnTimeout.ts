import { loadAgentTurnTimeout } from "../../../features/settings/model/settings";
import type { RequestOptions } from "./jsonRpc";

/** Timeout arguments for a turn request: the user's Agent turn timeout,
 *  counted from the agent's last message. 0 (Never) sets no deadline. */
export function turnTimeout(): [number, RequestOptions] {
  return [loadAgentTurnTimeout() * 60_000, { idle: true }];
}

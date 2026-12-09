import {
  bindKovaSession,
  cancelKovaTurn,
  forgetKovaSession,
  respondKovaApproval,
  sendKovaTurn,
  steerKovaTurn,
  stopKovaSession,
} from "./kova";
import { refreshKovaCatalog } from "./kovaCatalog";
import { registerHarness, type HarnessAdapter } from "../../core/registry";

export const kovaAdapter: HarnessAdapter = {
  id: "kova",
  live: true,
  canSteer: false,
  sendTurn: sendKovaTurn,
  steerTurn: steerKovaTurn,
  cancelTurn: cancelKovaTurn,
  respondApproval: respondKovaApproval,
  stopSession: stopKovaSession,
  forgetSession: forgetKovaSession,
  bindSession: bindKovaSession,
  refreshCatalog: refreshKovaCatalog,
};

let registered = false;

export function ensureKovaRegistered(): void {
  if (registered) return;
  registerHarness(kovaAdapter);
  registered = true;
}

import type { TaskGroup } from "../types.js";
import { t } from "./i18n.js";

export type ModelAllowlist = NonNullable<TaskGroup["modelAllowlist"]>;

/** Explicit choices are binding. A preference or a CLI default may only fill a missing choice. */
export function resolveTaskModel(
  list: ModelAllowlist | undefined,
  agent: string,
  requested?: string,
  preferred?: string,
): string | undefined {
  const model = requested?.trim();
  if (list === undefined) return model || preferred;
  const allowed = Object.hasOwn(list, agent) ? list[agent] : undefined;
  if (!allowed?.length) throw new Error(t("taskAgentDenied", agent, Object.keys(list).join(", ")));
  if (model && !allowed.includes(model)) {
    throw new Error(t("taskModelDenied", agent, model, allowed.join(", ")));
  }
  return model || (preferred && allowed.includes(preferred) ? preferred : allowed[0]);
}

export function checkModelCommand(list: ModelAllowlist | undefined, text: string): void {
  if (list && /^\/(?:models?|provider)(?:\s|$)/i.test(text.trimStart())) {
    throw new Error(t("taskModelCommand"));
  }
}

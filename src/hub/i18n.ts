import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_LOCALE, matchLocale, translate } from "../ui/locale.js";

const requestLocale = new AsyncLocalStorage<string>();
const processLocale = matchLocale(process.env.RTM_LANG) ?? DEFAULT_LOCALE;

export const HUB_MESSAGES: Record<string, readonly [string, string]> = {
  taskModelsRequired: ["请至少选择一个主导 Agent 的模型。", "Select at least one model for the lead agent."],
  taskAgentDenied: ["本任务未允许 {1}。可用 Agent 为 {2}。", "This task does not allow {1}. Allowed agents are {2}."],
  taskModelDenied: ["本任务不允许 {1} 使用 {2}。可用模型为 {3}。", "This task does not allow {1} to use {2}. Allowed models are {3}."],
  taskModelUnconfirmed: ["{1} 未确认使用指定模型 {2}，已阻止发送。", "{1} did not confirm model {2}. The prompt was blocked."],
  taskModelCommand: ["本任务限制了模型，请用输入框旁的模型选择器切换。", "This task limits models. Use the model selector beside the input."],
  taskSessionMismatch: ["会话与任务不匹配。", "The session does not belong to this task."],
  boardNudgeSummary: ["任务还没报告交付，已提醒主导", "Task not reported yet; the lead was reminded"],
  boardResumeSummary: ["已让主导继续这个任务", "The lead was asked to continue this task"],
  invalidGateOutputPattern: [
    "步骤「{1}」的门禁正则无效：{2}",
    "Invalid gate regex pattern for step \"{1}\": {2}",
  ],
};

export function negotiateLocale(header?: string): string {
  const preferences = (header ?? "").split(",").map((entry) => {
    const [language, ...parameters] = entry.trim().split(";");
    const quality = parameters.find((part) => part.trim().startsWith("q="));
    return { locale: matchLocale(language), weight: quality === undefined ? 1 : Number(quality.trim().slice(2)) };
  });
  preferences.sort((a, b) => b.weight - a.weight);
  return preferences.find(({ locale, weight }) => locale && weight > 0 && weight <= 1)?.locale ?? DEFAULT_LOCALE;
}

export function getLocale(): string {
  return requestLocale.getStore() ?? processLocale;
}

export function withLocale<T>(locale: string, callback: () => T): T {
  return requestLocale.run(locale, callback);
}

export function t(key: string, ...values: unknown[]): string {
  if (Object.hasOwn(HUB_MESSAGES, key)) {
    const entry = HUB_MESSAGES[key];
    const template = getLocale() === "en" ? entry[1] : entry[0];
    return template.replace(/\{([1-9]\d*)\}/g, (placeholder, index) => (
      Number(index) <= values.length ? String(values[Number(index) - 1] ?? "") : placeholder
    ));
  }
  return translate(getLocale(), key, ...values);
}

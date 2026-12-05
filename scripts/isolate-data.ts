// Imported first by every verify and benchmark script: points the hub's install-level data
// (tasks, settings, uploads, runtime info) at a throwaway directory, so a test run can never
// read or change the data of the real installation. Child processes inherit the setting.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.RTM_DATA_DIR) {
  process.env.RTM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rtm-test-data-"));
}

// Every script talks to its hub as the workbench page would: one fixed key, added to each
// request to a local hub. Child processes inherit the key the same way as the data directory.
process.env.RTM_UI_KEY ??= "test-ui-key-0123456789abcdefghij";
export const TEST_UI_KEY = process.env.RTM_UI_KEY;

/** `ws://.../ws` with the key, since a script has no cookie. */
export function wsUrl(hubUrl: string): string {
  return `${hubUrl.replace(/^http/, "ws")}/ws?k=${encodeURIComponent(TEST_UI_KEY)}`;
}

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(target)) return realFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has("authorization")) headers.set("authorization", `Bearer ${TEST_UI_KEY}`);
  return realFetch(input, { ...init, headers });
}) as typeof fetch;

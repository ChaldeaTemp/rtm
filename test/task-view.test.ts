import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error plain browser module without declarations
import { isPlaceholderGroup, visibleTaskGroups } from "../src/ui/task-view.js";

function state(extra: Record<string, unknown> = {}) {
  const group = { groupId: "grp-default", defaultTitleNumber: 1 };
  return {
    group,
    state: {
      taskGroups: new Map([[group.groupId, group]]),
      sessions: new Map(),
      workflows: new Map(),
      messagesByStream: new Map(),
      groupsWithMessages: new Set<string>(),
      ...extra,
    },
  };
}

test("the untouched first task is a placeholder and stays hidden", () => {
  const { group, state: s } = state();
  assert.equal(isPlaceholderGroup(group, s), true);
  assert.deepEqual(visibleTaskGroups(s), []);
});

test("a task with history is shown even before its messages are loaded", () => {
  const { group, state: s } = state({ groupsWithMessages: new Set(["grp-default"]) });
  assert.equal(isPlaceholderGroup(group, s), false);
});

test("loaded messages count as history too", () => {
  const { group, state: s } = state({ messagesByStream: new Map([["lead:grp-default", [{ groupId: "grp-default" }]]]) });
  assert.equal(isPlaceholderGroup(group, s), false);
});

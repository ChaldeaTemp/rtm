import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readWorkspacePreview } from "../src/hub/workspace-preview.js";
import { linkedFiles, renderMarkdown } from "../src/ui/markdown.js";

test("local deliverables in a Markdown table retain their label and path", () => {
  const md = "| 文档 | 内容 |\n| --- | --- |\n| [用户评审稿](./专项设计/评审 文件(一).md) | 验证 |";
  assert.deepEqual(linkedFiles(md), [{title:"用户评审稿", path:"./专项设计/评审 文件(一).md"}]);
  assert.match(renderMarkdown(md), /data-file-path="\.\/专项设计\/评审 文件\(一\)\.md">用户评审稿<\/button>/);
  assert.deepEqual(linkedFiles("[unsafe](javascript:alert(1)) [remote](https://example.org/a.md)"), []);
});

test("reader confines local previews to the task and rejects protected files and directory escapes", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "rtm-preview-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, "task");
  const other = path.join(temp, "task-other");
  await fs.mkdir(root);
  await fs.mkdir(other);
  await fs.writeFile(path.join(root, "评审 文件(一).md"), "# 评审");
  await fs.writeFile(path.join(root, ".env.local"), "private");
  await fs.writeFile(path.join(other, "other.md"), "other");
  await fs.symlink(other, path.join(root, "out"), process.platform === "win32" ? "junction" : "dir");
  const result = await readWorkspacePreview([root], "./评审 文件(一).md");
  assert.equal(result.text, "# 评审");
  assert.equal(result.markdown, true);
  for (const input of ["../task-other/other.md", "out/other.md", ".env.local", "//remote/doc.md"]) {
    await assert.rejects(readWorkspacePreview([root], input));
  }
});

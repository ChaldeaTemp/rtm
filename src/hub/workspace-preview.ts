import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Only the UI can read a regular file under the task's existing roots. Reject
// remote paths and junction escapes before reading. Never serve executable HTML.
export async function readWorkspacePreview(roots: string[], requested: string, attachment = false) {
  const clean = (p: string) => {
    if (!p || p.includes("\0") || /^[\\/]{2}/.test(p) || (process.platform === "win32" && p.replace(/^[a-z]:/i, "").includes(":")))
      throw new Error("不支持该文件路径");
    return p;
  };
  const local = /^file:\/\//i.test(requested) ? fileURLToPath(requested) : requested;
  const resolved = clean(path.resolve(clean(roots[0]!), clean(local)));
  const within = (root: string, file: string) => {
    const rel = path.relative(root, file);
    return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
  };
  let real: string | undefined;
  for (const root of roots) {
    if (!root || !within(root, resolved)) continue;
    const base = await fs.realpath(clean(root));
    const canonical = await fs.realpath(resolved);
    if (within(base, canonical)) { real = canonical; break; }
  }
  if (!real || (!attachment && /(?:^|[\\/])(?:\.git|\.rtm|\.ssh|\.env(?:\..*)?|\.npmrc|[^/\\]+\.(?:key|pem|pfx))(?:$|[\\/])/i.test(real)))
    throw new Error("文件超出任务目录或受保护");
  if (!(await fs.stat(real)).isFile()) throw new Error("只能预览普通文件");
  const file = await fs.open(real, "r");
  try {
    const max = 2 * 1024 * 1024;
    const {size} = await file.stat();
    const buf = Buffer.alloc(Math.min(max, size));
    const {bytesRead} = await file.read(buf, 0, buf.length, 0);
    const data = buf.subarray(0, bytesRead);
    const ext = path.extname(real).slice(1).toLowerCase();
    if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
      if (size > max) throw new Error("图片超过 2 MiB 预览上限");
      return { image: "data:image/" + (ext === "jpg" ? "jpeg" : ext) + ";base64," + data.toString("base64") };
    }
    if (data.includes(0)) throw new Error("暂不支持此二进制文件的内嵌预览");
    return { text: data.toString("utf8"), truncated: size > max, markdown: /^(?:md|mdx|markdown)$/.test(ext) };
  } finally { await file.close(); }
}

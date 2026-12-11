import type { ArtifactKind } from "@/lib/conversations/contracts";

const extensions = new Map(Object.entries({
  ts: "ts", typescript: "ts", tsx: "tsx",
  js: "js", javascript: "js", jsx: "jsx",
  py: "py", python: "py", json: "json", jsonc: "jsonc",
  sh: "sh", bash: "sh", zsh: "sh", shell: "sh", sql: "sql",
  yaml: "yaml", yml: "yaml", html: "html", css: "css", scss: "scss",
  go: "go", rs: "rs", rust: "rs", java: "java", kotlin: "kt",
  c: "c", cpp: "cpp", "c++": "cpp", cs: "cs", csharp: "cs", "c#": "cs",
  md: "md", markdown: "md", xml: "xml", toml: "toml",
  dockerfile: "dockerfile", diff: "diff", ini: "ini",
  rb: "rb", ruby: "rb", php: "php", swift: "swift",
}));

export function artifactFilename(kind: ArtifactKind, title: string, language?: string | null) {
  const extension = "." + (kind === "markdown" ? "md" : extensions.get(language?.trim().toLowerCase() ?? "") ?? "txt");
  let name = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "") || "artifact";
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(name)) name = "_" + name;
  return name.toLowerCase().endsWith(extension) && name.length > extension.length ? name : name + extension;
}

export function downloadArtifact(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

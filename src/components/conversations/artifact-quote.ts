import { maxMessageLength, type ArtifactKind } from "@/lib/conversations/contracts";

export type ArtifactQuote = {
  kind: ArtifactKind;
  title: string;
  version: number;
  draft: boolean;
  language?: string | null;
  text: string;
};

function formatSelection(text: string, kind: ArtifactKind, language: string) {
  if (kind === "markdown") return text.split("\n").map((line) => "> " + line).join("\n") + "\n";
  let fenceLength = 3;
  for (const run of text.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, run[0].length + 1);
  const fence = "`".repeat(fenceLength);
  return fence + language + "\n" + text + "\n" + fence + "\n";
}

export function appendArtifactQuote(existing: string, { title, version, draft, kind, language, text }: ArtifactQuote) {
  const heading = "引用产物「" + title.replace(/[\r\n]+/g, " ") + "」(v" + version + (draft ? " 草稿" : "") + ")：\n";
  const prefix = (existing ? "\n\n" : "") + heading;
  const budget = maxMessageLength - existing.length - prefix.length;
  const selected = text.replace(/\r\n?/g, "\n");
  if (budget <= 0 || !selected.trim()) return existing;
  const codeLanguage = language?.trim() ?? "";
  const info = /^[\w.+#-]+$/.test(codeLanguage) ? codeLanguage : "";

  // Find the longest prefix that fits after adding every blockquote marker or both fences.
  let low = 0;
  let high = Math.min(budget, selected.length);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const length = formatSelection(selected.slice(0, middle), kind, info).length;
    if (length <= budget) low = middle;
    else high = middle - 1;
  }
  const snippet = selected.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
  return snippet.trim() ? existing + prefix + formatSelection(snippet, kind, info) : existing;
}

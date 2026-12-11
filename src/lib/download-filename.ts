export function downloadFilename(title: string, extension: string, fallback: string) {
  let name = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "") || fallback;
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(name)) name = "_" + name;
  return name.toLowerCase().endsWith(extension) && name.length > extension.length ? name : name + extension;
}

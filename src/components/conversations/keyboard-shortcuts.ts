export type KeyEventLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};

export function isCommandPaletteShortcut(event: KeyEventLike): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === "k";
}

export function isEscapeStopShortcut(
  event: KeyEventLike,
  options: {
    canStop: boolean;
    hasOpenOverlay: boolean;
    isEditingMessage: boolean;
    targetRole: "composer" | "other-input" | "page";
  },
): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.key !== "Escape") return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (!options.canStop || options.hasOpenOverlay || options.isEditingMessage) return false;
  if (options.targetRole === "other-input") return false;
  return true;
}

export function classifyKeyboardTarget(
  target: EventTarget | null,
  composerElement: HTMLTextAreaElement | null,
): "composer" | "other-input" | "page" {
  if (!target || !(target instanceof HTMLElement)) return "page";
  if (composerElement && target === composerElement) return "composer";
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) {
    return "other-input";
  }
  return "page";
}

export function hasOpenDialogOrPopup(root: Document | null = typeof document === "undefined" ? null : document): boolean {
  if (!root) return false;
  return Boolean(root.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]'));
}

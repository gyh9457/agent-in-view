import { useSyncExternalStore } from "react";

const query = "(max-width: 760px)";
const getSnapshot = () => window.matchMedia(query).matches;
const getServerSnapshot = () => false;

function subscribe(callback: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function useCompactLayout() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

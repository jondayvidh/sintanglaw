import { categoryOf } from "./locations.js";

export const DEFAULT_ACTIVE_ID = 1;
export const DEFAULT_DEST_IDS = [];
export const MAX_DESTINATIONS = 3;

export const state = {
  activeId: DEFAULT_ACTIVE_ID,
  destIds: [...DEFAULT_DEST_IDS],
  query: "",
  filter: "all",
  directoryOpen: false,
  cardOpen: false,
  mode: "orbit"
};

export function matches(l) {
  const q = state.query;
  const textMatch = [l.title, l.description, l.role, l.significance].some((t) => t && t.toLowerCase().includes(q));
  const queryOk = !q || textMatch || String(l.id).includes(q);
  return queryOk && (state.filter === "all" || categoryOf(l) === state.filter);
}

const $ = (id) => document.getElementById(id);

export const dom = {
  host: $("sceneHost"), fallback: $("sceneFallback"), fallbackText: $("sceneFallbackText"),
  panel: $("infoPanel"), toggle: $("sidebarToggleBtn"), counter: $("locationCounter"),
  infoCard: $("infoCard"), placeCard: $("placeCard"), list: $("directoryList"), search: $("locationSearch"),
  filterMenu: $("filterMenu"),
  reset: $("resetZoomBtn"), zoomIn: $("zoomInBtn"), zoomOut: $("zoomOutBtn"),
  toast: $("toast"), tooltip: $("tooltip"), tImg: $("tooltipImage"), tTitle: $("tooltipTitle"), tDesc: $("tooltipDescription")
};

export const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let toastTimer = null;

export function showToast(text, ms = 2600) {
  dom.toast.textContent = text;
  dom.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { dom.toast.hidden = true; }, ms);
}

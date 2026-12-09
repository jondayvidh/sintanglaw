import { animate, bindCameraControls, initScene, resetCameraView, syncDock, updateVisualState } from "./scene.js";
import { DEFAULT_ACTIVE_ID, DEFAULT_DEST_IDS, state } from "./appState.js";
import { initNavigation, renderDirectory, renderInfo, selectLocation, setCardOpen, setPanelOpen, syncFilterState } from "./navigation.js";
import { dom } from "./dom.js";

function resetView() {
  state.activeId = DEFAULT_ACTIVE_ID;
  state.destIds = [...DEFAULT_DEST_IDS];
  setPanelOpen(false);
  setCardOpen(false);
  state.mode = "orbit";
  syncDock();
  refreshAll();
  resetCameraView();
}

function refreshAll() {
  renderDirectory();
  renderInfo();
  updateVisualState();
  syncFilterState();
}

// Escape peels back one layer at a time: place card, then directory, then the camera.
function handleEscape() {
  if (state.cardOpen) setCardOpen(false);
  else if (state.directoryOpen) setPanelOpen(false);
  else resetView();
}

function bindUI() {
  dom.reset.addEventListener("click", resetView);
  initNavigation();
  bindCameraControls({ onEscape: handleEscape });
}

function onMarkerSelected(id) {
  selectLocation(id, { fly: true });
  if (window.innerWidth <= 760) setPanelOpen(false);
}

function init() {
  bindUI();
  syncDock();
  refreshAll();
  setPanelOpen(false);
  try {
    initScene({ onSelectLocation: onMarkerSelected });
    updateVisualState();
    requestAnimationFrame(animate);
  } catch (err) {
    console.error(err);
    dom.fallbackText.textContent = err.message + " The directory and search still work.";
    dom.fallback.hidden = false;
    setPanelOpen(true);
  }
}

init();

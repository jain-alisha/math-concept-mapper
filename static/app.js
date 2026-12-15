// Math Concept Mapper — Advanced AI reason display, map-aware

let conceptsData = {};
let prerequisiteData = { aliases: {}, edges: [] };
let relatedData = {pairs: []};
let nodeIdCounter = 1;
let linkIdCounter = 1;
let nodes = [];
let links = [];

let selectedNode = null;
let selectedLink = null;

let dragInfo = null;
let linkDrag = null;
let linkHoverTarget = null;
let summaryHighlightIds = new Set();
let demoPlaying = false;

// --- Undo/redo: a bounded stack of serialized map snapshots, not a
// command pattern - simpler and correct for every mutation (add/delete/
// rename/note/move/ghost-accept) since they all already funnel through
// addNode/addLink/deleteNode/deleteLink or call pushHistory() directly.
// Drags push one snapshot on mouseup, not per pixel. resetHistory() is
// called whenever a *different* map is loaded (autosave, a saved map,
// sample, share link, Clear Map) so Undo never reaches across maps. ---
let historyStack = [];
let historyIndex = -1;
let suppressHistory = false;
const HISTORY_LIMIT = 60;
function pushHistory() {
  if (suppressHistory || isReadonly) return;
  const snap = JSON.stringify(serializeMap());
  if (historyIndex >= 0 && historyStack[historyIndex] === snap) return;
  historyStack = historyStack.slice(0, historyIndex + 1);
  historyStack.push(snap);
  if (historyStack.length > HISTORY_LIMIT) historyStack.shift();
  historyIndex = historyStack.length - 1;
  updateUndoRedoButtons();
}
function resetHistory() {
  historyStack = [JSON.stringify(serializeMap())];
  historyIndex = 0;
  updateUndoRedoButtons();
}
function undo() {
  if (isReadonly) return;
  if (historyIndex <= 0) return;
  historyIndex--;
  suppressHistory = true;
  applyMapData(JSON.parse(historyStack[historyIndex]));
  suppressHistory = false;
  selectedNode = null; selectedLink = null;
  renderNotesSidebar(); renderCanvas();
  autosave();
  updateUndoRedoButtons();
}
function redo() {
  if (isReadonly) return;
  if (historyIndex >= historyStack.length - 1) return;
  historyIndex++;
  suppressHistory = true;
  applyMapData(JSON.parse(historyStack[historyIndex]));
  suppressHistory = false;
  selectedNode = null; selectedLink = null;
  renderNotesSidebar(); renderCanvas();
  autosave();
  updateUndoRedoButtons();
}
function updateUndoRedoButtons() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) undoBtn.disabled = historyIndex <= 0;
  if (redoBtn) redoBtn.disabled = historyIndex >= historyStack.length - 1;
}

// --- Node-level scaffolding (click a node -> Edit/Connect/Explore) ---
let nodeToolbarState = null;   // { node }
let exploreMenuState = null;   // { node }
let ghostState = null;         // { node, question, suggestions, shownLabels, loading, error }
let connectPending = null;     // node awaiting a second click to complete a connection

const EXPLORE_QUESTIONS = [
  { key: 'builds_on', title: 'What does this build on?', hint: 'Find likely prerequisites.' },
  { key: 'leads_to', title: 'What does this lead to?', hint: 'Find concepts that build from it.' },
  { key: 'related', title: 'What else is related?', hint: 'Find sideways connections that are useful but not necessarily prerequisite-based.' },
];

// --- Map-level "Check my map" ---
let checkMapDim = false;             // true while a finding's "Show on map"/"Highlight" is active
let checkMapDismissed = new Set();   // questionable-relationship link ids the student chose to "Keep anyway"

// Read-only viewing (a teacher opening a student's map from Settings ->
// Classes). Guarded at the mutation entry points AND inside autosave()
// itself, rather than trusting RLS's silent write-rejection alone - a stray
// edit here must not overwrite the viewer's own localStorage draft, which
// RLS has no concept of and can't protect.
let isReadonly = false;

// Set only in share-link mode (see loadShareMode) - a shared link's URL
// param is a pristine, immutable snapshot, so edits go to this per-link
// localStorage slot instead of either the viewer's own personal autosave
// (AUTOSAVE_KEY) or the link itself, and are loaded back on refresh. See
// autosave() and loadShareMode() below.
let shareDraftKey = null;

// Set when loading the sample, so the title reflects the current map.
let isSampleMode = false;

const NODE_HEIGHT = 54, NODE_RADIUS = 27, NODE_MIN_WIDTH = 100, NODE_MAX_WIDTH = 420, NODE_HORIZ_PADDING = 22;
const nodeWidthCache = new Map();
const nodeTextWidthCache = new Map();

// --- Soft contextual node colors ---
// Default palette, used if theme.js isn't loaded (keeps app.js standalone).
// When theme.js IS present, activeNodeColors is set from the active preset.
const DEFAULT_NODE_COLORS = [
  { fill: '#eaf2ff', stroke: '#b9d4f8', text: '#1f4f91' }, // blue
  { fill: '#f1edff', stroke: '#cabdf7', text: '#6b4fd8' }, // lavender
  { fill: '#e8f7f7', stroke: '#a8dede', text: '#1f7a7a' }, // teal
  { fill: '#eafbf1', stroke: '#a9e6c3', text: '#1f8a4c' }, // green
  { fill: '#fff8e8', stroke: '#f0d896', text: '#a6790a' }, // amber
  { fill: '#fdeef8', stroke: '#f2b8e0', text: '#b23d8f' }, // pink
];
let activeNodeColors = (window.SpanTheme && window.SpanTheme.getNodeColors()) || DEFAULT_NODE_COLORS;
// Colors are handed out in first-seen order per unit/grade, not by hash - a
// hash mod can easily cluster the most common unit into a single color
// (which is exactly what happened here), giving an unbalanced-looking map.
const nodeColorAssignments = new Map();
function nodeColorFor(node) {
  const accent = node.meta && node.meta.presentationColor;
  if (Number.isInteger(accent) && accent >= 0 && accent < activeNodeColors.length) return activeNodeColors[accent];
  const key = (node.meta && (node.meta.unit || node.meta.grade)) || node.label;
  if (!nodeColorAssignments.has(key)) {
    nodeColorAssignments.set(key, nodeColorAssignments.size % activeNodeColors.length);
  }
  return activeNodeColors[nodeColorAssignments.get(key)];
}
document.addEventListener('spanthemechange', () => {
  activeNodeColors = (window.SpanTheme && window.SpanTheme.getNodeColors()) || DEFAULT_NODE_COLORS;
  nodeColorAssignments.clear();
  if (typeof renderCanvas === 'function' && document.getElementById('mapCanvas')) renderCanvas();
});

// --- SVG text measure ---
function setupSvgTextMeasure() {
  if (!document.getElementById('svgTextMeasure')) {
    let svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('id', 'svgTextMeasure');
    svg.style.position = 'absolute';
    svg.style.width = '0';
    svg.style.height = '0';
    svg.style.visibility = 'hidden';
    svg.style.pointerEvents = 'none';
    document.body.appendChild(svg);
  }
  if (!window.svgTextMeasurer) {
    let svg = document.getElementById('svgTextMeasure');
    let text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('font-size', '1.11em');
    text.setAttribute('font-weight', '600');
    text.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
    svg.appendChild(text);
    window.svgTextMeasurer = text;
  }
}
// Raw text width, uncapped - separate from getNodeWidth's box width so the
// renderer can tell whether a label had to be squeezed to fit its box.
function measureNodeTextWidth(label) {
  if (nodeTextWidthCache.has(label)) return nodeTextWidthCache.get(label);
  setupSvgTextMeasure();
  let textEl = window.svgTextMeasurer;
  textEl.textContent = label;
  let _ = textEl.getBoundingClientRect();
  let width = textEl.getBBox().width;
  nodeTextWidthCache.set(label, width);
  return width;
}
// Binary-searches the longest prefix (plus an ellipsis) that fits within
// maxWidth at the canvas's actual node-label font/size, rather than
// estimating from character count (monospace-style guesses read wrong for
// a proportional font with punctuation and digits mixed in).
function truncateLabelForDisplay(label, maxWidth) {
  setupSvgTextMeasure();
  const textEl = window.svgTextMeasurer;
  let lo = 1, hi = label.length, best = '…';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = label.slice(0, mid).trimEnd() + '…';
    textEl.textContent = candidate;
    const w = textEl.getBBox().width;
    if (w <= maxWidth) { best = candidate; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}
function getNodeWidth(label) {
  if (nodeWidthCache.has(label)) return nodeWidthCache.get(label);
  let width = Math.ceil(measureNodeTextWidth(label)) + NODE_HORIZ_PADDING * 2;
  width = Math.max(NODE_MIN_WIDTH, Math.min(width, NODE_MAX_WIDTH));
  nodeWidthCache.set(label, width);
  return width;
}
// One-off measurement at an arbitrary font size, for the PDF export's text
// (13px flat, vs. the canvas's 1.11em) - not cached like the two above
// since it's only used for the handful of labels long enough to need
// textLength compression.
function measureTextWidthAtSize(label, fontSize) {
  setupSvgTextMeasure();
  const textEl = window.svgTextMeasurer;
  const prevSize = textEl.getAttribute('font-size');
  textEl.setAttribute('font-size', fontSize + 'px');
  textEl.textContent = label;
  textEl.getBoundingClientRect();
  const width = textEl.getBBox().width;
  textEl.setAttribute('font-size', prevSize);
  return width;
}

// --------- In-page confirm()/prompt() replacements ---------
// Native browser dialogs can't be styled, block the whole tab (including
// any Explore/demo animation in flight), and read as jarring next to the
// rest of the app. These are drop-in async replacements - same two-outcome
// shape (confirm: true/false, prompt: string/null), just backed by
// #confirmDialogOverlay/#promptDialogOverlay instead of the browser chrome.
function showConfirmDialog(message, opts = {}) {
  dismissSelectionControls();
  return new Promise(resolve => {
    const overlay = document.getElementById('confirmDialogOverlay');
    const msgEl = document.getElementById('confirmDialogMessage');
    const okBtn = document.getElementById('confirmDialogOk');
    const cancelBtn = document.getElementById('confirmDialogCancel');
    if (!overlay || !msgEl || !okBtn || !cancelBtn) { resolve(window.confirm(message)); return; }
    msgEl.textContent = message;
    okBtn.textContent = opts.okLabel || 'OK';
    cancelBtn.textContent = opts.cancelLabel || 'Cancel';
    cancelBtn.style.display = opts.alertOnly ? 'none' : '';
    okBtn.className = 'confirm-dialog-' + (opts.danger ? 'danger' : 'ok');
    overlay.style.display = 'flex';
    const cleanup = (result) => {
      overlay.style.display = 'none';
      okBtn.onclick = null; cancelBtn.onclick = null; overlay.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') cleanup(false);
      else if (e.key === 'Enter') cleanup(true);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}
// alert() replacement - a confirm dialog with its Cancel button hidden,
// same OK-only/Escape-to-dismiss shape as the browser's alert().
function showAlertDialog(message) {
  return showConfirmDialog(message, { alertOnly: true });
}
function showPromptDialog(message, defaultValue = '', opts = {}) {
  dismissSelectionControls();
  return new Promise(resolve => {
    const overlay = document.getElementById('promptDialogOverlay');
    const msgEl = document.getElementById('promptDialogMessage');
    const input = document.getElementById('promptDialogInput');
    const okBtn = document.getElementById('promptDialogOk');
    const cancelBtn = document.getElementById('promptDialogCancel');
    if (!overlay || !msgEl || !input || !okBtn || !cancelBtn) { resolve(window.prompt(message, defaultValue)); return; }
    msgEl.textContent = message;
    input.value = defaultValue;
    input.rows = opts.multiline ? 5 : 1;
    input.setAttribute('aria-label', message);
    input.maxLength = opts.multiline ? 2000 : 200;
    overlay.style.display = 'flex';
    const cleanup = (result) => {
      overlay.style.display = 'none';
      okBtn.onclick = null; cancelBtn.onclick = null; overlay.onclick = null; input.onkeydown = null;
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onKey = (e) => { if (e.key === 'Escape') cleanup(null); };
    okBtn.onclick = () => cleanup(input.value);
    cancelBtn.onclick = () => cleanup(null);
    input.onkeydown = (e) => { if (e.key === 'Enter' && (!opts.multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); cleanup(input.value); } };
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(null); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  });
}

// --------- Initialization ---------
window.onload = async function() {
  conceptsData = await fetch('concepts.json').then(r => r.json());
  prerequisiteData = await fetch('prerequisites.json').then(r => { if (!r.ok) throw new Error('Unavailable'); return r.json(); }).catch(() => ({ aliases: {}, edges: [] }));
  relatedData = await fetch('related-connections.json').then(r => {if(!r.ok)throw new Error('Unavailable');return r.json();}).catch(() => ({pairs:[]}));
  setupEditorPanels();
  initTopicPicker();
  renderConceptList();
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);
  setupSidebarEvents();
  setupSearchEvents();
  setupShareButton();
  setupExportPdfButton();
  setupClearMapButton();
  setupFitMapButton();
  setupAutoLayoutButton();
  setupHelpDropdown();
  setupAiSummaryButton();
  setupCheckMapButton();
  setupAuthUI();
  setupPlayDemoButton();
  setupUndoRedoButtons();

  const params = new URLSearchParams(window.location.search);
  if (params.get('view') && params.get('readonly') === '1') {
    await loadReadonlyMap(params.get('view'));
    applyReadonlyUI();
  } else if (params.get('edit')) {
    try { await loadCloudMap(params.get('edit')); }
    catch (e) { await showAlertDialog('Could not open this map for editing: ' + e.message); }
  } else if (params.get('share')) {
    if (params.get('readonly') === '1') {
      isReadonly = true;
      loadSharedMap(params.get('share'));
      applyReadonlyUI();
    } else {
      loadShareMode(params.get('share'));
      await setupActivityContext(params);
    }
  } else if (params.get('sample') === '1') {
    loadSampleMap();
    loadAutosave();
  } else {
    await setupActivityContext(params);
    loadAutosave();
  }

  renderCanvas();
  setupCustomConcept();
  updateMapTitle();
  resetHistory();
  if (nodes.length) fitMap();
};

// A student reaches the Playground with ?activity=<id> from their Student
// Dashboard (see student.js's class activity list). Doesn't redirect or
// force a blank canvas - just tags whatever gets saved next (see
// currentActivityId, read by saveCurrentMapAsNew) and shows which
// assignment this is, same as the readonly banner shows "viewing X".
async function setupActivityContext(params) {
  const demoActivity = window.SpanDemo?.activities.find(a => a.id === params.get('demoActivity'));
  const activityId = params.get('activity');
  if (!demoActivity && (!activityId || !window.SpanAuth || !window.SpanAuth.isConfigured)) return;
  try {
    const activity = demoActivity || await window.SpanAuth.getActivity(activityId);
    currentActivityId = demoActivity ? null : activity.id;
    currentActivityName = activity.name;
    aiToolsDisabled = !!activity.ai_disabled;
    const banner = document.getElementById('activityBanner');
    if (banner) {
      banner.textContent = aiToolsDisabled
        ? `Working on: ${activity.name} · Disable map help: on`
        : `Working on: ${activity.name}`;
      const checkinLink = document.createElement('a');
      checkinLink.href = 'student' + (demoActivity ? '?sample=1' : '') + '#learning-activity-' + activity.id;
      checkinLink.textContent = 'Learning check-in';
      checkinLink.style.marginLeft = '1em';
      banner.appendChild(checkinLink);
      banner.hidden = false;
    }
    const list = document.createElement('section'); list.id = 'activityConcepts';
    const heading = document.createElement('h2'); heading.textContent = 'Activity concepts'; list.appendChild(heading);
    const ul = document.createElement('ul'); list.appendChild(ul);
    (activity.concepts || []).forEach(key => { const [grade,unit,...topic] = key.split('::'); ul.appendChild(makeDraggableTopicLi(grade,unit,topic.join('::'))); });
    document.getElementById('activityConcepts')?.remove();
    document.getElementById('sidebarList').before(list);
    applyAiToolsGate();
  } catch (e) {
    console.error('Could not load activity:', e);
  }
}

// Hides Explore, AI Summary, and Check My Map's entry points for the
// current activity - called once, from setupActivityContext, when the
// teacher has turned AI tools off for it (see renderActivitiesCard in
// dashboard.js for the toggle). The node toolbar's Explore button is
// rebuilt elsewhere (renderNodeToolbar) and checks aiToolsDisabled itself,
// so it stays gated even across re-renders.
function applyAiToolsGate() {
  // Both items live inside the "Map help" dropdown now - hide the
  // whole trigger rather than leaving it open onto an empty menu.
  const exploreHint = document.getElementById('exploreOnboardingHint');
  if (exploreHint) exploreHint.hidden = aiToolsDisabled;
  const activityHint = document.getElementById('activityOnboardingHint');
  if (activityHint) activityHint.hidden = !aiToolsDisabled;
  const helpWrap = document.getElementById('helpDropdownWrap');
  if (helpWrap) helpWrap.style.display = aiToolsDisabled ? 'none' : '';
  const checkMapBtn = document.getElementById('checkMapBtn');
  if (checkMapBtn) checkMapBtn.style.display = aiToolsDisabled ? 'none' : '';
}

// --- Read-only map viewing (Settings -> Classes -> a student's map) ---
async function loadReadonlyMap(id) {
  isReadonly = true;
  try {
    if (!window.SpanAuth || !window.SpanAuth.isConfigured) throw new Error('Not signed in.');
    const row = await window.SpanAuth.loadMapById(id);
    applyMapData(row.data);
    // Deliberately not "my" map - leaving cloudMapId null means the normal
    // save/autosave paths have no target even if the isReadonly guard were
    // somehow bypassed (defense in depth, not the primary safeguard).
    cloudMapId = null;
    cloudMapTitle = row.title;
    cloudMapUpdatedAt = null;
    setSaveStatus('saved');
  } catch (e) {
    console.error('Could not load map for read-only viewing:', e);
  }
}

function applyReadonlyUI() {
  const layoutButton = document.getElementById('autoLayoutBtn');
  if (layoutButton) { layoutButton.hidden = true; layoutButton.style.display = 'none'; }
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.style.display = 'none';
  const checker = document.getElementById('checkMapBtn');
  if (checker) checker.style.display = 'none';
  const banner = document.getElementById('readonlyBanner');
  if (banner) {
    banner.textContent = cloudMapTitle
      ? `Viewing "${cloudMapTitle}" (read-only)`
      : 'Viewing a shared map (read-only)';
    banner.hidden = false;
  }
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.style.display = 'none';
  const clearMapBtn = document.getElementById('clearMapBtn');
  if (clearMapBtn) clearMapBtn.style.display = 'none';
  for (const id of ['clearMapBtnInPanel','saveMapBtn','saveCopyBtn','saveCheckpointBtn','undoBtn','redoBtn']) { const el=document.getElementById(id); if(el) el.style.display='none'; }
  const customConceptRow = document.querySelector('.custom-concept-row');
  if (customConceptRow) customConceptRow.style.display = 'none';
  const playDemoBtn = document.getElementById('playDemoBtn');
  if (playDemoBtn) playDemoBtn.style.display = 'none';
}

// --- "Explore a sample map" (playground?sample=1) ---
function loadSampleMap() {
  isSampleMode = true;
  applyMapData(window.SpanDemo.editor.data);
  sidebarGrade='3rd Grade Math';sidebarUnit='Number & Operations—Fractions';
  initTopicPicker(); renderConceptList();
}

// --- Beta: sample-mode "Play demo" walkthrough ---
// A scripted, hands-off run-through of the three core interactions (drag a
// concept onto the map, connect two concepts, open the AI summary) for
// visitors on the sample map who haven't touched the canvas yet. Every step
// goes through the same addNode/addLink/aiSummaryBtn-click path a real user
// would, so what's left on the map afterward is exactly what a user doing
// this by hand would end up with - the animation is just a guided replay
// of real actions, not a separate scripted-looking state.
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// #demoCursor/#demoGhost are position:fixed, so a canvas-space (x,y) - the
// coordinate system nodes live in - needs the canvas container's screen
// rect plus its current scroll offset to land in the right spot. #mapCanvas
// has no padding/transform inside #canvasArea, so this is a direct mapping.
function canvasToScreen(x, y) {
  const area = document.getElementById('canvasArea');
  const rect = area.getBoundingClientRect();
  return { left: rect.left - area.scrollLeft + x, top: rect.top - area.scrollTop + y };
}

function moveDemoCursor(left, top, duration) {
  const cursor = document.getElementById('demoCursor');
  cursor.style.transitionDuration = duration + 'ms';
  cursor.style.left = left + 'px';
  cursor.style.top = top + 'px';
  return sleep(duration);
}
function pressDemoCursor() {
  document.getElementById('demoCursor').classList.add('pressed');
  return sleep(180);
}
function releaseDemoCursor() {
  document.getElementById('demoCursor').classList.remove('pressed');
  return sleep(150);
}
function moveDemoGhost(label, left, top, duration) {
  const ghost = document.getElementById('demoGhost');
  ghost.textContent = label;
  ghost.style.display = 'block';
  ghost.style.transitionDuration = duration + 'ms';
  ghost.style.left = left + 'px';
  ghost.style.top = top + 'px';
  return sleep(duration);
}
function hideDemoGhost() {
  document.getElementById('demoGhost').style.display = 'none';
}
function showDemoToast(msg) {
  const toast = document.getElementById('demoToast');
  toast.textContent = msg;
  toast.classList.add('show');
}
function hideDemoToast() {
  document.getElementById('demoToast').classList.remove('show');
}
// Brief pop-in on a just-added node so it reads as "dropped" rather than
// silently appearing. Targets the <rect class="node"> child, not the <g> -
// the <g> carries the translate(x,y) as an attribute, and animating CSS
// `transform` on it would override that positioning instead of layering on
// top of it.
function flashNewNode(nodeId) {
  const rect = document.querySelector(`#mapCanvas g[data-node-id="${nodeId}"] rect.node`);
  if (!rect) return;
  rect.classList.add('demo-pop');
  setTimeout(() => rect.classList.remove('demo-pop'), 500);
}

function setupPlayDemoButton() {
  const btn = document.getElementById('playDemoBtn');
  if (!btn) return;
  btn.style.display = 'block';
  btn.onclick = () => playDemo();
}

async function playDemo() {
  if (demoPlaying || isReadonly) return;
  demoPlaying = true;
  const btn = document.getElementById('playDemoBtn');
  const cursor = document.getElementById('demoCursor');
  const area = document.getElementById('canvasArea');
  btn.disabled = true;
  btn.textContent = 'Playing demo…';

  // A patch of empty canvas below whatever's already on the map - computed
  // from the current nodes' extent rather than a fixed spot, so the demo
  // never lands on top of existing content whether it's run against the
  // sample map, a blank map, or a real in-progress one.
  const baseY = (nodes.length ? Math.max(...nodes.map(n => n.y)) : 40) + 140;
  const DROP_A = { x: 260, y: baseY };
  const DROP_B = { x: 560, y: baseY + 20 };
  const UNIT = { grade: '4th Grade Math', unit: 'Number & Operations—Fractions' };
  const LABEL_A = 'Mixed numbers';
  const LABEL_B = 'Mixed-number addition';
  const SIDEBAR_ORIGIN = { left: 90, top: 160 };

  try {
    area.scrollTo({ top: area.scrollHeight, left: 0, behavior: 'smooth' });
    await sleep(500);

    cursor.style.transitionDuration = '0ms';
    cursor.style.left = SIDEBAR_ORIGIN.left + 'px';
    cursor.style.top = SIDEBAR_ORIGIN.top + 'px';
    cursor.style.display = 'block';
    await sleep(250);

    // --- 1 & 2: drag two concepts from the sidebar onto the map ---
    showDemoToast('Dragging concepts onto the map…');
    for (const [label, drop, originTop] of [[LABEL_A, DROP_A, 160], [LABEL_B, DROP_B, 210]]) {
      cursor.style.transitionDuration = '0ms';
      cursor.style.left = SIDEBAR_ORIGIN.left + 'px';
      cursor.style.top = originTop + 'px';
      await sleep(200);
      await pressDemoCursor();
      const dropPoint = canvasToScreen(drop.x, drop.y);
      moveDemoGhost(label, SIDEBAR_ORIGIN.left, originTop, 0);
      await Promise.all([
        moveDemoCursor(dropPoint.left, dropPoint.top, 900),
        moveDemoGhost(label, dropPoint.left, dropPoint.top, 900),
      ]);
      await releaseDemoCursor();
      hideDemoGhost();
      addNode(label, drop.x, drop.y, UNIT);
      flashNewNode(nodes[nodes.length - 1].id);
      await sleep(450);
    }
    const nodeA = nodes.find(n => n.label === LABEL_A && n.x === DROP_A.x && n.y === DROP_A.y);
    const nodeB = nodes.find(n => n.label === LABEL_B && n.x === DROP_B.x && n.y === DROP_B.y);

    // --- 3: connect them (Shift+drag from one node to the other) ---
    if (nodeA && nodeB) {
      showDemoToast('Shift+drag between nodes to connect them…');
      const aCenter = canvasToScreen(DROP_A.x + getNodeWidth(nodeA.label) / 2, DROP_A.y + NODE_HEIGHT / 2);
      const bCenter = canvasToScreen(DROP_B.x + getNodeWidth(nodeB.label) / 2, DROP_B.y + NODE_HEIGHT / 2);
      await moveDemoCursor(aCenter.left, aCenter.top, 500);
      await pressDemoCursor();
      await moveDemoCursor(bCenter.left, bCenter.top, 700);
      addLink(nodeA.id, nodeB.id);
      await releaseDemoCursor();
      await sleep(500);
    }

    // --- 4: click a concept, Explore what it builds on, add a suggestion ---
    hideDemoToast();
    await sleep(150);
    const anchorNode = nodeA || nodeB;
    if (anchorNode) {
      showDemoToast('Click a concept, then Explore…');
      const anchorRectEl = document.querySelector(`#mapCanvas g[data-node-id="${anchorNode.id}"] rect`);
      if (anchorRectEl) {
        const anchorScreenRect = anchorRectEl.getBoundingClientRect();
        await moveDemoCursor(anchorScreenRect.left + anchorScreenRect.width / 2, anchorScreenRect.top + anchorScreenRect.height / 2, 600);
        await pressDemoCursor();
        anchorRectEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        await releaseDemoCursor();
        await sleep(500);

        const exploreBtn = document.querySelector('#nodeToolbar button[data-act="explore"]');
        if (exploreBtn) {
          const eRect = exploreBtn.getBoundingClientRect();
          await moveDemoCursor(eRect.left + eRect.width / 2, eRect.top + eRect.height / 2, 500);
          await pressDemoCursor();
          exploreBtn.click();
          await releaseDemoCursor();
          await sleep(500);

          const questionBtn = document.querySelector('#exploreMenu button[data-q="builds_on"]');
          if (questionBtn) {
            const qRect = questionBtn.getBoundingClientRect();
            await moveDemoCursor(qRect.left + qRect.width / 2, qRect.top + qRect.height / 2, 500);
            await pressDemoCursor();
            questionBtn.click();
            await releaseDemoCursor();
            await sleep(1300);

            const addBtn = document.querySelector('.ghost-actions button[data-act="add"]');
            if (addBtn) {
              const aRect = addBtn.getBoundingClientRect();
              await moveDemoCursor(aRect.left + aRect.width / 2, aRect.top + aRect.height / 2, 500);
              await pressDemoCursor();
              addBtn.click();
              await releaseDemoCursor();
              await sleep(600);
            }
          }
        }
      }
      closeAllNodeOverlays();
      renderCanvas();
      hideDemoToast();
      await sleep(150);
    }

    // --- 5: activate the AI summary ---
    showDemoToast('Opening the AI summary…');
    const aiBtn = document.getElementById('aiSummaryBtn');
    const aiRect = aiBtn.getBoundingClientRect();
    await moveDemoCursor(aiRect.left + aiRect.width / 2, aiRect.top + aiRect.height / 2, 700);
    await pressDemoCursor();
    aiBtn.click();
    await releaseDemoCursor();
    await sleep(2600);
    hideDemoToast();
  } finally {
    cursor.style.display = 'none';
    demoPlaying = false;
    btn.disabled = false;
    btn.textContent = '▶ Replay demo';
  }
}

// --- Serialize / restore map state (shared by autosave and share links) ---
const AUTOSAVE_KEY = 'spanConceptMap';

function serializeMap() {
  return {
    n: nodes.map(n => ({ i: n.id, l: n.label, x: Math.round(n.x), y: Math.round(n.y), m: n.meta || {} })),
    e: links.map(l => ({ i: l.id, s: l.source, t: l.target, no: l.note || '', rt: l.relType || '' })),
  };
}

function applyMapData(data) {
  data = window.SpanConceptBank?.map(data) || data;
  nodes = (data.n || []).map(n => ({ id: n.i, label: n.l, x: n.x, y: n.y, meta: n.m || {} }));
  links = (data.e || []).map(l => ({ id: l.i, source: l.s, target: l.t, note: l.no || '', relType: l.rt || '' }));
  nodeIdCounter = nodes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
  linkIdCounter = links.reduce((max, l) => Math.max(max, l.id), 0) + 1;
  renderNotesSidebar();
}

function draftStorageKey() {
  const params = new URLSearchParams(window.location.search);
  const context = params.get('activity') || params.get('demoActivity');
  return shareDraftKey || (cloudMapId ? AUTOSAVE_KEY + ':map:' + cloudMapId : context ? AUTOSAVE_KEY + ':activity:' + context : params.get('sample') === '1' ? AUTOSAVE_KEY + ':sample' : AUTOSAVE_KEY);
}

function syncCloudMapIdentity() {
  const input = document.getElementById('mapTitleInput');
  if (input) input.value = cloudMapTitle || '';
  if (cloudMapId && window.history?.replaceState) {
    const url = new URL(window.location.href);
    ['share', 'sample', 'view', 'readonly', 'demoActivity'].forEach(key => url.searchParams.delete(key));
    url.searchParams.set('edit', cloudMapId);
    if (currentActivityId) url.searchParams.set('activity',currentActivityId);
    else url.searchParams.delete('activity');
    window.history.replaceState(null, '', url);
    shareDraftKey = null;
  } else if (window.history?.replaceState) {
    const url = new URL(window.location.href); url.searchParams.delete('edit');
    window.history.replaceState(null, '', url);
  }
  updateMapTitle();
}

function autosave() {
  if (isReadonly) return;
  try {
    localStorage.setItem(draftStorageKey(), JSON.stringify({...serializeMap(), _cloudUpdatedAt:cloudMapUpdatedAt}));
  } catch (e) { /* storage unavailable/full - not critical, just skip */ }
  queueCloudSave();
}

function loadAutosave() {
  let raw;
  try { raw = localStorage.getItem(draftStorageKey()); } catch (e) { return false; }
  if (!raw) return false;
  try {
    const data = JSON.parse(raw);
    if (!data.n || !data.n.length) return false;
    applyMapData(data);
    return true;
  } catch (e) { return false; }
}

// --- Shareable links: map state round-trips through a URL-safe base64 param ---
function b64EncodeUnicode(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  bytes.forEach(b => binary += String.fromCharCode(b));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64DecodeUnicode(b64) {
  let s = b64.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const binary = atob(s);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function encodeMapParam() {
  return b64EncodeUnicode(JSON.stringify(serializeMap()));
}
function loadSharedMap(param) {
  try {
    applyMapData(JSON.parse(b64DecodeUnicode(param)));
    return true;
  } catch (e) {
    console.error('Could not load shared map:', e);
    return false;
  }
}

// Fixes the "edits to a shared map disappear on refresh" bug: re-decoding
// params.get('share') on every load was the whole problem, since the URL
// param itself never changes - any edit made while viewing it was really
// just mutating the in-memory nodes/links arrays, then getting silently
// thrown away the moment the page reloaded and re-decoded the pristine
// original. A per-link draft, checked first, makes edits durable across
// refresh without ever touching the link itself or the viewer's own
// personal map.
function loadShareMode(param) {
  shareDraftKey = 'spanSharedDraft:' + param;
  let draftRaw;
  try { draftRaw = localStorage.getItem(shareDraftKey); } catch (e) { draftRaw = null; }
  if (draftRaw) {
    try {
      applyMapData(JSON.parse(draftRaw));
      showShareBanner(true);
      return;
    } catch (e) { /* corrupted draft - fall through to the original snapshot */ }
  }
  if (!loadSharedMap(param)) loadAutosave();
  showShareBanner(false);
}

function showShareBanner(hasDraft) {
  const el = document.getElementById('readonlyBanner');
  if (!el) return;
  el.innerHTML = hasDraft
    ? 'Shared copy · saved in this browser only. '
      + '<button id="resetShareDraftBtn" style="margin-left:0.3em;background:none;border:none;color:var(--brand);text-decoration:underline;cursor:pointer;font-weight:600;font-family:inherit;font-size:1em;">Reset to original</button>'
    : 'Shared copy · edits stay in this browser; original unchanged.';
  el.hidden = false;
  const resetBtn = document.getElementById('resetShareDraftBtn');
  if (resetBtn) resetBtn.onclick = async () => {
    if (!await showConfirmDialog('Discard your changes and go back to the originally shared map?', { danger: true, okLabel: 'Discard' })) return;
    try { localStorage.removeItem(shareDraftKey); } catch (e) { /* ignore */ }
    loadSharedMap(new URLSearchParams(window.location.search).get('share'));
    showShareBanner(false);
    renderCanvas();
  };
}

function setupShareButton() {
  const btn = document.getElementById('shareBtn');
  if (!btn) return;
  const label = btn.querySelector('.share-label');
  btn.onclick = async () => {
    const url = `${location.origin}${location.pathname}?share=${encodeMapParam()}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch (e) {
      await showPromptDialog('Copy this link:', url);
      return;
    }
    const original = label.textContent;
    label.textContent = 'Copied!';
    setTimeout(() => { label.textContent = original; }, 1600);
  };
}

// --- Clear the working canvas ---
// Detaches from whatever cloud-saved map was loaded (cloudMapId = null)
// rather than clearing-then-autosaving over it - "Clear Map" means "start
// over on the canvas", not "wipe the saved copy in My Maps". The saved row
// itself is untouched unless the user explicitly saves over it again.
async function clearMap() {
  if (isReadonly) return;
  if (!nodes.length && !links.length) return;
  if (!await showConfirmDialog('Clear this map? This removes every concept and connection from the canvas. Anything already saved to My Maps is not affected.', { danger: true, okLabel: 'Clear' })) return;
  nodes = [];
  links = [];
  nodeIdCounter = 1;
  linkIdCounter = 1;
  selectedNode = null;
  selectedLink = null;
  connectPending = null;
  closeAllNodeOverlays();
  cloudMapId = null;
  cloudMapTitle = null;
  cloudMapUpdatedAt = null;
  clearTimeout(cloudSaveTimer); syncCloudMapIdentity();
  setSaveStatus('saved');
  const mapTitleInput = document.getElementById('mapTitleInput');
  if (mapTitleInput) mapTitleInput.value = '';
  renderNotesSidebar();
  renderCanvas();
  autosave();
  resetHistory();
}
function setupClearMapButton() {
  const topbarBtn = document.getElementById('clearMapBtn');
  if (topbarBtn) topbarBtn.onclick = clearMap;
  const panelBtn = document.getElementById('clearMapBtnInPanel');
  if (panelBtn) panelBtn.onclick = clearMap;
}

// The Find map start action scrolls to the first content, without promising zoom-to-fit.
function setupUndoRedoButtons() {
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (!undoBtn || !redoBtn) return;
  undoBtn.onclick = undo;
  redoBtn.onclick = redo;
  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y) as optional accelerators -
  // the toolbar buttons are the discoverable path, this is just for users
  // who already expect it. Skipped while typing in a text field so it
  // doesn't fight with normal text-edit undo.
  document.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((e.key === 'z' && e.shiftKey) || e.key === 'y') { e.preventDefault(); redo(); }
  });
}

let canvasScale = 1;
function setCanvasScale(scale) {
  canvasScale = Math.max(0.1, Math.min(2, scale));
  const svg = document.getElementById('mapCanvas');
  svg.style.zoom = String(canvasScale);
  const reset = document.getElementById('zoomResetBtn');
  if (reset) reset.textContent = Math.round(canvasScale * 100) + '%';
  renderCanvas();
}
function canvasTopInset() {
  const area = document.getElementById('canvasArea');
  const legend = document.getElementById('arrowLegend');
  if (!area || !legend || legend.parentElement !== area || legend.style.display === 'none') return 0;
  return Math.max(0, legend.getBoundingClientRect().bottom - area.getBoundingClientRect().top) + 8;
}
function fitMap() {
  const box = mapExportBoundingBox(), area = document.getElementById('canvasArea');
  if (box && ghostState) for (const s of ghostState.suggestions) if (s._pos) {box.minX=Math.min(box.minX,s._pos.x);box.minY=Math.min(box.minY,s._pos.y);box.maxX=Math.max(box.maxX,s._pos.x+Math.max(240,getNodeWidth(s.label)));box.maxY=Math.max(box.maxY,s._pos.y+NODE_HEIGHT+60);}
  if (!box || !area) return;
  const inset = canvasTopInset();
  setCanvasScale(Math.min(1, (area.clientWidth-48)/(box.maxX-box.minX+48), (area.clientHeight-inset-48)/(box.maxY-box.minY+48)));
  const svg = document.getElementById('mapCanvas');
  svg.style.marginLeft = Math.max(0,24-box.minX*canvasScale)+'px';
  svg.style.marginTop = Math.max(0,inset+24-box.minY*canvasScale)+'px';
  area.scrollTo({left:Math.max(0,box.minX*canvasScale-24),top:Math.max(0,box.minY*canvasScale-inset-24)});
}
function setupFitMapButton() {
  const btn = document.getElementById('fitMapBtn');
  if (!btn) return;
  btn.onclick = fitMap;
  document.getElementById('zoomOutBtn').onclick = () => setCanvasScale(canvasScale / 1.2);
  document.getElementById('zoomInBtn').onclick = () => setCanvasScale(canvasScale * 1.2);
  document.getElementById('zoomResetBtn').onclick = () => setCanvasScale(1);
}

function autoLayoutMap() {
  if (isReadonly || demoPlaying || nodes.length < 2 || !window.SpanAutoLayout) return;
  const area = document.getElementById('canvasArea');
  const positions = window.SpanAutoLayout.arrange(nodes, links, getNodeWidth, {
    width: Math.max(300, Math.min(1200, area?.clientWidth || 1000)), nodeHeight: NODE_HEIGHT,
  });
  if (!positions.some((p, i) => p.x !== nodes[i].x || p.y !== nodes[i].y)) { fitMap(); return; }
  // Record the current positions too, including a drag that has just finished.
  pushHistory();
  positions.forEach((p, i) => { nodes[i].x = p.x; nodes[i].y = p.y; });
  dismissSelectionControls(); ghostState = null; selectedNode = null;
  renderCanvas(); autosave(); pushHistory(); fitMap();
}
function setupAutoLayoutButton() {
  const button = document.getElementById('autoLayoutBtn');
  if (button) button.onclick = autoLayoutMap;
}

// --- Export current map to PDF, cropped tight to the nodes ---
// Rebuilt as a standalone SVG (not a clone of #mapCanvas) because the live
// canvas is sized to fill the scrollable viewport plus padding - exporting
// it as-is would bake in a lot of empty margin instead of fitting the map.
function mapExportBoundingBox() {
  if (!nodes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const w = getNodeWidth(n.label);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + NODE_HEIGHT);
  }
  return { minX, minY, maxX, maxY };
}

function buildMapExportSvg() {
  const box = mapExportBoundingBox();
  if (!box) return null;
  const PAD = 40;
  const x0 = box.minX - PAD, y0 = box.minY - PAD;
  const w = box.maxX - box.minX + PAD * 2, h = box.maxY - box.minY + PAD * 2;
  const svgNS = 'http://www.w3.org/2000/svg';

  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('xmlns', svgNS);
  svg.setAttribute('viewBox', `${x0} ${y0} ${w} ${h}`);
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);

  const bg = document.createElementNS(svgNS, 'rect');
  bg.setAttribute('x', x0); bg.setAttribute('y', y0);
  bg.setAttribute('width', w); bg.setAttribute('height', h);
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  const defs = document.createElementNS(svgNS, 'defs');
  defs.innerHTML = '<marker id="exportArrow" markerWidth="12" markerHeight="7" refX="11" refY="3.5" orient="auto" markerUnits="strokeWidth"><polygon points="0 0, 12 3.5, 0 7" fill="#8191aa"/></marker>';
  svg.appendChild(defs);

  // Collected now, drawn after the nodes below (same ordering as
  // renderCanvas) so a note chip can be nudged clear of node boxes and
  // still end up on top instead of hidden underneath one.
  const exportNoteChips = [];
  for (const link of links) {
    const pts = linkEndpoints(link);
    if (!pts) continue;
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', curvedPathD(pts.start, pts.end));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', '#8191aa');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('marker-end', 'url(#exportArrow)');
    svg.appendChild(path);

    if (link.note) {
      const mid = curveMidpoint(pts.start, pts.end);
      const cap = 60; // generous vs. the live canvas's chip - a static export has room, and there's no click-to-expand here
      const text = link.note.length > cap ? link.note.slice(0, cap - 1).trimEnd() + '…' : link.note;
      exportNoteChips.push({ x: mid.x, y: mid.y, w: measureTextWidthAtSize(text, 11) + 16, h: 18, text });
    }
  }

  for (const node of nodes) {
    const nw = getNodeWidth(node.label);
    const color = nodeColorFor(node);
    const g = document.createElementNS(svgNS, 'g');

    const rect = document.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', node.x); rect.setAttribute('y', node.y);
    rect.setAttribute('width', nw); rect.setAttribute('height', NODE_HEIGHT);
    rect.setAttribute('rx', NODE_RADIUS); rect.setAttribute('ry', NODE_RADIUS);
    rect.setAttribute('fill', color.fill);
    rect.setAttribute('stroke', color.stroke);
    rect.setAttribute('stroke-width', '1.5');
    g.appendChild(rect);

    const text = document.createElementNS(svgNS, 'text');
    text.textContent = node.label;
    text.setAttribute('x', node.x + nw / 2);
    text.setAttribute('y', node.y + NODE_HEIGHT / 2);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('font-size', '13');
    text.setAttribute('font-weight', '600');
    text.setAttribute('fill', color.text || '#1a2233');
    text.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
    const availableExportTextWidth = nw - NODE_HORIZ_PADDING * 2;
    if (measureTextWidthAtSize(node.label, 13) > availableExportTextWidth) {
      text.setAttribute('textLength', availableExportTextWidth);
      text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    g.appendChild(text);

    svg.appendChild(g);
  }

  if (exportNoteChips.length) {
    const nodeRects = nodes.map(n => ({ x: n.x, y: n.y, w: getNodeWidth(n.label), h: NODE_HEIGHT }));
    resolveChipCollisions(exportNoteChips, nodeRects);
    for (const chip of exportNoteChips) {
      const chipBg = document.createElementNS(svgNS, 'rect');
      chipBg.setAttribute('x', chip.x - chip.w / 2);
      chipBg.setAttribute('y', chip.y - chip.h / 2);
      chipBg.setAttribute('width', chip.w);
      chipBg.setAttribute('height', chip.h);
      chipBg.setAttribute('rx', chip.h / 2);
      chipBg.setAttribute('fill', '#fff8f6');
      chipBg.setAttribute('stroke', '#f0c3b3');
      svg.appendChild(chipBg);

      const chipText = document.createElementNS(svgNS, 'text');
      chipText.textContent = chip.text;
      chipText.setAttribute('x', chip.x);
      chipText.setAttribute('y', chip.y + 0.5);
      chipText.setAttribute('text-anchor', 'middle');
      chipText.setAttribute('dominant-baseline', 'middle');
      chipText.setAttribute('font-size', '11');
      chipText.setAttribute('fill', '#a6512f');
      chipText.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
      svg.appendChild(chipText);
    }
  }

  return { svg, w, h };
}

function mapExportFilename() {
  const input = document.getElementById('mapTitleInput');
  const title = (input && input.value.trim()) || 'span-map';
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'span-map';
}

async function exportMapToPdf() {
  const built = buildMapExportSvg();
  if (!built) { await showAlertDialog('Add some concepts to your map before exporting.'); return; }
  const { svg, w, h } = built;

  const RASTER_SCALE = 2; // crisp at normal print/zoom levels without ballooning file size
  svg.setAttribute('width', w * RASTER_SCALE);
  svg.setAttribute('height', h * RASTER_SCALE);

  const svgData = new XMLSerializer().serializeToString(svg);
  const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgData);

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = svgUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = w * RASTER_SCALE;
  canvas.height = h * RASTER_SCALE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  // JPEG, not PNG: the map is opaque (white bg painted above, no
  // transparency), and jsPDF can't pass a PNG's compressed IDAT stream
  // through untouched when it has to decode it first - it was re-embedding
  // as a raw, uncompressed bitmap (a 22-node map came out to 23MB). JPEG at
  // high quality is indistinguishable here and lands under 500KB.
  const imgData = canvas.toDataURL('image/jpeg', 0.92);

  // Points, not raw px - our coordinates are CSS px (~96/inch); treating
  // them as-is as PDF points (72/inch) would inflate the physical page
  // size by a third.
  const wPt = w * 0.75, hPt = h * 0.75;

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({
    orientation: wPt >= hPt ? 'landscape' : 'portrait',
    unit: 'pt',
    format: [wPt, hPt],
  });
  doc.addImage(imgData, 'JPEG', 0, 0, wPt, hPt);
  appendMapNotesToPdf(doc);
  doc.save(`${mapExportFilename()}.pdf`);
}

function appendMapNotesToPdf(doc) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const explained = links.filter(l => l.note && l.note.trim() && byId.has(l.source) && byId.has(l.target));
  if (!explained.length) return;
  // Render with browser fonts so fractions, arrows and other Unicode survive
  // jsPDF's standard-font limitations. Wrap every character, including long words.
  const canvas = document.createElement('canvas');
  canvas.width = 1190; canvas.height = 1684;
  const ctx = canvas.getContext('2d');
  const margin = 80, lineHeight = 30;
  let y;
  function startPage() {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#1a2233'; ctx.font = 'bold 32px sans-serif';
    ctx.fillText('Connection explanations', margin, 84);
    ctx.font = '22px sans-serif'; y = 140;
  }
  function finishPage() {
    doc.addPage([595, 842], 'portrait');
    doc.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 595, 842);
  }
  function line(text) {
    if (y > canvas.height - margin) { finishPage(); startPage(); }
    ctx.fillText(text, margin, y); y += lineHeight;
  }
  function write(text) {
    for (const paragraph of text.split(/\r?\n/)) {
      let buffer = '';
      for (const character of paragraph) {
        if (buffer && ctx.measureText(buffer + character).width > canvas.width - margin * 2) { line(buffer); buffer = ''; }
        buffer += character;
      }
      line(buffer);
    }
  }
  startPage();
  explained.forEach((l, i) => {
    write(`${i + 1}. ${byId.get(l.source).label} → ${byId.get(l.target).label}`);
    write(l.note); y += lineHeight;
  });
  finishPage();
}

function setupExportPdfButton() {
  const btn = document.getElementById('exportPdfBtn');
  if (!btn) return;
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await exportMapToPdf();
    } catch (e) {
      console.error('PDF export failed:', e);
      await showAlertDialog('Could not export PDF. Please try again.');
    } finally {
      btn.disabled = false;
    }
  };
}

// Describe the authored concepts, connections and explanations on this map.
function computeMapSummary(nodesArr, linksArr) {
  if (!nodesArr.length) return { text: 'Your map is empty — add a few concepts to get started.', highlightIds: [] };
  const valid = new Map(nodesArr.map(n => [n.id, n]));
  const edges = linksArr.filter(l => valid.has(l.source) && valid.has(l.target));
  const degree = new Map(nodesArr.map(n => [n.id, 0]));
  edges.forEach(l => { degree.set(l.source, degree.get(l.source) + 1); degree.set(l.target, degree.get(l.target) + 1); });
  const hub = [...nodesArr].sort((a,b) => degree.get(b.id) - degree.get(a.id))[0];
  const isolated = nodesArr.filter(n => !degree.get(n.id));
  const noted = edges.filter(l => l.note && l.note.trim());
  let text = `Your map has ${nodesArr.length} concepts and ${edges.length} connections. `;
  if (edges.length) {
    text += `“${hub.label}” has the most connections (${degree.get(hub.id)}). `;
    const example = noted[0] || edges[0];
    text += `You linked “${valid.get(example.source).label}” → “${valid.get(example.target).label}”`;
    text += example.note ? ` and explained: “${example.note.trim().replace(/[.!?]+$/, '')}”. ` : '. Try adding a note explaining why those ideas connect. ';
  }
  text += `${noted.length} of ${edges.length} connections have explanations. `;
  if (isolated.length) text += `“${isolated[0].label}” is unlinked; what relationship could you explain?`;
  else if (edges.length) text += 'Each concept has a link. Choose a connection and add an example that supports it.';
  return { text, highlightIds: isolated.map(n => n.id) };
}

// Explain my map / What could I improve? live inside one "Help with my
// map" dropdown now - this only owns the outer menu's open/close; each
// item's own click handler (setupAiSummaryButton/setupCheckMapButton)
// still owns its own panel exactly as before.
function setupHelpDropdown() {
  const wrap = document.getElementById('helpDropdownWrap');
  const trigger = document.getElementById('helpMenuBtn');
  const menu = document.getElementById('helpDropdownMenu');
  if (!wrap || !trigger || !menu) return;
  trigger.onclick = (e) => {
    e.stopPropagation();
    menu.classList.toggle('open');
  };
  // Capture phase: an item click's own handler calls stopPropagation()
  // during the bubble phase, which would otherwise stop this listener
  // (attached on the ancestor menu) from ever seeing the click.
  menu.addEventListener('click', () => menu.classList.remove('open'), true);
  document.addEventListener('click', (e) => {
    if (wrap.contains(e.target)) return;
    menu.classList.remove('open');
  });
}

function setupAiSummaryButton() {
  const btn = document.getElementById('aiSummaryBtn');
  const panel = document.getElementById('aiSummaryPanel');
  const text = document.getElementById('aiSummaryText');
  if (!btn || !panel || !text) return;
  document.body.appendChild(panel);
  const closePanel = () => {
    panel.style.display = 'none';
    if (summaryHighlightIds.size) {
      summaryHighlightIds = new Set();
      renderCanvas();
    }
  };
  btn.onclick = (e) => {
    e.stopPropagation();
    const isOpen = getComputedStyle(panel).display !== 'none';
    if (isOpen) { closePanel(); return; }
    const summary = computeMapSummary(nodes, links);
    text.textContent = summary.text;
    summaryHighlightIds = new Set(summary.highlightIds);
    checkMapDim = false; // Check My Map's dimming is a separate highlight source - don't leave it stuck on
    openEditorPanel('aiSummaryPanel', btn);
    renderCanvas();
  };
  // Capture phase: node/link clicks on the canvas call stopPropagation()
  // during bubbling, which would otherwise stop this from ever seeing them.
  document.addEventListener('click', (e) => {
    if (panel.contains(e.target) || btn.contains(e.target)) return;
    closePanel();
  }, true);
}

// ============================================================
// Beta: map-level "Check my map" - a different kind of check than
// Explore's per-node scaffolding. Four heuristic categories, all computed
// client-side from the curriculum JSON already loaded for the sidebar (no
// backend call needed): missing bridge, isolated concept, missing
// relationship, questionable relationship. Never auto-corrects anything -
// every action here is a suggestion the student explicitly accepts
// (Show on map / + Add / + Connect) or a deliberate choice on an existing
// edge (Explain / Keep anyway / Remove connection), never a silent edit.
// ============================================================

function checkMyMap() {
  const degree = new Map(nodes.map(n => [n.id, 0]));
  links.forEach(l => {
    degree.set(l.source, (degree.get(l.source) || 0) + 1);
    degree.set(l.target, (degree.get(l.target) || 0) + 1);
  });

  const isolated = nodes.filter(n => (degree.get(n.id) || 0) === 0);

  const missingBridge = [], questionable = [], missingRelationship = [];
  const canonical = label => prerequisiteData.aliases[label] || label;
  const matches = (n, endpoint) => canonical(n.label) === endpoint.label && (canonical(n.label) !== n.label || ((!n.meta?.grade || n.meta.grade === endpoint.grade) && (!n.meta?.unit || n.meta.unit === endpoint.unit)));
  for (const edge of prerequisiteData.edges) {
    const a = nodes.find(n => matches(n, edge.source));
    const b = nodes.find(n => matches(n, edge.target));
    if (!a || !b) continue;
    const direct = links.find(l => l.source === a.id && l.target === b.id);
    const reverse = links.find(l => l.source === b.id && l.target === a.id && l.relType === 'prerequisite');
    if (reverse && !checkMapDismissed.has(reverse.id)) questionable.push({ source:b, target:a, link:reverse, reason:edge.reason + ' For a prerequisite arrow, the foundation comes first.' });
    if (!direct && !reverse && !links.some(l => l.source === b.id && l.target === a.id)) missingRelationship.push({ a, b, unit: edge.target.unit, reason: edge.reason });
  }

  return { isolated, missingBridge, missingRelationship, questionable };
}

function highlightCheckMapNodes(ids) {
  summaryHighlightIds = new Set(ids);
  checkMapDim = true;
  renderCanvas();
}

function checkMapSection(body, title, count, items, renderItem) {
  if (!items.length) return;
  const sec = document.createElement('div');
  sec.className = 'checkmap-section';
  const h = document.createElement('div');
  h.className = 'checkmap-section-title';
  h.textContent = `${count} ${title}`;
  sec.appendChild(h);
  items.forEach(item => sec.appendChild(renderItem(item)));
  body.appendChild(sec);
}

function renderCheckMapPanel() {
  const body = document.getElementById('checkMapBody');
  if (!body) return;
  const findings = checkMyMap();
  const total = findings.isolated.length + findings.missingBridge.length + findings.missingRelationship.length + findings.questionable.length;
  body.innerHTML = '';
  if (nodes.length < 2 || links.length === 0) {
    body.innerHTML = '<p class="checkmap-empty">Add at least two concepts and a connection before checking your map.</p>';
    return;
  }
  if (!total) {
    body.innerHTML = '<p class="checkmap-empty">No gaps spotted among the reviewed relationships. Try adding a mathematical example to one explanation, or connect a new idea.</p><button type="button" id="closeCheckResult">Close</button>';
    document.getElementById('closeCheckResult').onclick = closeCheckMapPanel;
    return;
  }

  checkMapSection(body, findings.missingBridge.length === 1 ? 'possible gap' : 'possible gaps', findings.missingBridge.length, findings.missingBridge, f => {
    const row = document.createElement('div');
    row.className = 'checkmap-row';
    const p = document.createElement('p');
    p.textContent = `${f.source.label} and ${f.target.label} are connected, but ${f.candidate} may be an important concept in between.`;
    row.appendChild(p);
    const actions = document.createElement('div');
    actions.className = 'checkmap-actions';
    const showBtn = document.createElement('button');
    showBtn.textContent = 'Show on map';
    showBtn.onclick = () => highlightCheckMapNodes([f.source.id, f.target.id]);
    const addBtn = document.createElement('button');
    addBtn.textContent = `+ Add ${f.candidate}`;
    addBtn.onclick = () => {
      // Clamped like layoutGhostPosition - this canvas has no viewBox, so a
      // negative y (both endpoints near the top edge) would be genuinely
      // unreachable, not just off-screen.
      const midX = Math.max(10, (f.source.x + f.target.x) / 2);
      const midY = Math.max(10, (f.source.y + f.target.y) / 2 - 80);
      addNode(f.candidate, midX, midY, { grade: f.grade, unit: f.unit, aiAdded: true });
      const bridgeNode = nodes[nodes.length - 1];
      addLink(f.source.id, bridgeNode.id);
      addLink(bridgeNode.id, f.target.id);
      renderCheckMapPanel();
    };
    actions.appendChild(showBtn); actions.appendChild(addBtn);
    row.appendChild(actions);
    return row;
  });

  checkMapSection(body, findings.isolated.length === 1 ? 'isolated concept' : 'isolated concepts', findings.isolated.length, findings.isolated, n => {
    const row = document.createElement('div');
    row.className = 'checkmap-row';
    const p = document.createElement('p');
    p.textContent = `${n.label} has no incoming or outgoing connections.`;
    row.appendChild(p);
    const actions = document.createElement('div');
    actions.className = 'checkmap-actions';
    const btn = document.createElement('button');
    btn.textContent = 'Highlight';
    btn.onclick = () => highlightCheckMapNodes([n.id]);
    actions.appendChild(btn);
    row.appendChild(actions);
    return row;
  });

  checkMapSection(body, findings.missingRelationship.length === 1 ? 'connection to consider' : 'connections to consider', findings.missingRelationship.length, findings.missingRelationship, f => {
    const row = document.createElement('div');
    row.className = 'checkmap-row';
    const p = document.createElement('p');
    p.textContent = `${f.a.label} → ${f.b.label}: ${f.reason} These ideas are on your map but are not connected yet.`;
    row.appendChild(p);
    const actions = document.createElement('div');
    actions.className = 'checkmap-actions';
    const showBtn = document.createElement('button');
    showBtn.textContent = 'Show on map';
    showBtn.onclick = () => highlightCheckMapNodes([f.a.id, f.b.id]);
    const connectBtn = document.createElement('button');
    connectBtn.textContent = '+ Connect';
    connectBtn.onclick = () => { addLink(f.a.id, f.b.id, 'prerequisite'); renderCheckMapPanel(); };
    actions.appendChild(showBtn); actions.appendChild(connectBtn);
    row.appendChild(actions);
    return row;
  });

  checkMapSection(body, findings.questionable.length === 1 ? 'connection to discuss' : 'connections to discuss', findings.questionable.length, findings.questionable, f => {
    const row = document.createElement('div');
    row.className = 'checkmap-row';
    const p = document.createElement('p');
    p.textContent = `Worth a look: ${f.source.label} → ${f.target.label}.`;
    row.appendChild(p);
    const explainP = document.createElement('p');
    explainP.className = 'checkmap-explain';
    explainP.style.display = 'none';
    explainP.textContent = f.reason;
    row.appendChild(explainP);

    // Lets a student settle "what kind of connection is this?" in one
    // click instead of the checker just assuming "prerequisite" - picking
    // anything other than Prerequisite re-tags the link and drops it from
    // this list entirely on the next render (see checkMyMap's relType
    // guard above), same as "Keep anyway" but with a reason attached.
    const typeRow = document.createElement('div');
    typeRow.className = 'checkmap-type-row';
    const typeLabel = document.createElement('label');
    typeLabel.textContent = 'This connection is a: ';
    const typeSelect = document.createElement('select');
    [['prerequisite', 'Prerequisite'], ['related', 'Related idea'], ['example', 'Example'], ['representation', 'Different representation']].forEach(([val, text]) => {
      const opt = document.createElement('option');
      opt.value = val; opt.textContent = text;
      if ((f.link.relType || 'prerequisite') === val) opt.selected = true;
      typeSelect.appendChild(opt);
    });
    typeSelect.onchange = () => {
      f.link.relType = typeSelect.value;
      if (typeSelect.value !== 'prerequisite') checkMapDismissed.delete(f.link.id);
      autosave();
      renderCheckMapPanel();
    };
    typeLabel.appendChild(typeSelect);
    typeRow.appendChild(typeLabel);
    row.appendChild(typeRow);

    const actions = document.createElement('div');
    actions.className = 'checkmap-actions';
    const explainBtn = document.createElement('button');
    explainBtn.textContent = 'Explain';
    explainBtn.onclick = () => { explainP.style.display = explainP.style.display === 'none' ? 'block' : 'none'; };
    const keepBtn = document.createElement('button');
    keepBtn.textContent = 'Keep anyway';
    keepBtn.onclick = () => { checkMapDismissed.add(f.link.id); renderCheckMapPanel(); };
    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Remove connection';
    removeBtn.className = 'checkmap-danger';
    removeBtn.onclick = () => { deleteLink(f.link.id); renderCheckMapPanel(); };
    actions.appendChild(explainBtn); actions.appendChild(keepBtn); actions.appendChild(removeBtn);
    row.appendChild(actions);
    return row;
  });
}

function closeCheckMapPanel() {
  const panel = document.getElementById('checkMapPanel');
  if (panel) panel.style.display = 'none';
  checkMapDim = false;
  summaryHighlightIds = new Set();
  renderCanvas();
}

function setupCheckMapButton() {
  const btn = document.getElementById('checkMapBtn');
  const panel = document.getElementById('checkMapPanel');
  if (!btn || !panel) return;
  document.body.appendChild(panel);
  btn.onclick = e => {
    e.stopPropagation();
    const isOpen = getComputedStyle(panel).display !== 'none';
    if (isOpen) { closeCheckMapPanel(); return; }
    openEditorPanel('checkMapPanel', btn);
    renderCheckMapPanel();
  };
  document.addEventListener('click', e => {
    if (panel.contains(e.target) || btn.contains(e.target)) return;
    if (getComputedStyle(panel).display !== 'none') closeCheckMapPanel();
  }, true);
}

// --- Accounts + cloud map storage (Supabase, additive to localStorage) ---
let cloudSession = null;
let cloudMapId = null;
let cloudMapTitle = null;
let cloudMapUpdatedAt = null;
let cloudSaveTimer = null;
// Set once, from ?activity=<id> on load (see setupActivityContext) - a map's
// activity tag is decided at creation time and carried onto any "Save a
// copy" checkpoint of it, but never reassigned afterward.
let currentActivityId = null;
let currentActivityName = null;
// Set alongside currentActivityId when the activity has ai_disabled=true
// (teacher toggle on the dashboard) - gates Explore, AI Summary, and Check
// My Map on this page for the duration of the activity. Not a security
// boundary (nothing server-side stops a student editing the URL/JS), just
// an honest default for "no AI help on this assignment."
let aiToolsDisabled = false;

function cloudReady() {
  return !!(window.SpanAuth && window.SpanAuth.isConfigured && cloudSession);
}

function queueCloudSave() {
  if (isReadonly || !cloudReady() || !cloudMapId) return;
  clearTimeout(cloudSaveTimer);
  setSaveStatus('saving');
  cloudSaveTimer = setTimeout(flushCloudSave, 1200);
}

async function flushCloudSave() {
  if (isReadonly || !cloudReady() || !cloudMapId) return;
  clearTimeout(cloudSaveTimer);
  const savingMapId = cloudMapId;
  const savingData = serializeMap();
  setSaveStatus('saving');
  try {
    const result = await window.SpanAuth.saveMap({
      id: cloudMapId, title: cloudMapTitle, data: savingData, lastKnownUpdatedAt: cloudMapUpdatedAt,
    });
    if (cloudMapId !== savingMapId) return;
    if (result.conflict) {
      showCloudNotice('This map changed elsewhere — open "My Maps" to see the latest version.');
      setSaveStatus('error');
    } else {
      cloudMapUpdatedAt = result.row.updated_at;
      try { localStorage.setItem(draftStorageKey(),JSON.stringify({...serializeMap(),_cloudUpdatedAt:cloudMapUpdatedAt})); } catch(e) { /* optional recovery cache */ }
      setSaveStatus(JSON.stringify(serializeMap()) === JSON.stringify(savingData) ? 'saved' : 'saving');
    }
  } catch (e) {
    console.error('Cloud save failed:', e);
    if (cloudMapId === savingMapId) setSaveStatus('error');
  }
}

// Only reflects the cloud-save path (debounced, behind cloudMapId) - plain
// localStorage autosave is synchronous and effectively can't fail in a way
// worth surfacing. Deliberately never claims "Saved" for a save that
// hasn't actually round-tripped yet; a failure stays visible (with a
// click-to-retry) instead of silently reverting to the last good state.
function setSaveStatus(status) {
  const badge = document.getElementById('saveStatusBadge');
  if (!badge) return;
  if (!cloudMapId) { badge.style.display = 'none'; return; }
  badge.style.display = 'inline-flex';
  badge.className = 'save-status-badge save-status-' + status;
  badge.textContent = status === 'saving' ? 'Saving…' : status === 'error' ? "Couldn't save — retry" : 'Saved';
  badge.onclick = status === 'error' ? () => flushCloudSave() : null;
  badge.style.cursor = status === 'error' ? 'pointer' : 'default';
}

function showCloudNotice(msg) {
  const el = document.getElementById('cloudNotice');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => { el.style.display = 'none'; }, 6000);
}

async function saveCurrentMapAsNew(title, activityId) {
  if (isReadonly) throw new Error('This map is read-only.');
  clearTimeout(cloudSaveTimer);
  const result = await window.SpanAuth.saveMap({ id: null, title, data: serializeMap(), activityId });
  cloudMapId = result.row.id;
  cloudMapTitle = result.row.title;
  cloudMapUpdatedAt = result.row.updated_at;
  syncCloudMapIdentity();
  setSaveStatus('saved');
  return result.row;
}

async function loadCloudMap(id) {
  clearTimeout(cloudSaveTimer);
  const row = await window.SpanAuth.loadMapById(id);
  const editingSession = await window.SpanAuth.getSession();
  if (!editingSession || row.owner_id !== editingSession.user.id) throw new Error('You can only edit maps you own.');
  if (row.is_checkpoint) throw new Error('Open starting checkpoints in read-only view, or make a working copy.');
  currentActivityId = row.activity_id || null;
  currentActivityName = null; aiToolsDisabled = false;
  const activityBanner = document.getElementById('activityBanner');
  if (activityBanner) activityBanner.hidden = true;
  if (currentActivityId) await setupActivityContext(new URLSearchParams({ activity: currentActivityId }));
  else { document.getElementById('activityConcepts')?.remove(); applyAiToolsGate(); }
  applyMapData(row.data);
  cloudMapId = row.id;
  cloudMapTitle = row.title;
  cloudMapUpdatedAt = row.updated_at;
  syncCloudMapIdentity();
  let recovered = false;
  try {
    const draft = JSON.parse(localStorage.getItem(draftStorageKey()) || 'null');
    if (draft && draft._cloudUpdatedAt === row.updated_at && JSON.stringify({n:draft.n,e:draft.e}) !== JSON.stringify(row.data)) {
      recovered = true; applyMapData(draft); showCloudNotice('Recovered your unsent changes from this browser.');
    }
  } catch (e) { /* Local recovery must not prevent opening a cloud map. */ }
  setSaveStatus(recovered ? 'error' : 'saved');
  if (recovered) queueCloudSave();
  renderCanvas();
  resetHistory();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushCloudSave();
});
window.addEventListener('beforeunload', () => { flushCloudSave(); });

function setupAuthUI() {
  const authArea = document.getElementById('authArea');
  if (!window.SpanAuth || !window.SpanAuth.isConfigured) {
    if (authArea) authArea.style.display = 'none';
    return;
  }

  const signInBtn = document.getElementById('signInBtn');
  const userMenu = document.getElementById('userMenu');
  const userLabel = document.getElementById('userLabel');
  const signOutBtn = document.getElementById('signOutBtn');
  const myMapsBtn = document.getElementById('myMapsBtn');
  const authModal = document.getElementById('authModal');
  const authModalClose = document.getElementById('authModalClose');
  const tabSignIn = document.getElementById('tabSignIn');
  const tabSignUp = document.getElementById('tabSignUp');
  const signInForm = document.getElementById('signInForm');
  const signUpForm = document.getElementById('signUpForm');
  const forgotPasswordLink = document.getElementById('forgotPasswordLink');
  const forgotPasswordForm = document.getElementById('forgotPasswordForm');
  const forgotBackBtn = document.getElementById('forgotBackBtn');
  const myMapsPanel = document.getElementById('myMapsPanel');
  const myMapsList = document.getElementById('myMapsList');
  const saveMapBtn = document.getElementById('saveMapBtn');
  const saveCopyBtn = document.getElementById('saveCopyBtn');
  const mapTitleInput = document.getElementById('mapTitleInput');
  const timelineBtn = document.getElementById('timelineBtn');
  const timelinePanel = document.getElementById('timelinePanel');
  const timelineListView = document.getElementById('timelineListView');
  const timelineViewerView = document.getElementById('timelineViewerView');
  const timelineNameInput = document.getElementById('timelineNameInput');
  const createTimelineBtn = document.getElementById('createTimelineBtn');
  const timelineList = document.getElementById('timelineList');
  const timelineBackBtn = document.getElementById('timelineBackBtn');
  const timelineExpandBtn = document.getElementById('timelineExpandBtn');
  const timelineFrame = document.getElementById('timelineFrame');
  const timelineEmpty = document.getElementById('timelineEmpty');
  const timelineControls = document.getElementById('timelineControls');
  const timelinePlayBtn = document.getElementById('timelinePlayBtn');
  const timelineSlider = document.getElementById('timelineSlider');
  const timelineLabel = document.getElementById('timelineLabel');

  function openModal() { authModal.style.display = 'flex'; }
  function closeModal() { authModal.style.display = 'none'; }
  function showSignIn() {
    tabSignIn.classList.add('active'); tabSignUp.classList.remove('active');
    signInForm.style.display = ''; signUpForm.style.display = 'none';
    if (forgotPasswordForm) forgotPasswordForm.style.display = 'none';
  }
  function showSignUp() {
    tabSignUp.classList.add('active'); tabSignIn.classList.remove('active');
    signUpForm.style.display = ''; signInForm.style.display = 'none';
    if (forgotPasswordForm) forgotPasswordForm.style.display = 'none';
  }

  signInBtn.onclick = openModal;
  authModalClose.onclick = closeModal;
  authModal.onclick = (e) => { if (e.target === authModal) closeModal(); };
  tabSignIn.onclick = showSignIn;
  tabSignUp.onclick = showSignUp;

  signInForm.onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('signInEmail').value.trim();
    const password = document.getElementById('signInPassword').value;
    const errEl = document.getElementById('signInError');
    errEl.textContent = '';
    try {
      await window.SpanAuth.signIn(email, password);
      closeModal();
    } catch (err) {
      errEl.textContent = err.message || 'Sign in failed.';
    }
  };

  if (forgotPasswordLink) forgotPasswordLink.onclick = () => {
    signInForm.style.display = 'none';
    forgotPasswordForm.style.display = '';
    document.getElementById('forgotEmail').value = document.getElementById('signInEmail').value;
  };
  if (forgotBackBtn) forgotBackBtn.onclick = () => {
    forgotPasswordForm.style.display = 'none';
    signInForm.style.display = '';
  };
  if (forgotPasswordForm) forgotPasswordForm.onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById('forgotEmail').value.trim();
    const errEl = document.getElementById('forgotError');
    errEl.style.color = '';
    errEl.textContent = '';
    try {
      await window.SpanAuth.resetPasswordForEmail(email);
      errEl.style.color = '#1f8a4c';
      errEl.textContent = 'Check your email for a reset link.';
    } catch (err) {
      errEl.textContent = err.message || 'Could not send reset link.';
    }
  };

  signUpForm.onsubmit = async (e) => {
    e.preventDefault();
    const name = document.getElementById('signUpName').value.trim();
    const email = document.getElementById('signUpEmail').value.trim();
    const password = document.getElementById('signUpPassword').value;
    const errEl = document.getElementById('signUpError');
    errEl.style.color = '';
    errEl.textContent = '';
    try {
      const result = await window.SpanAuth.signUp(email, password, name);
      if (result.session) {
        // Email confirmation is off for this project - signUp() already
        // returned an active session, so there's no email to check. The
        // auth-state listener picks up the session; just close the modal.
        closeModal();
      } else {
        errEl.style.color = '#1f8a4c';
        errEl.textContent = 'Check your email to confirm your account, then sign in.';
      }
    } catch (err) {
      errEl.textContent = err.message || 'Sign up failed.';
    }
  };

  signOutBtn.onclick = async () => {
    await window.SpanAuth.signOut();
    cloudMapId = null; cloudMapTitle = null; cloudMapUpdatedAt = null;
    setSaveStatus('saved');
    myMapsPanel.style.display = 'none';
    timelinePanel.style.display = 'none';
    timelinePanel.classList.remove('timeline-expanded');
    stopTimelinePlayback();
  };

  function renderMyMapsList(rows, timelines) {
    timelines = timelines || [];
    myMapsList.innerHTML = '';
    if (!rows.length) {
      myMapsList.innerHTML = '<li class="empty">No saved maps yet.</li>';
      return;
    }
    for (const row of rows) {
      const li = document.createElement('li');
      const titleSpan = document.createElement('button');
      titleSpan.type = 'button';
      titleSpan.textContent = row.title + (row.is_checkpoint ? ' 🔒' : '');
      titleSpan.className = 'my-map-title';
      titleSpan.onclick = async () => {
        if (row.is_checkpoint || isReadonly) {
          window.location.href = 'playground?' + (row.is_checkpoint ? 'view=' : 'edit=') + encodeURIComponent(row.id) + (row.is_checkpoint ? '&readonly=1' : '');
          return;
        }
        await loadCloudMap(row.id);
        myMapsPanel.style.display = 'none';
        if (mapTitleInput) mapTitleInput.value = row.title;
      };
      // Beta: map timeline - assign this saved map to a named sequence.
      const tlSelect = document.createElement('select');
      tlSelect.className = 'my-map-timeline-select';
      tlSelect.title = 'Add to a timeline';
      tlSelect.onclick = (e) => e.stopPropagation();
      const noneOpt = document.createElement('option');
      noneOpt.value = ''; noneOpt.textContent = 'Timeline…';
      tlSelect.appendChild(noneOpt);
      timelines.forEach(t => {
        const opt = document.createElement('option');
        opt.value = t.id; opt.textContent = t.name;
        if (row.timeline_id === t.id) opt.selected = true;
        tlSelect.appendChild(opt);
      });
      const newOpt = document.createElement('option');
      newOpt.value = '__new__'; newOpt.textContent = '+ New timeline…';
      tlSelect.appendChild(newOpt);
      tlSelect.onchange = async (e) => {
        e.stopPropagation();
        let targetId = tlSelect.value;
        if (targetId === '__new__') {
          const name = (await showPromptDialog('Name this timeline:') || '').trim();
          if (!name) { tlSelect.value = row.timeline_id || ''; return; }
          try {
            const t = await window.SpanAuth.createTimeline(name);
            timelines.push(t);
            targetId = t.id;
            const opt = document.createElement('option');
            opt.value = t.id; opt.textContent = t.name; opt.selected = true;
            tlSelect.insertBefore(opt, newOpt);
          } catch (err) {
            await showAlertDialog('Could not create timeline: ' + (err.message || err));
            tlSelect.value = row.timeline_id || '';
            return;
          }
        }
        try {
          await window.SpanAuth.setMapTimeline(row.id, targetId || null);
          row.timeline_id = targetId || null;
        } catch (err) {
          await showAlertDialog('Could not update timeline: ' + (err.message || err));
        }
      };
      const delBtn = document.createElement('button');
      delBtn.textContent = '×';
      delBtn.className = 'my-map-delete';
      delBtn.title = 'Delete this map';
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        if (!await showConfirmDialog(`Delete "${row.title}"?`, { danger: true, okLabel: 'Delete' })) return;
        await window.SpanAuth.deleteMap(row.id);
        if (cloudMapId === row.id) { cloudMapId = null; cloudMapTitle = null; cloudMapUpdatedAt = null; setSaveStatus('saved'); }
        li.remove();
      };
      li.appendChild(titleSpan);
      if (row.is_checkpoint) {
        const resume = document.createElement('button'); resume.textContent = 'Make working copy';
        resume.onclick = async () => {
          resume.disabled = true;
          try {
            const original = await window.SpanAuth.loadMapById(row.id);
            const result = await window.SpanAuth.saveMap({ title: row.title.replace(/ — starting checkpoint$/, '') + ' — working copy', data: original.data, activityId: original.activity_id });
            if (original.timeline_id) await window.SpanAuth.setMapTimeline(result.row.id, original.timeline_id);
            await loadCloudMap(result.row.id); await refreshMapList(); updateMapTitle();
          } catch(e) { await showAlertDialog('Could not make working copy: '+e.message); }
          finally { resume.disabled = false; }
        };
        li.appendChild(resume);
      }
      li.appendChild(tlSelect);
      li.appendChild(delBtn);
      myMapsList.appendChild(li);
    }
  }

  // --- Beta: map timeline ---
  let timelineMaps = [];
  let timelinePlayTimer = null;

  document.getElementById('timelinePanel').addEventListener('span:close', () => stopTimelinePlayback());
  function stopTimelinePlayback() {
    if (timelinePlayTimer) { clearInterval(timelinePlayTimer); timelinePlayTimer = null; }
    timelinePlayBtn.innerHTML = '&#9654;';
    timelinePlayBtn.setAttribute('aria-label', 'Play timeline');
  }

  function showTimelineList() {
    stopTimelinePlayback();
    timelineViewerView.style.display = 'none';
    timelineListView.style.display = '';
  }

  async function renderTimelineListPanel() {
    timelineList.innerHTML = '<li class="empty">Loading…</li>';
    let timelines;
    try {
      timelines = await window.SpanAuth.listMyTimelines();
    } catch (e) {
      timelineList.innerHTML = '<li class="empty">Could not load timelines.</li>';
      return;
    }
    if (!timelines.length) {
      timelineList.innerHTML = '<li class="empty">No timelines yet — create one above.</li>';
      return;
    }
    timelineList.innerHTML = '';
    timelines.forEach(t => {
      const li = document.createElement('li');
      const nameSpan = document.createElement('button');
      nameSpan.type = 'button';
      nameSpan.className = 'timeline-open';
      nameSpan.textContent = t.name;
      nameSpan.style.flex = '1';
      nameSpan.onclick = () => openTimelineViewer(t);
      const delBtn = document.createElement('button');
      delBtn.textContent = '×';
      delBtn.className = 'timeline-delete';
      delBtn.title = 'Delete this timeline (maps themselves are kept)';
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        if (!await showConfirmDialog(`Delete timeline "${t.name}"? The maps in it won't be deleted.`, { danger: true, okLabel: 'Delete' })) return;
        await window.SpanAuth.deleteTimeline(t.id);
        li.remove();
      };
      li.appendChild(nameSpan);
      li.appendChild(delBtn);
      timelineList.appendChild(li);
    });
  }

  // Lightweight, self-contained renderer for timeline frames - deliberately
  // does NOT touch the shared nodeColorAssignments map or global nodes/links
  // arrays like renderCanvas() does, so scrubbing through someone's map
  // history can never bleed into (or get clobbered by) the live editing
  // session's own canvas state.
  function renderTimelineFrame(svg, mapData) {
    svg.innerHTML = `
      <defs>
        <marker id="timelineArrow" markerWidth="10" markerHeight="6" refX="9" refY="3" orient="auto">
          <polygon points="0 0, 10 3, 0 6" fill="#9aa5b5"/>
        </marker>
      </defs>
    `;
    const nodesArr = (mapData && mapData.n) || [];
    const edgesArr = (mapData && mapData.e) || [];
    if (!nodesArr.length) { svg.setAttribute('viewBox', '0 0 300 150'); return; }

    const localColors = new Map();
    const palette = ['#eaf2ff', '#f1edff', '#e8f7f7', '#eafbf1', '#fff8e8', '#fdeef8'];
    const strokes = ['#b9d4f8', '#cabdf7', '#a8dede', '#a9e6c3', '#f0d896', '#f2b8e0'];
    function colorFor(n) {
      const key = (n.m && (n.m.unit || n.m.grade)) || n.l;
      if (!localColors.has(key)) localColors.set(key, localColors.size % palette.length);
      const accent = n.m && n.m.presentationColor;
      const i = Number.isInteger(accent) && accent >= 0 && accent < palette.length ? accent : localColors.get(key);
      return { fill: palette[i], stroke: strokes[i] };
    }
    const byId = new Map(nodesArr.map(n => [n.i, n]));

    for (const e of edgesArr) {
      const src = byId.get(e.s), tgt = byId.get(e.t);
      if (!src || !tgt) continue;
      const sw = getNodeWidth(src.l), tw = getNodeWidth(tgt.l);
      const x1 = src.x + sw / 2, y1 = src.y + NODE_HEIGHT / 2;
      const x2 = tgt.x + tw / 2, y2 = tgt.y + NODE_HEIGHT / 2;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${x1},${y1} L${x2},${y2}`);
      path.setAttribute('stroke', '#9aa5b5');
      path.setAttribute('stroke-width', '2');
      path.setAttribute('fill', 'none');
      path.setAttribute('marker-end', 'url(#timelineArrow)');
      svg.appendChild(path);

      // Arrow notes - the whole point of comparing two checkpoints side by
      // side is seeing what a student wrote about *why* a connection
      // exists, not just that it exists, so this view can't drop them the
      // way the plain thumbnail renderer does.
      if (e.no) {
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const label = e.no.length > 40 ? e.no.slice(0, 39) + '…' : e.no;
        const noteWidth = Math.min(200, Math.max(44, label.length * 5.6 + 14));
        const noteHeight = 18;
        const noteBg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        noteBg.setAttribute('x', mx - noteWidth / 2);
        noteBg.setAttribute('y', my - noteHeight / 2);
        noteBg.setAttribute('width', noteWidth);
        noteBg.setAttribute('height', noteHeight);
        noteBg.setAttribute('rx', 5);
        noteBg.setAttribute('fill', '#fff8f6');
        noteBg.setAttribute('stroke', '#f0c3b3');
        svg.appendChild(noteBg);
        const noteText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        noteText.textContent = label;
        noteText.setAttribute('x', mx);
        noteText.setAttribute('y', my);
        noteText.setAttribute('text-anchor', 'middle');
        noteText.setAttribute('dominant-baseline', 'middle');
        noteText.setAttribute('font-size', '0.66em');
        noteText.setAttribute('fill', '#a6512f');
        noteText.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
        svg.appendChild(noteText);
      }
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodesArr) {
      const w = getNodeWidth(n.l);
      const color = colorFor(n);
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('transform', `translate(${n.x},${n.y})`);
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('width', w);
      rect.setAttribute('height', NODE_HEIGHT);
      rect.setAttribute('rx', NODE_RADIUS);
      rect.setAttribute('fill', color.fill);
      rect.setAttribute('stroke', color.stroke);
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.textContent = n.l;
      text.setAttribute('x', w / 2);
      text.setAttribute('y', NODE_HEIGHT / 2);
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'middle');
      text.setAttribute('font-size', '0.95em');
      text.setAttribute('font-weight', '600');
      text.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
      g.appendChild(rect);
      g.appendChild(text);
      svg.appendChild(g);
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + w); maxY = Math.max(maxY, n.y + NODE_HEIGHT);
    }
    for (const frame of timelineMaps) for (const n of frame.data?.n || []) {
      minX=Math.min(minX,n.x); minY=Math.min(minY,n.y);
      maxX=Math.max(maxX,n.x+getNodeWidth(n.l)); maxY=Math.max(maxY,n.y+NODE_HEIGHT);
    }
    const pad = 24;
    svg.setAttribute('viewBox', `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`);
  }

  function showTimelineFrame(index) {
    const m = timelineMaps[index];
    if (!m) return;
    renderTimelineFrame(timelineFrame, m.data);
    timelineLabel.textContent = `Snapshot ${index+1} of ${timelineMaps.length} · ${m.title} — ${new Date(m.created_at).toLocaleDateString()}`;
  }

  async function openTimelineViewer(t) {
    timelineListView.style.display = 'none';
    timelineViewerView.style.display = '';
    timelineFrame.innerHTML = '';
    timelineLabel.textContent = '';
    timelineEmpty.style.display = 'none';
    timelineControls.style.display = 'none';
    try {
      timelineMaps = await window.SpanAuth.listTimelineMaps(t.id);
    } catch (e) {
      timelineMaps = [];
    }
    if (!timelineMaps.length) {
      timelineEmpty.style.display = 'block';
      return;
    }
    timelineControls.style.display = 'flex';
    timelineSlider.max = String(timelineMaps.length - 1);
    timelineSlider.value = '0';
    showTimelineFrame(0);
  }

  timelineSlider.oninput = () => {
    stopTimelinePlayback();
    showTimelineFrame(Number(timelineSlider.value));
  };
  timelineBackBtn.onclick = showTimelineList;
  timelineExpandBtn.onclick = () => {
    const expanded = timelinePanel.classList.toggle('timeline-expanded');
    timelineExpandBtn.title = expanded ? 'Shrink' : 'Expand to full screen';
    timelineExpandBtn.setAttribute('aria-expanded', String(expanded));
    timelinePanel.style.display = expanded ? 'flex' : 'block';
  };
  timelinePlayBtn.onclick = () => {
    if (timelinePlayTimer) { stopTimelinePlayback(); return; }
    if (timelineMaps.length < 2) return;
    timelinePlayBtn.innerHTML = '&#10074;&#10074;';
    timelinePlayBtn.setAttribute('aria-label', 'Pause timeline');
    timelinePlayTimer = setInterval(() => {
      let next = Number(timelineSlider.value) + 1;
      if (next > timelineMaps.length - 1) next = 0;
      timelineSlider.value = String(next);
      showTimelineFrame(next);
    }, 1400);
  };
  createTimelineBtn.onclick = async () => {
    const name = timelineNameInput.value.trim();
    if (!name) return;
    createTimelineBtn.disabled = true;
    try {
      await window.SpanAuth.createTimeline(name);
      timelineNameInput.value = '';
      await renderTimelineListPanel();
    } catch (e) {
      await showAlertDialog('Could not create timeline: ' + (e.message || e));
    } finally {
      createTimelineBtn.disabled = false;
    }
  };
  timelineBtn.onclick = async () => {
    dismissSelectionControls();
    const isOpen = getComputedStyle(timelinePanel).display !== 'none';
    if (isOpen) {
      timelinePanel.style.display = 'none';
      timelinePanel.classList.remove('timeline-expanded');
      stopTimelinePlayback();
      return;
    }
    myMapsPanel.style.display = 'none';
    timelinePanel.style.display = 'block';
    showTimelineList();
    await renderTimelineListPanel();
  };

  myMapsBtn.onclick = async () => {
    dismissSelectionControls();
    // Check the *computed* style, not the inline one: myMapsPanel starts
    // hidden via the stylesheet (no inline style set at all yet), so
    // el.style.display reads '' rather than 'none' until something sets it
    // explicitly - checking the inline value here made the very first click
    // non-deterministically think the panel was "already open" and no-op,
    // depending on whether some other code path had touched the inline
    // style first.
    const isOpen = getComputedStyle(myMapsPanel).display !== 'none';
    if (isOpen) { myMapsPanel.style.display = 'none'; return; }
    timelinePanel.style.display = 'none';
    timelinePanel.classList.remove('timeline-expanded');
    stopTimelinePlayback();
    myMapsPanel.style.display = 'block';
    myMapsList.innerHTML = '<li class="empty">Loading…</li>';
    try {
      const [maps, timelines] = await Promise.all([
        window.SpanAuth.listMyMaps(),
        window.SpanAuth.listMyTimelines().catch(() => []), // don't block My Maps if this 400s pre-migration
      ]);
      renderMyMapsList(maps, timelines);
    } catch (e) {
      myMapsList.replaceChildren();
      const item = document.createElement('li'); item.className = 'empty';
      const message = document.createElement('p'); message.textContent = 'Could not load maps. ' + (e.message || 'Check your connection.');
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Try again';
      retry.onclick = () => { myMapsPanel.style.display = 'none'; myMapsBtn.click(); };
      item.append(message, retry); myMapsList.appendChild(item);
    }
  };

  saveMapBtn.onclick = async () => {
    const title = (mapTitleInput.value || '').trim() || 'Untitled map';
    if (isReadonly || saveMapBtn.disabled) return;
    clearTimeout(cloudSaveTimer);
    saveMapBtn.disabled = true;
    try {
      if (cloudMapId) {
        const result = await window.SpanAuth.saveMap({
          id: cloudMapId, title, data: serializeMap(), lastKnownUpdatedAt: cloudMapUpdatedAt,
        });
        if (result.conflict) {
          showCloudNotice('This map changed elsewhere — saved as a new map instead.');
          await saveCurrentMapAsNew(title, currentActivityId);
        } else {
          cloudMapTitle = title;
          cloudMapUpdatedAt = result.row.updated_at;
        }
      } else {
        await saveCurrentMapAsNew(title, currentActivityId);
      }
      mapTitleInput.value = title;
      updateMapTitle();
      await refreshMapList().catch(() => showCloudNotice('Map saved. Reopen My Maps to refresh the list.'));
      setSaveStatus('saved');
      const original = saveMapBtn.textContent;
      saveMapBtn.textContent = 'Saved!';
      setTimeout(() => { saveMapBtn.textContent = original; }, 1500);
    } catch (e) {
      await showAlertDialog('Could not save map: ' + (e.message || e));
    } finally {
      saveMapBtn.disabled = false;
    }
  };

  const checkpointBtn = document.getElementById('saveCheckpointBtn');
  if (checkpointBtn) checkpointBtn.onclick = async () => {
    if (isReadonly || checkpointBtn.disabled) return;
    checkpointBtn.disabled = true; clearTimeout(cloudSaveTimer);
    try {
      const title = mapTitleInput.value.trim() || cloudMapTitle || 'Untitled map';
      if (!cloudMapId) await saveCurrentMapAsNew(title, currentActivityId);
      else {
        const result = await window.SpanAuth.saveMap({ id: cloudMapId, title, data: serializeMap(), lastKnownUpdatedAt: cloudMapUpdatedAt });
        if (result.conflict) throw new Error('Your map changed elsewhere. Reopen it before saving a checkpoint.');
        cloudMapUpdatedAt = result.row.updated_at; cloudMapTitle = result.row.title;
      }
      await window.SpanAuth.saveStartingCheckpoint(cloudMapId);
      await refreshMapList(); updateMapTitle(); setSaveStatus('saved');
      showCloudNotice('Starting checkpoint protected. Keep editing this working map; both are together in Map Timeline.');
    } catch(e) { await showAlertDialog('Could not save checkpoint: '+e.message); }
    finally { checkpointBtn.disabled = false; }
  };

  // A named copy becomes the editing target. Timeline assignment is explicit.
  async function refreshMapList() {
    const [maps, timelines] = await Promise.all([window.SpanAuth.listMyMaps(), window.SpanAuth.listMyTimelines().catch(() => [])]);
    renderMyMapsList(maps, timelines);
  }
  if (saveCopyBtn) saveCopyBtn.onclick = async () => {
    if (isReadonly || saveCopyBtn.disabled) return;
    saveCopyBtn.disabled = true;
    try {
      const title = await showPromptDialog('Name the new copy. You will continue editing this copy; the original stays saved.', `${cloudMapTitle || mapTitleInput.value.trim() || 'Untitled map'} copy`);
      if (title === null || !title.trim()) return;
      clearTimeout(cloudSaveTimer);
      await saveCurrentMapAsNew(title.trim(), currentActivityId);
      mapTitleInput.value = title.trim();
      updateMapTitle();
      await refreshMapList().catch(() => showCloudNotice('Copy saved. Reopen My Maps to refresh the list.'));
      showCloudNotice(`Saved “${title.trim()}”. You are now editing this copy. Add maps to a timeline using My Maps when you want to compare them.`);
    } catch (e) {
      await showAlertDialog('Could not save a copy: ' + (e.message || e));
    } finally {
      saveCopyBtn.disabled = false;
    }
  };

  function updateAuthUI(session) {
    cloudSession = session;
    const dashboardLink = document.getElementById('dashboardLink');
    // Settings/Home are also reachable from inside the signed-in user's
    // dropdown - this standalone pair is only needed pre-login, when
    // there's no username to anchor a dropdown to.
    const anonNavLinks = document.getElementById('anonNavLinks');
    if (session) {
      signInBtn.style.display = 'none';
      userMenu.style.display = 'flex';
      if (anonNavLinks) anonNavLinks.style.display = 'none';
      const name = (session.user.user_metadata && session.user.user_metadata.display_name) || session.user.email;
      const role = window.SpanAuth.role(session);
      userLabel.textContent = `${name} (${role})`;
      if (dashboardLink) {
        dashboardLink.style.display = '';
        dashboardLink.href = role === 'teacher' ? 'dashboard' : 'student';
      }
    } else {
      signInBtn.style.display = '';
      userMenu.style.display = 'none';
      if (anonNavLinks) anonNavLinks.style.display = 'flex';
      myMapsPanel.style.display = 'none';
      if (dashboardLink) dashboardLink.style.display = 'none';
    }
  }

  window.SpanAuth.getSession().then(session => {
    updateAuthUI(session);
    if (!session && new URLSearchParams(window.location.search).get('auth') === '1') openModal();
  });
  window.SpanAuth.onAuthStateChange(updateAuthUI);
  // Playground initialization runs after catalogue loading, later than DOMContentLoaded.
  window.SpanAccountForms?.setup();
}

// --- One grade/topic at a time, instead of the full catalogue accordion
// by default - see the redesign brief's "Concept library" section. The
// full accordion (renderSidebar) still exists and is what search and
// "Browse all topics" fall back to; renderConceptList() is the single
// entry point that decides which one to show. ---
const SIDEBAR_TOPIC_KEY = 'spanSidebarTopic';
const SIDEBAR_BROWSE_ALL_KEY = 'spanSidebarBrowseAll';
let sidebarGrade = null, sidebarUnit = null, sidebarBrowseAll = false, sidebarShowCount = 10;

function initTopicPicker() {
  const gradeSelect = document.getElementById('sidebarGradeSelect');
  const unitSelect = document.getElementById('sidebarUnitSelect');
  const browseAllCb = document.getElementById('browseAllTopicsCb');
  if (!gradeSelect || !unitSelect) return;

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SIDEBAR_TOPIC_KEY) || 'null'); } catch (e) { /* ignore */ }
  try { sidebarBrowseAll = localStorage.getItem(SIDEBAR_BROWSE_ALL_KEY) === '1'; } catch (e) { /* ignore */ }

  const grades = Object.keys(conceptsData);
  gradeSelect.innerHTML = grades.map(g => `<option value="${g}">${g}</option>`).join('');
  sidebarGrade = (saved && conceptsData[saved.grade]) ? saved.grade : grades[0];
  gradeSelect.value = sidebarGrade;

  function populateUnits(preferSaved) {
    const units = Object.keys(conceptsData[sidebarGrade] || {});
    unitSelect.innerHTML = units.map(u => `<option value="${u}">${u}</option>`).join('');
    sidebarUnit = (preferSaved && saved && saved.grade === sidebarGrade && units.includes(saved.unit)) ? saved.unit : units[0];
    unitSelect.value = sidebarUnit;
  }
  populateUnits(true);

  function persist() {
    try { localStorage.setItem(SIDEBAR_TOPIC_KEY, JSON.stringify({ grade: sidebarGrade, unit: sidebarUnit })); } catch (e) { /* ignore */ }
  }

  gradeSelect.onchange = () => {
    sidebarGrade = gradeSelect.value;
    populateUnits(false);
    sidebarShowCount = 10;
    persist();
    renderConceptList();
  };
  unitSelect.onchange = () => {
    sidebarUnit = unitSelect.value;
    sidebarShowCount = 10;
    persist();
    renderConceptList();
  };
  if (browseAllCb) {
    browseAllCb.checked = sidebarBrowseAll;
    browseAllCb.onchange = () => {
      sidebarBrowseAll = browseAllCb.checked;
      try { localStorage.setItem(SIDEBAR_BROWSE_ALL_KEY, sidebarBrowseAll ? '1' : '0'); } catch (e) { /* ignore */ }
      renderConceptList();
    };
  }
}

function makeDraggableTopicLi(grade, unit, topic) {
  const li = document.createElement('li');
  li.textContent = topic;
  li.draggable = true;
  li.ondragstart = ev => {
    ev.dataTransfer.setData('text/plain', JSON.stringify({ grade, unit, topic }));
  };
  li.title = `${topic} · ${grade} › ${unit} · Click or press Enter to add`;
  li.setAttribute('aria-label', `${topic}. ${grade}, ${unit}. Add concept`);
  li.tabIndex = 0; li.setAttribute('role', 'button');
  li.onclick = () => addCatalogConcept(topic, {grade, unit});
  li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click(); } };
  return li;
}

function renderFocusedTopics() {
  const sidebarList = document.getElementById('sidebarList');
  if (!sidebarList) return;
  sidebarList.innerHTML = '';
  const grade = sidebarGrade, unit = sidebarUnit;
  const topics = (grade && unit && conceptsData[grade] && conceptsData[grade][unit]) || [];
  const ul = document.createElement('ul');
  ul.className = 'focused-topic-list';
  const shown = topics.slice(0, sidebarShowCount);
  for (const topic of shown) ul.appendChild(makeDraggableTopicLi(grade, unit, topic));
  sidebarList.appendChild(ul);
  if (topics.length > shown.length) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'show-more-topics-btn';
    moreBtn.textContent = `Show ${Math.min(10, topics.length - shown.length)} more`;
    moreBtn.onclick = () => { sidebarShowCount += 10; renderFocusedTopics(); };
    sidebarList.appendChild(moreBtn);
  }
  renderNotesSidebar();
}

// The single entry point for what's in #sidebarList: a search query or
// "Browse all topics" both fall back to the full accordion (renderSidebar),
// otherwise it's the focused one-grade/one-unit view.
function renderConceptList() {
  const searchInput = document.getElementById('conceptSearchInput');
  const q = searchInput ? searchInput.value.trim() : '';
  const topicPicker = document.getElementById('topicPicker');
  const noResults = document.getElementById('noResults');
  if (q || sidebarBrowseAll) {
    if (topicPicker) topicPicker.style.display = q ? 'none' : 'block';
    renderSidebar();
    if (q) filterSidebar(q);
    else if (noResults) noResults.style.display = 'none';
  } else {
    if (topicPicker) topicPicker.style.display = 'block';
    if (noResults) noResults.style.display = 'none';
    renderFocusedTopics();
  }
}

function renderSidebar() {
  const sidebarList = document.getElementById('sidebarList');
  sidebarList.innerHTML = '';
  for (const grade in conceptsData) {
    const gradeDiv = document.createElement('div');
    gradeDiv.className = 'grade';
    const h = document.createElement('h2');
    h.textContent = grade;
    h.onclick = () => {
      unitDiv.style.display = unitDiv.style.display === 'none' ? '' : 'none';
      tgl.textContent = unitDiv.style.display === 'none' ? '►' : '▼';
    };
    const tgl = document.createElement('span');
    tgl.textContent = '▼'; tgl.className = 'toggle';
    h.appendChild(tgl);
    gradeDiv.appendChild(h);

    const unitDiv = document.createElement('div');
    for (const unit in conceptsData[grade]) {
      const unitLabel = document.createElement('div');
      unitLabel.className = 'unit';
      unitLabel.style.marginLeft = '1.5em';
      const unitHeader = document.createElement('span');
      unitHeader.textContent = unit + ' ';
      unitHeader.style.fontWeight = '500';
      const utgl = document.createElement('span');
      utgl.textContent = '▼'; utgl.className = 'toggle';
      unitHeader.appendChild(utgl);
      unitLabel.appendChild(unitHeader);

      const topicUl = document.createElement('ul');
      for (const topic of conceptsData[grade][unit]) {
        const li = makeDraggableTopicLi(grade, unit, topic);
        topicUl.appendChild(li);
      }
      unitLabel.appendChild(topicUl);

      unitHeader.onclick = () => {
        topicUl.style.display = topicUl.style.display === 'none' ? '' : 'none';
        utgl.textContent = topicUl.style.display === 'none' ? '►' : '▼';
      };
      unitDiv.appendChild(unitLabel);
    }
    gradeDiv.appendChild(unitDiv);
    sidebarList.appendChild(gradeDiv);
  }
  renderNotesSidebar();
}

function setupSidebarEvents() {
  const sidebar = document.getElementById('sidebar');
  const collapseBtn = document.getElementById('collapseBtn');
  collapseBtn.onclick = () => {
    sidebar.classList.toggle('collapsed');
    collapseBtn.textContent = sidebar.classList.contains('collapsed') ? '→' : '≡';
    collapseBtn.setAttribute('aria-label', sidebar.classList.contains('collapsed') ? 'Show concepts' : 'Hide concepts');
    collapseBtn.setAttribute('aria-expanded', String(!sidebar.classList.contains('collapsed')));
    requestAnimationFrame(() => { resizeCanvas(); fitMap(); });
  };
  sidebar.addEventListener('transitionend', resizeCanvas);
  setupInstructionsCollapse();
}

// The long "How to use" block is only useful once, before a student has
// placed a first concept - after that it's mostly in the way of the
// actually-useful curriculum search below it. Collapses itself the first
// time a node gets added (remembered across visits), but stays a
// one-click toggle either way rather than disappearing for good.
const INSTRUCTIONS_COLLAPSED_KEY = 'spanInstructionsCollapsed';
function setInstructionsCollapsed(collapsed) {
  const body = document.getElementById('instructionsBody');
  const caret = document.getElementById('instructionsCaret');
  if (!body) return;
  body.style.display = collapsed ? 'none' : '';
  if (caret) caret.textContent = collapsed ? '▸' : '▾';
  try { localStorage.setItem(INSTRUCTIONS_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
}
function setupInstructionsCollapse() {
  const toggle = document.getElementById('instructionsToggle');
  if (!toggle) return;
  let startedCollapsed = false;
  try { startedCollapsed = localStorage.getItem(INSTRUCTIONS_COLLAPSED_KEY) === '1'; } catch (e) { /* ignore */ }
  setInstructionsCollapsed(startedCollapsed);
  toggle.onclick = () => {
    const body = document.getElementById('instructionsBody');
    setInstructionsCollapsed(body.style.display !== 'none');
  };
}

// --- Concept search: filters the sidebar list and auto-expands matches ---
function normalizeSearch(text) {
  return String(text).normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
}
function filterSidebar(query) {
  const q = normalizeSearch(query);
  const sidebarList = document.getElementById('sidebarList');
  const noResults = document.getElementById('noResults');
  let anyVisible = false;

  sidebarList.querySelectorAll(':scope > .grade').forEach(gradeDiv => {
    const h2 = gradeDiv.querySelector('h2');
    const gradeToggle = h2.querySelector('.toggle');
    const unitDiv = gradeDiv.children[1];
    let gradeHasMatch = false;

    unitDiv.querySelectorAll(':scope > .unit').forEach(unitLabel => {
      const unitHeader = unitLabel.querySelector('span');
      const unitToggle = unitHeader.querySelector('.toggle');
      const topicUl = unitLabel.querySelector('ul');
      let unitHasMatch = false;

      topicUl.querySelectorAll('li').forEach(li => {
        const match = !q || normalizeSearch(li.textContent).includes(q);
        li.style.display = match ? '' : 'none';
        if (match) unitHasMatch = true;
      });

      unitLabel.style.display = unitHasMatch ? '' : 'none';
      if (unitHasMatch) {
        gradeHasMatch = true;
        if (q) {
          topicUl.style.display = '';
          if (unitToggle) unitToggle.textContent = '▼';
        }
      }
    });

    gradeDiv.style.display = gradeHasMatch ? '' : 'none';
    if (gradeHasMatch) {
      anyVisible = true;
      if (q) {
        unitDiv.style.display = '';
        if (gradeToggle) gradeToggle.textContent = '▼';
      }
    }
  });

  noResults.style.display = (q && !anyVisible) ? 'block' : 'none';
}

function setupSearchEvents() {
  const input = document.getElementById('conceptSearchInput');
  input.addEventListener('input', () => renderConceptList());
  const addBtn = document.getElementById('noResultsAddBtn');
  if (addBtn) addBtn.onclick = () => {
    const customInput = document.getElementById('customConceptInput');
    if (!customInput) return;
    customInput.value = input.value.trim();
    customInput.focus();
  };
}

// A random spot in a small fixed box (the old behavior) was guaranteed to
// collide once a student added more than a couple of custom concepts.
// This instead starts from the visible viewport's center and, if that's
// occupied, searches outward ring by ring on a grid sized to the new
// node's own box until it finds a spot that doesn't overlap any existing
// node (with a little breathing room).
// Use the same collision check for dropped, typed, and suggested concepts.
// Sample the real quadratic link path so a new box cannot masquerade as a link endpoint.
function nodePositionIsClear(label, x, y, extra = [], includeGhosts = true) {
  const w = getNodeWidth(label), pad = 20;
  const boxes = nodes.map(n => ({x:n.x,y:n.y,w:getNodeWidth(n.label),h:NODE_HEIGHT})).concat(extra);
  if (includeGhosts && ghostState) for (const s of ghostState.suggestions) if (s._pos) boxes.push({ ...s._pos, w:getNodeWidth(s.label), h:NODE_HEIGHT + 40 });
  if (boxes.some(n => x < n.x+n.w+pad && x+w+pad > n.x && y < n.y+n.h+pad && y+NODE_HEIGHT+pad > n.y)) return false;
  for (const link of links) {
    const pts = linkEndpoints(link);
    if (!pts) continue;
    const {start,end} = pts, c = curveControlPoint(start,end);
    for (let t=0; t<=1; t+=0.025) {
      const px=(1-t)**2*start.x+2*(1-t)*t*c.x+t*t*end.x;
      const py=(1-t)**2*start.y+2*(1-t)*t*c.y+t*t*end.y;
      if (px>x-pad && px<x+w+pad && py>y-pad && py<y+NODE_HEIGHT+pad) return false;
    }
  }
  return true;
}
function findOpenNodePosition(label, preferred, extra = [], includeGhosts = true) {
  const w = getNodeWidth(label), area = document.getElementById('canvasArea');
  const baseX = Math.max(16, preferred ? preferred.x : area ? (area.scrollLeft + area.clientWidth/2)/canvasScale - w/2 : 90);
  const baseY = Math.max(16, preferred ? preferred.y : area ? (area.scrollTop + (area.clientHeight+canvasTopInset())/2)/canvasScale - NODE_HEIGHT/2 : 90);
  const clear = (x,y) => nodePositionIsClear(label,x,y,extra,includeGhosts);
  if (clear(baseX,baseY)) return {x:baseX,y:baseY};
  for (let ring=1;ring<=20;ring++) for (let dy=-ring;dy<=ring;dy++) for (let dx=-ring;dx<=ring;dx++) {
    if (Math.max(Math.abs(dx),Math.abs(dy))!==ring) continue;
    const x=Math.max(16,baseX+dx*(w+36)),y=Math.max(16,baseY+dy*(NODE_HEIGHT+70));
    if (clear(x,y)) return {x,y};
  }
  return {x:16,y:Math.max(16,...nodes.map(n=>n.y+NODE_HEIGHT+120),...extra.map(n=>n.y+n.h+120))};
}

// Scrolls the new node into the center of the viewport, then gives it a
// brief pulsing highlight (reusing the AI Summary panel's amber glow
// class) so it's obvious where a node landed when it wasn't placed where
// the student was already looking.
function revealNewNode(node) {
  const area = document.getElementById('canvasArea');
  if (area) {
    const w = getNodeWidth(node.label);
    area.scrollTo({
      left: Math.max(0, (node.x + w / 2)*canvasScale - area.clientWidth / 2),
      top: Math.max(0, (node.y + NODE_HEIGHT / 2)*canvasScale - (area.clientHeight+canvasTopInset()) / 2),
      behavior: 'smooth',
    });
  }
  summaryHighlightIds = new Set([node.id]);
  renderCanvas();
  setTimeout(() => {
    summaryHighlightIds = new Set();
    renderCanvas();
  }, 2200);
}

function setupCustomConcept() {
  const input = document.getElementById('customConceptInput');
  const btn = document.getElementById('customConceptBtn');
  btn.onclick = async () => {
    let val = input.value.trim();
    if (!val) return;
    // A silent duplicate is confusing either way it was meant: the student
    // may not realize this label is already on the map (and now has two
    // disconnected "the same thing"), or may genuinely want a second,
    // distinct instance (e.g. for a different grade/context). Ask once
    // instead of guessing.
    const existing = nodes.find(n => n.label.trim().toLowerCase() === val.toLowerCase());
    if (existing) {
      const useExisting = await showConfirmDialog(
        `"${val}" is already on your map.`,
        { okLabel: 'Highlight the existing one', cancelLabel: 'Add a separate copy anyway' }
      );
      if (useExisting) {
        revealNewNode(existing);
        input.value = '';
        return;
      }
    }
    const { x, y } = findOpenNodePosition(val);
    addNode(val, x, y, {custom: true});
    input.value = '';
    revealNewNode(nodes[nodes.length - 1]);
  };
  input.onkeydown = e => {
    if (e.key === 'Enter') btn.click();
  };
}

// The canvas grows to fit whatever's on it (with room to drop new nodes
// past the edge) and #canvasArea scrolls - so large maps don't overlap or
// get clipped just because they don't fit the current window.
function updateCanvasSize() {
  const svg = document.getElementById('mapCanvas');
  const area = document.getElementById('canvasArea');
  const PAD = 240;
  let w = area.clientWidth / canvasScale, h = area.clientHeight / canvasScale;
  for (const n of nodes) {
    w = Math.max(w, n.x + getNodeWidth(n.label) + PAD);
    h = Math.max(h, n.y + NODE_HEIGHT + PAD);
  }
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
}

function resizeCanvas() {
  updateCanvasSize();
  renderCanvas();
}

document.getElementById('mapCanvas').ondragover = ev => ev.preventDefault();
document.getElementById('mapCanvas').ondrop = ev => {
  ev.preventDefault();
  let data = ev.dataTransfer.getData('text/plain');
  if (!data) return;
  let obj = JSON.parse(data);
  const bbox = document.getElementById('mapCanvas').getBoundingClientRect();
  let x = (ev.clientX - bbox.left) / canvasScale, y = (ev.clientY - bbox.top) / canvasScale;
  // If dropped from AI panel, may have .label and .meta
  if (obj.fromAI) {
    addCatalogConcept(obj.label, obj.meta || {}, {x,y});
    return;
  }
  addCatalogConcept(obj.topic, {grade: obj.grade, unit: obj.unit}, {x,y});
};

async function addCatalogConcept(label, meta, position) {
  const concept = window.SpanConceptBank?.resolve(label, meta);
  const existing = nodes.find(n => {
    const resolved = window.SpanConceptBank?.resolve(n.label, n.meta || {});
    return concept?.id ? (resolved?.id || n.meta?.conceptId) === concept.id : n.label === label;
  });
  if (existing && !await showConfirmDialog(`“${label}” is already on this map. Add another copy?`, {okLabel:'Add another'})) {
    selectedNode = existing; renderCanvas(); return;
  }
  position = position || findOpenNodePosition(label);
  addNode(label, position.x, position.y, meta);
  revealNewNode(nodes[nodes.length-1]);
}

function addNode(label, x, y, meta={}) {
  const concept = window.SpanConceptBank?.resolve(label, meta);
  if (concept) { label = concept.label; meta = {...meta,conceptId:concept.id}; }
  if (isReadonly) return;
  ({x,y} = findOpenNodePosition(label, {x,y}, [], false));
  let node = {
    id: nodeIdCounter++,
    label, x, y,
    meta: {...meta}
  };
  const wasEmpty = nodes.length === 0;
  nodes.push(node);
  renderCanvas();
  autosave();
  pushHistory();
  // Onboarding's done the moment there's a first real concept on the map
  // (not the sample/demo map, which starts pre-populated) - collapse the
  // instructions out of the way automatically, same as a manual toggle.
  if (wasEmpty && !isSampleMode) setInstructionsCollapsed(true);
}

// --- Shared link geometry: endpoints trimmed to node edges, plus a gentle curve ---
function linkEndpoints(link) {
  const src = nodes.find(n => n.id === link.source), tgt = nodes.find(n => n.id === link.target);
  if (!src || !tgt) return null;
  const srcW = getNodeWidth(src.label), tgtW = getNodeWidth(tgt.label);
  let start = {x: src.x + srcW/2, y: src.y + NODE_HEIGHT/2};
  let end = {x: tgt.x + tgtW/2, y: tgt.y + NODE_HEIGHT/2};
  let v = {x: end.x - start.x, y: end.y - start.y};
  let mag = Math.sqrt(v.x*v.x + v.y*v.y) || 1;
  let ux = v.x/mag, uy = v.y/mag;
  start.x += ux * (srcW/2.1); start.y += uy * (NODE_HEIGHT/2.3);
  end.x -= ux * (tgtW/2.1); end.y -= uy * (NODE_HEIGHT/2.3);
  return {start, end};
}
function curveControlPoint(start, end) {
  const dx = end.x - start.x, dy = end.y - start.y;
  const len = Math.sqrt(dx*dx + dy*dy) || 1;
  const curve = Math.min(36, len * 0.18);
  const mx = (start.x + end.x) / 2, my = (start.y + end.y) / 2;
  return { x: mx - (dy/len)*curve, y: my + (dx/len)*curve, dx, dy };
}
function curvedPathD(start, end) {
  const c = curveControlPoint(start, end);
  return `M${start.x},${start.y} Q${c.x},${c.y} ${end.x},${end.y}`;
}
// Point + angle at the curve's midpoint, for a note label set perpendicular to the link.
function curveMidpoint(start, end) {
  const c = curveControlPoint(start, end);
  return {
    x: 0.25*start.x + 0.5*c.x + 0.25*end.x,
    y: 0.25*start.y + 0.5*c.y + 0.25*end.y,
    angle: Math.atan2(c.dy, c.dx) * 180 / Math.PI,
  };
}

// Nudge note chips so they don't sit on top of a node or on top of each
// other. chips: [{x,y,w,h}] (x/y = center). nodeRects: [{x,y,w,h}] (x/y =
// top-left, as stored on node objects).
function resolveChipCollisions(chips, nodeRects) {
  const NODE_PAD = 8, CHIP_GAP = 5;
  for (let iter = 0; iter < 40; iter++) {
    let moved = false;
    for (const c of chips) {
      for (const r of nodeRects) {
        const cL = c.x - c.w/2, cR = c.x + c.w/2, cT = c.y - c.h/2, cB = c.y + c.h/2;
        const rL = r.x - NODE_PAD, rR = r.x + r.w + NODE_PAD, rT = r.y - NODE_PAD, rB = r.y + r.h + NODE_PAD;
        if (cL < rR && rL < cR && cT < rB && rT < cB) {
          const overlapX = Math.min(cR, rR) - Math.max(cL, rL);
          const overlapY = Math.min(cB, rB) - Math.max(cT, rT);
          if (overlapX < overlapY) {
            c.x += (c.x < r.x + r.w/2 ? -1 : 1) * (overlapX + 1);
          } else {
            c.y += (c.y < r.y + r.h/2 ? -1 : 1) * (overlapY + 1);
          }
          moved = true;
        }
      }
    }
    for (let i = 0; i < chips.length; i++) {
      for (let j = i+1; j < chips.length; j++) {
        const a = chips[i], b = chips[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const minDX = (a.w + b.w)/2 + CHIP_GAP, minDY = (a.h + b.h)/2 + CHIP_GAP;
        if (Math.abs(dx) < minDX && Math.abs(dy) < minDY) {
          const overlapX = minDX - Math.abs(dx), overlapY = minDY - Math.abs(dy);
          if (overlapX < overlapY) {
            const push = overlapX/2 + 0.5;
            a.x += dx < 0 ? push : -push; b.x += dx < 0 ? -push : push;
          } else {
            const push = overlapY/2 + 0.5;
            a.y += dy < 0 ? push : -push; b.y += dy < 0 ? -push : push;
          }
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

// --------- Main Canvas Drawing ---------
function renderCanvas() {
  const layoutButton = document.getElementById('autoLayoutBtn');
  if (layoutButton) layoutButton.disabled = isReadonly || demoPlaying || nodes.length < 2;
  updateMapTitle();
  positionMapLegends();
  updateCanvasSize();
  const svg = document.getElementById('mapCanvas');
  svg.innerHTML = `
    <defs>
      <marker id="arrowhead" markerWidth="12" markerHeight="7" refX="11" refY="3.5" orient="auto" markerUnits="strokeWidth">
        <polygon points="0 0, 12 3.5, 0 7" fill="#8191aa"/>
      </marker>
      <marker id="arrowheadGhost" markerWidth="12" markerHeight="7" refX="11" refY="3.5" orient="auto" markerUnits="strokeWidth">
        <polygon points="0 0, 12 3.5, 0 7" fill="#2e90fa99"/>
      </marker>
    </defs>
  `;
  // --- Draw links (and link interaction) ---
  const noteChips = [];
  for (let link of links) {
    const pts = linkEndpoints(link);
    if (!pts) continue;
    const {start, end} = pts;

    let path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d', curvedPathD(start, end));
    path.setAttribute('class', 'link'+(link.note ? ' has-note' : '')+(link === selectedLink ? ' selected' : ''));
    path.setAttribute('data-link-id', link.id);
    path.setAttribute('tabindex', '0');
    path.setAttribute('role', 'button');
    const sourceName = nodes.find(n => n.id === link.source)?.label || 'Unknown concept';
    const targetName = nodes.find(n => n.id === link.target)?.label || 'Unknown concept';
    path.setAttribute('aria-label', `${isReadonly ? 'Read' : 'Edit'} connection: ${sourceName} → ${targetName}. ${link.note || 'No explanation yet.'}`);
    path.onkeydown = e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault(); e.stopPropagation();
      if (isReadonly) { showAlertDialog(link.note || 'No explanation has been added to this connection.'); return; }
      showNoteEditor(link, note => {
        link.note = note; renderNotesSidebar(); renderCanvas(); autosave(); pushHistory();
      });
    };

    // --- Link interaction: select, note, delete (ctrl+double-click) ---
    path.onclick = e => {
      selectedLink = link; selectedNode = null;
      renderCanvas();
      e.stopPropagation();
    };
    path.ondblclick = e => {
      if (isReadonly) return;
      if (e.ctrlKey) {
        deleteLink(link.id);
      } else {
        e.stopPropagation();
        showNoteEditor(link, (note) => {
          link.note = note;
          renderNotesSidebar();
          renderCanvas();
          autosave();
          pushHistory();
        });
      }
    };
    svg.appendChild(path);

    // --- Note label: collect a chip descriptor now, place it after nodes
    // are drawn (so chips can dodge nodes, dodge each other, and render on
    // top instead of getting hidden underneath a node) ---
    if (link.note) {
      const mid = curveMidpoint(start, end);
      const edgeLen = Math.hypot(end.x - start.x, end.y - start.y);
      const cap = Math.max(10, Math.min(26, Math.floor(edgeLen * 0.45 / 5.5)));
      const preview = link.note.length > cap ? link.note.slice(0, cap).trimEnd() + '…' : link.note;
      noteChips.push({ x: mid.x, y: mid.y, w: preview.length * 5.5 + 16, h: 19, text: preview, link });
    }
  }

  // --- Ghost arrow for link-creation ---
  if (linkDrag && linkDrag.sourceNode) {
    let srcW = getNodeWidth(linkDrag.sourceNode.label);
    let start = {
      x: linkDrag.sourceNode.x + srcW/2,
      y: linkDrag.sourceNode.y + NODE_HEIGHT/2
    };
    let end = {x: linkDrag.x2, y: linkDrag.y2};
    let ghost = document.createElementNS('http://www.w3.org/2000/svg','line');
    ghost.setAttribute('x1', start.x);
    ghost.setAttribute('y1', start.y);
    ghost.setAttribute('x2', end.x);
    ghost.setAttribute('y2', end.y);
    ghost.setAttribute('class', 'link-ghost');
    ghost.setAttribute('stroke', '#2e90fa');
    ghost.setAttribute('stroke-width', '3.7');
    ghost.setAttribute('stroke-dasharray', '8 8');
    ghost.setAttribute('stroke-opacity', '0.57');
    ghost.setAttribute('marker-end', 'url(#arrowheadGhost)');
    svg.appendChild(ghost);
  }

  // --- Draw nodes, drag/move/link logic ---
  // Beta: isolated-concept highlighting - nodes with no links stand out
  // (dashed border + small badge) against the rest of the map.
  const degree = new Map();
  for (let node of nodes) degree.set(node.id, 0);
  for (let link of links) {
    degree.set(link.source, (degree.get(link.source) || 0) + 1);
    degree.set(link.target, (degree.get(link.target) || 0) + 1);
  }
  let anyIsolated = false;
  let anyAiAdded = false;
  for (let node of nodes) {
    let w = getNodeWidth(node.label);
    let g = document.createElementNS('http://www.w3.org/2000/svg','g');
    g.setAttribute('transform', `translate(${node.x},${node.y})`);
    g.setAttribute('data-node-id', node.id);
    // Keyboard route onto the graph: Tab reaches each node in document
    // order, Enter/Space opens the same Edit/Connect/Explore toolbar a
    // click does (those are real <button> elements once open, so Tab
    // continues into them normally), and Delete removes the node - same
    // actions a mouse user gets from a click and a right-click.
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `${node.label} concept node`);
    g.classList.add('node-group');
    g.onkeydown = async e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        rect.onclick(e);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !isReadonly) {
        e.preventDefault();
        if (await showConfirmDialog(`Delete "${node.label}"?`, { danger: true, okLabel: 'Delete' })) deleteNode(node.id);
      }
    };

    const isIsolated = (degree.get(node.id) || 0) === 0;
    if (isIsolated) anyIsolated = true;
    if (node.meta && node.meta.aiAdded) anyAiAdded = true;

    let rect = document.createElementNS('http://www.w3.org/2000/svg','rect');
    rect.setAttribute('width', w);
    rect.setAttribute('height', NODE_HEIGHT);
    rect.setAttribute('rx', NODE_RADIUS);
    rect.setAttribute('ry', NODE_RADIUS);
    let extraClass = '';
    if (node === selectedNode) extraClass += ' selected';
    if (linkHoverTarget === node) extraClass += ' link-hover';
    if (isIsolated) extraClass += ' isolated';
    if (summaryHighlightIds.has(node.id)) extraClass += ' summary-highlight';
    if (checkMapDim && !summaryHighlightIds.has(node.id)) extraClass += ' dimmed';
    rect.setAttribute('class', 'node'+extraClass);
    const color = nodeColorFor(node);
    rect.setAttribute('fill', color.fill);
    rect.setAttribute('stroke', color.stroke);

    // --- One mousedown handler for all node actions ---
    rect.onmousedown = e => {
      if (isReadonly) return;
      if (e.shiftKey) {
        // Shift+drag: Start link-creation
        startLinkDrag(e, node, g, w);
      } else {
        // Drag: Move node
        const svg = document.getElementById('mapCanvas');
        let svgRect = svg.getBoundingClientRect();
        let mouseX = (e.clientX - svgRect.left) / canvasScale;
        let mouseY = (e.clientY - svgRect.top) / canvasScale;
        dragInfo = {
          node,
          offsetX: mouseX - node.x,
          offsetY: mouseY - node.y
        };
        document.onmousemove = dragNodeMove;
        document.onmouseup = stopNodeDrag;
      }
    };
    // --- Ctrl+double-click to delete node
    rect.ondblclick = e => {
      if (e.ctrlKey) {
        deleteNode(node.id);
      }
      // Else: nothing (no note)
    };
    // --- Click: select + toggle the Edit/Connect/Explore toolbar. While a
    // Connect is pending (from another node's toolbar), clicking a
    // *different* node completes the link instead of opening a toolbar.
    rect.onclick = e => {
      e.stopPropagation();
      if (isReadonly) { selectedNode = node; selectedLink = null; renderCanvas(); return; }
      if (connectPending && connectPending !== node) {
        addLink(connectPending.id, node.id);
        connectPending = null;
        closeAllNodeOverlays();
        renderCanvas();
        return;
      }
      connectPending = null;
      if (nodeToolbarState && nodeToolbarState.node === node) {
        closeAllNodeOverlays();
      } else {
        selectedNode = node; selectedLink = null;
        closeAllNodeOverlays();
        nodeToolbarState = { node };
      }
      renderCanvas();
    };

    // --- Label for node ---
    let labelText = node.label;
    let textEl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    textEl.setAttribute('font-size', '1.11em');
    textEl.setAttribute('font-weight', '600');
    textEl.setAttribute('font-family', "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif");
    textEl.textContent = labelText;
    textEl.setAttribute('x', w/2);
    textEl.setAttribute('y', NODE_HEIGHT/2);
    textEl.setAttribute('class', 'node-label');
    textEl.setAttribute('fill', color.text);
    textEl.setAttribute('pointer-events', 'none');
    textEl.setAttribute('text-anchor', 'middle');
    textEl.setAttribute('dominant-baseline', 'middle');
    // Keep long names on two readable lines inside the capped node width.
    // The full accessible name and tooltip remain available when truncated.
    const availableTextWidth = w - NODE_HORIZ_PADDING * 2;
    const naturalTextWidth = measureNodeTextWidth(labelText);
    if (naturalTextWidth > availableTextWidth) {
      const words = labelText.split(/\s+/); let first = '';
      while (words.length && measureNodeTextWidth((first + ' ' + words[0]).trim()) <= availableTextWidth) first = (first + ' ' + words.shift()).trim();
      if (!first) first = words.shift() || '';
      textEl.textContent = '';
      [first, words.join(' ')].forEach((line,index) => {
        if (!line) return;
        const span = document.createElementNS('http://www.w3.org/2000/svg','tspan');
        span.setAttribute('x', w/2); span.setAttribute('y', NODE_HEIGHT/2 + (index ? 10 : -10));
        span.textContent = measureNodeTextWidth(line) > availableTextWidth
          ? truncateLabelForDisplay(line,availableTextWidth) : line;
        textEl.appendChild(span);
      });
      const titleEl = document.createElementNS('http://www.w3.org/2000/svg','title'); titleEl.textContent = node.label; g.appendChild(titleEl);
    }
    g.appendChild(rect);
    g.appendChild(textEl);

    if (isIsolated) {
      const badge = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      badge.setAttribute('class', 'isolated-badge');
      badge.setAttribute('transform', `translate(${w},0)`);
      const bCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      bCircle.setAttribute('r', '9');
      const bText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      bText.textContent = '!';
      bText.setAttribute('font-size', '11');
      bText.setAttribute('text-anchor', 'middle');
      bText.setAttribute('dominant-baseline', 'middle');
      bText.setAttribute('y', '0.5');
      badge.appendChild(bCircle);
      badge.appendChild(bText);
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = 'Not connected to anything yet';
      badge.appendChild(title);
      g.appendChild(badge);
    }

    // Quiet provenance mark, not a penalty - a small sparkle for concepts
    // added from an Explore suggestion rather than typed/dragged in by the
    // student. Bottom-right (not top-right) so it doesn't collide with the
    // isolated badge above. Clears the first time the node is renamed.
    if (node.meta && node.meta.aiAdded) {
      const badge = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      badge.setAttribute('class', 'ai-added-badge');
      badge.setAttribute('transform', `translate(${w},${NODE_HEIGHT})`);
      const bCircle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      bCircle.setAttribute('r', '12');
      const bText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      bText.textContent = '✦';
      bText.setAttribute('font-size', '16');
      bText.setAttribute('text-anchor', 'middle');
      bText.setAttribute('dominant-baseline', 'middle');
      bText.setAttribute('y', '0.5');
      badge.appendChild(bCircle);
      badge.appendChild(bText);
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent = 'Added from an Explore suggestion';
      badge.appendChild(title);
      g.appendChild(badge);
    }

    // --- If link drag, highlight drop target for valid (other) nodes ---
    if (linkDrag && linkDrag.sourceNode && linkDrag.sourceNode !== node) {
      let dropper = document.createElementNS('http://www.w3.org/2000/svg','rect');
      dropper.setAttribute('width', w);
      dropper.setAttribute('height', NODE_HEIGHT);
      dropper.setAttribute('rx', NODE_RADIUS);
      dropper.setAttribute('ry', NODE_RADIUS);
      dropper.setAttribute('x', 0);
      dropper.setAttribute('y', 0);
      dropper.setAttribute('fill', '#2e90fa11');
      dropper.setAttribute('stroke', linkHoverTarget===node ? '#2e90fa' : 'none');
      dropper.setAttribute('stroke-width', linkHoverTarget===node ? 2.5 : 0);
      dropper.setAttribute('pointer-events', 'visiblePainted');
      dropper.onmouseover = e => {
        linkHoverTarget = node;
        renderCanvas();
      };
      dropper.onmouseout = e => {
        linkHoverTarget = null;
        renderCanvas();
      };
      dropper.onmouseup = e => {
        if (linkDrag && linkDrag.sourceNode && linkDrag.sourceNode !== node) {
          addLink(linkDrag.sourceNode.id, node.id);
        }
        endLinkDrag();
      };
      g.appendChild(dropper);
    }
    svg.appendChild(g);
  }

  const isolatedLegend = document.getElementById('isolatedLegend');
  if (isolatedLegend) {
    isolatedLegend.textContent = isReadonly ? 'An isolated idea has no connections on this map.' : 'This idea isn’t connected yet — what does it relate to? Select it, then Connect.';
    isolatedLegend.style.display = anyIsolated ? 'flex' : 'none';
  }
  const aiAddedLegend = document.getElementById('aiAddedLegend');
  if (aiAddedLegend) aiAddedLegend.style.display = anyAiAdded ? 'flex' : 'none';

  // --- Note chips: nudge clear of nodes and each other, then draw on top ---
  if (noteChips.length) {
    const nodeRects = nodes.map(n => ({ x: n.x, y: n.y, w: getNodeWidth(n.label), h: NODE_HEIGHT }));
    resolveChipCollisions(noteChips, nodeRects);
    for (const chip of noteChips) {
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'link-note');
      // Previously pointer-events: none - the only documented way to edit
      // a note was double-clicking the thin link line itself. The pill is
      // the visible, readable target; it should be the clickable one too.
      g.style.cursor = 'pointer';
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', (isReadonly ? 'Read explanation: ' : 'Edit explanation: ') + chip.link.note);
      g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); g.onclick(e); } };

      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bg.setAttribute('x', chip.x - chip.w / 2);
      bg.setAttribute('y', chip.y - chip.h / 2);
      bg.setAttribute('width', chip.w);
      bg.setAttribute('height', chip.h);
      bg.setAttribute('rx', chip.h / 2);
      bg.setAttribute('class', 'link-note-bg');

      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.textContent = chip.text;
      label.setAttribute('x', chip.x);
      label.setAttribute('y', chip.y + 3.2);
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('class', 'link-note-text');

      const titleEl = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      titleEl.textContent = chip.link.note;
      g.appendChild(titleEl);
      g.appendChild(bg);
      g.appendChild(label);
      g.onclick = e => {
        e.stopPropagation();
        selectedLink = chip.link; selectedNode = null;
        if (isReadonly) { showAlertDialog(chip.link.note); return; }
        showNoteEditor(chip.link, (note) => {
          chip.link.note = note;
          renderNotesSidebar();
          renderCanvas();
          autosave();
          pushHistory();
        });
      };
      svg.appendChild(g);
    }
  }

  svg.onclick = e => {
    selectedNode = null; selectedLink = null; linkHoverTarget = null;
    closeAllNodeOverlays();
    renderCanvas();
  };

  renderGhostSuggestions(svg);
  updateNodeOverlays();
}

// --- Node Drag/Move: update only the moved node + its links, no full rebuild ---
function dragNodeMove(e) {
  if (!dragInfo) return;
  const svg = document.getElementById('mapCanvas');
  let rect = svg.getBoundingClientRect();
  let x = (e.clientX - rect.left) / canvasScale, y = (e.clientY - rect.top) / canvasScale;
  dragInfo.node.x = x - dragInfo.offsetX;
  dragInfo.node.y = y - dragInfo.offsetY;
  updateNodePosition(dragInfo.node);
}
function stopNodeDrag(e) {
  if (dragInfo) { autosave(); pushHistory(); }
  dragInfo = null;
  document.onmousemove = null;
  document.onmouseup = null;
}

// --- Cheap per-frame position update used while dragging a node ---
function updateNodePosition(node) {
  updateCanvasSize();
  const svg = document.getElementById('mapCanvas');
  const g = svg.querySelector(`[data-node-id="${node.id}"]`);
  if (g) g.setAttribute('transform', `translate(${node.x},${node.y})`);
  for (const link of links) {
    if (link.source !== node.id && link.target !== node.id) continue;
    const pathEl = svg.querySelector(`[data-link-id="${link.id}"]`);
    if (!pathEl) continue;
    const pts = linkEndpoints(link);
    if (!pts) continue;
    pathEl.setAttribute('d', curvedPathD(pts.start, pts.end));
  }
}

// --- Link Drag Creation ---
function startLinkDrag(e, sourceNode, groupEl, nodeW) {
  const svg = document.getElementById('mapCanvas');
  let svgRect = svg.getBoundingClientRect();
  let mouseX = (e.clientX - svgRect.left) / canvasScale;
  let mouseY = (e.clientY - svgRect.top) / canvasScale;
  linkDrag = {sourceNode, x2: mouseX, y2: mouseY};
  renderCanvas();
  document.onmousemove = function(ev) {
    const svgRect = svg.getBoundingClientRect();
    linkDrag.x2 = (ev.clientX - svgRect.left) / canvasScale;
    linkDrag.y2 = (ev.clientY - svgRect.top) / canvasScale;
    const ghost = svg.querySelector('.link-ghost');
    if (ghost) { ghost.setAttribute('x2', linkDrag.x2); ghost.setAttribute('y2', linkDrag.y2); }
  };
  document.onmouseup = function(ev) {
    if (linkHoverTarget && linkDrag.sourceNode !== linkHoverTarget) {
      addLink(linkDrag.sourceNode.id, linkHoverTarget.id);
    }
    endLinkDrag();
  };
}
function endLinkDrag() {
  linkDrag = null;
  linkHoverTarget = null;
  document.onmousemove = null;
  document.onmouseup = null;
  renderCanvas();
}

// relType: '' (not specified - an ordinary Connect/drag doesn't ask what
// kind of relationship this is), 'prerequisite', 'related', 'example', or
// 'representation'. Explore's accept handlers below pass this explicitly,
// since that's the one place Span already knows which question the
// student asked (builds-on/leads-to vs. related) - see checkMyMap(),
// which only treats a connection as an implied prerequisite claim when
// this says so, instead of assuming every arrow means "prerequisite."
async function addLink(srcId, tgtId, relType = '') {
  if (isReadonly) return;
  if (srcId === tgtId || links.some(l => l.source === srcId && l.target === tgtId)) return;
  if (!relType) {
    const seen = new Set(), stack = [tgtId];
    while (stack.length) { const id = stack.pop(); if (seen.has(id)) continue; seen.add(id); for (const l of links) if (l.source === id) stack.push(l.target); }
    if (seen.has(srcId) && !await showConfirmDialog('These ideas already connect in the other direction or through a path. Do they support each other? Add an explanation if you keep this arrow.', {okLabel:'Keep connection'})) return;
    if (isReadonly || !nodes.some(n=>n.id===srcId) || !nodes.some(n=>n.id===tgtId) || links.some(l=>l.source===srcId&&l.target===tgtId)) return;
  }
  const created = {id: linkIdCounter++, source: srcId, target: tgtId, note: '', relType};
  links.push(created);
  renderNotesSidebar();
  renderCanvas();
  autosave();
  pushHistory();
  if (!relType) await showNoteEditor(created, note => {
    if (!links.includes(created) || isReadonly) return;
    created.note = note; renderCanvas(); autosave(); pushHistory();
  });
}
function deleteNode(nodeId) {
  if (isReadonly) return;
  nodes = nodes.filter(n => n.id !== nodeId);
  links = links.filter(l => l.source !== nodeId && l.target !== nodeId);
  selectedNode = null;
  renderNotesSidebar();
  renderCanvas();
  autosave();
  pushHistory();
}
function deleteLink(linkId) {
  if (isReadonly) return;
  links = links.filter(l => l.id !== linkId);
  selectedLink = null;
  renderNotesSidebar();
  renderCanvas();
  autosave();
  pushHistory();
}
async function showNoteEditor(link, cb) {
  const source = nodes.find(n => n.id === link.source)?.label || 'Concept';
  const target = nodes.find(n => n.id === link.target)?.label || 'Concept';
  let note = await showPromptDialog(`Explain ${source} → ${target}. These ideas connect because…`, link.note || '', {multiline:true});
  if (note !== null) cb(note);
}
function renderNotesSidebar() {
  const el = document.getElementById('notesSidebar');
  if (el) { el.replaceChildren(); el.hidden = true; }
}

// ============================================================
// Node-level scaffolding: click a node for Edit/Connect/Explore, then pick
// one of three questions to get suggestions rendered as ghost nodes right
// on the canvas (not a side panel/chat box). Each suggestion is a full
// relationship - source concept + relationship type + target concept +
// reason - never a bare "add this concept," since the product is about
// edges, not just nodes. Never auto-adds anything: every ghost needs an
// explicit "+ Add" click, and dismissing one is just as easy.
// ============================================================

function dismissSelectionControls() {
  nodeToolbarState = null; exploreMenuState = null; connectPending = null; selectedLink = null;
  for (const id of ['nodeToolbar','linkToolbar','exploreMenu']) {
    const el = document.getElementById(id); if (el) el.style.display = 'none';
  }
}
function closeAllNodeOverlays() {
  dismissSelectionControls();
}

// Suggestions lay out in the direction their relationship actually points -
// prerequisites above the anchor, successors below, sideways/related ones
// off to the side - so position alone previews what kind of edge "+ Add"
// will draw, before the student reads a word of the reason.
function layoutGhostPosition(anchor, index, total, question) {
  const anchorW = getNodeWidth(anchor.label);
  const spread = 250;
  // Deliberately NOT centered on `total`: each ghost's position is cached
  // the first time it renders (see renderGhostSuggestions), so "Show 3
  // more" appending to ghostState.suggestions changes `total` for the
  // *new* ones only - centering on total would put them on a different
  // grid than the already-placed ghosts and collide with them. Starting
  // from a fixed offset and extending by index keeps every batch on one
  // shared grid, growing outward instead of recentering.
  const startX = anchor.x + anchorW / 2 - 100;
  let pos;
  if (question === 'builds_on') pos = { x: startX + index * spread, y: anchor.y - 150 };
  else if (question === 'leads_to') pos = { x: startX + index * spread, y: anchor.y + NODE_HEIGHT + 110 };
  else pos = { x: anchor.x + anchorW + 130, y: anchor.y - 70 + index * 95 };
  // The canvas's own coordinate space starts at (0,0) with no negative
  // headroom (no viewBox) - an anchor near the top/left edge of the map
  // would otherwise push "builds on" ghosts to a negative y that's not
  // just off-screen but genuinely unreachable by scrolling.
  return { x: Math.max(10, pos.x), y: Math.max(10, pos.y) };
}

async function requestSuggestions(node, question, exclude) {
  // Directional results come from the same authored graph as the teacher
  // analysis. They work without an AI service and cannot drift during rollout.
  if (question === 'builds_on' || question === 'leads_to') {
    const canonical = label => prerequisiteData.aliases[label] || label;
    const used = new Set([...nodes.map(n => n.label), ...exclude].map(canonical));
    const anchorSide = question === 'builds_on' ? 'target' : 'source';
    const otherSide = question === 'builds_on' ? 'source' : 'target';
    const seen = new Set();
    return prerequisiteData.edges.filter(edge => {
      const anchor = edge[anchorSide], other = edge[otherSide];
      if (anchor.label !== canonical(node.label) || used.has(other.label) || seen.has(other.label)) return false;
      // Canonical concepts recur across grades; reviewed edges can cross units.
      seen.add(other.label); return true;
    }).slice(0,3).map(edge => ({
      label: edge[otherSide].label,
      meta: {grade:edge[otherSide].grade, unit:edge[otherSide].unit},
      source: question === 'builds_on' ? edge.source.label : node.label,
      target: question === 'builds_on' ? node.label : edge.target.label,
      relationship: question === 'builds_on' ? 'prerequisite' : 'builds toward', reason:edge.reason,
    }));
  }
  const used = new Set([...nodes.map(n => n.label), ...exclude]);
  const reviewed = relatedData.pairs.flatMap(pair => {
    const other = pair.a === node.label ? pair.b : pair.b === node.label ? pair.a : null;
    if (!other || used.has(other)) return [];
    const concept = window.SpanConceptBank?.resolve(other);
    const alignment = concept?.alignments.find(a => a.grade === node.meta?.grade) || concept?.alignments[0];
    return [{label:other,meta:{...(alignment || {}),...(concept ? {conceptId:concept.id} : {})},
      source:node.label,target:other,relationship:'related',basis:'reviewed',reason:pair.reason}];
  }).slice(0,3);
  if (reviewed.length) return reviewed;
  const backendUrl = window.AI_BACKEND_URL || 'http://localhost:5000';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let data;
  try {
  const res = await fetch(`${backendUrl}/recommend`, {
    signal: controller.signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nodes: nodes.map(n => ({ id: n.id, label: n.label, meta: n.meta })),
      selected_node: { id: node.id, label: node.label, meta: node.meta },
      question,
      exclude: [...exclude],
    }),
  });
  if (!res.ok) throw new Error('bad response');
  data = await res.json();
  } finally { clearTimeout(timeout); }
  return (data.suggestions || []).map(s => {
    const c=window.SpanConceptBank?.resolve(s.label,s.meta || {});
    return c ? {...s,label:c.label,meta:{...s.meta,conceptId:c.id},reason:typeof s.reason==='string'?s.reason.replaceAll(s.label,c.label):s.reason,source:window.SpanConceptBank.resolve(s.source || '')?.label || s.source,target:window.SpanConceptBank.resolve(s.target || '')?.label || s.target} : s;
  }).filter((s,i,all)=>!nodes.some(n=>n.label===s.label)&&all.findIndex(a=>a.label===s.label)===i);
}

async function openExploreQuestion(node, question) {
  const requestState = ghostState = { node, question, suggestions: [], shownLabels: new Set(), loading: true, error: false };
  renderCanvas();
  let suggestions = [];
  try {
    suggestions = await requestSuggestions(node, question, ghostState.shownLabels);
  } catch (e) {
    if (ghostState === requestState) {
      ghostState.loading = false; ghostState.error = true;
      renderCanvas();
    }
    return;
  }
  if (ghostState !== requestState) return; // stale response
  suggestions.forEach(s => ghostState.shownLabels.add(s.label));
  ghostState.suggestions = suggestions;
  ghostState.loading = false;
  renderCanvas();
  fitMap();
}

async function showMoreSuggestions() {
  if (!ghostState || ghostState.loading) return;
  const requestState = ghostState;
  const { node, question, shownLabels } = requestState;
  ghostState.loading = true;
  renderCanvas();
  let suggestions = [];
  try {
    suggestions = await requestSuggestions(node, question, shownLabels);
  } catch (e) {
    if (ghostState === requestState) { ghostState.loading = false; renderCanvas(); }
    return;
  }
  if (!ghostState || ghostState.node !== node || ghostState.question !== question) return;
  if (ghostState !== requestState) return;
  suggestions = suggestions.filter(s => !shownLabels.has(s.label));
  suggestions.forEach(s => shownLabels.add(s.label));
  ghostState.suggestions.push(...suggestions);
  ghostState.exhausted = suggestions.length === 0;
  ghostState.loading = false;
  renderCanvas();
  fitMap();
}

// Direction follows the suggestion's own source/target labels (one of
// which is always the anchor, the other the new concept) rather than
// assuming "anchor -> new" - a builds_on ghost draws new -> anchor.
function addGhostSuggestion(suggestion, pos) {
  if (!ghostState) return;
  const anchor = ghostState.node;
  // aiAdded: quietly retained provenance, not a visual penalty - just a
  // small badge (see renderCanvas) that clears the first time the student
  // renames the node, since that's a clear "I've made this mine" signal.
  addNode(suggestion.label, pos.x, pos.y, { ...suggestion.meta, aiAdded: true });
  const newNode = nodes[nodes.length - 1];
  const sourceId = suggestion.source === anchor.label ? anchor.id : newNode.id;
  const targetId = suggestion.target === anchor.label ? anchor.id : newNode.id;
  // builds_on/leads_to are both a direct-prerequisite claim (just asked
  // from either end of the arrow); related is explicitly "useful but not
  // necessarily prerequisite-based" per EXPLORE_QUESTIONS above - so only
  // the first two should ever read as "this is a prerequisite" to checkMyMap.
  const relType = ghostState.question === 'related' ? 'related' : 'prerequisite';
  addLink(sourceId, targetId, relType);
  if (ghostState) ghostState.suggestions = ghostState.suggestions.filter(s => s.label !== suggestion.label);
  renderNotesSidebar();
  renderCanvas();
}

function dismissGhostSuggestion(label) {
  if (!ghostState) return;
  ghostState.suggestions = ghostState.suggestions.filter(s => s.label !== label);
  renderCanvas();
}

function showGhostReason(s, anchorRect) {
  const pop = document.getElementById('ghostReasonPopover');
  if (!pop) return;
  pop.style.display = 'block';
  pop.style.left = (anchorRect.right + 12) + 'px';
  pop.style.top = anchorRect.top + 'px';
  pop.innerHTML = '<div class="reason-rel"></div><p></p><button id="closeReasonBtn" title="Close">&times;</button>';
  pop.querySelector('.reason-rel').textContent = `${s.source} → ${s.target} (${s.relationship})`;
  pop.querySelector('p').textContent = s.reason;
  pop.querySelector('#closeReasonBtn').onclick = e => { e.stopPropagation(); pop.style.display = 'none'; };
  clampFloatingPanel(pop);
}

function clampFloatingPanel(panel) {
  const bounds = document.getElementById('canvasArea')?.getBoundingClientRect();
  const left = Math.max(8, bounds?.left + 8 || 8), right = Math.min(innerWidth-8, bounds?.right-8 || innerWidth-8);
  const top = Math.max(8,bounds?.top+8 || 8), bottom = Math.min(innerHeight-8,bounds?.bottom-8 || innerHeight-8);
  panel.style.maxWidth = Math.max(100, right-left) + 'px';
  panel.style.maxHeight = Math.max(80,bottom-top)+'px';
  panel.style.overflow = 'auto';
  panel.style.boxSizing = 'border-box';
  const rect = panel.getBoundingClientRect();
  const dx = rect.left < left ? left - rect.left : rect.right > right ? right - rect.right : 0;
  const dy = rect.top < top ? top - rect.top : rect.bottom > bottom ? bottom - rect.bottom : 0;
  panel.style.left = (parseFloat(panel.style.left) || 0) + dx + 'px';
  panel.style.top = (parseFloat(panel.style.top) || 0) + dy + 'px';
}

// Ghost suggestion nodes are real SVG elements appended after the real map
// (so they pan/scroll/scale with everything else) - dashed border, lower
// opacity, a small sparkle + "Suggested" tag distinguish them from real
// nodes at a glance. Their +Add/Why?/x actions live in an HTML overlay
// (updateNodeOverlays) positioned off each ghost's rendered bounding box,
// same technique as the node toolbar/explore menu below.
function renderGhostSuggestions(svg) {
  if (!ghostState || !nodes.includes(ghostState.node) || !ghostState.suggestions.length) return;
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `<marker id="ghostArrow" markerWidth="9" markerHeight="7" refX="8" refY="3.5" orient="auto"><polygon points="0 0, 9 3.5, 0 7" fill="#c98a12"/></marker>`;
  svg.appendChild(defs);

  const anchor = ghostState.node;
  const anchorW = getNodeWidth(anchor.label);
  const ax = anchor.x + anchorW / 2, ay = anchor.y + NODE_HEIGHT / 2;
  const total = ghostState.suggestions.length;

  ghostState.suggestions.forEach((s, i) => {
    // Computed once per suggestion and cached, not recomputed every render -
    // recomputing from the *current* index/total meant adding or dismissing
    // one ghost changed the total, which reshuffled every remaining ghost
    // to new positions (the "collapse in" toward the center effect).
    if (!s._pos) {
      const occupied = ghostState.suggestions.filter(o => o !== s && o._pos).map(o => ({...o._pos,w:getNodeWidth(o.label),h:NODE_HEIGHT+40}));
      s._pos = findOpenNodePosition(s.label, layoutGhostPosition(anchor,i,total,ghostState.question), occupied, false);
    }
    const pos = s._pos;
    const w = Math.max(240, getNodeWidth(s.label));

    const fromGhost = s.source === s.label; // ghost is the edge's source -> arrow points at anchor
    const gx = pos.x + w / 2, gy = pos.y + NODE_HEIGHT / 2;
    const [x1, y1, x2, y2] = fromGhost ? [gx, gy, ax, ay] : [ax, ay, gx, gy];
    const edge = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    edge.setAttribute('d', `M${x1},${y1} L${x2},${y2}`);
    edge.setAttribute('stroke', '#c98a12');
    edge.setAttribute('stroke-width', '2');
    edge.setAttribute('stroke-dasharray', '5 4');
    edge.setAttribute('fill', 'none');
    if (ghostState.question !== 'related') edge.setAttribute('marker-end', 'url(#ghostArrow)');
    svg.appendChild(edge);

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `translate(${pos.x},${pos.y})`);
    g.setAttribute('class', 'ghost-node');
    g.setAttribute('data-ghost-label', s.label);

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('width', w);
    rect.setAttribute('height', NODE_HEIGHT);
    rect.setAttribute('rx', NODE_RADIUS);
    rect.setAttribute('class', 'ghost-node-rect');
    g.appendChild(rect);

    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.textContent = s.label;
    const textWidth = measureTextWidthAtSize(s.label, 14);
    if (textWidth > w - 24) { text.setAttribute('textLength', w - 24); text.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = s.label; g.appendChild(title);
    text.setAttribute('x', w / 2);
    text.setAttribute('y', NODE_HEIGHT / 2 - 7);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('class', 'ghost-node-text');
    g.appendChild(text);

    const tag = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    tag.textContent = 'Suggested · ' + s.relationship;
    tag.setAttribute('x', w / 2);
    tag.setAttribute('y', NODE_HEIGHT / 2 + 12);
    tag.setAttribute('text-anchor', 'middle');
    tag.setAttribute('dominant-baseline', 'middle');
    tag.setAttribute('class', 'ghost-node-tag');
    g.appendChild(tag);

    svg.appendChild(g);
  });

  // updateCanvasSize() sized the SVG to fit real nodes only, before ghosts
  // existed - grow it if any ghost (plus room for its action bar below)
  // would otherwise land past the current edge and get clipped, since this
  // SVG has no viewBox to pan within.
  const PAD = 240;
  let neededW = Number(svg.getAttribute('width')) || 0;
  let neededH = Number(svg.getAttribute('height')) || 0;
  ghostState.suggestions.forEach(s => {
    neededW = Math.max(neededW, s._pos.x + getNodeWidth(s.label) + PAD);
    neededH = Math.max(neededH, s._pos.y + NODE_HEIGHT + PAD);
  });
  svg.setAttribute('width', neededW);
  svg.setAttribute('height', neededH);
}

// One place that positions every floating HTML overlay (toolbar, explore
// menu, ghost action bars, "show more" bar) off the *rendered* SVG
// elements' bounding boxes, called at the end of every renderCanvas() so
// they track nodes through drags/drops and survive re-renders.
function updateNodeOverlays() {
  const toolbar = document.getElementById('nodeToolbar');
  const exploreMenu = document.getElementById('exploreMenu');
  const ghostLayer = document.getElementById('ghostActionsLayer');
  const moreBar = document.getElementById('ghostMoreBar');
  const reasonPopover = document.getElementById('ghostReasonPopover');
  if (!toolbar || !exploreMenu || !ghostLayer || !moreBar) return; // not on this page

  reasonPopover.style.display = 'none';

  if (nodeToolbarState && nodes.includes(nodeToolbarState.node) && !isReadonly) {
    const node = nodeToolbarState.node;
    const g = document.querySelector(`#mapCanvas g[data-node-id="${node.id}"]`);
    if (g) {
      const rect = g.getBoundingClientRect();
      toolbar.style.display = 'flex';
      toolbar.style.left = (rect.left + rect.width / 2) + 'px';
      toolbar.style.top = rect.top + 'px';
      clampFloatingPanel(toolbar);
      if (connectPending === node) {
        toolbar.innerHTML = `<span class="toolbar-hint">Click another node to connect…</span><button data-act="cancel-connect">Cancel</button>`;
      } else {
        toolbar.innerHTML = `<button data-act="edit">Edit name</button><span class="sep">&middot;</span><button data-act="connect">Connect</button>` +
          (aiToolsDisabled ? '' : `<span class="sep">&middot;</span><button data-act="explore">Find related ideas</button>`) +
          `<span class="sep">&middot;</span><button data-act="delete" class="toolbar-danger" title="Delete this concept">Delete</button>`;
      }
      clampFloatingPanel(toolbar);
      toolbar.onclick = async e => {
        e.stopPropagation();
        const act = e.target.getAttribute('data-act');
        if (act === 'edit') {
          const val = await showPromptDialog('Rename concept:', node.label);
          if (val && val.trim() && val.trim() !== node.label) {
            node.label = val.trim();
            if (node.meta) { delete node.meta.conceptId; delete node.meta.alignmentSkill; }
            if (node.meta && node.meta.aiAdded) delete node.meta.aiAdded;
            renderNotesSidebar();
            renderCanvas();
            autosave();
            pushHistory();
          }
        } else if (act === 'connect') {
          connectPending = node;
          renderCanvas();
        } else if (act === 'cancel-connect') {
          connectPending = null;
          renderCanvas();
        } else if (act === 'explore') {
          exploreMenuState = { node };
          ghostState = null;
          renderCanvas();
        } else if (act === 'delete') {
          if (await showConfirmDialog(`Delete "${node.label}"?`, { danger: true, okLabel: 'Delete' })) {
            nodeToolbarState = null;
            deleteNode(node.id);
          }
        }
      };
    } else {
      toolbar.style.display = 'none';
    }
  } else {
    toolbar.style.display = 'none';
  }

  const linkToolbar = document.getElementById('linkToolbar');
  if (linkToolbar) {
    if (selectedLink && links.includes(selectedLink) && !isReadonly) {
      const link = selectedLink;
      const path = document.querySelector(`#mapCanvas path[data-link-id="${link.id}"]`);
      const svg = document.getElementById('mapCanvas');
      if (path && svg && path.getTotalLength) {
        const svgPt = path.getPointAtLength(path.getTotalLength() / 2);
        const pt = svg.createSVGPoint();
        pt.x = svgPt.x; pt.y = svgPt.y;
        const screenPt = pt.matrixTransform(svg.getScreenCTM());
        linkToolbar.style.display = 'flex';
        linkToolbar.style.left = screenPt.x + 'px';
        linkToolbar.style.top = screenPt.y + 'px';
        linkToolbar.innerHTML = `<button data-act="note">${link.note ? 'Edit explanation' : 'Add explanation'}</button><span class="sep">&middot;</span><button data-act="delete" class="toolbar-danger" title="Delete this connection">Delete connection</button>`;
        clampFloatingPanel(linkToolbar);
        linkToolbar.onclick = async e => {
          e.stopPropagation();
          const act = e.target.getAttribute('data-act');
          if (act === 'note') {
            showNoteEditor(link, (note) => {
              link.note = note;
              renderNotesSidebar();
              renderCanvas();
              autosave();
              pushHistory();
            });
          } else if (act === 'delete') {
            if (await showConfirmDialog('Delete this connection?', { danger: true, okLabel: 'Delete' })) deleteLink(link.id);
          }
        };
      } else {
        linkToolbar.style.display = 'none';
      }
    } else {
      linkToolbar.style.display = 'none';
    }
  }

  if (exploreMenuState && nodes.includes(exploreMenuState.node)) {
    const node = exploreMenuState.node;
    const g = document.querySelector(`#mapCanvas g[data-node-id="${node.id}"]`);
    if (g) {
      const rect = g.getBoundingClientRect();
      exploreMenu.style.display = 'block';
      exploreMenu.style.left = (rect.left + rect.width / 2) + 'px';
      exploreMenu.style.top = (rect.bottom + 10) + 'px';
      exploreMenu.innerHTML = `
        <div class="explore-menu-title">Explore this concept</div>
        ${EXPLORE_QUESTIONS.map(q => `<button data-q="${q.key}"><div class="eq-title">${q.title}</div><div class="eq-hint">${q.hint}</div></button>`).join('')}
      `;
      clampFloatingPanel(exploreMenu);
      exploreMenu.onclick = e => {
        e.stopPropagation();
        const btn = e.target.closest('button');
        if (!btn) return;
        const q = btn.getAttribute('data-q');
        exploreMenuState = null;
        openExploreQuestion(node, q);
      };
    } else {
      exploreMenu.style.display = 'none';
    }
  } else {
    exploreMenu.style.display = 'none';
  }

  ghostLayer.innerHTML = '';
  if (ghostState && nodes.includes(ghostState.node)) {
    const anchorG = document.querySelector(`#mapCanvas g[data-node-id="${ghostState.node.id}"]`);
    ghostState.suggestions.forEach(s => {
      const g = document.querySelector(`#mapCanvas g[data-ghost-label="${CSS.escape(s.label)}"]`);
      if (!g) return;
      const rect = g.getBoundingClientRect();
      const bar = document.createElement('div');
      bar.className = 'ghost-actions';
      bar.style.left = (rect.left + rect.width / 2) + 'px';
      bar.style.top = (rect.bottom + 4) + 'px';
      bar.innerHTML = `<button data-act="add">+ Add</button><button data-act="why">Why?</button><button data-act="dismiss" title="Dismiss">&times;</button>`;
      bar.onclick = e => {
        e.stopPropagation();
        const act = e.target.getAttribute('data-act');
        if (act === 'add') addGhostSuggestion(s, s._pos);
        else if (act === 'dismiss') dismissGhostSuggestion(s.label);
        else if (act === 'why') showGhostReason(s, rect);
      };
      ghostLayer.appendChild(bar);
      clampFloatingPanel(bar);
    });

    if (anchorG) {
      const arect = anchorG.getBoundingClientRect();
      // To the left of the anchor, vertically centered - stays clear of
      // ghost action bars regardless of whether this question's ghosts
      // land above, below, or to the right (related's own side).
      const canvasBounds=document.getElementById('canvasArea').getBoundingClientRect();
      moreBar.style.left = (canvasBounds.right - 16) + 'px';
      moreBar.style.top = (canvasBounds.bottom - 16) + 'px';
      if (ghostState.loading) {
        moreBar.style.display = 'block';
        moreBar.innerHTML = '<span class="loading-label">Thinking…</span><button id="cancelExploreBtn">Cancel</button>';
        document.getElementById('cancelExploreBtn').onclick = e => { e.stopPropagation(); ghostState = null; renderCanvas(); };
      } else if (ghostState.error) {
        moreBar.style.display = 'block';
        moreBar.innerHTML = `<span class="loading-label">Suggestions unavailable. Try again.</span><button id="closeExploreBtn" title="Close">&times;</button>`;
        document.getElementById('closeExploreBtn').onclick = e => { e.stopPropagation(); ghostState = null; renderCanvas(); };
      } else {
        moreBar.style.display = 'block';
        moreBar.innerHTML = ghostState.suggestions.length && !ghostState.exhausted
          ? `<button id="showMoreBtn">Show up to 3 more</button><button id="closeExploreBtn" title="Close">&times;</button>`
          : `<span class="loading-label">No further verified connections for this question.</span><button id="closeExploreBtn" title="Close">&times;</button>`;
        const moreBtn = document.getElementById('showMoreBtn');
        if (moreBtn) moreBtn.onclick = e => { e.stopPropagation(); showMoreSuggestions(); };
        document.getElementById('closeExploreBtn').onclick = e => { e.stopPropagation(); ghostState = null; renderCanvas(); };
      }
      clampFloatingPanel(moreBar);
    } else {
      moreBar.style.display = 'none';
    }
  } else {
    moreBar.style.display = 'none';
  }
}

document.addEventListener('click', e => {
  if (e.target.closest('#nodeToolbar, #exploreMenu, #ghostActionsLayer, #ghostMoreBar, #ghostReasonPopover, .node, .ghost-node')) return;
  if (nodeToolbarState || exploreMenuState || selectedLink || connectPending) {
    closeAllNodeOverlays();
    renderCanvas();
  }
});

// ========== END ==========

const EDITOR_PANELS = ['aiSummaryPanel','checkMapPanel','myMapsPanel','timelinePanel'];
function openEditorPanel(id, anchor) {
  dismissSelectionControls();
  for (const other of EDITOR_PANELS) if (other !== id) document.getElementById(other)?.style.setProperty('display','none');
  const panel = document.getElementById(id);
  if (!panel) return;
  if (id === 'aiSummaryPanel' || id === 'checkMapPanel') {
    const r = document.getElementById('helpMenuBtn').getBoundingClientRect();
    panel.style.position = 'fixed';
    panel.style.left = Math.max(8, Math.min(r.left, innerWidth - 390)) + 'px';
    panel.style.top = (r.bottom + 8) + 'px';
  }
  panel.style.display = id === 'timelinePanel' && panel.classList.contains('timeline-expanded') ? 'flex' : 'block';
}
function setupEditorPanels() {
  for (const id of EDITOR_PANELS) {
    const panel = document.getElementById(id);
    if (!panel) continue;
    new MutationObserver(() => {
      if (getComputedStyle(panel).display === 'none') { panel.dispatchEvent(new Event('span:close')); return; }
      for (const other of EDITOR_PANELS) if (other !== id) {
        const el = document.getElementById(other);
        if (el && getComputedStyle(el).display !== 'none') { el.style.display = 'none'; el.dispatchEvent(new Event('span:close')); }
      }
    }).observe(panel, { attributes: true, attributeFilter:['style'] });
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    for (const id of EDITOR_PANELS) {
      const el = document.getElementById(id);
      if (el) { el.style.display = 'none'; el.classList.remove('timeline-expanded'); el.dispatchEvent(new Event('span:close')); }
    }
    document.getElementById('helpDropdownMenu')?.classList.remove('open');
    closeAllNodeOverlays(); ghostState=null; summaryHighlightIds = new Set(); checkMapDim = false; renderCanvas();
  });
}
function updateMapTitle() {
  const title = cloudMapTitle || (isSampleMode ? 'Sample map' : shareDraftKey || isReadonly ? 'Shared map' : 'Untitled map');
  const el = document.getElementById('openMapTitle');
  if (el) { el.textContent = title; el.title = title; }
}

function positionMapLegends() {
  const area = document.getElementById('canvasArea');
  if (!area) return;
  const mobile = innerWidth <= 500;
  const notices = document.getElementById('mapNotices');
  const hints = document.getElementById('mapHints');
  if (hints) hints.hidden = !mobile;
  const hintBody = document.getElementById('mapHintsBody');
  for (const id of ['isolatedLegend','aiAddedLegend','arrowLegend']) {
    const el = document.getElementById(id);
    if (!el) continue;
    const parent = mobile && notices ? (hintBody || notices) : area;
    if (el.parentElement !== parent) parent.appendChild(el);
    if (mobile) {
      Object.assign(el.style, {position:'static', left:'auto', right:'auto', top:'auto', bottom:'auto', maxWidth:'100%'});
    }
  }
  if (mobile) return;
  const rect = area.getBoundingClientRect();
  for (const id of ['isolatedLegend','aiAddedLegend','arrowLegend']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.style.position = 'fixed';
    el.style.maxWidth = Math.max(100, rect.width - 48) + 'px';
    if (id === 'aiAddedLegend') { el.style.right = Math.max(14, innerWidth-rect.right+14)+'px'; el.style.left='auto'; }
    else { el.style.left=(rect.left+14)+'px'; el.style.right='auto'; }
    if (id === 'arrowLegend') el.style.top=(rect.top+12)+'px';
    else el.style.bottom=Math.max(14,innerHeight-rect.bottom+14)+(id === 'aiAddedLegend' ? 60 : 0)+'px';
  }
}

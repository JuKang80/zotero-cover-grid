/**
 * Toolbar injection: Segmented View Switcher [ ≡ | ⊞ ] & Card Zoom Slider
 */

import {
  extractNativeSelectedIds,
  extractGridSelectedIds,
  syncListToGrid,
  syncGridToList
} from './toolbar/view-state-sync';
import { closeActiveContextMenu } from './context-menu';

export {
  extractNativeSelectedIds,
  extractGridSelectedIds,
  syncListToGrid,
  syncGridToList
} from './toolbar/view-state-sync';

export interface ToolbarController {
  setView(mode: 'list' | 'grid'): void;
  getView(): 'list' | 'grid';
  setZoom(widthPx: number): void;
  showStatusMessage?(msg: string, durationMs?: number): void;
  destroy(): void;
}

export function injectToolbarControls(win: any): ToolbarController | null {
  const doc = win.document;
  if (!doc) return null;

  // Search box or items toolbar container
  const searchBox =
    doc.getElementById('zotero-tb-search') ||
    doc.getElementById('zotero-search-box') ||
    doc.querySelector('quick-search-textbox') ||
    doc.querySelector('.zotero-toolbar-search') ||
    doc.getElementById('zotero-items-toolbar') ||
    doc.getElementById('zotero-items-pane');
  if (!searchBox) return null;

  // Remove any legacy open-tab button if left over from older versions
  doc.getElementById('zotero-cover-grid-btn-open-tab')?.remove();

  // Check if toolbar group already injected
  if (doc.getElementById('zotero-cover-grid-toolbar-group')) {
    return null;
  }

  const HTML_NS = 'http://www.w3.org/1999/xhtml';

  const toolbarGroup = doc.createElementNS(HTML_NS, 'div');
  toolbarGroup.id = 'zotero-cover-grid-toolbar-group';
  toolbarGroup.className = 'cover-grid-toolbar-group';

  // 1. Segmented Switcher [ ≡ | ⊞ ]
  const switcher = doc.createElementNS(HTML_NS, 'div');
  switcher.id = 'zotero-cover-grid-view-switcher';
  switcher.className = 'view-segmented-toggle';
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', 'View Switcher');

  const btnList = doc.createElementNS(HTML_NS, 'button');
  btnList.className = 'view-toggle-btn active';
  btnList.id = 'zotero-cover-grid-btn-list';
  btnList.textContent = '≡';
  btnList.title = 'Switch to List View';
  btnList.setAttribute('aria-pressed', 'true');

  const btnGrid = doc.createElementNS(HTML_NS, 'button');
  btnGrid.className = 'view-toggle-btn';
  btnGrid.id = 'zotero-cover-grid-btn-grid';
  btnGrid.textContent = '⊞';
  btnGrid.title = 'Switch to Cover Grid View';
  btnGrid.setAttribute('aria-pressed', 'false');

  switcher.appendChild(btnList);
  switcher.appendChild(btnGrid);
  toolbarGroup.appendChild(switcher);

  // 3. Zoom Slider Container
  const zoomContainer = doc.createElementNS(HTML_NS, 'div');
  zoomContainer.id = 'zotero-cover-grid-zoom-container';
  zoomContainer.className = 'zoom-slider-container';
  zoomContainer.style.setProperty('display', 'none', 'important'); // Only visible in grid mode
  zoomContainer.hidden = true;
  zoomContainer.setAttribute('hidden', 'true');

  const zoomLabel = doc.createElementNS(HTML_NS, 'span');
  zoomLabel.className = 'zoom-slider-label';
  zoomLabel.textContent = 'Size';

  // Read initial card width from preferences if present
  let initialCardWidth = 180;
  try {
    const z = win.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
    if (z?.Prefs?.get) {
      const prefVal = z.Prefs.get('extensions.zotero.covergrid.cardWidth', true);
      const numericPref = Number(prefVal);
      if (Number.isFinite(numericPref) && numericPref > 0) {
        initialCardWidth = Math.min(340, Math.max(140, numericPref));
      }
    }
  } catch {
    // Ignore and use default 180
  }

  const zoomSlider = doc.createElementNS(HTML_NS, 'input') as HTMLInputElement;
  zoomSlider.id = 'zotero-cover-grid-zoom-slider';
  zoomSlider.type = 'range';
  zoomSlider.min = '140';
  zoomSlider.max = '340';
  zoomSlider.value = String(initialCardWidth);
  zoomSlider.title = 'Card Zoom (140px - 340px)';

  zoomContainer.appendChild(zoomLabel);
  zoomContainer.appendChild(zoomSlider);
  toolbarGroup.appendChild(zoomContainer);

  // Simple Subtle Status Indicator (No flashy animations, positioned out-of-flow so toolbar width never shifts)
  const statusMessageEl = doc.createElementNS(HTML_NS, 'span');
  statusMessageEl.id = 'zotero-cover-grid-status-msg';
  statusMessageEl.className = 'cover-grid-status-msg';
  statusMessageEl.style.display = 'none';
  statusMessageEl.style.position = 'absolute';
  statusMessageEl.style.left = 'calc(100% + 8px)';
  statusMessageEl.style.whiteSpace = 'nowrap';
  statusMessageEl.style.pointerEvents = 'none';
  statusMessageEl.style.fontSize = '12px';
  statusMessageEl.style.color = 'var(--text-secondary, #6b7280)';
  statusMessageEl.style.userSelect = 'none';
  toolbarGroup.appendChild(statusMessageEl);

  let statusMsgTimer: any = null;
  const showStatusMessage = (msg: string, durationMs = 1500) => {
    if (statusMsgTimer) {
      clearTimeout(statusMsgTimer);
      statusMsgTimer = null;
    }
    statusMessageEl.textContent = msg;
    statusMessageEl.style.display = 'inline-block';
    statusMsgTimer = setTimeout(() => {
      statusMessageEl.style.display = 'none';
      statusMessageEl.textContent = '';
      statusMsgTimer = null;
    }, durationMs);
  };

  // Insert after searchBox or inside toolbar
  if (searchBox.id === 'zotero-items-toolbar') {
    searchBox.appendChild(toolbarGroup);
  } else if (searchBox.parentNode) {
    searchBox.parentNode.insertBefore(toolbarGroup, searchBox.nextSibling);
  } else {
    searchBox.appendChild(toolbarGroup);
  }

  let currentView: 'list' | 'grid' = 'list';
  let viewInitialized = false;

  const setView = (mode: 'list' | 'grid') => {
    const wasAlreadyInMode = viewInitialized && mode === currentView;
    if (wasAlreadyInMode && mode === 'list') return;
    viewInitialized = true;
    currentView = mode;
    const itemsTree = doc.getElementById('zotero-items-tree');
    let coverGrid = doc.getElementById('zotero-cover-grid');

    if (mode === 'grid') {
      // Capture selection from native list view only when switching from list; preserve grid selection if already in grid
      const listSelectedIds = wasAlreadyInMode
        ? extractGridSelectedIds(win)
        : extractNativeSelectedIds(win);

      btnList.classList.remove('active');
      btnList.setAttribute('aria-pressed', 'false');
      btnGrid.classList.add('active');
      btnGrid.setAttribute('aria-pressed', 'true');

      // Zoom container visible
      zoomContainer.hidden = false;
      zoomContainer.removeAttribute('hidden');
      zoomContainer.style.setProperty('display', 'inline-flex', 'important');

      // Ensure coverGrid is positioned right next to itemsTree if itemsTree exists
      if (itemsTree && itemsTree.parentNode && coverGrid && coverGrid.parentNode !== itemsTree.parentNode) {
        itemsTree.parentNode.insertBefore(coverGrid, itemsTree.nextSibling);
      }

      // Items tree completely hidden
      if (itemsTree) {
        itemsTree.hidden = true;
        itemsTree.setAttribute('hidden', 'true');
        itemsTree.style.setProperty('display', 'none', 'important');
      }

      // Cover grid visible with flex layout
      if (coverGrid) {
        coverGrid.hidden = false;
        coverGrid.removeAttribute('hidden');
        coverGrid.style.setProperty('display', 'flex', 'important');
      }

      // Ensure main window stability on view switch
      const tabCover = doc.getElementById('zotero-tab-cover');
      if (tabCover && !tabCover.classList.contains('hidden')) {
        tabCover.classList.add('hidden');
      }
      const tabsDeck = doc.getElementById('tabs-deck');
      if (tabsDeck && (tabsDeck.selectedIndex === -1 || tabsDeck.selectedIndex === undefined)) {
        tabsDeck.selectedIndex = 0;
      }

      // Sync selected items & scroll position into grid (both immediately and after async reload settles)
      syncListToGrid({ win, selectedIds: listSelectedIds, getCurrentView: () => currentView });
    } else {
      // Dismiss any open Quick Look modal or context menu when leaving Grid View
      win.__zoteroCoverGridInstance?.controller?.closeQuickLook?.();
      closeActiveContextMenu(win);

      // Capture currently selected item IDs from Cover Grid before switching back to list view
      const gridSelectedIds = extractGridSelectedIds(win);

      btnGrid.classList.remove('active');
      btnGrid.setAttribute('aria-pressed', 'false');
      btnList.classList.add('active');
      btnList.setAttribute('aria-pressed', 'true');

      // Zoom container hidden
      zoomContainer.hidden = true;
      zoomContainer.setAttribute('hidden', 'true');
      zoomContainer.style.setProperty('display', 'none', 'important');

      // Cover grid hidden
      if (coverGrid) {
        coverGrid.hidden = true;
        coverGrid.setAttribute('hidden', 'true');
        coverGrid.style.setProperty('display', 'none', 'important');
      }

      // Items tree restored to natural layout
      if (itemsTree) {
        itemsTree.hidden = false;
        itemsTree.removeAttribute('hidden');
        itemsTree.style.removeProperty('display');
        itemsTree.style.display = '';

        // Synchronous 0ms instant paint and requestAnimationFrame reflow
        syncGridToList({ win, itemsTree, selectedIds: gridSelectedIds, getCurrentView: () => currentView });
      }
    }
  };

  let zoomPersistTimer: any = null;
  let lastZoomPersistAt = 0;
  const persistZoomPref = (clamped: number, trackThrottle = false) => {
    if (trackThrottle) {
      lastZoomPersistAt = Date.now();
    }
    try {
      const z = win.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
      if (z?.Prefs?.set) {
        z.Prefs.set('extensions.zotero.covergrid.cardWidth', clamped, true);
      }
    } catch {
      // Ignore
    }
  };

  const applyZoom = (widthPx: number, throttlePersist = false) => {
    const clamped = Math.min(340, Math.max(140, widthPx));
    zoomSlider.value = String(clamped);
    zoomSlider.title = `Card Zoom: ${clamped}px`;
    const coverGrid = doc.getElementById('zotero-cover-grid');
    if (coverGrid) {
      const scroller = win.__zoteroCoverGridInstance?.scroller;
      if (scroller && typeof scroller.preserveScrollAnchor === 'function') {
        scroller.preserveScrollAnchor(() => {
          coverGrid.style.setProperty('--card-width', `${clamped}px`);
        });
      } else {
        coverGrid.style.setProperty('--card-width', `${clamped}px`);
      }
    }
    if (zoomPersistTimer) {
      clearTimeout(zoomPersistTimer);
      zoomPersistTimer = null;
    }
    if (throttlePersist && lastZoomPersistAt > 0 && Date.now() - lastZoomPersistAt < 150) {
      zoomPersistTimer = setTimeout(() => {
        zoomPersistTimer = null;
        persistZoomPref(clamped, true);
      }, 150);
    } else {
      persistZoomPref(clamped, throttlePersist);
    }
  };

  const setZoom = (widthPx: number) => {
    applyZoom(widthPx, false);
  };

  btnList.addEventListener('click', (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    btnList.blur?.();
    setView('list');
  });
  btnGrid.addEventListener('click', (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    btnGrid.blur?.();
    setView('grid');
  });
  zoomSlider.addEventListener('input', (e: Event) => {
    const val = Number((e.target as HTMLInputElement).value);
    applyZoom(val, true);
  });
  zoomSlider.addEventListener('change', (e: Event) => {
    const val = Number((e.target as HTMLInputElement).value);
    applyZoom(val, false);
  });
  zoomSlider.addEventListener('dblclick', () => setZoom(180));
  zoomLabel.addEventListener('click', () => setZoom(180));

  // Initialize card width zoom level
  setZoom(initialCardWidth);

  return {
    setView,
    getView: () => currentView,
    setZoom,
    showStatusMessage,
    destroy: () => {
      if (zoomPersistTimer) {
        clearTimeout(zoomPersistTimer);
        zoomPersistTimer = null;
      }
      if (statusMsgTimer) {
        clearTimeout(statusMsgTimer);
        statusMsgTimer = null;
      }
      toolbarGroup.remove();
    }
  };
}

/**
 * Clean-room Context Menu for Paper Cards in Cover Grid View
 * Supports Korean & English localization.
 */

import { PaperCardData } from '../types';
import { positionMenu, attachMenuDismissListeners } from './menu/menu-positioner';

export { positionMenu, attachMenuDismissListeners } from './menu/menu-positioner';

export interface ContextMenuActions {
  onOpenPdf?: (card: PaperCardData) => void;
  onToggleRead?: (card: PaperCardData) => void;
  onCopyCitation?: (card: PaperCardData) => void;
  onRegenerateCover?: (card: PaperCardData) => void;
  onDelete?: (card: PaperCardData) => void;
  onOpenNativeMenu?: (card: PaperCardData, event: MouseEvent) => void;
}

export interface ContextMenuOptions {
  event: MouseEvent;
  card: PaperCardData;
  win: any;
  actions: ContextMenuActions;
}

const LABELS = {
  openPdf: 'Open PDF',
  openNote: 'Open / Edit Note',
  copyCitation: 'Copy APA 7 Citation',
  copyNote: 'Copy Note Text',
  regenerateCover: 'Regenerate Cover',
  deleteItem: 'Move to Trash',
  deleteNote: 'Move Note to Trash'
};

let activeMenuEl: HTMLElement | null = null;
let activeCleanup: (() => void) | null = null;

export function closeActiveContextMenu(win?: any) {
  if (win?.document && activeMenuEl && activeMenuEl.ownerDocument !== win.document) {
    return;
  }
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  if (activeMenuEl) {
    activeMenuEl.remove();
    activeMenuEl = null;
  }
}

export function showPaperCardContextMenu(options: ContextMenuOptions): HTMLElement {
  closeActiveContextMenu();

  const { event, card, win, actions } = options;
  const doc = win?.document || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('Document unavailable for context menu');

  event.preventDefault();
  event.stopPropagation();

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const menuEl = doc.createElementNS(HTML_NS, 'div');
  menuEl.className = 'cover-grid-context-menu';
  menuEl.id = 'cover-grid-context-menu';

  const text = LABELS;
  const isNote = card.itemType === 'note';

  const menuItems: Array<{
    id: string;
    label: string;
    disabled: boolean;
    separatorBefore?: boolean;
    action: () => void;
  }> = isNote
    ? [
        {
          id: 'menu-open-pdf',
          label: text.openNote,
          disabled: false,
          action: () => actions.onOpenPdf?.(card)
        },
        {
          id: 'menu-copy-citation',
          label: text.copyNote,
          disabled: false,
          action: () => actions.onCopyCitation?.(card)
        },
        {
          id: 'menu-delete-item',
          label: text.deleteNote,
          disabled: !actions.onDelete,
          separatorBefore: true,
          action: () => actions.onDelete?.(card)
        }
      ]
    : [
        {
          id: 'menu-open-pdf',
          label: text.openPdf,
          disabled: !card.hasPdf,
          action: () => actions.onOpenPdf?.(card)
        },
        {
          id: 'menu-copy-citation',
          label: text.copyCitation,
          disabled: false,
          action: () => actions.onCopyCitation?.(card)
        },
        {
          id: 'menu-regenerate-cover',
          label: text.regenerateCover,
          disabled: !card.hasPdf,
          action: () => actions.onRegenerateCover?.(card)
        },
        {
          id: 'menu-delete-item',
          label: text.deleteItem,
          disabled: !actions.onDelete,
          separatorBefore: true,
          action: () => actions.onDelete?.(card)
        }
      ];

  for (const item of menuItems) {
    if (item.separatorBefore) {
      const sepEl = doc.createElementNS(HTML_NS, 'div');
      sepEl.className = 'context-menu-separator';
      menuEl.appendChild(sepEl);
    }

    const itemEl = doc.createElementNS(HTML_NS, 'div');
    itemEl.className = `context-menu-item${item.disabled ? ' disabled' : ''}`;
    itemEl.id = item.id;
    itemEl.textContent = item.label;

    if (!item.disabled) {
      itemEl.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation();
        closeActiveContextMenu();
        item.action();
      });
    }

    menuEl.appendChild(itemEl);
  }

  // Positioning (Safe mount on XUL/XHTML window even when doc.body is absent)
  const mountTarget = doc.body || doc.getElementById?.('zotero-main-window') || doc.documentElement;
  mountTarget?.appendChild(menuEl);
  activeMenuEl = menuEl;

  const separatorCount = menuItems.filter((m) => m.separatorBefore).length;
  const fallbackHeight = menuItems.length * 32 + separatorCount * 9 + 8;
  positionMenu(menuEl, event, win, { width: 210, height: fallbackHeight });

  // Auto-dismiss on click/mousedown outside or ESC
  activeCleanup = attachMenuDismissListeners({
    win,
    menuEl,
    originTarget: event.target as Node | null,
    onClose: closeActiveContextMenu
  });

  return menuEl;
}

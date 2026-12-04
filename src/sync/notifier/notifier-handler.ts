import { PaperCardData } from '../../types';
import { extractPaperCardData } from '../../utils/apa-formatter';
import { closeActiveContextMenu } from '../../ui/context-menu';

declare const Zotero: any;

export interface NotifierHandlerOptions {
  win: any;
  getAllItems: () => PaperCardData[];
  setAllItems: (items: PaperCardData[]) => void;
  onReload: () => void | Promise<void>;
  onFilter: () => void;
}

export class NotifierHandler {
  private observerId: string | null = null;
  private isDestroyed = false;

  constructor(private options: NotifierHandlerOptions) {}

  public register(): void {
    const z = this.options.win?.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
    if (!z?.Notifier) return;

    const observer = {
      notify: (event: string, type: string, ids: string[] | number[], extraData: any) => {
        if (this.isDestroyed) return;
        this.handleNotifierEvent(event, type, ids, extraData);
      }
    };

    this.observerId = z.Notifier.registerObserver(
      observer,
      ['item', 'item-tag', 'collection-item', 'collection', 'tab'],
      'ZoteroCoverGrid'
    );
  }

  public handleNotifierEvent(event: string, type: string, ids: string[] | number[], extraData: any): void {
    if (type === 'tab' && event === 'select') {
      const tabId = Array.isArray(ids) && ids.length > 0 ? String(ids[0]) : '';
      if (tabId === 'zotero-cover-grid-tab') {
        this.options.onReload();
      } else if (tabId && tabId !== 'zotero-pane') {
        this.options.win?.__zoteroCoverGridInstance?.controller?.closeQuickLook?.();
        closeActiveContextMenu(this.options.win);
      }
      return;
    }

    if (type === 'collection') {
      this.options.onReload();
      return;
    }

    const parseItemIds = (rawIds: string[] | number[]): number[] => {
      const list = Array.isArray(rawIds) ? rawIds : (rawIds ? [rawIds] : []);
      const out: number[] = [];
      for (const raw of list) {
        // Zotero item-tag events pass composite "<itemID>-<tagID>" strings
        const token = typeof raw === 'string' && raw.includes('-') ? raw.split('-')[0] : raw;
        const n = Number(token);
        if (Number.isFinite(n) && n > 0) {
          out.push(n);
        }
      }
      return out;
    };

    const numIds = parseItemIds(ids);

    const isViewingTrash = (): boolean => {
      try {
        const zp = this.options.win?.ZoteroPane || (typeof (globalThis as any).ZoteroPane !== 'undefined' ? (globalThis as any).ZoteroPane : null);
        const row =
          zp?.getCollectionTreeRow?.() ||
          zp?.getCollectionTreeRows?.()?.[0] ||
          zp?.collectionsView?.selectedTreeRow ||
          zp?.collectionsView?.selectedTreeRows?.[0];
        return Boolean(row && (row.isTrash?.() || row.type === 'trash'));
      } catch {
        return false;
      }
    };

    if (type === 'item') {
      if (event === 'modify') {
        void this.patchItems(numIds);
      } else if (event === 'delete') {
        this.removeItems(numIds);
      } else if (event === 'trash') {
        if (isViewingTrash()) {
          this.options.onReload();
        } else {
          this.removeItems(numIds);
        }
      } else if (event === 'add') {
        this.options.onReload();
      }
    } else if (type === 'item-tag') {
      void this.patchItems(numIds);
    } else if (type === 'collection-item') {
      this.options.onReload();
    }
  }

  public async patchItems(ids: number[]): Promise<void> {
    if (this.isDestroyed || ids.length === 0) return;
    const z = this.options.win?.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
    if (!z?.Items) return;
    const idSet = new Set(ids);
    const snapshot = this.options.getAllItems();
    const targetIds = snapshot.filter((it) => idSet.has(it.id)).map((it) => it.id);

    for (const targetId of targetIds) {
      if (this.isDestroyed) return;
      try {
        let zItem: any = null;
        try {
          zItem = z.Items.get(targetId);
        } catch {
          zItem = null;
        }
        if ((!zItem || typeof zItem !== 'object') && z.Items.getAsync) {
          zItem = await z.Items.getAsync(targetId);
        }
        if (this.isDestroyed) return;
        if (zItem && typeof zItem === 'object') {
          if (typeof zItem.loadDataType === 'function') {
            try {
              await zItem.loadDataType('tags');
            } catch {}
          }
          if (this.isDestroyed) return;
          const currentItems = this.options.getAllItems();
          const idx = currentItems.findIndex((it) => it.id === targetId);
          if (idx === -1) continue;
          const prevThumbnailUrl = currentItems[idx].coverThumbnailUrl;
          const prevHasPdf = currentItems[idx].hasPdf;
          const prevPdfResolved = currentItems[idx].pdfResolved;
          currentItems[idx] = extractPaperCardData(zItem);
          if (prevThumbnailUrl) {
            currentItems[idx].coverThumbnailUrl = prevThumbnailUrl;
          }
          currentItems[idx].hasPdf = prevHasPdf;
          currentItems[idx].pdfResolved = prevPdfResolved;
        }
      } catch {
        // Ignore
      }
    }

    if (!this.isDestroyed) {
      this.options.onFilter();
    }
  }

  public removeItems(ids: number[]): void {
    const idSet = new Set(ids);
    const updated = this.options.getAllItems().filter((it) => !idSet.has(it.id));
    this.options.setAllItems(updated);
    this.options.onFilter();
  }

  public destroy(): void {
    this.isDestroyed = true;
    const z = this.options.win?.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
    if (this.observerId && z?.Notifier) {
      z.Notifier.unregisterObserver(this.observerId);
      this.observerId = null;
    }
  }
}

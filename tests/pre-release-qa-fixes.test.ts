import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deleteItemsInZotero } from '../src/ui/item-actions';
import { NotifierHandler } from '../src/sync/notifier/notifier-handler';
import { FilterEngine } from '../src/sync/filter/filter-engine';
import { CollectionFetcher } from '../src/sync/collection/collection-fetcher';
import { CollectionTreeDnD } from '../src/sync/collection/collection-tree-dnd';
import { ThumbnailCacheManager } from '../src/services/cache-manager';
import { KeyboardManager } from '../src/ui/scroller/keyboard-manager';
import { SelectionModel } from '../src/ui/scroller/selection-model';
import { PaperCardData } from '../src/types';

function makeCard(id: number, overrides: Partial<PaperCardData> = {}): PaperCardData {
  return {
    id,
    key: `K${id}`,
    title: `Paper ${id}`,
    authorText: `Author ${id}`,
    citationText: `Author ${id} (2026)`,
    itemType: 'journalArticle',
    year: '2026',
    readStatus: 'unread',
    hasPdf: true,
    ...overrides
  };
}

describe('Pre-Release QA Regression Suite (P0 & P1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does NOT force-trash or hide cards when user cancels Zotero delete dialog', async () => {
    const saveTx = vi.fn();
    const zItem = { id: 10, deleted: false, saveTx };
    const removeItems = vi.fn();
    const win = {
      ZoteroPane: {
        itemsView: { selectItems: vi.fn() },
        getSelectedCollection: vi.fn(() => ({ id: 5, hasItem: () => true })),
        // User clicks Cancel: resolves without deleting zItem
        deleteSelectedItems: vi.fn().mockResolvedValue(undefined)
      },
      Zotero: {
        Items: { get: vi.fn(() => zItem), getAsync: vi.fn().mockResolvedValue(zItem) }
      },
      __zoteroCoverGridInstance: { controller: { removeItems } }
    };

    await deleteItemsInZotero(win, [10], true);
    expect(zItem.deleted).toBe(false);
    expect(saveTx).not.toHaveBeenCalled();
    expect(removeItems).not.toHaveBeenCalled();
  });

  it('NotifierHandler handles trash events and parses composite item-tag IDs', async () => {
    let items = [makeCard(42, { title: 'Old' }), makeCard(99, { title: 'Keep' })];
    const onFilter = vi.fn();
    const onReload = vi.fn();
    const zItem42 = {
      id: 42,
      key: 'K42',
      itemType: 'journalArticle',
      getField: (f: string) => (f === 'title' ? 'Updated' : ''),
      getCreators: () => [],
      getTags: () => [{ tag: '#read' }]
    };

    const handler = new NotifierHandler({
      win: { Zotero: { Items: { get: vi.fn(() => false), getAsync: vi.fn().mockResolvedValue(zItem42) } } },
      getAllItems: () => items,
      setAllItems: (next) => { items = next; },
      onReload,
      onFilter
    });

    // 1. item-tag composite "<itemID>-<tagID>" must patch item 42 via getAsync fallback
    handler.handleNotifierEvent('add', 'item-tag', ['42-777'], {});
    await new Promise((r) => setTimeout(r, 15));
    expect(items.find((i) => i.id === 42)?.title).toBe('Updated');

    // 2. item trash event must remove item 99
    handler.handleNotifierEvent('trash', 'item', [99], {});
    expect(items.map((i) => i.id)).toEqual([42]);
    handler.destroy();
  });

  it('Trash view never dumps active library items when Trash is empty', async () => {
    const activeItem = {
      id: 1,
      key: 'A1',
      deleted: false,
      isRegularItem: () => true,
      getField: (f: string) => (f === 'title' ? 'Active Paper' : ''),
      getCreators: () => [],
      getTags: () => []
    };
    const trashedItem = {
      id: 2,
      key: 'T2',
      deleted: true,
      isRegularItem: () => true,
      getField: (f: string) => (f === 'title' ? 'Trashed Paper' : ''),
      getCreators: () => [],
      getTags: () => []
    };

    const win = {
      ZoteroPane: {
        getSelectedCollections: () => [],
        getCollectionTreeRows: () => [{ isTrash: () => true, type: 'trash' }],
        getSelectedLibraryID: () => 1
      },
      Zotero: {
        Libraries: { userLibraryID: 1 },
        Items: { getAll: vi.fn().mockResolvedValue([activeItem, trashedItem]) }
      }
    };

    const fetcher = new CollectionFetcher(win);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);
    expect(result.map((c) => c.id)).toEqual([2]);
  });

  it('FilterEngine syncs search box value on collection switch and matches tags/year/journal', () => {
    document.body.innerHTML = `<input id="zotero-tb-search" value="neuro" />`;
    const input = document.getElementById('zotero-tb-search') as HTMLInputElement;
    const onFilter = vi.fn();
    const engine = new FilterEngine({ document }, onFilter);
    engine.bindSearchBox();
    expect(engine.getCurrentSearchQuery()).toBe('neuro');

    // Zotero clears search box programmatically without firing input event
    input.value = '';
    engine.syncSearchBoxValue();
    expect(engine.getCurrentSearchQuery()).toBe('');

    // Matches tags & publicationTitle
    engine.handleSearchInput('nature', true);
    const filtered = engine.filterItems([
      makeCard(1, { title: 'Alpha', publicationTitle: 'Nature Neuroscience', tags: ['eeg'] }),
      makeCard(2, { title: 'Beta', publicationTitle: 'Other Journal', tags: ['fmri'] })
    ]);
    expect(filtered.map((c) => c.id)).toEqual([1]);
    engine.destroy();
  });

  it('CollectionTreeDnD converts 1-based aria-rowindex to 0-based getRow index', async () => {
    document.body.innerHTML = `
      <div id="zotero-collections-tree">
        <div role="treeitem" aria-rowindex="2">Target Row</div>
      </div>
    `;
    const addItems = vi.fn().mockResolvedValue(undefined);
    const getRow = vi.fn((idx: number) => (idx === 1 ? { ref: { addItems, saveTx: vi.fn() } } : null));
    const win = {
      document,
      ZoteroPane: { collectionsView: { getRow } },
      Zotero: {}
    };

    const dnd = new CollectionTreeDnD(win, vi.fn());
    dnd.bind();

    const rowEl = document.querySelector('[role="treeitem"]') as HTMLElement;
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as any;
    dropEvent.dataTransfer = {
      getData: (t: string) => (t === 'text/x-zotero-drag-item' ? JSON.stringify({ itemIDs: [101] }) : '')
    };
    rowEl.dispatchEvent(dropEvent);
    await new Promise((r) => setTimeout(r, 15));

    expect(getRow).toHaveBeenCalledWith(1);
    expect(addItems).toHaveBeenCalledWith([101]);
    dnd.destroy();
  });

  it('ThumbnailCacheManager tracks live URLs without losing revoked status past 650 evictions', () => {
    const cache = new ThumbnailCacheManager();
    const mgr = cache as any;
    for (let i = 0; i < 700; i++) {
      mgr.recordLruAccess(`key_${i}`, `blob:url-${i}`);
    }
    // Entry 0 was evicted 550 entries ago (> old 500 cap), must still be detected as revoked
    expect(cache.isUrlRevoked('blob:url-0')).toBe(true);
    expect(cache.isCachedCoverUrlLive('blob:url-0')).toBe(false);
    // Most recent entry is still live
    expect(cache.isCachedCoverUrlLive('blob:url-699')).toBe(true);
    cache.clearMemoryCache();
  });

  it('KeyboardManager does not hijack Cmd+C when focus is inside #zotero-item-pane', () => {
    document.body.innerHTML = `
      <div id="zotero-cover-grid"><div id="vp"><div id="grid"></div></div></div>
      <div id="zotero-item-pane"><div id="pane-child" tabindex="0">Some note</div></div>
    `;
    const onCopyCitation = vi.fn();
    const selectionModel = new SelectionModel();
    selectionModel.selectSingle(0, 1);

    const km = new KeyboardManager({
      container: document.getElementById('grid')!,
      viewport: document.getElementById('vp')!,
      selectionModel,
      getItems: () => [makeCard(1)],
      getCardElement: () => undefined,
      moveFocus: vi.fn(),
      updateSelectionClasses: vi.fn(),
      notifySelection: vi.fn(),
      options: { onCopyCitation }
    });

    const paneChild = document.getElementById('pane-child')!;
    const evt = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true });
    Object.defineProperty(evt, 'target', { value: paneChild });
    km.handleDocumentKeyDown(evt);

    expect(onCopyCitation).not.toHaveBeenCalled();
  });
});

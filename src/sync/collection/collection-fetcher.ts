import { PaperCardData } from '../../types';
import { extractPaperCardData } from '../../utils/apa-formatter';

declare const Zotero: any;
declare const ZoteroPane: any;

/**
 * Recursively retrieves all items and item IDs for a collection and its subcollections,
 * respecting Zotero's recursiveCollections preference (default: false).
 */
export async function getCollectionItemsRecursively(col: any, z?: any): Promise<{ ids: number[]; items: any[] }> {
  const itemIDs = new Set<number>();
  const itemsList: any[] = [];
  const visitedCols = new Set<number>();

  let recursive = false;
  try {
    const prefVal =
      z?.Prefs?.get?.('recursiveCollections') ??
      z?.Prefs?.get?.('extensions.zotero.recursiveCollections', true);
    if (typeof prefVal === 'boolean') {
      recursive = prefVal;
    }
  } catch {}

  // Helper to extract items from a single collection
  async function fetchItemsFromCol(targetCol: any) {
    if (!targetCol) return;
    try {
      if (typeof targetCol.loadDataType === 'function') {
        const p = targetCol.loadDataType('childItems');
        if (p instanceof Promise) await p;
      } else if (typeof targetCol.loadAllData === 'function') {
        const p = targetCol.loadAllData();
        if (p instanceof Promise) await p;
      }
    } catch {}

    // Direct DB query via collectionItems table (100% native SQLite truth, excluding soft-deleted/trashed items).
    // When SQLite succeeds, treat it as authoritative so stale in-memory _childItems cannot resurrect removed items.
    let loadedFromDb = false;
    if (targetCol?.id != null && typeof z?.DB?.columnQueryAsync === 'function') {
      try {
        const dbIds = await z.DB.columnQueryAsync(
          'SELECT itemID FROM collectionItems WHERE collectionID = ? AND itemID NOT IN (SELECT itemID FROM deletedItems)',
          [Number(targetCol.id)]
        );
        if (Array.isArray(dbIds)) {
          loadedFromDb = true;
          for (const did of dbIds) {
            if (did != null && !isNaN(Number(did))) itemIDs.add(Number(did));
          }
        }
      } catch {}
    }

    if (loadedFromDb) {
      return;
    }

    // Fallback when SQLite DB is unavailable (e.g. unit tests or non-DB environments):
    // Direct inspection of Zotero internal _childItems Set<number> prevents losing unloaded items
    // when targetCol.getChildItems(true) maps unloaded ChildObjects.get(id) -> false -> false.id (undefined)
    try {
      const internalSet = targetCol._childItems;
      if (internalSet && typeof internalSet[Symbol.iterator] === 'function') {
        for (const rawId of internalSet) {
          if (rawId != null && !isNaN(Number(rawId))) {
            itemIDs.add(Number(rawId));
          }
        }
      }
    } catch {}

    if (typeof targetCol.getChildItems === 'function') {
      try {
        let direct = targetCol.getChildItems(true);
        if (direct instanceof Promise) direct = await direct;
        if (Array.isArray(direct)) {
          for (const it of direct) {
            if (typeof it === 'object' && it !== null) {
              itemsList.push(it);
              const id = it.id || it.ref?.id || it.itemID;
              if (id) itemIDs.add(Number(id));
            } else if (it != null && typeof it !== 'boolean' && !isNaN(Number(it))) {
              itemIDs.add(Number(it));
            }
          }
        }
      } catch {}

      try {
        let directObjs = targetCol.getChildItems(false);
        if (directObjs instanceof Promise) directObjs = await directObjs;
        if (Array.isArray(directObjs)) {
          for (const it of directObjs) {
            if (typeof it === 'object' && it !== null) {
              itemsList.push(it);
              const id = it.id || it.ref?.id || it.itemID;
              if (id) itemIDs.add(Number(id));
            }
          }
        }
      } catch {}
    }
  }

  // 1. Process root collection
  await fetchItemsFromCol(col);
  const rootColId = col?.id != null ? Number(col.id) : null;
  if (rootColId != null) visitedCols.add(rootColId);

  // 2. If recursive, collect all descendant subcollections
  if (recursive && col) {
    const descendantColObjects: any[] = [];
    const descendantColIDs = new Set<number>();

    // Strategy 1: Native Zotero col.getDescendents() or col.getDescendants()
    if (typeof col.getDescendents === 'function' || typeof col.getDescendants === 'function') {
      try {
        const getDescFn = col.getDescendents ? col.getDescendents.bind(col) : col.getDescendants.bind(col);
        let desc = getDescFn(false);
        if (desc instanceof Promise) desc = await desc;
        if (Array.isArray(desc) && desc.length > 0) {
          for (const d of desc) {
            if (typeof d === 'object' && d !== null) {
              descendantColObjects.push(d);
              if (d.id != null) descendantColIDs.add(Number(d.id));
            } else if (typeof d === 'number') {
              descendantColIDs.add(d);
            }
          }
        } else {
          let descIds = getDescFn(true);
          if (descIds instanceof Promise) descIds = await descIds;
          if (Array.isArray(descIds)) {
            for (const did of descIds) {
              if (did != null && !isNaN(Number(did))) descendantColIDs.add(Number(did));
            }
          }
        }
      } catch {}
    }

    // Strategy 2: Zotero.Collections.getByLibrary(libId) with BFS on parentID (100% native parity across all Zotero versions)
    const libId = col.libraryID ?? z?.Libraries?.userLibraryID;
    if (rootColId != null && z?.Collections?.getByLibrary && libId != null) {
      try {
        let allLibCols = z.Collections.getByLibrary(libId);
        if (allLibCols instanceof Promise) allLibCols = await allLibCols;
        if (Array.isArray(allLibCols) && allLibCols.length > 0) {
          const childrenMap = new Map<number, any[]>();
          for (const c of allLibCols) {
            const pid = c.parentID != null ? Number(c.parentID) : (c.parentCollectionID != null ? Number(c.parentCollectionID) : null);
            if (pid != null && !isNaN(pid)) {
              if (!childrenMap.has(pid)) childrenMap.set(pid, []);
              childrenMap.get(pid)!.push(c);
            }
          }

          const queue = [rootColId];
          while (queue.length > 0) {
            const currentPid = queue.shift()!;
            const children = childrenMap.get(currentPid) || [];
            for (const child of children) {
              const cid = child.id != null ? Number(child.id) : null;
              if (cid != null && !descendantColIDs.has(cid) && cid !== rootColId) {
                descendantColIDs.add(cid);
                descendantColObjects.push(child);
                queue.push(cid);
              }
            }
          }
        }
      } catch {}
    }

    // Strategy 3: Direct properties or methods on col: getChildCollections, subcollections, childCollections, getSubcollections
    async function traverseDirect(c: any) {
      if (!c) return;
      let children: any[] = [];
      if (typeof c.getChildCollections === 'function') {
        try {
          const res = c.getChildCollections();
          children = res instanceof Promise ? await res : res;
        } catch {}
      } else if (typeof c.getSubcollections === 'function') {
        try {
          const res = c.getSubcollections();
          children = res instanceof Promise ? await res : res;
        } catch {}
      } else if (Array.isArray(c.subcollections)) {
        children = c.subcollections;
      } else if (Array.isArray(c.childCollections)) {
        children = c.childCollections;
      }

      if (Array.isArray(children)) {
        for (const child of children) {
          const cid = typeof child === 'object' && child ? Number(child.id) : Number(child);
          if (cid && !descendantColIDs.has(cid) && cid !== rootColId) {
            descendantColIDs.add(cid);
            if (typeof child === 'object' && child) {
              descendantColObjects.push(child);
              await traverseDirect(child);
            }
          }
        }
      }
    }
    await traverseDirect(col);

    // Strategy 4: Fallback to z.Collections.getByParent
    if (rootColId != null && typeof z?.Collections?.getByParent === 'function') {
      try {
        const queue = [rootColId];
        while (queue.length > 0) {
          const pid = queue.shift()!;
          let kids = z.Collections.getByParent(pid);
          if (kids instanceof Promise) kids = await kids;
          if (Array.isArray(kids)) {
            for (const k of kids) {
              const kidObj = typeof k === 'number' || typeof k === 'string'
                ? (z.Collections.get ? z.Collections.get(Number(k)) : null)
                : k;
              const kidId = kidObj?.id != null ? Number(kidObj.id) : (typeof k === 'number' ? k : null);
              if (kidId != null && !descendantColIDs.has(kidId) && kidId !== rootColId) {
                descendantColIDs.add(kidId);
                if (kidObj) descendantColObjects.push(kidObj);
                queue.push(kidId);
              }
            }
          }
        }
      } catch {}
    }

    // Now fetch items from all resolved descendant collections
    for (const dCol of descendantColObjects) {
      const cid = dCol.id != null ? Number(dCol.id) : null;
      if (cid != null && visitedCols.has(cid)) continue;
      if (cid != null) visitedCols.add(cid);
      await fetchItemsFromCol(dCol);
    }

    // If some descendant IDs don't have objects yet, get them via z.Collections.get
    for (const cid of descendantColIDs) {
      if (visitedCols.has(cid)) continue;
      visitedCols.add(cid);
      let colObj = z?.Collections?.get ? z.Collections.get(cid) : null;
      if (colObj instanceof Promise) colObj = await colObj;
      if (colObj) {
        await fetchItemsFromCol(colObj);
      }
    }
  }

  return { ids: Array.from(itemIDs), items: itemsList };
}

// Backward compatibility helper
export async function getCollectionItemIDsRecursively(col: any, z?: any): Promise<number[]> {
  const res = await getCollectionItemsRecursively(col, z);
  return res.ids;
}

export class CollectionFetcher {
  constructor(private win: any) {}

  public getCurrentCollectionName(): string {
    const zp = this.win?.ZoteroPane || (typeof ZoteroPane !== 'undefined' ? ZoteroPane : null);
    try {
      const cols = zp?.getSelectedCollections ? zp.getSelectedCollections() : (zp?.getSelectedCollection ? [zp.getSelectedCollection()] : []);
      if (Array.isArray(cols) && cols.length > 0 && cols[0]) {
        const firstCol = cols[0];
        if (firstCol.name) return firstCol.name;
        if (typeof firstCol.getName === 'function') return firstCol.getName();
      }

      const rows = zp?.getCollectionTreeRows?.() || (zp?.getCollectionTreeRow ? [zp.getCollectionTreeRow()] : []);
      if (Array.isArray(rows) && rows[0]) {
        const r = rows[0];
        if (r.name) return r.name;
        if (typeof r.getName === 'function') return r.getName();
        if (r.title) return r.title;
      }
    } catch {
      // Ignore
    }
    return 'My Library';
  }

  public async fetchCollectionItems(signal: AbortSignal): Promise<PaperCardData[]> {
    // 0. Await Zotero lifecycle readiness with timeout safeguard
    const zObj = this.win?.Zotero || (typeof Zotero !== 'undefined' ? Zotero : null);
    if (zObj) {
      const waitPromises: Promise<any>[] = [];
      if (zObj.initializationPromise) waitPromises.push(zObj.initializationPromise);
      if (zObj.unlockPromise) waitPromises.push(zObj.unlockPromise);
      if (zObj.uiReadyPromise) waitPromises.push(zObj.uiReadyPromise);
      if (waitPromises.length > 0) {
        try {
          await Promise.race([
            Promise.all(waitPromises),
            new Promise((resolve) => setTimeout(resolve, 800))
          ]);
        } catch {
          // Ignore
        }
      }
    }

    if (signal.aborted) return [];

    let rawItems: any[] | null = null;
    let collectionChecked = false;
    let isTrashView = false;
    const zp = this.win?.ZoteroPane || (typeof ZoteroPane !== 'undefined' ? ZoteroPane : null);
    const z = this.win?.Zotero || (typeof Zotero !== 'undefined' ? zObj : null);
    const doc = this.win?.document;

    // Detect if itemsTree is hidden or Cover Grid is active
    const itemsTree = doc?.getElementById?.('zotero-items-tree');
    const gridEl = doc?.getElementById?.('zotero-cover-grid');
    const isCoverGridActive =
      (gridEl && !gridEl.hidden && gridEl.style?.display !== 'none') ||
      (itemsTree && (itemsTree.hidden || itemsTree.style?.display === 'none'));

    try {
      // 1. Resolve candidate collections from selection or collection tree row
      const candidateCols: any[] = [];
      const selectedCols = zp?.getSelectedCollections
        ? zp.getSelectedCollections()
        : (zp?.getSelectedCollection ? [zp.getSelectedCollection()] : []);
      if (Array.isArray(selectedCols)) {
        for (const c of selectedCols) {
          if (c && (c.id != null || typeof c.getChildItems === 'function')) candidateCols.push(c);
        }
      }

      const treeRow =
        zp?.getCollectionTreeRow?.() ||
        zp?.getCollectionTreeRows?.()?.[0] ||
        zp?.collectionsView?.selectedTreeRow ||
        zp?.collectionsView?.selectedTreeRows?.[0] ||
        (typeof zp?.collectionsView?.getRow === 'function' && typeof zp?.collectionsView?.selectedIndex === 'number' && zp.collectionsView.selectedIndex >= 0
          ? zp.collectionsView.getRow(zp.collectionsView.selectedIndex)
          : null);

      if (treeRow) {
        if (treeRow.isCollection?.() || treeRow.type === 'collection') {
          const colObj = treeRow.ref || (treeRow.id != null && z?.Collections?.get ? z.Collections.get(treeRow.id) : null);
          if (colObj && !candidateCols.some((c) => c.id === colObj.id)) {
            candidateCols.push(colObj);
          }
        }
      }

      // Detect whether Zotero's native search box or tag selector currently filters itemsView
      const hasActiveUiFilter = (() => {
        try {
          const searchBox: any =
            doc?.getElementById?.('zotero-tb-search') ||
            doc?.getElementById?.('zotero-search-box') ||
            doc?.querySelector?.('quick-search-textbox');
          const searchInput =
            searchBox?.inputField ||
            searchBox?.searchTextbox?.inputField ||
            searchBox?.querySelector?.('input') ||
            searchBox;
          const searchVal = String(searchInput?.value ?? searchBox?.value ?? '').trim();
          if (searchVal.length > 0) return true;

          const tagSelector: any =
            zp?.tagSelector ||
            doc?.getElementById?.('zotero-tag-selector') ||
            doc?.querySelector?.('tag-selector');
          const rawTags =
            tagSelector?.selectedTags ||
            tagSelector?.selection ||
            (typeof tagSelector?.getSelectedTags === 'function' ? tagSelector.getSelectedTags() : null);
          if (rawTags && typeof rawTags[Symbol.iterator] === 'function') {
            for (const _ of rawTags) return true;
          }
          if (typeof tagSelector?.querySelectorAll === 'function') {
            const selectedNodes = tagSelector.querySelectorAll(
              '.tag-selector-item.selected, [aria-selected="true"], .selected[data-tag]'
            );
            if (selectedNodes && selectedNodes.length > 0) return true;
          }
        } catch {}
        return false;
      })();

      // Helper to read items directly from ZoteroPane.itemsView in exact native sort order
      const readNativeItemsView = async (): Promise<any[] | null> => {
        const iv = zp?.itemsView;
        if (!iv) return null;

        // Guard against stale itemsView mid-transition when switching collections or special rows
        if (iv._collectionTreeRow) {
          const ivRow = iv._collectionTreeRow;
          if (candidateCols.length > 0) {
            const ivColId = ivRow.ref?.id ?? (typeof ivRow.id === 'string' && ivRow.id.startsWith('C') ? ivRow.id.slice(1) : ivRow.id);
            if (ivColId != null && !candidateCols.some((c) => String(c.id) === String(ivColId))) {
              return null;
            }
          } else if (treeRow && ivRow.id != null && treeRow.id != null && String(ivRow.id) !== String(treeRow.id)) {
            return null;
          }
        }

        // Prefer getSortedItems() for exact top-level items in native sort order
        if (typeof iv.getSortedItems === 'function') {
          try {
            const sorted = iv.getSortedItems();
            if (Array.isArray(sorted) && sorted.length > 0) {
              return sorted;
            }
          } catch {}
        }

        // Fallback to rowCount + getRow(i)
        if (typeof iv.rowCount === 'number' && iv.rowCount > 0 && typeof iv.getRow === 'function') {
          try {
            const count = iv.rowCount;
            const ids: number[] = [];
            const seen = new Set<number>();
            for (let i = 0; i < count; i++) {
              const r = iv.getRow(i);
              const id = typeof r === 'object' && r ? (r.id || r.itemID || r.ref?.id || r.item?.id) : r;
              const numId = Number(id);
              if (Number.isFinite(numId) && numId > 0 && !seen.has(numId)) {
                seen.add(numId);
                ids.push(numId);
              }
            }
            if (ids.length > 0) {
              if (z?.Items?.getAsync) {
                const loaded = await z.Items.getAsync(ids);
                if (Array.isArray(loaded) && loaded.length > 0) {
                  // Preserve exact itemsView row order
                  const byId = new Map<number, any>();
                  for (const it of loaded) {
                    if (it?.id != null) byId.set(Number(it.id), it);
                  }
                  return ids.map((id) => byId.get(id)).filter(Boolean);
                }
              }
              if (z?.Items?.get) {
                return ids.map((id) => {
                  try { return z.Items.get(id); } catch { return null; }
                }).filter(Boolean);
              }
              return ids;
            }
          } catch {}
        }
        return null;
      };

      isTrashView = Boolean(treeRow && (treeRow.isTrash?.() || treeRow.type === 'trash'));

      // Step A0: Primary source of truth — when Zotero's native itemsView is populated and unfiltered,
      // use it directly so Grid View matches List View's exact item membership and sort order.
      if (!hasActiveUiFilter && !isTrashView) {
        const nativeViewItems = await readNativeItemsView();
        if (Array.isArray(nativeViewItems) && nativeViewItems.length > 0) {
          collectionChecked = true;
          rawItems = nativeViewItems;
        }
      }

      // Step A: Fallback for collections when itemsView is hidden/empty (rowCount 0) or UI-filtered
      if (!collectionChecked && candidateCols.length > 0) {
        collectionChecked = true;
        const allColItemIDs = new Set<number>();
        const allColObjects: any[] = [];

        for (const col of candidateCols) {
          const collected = await getCollectionItemsRecursively(col, z);
          for (const id of collected.ids) allColItemIDs.add(id);
          for (const it of collected.items) allColObjects.push(it);

          // Only supplement with treeRow.getItems() when collection query returned nothing
          const isTreeRowMatching =
            treeRow &&
            (String(treeRow.ref?.id) === String(col.id) ||
              String(treeRow.id) === String(col.id) ||
              String(treeRow.id) === `C${col.id}` ||
              treeRow.name === col.name);
          if (collected.ids.length === 0 && collected.items.length === 0 && isTreeRowMatching && typeof treeRow.getItems === 'function') {
            try {
              let rowItems = treeRow.getItems({ unfiltered: true });
              if (rowItems instanceof Promise) rowItems = await rowItems;
              if (Array.isArray(rowItems)) {
                for (const ri of rowItems) {
                  if (typeof ri === 'object' && ri !== null) {
                    const rid = ri.id || ri.ref?.id || ri.itemID;
                    if (rid != null && !isNaN(Number(rid))) allColItemIDs.add(Number(rid));
                    allColObjects.push(ri);
                  } else if (ri != null && typeof ri !== 'boolean' && !isNaN(Number(ri))) {
                    allColItemIDs.add(Number(ri));
                  }
                }
              }
            } catch {}
          }

          // Fallback: Zotero.Search with 'collectionID' or 'collection' condition
          if (collected.ids.length === 0 && collected.items.length === 0 && z?.Search && col.id != null) {
            try {
              const s = new z.Search();
              s.libraryID = col.libraryID || zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
              try {
                s.addCondition('collectionID', 'is', col.id);
              } catch {
                try {
                  s.addCondition('collection', 'is', col.key || col.id);
                } catch {}
              }
              s.addCondition('noChildren', 'true');
              const searchItemIDs = await s.search();
              if (Array.isArray(searchItemIDs)) {
                for (const sid of searchItemIDs) allColItemIDs.add(Number(sid));
              }
            } catch {}
          }
        }

        // Merge all collected objects with all collected item IDs without discarding objects
        const objMap = new Map<number, any>();
        for (const obj of allColObjects) {
          const oid = obj?.id || obj?.ref?.id || obj?.itemID;
          if (oid != null && !isNaN(Number(oid))) {
            objMap.set(Number(oid), obj);
          }
        }
        const missingIds = Array.from(allColItemIDs).filter((id) => !objMap.has(id));
        if (missingIds.length > 0) {
          if (z?.Items?.getAsync) {
            try {
              const loaded = await z.Items.getAsync(missingIds);
              if (Array.isArray(loaded)) {
                for (const it of loaded) {
                  if (it?.id != null) objMap.set(Number(it.id), it);
                }
              }
            } catch {}
          }
          if (z?.Items?.get) {
            for (const mid of missingIds) {
              if (!objMap.has(mid)) {
                try {
                  const it = z.Items.get(mid);
                  if (it && typeof it === 'object') objMap.set(mid, it);
                } catch {}
              }
            }
          }
        }
        rawItems = Array.from(objMap.values());
      }

      // Step B: Priority 2 - Special treeRow handling (Search, Trash, Unfiled, Duplicates, Virtual rows)
      if ((rawItems == null || rawItems.length === 0) && !collectionChecked && treeRow) {
        // 1. treeRow.getItems() (e.g. Recently Read, My Publications, Feeds, empty Trash/Unfiled)
        if (typeof treeRow.getItems === 'function') {
          try {
            let rowItems = treeRow.getItems(true);
            if (rowItems instanceof Promise) rowItems = await rowItems;
            if (Array.isArray(rowItems)) {
              collectionChecked = true;
              rawItems = rowItems;
            }
          } catch {}
        }

        // 2. treeRow is a saved search or special search
        if (!collectionChecked && (treeRow.isSearch?.() || treeRow.type === 'search' || treeRow.type === 'saved-search')) {
          try {
            const searchObj = treeRow.getSearchObject?.() || treeRow.ref || zp?.getSelectedSavedSearch?.();
            if (searchObj && typeof searchObj.search === 'function') {
              const searchIds = await searchObj.search();
              if (Array.isArray(searchIds)) {
                collectionChecked = true;
                rawItems = searchIds;
              }
            }
          } catch {}
        }

        // 3. treeRow is Trash (only deleted items — never dump active library!)
        if (!collectionChecked && isTrashView) {
          collectionChecked = true;
          rawItems = [];
          try {
            const libraryID = zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
            if (typeof z?.Items?.getDeleted === 'function') {
              rawItems = await z.Items.getDeleted(libraryID);
            } else if (z?.Items?.getAll) {
              const allWithDeleted = await z.Items.getAll(libraryID, true, true);
              rawItems = Array.isArray(allWithDeleted)
                ? allWithDeleted.filter((it: any) => it?.deleted === true)
                : [];
            }
          } catch {}
        }

        // 4. treeRow is Unfiled
        if (!collectionChecked && (treeRow.isUnfiled?.() || treeRow.type === 'unfiled')) {
          collectionChecked = true;
          rawItems = [];
          try {
            const libraryID = zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
            if (z?.Items?.getUnfiled) {
              rawItems = await z.Items.getUnfiled(libraryID, true);
            } else if (z?.Search) {
              const s = new z.Search();
              s.libraryID = libraryID;
              s.addCondition('unfiled', 'true');
              s.addCondition('noChildren', 'true');
              const ids = await s.search();
              rawItems = Array.isArray(ids) ? ids : [];
            }
          } catch {}
        }

        // 5. treeRow is Duplicates
        if (!collectionChecked && (treeRow.isDuplicates?.() || treeRow.type === 'duplicates')) {
          collectionChecked = true;
          rawItems = [];
          try {
            const libraryID = zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
            if (typeof zp?.getDuplicates === 'function') {
              rawItems = zp.getDuplicates();
            } else if (typeof z?.Duplicates === 'function') {
              const dup = new z.Duplicates(libraryID);
              const searchObj = dup?.getSearchObject?.();
              const ids = searchObj && typeof searchObj.search === 'function' ? await searchObj.search() : [];
              rawItems = Array.isArray(ids) ? ids : [];
            } else if (z?.Duplicates?.getAsync) {
              rawItems = await z.Duplicates.getAsync(libraryID);
            }
          } catch {}
        }

        // 6. treeRow is Library Root (e.g. "My Library")
        if ((rawItems == null || rawItems.length === 0) && (treeRow.isLibrary?.() || treeRow.type === 'library' || treeRow.name === 'My Library')) {
          try {
            const libraryID = treeRow.libraryID || zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
            if (z?.Items?.getAll) {
              collectionChecked = true;
              rawItems = await z.Items.getAll(libraryID, true, false);
            }
          } catch {}
        }
      }

      // Step C: Priority 3 - Native itemsView rows, rowProvider, getSortedItems (when not in a specific collection)
      if (rawItems == null && !collectionChecked) {
        if (zp?.itemsView?.rowCount && typeof zp.itemsView.getRow === 'function') {
          try {
            const count = zp.itemsView.rowCount;
            const ids: number[] = [];
            for (let i = 0; i < count; i++) {
              const r = zp.itemsView.getRow(i);
              const id = typeof r === 'object' && r ? (r.id || r.itemID || r.ref?.id || r.item?.id) : r;
              if (typeof id === 'number' && !ids.includes(id)) {
                ids.push(id);
              }
            }
            if (ids.length > 0) {
              if (z?.Items?.getAsync) {
                rawItems = await z.Items.getAsync(ids);
              } else if (z?.Items?.get) {
                rawItems = ids.map((id) => {
                  try { return z.Items.get(id); } catch { return null; }
                }).filter(Boolean);
              } else {
                rawItems = ids;
              }
            }
          } catch {}
        }

        if (rawItems == null && zp?.itemsView?.rowProvider?.items) {
          const rowItems = zp.itemsView.rowProvider.items;
          if (Array.isArray(rowItems) && rowItems.length > 0) {
            rawItems = rowItems;
          }
        }

        if (rawItems == null && typeof zp?.itemsView?.getSortedItems === 'function') {
          try {
            const treeItems = zp.itemsView.getSortedItems();
            if (Array.isArray(treeItems)) {
              if (treeItems.length > 0 || !isCoverGridActive) {
                rawItems = treeItems;
              }
            }
          } catch {}
        }
      }

      // Step D: Priority 4 - zp.getSortedItems / zp.getUnfilteredItems fallback
      if ((rawItems == null || rawItems.length === 0) && !collectionChecked) {
        if (typeof zp?.getSortedItems === 'function') {
          try {
            const sorted = zp.getSortedItems();
            if (Array.isArray(sorted) && sorted.length > 0) {
              rawItems = sorted;
            }
          } catch {}
        } else if (typeof zp?.getUnfilteredItems === 'function') {
          try {
            const unfilt = await zp.getUnfilteredItems();
            if (Array.isArray(unfilt) && unfilt.length > 0) {
              rawItems = unfilt;
            }
          } catch {}
        }
      }

      // Step E: Priority 5 - Saved search fallback (Smart Collection)
      if (!collectionChecked && (rawItems == null || rawItems.length === 0)) {
        const savedSearch = zp?.getSelectedSavedSearch?.();
        if (savedSearch && typeof savedSearch.search === 'function') {
          try {
            const searchItemIDs = await savedSearch.search();
            if (Array.isArray(searchItemIDs)) {
              collectionChecked = true;
              rawItems = z?.Items?.getAsync ? await z.Items.getAsync(searchItemIDs) : searchItemIDs;
            }
          } catch {}
        }
      }

      // Step F: Priority 6 - Library root fallback (ONLY when no specific collection or virtual row was checked)
      if (rawItems == null && !collectionChecked) {
        const libraryID = zp?.getSelectedLibraryID?.() || z?.Libraries?.userLibraryID;
        if (z?.Items?.getAll) {
          try {
            const allRes = libraryID ? z.Items.getAll(libraryID, true, false) : z.Items.getAll();
            const resolved = allRes instanceof Promise ? await allRes : allRes;
            if (Array.isArray(resolved) && resolved.length > 0) {
              rawItems = resolved;
            }
          } catch {}
        }
        if (rawItems == null && z?.Search && libraryID) {
          try {
            const s = new z.Search();
            s.libraryID = libraryID;
            s.addCondition('noChildren', 'true');
            const itemIDs = await s.search();
            if (Array.isArray(itemIDs) && itemIDs.length > 0) {
              rawItems = z.Items?.getAsync ? await z.Items.getAsync(itemIDs) : itemIDs;
            }
          } catch {}
        }
      }
    } catch {
      rawItems = [];
    }

    // Ensure rawItems is awaited if it is a Promise, and strictly an Array
    if (rawItems instanceof Promise) {
      try {
        rawItems = await rawItems;
      } catch {
        rawItems = [];
      }
    }
    if (!Array.isArray(rawItems)) {
      rawItems = [];
    }

    // Abort check: if a new reload call was issued, abort immediately before updating state
    if (signal.aborted) return [];

    // Step G: Asynchronously load any numeric ID primitives into full Zotero.Item instances
    try {
      const numericIds = rawItems.filter((it: any) => typeof it === 'number' || typeof it === 'string').map(Number);
      if (numericIds.length > 0 && z?.Items?.getAsync) {
        try {
          const loaded = await z.Items.getAsync(numericIds);
          if (Array.isArray(loaded)) {
            const loadedMap = new Map<number, any>();
            for (const item of loaded) {
              if (item?.id) loadedMap.set(item.id, item);
            }
            rawItems = rawItems.map((it: any) => {
              if (typeof it === 'number' || typeof it === 'string') {
                return loadedMap.get(Number(it)) || it;
              }
              return it;
            });
          }
        } catch {
          // Ignore
        }
      }
    } catch {
      // Ignore
    }

    if (signal.aborted) return [];

    // Resolve all items to objects before loading primaryData/itemData and filtering
    const candidateItems = (rawItems || []).map((it: any) => {
      if (typeof it === 'number' || typeof it === 'string') {
        try {
          return z?.Items?.get ? z.Items.get(Number(it)) : null;
        } catch {
          return null;
        }
      }
      return it;
    }).filter(Boolean);

    // Ensure item data (primaryData, itemData, creators, tags) is loaded BEFORE calling isTopLevelItem / isAttachment
    if (candidateItems.length > 0) {
      try {
        await Promise.race([
          (async () => {
            if (z?.Items?.loadDataTypes) {
              try {
                await z.Items.loadDataTypes(candidateItems, ['primaryData', 'itemData', 'creators', 'tags']);
              } catch {
                try {
                  await z.Items.loadDataTypes(candidateItems);
                } catch {}
              }
            }
            const itemsNeedingLoad = candidateItems.filter(
              (it: any) => it && (typeof it.loadAllData === 'function' || typeof it.loadDataType === 'function')
            );
            if (itemsNeedingLoad.length > 0) {
              await Promise.all(
                itemsNeedingLoad.map(async (it: any) => {
                  try {
                    if (typeof it.loadAllData === 'function') {
                      await it.loadAllData();
                    } else if (typeof it.loadDataType === 'function') {
                      await it.loadDataType('primaryData');
                    }
                  } catch {}
                })
              );
            }
          })(),
          new Promise((resolve) => setTimeout(resolve, 800))
        ]);
      } catch {}
    }

    if (signal.aborted) return [];

    // Build index of candidate item IDs to distinguish true child attachments from standalone items
    const candidateIdSet = new Set<number>();
    for (const c of candidateItems) {
      const cid = c?.id != null ? Number(c.id) : (c?.itemID != null ? Number(c.itemID) : null);
      if (cid != null && !isNaN(cid)) candidateIdSet.add(cid);
    }

    // Filter to valid displayable paper items, standalone notes, and standalone attachments
    const validItems = candidateItems.filter((it: any) => {
      if (!it) return false;

      // Exclude soft-deleted (trashed) items everywhere except inside Trash view
      const isDeleted =
        Boolean(it.deleted) || (typeof it.isDeleted === 'function' && Boolean(it.isDeleted()));
      if (!isTrashView && isDeleted) return false;
      if (isTrashView && !isDeleted) return false;

      // Annotations are never standalone paper cards
      if (typeof it.isAnnotation === 'function' && it.isAnnotation()) return false;

      // Check if this item is a true child of another item already present in candidate items
      let parentId: number | null = null;
      try {
        if (it.parentItemID != null && !isNaN(Number(it.parentItemID))) {
          parentId = Number(it.parentItemID);
        } else if (it.parentID != null && !isNaN(Number(it.parentID))) {
          parentId = Number(it.parentID);
        }
      } catch {}

      const hasParentInList = Boolean(parentId && candidateIdSet.has(parentId));

      // Attachments: Child attachments whose parent is in the list (or exists live in Zotero) are excluded outside Trash,
      // while top-level standalone PDFs and orphaned legacy PDFs (missing/deleted parent) are displayed
      if (typeof it.isAttachment === 'function' && it.isAttachment()) {
        if (hasParentInList) return false;
        if (!isTrashView && parentId && z?.Items?.get) {
          try {
            const parentItem = z.Items.get(parentId);
            if (parentItem && typeof parentItem === 'object' && parentItem.deleted !== true) {
              return false;
            }
          } catch {}
        }
        return Boolean(it.id);
      }

      // Notes: Child notes of existing items are excluded, standalone notes are displayed
      if (typeof it.isNote === 'function' && it.isNote()) {
        if (hasParentInList) return false;
        let isTop = true;
        try {
          isTop = typeof it.isTopLevelItem === 'function' ? it.isTopLevelItem() : (!parentId && !it.parentKey);
        } catch {
          isTop = !parentId;
        }
        return Boolean(it.id) && isTop;
      }

      // Regular items (journalArticle, book, document, etc.)
      if (typeof it.isRegularItem === 'function') {
        if (it.isRegularItem()) return true;
      }

      // If it is in candidateItems and not a child of another item in this collection, display it!
      if (hasParentInList) return false;
      return Boolean(it.id);
    });

    // Safely extract paper card data per item; individual item failures never blank the folder
    const result: PaperCardData[] = [];
    for (const it of validItems) {
      if (!it) continue;
      try {
        const card = extractPaperCardData(it);
        if (card && card.id) {
          result.push(card);
        }
      } catch {
        try {
          const fallbackTitle =
            it.getField?.('title') ||
            it.getDisplayTitle?.() ||
            it.attachmentFilename ||
            it.title ||
            'Untitled';
          const cleanTitle = String(fallbackTitle).trim().replace(/\.[^.]+$/, '');
          result.push({
            id: it.id || 0,
            key: it.key || `KEY_${it.id || 0}`,
            title: cleanTitle || 'Untitled',
            authorText: 'Unknown Author',
            citationText: cleanTitle || 'Untitled',
            itemType: it.itemType || 'journalArticle',
            year: '',
            publicationTitle: '',
            notePreview: '',
            readStatus: 'unread',
            hasPdf: Boolean(it.isAttachment?.()),
            pdfResolved: Boolean(it.isAttachment?.()),
            tags: [],
            colorTags: []
          });
        } catch {}
      }
    }

    return result;
  }
}

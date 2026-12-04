import { describe, it, expect, vi } from 'vitest';
import { CollectionFetcher, getCollectionItemIDsRecursively } from '../src/sync/collection/collection-fetcher';

describe('CollectionFetcher & Hidden Table Parity', () => {
  it('should fetch collection items from selectedCol when itemsView is hidden (rowCount 0)', async () => {
    const mockItems = [
      { id: 9, isRegularItem: () => true, isAttachment: () => false, isAnnotation: () => false, isNote: () => false, getField: (f: string) => f === 'title' ? 'MATLAB for Psychologists' : '' },
      { id: 10, isRegularItem: () => true, isAttachment: () => false, isAnnotation: () => false, isNote: () => false, getField: (f: string) => f === 'title' ? 'THEORETICAL NEUROSCIENCE' : '' },
      { id: 11, isRegularItem: () => false, isAttachment: () => true, isAnnotation: () => false, isNote: () => false, parentItemID: null, getField: (f: string) => f === 'title' ? 'Computational Cognitive Neuroscience' : '' },
      { id: 14, isRegularItem: () => true, isAttachment: () => false, isAnnotation: () => false, isNote: () => false, getField: (f: string) => f === 'title' ? 'Cognitive neuroscience: the biology of the mind' : '' },
      { id: 1004, isRegularItem: () => true, isAttachment: () => false, isAnnotation: () => false, isNote: () => false, getField: (f: string) => f === 'title' ? 'Introduction to Psychtoolbox-3' : '' }
    ];

    const mockCollection = {
      id: 1,
      name: 'Textbook',
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => asIDs ? [9, 10, 11, 14, 1004] : mockItems)
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: {
          rowCount: 0,
          getSortedItems: vi.fn(() => [])
        },
        getSelectedCollections: vi.fn(() => [mockCollection]),
        getSelectedCollection: vi.fn(() => mockCollection)
      },
      Zotero: {
        Items: {
          getAsync: vi.fn(async (ids) => ids.map((id: number) => mockItems.find((it) => it.id === id))),
          get: vi.fn((id) => mockItems.find((it) => it.id === id))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const abortCtrl = new AbortController();
    const result = await fetcher.fetchCollectionItems(abortCtrl.signal);

    expect(result.length).toBe(5);
    expect(result.map((r) => r.title)).toContain('MATLAB for Psychologists');
    expect(result.map((r) => r.title)).toContain('Computational Cognitive Neuroscience');
    expect(result.map((r) => r.title)).toContain('Cognitive neuroscience: the biology of the mind');
  });

  it('should not dump entire library when selected collection is legitimately empty', async () => {
    const mockEmptyCollection = {
      id: 99,
      name: 'Empty Folder',
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => asIDs ? [] : [])
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: {
          rowCount: 0,
          getSortedItems: vi.fn(() => [])
        },
        getSelectedCollections: vi.fn(() => [mockEmptyCollection]),
        getSelectedCollection: vi.fn(() => mockEmptyCollection)
      },
      Zotero: {
        Items: {
          getAll: vi.fn(() => [{ id: 1, getField: () => 'Should not be returned' }]),
          getAsync: vi.fn(async () => [])
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const abortCtrl = new AbortController();
    const result = await fetcher.fetchCollectionItems(abortCtrl.signal);

    expect(result.length).toBe(0);
    expect(mockWin.Zotero.Items.getAll).not.toHaveBeenCalled();
  });

  it('should recursively load items from subcollections when parent folder is selected', async () => {
    const subCol1 = {
      id: 101,
      name: 'Assignments',
      getChildItems: vi.fn(() => [201, 202]),
      getChildCollections: vi.fn(() => [])
    };
    const subCol2 = {
      id: 102,
      name: 'lab meeting',
      getChildItems: vi.fn(() => [301]),
      getChildCollections: vi.fn(() => [])
    };
    const parentCol = {
      id: 100,
      name: '석사',
      libraryID: 1,
      getChildItems: vi.fn(() => [1010]), // 1 direct item
      getChildCollections: vi.fn(() => [subCol1, subCol2]) // 2 subcollections
    };

    const mockAllItems: Record<number, any> = {
      1010: { id: 1010, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Parent Direct Paper' : '' },
      201: { id: 201, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Assignment Paper 1' : '' },
      202: { id: 202, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Assignment Paper 2' : '' },
      301: { id: 301, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Lab Meeting Paper' : '' }
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [parentCol]),
        getSelectedCollection: vi.fn(() => parentCol)
      },
      Zotero: {
        Prefs: { get: vi.fn(() => true) },
        Items: {
          getAsync: vi.fn(async (ids) => ids.map((id: number) => mockAllItems[id])),
          get: vi.fn((id: number) => mockAllItems[id])
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(4);
    const titles = result.map((r) => r.title);
    expect(titles).toContain('Parent Direct Paper');
    expect(titles).toContain('Assignment Paper 1');
    expect(titles).toContain('Assignment Paper 2');
    expect(titles).toContain('Lab Meeting Paper');
  });

  it('should support virtual collections like Recently Read via treeRow.getItems()', async () => {
    const recentItems = [
      { id: 501, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Recently Read Paper 1' : '' },
      { id: 502, isRegularItem: () => true, getField: (f: string) => f === 'title' ? 'Recently Read Paper 2' : '' }
    ];

    const mockTreeRow = {
      name: 'Recently Read',
      type: 'recently-read',
      getItems: vi.fn(async () => [501, 502])
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => []),
        getCollectionTreeRow: vi.fn(() => mockTreeRow)
      },
      Zotero: {
        Items: {
          getAsync: vi.fn(async (ids) => ids.map((id: number) => recentItems.find((it) => it.id === id))),
          get: vi.fn((id: number) => recentItems.find((it) => it.id === id))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(2);
    expect(result[0].title).toBe('Recently Read Paper 1');
    expect(result[1].title).toBe('Recently Read Paper 2');
  });

  it('should gracefully handle corrupt item data without blanking out the rest of the folder', async () => {
    const corruptItem = {
      id: 9999,
      isRegularItem: () => true,
      getCreators: () => [{ lastName: null, firstName: undefined } as any],
      getField: () => { throw new Error('Simulated database corruption'); },
      getTags: () => [null as any]
    };
    const healthyItem = {
      id: 8888,
      isRegularItem: () => true,
      getField: (f: string) => f === 'title' ? 'Healthy Paper' : '2026',
      getCreators: () => [{ lastName: 'Smith', firstName: 'John' }],
      getTags: () => [{ tag: 'neuroscience' }]
    };

    const mockCollection = {
      id: 77,
      name: 'Mixed Collection',
      libraryID: 1,
      getChildItems: vi.fn(() => [9999, 8888])
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [mockCollection])
      },
      Zotero: {
        Items: {
          getAsync: vi.fn(async (ids) => ids.map((id: number) => id === 9999 ? corruptItem : healthyItem)),
          get: vi.fn((id: number) => id === 9999 ? corruptItem : healthyItem)
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    // Both items should be returned; the corrupt one falls back safely instead of killing the whole folder
    expect(result.length).toBe(2);
    expect(result.some((r) => r.title === 'Healthy Paper')).toBe(true);
  });

  it('should recursively load 73 items via Zotero.Collections.getByLibrary BFS hierarchy when subcollections do not have getChildCollections', async () => {
    // Parent collection has 4 direct items, and 2 subcollections (AI with 35 items, Memory with 34 items -> total 73)
    const parentCol = {
      id: 500,
      name: 'personal inter...',
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => asIDs ? [1, 2, 3, 4] : [])
    };

    const subColAI = {
      id: 501,
      parentID: 500,
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => asIDs ? Array.from({ length: 35 }, (_, i) => 100 + i) : [])
    };

    const subColMemory = {
      id: 502,
      parentID: 500,
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => asIDs ? Array.from({ length: 34 }, (_, i) => 200 + i) : [])
    };

    const allItems: Record<number, any> = {};
    for (let i = 1; i <= 4; i++) {
      allItems[i] = { id: i, isRegularItem: () => true, getField: () => `Root Paper ${i}` };
    }
    for (let i = 0; i < 35; i++) {
      allItems[100 + i] = { id: 100 + i, isRegularItem: () => true, getField: () => `AI Paper ${i}` };
    }
    for (let i = 0; i < 34; i++) {
      allItems[200 + i] = { id: 200 + i, isRegularItem: () => true, getField: () => `Memory Paper ${i}` };
    }

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [parentCol]),
        getSelectedCollection: vi.fn(() => parentCol)
      },
      Zotero: {
        Prefs: { get: vi.fn(() => true) },
        Collections: {
          getByLibrary: vi.fn(() => [parentCol, subColAI, subColMemory]),
          get: vi.fn((id: number) => [parentCol, subColAI, subColMemory].find((c) => c.id === id))
        },
        Items: {
          getAsync: vi.fn(async (ids: number[]) => ids.map((id) => allItems[id]).filter(Boolean)),
          get: vi.fn((id: number) => allItems[id])
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(73);
    expect(result.filter((r) => r.title.startsWith('Root Paper')).length).toBe(4);
    expect(result.filter((r) => r.title.startsWith('AI Paper')).length).toBe(35);
    expect(result.filter((r) => r.title.startsWith('Memory Paper')).length).toBe(34);
  });

  it('should cleanly load and display standalone KCI PDF attachments without title metadata', async () => {
    const kciAttachment = {
      id: 1018,
      key: 'KCI1018',
      isRegularItem: () => false,
      isAttachment: () => true,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => true,
      parentItemID: null,
      parentKey: null,
      attachmentContentType: 'application/pdf',
      attachmentFilename: 'KCI_FI001283608.pdf',
      getDisplayTitle: () => '',
      getField: (f: string) => '', // No title in itemData
      getCreators: () => [],
      getTags: () => [{ tag: 'KCI' }]
    };

    const regularPaper = {
      id: 1016,
      key: 'FED2020',
      isRegularItem: () => true,
      isAttachment: () => false,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => true,
      getField: (f: string) => (f === 'title' ? 'Lack of selectivity for syntax relative to word meanings' : f === 'date' ? '2020' : ''),
      getCreators: () => [{ lastName: 'Fedorenko' }]
    };

    const mockCollection = {
      id: 14,
      name: 'lanuage&cognitive&linguist',
      getChildItems: vi.fn((asIDs) => asIDs ? [1016, 1018] : [regularPaper, kciAttachment])
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [mockCollection]),
        getSelectedCollection: vi.fn(() => mockCollection)
      },
      Zotero: {
        Prefs: { get: vi.fn(() => true) },
        Items: {
          getAsync: vi.fn(async (ids: number[]) => [regularPaper, kciAttachment]),
          get: vi.fn((id: number) => id === 1018 ? kciAttachment : regularPaper)
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(2);
    const kciCard = result.find((r) => r.id === 1018);
    expect(kciCard).toBeDefined();
    expect(kciCard?.title).toBe('KCI_FI001283608');
    expect(kciCard?.hasPdf).toBe(true);
    expect(kciCard?.itemType).toBe('attachment');
  });

  it('should not lose unloaded legacy standalone PDFs when col.getChildItems(true) maps unloaded items to undefined', async () => {
    const legacyPdf = {
      id: 2001,
      key: 'SHJ1961',
      isRegularItem: () => false,
      isAttachment: () => true,
      isFileAttachment: () => true,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => true,
      parentItemID: null,
      parentKey: false,
      attachmentContentType: 'application/x-pdf', // Legacy MIME type
      attachmentFilename: 'Learning and memorization of classifications', // No .pdf extension
      getDisplayTitle: () => 'Learning and memorization of classifications',
      getField: (f: string) => (f === 'title' ? 'Learning and memorization of classifications' : ''),
      getCreators: () => [],
      getTags: () => []
    };

    const regularItems = Array.from({ length: 6 }, (_, idx) => ({
      id: 2002 + idx,
      key: `REG_${idx}`,
      isRegularItem: () => true,
      isAttachment: () => false,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => true,
      getField: (f: string) => (f === 'title' ? `Modern Paper ${idx + 1}` : '2026'),
      getCreators: () => [{ lastName: `Author${idx}` }],
      getTags: () => []
    }));

    const allMap = new Map<number, any>([
      [2001, legacyPdf],
      ...regularItems.map((it) => [it.id, it] as [number, any])
    ]);

    // Simulate Zotero's getChildItems(true) returning undefined for unloaded item 2001,
    // while _childItems Set holds all 7 IDs
    const mockStudyCol = {
      id: 55,
      name: 'study',
      libraryID: 1,
      _childItems: new Set([2001, 2002, 2003, 2004, 2005, 2006, 2007]),
      getChildItems: vi.fn((asIDs) =>
        asIDs ? [undefined, 2002, 2003, 2004, 2005, 2006, 2007] : regularItems
      )
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [mockStudyCol]),
        getSelectedCollection: vi.fn(() => mockStudyCol)
      },
      Zotero: {
        Prefs: { get: vi.fn(() => true) },
        Items: {
          getAsync: vi.fn(async (ids: number[]) => ids.map((id) => allMap.get(id)).filter(Boolean)),
          get: vi.fn((id: number) => allMap.get(id))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(7);
    const legacyCard = result.find((r) => r.id === 2001);
    expect(legacyCard).toBeDefined();
    expect(legacyCard?.title).toBe('Learning and memorization of classifications');
    expect(legacyCard?.hasPdf).toBe(true);
  });

  it('reliably displays legacy paper when parentKey or parentID points to a deleted/missing parent not in the collection', async () => {
    // Item has dangling parentID 99999 (not in collection)
    const orphanedPdf = {
      id: 3001,
      key: 'ORPHAN1',
      parentItemID: 99999,
      parentKey: 'DANGLING_KEY',
      isRegularItem: () => false,
      isAttachment: () => true,
      isFileAttachment: () => true,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => false, // Zotero returns false due to parentKey
      attachmentFilename: 'Learning and memorization of classifications.pdf',
      getDisplayTitle: () => 'Learning and memorization of classifications',
      getField: (f: string) => (f === 'title' ? 'Learning and memorization of classifications' : ''),
      getCreators: () => [],
      getTags: () => []
    };

    const regularItem = {
      id: 3002,
      key: 'REG_3002',
      isRegularItem: () => true,
      isAttachment: () => false,
      isAnnotation: () => false,
      isNote: () => false,
      isTopLevelItem: () => true,
      getField: (f: string) => (f === 'title' ? 'Movie viewing elicits rich and reliable brain state dynamics' : '2020'),
      getCreators: () => [{ lastName: 'Meer' }],
      getTags: () => []
    };

    const allMap = new Map<number, any>([
      [3001, orphanedPdf],
      [3002, regularItem]
    ]);

    const mockCol = {
      id: 77,
      name: 'study',
      libraryID: 1,
      _childItems: new Set([3001, 3002]),
      getChildItems: vi.fn((asIDs) => (asIDs ? [3001, 3002] : [orphanedPdf, regularItem]))
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [mockCol]),
        getSelectedCollection: vi.fn(() => mockCol)
      },
      Zotero: {
        Prefs: { get: vi.fn(() => true) },
        Items: {
          getAsync: vi.fn(async (ids: number[]) => ids.map((id) => allMap.get(id)).filter(Boolean)),
          get: vi.fn((id: number) => allMap.get(id))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.length).toBe(2);
    const orphanCard = result.find((r) => r.id === 3001);
    expect(orphanCard).toBeDefined();
    expect(orphanCard?.title).toBe('Learning and memorization of classifications');
    expect(orphanCard?.hasPdf).toBe(true);
  });

  it('uses ZoteroPane.itemsView as primary source of truth (exact membership & sort order) and excludes ghost items', async () => {
    const itemP = { id: 10, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Predictive spatial working memory' : '2010') };
    const itemT = { id: 11, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Testing assumptions of statistical learning' : '2009') };
    const itemGuide = { id: 12, isRegularItem: () => false, isAttachment: () => true, parentItemID: null, getField: (f: string) => (f === 'title' ? '스터디 서식 가이드' : '') };
    const ghostItem = { id: 99, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Category Learning Selectively Enhances' : '2024') };

    const mockCol = {
      id: 42,
      name: '신입생 스터디',
      libraryID: 1,
      _childItems: new Set([11, 12, 10, 99]),
      getChildItems: vi.fn((asIDs) => (asIDs ? [11, 12, 10, 99] : [itemT, itemGuide, itemP, ghostItem]))
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: {
          _collectionTreeRow: { id: 'C42', ref: { id: 42 } },
          rowCount: 3,
          getSortedItems: vi.fn(() => [itemP, itemT, itemGuide])
        },
        getSelectedCollections: vi.fn(() => [mockCol]),
        getSelectedCollection: vi.fn(() => mockCol)
      },
      Zotero: {
        Items: {
          getAsync: vi.fn(async (ids: number[]) =>
            ids.map((id) => [itemP, itemT, itemGuide, ghostItem].find((it) => it.id === id)).filter(Boolean)
          ),
          get: vi.fn((id: number) => [itemP, itemT, itemGuide, ghostItem].find((it) => it.id === id))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    // Exact native itemsView membership and Title sort order; ghost item 99 is excluded
    expect(result.map((r) => r.id)).toEqual([10, 11, 12]);
  });

  it('ignores stale itemsView when _collectionTreeRow points to a different collection during switch', async () => {
    const oldItem = { id: 1, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Old Collection Item' : '') };
    const newItem = { id: 2, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'New Collection Item' : '') };

    const newCol = {
      id: 200,
      name: 'New Folder',
      libraryID: 1,
      getChildItems: vi.fn((asIDs) => (asIDs ? [2] : [newItem]))
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: {
          _collectionTreeRow: { id: 'C100', ref: { id: 100 } },
          rowCount: 1,
          getSortedItems: vi.fn(() => [oldItem])
        },
        getSelectedCollections: vi.fn(() => [newCol]),
        getSelectedCollection: vi.fn(() => newCol)
      },
      Zotero: {
        Items: {
          getAsync: vi.fn(async () => [newItem]),
          get: vi.fn((id: number) => (id === 2 ? newItem : oldItem))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.map((r) => r.id)).toEqual([2]);
  });

  it('treats SQLite collectionItems as authoritative over stale _childItems when itemsView is empty', async () => {
    const realItem = { id: 10, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Real Paper' : '') };
    const staleGhost = { id: 99, isRegularItem: () => true, getField: (f: string) => (f === 'title' ? 'Removed Ghost Paper' : '') };

    const mockCol = {
      id: 42,
      name: '신입생 스터디',
      libraryID: 1,
      _childItems: new Set([10, 99]),
      getChildItems: vi.fn((asIDs) => (asIDs ? [10, 99] : [realItem, staleGhost]))
    };

    const mockWin = {
      ZoteroPane: {
        itemsView: { rowCount: 0, getSortedItems: vi.fn(() => []) },
        getSelectedCollections: vi.fn(() => [mockCol]),
        getSelectedCollection: vi.fn(() => mockCol)
      },
      Zotero: {
        DB: {
          columnQueryAsync: vi.fn(async () => [10])
        },
        Items: {
          getAsync: vi.fn(async (ids: number[]) => ids.map((id) => (id === 10 ? realItem : staleGhost))),
          get: vi.fn((id: number) => (id === 10 ? realItem : staleGhost))
        }
      }
    };

    const fetcher = new CollectionFetcher(mockWin);
    const result = await fetcher.fetchCollectionItems(new AbortController().signal);

    expect(result.map((r) => r.id)).toEqual([10]);
  });

  it('defaults recursiveCollections to false when Zotero.Prefs is unset', async () => {
    const subCol = {
      id: 501,
      name: 'Sub',
      getChildItems: vi.fn(() => [201]),
      getChildCollections: vi.fn(() => [])
    };
    const parentCol = {
      id: 500,
      name: 'Parent',
      libraryID: 1,
      getChildItems: vi.fn(() => [101]),
      getChildCollections: vi.fn(() => [subCol])
    };

    const ids = await getCollectionItemIDsRecursively(parentCol, {});
    expect(ids).toEqual([101]);
  });
});

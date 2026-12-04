import { PaperCardData, IThumbnailCacheManager } from '../types';
import {
  renderPdfThumbnail,
  renderPdfPage,
  getPdfPageInfo,
  evictPdfSession,
  clearPdfSessionPool,
  generateTypographyFallbackCover
} from './pdf-thumbnail-service';

declare const IOUtils: any;
declare const PathUtils: any;
declare const Zotero: any;

export interface PdfPageRenderResult {
  url: string;
  totalPages: number;
  actualPageNumber: number;
}

export class ThumbnailCacheManager implements IThumbnailCacheManager {
  private memoryCache = new Map<string, string>(); // Page 1 cover cacheKey -> objectURL
  private lruKeys: string[] = [];
  private maxMemoryEntries = 150;
  private pageMemoryCache = new Map<string, string>(); // Page > 1 `${cacheKey}_p${n}` -> objectURL
  private pageLruKeys: string[] = [];
  private maxPageMemoryEntries = 40;
  private pendingRenders = new Map<string, { promise: Promise<string>; signal?: AbortSignal }>();
  private pendingPageRenders = new Map<string, Promise<PdfPageRenderResult>>();
  private pageCountMap = new Map<string, { totalPages: number; pageOffset: number }>();
  private refreshGen = new Map<string, number>();
  private clearGeneration = 0;
  private managedUrls = new Set<string>();
  private liveUrls = new Set<string>();
  private fallbackUrls = new Set<string>();
  private maxFallbackUrls = 100;
  private maxConcurrency = 3;
  private currentActive = 0;
  private taskQueue: Array<{
    run: () => void;
    cancel: () => void;
    priority: 'high' | 'normal';
  }> = [];

  constructor() {}

  public getCacheDirectory(): string {
    let profile = '';
    if (typeof Zotero !== 'undefined' && Zotero.Profile?.dir) {
      profile = Zotero.Profile.dir;
    } else if (typeof PathUtils !== 'undefined' && (PathUtils as any).profileDir) {
      profile = (PathUtils as any).profileDir;
    } else if (typeof PathUtils !== 'undefined' && (PathUtils as any).tempDir) {
      profile = (PathUtils as any).tempDir;
    } else {
      profile = '/tmp/zotero';
    }
    try {
      return typeof PathUtils !== 'undefined' && typeof PathUtils.join === 'function'
        ? PathUtils.join(profile, 'cache', 'covergrid')
        : `${profile}/cache/covergrid`;
    } catch {
      return `${profile}/cache/covergrid`;
    }
  }

  private async ensureCacheDirectory(): Promise<string | null> {
    try {
      const dir = this.getCacheDirectory();
      if (typeof IOUtils !== 'undefined') {
        await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
      }
      return dir;
    } catch {
      return null;
    }
  }

  private isSplashDetectEnabled(): boolean {
    try {
      if (typeof Zotero !== 'undefined' && Zotero.Prefs?.get) {
        const pref = Zotero.Prefs.get('extensions.zotero.covergrid.splashDetect', true);
        if (pref === false) return false;
      }
    } catch {}
    return true;
  }

  private detectImageMimeType(bytes: Uint8Array): string {
    if (bytes && bytes.length >= 4) {
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
      }
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return 'image/png';
      }
    }
    return 'image/webp';
  }

  private getDiskCachePath(
    cacheDir: string,
    key: string,
    mtime: string | number,
    splashEnabled = this.isSplashDetectEnabled()
  ): string {
    const safeKey = String(key).replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeMtime = String(mtime).replace(/[^a-zA-Z0-9_-]/g, '_');
    const splashSuffix = splashEnabled ? '' : '_nosplash';
    const filename = `${safeKey}_${safeMtime}${splashSuffix}_v6.webp`;
    return typeof PathUtils !== 'undefined' && typeof PathUtils.join === 'function'
      ? PathUtils.join(cacheDir, filename)
      : `${cacheDir}/${filename}`;
  }

  private revokeUrlSafe(url: string | undefined): void {
    if (!url) return;
    this.liveUrls.delete(url);
    this.managedUrls.add(url);
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  }

  private recordLruEntry(
    cache: Map<string, string>,
    lru: string[],
    maxEntries: number,
    key: string,
    url: string
  ): void {
    const prevUrl = cache.get(key);
    if (prevUrl && prevUrl !== url) {
      this.revokeUrlSafe(prevUrl);
    }
    this.managedUrls.add(url);
    this.liveUrls.add(url);
    cache.set(key, url);
    const idx = lru.indexOf(key);
    if (idx !== -1) {
      lru.splice(idx, 1);
    }
    lru.push(key);

    if (lru.length > maxEntries) {
      const oldestKey = lru.shift();
      if (oldestKey) {
        this.revokeUrlSafe(cache.get(oldestKey));
        cache.delete(oldestKey);
      }
    }
  }

  private recordFallbackUrl(url: string): void {
    this.managedUrls.add(url);
    this.liveUrls.add(url);
    this.fallbackUrls.add(url);
    if (this.fallbackUrls.size > this.maxFallbackUrls) {
      const oldest = this.fallbackUrls.values().next().value;
      if (oldest) {
        this.fallbackUrls.delete(oldest);
        this.revokeUrlSafe(oldest);
      }
    }
  }

  private recordLruAccess(key: string, url: string) {
    this.recordLruEntry(this.memoryCache, this.lruKeys, this.maxMemoryEntries, key, url);
  }

  private recordPageLruAccess(key: string, url: string) {
    this.recordLruEntry(this.pageMemoryCache, this.pageLruKeys, this.maxPageMemoryEntries, key, url);
  }

  private evictMatchingEntries(
    cache: Map<string, string>,
    lru: string[],
    predicate: (entryKey: string) => boolean
  ): void {
    for (const entryKey of Array.from(cache.keys())) {
      if (!predicate(entryKey)) continue;
      this.revokeUrlSafe(cache.get(entryKey));
      cache.delete(entryKey);
      const lruIdx = lru.indexOf(entryKey);
      if (lruIdx !== -1) {
        lru.splice(lruIdx, 1);
      }
    }
  }

  public isUrlRevoked(url: string | undefined): boolean {
    return Boolean(url && this.managedUrls.has(url) && !this.liveUrls.has(url));
  }

  public isCachedCoverUrlLive(url: string): boolean {
    return !this.isUrlRevoked(url);
  }

  private enqueue<T>(
    task: () => Promise<T>,
    options?: { signal?: AbortSignal; priority?: 'high' | 'normal' }
  ): Promise<T> {
    const signal = options?.signal;
    const priority = options?.priority || 'normal';
    if (signal?.aborted) {
      return Promise.reject(new Error('Thumbnail task aborted'));
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let onAbort: (() => void) | null = null;

      const cleanupAbortListener = () => {
        if (onAbort && signal && typeof signal.removeEventListener === 'function') {
          try {
            signal.removeEventListener('abort', onAbort);
          } catch {}
        }
        onAbort = null;
      };

      const entry = {
        priority,
        cancel: () => {
          if (settled) return;
          settled = true;
          cleanupAbortListener();
          reject(new Error('Thumbnail task aborted'));
        },
        run: async () => {
          if (settled) return;
          cleanupAbortListener();
          if (signal?.aborted) {
            settled = true;
            reject(new Error('Thumbnail task aborted'));
            return;
          }
          this.currentActive++;
          try {
            const res = await task();
            if (!settled) {
              settled = true;
              resolve(res);
            }
          } catch (err) {
            if (!settled) {
              settled = true;
              reject(err);
            }
          } finally {
            this.currentActive--;
            if (this.taskQueue.length > 0) {
              const next = this.taskQueue.shift();
              next?.run();
            }
          }
        }
      };

      if (this.currentActive < this.maxConcurrency) {
        void entry.run();
      } else {
        if (priority === 'high') {
          this.taskQueue.unshift(entry);
        } else {
          this.taskQueue.push(entry);
        }
        if (signal && typeof signal.addEventListener === 'function') {
          onAbort = () => {
            const idx = this.taskQueue.indexOf(entry);
            if (idx !== -1) {
              this.taskQueue.splice(idx, 1);
            }
            entry.cancel();
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }
    });
  }

  private getCacheIdentity(item: any, attachment?: any) {
    const libPrefix = item?.libraryID != null ? `L${item.libraryID}_` : '';
    const attSuffix = attachment?.key ? `_${attachment.key}` : '';
    const key = `${libPrefix}${item.key || String(item.id)}${attSuffix}`;
    const mtime = attachment?.mtime || attachment?.dateModified || item?.dateModified || 0;
    const splashEnabled = this.isSplashDetectEnabled();
    const cacheKey = splashEnabled ? `${key}_${mtime}` : `${key}_${mtime}_nosplash`;
    return { key, mtime, cacheKey, splashEnabled };
  }

  private buildFallbackCardData(item: any, cardData?: Partial<PaperCardData>): Partial<PaperCardData> {
    if (cardData) return cardData;
    let title = 'Untitled';
    let authorText = 'Author';
    let year = '';
    try {
      title = item.getField?.('title') || item.title || 'Untitled';
    } catch {}
    try {
      authorText = item.getCreators?.()?.[0]?.lastName || 'Author';
    } catch {}
    try {
      const d = item.getField?.('date') || item.year || '';
      const m = String(d).match(/\b\d{4}\b/);
      year = m ? m[0] : String(d);
    } catch {}
    return {
      title,
      authorText,
      year,
      itemType: item.itemType || 'journalArticle'
    };
  }

  private async resolvePdfPathFromAttachment(
    attachment: any
  ): Promise<{ pdfPath: string | null; isPdf: boolean }> {
    let pdfPath: string | null = null;
    try {
      if (typeof attachment?.getFilePathAsync === 'function') {
        pdfPath = await attachment.getFilePathAsync();
      } else if (typeof attachment?.getFilePath === 'function') {
        pdfPath = attachment.getFilePath();
      } else if (attachment?.getFile) {
        pdfPath = attachment.getFile()?.path || null;
      } else if (typeof attachment?.path === 'string') {
        pdfPath = attachment.path;
      }
    } catch {
      // Ignore path resolution error
    }

    let filenameOrPath = '';
    try {
      filenameOrPath = String(
        pdfPath ||
          attachment?.attachmentFilename ||
          attachment?.attachmentPath ||
          ''
      ).toLowerCase();
    } catch {
      filenameOrPath = String(pdfPath || '').toLowerCase();
    }
    const contentType = String(attachment?.attachmentContentType || '').toLowerCase();
    const isPdf = Boolean(
      attachment?.isPDFAttachment?.() ||
        contentType.includes('pdf') ||
        filenameOrPath.endsWith('.pdf')
    );

    return { pdfPath, isPdf };
  }

  public async getPdfPageCount(
    item: any,
    attachment?: any
  ): Promise<{ totalPages: number; pageOffset: number }> {
    const { cacheKey } = this.getCacheIdentity(item, attachment);
    const cached = this.pageCountMap.get(cacheKey);
    if (cached && cached.totalPages > 0) {
      return cached;
    }

    const { pdfPath, isPdf } = await this.resolvePdfPathFromAttachment(attachment);
    if (!pdfPath || !isPdf) {
      return { totalPages: 0, pageOffset: 0 };
    }

    const info = await getPdfPageInfo(pdfPath);
    if (info.totalPages > 0) {
      this.pageCountMap.set(cacheKey, info);
    }
    return info;
  }

  public async getThumbnail(
    item: any,
    attachment?: any,
    cardData?: Partial<PaperCardData>,
    options?: { signal?: AbortSignal; priority?: 'high' | 'normal' }
  ): Promise<string> {
    const { key, mtime, cacheKey, splashEnabled } = this.getCacheIdentity(item, attachment);

    // 1. Check in-memory cache
    if (this.memoryCache.has(cacheKey)) {
      const cached = this.memoryCache.get(cacheKey)!;
      this.recordLruAccess(cacheKey, cached);
      return cached;
    }

    // 2. Check deduplication for pending renders (never reuse an already-aborted or differently-abortable render)
    const signal = options?.signal;
    const existingPending = this.pendingRenders.get(cacheKey);
    if (
      existingPending &&
      !existingPending.signal?.aborted &&
      (existingPending.signal === signal || !existingPending.signal)
    ) {
      return existingPending.promise;
    }

    const gen = this.refreshGen.get(cacheKey) || 0;
    const clearGen = this.clearGeneration;
    const renderPromise = this.enqueue(async () => {
      if (signal?.aborted || this.clearGeneration !== clearGen) {
        throw new Error('Thumbnail task aborted');
      }
      const cacheDir = await this.ensureCacheDirectory();
      const diskPath = cacheDir ? this.getDiskCachePath(cacheDir, key, mtime, splashEnabled) : null;

      // 3. Check disk cache (guarded against corrupt 0-byte files or concurrent clearCache)
      if (diskPath && typeof IOUtils !== 'undefined') {
        try {
          const exists = await IOUtils.exists(diskPath);
          if (exists) {
            const bytes = await IOUtils.read(diskPath);
            if (signal?.aborted || this.clearGeneration !== clearGen) {
              throw new Error('Thumbnail task aborted');
            }
            if (bytes && bytes.length >= 4) {
              const mimeType = this.detectImageMimeType(bytes);
              const blob = new Blob([bytes], { type: mimeType });
              const url = URL.createObjectURL(blob);
              if ((this.refreshGen.get(cacheKey) || 0) === gen) {
                this.recordLruAccess(cacheKey, url);
              } else {
                this.recordFallbackUrl(url);
              }
              return url;
            }
          }
        } catch {
          // Fall through to PDF rendering on transient/corrupt disk read
        }
      }

      if (signal?.aborted) {
        throw new Error('Thumbnail task aborted');
      }

      // 4. Render from PDF or Fallback
      let blob: Blob;
      const { pdfPath, isPdf } = await this.resolvePdfPathFromAttachment(attachment);
      const card = this.buildFallbackCardData(item, cardData);

      if (pdfPath && isPdf) {
        blob = await renderPdfThumbnail(pdfPath, card);
      } else if (isPdf && !pdfPath) {
        blob = await generateTypographyFallbackCover(card, 'PDF Not Downloaded');
      } else {
        blob = await generateTypographyFallbackCover(card, 'No PDF Attached');
      }

      if (this.clearGeneration !== clearGen) {
        throw new Error('Thumbnail task aborted');
      }

      const isFallback = Boolean((blob as any)?.__isFallbackCover);
      const isStale = (this.refreshGen.get(cacheKey) || 0) !== gen;

      // 5. Save to disk cache (skip persisting temporary fallback covers or stale refreshed renders)
      if (diskPath && typeof IOUtils !== 'undefined' && !isFallback && !isStale) {
        try {
          const arrayBuffer = await blob.arrayBuffer();
          await IOUtils.write(diskPath, new Uint8Array(arrayBuffer));
        } catch {
          // Non-critical write error
        }
      }

      // 6. Store in memory (track transient/fallback covers separately so they can self-heal without leaking Blob URLs)
      if (this.clearGeneration !== clearGen) {
        throw new Error('Thumbnail task aborted');
      }
      const url = URL.createObjectURL(blob);
      if (!isFallback && !isStale) {
        this.recordLruAccess(cacheKey, url);
      } else {
        this.recordFallbackUrl(url);
      }
      return url;
    }, options).finally(() => {
      if (this.pendingRenders.get(cacheKey)?.promise === renderPromise) {
        this.pendingRenders.delete(cacheKey);
      }
    });

    this.pendingRenders.set(cacheKey, { promise: renderPromise, signal });
    return renderPromise;
  }

  public async getPageThumbnail(
    item: any,
    attachment: any,
    logicalPage: number,
    cardData?: Partial<PaperCardData>
  ): Promise<PdfPageRenderResult> {
    if (logicalPage <= 1) {
      const [url, info] = await Promise.all([
        this.getThumbnail(item, attachment, cardData),
        this.getPdfPageCount(item, attachment)
      ]);
      return {
        url,
        totalPages: info.totalPages,
        actualPageNumber: 1 + info.pageOffset
      };
    }

    const { cacheKey } = this.getCacheIdentity(item, attachment);
    const pageCacheKey = `${cacheKey}_p${logicalPage}`;
    const existingUrl = this.pageMemoryCache.get(pageCacheKey);
    const cachedInfo = this.pageCountMap.get(cacheKey);
    if (existingUrl && cachedInfo && cachedInfo.totalPages > 0) {
      this.recordPageLruAccess(pageCacheKey, existingUrl);
      const clampedLogical = Math.min(cachedInfo.totalPages, Math.max(1, Math.floor(logicalPage)));
      return {
        url: existingUrl,
        totalPages: cachedInfo.totalPages,
        actualPageNumber: clampedLogical + cachedInfo.pageOffset
      };
    }

    const inflight = this.pendingPageRenders.get(pageCacheKey);
    if (inflight) {
      return inflight;
    }

    const { pdfPath, isPdf } = await this.resolvePdfPathFromAttachment(attachment);
    if (!pdfPath || !isPdf) {
      const fallbackUrl = await this.getThumbnail(item, attachment, cardData);
      return { url: fallbackUrl, totalPages: 0, actualPageNumber: 1 };
    }

    const gen = this.refreshGen.get(cacheKey) || 0;
    const clearGen = this.clearGeneration;
    const renderPromise = this.enqueue(async () => {
      if (this.clearGeneration !== clearGen) {
        throw new Error('Thumbnail task aborted');
      }
      const card = this.buildFallbackCardData(item, cardData);
      const res = await renderPdfPage(pdfPath, logicalPage, { cardData: card });
      if (this.clearGeneration !== clearGen) {
        throw new Error('Thumbnail task aborted');
      }
      const url = URL.createObjectURL(res.blob);
      const isFallback = Boolean((res.blob as any)?.__isFallbackCover) || res.totalPages <= 0;
      const isStale = (this.refreshGen.get(cacheKey) || 0) !== gen;
      // Never persist page > 1 to disk; skip caching transient error fallbacks or stale refreshed renders
      if (!isFallback && !isStale) {
        this.recordPageLruAccess(pageCacheKey, url);
        const clampedLogical = Math.min(res.totalPages, Math.max(1, Math.floor(logicalPage || 1)));
        const existingOffset =
          this.pageCountMap.get(cacheKey)?.pageOffset ??
          Math.max(0, res.actualPageNumber - clampedLogical);
        this.pageCountMap.set(cacheKey, { totalPages: res.totalPages, pageOffset: existingOffset });
      } else {
        this.recordFallbackUrl(url);
      }
      return {
        url,
        totalPages: res.totalPages,
        actualPageNumber: res.actualPageNumber
      };
    }).finally(() => {
      if (this.pendingPageRenders.get(pageCacheKey) === renderPromise) {
        this.pendingPageRenders.delete(pageCacheKey);
      }
    });

    this.pendingPageRenders.set(pageCacheKey, renderPromise);
    return renderPromise;
  }

  public async renderHighResPage(
    item: any,
    attachment: any,
    logicalPage: number,
    cardData?: Partial<PaperCardData>,
    signal?: AbortSignal
  ): Promise<PdfPageRenderResult | null> {
    if (signal?.aborted) return null;
    const { pdfPath, isPdf } = await this.resolvePdfPathFromAttachment(attachment);
    if (!pdfPath || !isPdf || signal?.aborted) {
      return null;
    }

    const { cacheKey } = this.getCacheIdentity(item, attachment);
    const card = this.buildFallbackCardData(item, cardData);
    return this.enqueue(
      async () => {
        if (signal?.aborted) return null;
        const res = await renderPdfPage(pdfPath, logicalPage, {
          maxWidth: 1440,
          maxHeight: 1920,
          maxScale: 2.5,
          cardData: card
        });
        if (signal?.aborted) return null;
        if (res.totalPages > 0) {
          const clampedLogical = Math.min(res.totalPages, Math.max(1, Math.floor(logicalPage || 1)));
          this.pageCountMap.set(cacheKey, {
            totalPages: res.totalPages,
            pageOffset: Math.max(0, res.actualPageNumber - clampedLogical)
          });
        }
        const url = URL.createObjectURL(res.blob);
        return {
          url,
          totalPages: res.totalPages,
          actualPageNumber: res.actualPageNumber
        };
      },
      { priority: 'high', signal }
    ).catch(() => null);
  }

  public async saveThumbnail(itemKey: string, blob: Blob): Promise<string> {
    const cacheDir = await this.ensureCacheDirectory();
    if (cacheDir && typeof IOUtils !== 'undefined') {
      const diskPath = this.getDiskCachePath(cacheDir, itemKey, Date.now());
      const arrayBuffer = await blob.arrayBuffer();
      await IOUtils.write(diskPath, new Uint8Array(arrayBuffer));
    }
    const url = URL.createObjectURL(blob);
    this.recordLruAccess(itemKey, url);
    return url;
  }

  public async refreshThumbnail(item: any, attachment?: any, cardData?: Partial<PaperCardData>): Promise<string> {
    const { key, mtime, cacheKey } = this.getCacheIdentity(item, attachment);
    const basePrefix = `${key}_${mtime}`;
    this.refreshGen.set(cacheKey, (this.refreshGen.get(cacheKey) || 0) + 1);

    // Evict existing page 1 (both splash and nosplash variants), page preview variants, and active PDF session
    this.pageCountMap.delete(cacheKey);
    this.pageCountMap.delete(basePrefix);
    this.pageCountMap.delete(`${basePrefix}_nosplash`);
    this.pendingRenders.delete(cacheKey);
    this.pendingRenders.delete(basePrefix);
    this.pendingRenders.delete(`${basePrefix}_nosplash`);
    for (const pKey of Array.from(this.pendingPageRenders.keys())) {
      if (pKey.startsWith(`${basePrefix}_`)) {
        this.pendingPageRenders.delete(pKey);
      }
    }
    this.evictMatchingEntries(
      this.memoryCache,
      this.lruKeys,
      (memKey) => memKey === cacheKey || memKey === basePrefix || memKey === `${basePrefix}_nosplash`
    );
    this.evictMatchingEntries(this.pageMemoryCache, this.pageLruKeys, (memKey) =>
      memKey.startsWith(`${basePrefix}_`)
    );

    if (attachment) {
      const { pdfPath } = await this.resolvePdfPathFromAttachment(attachment);
      if (pdfPath) {
        await evictPdfSession(pdfPath);
      }
    }

    const cacheDir = await this.ensureCacheDirectory();
    if (cacheDir && typeof IOUtils !== 'undefined') {
      for (const splashVariant of [true, false]) {
        const diskPath = this.getDiskCachePath(cacheDir, key, mtime, splashVariant);
        try {
          await IOUtils.remove(diskPath, { ignoreAbsent: true });
        } catch {
          // Ignore
        }
      }
    }

    return this.getThumbnail(item, attachment, cardData);
  }

  public clearMemoryCache(): void {
    this.clearGeneration++;
    // Revoke memory URLs
    for (const url of this.memoryCache.values()) {
      this.revokeUrlSafe(url);
    }
    for (const url of this.pageMemoryCache.values()) {
      this.revokeUrlSafe(url);
    }
    for (const url of this.fallbackUrls) {
      this.revokeUrlSafe(url);
    }
    this.fallbackUrls.clear();
    this.memoryCache.clear();
    this.lruKeys = [];
    this.pageMemoryCache.clear();
    this.pageLruKeys = [];
    this.pendingRenders.clear();
    this.pendingPageRenders.clear();
    this.pageCountMap.clear();
    const queued = this.taskQueue;
    this.taskQueue = [];
    for (const entry of queued) {
      entry.cancel();
    }
    void clearPdfSessionPool();
  }

  public async clearCache(): Promise<void> {
    this.clearMemoryCache();

    // Clear disk cache directory
    const dir = this.getCacheDirectory();
    if (typeof IOUtils !== 'undefined') {
      try {
        await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
      } catch {
        // Ignore
      }
    }
  }

  public async deleteThumbnail(key: string, mtime: string | number): Promise<void> {
    const cacheKeyPrefix = `${key}_${mtime}`;
    const itemPrefix = `${key}_`;
    const escapedKey = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const libScopedRegex = new RegExp(`^L\\d+_${escapedKey}_`);
    const matchesTarget = (entryKey: string) =>
      entryKey === key ||
      entryKey === cacheKeyPrefix ||
      entryKey.startsWith(itemPrefix) ||
      libScopedRegex.test(entryKey);

    this.evictMatchingEntries(this.memoryCache, this.lruKeys, matchesTarget);
    this.evictMatchingEntries(this.pageMemoryCache, this.pageLruKeys, matchesTarget);
    for (const pKey of Array.from(this.pageCountMap.keys())) {
      if (matchesTarget(pKey)) {
        this.pageCountMap.delete(pKey);
      }
    }

    const dir = await this.ensureCacheDirectory();
    if (dir && typeof IOUtils !== 'undefined') {
      for (const splashVariant of [true, false]) {
        const diskPath = this.getDiskCachePath(dir, key, mtime, splashVariant);
        try {
          await IOUtils.remove(diskPath, { ignoreAbsent: true });
        } catch {}
      }
      // When mtime is omitted, sweep any cached variants for this item key (including L{libraryID}_ prefixed files)
      if (mtime === '' && typeof IOUtils.getChildren === 'function') {
        try {
          const safeKey = String(key).replace(/[^a-zA-Z0-9_-]/g, '_');
          const safeLibRegex = new RegExp(`^(?:L\\d+_)?${safeKey}_`);
          const children: string[] = await IOUtils.getChildren(dir);
          for (const child of children || []) {
            const name = String(child).split(/[\\/]/).pop() || '';
            if (safeLibRegex.test(name)) {
              try {
                await IOUtils.remove(child, { ignoreAbsent: true });
              } catch {}
            }
          }
        } catch {}
      }
    }
  }

  public getMemoryCacheSize(): number {
    return this.memoryCache.size;
  }
}

export const thumbnailCacheManager = new ThumbnailCacheManager();

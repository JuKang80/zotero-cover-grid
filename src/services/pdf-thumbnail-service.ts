import { PaperCardData } from '../types';
import {
  MAX_CANVAS_WIDTH,
  MAX_CANVAS_HEIGHT,
  getHostWindow,
  getClampedViewport,
  createSafeCanvas,
  convertCanvasToSafeBlob,
  trimCanvasArtifacts
} from './thumbnail/canvas-utils';
import { SPLASH_KEYWORDS, detectSplashPage } from './thumbnail/splash-detector';
import { generateTypographyFallbackCover } from './thumbnail/typography-cover';

// 100% backward-compatible re-exports
export {
  MAX_CANVAS_WIDTH,
  MAX_CANVAS_HEIGHT,
  getHostWindow,
  getClampedViewport,
  createSafeCanvas,
  convertCanvasToSafeBlob,
  trimCanvasArtifacts,
  SPLASH_KEYWORDS,
  detectSplashPage,
  generateTypographyFallbackCover
};

declare const ChromeUtils: any;
declare const IOUtils: any;
declare const Services: any;
declare const Zotero: any;

const MAX_PDF_FILE_BYTES = 150 * 1024 * 1024; // 150 MB safeguard against OOM on huge/corrupt files
const PDF_JS_MODULE_LOAD_TIMEOUT_MS = 8_000;

let addonRootURI = '';
let moduleScriptSeq = 0;

export function setAddonRootURI(rootURI: string | null | undefined): void {
  if (!rootURI || typeof rootURI !== 'string') {
    addonRootURI = '';
    return;
  }
  addonRootURI = rootURI.endsWith('/') ? rootURI : `${rootURI}/`;
}

async function readPdfBytes(pdfPath: string): Promise<{ bytes?: Uint8Array; errorReason?: string }> {
  try {
    if (typeof IOUtils === 'undefined') {
      return { errorReason: 'IOUtils Unavailable' };
    }
    const exists = await IOUtils.exists(pdfPath);
    if (!exists) {
      return { errorReason: 'File Not Found' };
    }
    if (typeof IOUtils.stat === 'function') {
      try {
        const info = await IOUtils.stat(pdfPath);
        if (info && typeof info.size === 'number' && info.size > MAX_PDF_FILE_BYTES) {
          return { errorReason: 'PDF Too Large' };
        }
      } catch {
        // Proceed to read if stat is unsupported in mock/test environments
      }
    }
    const bytes = await IOUtils.read(pdfPath);
    if (!bytes || bytes.length === 0) {
      return { errorReason: '0-Byte PDF' };
    }
    return { bytes };
  } catch {
    return { errorReason: 'Invalid File' };
  }
}

async function loadPdfJsViaSubScript(hostWin: any): Promise<any> {
  if (!hostWin) return null;
  try {
    if (hostWin.__zoteroCoverGridPdfJs && typeof hostWin.__zoteroCoverGridPdfJs.getDocument === 'function') {
      return hostWin.__zoteroCoverGridPdfJs;
    }
    if (typeof hostWin.__zoteroCoverGridLoadPdfJs !== 'function') {
      const loader =
        hostWin.Services?.scriptloader ||
        (typeof Services !== 'undefined' ? Services?.scriptloader : null);
      if (addonRootURI && loader && typeof loader.loadSubScript === 'function') {
        loader.loadSubScript(`${addonRootURI}pdf-loader.js`, hostWin);
      }
    }
    if (typeof hostWin.__zoteroCoverGridLoadPdfJs === 'function') {
      const mod = await hostWin.__zoteroCoverGridLoadPdfJs();
      if (mod && typeof mod.getDocument === 'function') {
        return mod;
      }
    }
  } catch {
    // Fall through to module script fallback
  }
  return null;
}

async function loadPdfJsViaModuleScript(hostWin: any): Promise<any> {
  const doc = hostWin?.document;
  const mountTarget = doc?.head || doc?.documentElement;
  if (!hostWin || !doc || !mountTarget) return null;

  if (hostWin.__zoteroCoverGridPdfJs && typeof hostWin.__zoteroCoverGridPdfJs.getDocument === 'function') {
    return hostWin.__zoteroCoverGridPdfJs;
  }

  return new Promise<any>((resolve) => {
    const callbackKey = `__zoteroCoverGridPdfJsCb_${++moduleScriptSeq}`;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let script: HTMLScriptElement | null = null;

    const finish = (mod: any) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        delete hostWin[callbackKey];
      } catch {}
      try {
        script?.remove?.();
      } catch {}
      if (mod && typeof mod.getDocument === 'function') {
        try {
          hostWin.__zoteroCoverGridPdfJs = mod;
        } catch {}
        resolve(mod);
      } else {
        resolve(null);
      }
    };

    try {
      hostWin[callbackKey] = (mod: any) => finish(mod);
      script = (typeof doc.createElementNS === 'function'
        ? doc.createElementNS('http://www.w3.org/1999/xhtml', 'script')
        : doc.createElement('script')) as HTMLScriptElement;
      script.type = 'module';
      script.addEventListener?.('error', () => finish(null), { once: true });
      script.textContent = [
        '(async () => {',
        '  let mod = null;',
        '  try {',
        '    mod = await import("resource://zotero/reader/pdf/build/pdf.mjs");',
        '  } catch {',
        '    try {',
        '      mod = await import("resource://pdf.js/build/pdf.mjs");',
        '    } catch {}',
        '  }',
        `  window[${JSON.stringify(callbackKey)}]?.(mod);`,
        '})();'
      ].join('\n');

      timer = setTimeout(() => finish(null), PDF_JS_MODULE_LOAD_TIMEOUT_MS);
      mountTarget.appendChild(script);
    } catch {
      finish(null);
    }
  });
}

async function loadPdfJs(hostWin?: any): Promise<any> {
  let pdfjs: any;
  try {
    if (typeof ChromeUtils !== 'undefined' && ChromeUtils.importESModule) {
      try {
        pdfjs = await ChromeUtils.importESModule('resource://zotero/reader/pdf/build/pdf.mjs');
      } catch {
        try {
          pdfjs = await ChromeUtils.importESModule('resource://pdf.js/build/pdf.mjs');
        } catch {
          // Fall through to Window ESM scope (where DOMMatrix is defined in Zotero 10)
        }
      }
    }

    if (!pdfjs || typeof pdfjs.getDocument !== 'function') {
      const targetWin = hostWin || getHostWindow();
      pdfjs = await loadPdfJsViaSubScript(targetWin);
      if (!pdfjs || typeof pdfjs.getDocument !== 'function') {
        pdfjs = await loadPdfJsViaModuleScript(targetWin);
      }
    }
  } catch {
    return null;
  }

  if (!pdfjs || typeof pdfjs.getDocument !== 'function') {
    return null;
  }

  if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = 'resource://zotero/reader/pdf/build/pdf.worker.mjs';
  }
  return pdfjs;
}

function createPdfDocumentHelper(baseDoc: any) {
  const safeOwnerDocument = baseDoc
    ? new Proxy(baseDoc, {
        get(target, prop) {
          if (prop === 'createElement') {
            return (tagName: string) => {
              const lower = String(tagName).toLowerCase();
              if (lower === 'canvas') {
                return createSafeCanvas(1, 1, target);
              }
              return typeof target.createElementNS === 'function'
                ? target.createElementNS('http://www.w3.org/1999/xhtml', tagName)
                : target.createElement(tagName);
            };
          }
          const val = target[prop];
          return typeof val === 'function' ? val.bind(target) : val;
        }
      })
    : undefined;

  class SafeCanvasFactory {
    create(width: number, height: number) {
      const c = createSafeCanvas(width, height, baseDoc);
      return {
        canvas: c,
        context: c.getContext('2d')
      };
    }
    reset(canvasAndContext: any, width: number, height: number) {
      if (!canvasAndContext?.canvas) return;
      canvasAndContext.canvas.width = Math.max(1, Math.floor(width));
      canvasAndContext.canvas.height = Math.max(1, Math.floor(height));
    }
    destroy(canvasAndContext: any) {
      if (!canvasAndContext?.canvas) return;
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
      canvasAndContext.canvas = null;
      canvasAndContext.context = null;
    }
  }

  return (bytes: Uint8Array, disableFontFace = false, reuseBytes = false): any => {
    const opts: any = {
      data: reuseBytes ? bytes : (bytes.slice ? bytes.slice(0) : new Uint8Array(bytes)),
      cMapUrl: 'resource://zotero/reader/pdf/web/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'resource://zotero/reader/pdf/web/standard_fonts/',
      wasmUrl: 'resource://zotero/reader/pdf/web/wasm/',
      iccUrl: 'resource://zotero/reader/pdf/web/iccs/',
      useSystemFonts: !disableFontFace,
      disableFontFace,
      isEvalSupported: false,
      isOffscreenCanvasSupported: false,
      CanvasFactory: SafeCanvasFactory,
      onPassword: (_updatePassword: (pw: string) => void) => {
        const err = new Error('Password Protected');
        err.name = 'PasswordException';
        throw err;
      }
    };
    if (safeOwnerDocument) {
      opts.ownerDocument = safeOwnerDocument;
    }
    return opts;
  };
}

function isSplashDetectEnabled(): boolean {
  try {
    if (typeof Zotero !== 'undefined' && Zotero.Prefs?.get) {
      const pref = Zotero.Prefs.get('extensions.zotero.covergrid.splashDetect', true);
      if (pref === false) return false;
    }
  } catch {}
  return true;
}

async function renderPdfPageToCanvas(
  page: any,
  maxWidth = MAX_CANVAS_WIDTH,
  maxHeight = MAX_CANVAS_HEIGHT,
  maxScale = 2.0
): Promise<any> {
  const viewport = getClampedViewport(page, maxWidth, maxHeight, maxScale);
  const canvas = createSafeCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, viewport.width, viewport.height);
  }
  await page.render({ canvasContext: ctx, viewport }).promise;
  // Skip expensive full-canvas GPU readback trimming for high-res Quick Look renders
  if (maxWidth > MAX_CANVAS_WIDTH || maxHeight > MAX_CANVAS_HEIGHT) {
    return canvas;
  }
  return trimCanvasArtifacts(canvas);
}

interface PdfSessionEntry {
  pdfPath: string;
  sessionKey: string;
  splashEnabled: boolean;
  hostWin: any;
  pdfjs: any;
  pdfDoc: any;
  loadingTask: any;
  pageOffset: number;
  totalPages: number;
  lastUsed: number;
  disableFontFace: boolean;
  activeCount: number;
  pendingDestroy?: boolean;
  retiredDocs?: Array<{ pdfDoc: any; loadingTask: any }>;
  timer?: any;
  reopenPromise?: Promise<PdfSessionEntry>;
}

const SESSION_POOL_MAX = 2;
const SESSION_IDLE_MS = 30_000;

class PdfSessionPool {
  private sessions = new Map<string, PdfSessionEntry>();
  private pending = new Map<string, Promise<PdfSessionEntry>>();
  private clearGeneration = 0;

  private scheduleEviction(entry: PdfSessionEntry): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    entry.timer = setTimeout(() => {
      void this.evict(entry.sessionKey);
    }, SESSION_IDLE_MS);
  }

  private async destroyRetiredDocs(entry: PdfSessionEntry): Promise<void> {
    if (!entry.retiredDocs || entry.retiredDocs.length === 0) return;
    const retired = entry.retiredDocs.splice(0, entry.retiredDocs.length);
    for (const old of retired) {
      if (old.pdfDoc && typeof old.pdfDoc.destroy === 'function') {
        try {
          await old.pdfDoc.destroy();
        } catch {}
      }
      if (old.loadingTask && typeof old.loadingTask.destroy === 'function') {
        try {
          await old.loadingTask.destroy();
        } catch {}
      }
    }
  }

  private async destroyEntry(entry: PdfSessionEntry): Promise<void> {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    await this.destroyRetiredDocs(entry);
    if (entry.pdfDoc && typeof entry.pdfDoc.destroy === 'function') {
      try {
        await entry.pdfDoc.destroy();
      } catch {}
    }
    if (entry.loadingTask && typeof entry.loadingTask.destroy === 'function') {
      try {
        await entry.loadingTask.destroy();
      } catch {}
    }
  }

  public beginRender(entry: PdfSessionEntry): void {
    entry.activeCount++;
    entry.lastUsed = Date.now();
  }

  public endRender(entry: PdfSessionEntry): void {
    entry.activeCount = Math.max(0, entry.activeCount - 1);
    entry.lastUsed = Date.now();
    if (entry.activeCount === 0) {
      if (entry.pendingDestroy) {
        entry.pendingDestroy = false;
        void this.destroyEntry(entry);
      } else if (entry.retiredDocs && entry.retiredDocs.length > 0) {
        void this.destroyRetiredDocs(entry);
      }
    }
  }

  public async evict(pdfPathOrKey: string): Promise<void> {
    const direct = this.sessions.get(pdfPathOrKey);
    if (direct) {
      this.sessions.delete(pdfPathOrKey);
      if (direct.activeCount > 0) {
        direct.pendingDestroy = true;
      } else {
        await this.destroyEntry(direct);
      }
      return;
    }
    // Also evict any splash/nosplash variants matching a raw pdfPath
    for (const [key, entry] of Array.from(this.sessions.entries())) {
      if (entry.pdfPath === pdfPathOrKey) {
        this.sessions.delete(key);
        if (entry.activeCount > 0) {
          entry.pendingDestroy = true;
        } else {
          await this.destroyEntry(entry);
        }
      }
    }
  }

  private async evictOldestIfNeeded(): Promise<void> {
    while (this.sessions.size >= SESSION_POOL_MAX) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.sessions.entries()) {
        if (v.activeCount === 0 && v.lastUsed < oldestTs) {
          oldestTs = v.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) {
        for (const [k, v] of this.sessions.entries()) {
          if (v.lastUsed < oldestTs) {
            oldestTs = v.lastUsed;
            oldestKey = k;
          }
        }
      }
      if (!oldestKey) break;
      await this.evict(oldestKey);
    }
  }

  public async evictForWindow(win: any): Promise<void> {
    if (!win) return;
    for (const [key, entry] of Array.from(this.sessions.entries())) {
      if (entry.hostWin === win || entry.hostWin?.closed) {
        this.sessions.delete(key);
        if (entry.activeCount > 0) {
          entry.pendingDestroy = true;
        } else {
          await this.destroyEntry(entry);
        }
      }
    }
  }

  public async acquire(pdfPath: string): Promise<PdfSessionEntry> {
    const splashEnabled = isSplashDetectEnabled();
    const sessionKey = `${pdfPath}::${splashEnabled ? 1 : 0}`;
    const existing = this.sessions.get(sessionKey);
    if (existing) {
      if (existing.hostWin?.closed) {
        await this.evict(sessionKey);
      } else {
        if (existing.reopenPromise) {
          return existing.reopenPromise;
        }
        existing.lastUsed = Date.now();
        this.scheduleEviction(existing);
        return existing;
      }
    }

    const inflight = this.pending.get(sessionKey);
    if (inflight) {
      return inflight;
    }

    const gen = this.clearGeneration;
    const openPromise = (async (): Promise<PdfSessionEntry> => {
      const { bytes, errorReason } = await readPdfBytes(pdfPath);
      if (!bytes) {
        throw new Error(errorReason || 'Invalid PDF');
      }

      const hostWin = getHostWindow();
      const pdfjs = await loadPdfJs(hostWin);
      if (!pdfjs) {
        throw new Error('PDF.js Unavailable');
      }

      const baseDoc =
        hostWin?.document ||
        (typeof document !== 'undefined' ? document : null);
      const buildDocOptions = createPdfDocumentHelper(baseDoc);

      let disableFontFace = false;
      let loadingTask = pdfjs.getDocument(buildDocOptions(bytes, false, true));
      let pdfDoc: any;
      try {
        pdfDoc = await loadingTask.promise;
      } catch (firstDocErr: any) {
        try {
          await loadingTask?.destroy?.();
        } catch {}
        if (firstDocErr?.name === 'PasswordException') {
          throw firstDocErr;
        }
        disableFontFace = true;
        const retryBytes = bytes.byteLength > 0 ? bytes : (await readPdfBytes(pdfPath)).bytes;
        if (!retryBytes || retryBytes.byteLength === 0) {
          throw firstDocErr;
        }
        loadingTask = pdfjs.getDocument(buildDocOptions(retryBytes, true, true));
        try {
          pdfDoc = await loadingTask.promise;
        } catch (secondDocErr) {
          try {
            await loadingTask?.destroy?.();
          } catch {}
          throw secondDocErr;
        }
      }
      if (!pdfDoc || pdfDoc.numPages < 1) {
        try {
          await pdfDoc?.destroy?.();
          await loadingTask?.destroy?.();
        } catch {}
        throw new Error('Empty PDF');
      }

      if (gen !== this.clearGeneration) {
        try {
          await pdfDoc?.destroy?.();
          await loadingTask?.destroy?.();
        } catch {}
        throw new Error('PdfSessionPool cleared');
      }

      let pageOffset = 0;
      if (pdfDoc.numPages > 1 && splashEnabled) {
        try {
          const page1 = await pdfDoc.getPage(1);
          if (await detectSplashPage(page1)) {
            pageOffset = 1;
          }
        } catch {
          pageOffset = 0;
        }
      }

      if (gen !== this.clearGeneration) {
        try {
          await pdfDoc?.destroy?.();
          await loadingTask?.destroy?.();
        } catch {}
        throw new Error('PdfSessionPool cleared');
      }

      const totalPages = Math.max(1, pdfDoc.numPages - pageOffset);
      await this.evictOldestIfNeeded();

      if (gen !== this.clearGeneration) {
        try {
          await pdfDoc?.destroy?.();
          await loadingTask?.destroy?.();
        } catch {}
        throw new Error('PdfSessionPool cleared');
      }

      const entry: PdfSessionEntry = {
        pdfPath,
        sessionKey,
        splashEnabled,
        hostWin,
        pdfjs,
        pdfDoc,
        loadingTask,
        pageOffset,
        totalPages,
        lastUsed: Date.now(),
        disableFontFace,
        activeCount: 0
      };
      this.sessions.set(sessionKey, entry);
      this.scheduleEviction(entry);
      return entry;
    })();

    this.pending.set(sessionKey, openPromise);
    try {
      return await openPromise;
    } finally {
      this.pending.delete(sessionKey);
    }
  }

  public async reopenWithDisabledFontFace(entry: PdfSessionEntry): Promise<PdfSessionEntry> {
    if (entry.disableFontFace) return entry;
    if (entry.reopenPromise) return entry.reopenPromise;

    const gen = this.clearGeneration;
    entry.reopenPromise = (async () => {
      try {
        const hostWin = getHostWindow();
        const baseDoc =
          hostWin?.document ||
          (typeof document !== 'undefined' ? document : null);
        const buildDocOptions = createPdfDocumentHelper(baseDoc);

        const { bytes, errorReason } = await readPdfBytes(entry.pdfPath);
        if (!bytes) {
          throw new Error(errorReason || 'Invalid PDF');
        }

        const prevDoc = entry.pdfDoc;
        const prevTask = entry.loadingTask;
        const loadingTask = entry.pdfjs.getDocument(buildDocOptions(bytes, true, true));
        const pdfDoc = await loadingTask.promise;

        if (gen !== this.clearGeneration || this.sessions.get(entry.sessionKey) !== entry) {
          try {
            await pdfDoc?.destroy?.();
            await loadingTask?.destroy?.();
          } catch {}
          throw new Error('PdfSessionPool entry invalidated');
        }

        entry.pdfDoc = pdfDoc;
        entry.loadingTask = loadingTask;
        entry.disableFontFace = true;
        entry.lastUsed = Date.now();
        this.scheduleEviction(entry);

        // Destroy old doc immediately if idle, or defer until active sibling renders complete
        if (entry.activeCount <= 1) {
          try {
            await prevDoc?.destroy?.();
            await prevTask?.destroy?.();
          } catch {}
        } else {
          if (!entry.retiredDocs) entry.retiredDocs = [];
          entry.retiredDocs.push({ pdfDoc: prevDoc, loadingTask: prevTask });
        }
        return entry;
      } catch (err) {
        if (this.sessions.get(entry.sessionKey) === entry) {
          this.sessions.delete(entry.sessionKey);
        }
        if (entry.activeCount > 0) {
          entry.pendingDestroy = true;
        } else {
          void this.destroyEntry(entry);
        }
        throw err;
      }
    })().finally(() => {
      entry.reopenPromise = undefined;
    });

    return entry.reopenPromise;
  }

  public async clear(): Promise<void> {
    this.clearGeneration++;
    const entries = Array.from(this.sessions.values());
    this.sessions.clear();
    for (const entry of entries) {
      if (entry.activeCount > 0) {
        entry.pendingDestroy = true;
      } else {
        await this.destroyEntry(entry);
      }
    }
  }
}

const pdfSessionPool = new PdfSessionPool();

export async function evictPdfSession(pdfPath: string): Promise<void> {
  await pdfSessionPool.evict(pdfPath);
}

export async function evictPdfSessionsForWindow(win: any): Promise<void> {
  await pdfSessionPool.evictForWindow(win);
}

export async function clearPdfSessionPool(): Promise<void> {
  await pdfSessionPool.clear();
}

export async function getPdfPageInfo(
  pdfPath: string
): Promise<{ totalPages: number; pageOffset: number }> {
  try {
    const session = await pdfSessionPool.acquire(pdfPath);
    return {
      totalPages: session.totalPages,
      pageOffset: session.pageOffset
    };
  } catch {
    return { totalPages: 0, pageOffset: 0 };
  }
}

export async function renderPdfPage(
  pdfPath: string,
  logicalPage: number,
  options: {
    maxWidth?: number;
    maxHeight?: number;
    maxScale?: number;
    cardData?: Partial<PaperCardData>;
  } = {}
): Promise<{ blob: Blob; totalPages: number; actualPageNumber: number }> {
  const maxWidth = options.maxWidth ?? MAX_CANVAS_WIDTH;
  const maxHeight = options.maxHeight ?? MAX_CANVAS_HEIGHT;
  const maxScale = options.maxScale ?? 2.0;
  const cardData = options.cardData ?? {};

  let session: PdfSessionEntry | null = null;
  try {
    session = await pdfSessionPool.acquire(pdfPath);
    pdfSessionPool.beginRender(session);
    const clampedLogical = Math.min(session.totalPages, Math.max(1, Math.floor(logicalPage || 1)));
    const actualPageNumber = Math.min(session.pdfDoc.numPages, clampedLogical + session.pageOffset);

    let page = await session.pdfDoc.getPage(actualPageNumber);
    let finalCanvas: any;
    try {
      finalCanvas = await renderPdfPageToCanvas(page, maxWidth, maxHeight, maxScale);
    } catch (firstErr: any) {
      if (firstErr?.name === 'PasswordException') {
        throw firstErr;
      }
      session = await pdfSessionPool.reopenWithDisabledFontFace(session);
      page = await session.pdfDoc.getPage(actualPageNumber);
      finalCanvas = await renderPdfPageToCanvas(page, maxWidth, maxHeight, maxScale);
    }

    session.lastUsed = Date.now();
    const blob = await convertCanvasToSafeBlob(finalCanvas);
    return {
      blob,
      totalPages: session.totalPages,
      actualPageNumber
    };
  } catch (err: any) {
    if (typeof Zotero !== 'undefined' && typeof Zotero.debug === 'function') {
      try {
        Zotero.debug(`[CoverGrid] renderPdfPage failed for ${pdfPath} (p.${logicalPage}): ${err?.message || err}`);
      } catch {}
    }
    const errorMsg = err?.name === 'PasswordException' ? 'Password Protected' : 'Render Failed';
    const blob = await generateTypographyFallbackCover(cardData, errorMsg);
    return {
      blob,
      totalPages: 0,
      actualPageNumber: 1
    };
  } finally {
    if (session) {
      pdfSessionPool.endRender(session);
    }
  }
}

/**
 * Primary rendering pipeline for PDF thumbnails
 */
export async function renderPdfThumbnail(
  pdfPath: string,
  cardData: Partial<PaperCardData>
): Promise<Blob> {
  // Pre-check file existence and size
  const { bytes, errorReason } = await readPdfBytes(pdfPath);
  if (!bytes) {
    return generateTypographyFallbackCover(cardData, errorReason || 'Invalid File');
  }

  // Load PDF.js via Gecko ChromeUtils or Window ESM scope (where DOMMatrix is defined in Zotero 10)
  const hostWin = getHostWindow();
  const pdfjs = await loadPdfJs(hostWin);
  if (!pdfjs) {
    return generateTypographyFallbackCover(cardData, 'PDF.js Unavailable');
  }

  let pdfDoc: any = null;
  let loadingTask: any = null;
  try {
    const baseDoc =
      hostWin?.document ||
      (typeof document !== 'undefined' ? document : null);
    const buildDocOptions = createPdfDocumentHelper(baseDoc);

    const resolveTargetPage = async (doc: any) => {
      let page = await doc.getPage(1);
      if (doc.numPages > 1 && isSplashDetectEnabled() && (await detectSplashPage(page))) {
        try {
          page = await doc.getPage(2);
        } catch {
          // Keep page 1 on fallback
        }
      }
      return page;
    };

    const renderPageToCanvas = async (page: any) => {
      const viewport = getClampedViewport(page);
      const canvas = createSafeCanvas(viewport.width, viewport.height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, viewport.width, viewport.height);
      }
      await page.render({ canvasContext: ctx, viewport }).promise;
      return canvas;
    };

    // Pass raw byte array directly without duplicating memory; re-read only on rare font-fallback retry
    loadingTask = pdfjs.getDocument(buildDocOptions(bytes, false, true));
    pdfDoc = await loadingTask.promise;
    if (!pdfDoc || pdfDoc.numPages < 1) {
      return generateTypographyFallbackCover(cardData, 'Empty PDF');
    }

    let targetPage = await resolveTargetPage(pdfDoc);
    let renderedCanvas: any;
    try {
      renderedCanvas = await renderPageToCanvas(targetPage);
    } catch (firstRenderErr: any) {
      if (firstRenderErr?.name === 'PasswordException') {
        throw firstRenderErr;
      }
      // Retry with disableFontFace=true for legacy PDFs with broken Type1/Type3/OCR fonts
      // rejected by the browser OpenType Sanitizer (FontFace.loaded)
      try {
        await pdfDoc.destroy?.();
      } catch {}
      try {
        await loadingTask.destroy?.();
      } catch {}
      const retryBytes = bytes.byteLength > 0 ? bytes : (await readPdfBytes(pdfPath)).bytes;
      if (!retryBytes || retryBytes.byteLength === 0) {
        throw firstRenderErr;
      }
      loadingTask = pdfjs.getDocument(buildDocOptions(retryBytes, true, true));
      pdfDoc = await loadingTask.promise;
      targetPage = await resolveTargetPage(pdfDoc);
      renderedCanvas = await renderPageToCanvas(targetPage);
    }

    const finalCanvas = trimCanvasArtifacts(renderedCanvas);
    return await convertCanvasToSafeBlob(finalCanvas);
  } catch (err: any) {
    const errorMsg = err?.name === 'PasswordException' ? 'Password Protected' : 'Render Failed';
    return generateTypographyFallbackCover(cardData, errorMsg);
  } finally {
    if (pdfDoc && typeof pdfDoc.destroy === 'function') {
      try {
        await pdfDoc.destroy();
      } catch {
        // Ignore destroy error
      }
    }
    if (loadingTask && typeof loadingTask.destroy === 'function') {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore destroy error
      }
    }
  }
}

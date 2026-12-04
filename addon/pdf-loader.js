(function () {
  if (typeof window === 'undefined') return;
  if (typeof window.__zoteroCoverGridLoadPdfJs === 'function') return;

  window.__zoteroCoverGridLoadPdfJs = function () {
    if (!window.__zoteroCoverGridPdfJsPromise) {
      window.__zoteroCoverGridPdfJsPromise = import('resource://zotero/reader/pdf/build/pdf.mjs')
        .catch(function () {
          return import('resource://pdf.js/build/pdf.mjs');
        })
        .then(function (mod) {
          if (mod && typeof mod.getDocument === 'function') {
            window.__zoteroCoverGridPdfJs = mod;
            return mod;
          }
          window.__zoteroCoverGridPdfJsPromise = null;
          return null;
        })
        .catch(function () {
          window.__zoteroCoverGridPdfJsPromise = null;
          return null;
        });
    }
    return window.__zoteroCoverGridPdfJsPromise;
  };
})();

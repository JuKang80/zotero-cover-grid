import { PaperCardData } from '../../types';
import { richTextToPlainText } from '../../utils/rich-text';
import { createSafeCanvas, convertCanvasToSafeBlob } from './canvas-utils';

/**
 * Generates an elegant SVG/Canvas typography fallback cover
 */
export async function generateTypographyFallbackCover(
  card: Partial<PaperCardData>,
  reason: string = 'No PDF',
  doc?: any
): Promise<Blob> {
  const width = 480;
  const height = 640;
  const canvas = createSafeCanvas(width, height, doc);
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Elegant Academic Gradient (Navy / Indigo)
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#1e293b');
    grad.addColorStop(1, '#0f172a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Decorative Top Accent Bar
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, 0, width, 8);

    // Year Badge (dynamic width for pre-1900 / text dates like "in press")
    if (card.year) {
      const yearStr = String(card.year).trim();
      ctx.font = 'bold 14px sans-serif';
      const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(yearStr).width : yearStr.length * 9;
      const badgeW = Math.min(width - 80, Math.max(70, Math.ceil(measuredW) + 24));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(40, 40, badgeW, 28, 4);
      } else {
        ctx.rect(40, 40, badgeW, 28);
      }
      ctx.fill();

      ctx.fillStyle = '#38bdf8';
      ctx.fillText(yearStr, 52, 60, badgeW - 24);
    }

    // Title (multi-line word & CJK/long-token character wrap with clean plain text & unicode superscripts)
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px serif';
    const title = richTextToPlainText(card.title || 'Untitled Document');
    const maxLineW = width - 80;
    const measure = (s: string) => (typeof ctx.measureText === 'function' ? ctx.measureText(s).width : s.length * 13);
    const words = title.split(' ');
    let line = '';
    let y = 140;

    for (let i = 0; i < words.length && y <= 450; i++) {
      const word = words[i];
      if (!word) continue;
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxLineW) {
        line = candidate;
        continue;
      }
      if (line) {
        ctx.fillText(line, 40, y, maxLineW);
        line = '';
        y += 34;
        if (y > 450) {
          line = '...';
          break;
        }
      }
      if (measure(word) <= maxLineW) {
        line = word;
      } else {
        let chunk = '';
        for (const ch of Array.from(word)) {
          if (measure(chunk + ch) > maxLineW && chunk) {
            ctx.fillText(chunk, 40, y, maxLineW);
            y += 34;
            chunk = ch;
            if (y > 450) {
              chunk = '...';
              break;
            }
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
    }
    if (line) {
      ctx.fillText(line, 40, y, maxLineW);
    }

    // Author
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.font = '16px sans-serif';
    ctx.fillText(card.authorText || 'Unknown Author', 40, height - 70, maxLineW);

    // Reason tag at bottom
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '12px sans-serif';
    ctx.fillText(`[ ${reason} ]`, 40, height - 40);
  }

  const blob = await convertCanvasToSafeBlob(canvas);
  try {
    (blob as any).__isFallbackCover = true;
  } catch {
    // Ignore if immutable
  }
  return blob;
}

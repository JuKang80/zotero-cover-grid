import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createPaperCardDOM } from '../src/ui/card/card-dom-builder';
import { updatePaperCardMetadata } from '../src/ui/card/card-updater';
import { PaperCardData } from '../src/types';

describe('Grid card title wrapping and tooltip', () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/styles/grid.css'), 'utf8');
  const cardTitleRule = css.match(/\.paper-card \.card-title\s*\{([^}]*)\}/)?.[1] ?? '';

  it('clamps the card title to multiple wrapped lines with ellipsis only past the cap', () => {
    expect(cardTitleRule).toContain('display: -webkit-box !important;');
    expect(cardTitleRule).toContain('-webkit-line-clamp: 3 !important;');
    expect(cardTitleRule).toContain('-webkit-box-orient: vertical !important;');
    expect(cardTitleRule).toContain('overflow: hidden !important;');
    expect(cardTitleRule).toContain('text-overflow: ellipsis !important;');
  });

  it('breaks long Korean/English titles automatically and keeps a uniform fixed height', () => {
    expect(cardTitleRule).toContain('word-break: break-word !important;');
    expect(cardTitleRule).toContain('overflow-wrap: anywhere !important;');
    expect(cardTitleRule).not.toContain('keep-all');
    expect(cardTitleRule).not.toContain('white-space: nowrap');
    expect(cardTitleRule).toContain('height: 4.05em !important;');
  });

  it('exposes the full plain-text title via the title attribute when the title is truncated', () => {
    const longTitle =
      '한국어 논문 제목이 카드 크기가 작아질 때 여러 줄로 자동 줄바꿈되어 표시되는지 검증하는 매우 긴 제목입니다';
    const cardData: PaperCardData = {
      id: 2500,
      key: 'KEY2500',
      title: longTitle,
      citationText: 'Kim et al. (2026)',
      authorText: 'Kim, H.',
      year: '2026',
      itemType: 'journalArticle',
      readStatus: 'unread',
      hasPdf: true,
    };

    const cardEl = createPaperCardDOM(cardData);
    const titleEl = cardEl.querySelector('.card-title') as HTMLElement;
    expect(titleEl).not.toBeNull();
    expect(titleEl.textContent).toBe(longTitle);
    expect(titleEl.title).toBe(longTitle);
    expect(cardEl.title).toContain(longTitle);

    const nextTitle = '수정된 매우 긴 한국어 논문 제목으로 줄바꿈과 툴팁이 갱신되는지 확인합니다';
    updatePaperCardMetadata(cardEl, { ...cardData, title: nextTitle });
    expect(titleEl.textContent).toBe(nextTitle);
    expect(titleEl.title).toBe(nextTitle);
    expect(cardEl.title).toContain(nextTitle);
  });
});

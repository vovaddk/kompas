import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RESOURCES } from '../src/adaptive/manifest.ts';
import { stableName } from '../src/core/stable-name.ts';

describe('маніфест ресурсів і стан кешу', () => {
  it('хеш збірки відкидається, назва лишається', () => {
    expect(stableName('/assets/Appeal-DORO9ihX.js')).toBe('/assets/Appeal.js');
    expect(stableName('/assets/full-style-DE9ehUbU.css')).toBe('/assets/full-style.css');
    expect(stableName('/assets/geologica-poster-BC_kG-sI.woff2')).toBe('/assets/geologica-poster.woff2');
    expect(stableName('/api/outages')).toBe('/api/outages');
  });
  it('у маніфесті немає хешів: повторна збірка нічого не змінює', () => {
    for (const r of Object.values(RESOURCES)) if (r.url) expect(r.url).toBe(stableName(r.url));
  });
  it('адреси різних ресурсів не збігаються', () => {
    const urls = Object.values(RESOURCES).flatMap((r) => (r.url ? [r.url] : []));
    expect(new Set(urls).size).toBe(urls.length);
  });
  it('згенерований файл не містить хешованих назв', () => {
    expect(readFileSync('client/src/adaptive/sizes.generated.ts', 'utf8')).not.toMatch(/-[\w-]{8}\.(js|css|woff2)"/);
  });
});

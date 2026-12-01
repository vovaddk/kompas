// Малює демо-зображення запитів (WebP) і піктограми PWA (PNG). Запускати лише при зміні малюнків.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pub = join(dirname(fileURLToPath(import.meta.url)), '../public');
mkdirSync(join(pub, 'demo'), { recursive: true });

const wrap = (
  bg,
  floor,
  inner,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="448" height="448" viewBox="0 0 224 224">
<defs><radialGradient id="g" cx=".35" cy=".25" r="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></radialGradient>
<filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="4"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .10 0"/></filter>
<filter id="s" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="7"/></filter></defs>
<rect width="224" height="224" fill="url(#g)"/><rect y="158" width="224" height="66" fill="${floor}"/>
<ellipse cx="112" cy="176" rx="74" ry="11" fill="#000" opacity=".35" filter="url(#s)"/>${inner}<rect width="224" height="224" filter="url(#n)"/></svg>`;

const S = {
  station: wrap(
    ['#5c79b8', '#22355f'],
    '#1a2848',
    '<rect x="52" y="86" width="120" height="88" rx="10" fill="#2a2f3a"/><rect x="60" y="94" width="104" height="72" rx="6" fill="#3b4250"/><rect x="72" y="104" width="50" height="26" rx="3" fill="#10241b"/><text x="80" y="123" font-family="sans-serif" font-size="17" font-weight="700" fill="#7be3a2">87 %</text><circle cx="144" cy="117" r="10" fill="#f5b82e"/><path d="M144 110v7" stroke="#2a2f3a" stroke-width="3"/><g fill="#1c2029"><circle cx="82" cy="149" r="9"/><circle cx="108" cy="149" r="9"/><rect x="126" y="142" width="32" height="6" rx="2"/><rect x="126" y="153" width="32" height="6" rx="2"/></g><path d="M78 86V74h68v12" fill="none" stroke="#2a2f3a" stroke-width="7"/>',
  ),
  box: wrap(
    ['#4a6cb8', '#142858'],
    '#0e1d44',
    '<path d="M46 100l66-22 66 22v66l-66 22-66-22z" fill="#b98a4e"/><path d="M112 122v66l66-22v-66z" fill="#9d7340"/><path d="M46 100l66 22 66-22-66-22z" fill="#d3a669"/><path d="M78 89l66 22v20l-12-4v-12L66 93z" fill="#eadfc7"/><path d="M66 140h28v18H66z" fill="#f3ead6" transform="skewY(18) translate(0 -24)"/><circle cx="96" cy="78" r="10" fill="#c0392b"/><rect x="112" y="62" width="14" height="28" rx="4" fill="#f5b82e"/>',
  ),
  window: wrap(
    ['#5577bd', '#1a3168'],
    '#12244f',
    '<rect x="48" y="34" width="128" height="136" fill="#f1efe9"/><rect x="57" y="43" width="52" height="118" fill="#1c2c52"/><rect x="115" y="43" width="52" height="118" fill="#22355f"/><path d="M57 43l52 118M109 43 57 161M62 96l44-30M70 150l34-60" stroke="#dbe6f7" stroke-width="1.5" opacity=".8"/><path d="M115 43h52v118h-52z" fill="#e8f0fb" opacity=".38"/><path d="M118 60c16 8 30-4 46 6M117 100c18 10 32-6 48 4M118 140c14 6 34-6 47 3" stroke="#fff" stroke-width="2" fill="none" opacity=".55"/><rect x="40" y="168" width="144" height="10" fill="#d9d5ca"/>',
  ),
  powerbank: wrap(
    ['#4667ae', '#15264f'],
    '#0f1d40',
    '<g transform="rotate(-8 112 140)"><rect x="48" y="112" width="62" height="62" rx="8" fill="#2f3542"/><rect x="118" y="106" width="50" height="68" rx="8" fill="#e8eaee"/><rect x="84" y="78" width="52" height="84" rx="8" fill="#0b3d91"/><g fill="#7be3a2"><circle cx="96" cy="94" r="3"/><circle cx="106" cy="94" r="3"/><circle cx="116" cy="94" r="3"/></g><circle cx="126" cy="94" r="3" fill="#3a4a6b"/></g><path d="M112 78c-4-30 30-34 40-14s26 10 24-12" fill="none" stroke="#f5b82e" stroke-width="5"/>',
  ),
  water: wrap(
    ['#4f86cf', '#143a78'],
    '#0f2c5f',
    '<g><path d="M60 90c0-10 8-12 10-22h24c2 10 10 12 10 22v84H60z" fill="#8cc7e4" opacity=".92"/><rect x="68" y="56" width="28" height="13" rx="3" fill="#0b3d91"/><path d="M60 112h44v36H60z" fill="#eef7fc"/><path d="M82 118c8 10 10 14 10 18a10 10 0 0 1-20 0c0-4 2-8 10-18z" fill="#2a78d6"/></g><g transform="translate(56 6)"><path d="M60 90c0-10 8-12 10-22h24c2 10 10 12 10 22v80H60z" fill="#7bb9d9" opacity=".92"/><rect x="68" y="56" width="28" height="13" rx="3" fill="#0b3d91"/><path d="M60 112h44v36H60z" fill="#eef7fc"/></g>',
  ),
  generator: wrap(
    ['#48689f', '#15274f'],
    '#0f1e42',
    '<rect x="40" y="96" width="144" height="70" rx="8" fill="#c0392b"/><rect x="50" y="106" width="58" height="50" rx="5" fill="#2a2f3a"/><g stroke="#4a5160" stroke-width="4"><path d="M58 116h42M58 126h42M58 136h42M58 146h42"/></g><circle cx="148" cy="132" r="22" fill="#2a2f3a"/><circle cx="148" cy="132" r="13" fill="#4a5160"/><path d="M40 96V74h144v22" fill="none" stroke="#2a2f3a" stroke-width="8"/><circle cx="66" cy="172" r="12" fill="#22262f"/><circle cx="158" cy="172" r="12" fill="#22262f"/><rect x="118" y="82" width="34" height="14" rx="3" fill="#f5b82e"/>',
  ),
  candle: wrap(
    ['#1c2c5c', '#060d22'],
    '#040918',
    '<circle cx="112" cy="84" r="70" fill="#f5b82e" opacity=".22" filter="url(#s)"/><rect x="66" y="110" width="28" height="64" rx="4" fill="#efe3c8"/><rect x="100" y="92" width="28" height="82" rx="4" fill="#f6ecd5"/><rect x="134" y="122" width="26" height="52" rx="4" fill="#e6d8b8"/><g fill="#ffd45e"><path d="M80 78c9 14 9 24 0 28-9-4-9-14 0-28z"/><path d="M114 56c11 17 11 29 0 34-11-5-11-17 0-34z"/><path d="M147 92c8 13 8 22 0 26-8-4-8-13 0-26z"/></g>',
  ),
};

const b = await chromium.launch();
const page = await b.newPage();
const raster = (svg, w, h, type, q) =>
  page.evaluate(
    async ([svg, w, h, type, q]) => {
      const img = new Image();
      img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
      await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      return c.toDataURL(type, q).split(',')[1];
    },
    [svg, w, h, type, q],
  );
for (const [k, svg] of Object.entries(S)) {
  const buf = Buffer.from(await raster(svg, 448, 448, 'image/webp', 0.82), 'base64');
  writeFileSync(join(pub, 'demo', `${k}.webp`), buf);
  console.log(k, buf.length);
}
const icon = readFileSync(join(pub, 'icons/icon.svg'), 'utf8').replace(
  '<svg ',
  '<svg width="512" height="512" ',
);
for (const n of [192, 512])
  writeFileSync(
    join(pub, `icons/icon-${n}.png`),
    Buffer.from(await raster(icon, n, n, 'image/png'), 'base64'),
  );
await b.close();

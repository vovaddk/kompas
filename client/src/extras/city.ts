/**
 * Намальоване місто навколо адреси: квартали, вулиці, парки, річка. Вигадане, як і самі точки.
 * 110 одиниць креслення дорівнюють 500 м; центр креслення стоїть на адресі.
 */
export const UNITS_PER_M = 110 / 500;
export const CITY = 4400;

const H = CITY / 2;
/** Генератор із зерном: місто однакове на кожному пристрої. */
function blocks(): string {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let d = '';
  for (let x = -H; x < H; x += 88)
    for (let y = -H, row = 0; y < H; y += 80, row++) {
      const w = Math.round(40 + rnd() * 32);
      const h = Math.round(34 + rnd() * 28);
      if (rnd() < 0.1) continue;
      d += `M${x + (row % 2) * 16 + 6} ${y}h${w - 12}q6 0 6 6v${h - 12}q0 6-6 6h-${w - 12}q-6 0-6-6v-${h - 12}q0-6 6-6z`;
    }
  return d;
}

function streets(): string {
  const at = (n: number) => (n - 0.5) * 290 + ((n * 37) % 60) - 30;
  let d = '';
  for (let n = -7; n <= 8; n++) d += `M${-H} ${at(n)}h${CITY}M${at(n) + 40} ${-H}v${CITY}`;
  return d;
}
const PARKS = 'M160-370q120-30 170 60t-40 140-150-30zM-220 130q70-40 150 0t40 130-160 10zM-900-420q160-60 240 40t-60 200-230-60zM820 420q180-40 240 90t-90 190-220-80zM-760 760q140-70 230 20t-30 190-220-40zM640-980q150-40 210 70t-60 170-210-60z';
const RIVER = `M${-H} 640C-900 480-520 560-210 370S420 310 760 110 1500-60 ${H}-380`;
const AVENUE = `M${-H}-520C-1200-420-520-330-180-60S110-10 300 60 800 420 ${H} 760`;

export function citySvg(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `${-H} ${-H} ${CITY} ${CITY}`);
  svg.innerHTML = `<defs><radialGradient id="city-fade"><stop offset=".72" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient><mask id="city-mask" maskUnits="userSpaceOnUse" x="${-H}" y="${-H}" width="${CITY}" height="${CITY}"><circle r="${H}" fill="url(#city-fade)"/></mask></defs><g mask="url(#city-mask)"><circle r="${H}" class="c-land"/><g transform="rotate(-9)"><path class="c-block" d="${blocks()}"/><path class="c-case" d="${streets()}"/><path class="c-street" d="${streets()}"/><path class="c-park" d="${PARKS}"/></g><path class="c-river" d="${RIVER}"/><path class="c-case wide" d="${AVENUE}"/><path class="c-street wide" d="${AVENUE}"/></g>`;
  return svg;
}

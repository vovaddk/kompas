/** Малюнки в одному наборі фарб. Бурштин лише там, де намальовано світло. */
const F = { ink: 'var(--ink)', mid: 'var(--link)', pale: 'var(--paper)', plate: 'var(--sunken)', sun: 'var(--sun)' };
type P = { id: string };

const S: Record<string, preact.ComponentChildren> = {
  purpose: (<><path d="M19 15h18l8 8v27H19z" fill={F.pale} stroke={F.ink} stroke-width="2" /><path d="M37 15v8h8M25 29h14M25 35h14M25 41h8" stroke={F.ink} stroke-width="2" /><circle cx="45" cy="45" r="8" fill={F.ink} /><path d="M41.5 45h7M45.500 42l3 3-3 3" stroke={F.pale} stroke-width="2" /></>),
  who: (<><circle cx="25" cy="25" r="6.5" fill={F.mid} /><circle cx="42" cy="28" r="5" fill={F.pale} stroke={F.ink} stroke-width="2" /><path d="M13 49c0-9 5.5-14 12-14s12 5 12 14z" fill={F.ink} /><path d="M39 49h13c0-7-4-11-10-11-2 0-3.5.5-5 1.5" stroke={F.ink} stroke-width="2" /></>),
  data: (<><rect x="14" y="18" width="36" height="28" rx="4" fill={F.pale} stroke={F.ink} stroke-width="2" /><circle cx="24" cy="29" r="4" fill={F.mid} /><path d="M18 40c0-4 2.5-6 6-6s6 2 6 6M35 27h9M35 33h9M35 39h6" stroke={F.ink} stroke-width="2" /></>),
  privacy: (<><path d="M32 12l16 6v13c0 10-7 17-16 21-9-4-16-11-16-21V18z" fill={F.pale} stroke={F.ink} stroke-width="2" /><rect x="25" y="30" width="14" height="11" rx="2.5" fill={F.ink} /><path d="M28 30v-3a4 4 0 0 1 8 0v3" stroke={F.ink} stroke-width="2.2" /></>),
  terms: (<><rect x="15" y="18" width="34" height="31" rx="4" fill={F.pale} stroke={F.ink} stroke-width="2" /><path d="M15 27h34M24 13v8M40 13v8" stroke={F.ink} stroke-width="2" /><circle cx="32" cy="38" r="7" fill={F.mid} /><path d="M32 34v4l3 2" stroke={F.pale} stroke-width="2" /></>),
  statuses: (<><path d="M16 32h32" stroke={F.mid} stroke-width="2" /><circle cx="16" cy="32" r="5" fill={F.ink} /><circle cx="32" cy="32" r="5" fill={F.ink} /><circle cx="48" cy="32" r="8" fill={F.pale} stroke={F.ink} stroke-width="2" /><path d="M44.5 32l2.5 2.5 4.5-5" stroke={F.ink} stroke-width="2.2" /></>),
  contacts: (<><path d="M20 15h8l4 10-5 3.5c2 5 4 7 9 9l3.5-5L50 36.500V45c0 2-2 4-4 4C31 48 16 33 16 19c0-2 2-4 4-4z" fill={F.ink} /><path d="M39 15a10 10 0 0 1 10 10M39 21a4 4 0 0 1 4 4" stroke={F.mid} stroke-width="2.4" /></>),
  lamp: (<><path d="M32 6v12" stroke={F.ink} stroke-width="2" /><path d="M21 33c0-8 5-15 11-15s11 7 11 15z" fill={F.ink} /><path d="M20 35h24l9 18H11z" fill={F.sun} opacity=".42" /><circle cx="32" cy="36" r="4.5" fill={F.sun} /></>),
  generator: (<><rect x="11" y="25" width="42" height="22" rx="4" fill={F.ink} /><rect x="16" y="30" width="14" height="12" rx="2" fill={F.mid} /><path d="M41 28l-6 9h5l-2 7 8-10h-5l3-6z" fill={F.sun} /><path d="M18 25v-6h28v6" stroke={F.ink} stroke-width="2.6" /><path d="M16 47v5M48 47v5" stroke={F.ink} stroke-width="4" /></>),
  hub: (<><path d="M9 48 32 17l23 31z" fill={F.mid} /><path d="M32 17 22 48h20z" fill={F.ink} /><path d="M32 31l-5 17h10z" fill={F.sun} /><path d="M32 17V9h9l-2.5 3 2.5 3h-9" stroke={F.ink} stroke-width="2" fill={F.pale} /></>),
  docs: (<><rect x="14" y="14" width="25" height="34" rx="3" fill={F.pale} stroke={F.ink} stroke-width="2" /><path d="M20 23h13M20 30h13M20 37h7" stroke={F.ink} stroke-width="2" /><circle cx="41" cy="39" r="8" fill={F.plate} stroke={F.ink} stroke-width="2" /><path d="M47 45l6 6" stroke={F.ink} stroke-width="3.4" /></>),
  queue: (<><rect x="21" y="9" width="22" height="46" rx="5" fill={F.ink} /><rect x="24" y="15" width="16" height="32" rx="1.5" fill={F.pale} /><rect x="27" y="19" width="10" height="6" rx="1.5" fill={F.ink} /><rect x="27" y="28" width="10" height="6" rx="1.5" fill={F.mid} /><rect x="27" y="37" width="10" height="6" rx="1.5" fill={F.mid} /></>),
};

export const Art = ({ id }: P) => (
  <svg class="art" viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <rect width="64" height="64" rx="16" fill={F.plate} />
    {S[id] ?? S.purpose}
  </svg>
);

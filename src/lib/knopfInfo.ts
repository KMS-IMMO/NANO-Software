// Macht aus Text-Knöpfen Icons und zeigt beim Drüberfahren einen Info-Block (siehe knopfIcons.ts).
// Arbeitet zentral für die ganze App: React rendert die Knöpfe wie bisher, hier werden nur Klassen,
// eine CSS-Variable und Daten-Attribute ergänzt. Die DOM-Struktur bleibt unverändert, der Text bleibt im Knopf.
import { KNOEPFE } from './knopfIcons';
import { ICON_SVG } from './knopfIconsSvg';

const GEFAHR = new Set(['Trash2', 'ArchiveRestore']);
const NACH_TEXT = new Map(KNOEPFE.map((k) => [k[0], k]));
const URL_CACHE = new Map<string, string>();
const iconUrl = (n: string) => {
  let u = URL_CACHE.get(n);
  if (!u) { u = `url("data:image/svg+xml,${encodeURIComponent(ICON_SVG[n] ?? '')}")`; URL_CACHE.set(n, u); }
  return u;
};
const beschriftung = (b: HTMLElement) => (b.textContent ?? '').replace(/\s+/g, ' ').trim();

function knopfPruefen(b: HTMLButtonElement) {
  if (b.dataset.ohneIcon !== undefined || b.closest('[data-ohne-icon]')) return;
  const k = NACH_TEXT.get(beschriftung(b));
  if (k && ICON_SVG[k[1]]) {
    if (b.dataset.ik !== k[0]) {
      b.dataset.ik = k[0];
      b.classList.add('ik'); b.classList.toggle('ik-gefahr', GEFAHR.has(k[1]));
      b.style.setProperty('--ik', iconUrl(k[1]));
    }
  } else if (b.dataset.ik) {
    delete b.dataset.ik; b.classList.remove('ik', 'ik-gefahr'); b.style.removeProperty('--ik');
  }
}

// ---------- Info-Block ----------
let tip: HTMLDivElement | null = null;
let aktiv: HTMLButtonElement | null = null;
let timer = 0;

function inhalt(b: HTMLButtonElement): [string, string] | null {
  const k = b.dataset.ik ? NACH_TEXT.get(b.dataset.ik) : undefined;
  const eigen = b.dataset.ikTitle ?? b.getAttribute('title') ?? '';
  if (k) return [k[2], eigen && eigen !== k[2] ? eigen : k[3]];
  if (eigen) return eigen.length <= 40 ? [eigen, ''] : ['', eigen];
  return null;
}

function zeigen(b: HTMLButtonElement) {
  const c = inhalt(b); if (!c || !b.isConnected) return;
  if (!tip) { tip = document.createElement('div'); tip.className = 'knopf-info'; tip.setAttribute('role', 'tooltip'); document.body.appendChild(tip); }
  tip.replaceChildren();
  if (c[0]) { const e = document.createElement('b'); e.textContent = c[0]; tip.appendChild(e); }
  if (c[1]) { const e = document.createElement('span'); e.textContent = c[1]; tip.appendChild(e); }
  tip.classList.remove('oben');
  tip.style.left = '0px'; tip.style.top = '0px'; tip.classList.add('an');
  // Bei vergrößerter Schrift (zoom auf <html>) Bildschirm- in CSS-Pixel umrechnen
  const null0 = tip.getBoundingClientRect();
  tip.style.left = '100px';
  const f = (tip.getBoundingClientRect().left - null0.left) / 100 || 1;
  const r = b.getBoundingClientRect(); const w = tip.offsetWidth * f; const h = tip.offsetHeight * f;
  const mitte = r.left + r.width / 2;
  const x = Math.max(8, Math.min(mitte - w / 2, innerWidth - w - 8));
  let y = r.bottom + 10;
  if (y + h > innerHeight - 8 && r.top - h - 10 > 8) { y = r.top - h - 10; tip.classList.add('oben'); }
  tip.style.left = `${(x - null0.left) / f}px`; tip.style.top = `${(y - null0.top) / f}px`;
  tip.style.setProperty('--pfeil', `${(mitte - x) / f}px`);
  b.setAttribute('aria-describedby', 'knopf-info'); tip.id = 'knopf-info';
}
// Der „title“ bleibt am Knopf (Bedienung, Tests). Nur solange die Maus darauf steht, wird er weggenommen,
// damit nicht zusätzlich die graue Browser-Notiz erscheint.
function titelWeg(b: HTMLButtonElement) {
  const t = b.getAttribute('title'); if (t) { b.dataset.ikTitle = t; b.removeAttribute('title'); }
}
function titelZurueck(b: HTMLButtonElement | null) {
  if (b?.dataset.ikTitle !== undefined) { if (!b.hasAttribute('title')) b.setAttribute('title', b.dataset.ikTitle); delete b.dataset.ikTitle; }
}
function verstecken() {
  clearTimeout(timer); aktiv?.removeAttribute('aria-describedby'); titelZurueck(aktiv); aktiv = null; tip?.classList.remove('an');
}
function ziel(e: Event) {
  const b = (e.target as Element | null)?.closest?.('button');
  return b && !b.disabled && (b.dataset.ik || b.hasAttribute('title') || b.dataset.ikTitle !== undefined) ? (b as HTMLButtonElement) : null;
}

let gestartet = false;
export function knopfIconsStarten() {
  if (gestartet || typeof document === 'undefined') return; gestartet = true;
  const offen = new Set<HTMLButtonElement>(); let geplant = false;
  const merken = (n: Node | null) => {
    if (!n) return;
    const el = n.nodeType === 1 ? (n as Element) : n.parentElement; if (!el) return;
    const b = el.closest('button'); if (b) offen.add(b as HTMLButtonElement);
    if (n.nodeType === 1) el.querySelectorAll('button').forEach((x) => offen.add(x));
  };
  const abarbeiten = () => { geplant = false; offen.forEach(knopfPruefen); offen.clear(); };
  new MutationObserver((liste) => {
    for (const m of liste) { merken(m.target); m.addedNodes.forEach(merken); }
    if (!geplant && offen.size) { geplant = true; queueMicrotask(abarbeiten); }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  document.querySelectorAll('button').forEach((b) => knopfPruefen(b));

  // Nur echte Mausbewegungen zählen: rutscht der Inhalt unter der ruhenden Maus weg (z. B. nach Löschen einer Zeile),
  // erscheint kein Info-Block und der Knopf behält seinen „title“.
  let mx = -1, my = -1;
  document.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; }, true);
  document.addEventListener('pointerover', (e) => {
    if (e.clientX === mx && e.clientY === my) return;
    const b = ziel(e); if (b === aktiv) return;
    verstecken(); if (!b) return;
    aktiv = b; titelWeg(b); timer = window.setTimeout(() => aktiv === b && zeigen(b), 280);
  });
  document.addEventListener('focusin', (e) => {
    const b = ziel(e); verstecken();
    if (b && b.matches(':focus-visible')) { aktiv = b; titelWeg(b); zeigen(b); }
  });
  document.addEventListener('focusout', verstecken);
  document.addEventListener('pointerdown', verstecken, true);
  document.addEventListener('scroll', verstecken, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') verstecken(); });
  window.addEventListener('blur', verstecken);
}

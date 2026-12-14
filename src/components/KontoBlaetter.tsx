// Kontenauswahl zum Blättern (Serkans Wunsch vom 14.12.2026, Vorschlag „Karteikarte“ gewählt):
// ein Konto pro Karteikarte, Stapel dahinter, blättern mit Pfeilen, Mausrad, Wischen oder ← →,
// Register nach Kontengruppen. Die Suche oben im Schritt „Konto“ bleibt: ein Treffer blättert direkt zur passenden Karte.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as KE, type PointerEvent as PE } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Row } from '../db';

const DAUER = 640;

type Wechsel = { alt: number; neu: number; vor: boolean; t: number } | null;

/** Blättert zu `ziel` und merkt sich das alte Blatt kurz, damit es sichtbar umgeschlagen werden kann */
function useBlaettern(anzahl: number, start: number) {
  const [blatt, setBlatt] = useState(start);
  const [wechsel, setWechsel] = useState<Wechsel>(null);
  const ref = useRef(start); ref.current = blatt;
  const timer = useRef(0);
  const gehe = (ziel: number) => {
    const z = Math.max(0, Math.min(anzahl - 1, ziel));
    if (z === ref.current) return;
    clearTimeout(timer.current);
    setWechsel({ alt: ref.current, neu: z, vor: z > ref.current, t: Date.now() });
    setBlatt(z); ref.current = z;
    timer.current = window.setTimeout(() => setWechsel(null), DAUER);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return { blatt, wechsel, gehe };
}

/** Wischen, Mausrad und Pfeiltasten */
/** Hält den aktiven Register-Reiter im sichtbaren Bereich */
function useReiterSichtbar(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = ref.current?.querySelector<HTMLElement>('button.an'); const r = ref.current; if (b && r) r.scrollTo({ left: r.scrollLeft + b.getBoundingClientRect().left - r.getBoundingClientRect().left - r.clientWidth / 2 + b.clientWidth / 2, behavior: 'smooth' }); }, [dep]);
  return ref;
}

function useGesten(vor: () => void, zurueck: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const wisch = useRef<{ x: number; y: number } | null>(null);
  const sperre = useRef(0);
  const fn = useRef({ vor, zurueck }); fn.current = { vor, zurueck };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const rad = (e: WheelEvent) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(d) < 4) return;
      e.preventDefault();
      if (Date.now() < sperre.current) return;
      sperre.current = Date.now() + 260;
      (d > 0 ? fn.current.vor : fn.current.zurueck)();
    };
    el.addEventListener('wheel', rad, { passive: false });
    return () => el.removeEventListener('wheel', rad);
  }, []);
  const runter = (e: PE) => { wisch.current = { x: e.clientX, y: e.clientY }; };
  const los = (e: PE) => {
    const w = wisch.current; wisch.current = null; if (!w) return;
    const dx = e.clientX - w.x;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - w.y)) (dx < 0 ? fn.current.vor : fn.current.zurueck)();
  };
  const taste = (e: KE) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); fn.current.vor(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); fn.current.zurueck(); }
  };
  return { box, runter, los, taste };
}

const Tags = ({ k }: { k: Row }) => <>
  {(k.hdl || k.hwl) ? <i className="krad-tag">§ 35a</i> : null}
  {k.rechnung_pflicht ? <i className="krad-tag">Rg.-Nr.</i> : null}
</>;

export function KontoKarten({ konten, wert, onWahl }: { konten: Row[]; wert: number | null; onWahl: (id: number) => void }) {
  const start = Math.max(0, konten.findIndex((k) => Number(k.id) === wert));
  const { blatt, wechsel, gehe } = useBlaettern(konten.length, start);
  const setze = (i: number) => { gehe(i); const k = konten[Math.max(0, Math.min(konten.length - 1, i))]; if (k) onWahl(Number(k.id)); };
  const g = useGesten(() => setze(blatt + 1), () => setze(blatt - 1));
  useEffect(() => { if (konten[start] && wert == null) onWahl(Number(konten[start].id)); }, []);
  useEffect(() => { const i = konten.findIndex((k) => Number(k.id) === wert); if (i >= 0 && i !== blatt) gehe(i); }, [wert, konten]);
  // Register: erste Karte jeder Kontengruppe
  const gruppen = useMemo(() => {
    const m: { name: string; i: number }[] = [];
    konten.forEach((k, i) => { const n = String(k.gruppe ?? 'Sonstige'); if (!m.some((x) => x.name === n)) m.push({ name: n, i }); });
    return m;
  }, [konten]);
  const gruppeJetzt = String(konten[blatt]?.gruppe ?? 'Sonstige');
  const reiter = useReiterSichtbar(gruppeJetzt);

  const karte = (i: number, cls: string, key: string) => {
    const k = konten[i]; if (!k) return null;
    return (
      <div key={key} className={'kk-karte ' + cls}>
        <div className="kk-kopf"><span className="kk-gruppe">{k.gruppe}</span><span className="kk-zahl">{i + 1} / {konten.length}</span></div>
        <div className="kk-nummer">{k.nummer}</div>
        <div className="kk-name">{k.name}</div>
        <div className="kk-fuss"><span className="kk-art">{k.art}</span><Tags k={k} /></div>
      </div>);
  };
  return (
    <div className="kk">
      <div ref={reiter} className="kk-register">{gruppen.map((x) => <button key={x.name} data-ohne-icon className={x.name === gruppeJetzt ? 'an' : ''} onClick={() => setze(x.i)}>{x.name}</button>)}</div>
      <div className="kk-buehne">
        <button className="kk-pfeil" aria-label="Vorheriges Konto" data-ohne-icon disabled={blatt === 0} onClick={() => setze(blatt - 1)}><ChevronLeft size={22} /></button>
        <div ref={g.box} className="kk-stapel" tabIndex={0} role="listbox" aria-label="Buchungskonto" onPointerDown={g.runter} onPointerUp={g.los} onKeyDown={g.taste}>
          {konten[blatt + 2] && <div className="kk-karte kk-hinten2" />}
          {konten[blatt + 1] && <div className="kk-karte kk-hinten1" />}
          {karte(blatt, 'kk-vorn' + (wechsel ? (wechsel.vor ? ' kk-rauf' : ' kk-zurueck') : ''), 'v' + blatt + (wechsel?.t ?? ''))}
          {wechsel?.vor && karte(wechsel.alt, 'kk-weg', 'w' + wechsel.t)}
        </div>
        <button className="kk-pfeil" aria-label="Nächstes Konto" data-ohne-icon disabled={blatt >= konten.length - 1} onClick={() => setze(blatt + 1)}><ChevronRight size={22} /></button>
      </div>
      <div className="kk-leiste"><span style={{ width: `${((blatt + 1) / konten.length) * 100}%` }} /></div>
    </div>
  );
}

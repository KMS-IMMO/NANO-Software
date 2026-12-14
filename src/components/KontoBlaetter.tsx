// Kontenauswahl zum Blättern (Serkans Wunsch vom 14.12.2026). Zwei Vorschläge zur Auswahl:
//   „karte“: ein Konto pro Karteikarte, Stapel dahinter, blättern mit Pfeilen, Mausrad, Wischen oder ← →
//   „buch“:  Buchseiten mit 6 Konten je Seite, Register nach Kontengruppen, Seite umblättern wie im Buch
// Die Suche oben im Schritt „Konto“ bleibt: ein Treffer blättert direkt zur passenden Karte bzw. Seite.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as KE, type PointerEvent as PE } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Row } from '../db';

export type BlaetterArt = 'karte' | 'buch';
const JE_SEITE = 6;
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

/** Wischen, Mausrad und Pfeiltasten für beide Ansichten */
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

/* ---------- Vorschlag 1: Karteikarten ---------- */

function KontoKarten({ konten, wert, onWahl }: { konten: Row[]; wert: number | null; onWahl: (id: number) => void }) {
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

/* ---------- Vorschlag 2: Buchseiten mit Register ---------- */

function KontoBuch({ konten, wert, onWahl }: { konten: Row[]; wert: number | null; onWahl: (id: number) => void }) {
  // Seiten: je Kontengruppe so viele Seiten wie nötig, 6 Konten pro Seite
  const seiten = useMemo(() => {
    const s: { gruppe: string; konten: Row[] }[] = [];
    const nachGruppe = new Map<string, Row[]>();
    for (const k of konten) { const n = String(k.gruppe ?? 'Sonstige'); if (!nachGruppe.has(n)) nachGruppe.set(n, []); nachGruppe.get(n)!.push(k); }
    for (const [gruppe, l] of nachGruppe) for (let i = 0; i < l.length; i += JE_SEITE) s.push({ gruppe, konten: l.slice(i, i + JE_SEITE) });
    return s;
  }, [konten]);
  const seiteVon = (id: number | null) => Math.max(0, seiten.findIndex((s) => s.konten.some((k) => Number(k.id) === id)));
  const { blatt, wechsel, gehe } = useBlaettern(seiten.length, seiteVon(wert));
  const g = useGesten(() => gehe(blatt + 1), () => gehe(blatt - 1));
  useEffect(() => { if (wert == null && seiten[0]?.konten[0]) onWahl(Number(seiten[0].konten[0].id)); }, [seiten.length]);
  useEffect(() => { const i = seiteVon(wert); if (wert != null && i !== blatt) gehe(i); }, [wert, seiten]);
  const reiter = useReiterSichtbar(seiten[blatt]?.gruppe);
  const register = useMemo(() => seiten.reduce<{ name: string; i: number }[]>((m, s, i) => (m.some((x) => x.name === s.gruppe) ? m : [...m, { name: s.gruppe, i }]), []), [seiten]);

  const seite = (i: number, cls: string, key: string) => {
    const s = seiten[i]; if (!s) return null;
    const nr = seiten.slice(0, i + 1).filter((x) => x.gruppe === s.gruppe).length, von = seiten.filter((x) => x.gruppe === s.gruppe).length;
    return (
      <div key={key} className={'kb-seite ' + cls}>
        <div className="kb-kopf"><b>{s.gruppe}</b>{von > 1 && <span className="muted"> · Teil {nr} von {von}</span>}<span className="grow" /><span className="kb-seitenzahl">Seite {i + 1}</span></div>
        <div className="kb-raster">
          {s.konten.map((k) => (
            <button key={k.id} data-ohne-icon className={'kb-konto' + (Number(k.id) === wert ? ' an' : '')} onClick={() => onWahl(Number(k.id))}>
              <span className="kb-oben"><b>{k.nummer}</b><Tags k={k} /></span><span className="kb-name">{k.name}</span>
            </button>))}
        </div>
      </div>);
  };
  return (
    <div className="kb">
      <div ref={reiter} className="kb-register">{register.map((x) => <button key={x.name} data-ohne-icon className={seiten[blatt]?.gruppe === x.name ? 'an' : ''} onClick={() => gehe(x.i)}>{x.name}</button>)}</div>
      <div ref={g.box} className="kb-buch" tabIndex={0} aria-label="Buchungskonten" onPointerDown={g.runter} onPointerUp={g.los} onKeyDown={g.taste}>
        {seite(wechsel && !wechsel.vor ? wechsel.alt : blatt, 'kb-unten', 'u' + (wechsel && !wechsel.vor ? wechsel.alt : blatt))}
        {wechsel && (wechsel.vor ? seite(wechsel.alt, 'kb-umschlagen', 'a' + wechsel.t) : seite(blatt, 'kb-zurueckschlagen', 'z' + wechsel.t))}
      </div>
      <div className="kb-fuss">
        <button className="kk-pfeil klein" aria-label="Seite zurück" data-ohne-icon disabled={blatt === 0} onClick={() => gehe(blatt - 1)}><ChevronLeft size={18} /></button>
        <div className="kb-punkte">{seiten.map((_, i) => <span key={i} className={i === blatt ? 'an' : ''} onClick={() => gehe(i)} />)}</div>
        <button className="kk-pfeil klein" aria-label="Seite vor" data-ohne-icon disabled={blatt >= seiten.length - 1} onClick={() => gehe(blatt + 1)}><ChevronRight size={18} /></button>
      </div>
    </div>
  );
}

export function KontoBlaetter(p: { art: BlaetterArt; konten: Row[]; wert: number | null; onWahl: (id: number) => void }) {
  return p.art === 'buch' ? <KontoBuch {...p} /> : <KontoKarten {...p} />;
}

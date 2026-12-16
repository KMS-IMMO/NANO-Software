// Rückgängig-Pfeil für die Abrechnung: nimmt Änderungen an den Eingaben zur Abrechnung Schritt für Schritt zurück
// (und mit dem Pfeil nach vorn wieder her). Der Verlauf gilt je Liegenschaft und Jahr, solange NEOSS offen ist.
import { useEffect, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { standLesen, standZurueckschreiben, tabellenText, unterschied, type Stand } from '../logic/rueckgaengig';

type Schritt = { stand: Stand; was: string[]; zeit: string };
type Verlauf = { letzter: Stand | null; zurueck: Schritt[]; vor: Schritt[] };
const MAX = 50;

// Außerhalb der Seite gemerkt: bleibt beim Wechsel auf eine andere Seite und zurück erhalten
const verlaeufe = new Map<string, Verlauf>();
let kette: Promise<unknown> = Promise.resolve();
const nacheinander = <T,>(f: () => Promise<T>): Promise<T> => { const p = kette.then(f, f); kette = p.catch(() => {}); return p; };
const uhrzeit = () => new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export function useRueckgaengig(objekt: number | '', jahr: number) {
  const key = `${objekt}|${jahr}`;
  const [, setNeu] = useState(0);
  const neu = () => setNeu((n) => n + 1);
  const v = verlaeufe.get(key);

  /** Vor jeder Neuberechnung aufrufen: hat sich der Stand seit dem letzten Mal geändert, wird der alte Stand ein Schritt zurück */
  const merken = () => nacheinander(async () => {
    if (objekt === '' || !(jahr >= 1900 && jahr <= 2200)) return;
    const s = await standLesen(Number(objekt), jahr);
    let x = verlaeufe.get(key);
    if (!x) verlaeufe.set(key, x = { letzter: null, zurueck: [], vor: [] });
    if (x.letzter) {
      const was = unterschied(x.letzter, s);
      if (was.length) {
        x.zurueck.push({ stand: x.letzter, was, zeit: uhrzeit() });
        if (x.zurueck.length > MAX) x.zurueck.shift();
        x.vor = [];
      }
    }
    x.letzter = s;
    neu();
  });

  const gehen = (richtung: 'zurueck' | 'vor') => nacheinander(async (): Promise<string | null> => {
    const x = verlaeufe.get(key);
    const schritt = x?.[richtung].pop();
    if (!x || !schritt || objekt === '') return null;
    const jetzt = await standLesen(Number(objekt), jahr);
    try { await standZurueckschreiben(Number(objekt), jahr, schritt.stand); }
    catch (e) { x[richtung].push(schritt); neu(); throw e; }
    (richtung === 'zurueck' ? x.vor : x.zurueck).push({ stand: jetzt, was: schritt.was, zeit: schritt.zeit });
    x.letzter = schritt.stand;
    neu();
    return richtung === 'zurueck' ? `Rückgängig gemacht: ${tabellenText(schritt.was)}.` : `Wiederhergestellt: ${tabellenText(schritt.was)}.`;
  });

  return {
    merken,
    zurueck: () => gehen('zurueck'),
    vor: () => gehen('vor'),
    naechsterZurueck: v?.zurueck[v.zurueck.length - 1],
    naechsterVor: v?.vor[v.vor.length - 1],
    anzahl: v?.zurueck.length ?? 0,
  };
}

/** Pfeile „Rückgängig“ und „Wiederherstellen“; danach neu berechnen (fertig). Auch mit ⌘Z / Strg+Z und ⇧⌘Z / Strg+Y. */
export function RueckgaengigKnoepfe({ r, gesperrt, fertig }: { r: ReturnType<typeof useRueckgaengig>; gesperrt?: boolean; fertig: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [meldung, setMeldung] = useState('');
  useEffect(() => { if (!meldung) return; const t = window.setTimeout(() => setMeldung(''), 6000); return () => clearTimeout(t); }, [meldung]);
  const los = async (richtung: 'zurueck' | 'vor') => {
    if (busy || gesperrt) return;
    setBusy(true);
    try { const t = await (richtung === 'zurueck' ? r.zurueck() : r.vor()); if (t) { setMeldung(t); fertig(t); } }
    catch (e) { const t = `Rückgängig ging nicht: ${e instanceof Error ? e.message : String(e)}`; setMeldung(t); fertig(t); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    const taste = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const ziel = e.target as HTMLElement | null;
      // In Eingabefeldern bleibt ⌘Z das normale Rückgängig für den Text
      if (ziel && (ziel.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ziel.tagName))) return;
      if (document.querySelector('.modal-bg, .modal')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); los('zurueck'); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); los('vor'); }
    };
    window.addEventListener('keydown', taste);
    return () => window.removeEventListener('keydown', taste);
  });
  const z = r.naechsterZurueck, v = r.naechsterVor;
  return (
    <div className="rueckgaengig">
      <button type="button" onClick={() => los('zurueck')} disabled={busy || gesperrt || !z}
        title={gesperrt ? 'Abgeschlossen: keine Änderungen möglich' : z ? `Rückgängig (⌘Z): ${tabellenText(z.was)} (${z.zeit} Uhr)` : 'Rückgängig: noch keine Änderung'}>
        <Undo2 size={16} />Rückgängig{r.anzahl ? <small> {r.anzahl}</small> : null}</button>
      <button type="button" onClick={() => los('vor')} disabled={busy || gesperrt || !v}
        title={v ? `Wiederherstellen (⇧⌘Z): ${tabellenText(v.was)}` : 'Wiederherstellen: nichts rückgängig gemacht'}>
        <Redo2 size={16} />Wiederherstellen</button>
      {meldung && <span className="rueckgaengig-meldung">{meldung}</span>}
    </div>
  );
}

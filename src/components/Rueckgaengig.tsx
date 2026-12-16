// Rückgängig-Pfeil für die Abrechnung: nimmt Änderungen Schritt für Schritt zurück (und mit dem Pfeil nach vorn wieder her),
// so oft man will bis zum Anfang. Der Verlauf liegt je Liegenschaft und Jahr in der Datenbank und übersteht einen Neustart.
import { useEffect, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { eingabenMerken, schrittAusfuehren, uebersicht, type Uebersicht } from '../logic/rueckgaengig';

let kette: Promise<unknown> = Promise.resolve();
const nacheinander = <T,>(f: () => Promise<T>): Promise<T> => { const p = kette.then(f, f); kette = p.catch(() => {}); return p; };
const LEER: Uebersicht = { zurueck: 0, vor: 0, obenZurueck: null, obenVor: null };

export function useRueckgaengig(objekt: number | '', jahr: number) {
  const [u, setU] = useState<Uebersicht>(LEER);
  const gueltig = objekt !== '' && jahr >= 1900 && jahr <= 2200;
  const laden = async () => { setU(gueltig ? await uebersicht(Number(objekt), jahr) : LEER); };
  useEffect(() => { setU(LEER); }, [objekt, jahr]);

  /** Vor jeder Neuberechnung aufrufen: geänderte Eingaben werden ein Schritt; danach die Pfeile auffrischen */
  const merken = () => nacheinander(async () => {
    if (!gueltig) return;
    try { await eingabenMerken(Number(objekt), jahr); } catch (e) { console.warn('Rückgängig: Stand nicht gemerkt', e); }
    await laden().catch(() => {});
  });
  const gehen = (richtung: 'zurueck' | 'vor') => nacheinander(async () => {
    if (!gueltig) return null;
    try { return await schrittAusfuehren(Number(objekt), jahr, richtung); }
    finally { await laden().catch(() => {}); }
  });
  return { ...u, merken, zurueckGehen: () => gehen('zurueck'), vorGehen: () => gehen('vor') };
}

/** Pfeile „Rückgängig“ und „Wiederherstellen“; danach neu berechnen (fertig). Auch mit ⌘Z / Strg+Z und ⇧⌘Z / Strg+Y. */
export function RueckgaengigKnoepfe({ r, gesperrt, fertig }: { r: ReturnType<typeof useRueckgaengig>; gesperrt?: boolean; fertig: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [meldung, setMeldung] = useState('');
  useEffect(() => { if (!meldung) return; const t = window.setTimeout(() => setMeldung(''), 8000); return () => clearTimeout(t); }, [meldung]);
  const los = async (richtung: 'zurueck' | 'vor') => {
    if (busy || gesperrt) return;
    setBusy(true);
    try { const t = await (richtung === 'zurueck' ? r.zurueckGehen() : r.vorGehen()); if (t) { setMeldung(t); fertig(t); } }
    catch (e) { const t = `Ging nicht: ${e instanceof Error ? e.message : String(e)}`; setMeldung(t); fertig(t); }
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
  const z = r.obenZurueck, v = r.obenVor;
  return (
    <div className="rueckgaengig">
      <button type="button" onClick={() => los('zurueck')} disabled={busy || gesperrt || !z}
        title={gesperrt ? 'Abgeschlossen: keine Änderungen möglich' : z ? `Rückgängig (⌘Z): ${z.was} (${z.zeit})` : 'Rückgängig: noch keine Änderung'}>
        <Undo2 size={16} />Rückgängig{r.zurueck ? <small> {r.zurueck}</small> : null}</button>
      <button type="button" onClick={() => los('vor')} disabled={busy || gesperrt || !v}
        title={v ? `Wiederherstellen (⇧⌘Z): ${v.was}` : 'Wiederherstellen: nichts rückgängig gemacht'}>
        <Redo2 size={16} />Wiederherstellen{r.vor ? <small> {r.vor}</small> : null}</button>
      {meldung && <span className="rueckgaengig-meldung">{meldung}</span>}
    </div>
  );
}

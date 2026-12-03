// Fenster „Kontostand laut Bank von Hand“: für Jahre, die ohne eingelesene Kontoauszüge von Hand gebucht werden.
// Je Bankkonto den Kontostand vom (Papier-)Kontoauszug an einem Stichtag eingeben. Gilt nur für Konten ohne Kontoumsätze im Zeitraum.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Landmark, Trash2, X } from 'lucide-react';
import type { Row } from '../db';
import type { Kontostand } from '../logic/kontostand';
import { bankHandListe, bankHandSpeichern, betragLesen } from '../logic/kontostart';
import { BetragFeld } from './BetragFeld';
import { DatumFeld } from './DatumFeld';
import { datum, eur } from './EntityTable';

const feld = (n: number | null | undefined) => (n == null ? '' : n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const heute = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function BankHandDialog({ objekt, jahr, k, onClose, onDone }: {
  objekt: number; jahr: number; k: Kontostand; onClose: () => void; onDone: () => void;
}) {
  // Stichtag: Ende des angezeigten Zeitraums, im laufenden Jahr höchstens heute; sonst der Tag der letzten Eingabe
  const vorschlag = k.konten.map((z) => z.hand?.datum).filter(Boolean).sort().pop() ?? (k.bis < heute() ? k.bis : heute() < k.von ? k.von : heute());
  const [tag, setTag] = useState(vorschlag);
  const [w, setW] = useState<Record<number, string>>(() => Object.fromEntries(k.konten.map((z) => [z.id, z.hand?.datum === vorschlag ? feld(z.hand.betrag) : ''])));
  const [liste, setListe] = useState<Row[] | null>(null);
  const [fehler, setFehler] = useState('');
  const [busy, setBusy] = useState(false);
  const frei = k.konten.filter((z) => !z.umsaetze);
  const laden = () => bankHandListe(objekt, jahr).then(setListe);
  useEffect(() => { laden(); }, [objekt, jahr]);
  // Werte zum gewählten Stichtag vorbelegen, falls dort schon etwas eingegeben ist
  useEffect(() => {
    if (!liste) return;
    setW(Object.fromEntries(frei.map((z) => [z.id, feld(liste.find((h) => Number(h.bankkonto_id) === z.id && h.datum === tag)?.betrag)])));
  }, [tag, liste]);

  async function speichern() {
    setFehler('');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tag ?? '')) { setFehler('Bitte den Stichtag eingeben, z. B. den Tag des Kontoauszugs.'); return; }
    if (tag.slice(0, 4) !== String(jahr)) { setFehler(`Der Stichtag muss im Jahr ${jahr} liegen.`); return; }
    const werte = frei.map((z) => ({ z, n: betragLesen(w[z.id] ?? '') }));
    const falsch = werte.find((x) => x.n !== null && !Number.isFinite(x.n));
    if (falsch) { setFehler(`Der Betrag bei „${falsch.z.name}“ ist keine Zahl. Bitte z. B. 12.345,67 eingeben.`); return; }
    setBusy(true);
    try {
      for (const { z, n } of werte) {
        const alt = liste?.find((h) => Number(h.bankkonto_id) === z.id && h.datum === tag);
        if (n !== null || alt) await bankHandSpeichern(z.id, tag, n);
      }
      onDone();
    } catch (e: any) { setFehler('Speichern fehlgeschlagen: ' + String(e?.message ?? e)); setBusy(false); }
  }
  async function entfernen(h: Row) {
    setFehler('');
    try { await bankHandSpeichern(Number(h.bankkonto_id), String(h.datum), null); await laden(); }
    catch (e: any) { setFehler(String(e?.message ?? e)); }
  }

  return createPortal(
    <div className="modal-bg" onClick={onClose}>
      <div className="modal ks-start ks-hand" onClick={(e) => e.stopPropagation()}>
        <div className="card-head"><h3 className="title-ico"><Landmark size={20} />Kontostand laut Bank von Hand</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p className="muted small">Buchst du das Jahr {jahr} von Hand, ohne Kontoauszüge einzulesen, gib hier den Kontostand vom Kontoauszug an einem Stichtag ein.
          Er gilt als „Kontostand laut Bank“ und wird mit dem Stand laut Buchungen am selben Tag verglichen. Sobald Kontoumsätze eingelesen sind, zählen wieder diese.</p>
        <div className="ks-start-liste" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); speichern(); } }}>
          <label className="ks-start-feld ks-hand-tag"><span>Stichtag (Tag des Kontoauszugs)</span>
            <DatumFeld value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Stichtag" /></label>
          {k.konten.map((z, i) => (
            <div key={z.id} className="ks-start-zeile">
              <div className="ks-start-konto"><b>{z.name}</b>{z.iban ? <div className="muted small">{z.iban}</div> : null}</div>
              {z.umsaetze
                ? <p className="muted small">Hat {z.umsaetze} eingelesene Kontoumsätze in {jahr}. Der Stand kommt aus den Umsätzen.</p>
                : <label className="ks-start-feld"><span>Kontostand am {datum(tag)} (€)</span>
                  <BetragFeld key={tag} value={w[z.id] ?? ''} autoFocus={i === 0} aria-label={`Kontostand ${z.name}`} onChange={(e) => setW((x) => ({ ...x, [z.id]: e.target.value }))}
                    onBlur={() => { const n = betragLesen(w[z.id] ?? ''); if (n !== null && Number.isFinite(n)) setW((x) => ({ ...x, [z.id]: feld(n) })); }} /></label>}
            </div>))}
        </div>
        {!!liste?.length && <div className="ks-hand-liste">
          <div className="small muted">Bisher eingegeben in {jahr}</div>
          <table className="table"><tbody>{liste.map((h) => (
            <tr key={h.bankkonto_id + h.datum}><td>{datum(h.datum)}</td><td>{h.bankkonto}</td><td className="num">{eur(Number(h.betrag))}</td>
              <td className="num"><button className="icon-btn" title={`Eingabe vom ${datum(h.datum)} entfernen`} onClick={() => entfernen(h)}><Trash2 size={15} /></button></td></tr>))}
          </tbody></table></div>}
        {fehler && <p className="error">{fehler}</p>}
        <div className="row end" style={{ marginTop: 14 }}>
          <span className="grow" />
          <button onClick={onClose} disabled={busy}>Abbrechen</button>
          <button className="primary" onClick={speichern} disabled={busy || !frei.length}>Speichern</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

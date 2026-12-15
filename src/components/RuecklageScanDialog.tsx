// Kontoauszug des Rücklagenkontos scannen (PDF, Foto, CSV, CAMT): Anfangs- und Endstand und die Umsätze lesen.
// Jede Zeile wird zugeordnet (Zuführung, Sonderzuführung, Entnahme, Zinsen, ignorieren). Übernommen werden nur
// Anfangsbestand, Endbestand, Sonderzuführungen und Entnahmen. Zuführungen kommen aus den Hausgeld-Buchungen, Zinsen errechnet NEOSS.
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScanLine, X } from 'lucide-react';
import { auszugLesen, bilderLesen } from '../logic/bank';
import { feldSpeichern } from '../logic/ruecklage';
import { eur, datum } from './EntityTable';

type Art = 'zufuehrung' | 'sonder' | 'entnahme' | 'zinsen' | 'nein';
const ART_TEXT: Record<Art, string> = { zufuehrung: 'Zuführung (Hausgeld)', sonder: 'Sonderzuführung', entnahme: 'Entnahme', zinsen: 'Zinsen / Gebühren', nein: 'nicht übernehmen' };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Vorschlag je Umsatz: Abgang = Entnahme, kleine Beträge oder „Zins“/„Entgelt“ im Text = Zinsen/Gebühren, sonst Zuführung */
export function artVorschlag(u: { betrag: number; verwendungszweck?: string; gegenpartei?: string }): Art {
  const t = `${u.verwendungszweck ?? ''} ${u.gegenpartei ?? ''}`.toLowerCase();
  if (/zins|entgelt|geb(ü|ue)hr|abschluss|kontof(ü|ue)hrung|kapitalertrag|soli/.test(t)) return 'zinsen';
  if (u.betrag < 0) return 'entnahme';
  if (/sonder/.test(t)) return 'sonder';
  return 'zufuehrung';
}

export function RuecklageScanDialog({ objektId, jahr, onClose, onDone }: { objektId: number; jahr: number; onClose: () => void; onDone: (t: string) => void }) {
  const [stand, setStand] = useState('');
  const [fehler, setFehler] = useState('');
  const [daten, setDaten] = useState<{ anfang?: number; ende?: number; hinweis?: string; zeilen: { datum: string; betrag: number; text: string; art: Art }[] } | null>(null);
  const [mitAnfang, setMitAnfang] = useState(true);
  const [mitEnde, setMitEnde] = useState(true);
  const [busy, setBusy] = useState(false);
  const datei = useRef<HTMLInputElement>(null);

  async function lesen(files: FileList | null) {
    if (!files?.length) return;
    setFehler(''); setDaten(null); setBusy(true);
    try {
      const liste = [...files];
      const bilder = liste.every((f) => /^image\//.test(f.type) || /\.(jpe?g|png|heic)$/i.test(f.name));
      const r = bilder && liste.length > 1 ? await bilderLesen(liste, setStand) : await auszugLesen(liste[0], setStand);
      const zeilen = r.umsaetze.filter((u) => String(u.datum).startsWith(String(jahr)) || !u.datum)
        .map((u) => ({ datum: String(u.datum ?? ''), betrag: Number(u.betrag), text: [u.gegenpartei, u.verwendungszweck].filter(Boolean).join(' · '), art: artVorschlag(u) }));
      setDaten({ anfang: r.anfang, ende: r.ende, hinweis: r.hinweis, zeilen });
    } catch (e) { setFehler(String((e as Error)?.message ?? e)); }
    setStand(''); setBusy(false);
  }
  const summe = (a: Art) => r2((daten?.zeilen ?? []).filter((z) => z.art === a).reduce((s, z) => s + z.betrag, 0));

  async function uebernehmen() {
    if (!daten) return;
    setBusy(true); setFehler('');
    try {
      const t: string[] = [];
      if (mitAnfang && daten.anfang != null) { await feldSpeichern(objektId, jahr, 'anfang', daten.anfang); t.push(`Anfangsbestand ${eur(daten.anfang)}`); }
      if (mitEnde && daten.ende != null) { await feldSpeichern(objektId, jahr, 'ende', daten.ende); t.push(`Endbestand ${eur(daten.ende)}`); }
      const s = summe('sonder'), e = summe('entnahme');
      if (daten.zeilen.some((z) => z.art === 'sonder')) { await feldSpeichern(objektId, jahr, 'sonder', s); t.push(`Sonderzuführungen ${eur(s)}`); }
      if (daten.zeilen.some((z) => z.art === 'entnahme')) { await feldSpeichern(objektId, jahr, 'entnahme', Math.abs(e)); t.push(`Entnahmen ${eur(Math.abs(e))}`); }
      onDone(t.length ? `Vom Kontoauszug übernommen: ${t.join(', ')}.` : 'Nichts übernommen.');
    } catch (e) { setFehler(String((e as Error)?.message ?? e)); setBusy(false); }
  }

  return createPortal(
    <div className="modal-bg" onClick={onClose}>
      <div className="modal rl-scan" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 860 }}>
        <div className="card-head"><h3 className="title-ico"><ScanLine size={20} />Kontoauszug Rücklagenkonto {jahr} scannen</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p className="muted small">PDF, Fotos (mehrere Seiten auf einmal), CSV oder CAMT-XML des Rücklagenkontos. NEOSS liest Anfangs- und Endstand und die Umsätze.
          Übernommen werden Anfangsbestand, Endbestand, Sonderzuführungen und Entnahmen. Zuführungen, Zinsen, Soli und Kapitalertragsteuer kannst du danach von Hand eintragen; ohne Eingabe kommen die Zuführungen aus den Hausgeld-Buchungen und die Zinsen rechnet NEOSS als Rest.
          In die Buchhaltung wird nichts gebucht.</p>
        <button className="primary" disabled={busy} onClick={() => datei.current?.click()}><ScanLine size={15} />Kontoauszug wählen</button>
        <input ref={datei} type="file" multiple accept=".pdf,.csv,.xml,.txt,image/*" style={{ display: 'none' }} aria-label="Kontoauszug Rücklagenkonto wählen" onChange={(e) => lesen(e.target.files)} />
        {busy && <p className="muted small">{stand || 'Lese den Auszug …'}</p>}
        {fehler && <p className="error">{fehler}</p>}
        {daten && <>
          {daten.hinweis && <p className="ks-hinweis small">{daten.hinweis}</p>}
          <div className="row" style={{ gap: 24, margin: '12px 0' }}>
            <label className="inline"><input type="checkbox" checked={mitAnfang} disabled={daten.anfang == null} onChange={(e) => setMitAnfang(e.target.checked)} />
              Anfangsbestand: <b>{daten.anfang == null ? 'nicht erkannt' : eur(daten.anfang)}</b></label>
            <label className="inline"><input type="checkbox" checked={mitEnde} disabled={daten.ende == null} onChange={(e) => setMitEnde(e.target.checked)} />
              Endbestand 31.12.: <b>{daten.ende == null ? 'nicht erkannt' : eur(daten.ende)}</b></label>
          </div>
          <table className="list rl-scan-tabelle"><thead><tr><th>Datum</th><th>Text</th><th className="num">Betrag</th><th>Zuordnung</th></tr></thead>
            <tbody>{daten.zeilen.map((z, i) => <tr key={i}><td className="nowrap">{datum(z.datum)}</td><td className="small">{z.text}</td>
              <td className={'num ' + (z.betrag < 0 ? 'neg' : '')}>{eur(z.betrag)}</td>
              <td><select style={{ minWidth: 210 }} value={z.art} aria-label={`Zuordnung Zeile ${i + 1}`} onChange={(e) => setDaten({ ...daten, zeilen: daten.zeilen.map((y, k) => k === i ? { ...y, art: e.target.value as Art } : y) })}>
                {(Object.keys(ART_TEXT) as Art[]).map((a) => <option key={a} value={a}>{ART_TEXT[a]}</option>)}</select></td></tr>)}</tbody>
            <tfoot>
              <tr><td colSpan={2}>Zuführungen laut Auszug <span className="muted small">(nur zum Vergleich, zählt aus den Hausgeld-Buchungen)</span></td><td className="num">{eur(summe('zufuehrung'))}</td><td /></tr>
              <tr><td colSpan={2}><b>Sonderzuführungen (werden übernommen)</b></td><td className="num"><b>{eur(summe('sonder'))}</b></td><td /></tr>
              <tr><td colSpan={2}><b>Entnahmen (werden übernommen)</b></td><td className="num"><b>{eur(summe('entnahme'))}</b></td><td /></tr>
              <tr><td colSpan={2}>Zinsen / Gebühren <span className="muted small">(rechnet NEOSS als Rest)</span></td><td className="num">{eur(summe('zinsen'))}</td><td /></tr>
            </tfoot></table>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <button onClick={onClose}>Abbrechen</button>
            <button className="primary" disabled={busy} onClick={uebernehmen}>Übernehmen</button></div>
        </>}
      </div>
    </div>, document.body);
}

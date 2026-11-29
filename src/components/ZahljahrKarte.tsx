// Karte in der Jahresabrechnung: Zahlungen des Jahres, die nach der früheren Regel auf Posten des Folgejahres verrechnet wurden
// (z. B. 350 € am 01.12.2025: 250 € Dezember + 100 € Januar 2026). Mit einem Klick werden sie nach der Zahljahr-Regel neu
// verrechnet: was im Jahr gezahlt wurde, bleibt im Jahr, ein Rest steht als Guthaben.
import { useEffect, useState } from 'react';
import { CalendarCheck } from 'lucide-react';
import { datum, eur } from './EntityTable';
import { folgejahrZahlungen, insZahljahrHolen, type FolgejahrZahlung } from '../logic/zahlungenOhnePosten';

export function ZahljahrKarte({ objekt, jahr, stand, gesperrt, onChanged }: { objekt: number; jahr: number; stand?: number; gesperrt?: boolean; onChanged: (text: string) => void }) {
  const [liste, setListe] = useState<FolgejahrZahlung[]>([]);
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  useEffect(() => { folgejahrZahlungen(objekt, jahr).then(setListe).catch(() => setListe([])); }, [objekt, jahr, stand]);
  if (!liste.length) return null;
  async function holen() {
    const summe = liste.reduce((a, z) => a + z.folgejahr, 0);
    if (!window.confirm(`${liste.length} Zahlung(en) aus ${jahr} neu verrechnen?\n\n${eur(summe)} liegen bisher auf Posten aus ${jahr + 1} oder später. Danach bleiben sie als Guthaben ${jahr} stehen, und diese Posten sind wieder offen.`)) return;
    setBusy(true); setFehler('');
    try {
      const r = await insZahljahrHolen(objekt, jahr);
      onChanged(`${r.neu} Zahlung(en) nach dem Zahljahr neu verrechnet.${r.ohneZahler ? ` ${r.ohneZahler} ohne erkennbaren Zahler bitte unter „Zahlungen ohne offenen Posten“ zuordnen.` : ''}`);
      setListe(await folgejahrZahlungen(objekt, jahr));
    } catch (e) { setFehler(String((e as Error)?.message ?? e)); }
    setBusy(false);
  }
  return (
    <section className="card abr-uebersicht zahljahr-karte">
      <div className="card-head"><h2 className="title-ico"><CalendarCheck size={20} />Zahlungen {jahr}, die auf {jahr + 1} verrechnet sind</h2>
        <button className="primary small-btn" disabled={gesperrt || busy} onClick={holen}>Alle ins Zahljahr {jahr} holen</button></div>
      <p className="muted small">Diese Zahlungen sind {jahr} eingegangen, liegen aber ganz oder teilweise auf Posten eines späteren Jahres. Nach der Zahljahr-Regel
        bleibt eine Zahlung in dem Jahr, in dem sie eingegangen ist; ein Rest steht als Guthaben {jahr}. Zahlungen, deren Verwendungszweck den Monat ausdrücklich nennt, stehen nicht in der Liste.</p>
      <table className="list">
        <thead><tr><th>Datum</th><th>Auftraggeber</th><th className="num">Zahlung</th><th className="num">davon auf später</th><th>Monate</th></tr></thead>
        <tbody>{liste.map((z) => (
          <tr key={z.bankumsatzId}><td className="nowrap">{datum(z.datum)}</td><td>{z.gegenpartei}{!z.personId && <div className="muted small">Zahler nicht eindeutig: bitte unter „Zahlungen ohne offenen Posten“ zuordnen</div>}</td>
            <td className="num">{eur(z.betrag)}</td><td className="num">{eur(z.folgejahr)}</td><td>{z.monate}</td></tr>))}</tbody>
      </table>
      {gesperrt && <p className="muted small">Das Jahr ist abgeschlossen. Zum Ändern zuerst den Abschluss aufheben.</p>}
      {fehler && <p className="error small">{fehler}</p>}
    </section>
  );
}

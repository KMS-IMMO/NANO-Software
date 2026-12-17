// Hausgeld von Hand einem Monat zuordnen (Wunsch 12.12.2026): zeigt die offenen Monate einer Einheit als Knöpfe.
// Nur die angeklickten Monate werden bezahlt; ohne Auswahl bleibt die Buchung ohne Sollstellung.
// Mieterwechsel (Wunsch 17.12.2026): Haben zwei Mieter der Einheit offene Posten, fragt das Fenster zuerst „Wer zahlt?“.
// Die Monate zeigen dann nur die Posten dieses Mieters; die Zahlung geht nur auf seine Posten.
import { useEffect, useState } from 'react';
import { Check, UserRound } from 'lucide-react';
import { offeneMonate, zahlerAusIban, zahlerDerEinheit, type Zahler } from '../logic/handzahlung';
import { eur } from './EntityTable';

const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

export function HausgeldMonate({ einheitId, kontoNummer, wert, onChange, zahler, onZahler, iban }: {
  einheitId: number; kontoNummer: string; wert: string[]; onChange: (m: string[]) => void;
  /** gewählter Zahler (Mieter) und Rückmeldung; ohne onZahler keine Nachfrage */
  zahler?: number | null; onZahler?: (p: number | null) => void;
  /** IBAN des Kontoumsatzes: erkennt den Zahler vor */
  iban?: string | null;
}) {
  const [liste, setListe] = useState<{ monat: string; offen: number }[] | null>(null);
  const [mieter, setMieter] = useState<Zahler[] | null>(onZahler ? null : []);
  useEffect(() => {
    if (!onZahler) return;
    setMieter(null);
    zahlerDerEinheit(einheitId, kontoNummer).then(async (l) => {
      setMieter(l);
      if (l.length === 1) onZahler(l[0].personId);
      else if (l.length > 1) onZahler(await zahlerAusIban(iban, l.map((x) => x.personId)));
      else onZahler(null);
    }).catch(() => setMieter([]));
  }, [einheitId, kontoNummer]);
  const mehrere = (mieter?.length ?? 0) > 1;
  useEffect(() => {
    setListe(null);
    if (mehrere && !zahler) { setListe([]); return; }
    offeneMonate(einheitId, kontoNummer, mehrere ? zahler : null).then(setListe).catch(() => setListe([]));
  }, [einheitId, kontoNummer, zahler, mehrere]);
  if (!liste || !mieter) return null;
  const um = (m: string) => onChange(wert.includes(m) ? wert.filter((x) => x !== m) : [...wert, m].sort());
  const wer = mehrere && <div className="zahler-wahl">
    <div className="bf-titel small">Wer zahlt? <span className="muted small">In dieser Einheit haben {mieter!.length} Mieter offene Posten (Mieterwechsel). Die Zahlung geht nur auf die Posten des Zahlers.</span></div>
    <div className="monat-knoepfe">
      {mieter!.map((m) => (
        <button key={m.personId} type="button" className={'monat-knopf zahler-knopf' + (zahler === m.personId ? ' an' : '')} aria-pressed={zahler === m.personId}
          onClick={() => { onZahler!(m.personId); onChange([]); }}>
          {zahler === m.personId ? <Check size={12} /> : <UserRound size={12} />}<b>{m.name}</b>
          <span>{m.monate.length === 1 ? monatT(m.monate[0]) : `${monatT(m.monate[0])} – ${monatT(m.monate[m.monate.length - 1])}`}</span>
        </button>))}
    </div>
  </div>;
  if (mehrere && !zahler) return <div className="hg-monate">{wer}<p className="muted small">Bitte zuerst wählen, wer zahlt.</p></div>;
  if (!liste.length) return <div className="hg-monate">{wer}<p className="muted small">Für diese Einheit ist kein Monat offen. Die Buchung bleibt ohne Sollstellung.</p></div>;
  return (
    <div className="hg-monate">
      {wer}
      <div className="monat-knoepfe">
        {liste.map((x) => (
          <button key={x.monat} type="button" className={'monat-knopf' + (wert.includes(x.monat) ? ' an' : '')} aria-pressed={wert.includes(x.monat)} onClick={() => um(x.monat)}>
            {wert.includes(x.monat) && <Check size={12} />}<b>{monatT(x.monat)}</b><span>{eur(x.offen)} offen</span>
          </button>))}
      </div>
      <p className="muted small">{wert.length ? `Wird auf ${wert.map(monatT).join(', ')} gebucht. Weicht der Betrag ab, gilt die Abweichung für die NK bzw. das Hausgeld des Monats.` : 'Kein Monat gewählt: die Buchung bleibt ohne Sollstellung, bis du einen Monat zuordnest.'}</p>
    </div>
  );
}

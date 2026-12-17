// Hausgeld von Hand einem Monat zuordnen (Wunsch 12.12.2026): zeigt die offenen Monate einer Einheit als Knöpfe.
// Nur die angeklickten Monate werden bezahlt; ohne Auswahl bleibt die Buchung ohne Sollstellung.
import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { offeneMonate } from '../logic/handzahlung';
import { eur } from './EntityTable';

const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

export function HausgeldMonate({ einheitId, kontoNummer, wert, onChange }: {
  einheitId: number; kontoNummer: string; wert: string[]; onChange: (m: string[]) => void;
}) {
  const [liste, setListe] = useState<{ monat: string; offen: number }[] | null>(null);
  useEffect(() => { setListe(null); offeneMonate(einheitId, kontoNummer).then(setListe).catch(() => setListe([])); }, [einheitId, kontoNummer]);
  if (!liste) return null;
  if (!liste.length) return <p className="muted small">Für diese Einheit ist kein Monat offen. Die Buchung bleibt ohne Sollstellung.</p>;
  const um = (m: string) => onChange(wert.includes(m) ? wert.filter((x) => x !== m) : [...wert, m].sort());
  return (
    <div className="hg-monate">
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

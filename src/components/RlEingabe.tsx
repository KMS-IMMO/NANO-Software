// Ein Wert der Erhaltungsrücklage (Anfangsbestand, Zuführung, Sonderzuführungen, Entnahmen, Zinsen, Endbestand) direkt in der Tabelle
// von Hand eingeben. Das Feld zeigt den geltenden Wert; wer ihn ändert, speichert ihn „von Hand“. Leeren oder ↺ = wieder laut Buchungen.
import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { BetragFeld } from './BetragFeld';
import { betragLesen } from '../logic/kontostart';
import { betragText } from '../lib/betrag';

const r2 = (n: number) => Math.round(n * 100) / 100;

export function RlEingabe({ wert, hand, label, disabled, leer, onSave }: {
  /** angezeigter Wert (von Hand oder laut Buchungen); null = Feld leer */
  wert: number | null;
  /** true: der Wert ist von Hand eingegeben */
  hand: boolean;
  label: string;
  disabled?: boolean;
  /** Platzhalter, wenn kein Wert da ist */
  leer?: string;
  /** null = Eingabe von Hand löschen */
  onSave: (n: number | null) => Promise<void> | void;
}) {
  const text = (n: number | null) => (n === null ? '' : betragText(n));
  const [t, setT] = useState(text(wert));
  const [fehler, setFehler] = useState('');
  useEffect(() => { setT(text(wert)); }, [wert, hand]);
  async function speichern() {
    setFehler('');
    const n = betragLesen(t);
    if (n !== null && !Number.isFinite(n)) { setFehler('keine Zahl'); return; }
    if (n === null) { if (hand) await onSave(null); else setT(text(wert)); return; }
    if (wert !== null && Math.abs(r2(n) - r2(wert)) < 0.005) { setT(text(wert)); return; }
    try { await onSave(r2(n)); } catch (e) { setFehler(String((e as Error)?.message ?? e)); }
  }
  return (
    <span className={'rl-eingabe' + (hand ? ' hand' : '')}>
      <BetragFeld zelle value={t} disabled={disabled} aria-label={label} placeholder={leer ?? '0,00'}
        title={hand ? 'Von Hand eingegeben. Leeren oder ↺ = wieder laut Buchungen.' : 'Laut Buchungen. Zum Ändern einfach überschreiben.'}
        onChange={(e) => setT(e.target.value)} onBlur={speichern}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      {hand && !disabled && <button className="icon-btn rl-zurueck" title="Wieder laut Buchungen" aria-label={`${label} wieder laut Buchungen`}
        onClick={() => onSave(null)}><RotateCcw size={13} /></button>}
      {hand && <span className="rl-hand">von Hand</span>}
      {fehler && <span className="error small">{fehler}</span>}
    </span>
  );
}

// Mehr- oder Minderzahlung auf die Nebenkosten des Monats (Wunsch 12.12.2026, Beispiel Knevel: 900 € statt 850 €):
// Zahlt ein Mieter mehr oder weniger als die Monatssumme, wird die Kaltmiete (bzw. bei Eigentümern die Rücklage) voll bedient
// und die Abweichung landet auf dem NK-Posten (bzw. Hausgeld-Posten) desselben Monats. Ein Rest, der keinen weiteren Monat
// ganz bezahlt und dessen Monat noch nicht fällig ist, geht nicht mehr auf die Kaltmiete des Folgemonats, sondern bleibt als Mehrzahlung auf dem NK-Posten des
// zuletzt bezahlten Monats. So zählt er in der Nebenkostenabrechnung als Vorauszahlung, und die Sollstellungen zeigen
// „mehr gezahlt“ bzw. „zu wenig gezahlt“. Ab einer vollen Monatsrate bleibt der Rest wie bisher Guthaben (Vorauszahlung).
import type { Row } from '../db';

/** Arten, die eine Abweichung aufnehmen, in dieser Reihenfolge */
export const AUSGLEICH_ARTEN = ['NK', 'Hausgeld'];

const r2 = (n: number) => Math.round(n * 100) / 100;
const schluessel = (o: Row) => `${o.einheit_id ?? ''}|${o.monat}`;

export interface AusgleichTeil { o: Row; t: number }

/**
 * Verteilt `betrag` auf die offenen Posten `ops` (in der gewünschten Reihenfolge, z. B. genannter Monat zuerst, dann die ältesten).
 * `offen(o)` liefert den offenen Betrag eines Postens. Gibt null zurück, wenn die Regel nicht greift (kein NK-/Hausgeld-Posten
 * im betroffenen Monat); dann gilt die bisherige Verteilung. Sonst die Teile je Posten (ein Posten höchstens einmal) und den Rest
 * ohne Posten (nur wenn es gar keinen bezahlten Monat gibt, an dem die Mehrzahlung hängen kann).
 */
export function ausgleichVerteilen(ops: Row[], betrag: number, offen: (o: Row) => number, zahlMonat?: string): { teile: AusgleichTeil[]; rest: number } | null {
  if (!ops.length || !ops.some((o) => AUSGLEICH_ARTEN.includes(String(o.art)))) return null;
  // Monate (je Einheit) in der Reihenfolge der Posten
  const monate: Row[][] = [];
  const idx = new Map<string, number>();
  for (const o of ops) {
    const k = schluessel(o);
    if (!idx.has(k)) { idx.set(k, monate.length); monate.push([]); }
    monate[idx.get(k)!].push(o);
  }
  const ausgleich = (m: Row[]) => {
    for (const a of AUSGLEICH_ARTEN) { const x = m.find((o) => o.art === a); if (x) return x; }
    return null;
  };
  let rest = r2(betrag);
  const teile: AusgleichTeil[] = [];
  let letzterVoll: Row[] | null = null;
  for (const m of monate) {
    if (rest <= 0.005) break;
    const summe = r2(m.reduce((a, o) => a + offen(o), 0));
    if (rest >= summe - 0.005) {
      for (const o of m) if (offen(o) > 0.005) teile.push({ o, t: r2(offen(o)) });
      rest = r2(rest - summe); letzterVoll = m; continue;
    }
    // Teilbetrag im ersten Monat = Minderzahlung. Nach einem bezahlten Monat: ist der nächste Monat schon fällig (nicht nach dem
    // Zahlmonat), wird er wie bisher anbezahlt (z. B. Rest November nachgezahlt, Dezember zum Teil). Sonst ist der Rest eine
    // Mehrzahlung auf den zuletzt bezahlten Monat.
    if (letzterVoll && (!zahlMonat || String(m[0].monat) > zahlMonat)) break;
    const ziel = ausgleich(m);
    if (!ziel) return null;
    for (const o of [...m.filter((x) => x !== ziel), ziel]) {
      if (rest <= 0.005) break;
      const t = r2(Math.min(rest, offen(o)));
      if (t > 0.005) teile.push({ o, t });
      rest = r2(rest - t);
    }
    return { teile, rest: 0 };
  }
  // Ein Rest von einer vollen Monatsrate oder mehr ist keine Mehrzahlung, sondern Vorauszahlung: bleibt Guthaben wie bisher
  const rate = letzterVoll ? r2(letzterVoll.reduce((a, o) => a + Number(o.betrag ?? 0), 0)) : 0;
  if (rest > 0.005 && letzterVoll && rest < rate - 0.005) {
    const ziel = ausgleich(letzterVoll);
    if (!ziel) return null;
    const vorhanden = teile.find((x) => x.o === ziel);
    if (vorhanden) vorhanden.t = r2(vorhanden.t + rest); else teile.push({ o: ziel, t: rest });
    rest = 0;
  }
  return { teile, rest };
}

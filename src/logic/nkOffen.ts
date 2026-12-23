// Nicht gezahlte Nebenkosten-Vorauszahlungen eines Mieters (Wunsch 16.12.2026, Beispiel: 800 € statt 850 € gezahlt).
// Die Nebenkostenabrechnung rechnet mit den tatsächlich gezahlten Vorauszahlungen. Was der Mieter bei NK/HK zu wenig gezahlt hat,
// steckt damit schon in seiner Nachzahlung. Bliebe der Rest zusätzlich als offener Posten stehen, würde er doppelt gefordert.
// Deshalb schließt „Ergebnis als offene Posten buchen“ diese Reste: der Posten wird auf den gezahlten Betrag gesetzt und als
// „in die NK-Abrechnung übernommen“ gekennzeichnet (abgerechnet = 'JJJJ-NK', betrag_vorher = alter Betrag).
// Wird der Abschluss gelöscht, gehen die Posten wieder auf ihren alten Betrag zurück.
import { db } from '../db';

const r2 = (n: number) => Math.round(n * 100) / 100;
export const NK_ARTEN = ['NK', 'HK'];
const ARTEN_SQL = NK_ARTEN.map((a) => `'${a}'`).join(',');
const marke = (jahr: number) => `${Math.trunc(jahr)}-NK`;

export interface OffeneVz { vertrag_id: number; offen: number; geschlossen: boolean }

/** Nicht gezahlte NK-/HK-Vorauszahlungen je Mietvertrag im Jahr (auch die schon in die Abrechnung übernommenen) */
export async function offeneVorauszahlungen(objektId: number, jahr: number): Promise<Map<number, OffeneVz>> {
  const rows = await db.select(`SELECT s.vertrag_id, s.abgerechnet,
      MAX(0, COALESCE(s.betrag_vorher, s.betrag) - COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0)) AS offen
    FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id
    WHERE e.objekt_id = $1 AND s.vertrag_id IS NOT NULL AND s.art IN (${ARTEN_SQL}) AND substr(s.monat, 1, 4) = $2
      AND (s.abgerechnet IS NULL OR s.abgerechnet = $3)`, [objektId, String(jahr), marke(jahr)]);
  const m = new Map<number, OffeneVz>();
  for (const r of rows) {
    const o = r2(Number(r.offen));
    if (o < 0.005) continue;
    const v = Number(r.vertrag_id);
    const x = m.get(v) ?? { vertrag_id: v, offen: 0, geschlossen: true };
    x.offen = r2(x.offen + o);
    if (r.abgerechnet !== marke(jahr)) x.geschlossen = false;
    m.set(v, x);
  }
  return m;
}

/** Offene NK-/HK-Reste der Verträge im Jahr schließen (in die NK-Abrechnung übernommen). Rückgabe: Anzahl Posten und Summe. */
export async function vorauszahlungenSchliessen(objektId: number, jahr: number, vertragIds: number[]): Promise<{ posten: number; summe: number }> {
  const ids = [...new Set(vertragIds.map(Number).filter((v) => Number.isFinite(v) && v > 0))];
  if (!ids.length) return { posten: 0, summe: 0 };
  const offen = await db.select(`SELECT s.id, s.betrag, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS bezahlt
    FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id
    WHERE e.objekt_id = $1 AND s.vertrag_id IN (${ids.join(',')}) AND s.art IN (${ARTEN_SQL}) AND substr(s.monat, 1, 4) = $2 AND s.abgerechnet IS NULL`,
    [objektId, String(jahr)]);
  let posten = 0, summe = 0;
  for (const s of offen) {
    const rest = r2(Number(s.betrag) - Number(s.bezahlt));
    if (rest < 0.005) continue;
    await db.execute('UPDATE sollstellungen SET betrag_vorher = betrag, betrag = $1, abgerechnet = $2 WHERE id = $3', [r2(Number(s.bezahlt)), marke(jahr), s.id]);
    posten++; summe = r2(summe + rest);
  }
  return { posten, summe };
}

/** SQL: geschlossene Reste einer Liegenschaft und eines Jahres wieder öffnen (alter Betrag) */
export const vorauszahlungenOeffnenSql = (objektId: number, jahr: number) =>
  `UPDATE sollstellungen SET betrag = betrag_vorher, betrag_vorher = NULL, abgerechnet = NULL
    WHERE abgerechnet = '${marke(jahr)}' AND betrag_vorher IS NOT NULL AND einheit_id IN (SELECT id FROM einheiten WHERE objekt_id = ${Math.trunc(objektId)});`;

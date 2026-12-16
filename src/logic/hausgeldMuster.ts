// Hausgeld mit „Übernehmen“ buchen, sobald es 3 Mal gleich von Hand gebucht wurde (Wunsch 12.12.2026):
// Hat Serkan eine Hausgeldzahlung aus dem Kontoauszug 3 Mal von Hand im Buchen-Fenster gebucht (1010 Hausgeld, eine Einheit),
// und kommt wieder eine Zahlung mit genau gleichem Namen, gleicher IBAN und gleichem Betrag, schlägt NEOSS „Übernehmen“ vor.
// Ein Klick bucht sie auf 1010 und dieselbe Einheit, und zwar auf den Monat des Zahlungsdatums. Von selbst wird nie gebucht.
import { heuteLokal } from '../lib/heute';
import { db, insert, type Row } from '../db';
import { handzahlungAufPosten, handzahlungText } from './handzahlung';

export const MUSTER_ANZAHL = 3;
const name = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const iban = (s: unknown) => String(s ?? '').replace(/\s/g, '').toUpperCase();

/** Merkt sich eine von Hand im Buchen-Fenster gebuchte Hausgeldzahlung aus dem Kontoauszug */
export async function handGebuchtMerken(umsatzId: number, einheitId: number) {
  await db.execute(`INSERT INTO hausgeld_hand (bankumsatz_id, einheit_id, erstellt_am) VALUES ($1, $2, $3)
    ON CONFLICT(bankumsatz_id) DO UPDATE SET einheit_id = excluded.einheit_id`, [umsatzId, einheitId, heuteLokal()]);
}

export interface HausgeldMuster { einheitId: number; einheit: string; kontoId: number; anzahl: number; monat: string }

/** Passendes Muster für einen Zahlungseingang: mindestens 3 frühere Handbuchungen mit gleichem Namen, IBAN und Betrag,
 *  alle auf dieselbe Einheit und noch vorhanden. Sonst null. */
export async function hausgeldMuster(u: Row): Promise<HausgeldMuster | null> {
  if (!(Number(u.betrag) > 0) || !iban(u.gegen_iban) || !name(u.gegenpartei)) return null;
  const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1010'`))[0];
  if (!k) return null;
  const rows = await db.select(`SELECT h.einheit_id, x.id, x.gegenpartei, x.gegen_iban, e.nummer AS einheit
    FROM hausgeld_hand h JOIN bankumsaetze x ON x.id = h.bankumsatz_id JOIN einheiten e ON e.id = h.einheit_id
    JOIN bankkonten bk ON bk.id = x.bankkonto_id JOIN bankkonten bu ON bu.id = $1
    WHERE x.id <> $2 AND ABS(x.betrag - $3) < 0.005 AND (bk.objekt_id IS bu.objekt_id)
      AND EXISTS (SELECT 1 FROM buchungen b WHERE b.bankumsatz_id = x.id AND b.einheit_id = h.einheit_id AND b.buchungskonto_id = $4)`,
    [u.bankkonto_id, u.id, Number(u.betrag), k.id]);
  const gleich = rows.filter((r) => iban(r.gegen_iban) === iban(u.gegen_iban) && name(r.gegenpartei) === name(u.gegenpartei));
  const einheiten = [...new Set(gleich.map((r) => Number(r.einheit_id)))];
  if (einheiten.length !== 1 || gleich.length < MUSTER_ANZAHL) return null;
  return { einheitId: einheiten[0], einheit: String(gleich[0].einheit ?? ''), kontoId: Number(k.id), anzahl: gleich.length, monat: String(u.datum).slice(0, 7) };
}

/** „Übernehmen“: bucht den Umsatz wie die Handbuchungen vorher, auf den Monat des Zahlungsdatums. Gibt die Meldung zurück. */
export async function hausgeldUebernehmen(u: Row, m: HausgeldMuster): Promise<string> {
  const objekt = (await db.select('SELECT objekt_id FROM bankkonten WHERE id = $1', [u.bankkonto_id]))[0]?.objekt_id ?? null;
  const id: number = await insert('buchungen', { datum: u.datum, betrag: Number(u.betrag), buchungskonto_id: m.kontoId, objekt_id: objekt, einheit_id: m.einheitId,
    text: `${u.gegenpartei ?? ''} ${u.verwendungszweck ?? ''}`.trim().slice(0, 200) || null, bankumsatz_id: u.id });
  await db.execute(`UPDATE bankumsaetze SET status = 'zugeordnet' WHERE id = $1`, [u.id]);
  await handGebuchtMerken(Number(u.id), m.einheitId);
  return handzahlungText(await handzahlungAufPosten(id, [m.monat]));
}

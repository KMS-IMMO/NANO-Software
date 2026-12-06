// Vermögensbericht der WEG-Jahresabrechnung: Werte von Hand überschreiben (je Liegenschaft, Jahr und Feld).
// Felder: rl_soll, rl_ist, rl_offen (Erhaltungsrücklage Soll / Ist / noch nicht gezahlt), zuf_ist (Zuführung davon gezahlt),
// bank:<id> (Kontostand eines Bankkontos), forderungen, guthaben, verbindlichkeiten. Kein Eintrag = wie berechnet.
import { db } from '../db';

const FELDER = /^(rl_soll|rl_ist|rl_offen|zuf_ist|forderungen|guthaben|verbindlichkeiten|bank:\d+)$/;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function vermoegenHandLesen(objektId: number, jahr: number): Promise<Record<string, number>> {
  const r = await db.select('SELECT feld, betrag FROM vermoegen_hand WHERE objekt_id = $1 AND jahr = $2', [objektId, jahr]);
  return Object.fromEntries(r.map((x) => [String(x.feld), Number(x.betrag)]));
}

/** wert = null: Eingabe löschen, es gilt wieder der berechnete Wert */
export async function vermoegenHandSpeichern(objektId: number, jahr: number, feld: string, wert: number | null) {
  if (!FELDER.test(feld)) throw new Error(`Unbekanntes Feld ${feld}.`);
  if (wert !== null && !Number.isFinite(wert)) throw new Error('Der Betrag ist keine Zahl. Bitte z. B. 5.000,00 eingeben.');
  if (wert === null) { await db.execute('DELETE FROM vermoegen_hand WHERE objekt_id = $1 AND jahr = $2 AND feld = $3', [objektId, jahr, feld]); return; }
  await db.execute(`INSERT INTO vermoegen_hand (objekt_id, jahr, feld, betrag, erfasst_am) VALUES ($1, $2, $3, $4, datetime('now', 'localtime'))
    ON CONFLICT (objekt_id, jahr, feld) DO UPDATE SET betrag = excluded.betrag, erfasst_am = excluded.erfasst_am`, [objektId, jahr, feld, r2(wert)]);
}

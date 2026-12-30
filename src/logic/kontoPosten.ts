// Konto einer Buchung passt nicht zur Art ihres Postens (Wunsch 12.12.2026, Beispiel Knevel): Eine Zahlung hängt am Posten
// „Kaltmiete 2025-02“, wurde aber später auf 1001 Vorauszahlung NK umgestellt. Für Sollstellungen und Nebenkostenabrechnung
// zählt der Posten, nicht das Konto. Hier wird die Buchung auf den passenden Posten (z. B. NK des Zahlmonats) umgehängt.
// Oder umgekehrt (17.12.2026, Beispiel Tintenklecks): der Posten stimmt und nur das Konto ist falsch, dann wird das Konto angepasst.
// Beide Wege werden angeboten. Kann der passende Posten den Betrag nicht mehr aufnehmen, sagt die Karte, dass dort eine Mehrzahlung entstünde.
import { db, type Row } from '../db';
import { buchungGesperrt } from './abschluss';
import { artenFuerKonto } from './handzahlung';
import { KONTO_FUER_ART } from './soll';

const MIET_KONTEN = ['1000', '1001', '1002', '1003', '1010'];
const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

export interface KontoKonflikt { id: number; datum: string; betrag: number; text: string; einheit: string; konto: string;
  alt: string; altId: number; ziel: string | null; zielId: number | null;
  /** Noch offen am passenden Posten: reicht es nicht für die Zahlung, wäre Umhängen eine Mehrzahlung (dann eher das Konto anpassen) */
  zielOffen: number;
  /** Konto, das zum bisherigen Posten passt (z. B. „1001 Vorauszahlung NK“ für einen NK-Posten) */
  altKonto: string | null }

/** Passender Posten für das Konto der Buchung: gleiche Einheit und Person, Monat des Zahldatums, sonst Monat des alten Postens */
async function zielFuer(b: Row, alt: Row): Promise<Row | null> {
  const arten = artenFuerKonto(b.nummer);
  if (!arten.length) return null;
  const l = arten.map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
  const kand = await db.select(`SELECT id, art, monat, ROUND(betrag - COALESCE((SELECT SUM(x.betrag) FROM buchungen x WHERE x.sollstellung_id = sollstellungen.id), 0), 2) AS offen
    FROM sollstellungen WHERE einheit_id = $1 AND art IN (${l})
    AND (person_id IS $2 OR $2 IS NULL) AND monat IN ($3, $4) ORDER BY CASE WHEN monat = $3 THEN 0 ELSE 1 END, id`,
    [b.einheit_id ?? alt.einheit_id, alt.person_id ?? null, String(b.datum).slice(0, 7), String(alt.monat)]);
  return kand[0] ?? null;
}

async function buchungMitPosten(buchungId: number): Promise<{ b: Row; alt: Row } | null> {
  const b = (await db.select(`SELECT b.*, k.nummer FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE b.id = $1`, [buchungId]))[0];
  if (!b?.sollstellung_id || !MIET_KONTEN.includes(String(b.nummer))) return null;
  const alt = (await db.select('SELECT * FROM sollstellungen WHERE id = $1', [b.sollstellung_id]))[0];
  if (!alt || artenFuerKonto(b.nummer).includes(String(alt.art))) return null;
  return { b, alt };
}

/** Rückfrage nach einem Kontowechsel: null, wenn das Konto zum Posten passt */
export async function kontoKonflikt(buchungId: number): Promise<{ alt: string; ziel: string | null; zuViel: number } | null> {
  const x = await buchungMitPosten(buchungId);
  if (!x) return null;
  const z = await zielFuer(x.b, x.alt);
  return { alt: `${x.alt.art} ${monatT(String(x.alt.monat))}`, ziel: z ? `${z.art} ${monatT(String(z.monat))}` : null,
    zuViel: z ? Math.max(0, Math.round((Number(x.b.betrag) - Number(z.offen)) * 100) / 100) : 0 };
}

/** Hängt die Buchung auf den passenden Posten um (Text wird angepasst). Der alte Posten ist danach wieder offen. */
export async function aufPassendenPosten(buchungId: number): Promise<string> {
  const x = await buchungMitPosten(buchungId);
  if (!x) return 'Die Buchung passt schon zu ihrem Posten.';
  const sp = await buchungGesperrt(Number(x.b.objekt_id), x.b.datum, x.b.jahr);
  if (sp) throw new Error('Das Jahr ist abgeschlossen, die Buchung kann nicht umgehängt werden.');
  const z = await zielFuer(x.b, x.alt);
  if (!z) throw new Error(`Für ${String(x.b.nummer)} gibt es in diesem Monat keinen passenden Posten.`);
  const grund = String(x.b.text ?? '').replace(/^(?:Zahlung\s+)?(Kaltmiete|NK|HK|USt|Hausgeld|Rücklage)\s+\d{4}-\d{2}(?::\s*|\s+|$)/, '').trim();
  await db.execute('UPDATE buchungen SET sollstellung_id = $1, text = $2 WHERE id = $3', [z.id, `${z.art} ${z.monat}${grund ? ': ' + grund : ''}`.slice(0, 200), x.b.id]);
  return `Buchung über ${Number(x.b.betrag).toLocaleString('de-DE', { minimumFractionDigits: 2 })} € auf ${z.art} ${monatT(String(z.monat))} umgehängt. ${x.alt.art} ${monatT(String(x.alt.monat))} ist wieder offen.`;
}

/** Buchungen, deren Konto nicht zur Art ihres Postens passt (Zahldatum im Zeitraum YYYY-MM) */
export async function kontoKonflikte(objektId: number | null, von: string, bis: string): Promise<KontoKonflikt[]> {
  const rows = await db.select(`SELECT b.id, b.datum, b.jahr, b.betrag, b.text, b.einheit_id, b.objekt_id, b.sollstellung_id, k.nummer, k.name AS konto,
      e.nummer AS einheit, s.art, s.monat, s.person_id
    FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id JOIN sollstellungen s ON s.id = b.sollstellung_id
    JOIN einheiten e ON e.id = s.einheit_id
    WHERE k.nummer IN (${MIET_KONTEN.map((n) => `'${n}'`).join(',')}) AND substr(b.datum, 1, 7) BETWEEN $1 AND $2
      ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''}
    ORDER BY b.datum, b.id`, [von, bis]);
  const out: KontoKonflikt[] = [];
  for (const r of rows) {
    if (artenFuerKonto(r.nummer).includes(String(r.art))) continue;
    const z = await zielFuer(r, { einheit_id: r.einheit_id, person_id: r.person_id, monat: r.monat });
    const ak = (await db.select('SELECT nummer, name FROM buchungskonten WHERE nummer = $1', [KONTO_FUER_ART[String(r.art)] ?? '1000']))[0];
    out.push({ id: Number(r.id), datum: String(r.datum), betrag: Number(r.betrag), text: String(r.text ?? ''), einheit: String(r.einheit ?? ''),
      konto: `${r.nummer} ${r.konto}`, alt: `${r.art} ${monatT(String(r.monat))}`, altId: Number(r.sollstellung_id),
      ziel: z ? `${z.art} ${monatT(String(z.monat))}` : null, zielId: z ? Number(z.id) : null, zielOffen: z ? Number(z.offen) : 0,
      altKonto: ak ? `${ak.nummer} ${ak.name}` : null });
  }
  return out;
}

/** Nach einem Kontowechsel: passt das neue Konto nicht zum Posten, fragen und auf Wunsch umhängen. Gibt die Meldung zurück. */
export async function kontoWechselNachfragen(buchungId: number): Promise<string | null> {
  const k = await kontoKonflikt(buchungId);
  if (!k) return null;
  if (!k.ziel) return `Hinweis: Das neue Konto passt nicht zum Posten ${k.alt}, und es gibt keinen passenden Posten. Die Zahlung zählt weiter für ${k.alt}.`;
  if (!window.confirm(`Konto passt nicht zum Posten\n\nDiese Buchung gehört zum Posten ${k.alt}. Soll sie stattdessen auf ${k.ziel} gehen? ${k.alt} ist dann wieder offen.${k.zuViel > 0.005 ? ` Achtung: ${k.ziel} ist schon (fast) bezahlt, es stünden dort ${k.zuViel.toLocaleString('de-DE', { minimumFractionDigits: 2 })} € mehr gezahlt.` : ''}\n\nOK = auf ${k.ziel} umhängen, Abbrechen = nur Konto ändern`)) return `Nur das Konto geändert. Die Zahlung zählt weiter für ${k.alt} (siehe Sollstellungen › Konto passt nicht zum Posten).`;
  try { return await aufPassendenPosten(buchungId); } catch (e) { return String((e as Error)?.message ?? e); }
}

/** Umgekehrter Fall: Der Posten stimmt, nur das Konto ist falsch (z. B. NK-Zahlung auf 1000 gebucht). Das Konto wird an die Art
 *  des Postens angepasst, die Zahlung bleibt am Posten. */
export async function kontoAnPostenAnpassen(buchungId: number): Promise<string> {
  const x = await buchungMitPosten(buchungId);
  if (!x) return 'Die Buchung passt schon zu ihrem Posten.';
  if (await buchungGesperrt(Number(x.b.objekt_id), x.b.datum, x.b.jahr)) throw new Error('Das Jahr ist abgeschlossen, die Buchung kann nicht geändert werden.');
  const k = (await db.select('SELECT id, nummer, name FROM buchungskonten WHERE nummer = $1', [KONTO_FUER_ART[String(x.alt.art)] ?? '1000']))[0];
  if (!k) throw new Error('Passendes Konto nicht gefunden.');
  await db.execute('UPDATE buchungen SET buchungskonto_id = $1 WHERE id = $2', [k.id, x.b.id]);
  return `Konto auf ${k.nummer} ${k.name} geändert. Die Zahlung zählt weiter für ${x.alt.art} ${monatT(String(x.alt.monat))}.`;
}

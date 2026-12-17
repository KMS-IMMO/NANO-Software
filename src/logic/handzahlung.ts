// Von Hand gebuchte Miet- und Hausgeldzahlungen mit den Sollstellungen verbinden (Wunsch 10.12.2026):
// Wird ein Betrag im Buchen-Fenster auf ein Miet- oder Hausgeldkonto (1000 Kaltmiete, 1001 NK, 1002 HK, 1003 USt, 1010 Hausgeld
// und Rücklage) einer Einheit gebucht, zählt er sofort als Zahlung auf die offenen Posten dieser Einheit:
//   1. der Monat, den der Buchungstext nennt („Hausgeld 2025-03“, „Hausgeld 03/2025“, „März 2025“),
//   2. sonst der Monat des Buchungsdatums,
//   3. ein Rest auf die ältesten noch offenen Posten (bis zum Buchungsjahr).
// Was dann noch übrig ist, bleibt als Guthaben ohne Posten stehen. Abweichungen (zu wenig, zu viel, kein Posten,
// ältere Monate noch offen) gibt die Funktion zurück, damit sie angezeigt werden.
// Mieten (Wunsch 17.12.2026) werden genauso gebucht: 1000 mit Einheit deckt den ganzen Monat (Kaltmiete, NK, HK, USt), jeder Teil
// geht auf das Konto seiner Art.
// Hausgeld (Konto 1010: Hausgeld und Rücklage) wird nie automatisch zugeordnet (Wunsch 12.12.2026): nur auf die Monate,
// die im Buchen-Fenster bzw. unter Sollstellungen › Abweichungen ausdrücklich gewählt wurden. Ohne gewählten Monat bleibt
// die Buchung so, wie sie gebucht wurde.
import { db, insert, type Row } from '../db';
import { buchungGesperrt } from './abschluss';
import { KONTO_FUER_ART } from './soll';
import { monatImText } from './bank';
import { ausgleichVerteilen } from './ausgleich';

const r2 = (n: number) => Math.round(n * 100) / 100;
const REIHE = ['Hausgeld', 'Rücklage', 'Kaltmiete', 'NK', 'HK', 'USt'];
const PREFIX = /^(?:Zahlung\s+)?(Kaltmiete|NK|HK|USt|Hausgeld|Rücklage)\s+(\d{4}-\d{2})(?::\s*|\s+|$)/;
const eurT = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

/** Arten der monatlichen Posten, die auf ein Konto gebucht werden (1010 → Hausgeld und Rücklage) */
export const artenFuerKonto = (nummer: string | null | undefined) => REIHE.filter((a) => (KONTO_FUER_ART[a] ?? '1000') === String(nummer ?? ''));
/** Miet-Arten: eine Mietzahlung auf 1000 deckt den ganzen Monat (Kaltmiete, NK, HK, USt) */
export const MIET_ARTEN = ['Kaltmiete', 'NK', 'HK', 'USt'];
/** Arten, auf die eine Handbuchung auf diesem Konto verteilt wird: 1000 = die ganze Monatsmiete, sonst die Arten des Kontos.
 *  Jeder Teil landet auf dem Konto seiner Art (Kaltmiete 1000, NK 1001, HK 1002, USt 1003). */
export const artenFuerHand = (nummer: string | null | undefined) => (String(nummer ?? '') === '1000' ? MIET_ARTEN : artenFuerKonto(nummer));
/** Hausgeld-Arten: werden nur auf ausdrücklich gewählte Monate gebucht */
export const HAUSGELD_ARTEN = ['Hausgeld', 'Rücklage'];
export const istHausgeld = (arten: string[]) => arten.some((a) => HAUSGELD_ARTEN.includes(a));

/** Monate mit offenen Posten einer Einheit für ein Konto (zum Auswählen), älteste zuerst. Mit `personId` nur die Posten dieses Zahlers. */
export async function offeneMonate(einheitId: number, kontoNummer: string | null | undefined, personId?: number | null): Promise<{ monat: string; offen: number }[]> {
  const arten = artenFuerHand(kontoNummer);
  if (!arten.length || !einheitId) return [];
  const m = new Map<string, number>();
  for (const o of await offenePosten(einheitId, arten, null, personId)) m.set(String(o.monat), r2((m.get(String(o.monat)) ?? 0) + Number(o.offen)));
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([monat, offen]) => ({ monat, offen }));
}

export interface HandVerteilung {
  arten: string[];
  teile: { art: string; monat: string; betrag: number; nochOffen: number; mehr?: number }[];
  /** Betrag ohne offenen Posten (zu viel gezahlt) */
  ueber: number;
  /** Es gab gar keinen offenen Posten */
  keinPosten: boolean;
  /** Frühere Monate des Jahres, die danach noch offen sind */
  aeltereOffen: { art: string; monat: string; offen: number }[];
}

/** Offene Posten einer Einheit für die Arten, bis einschließlich Jahr `jahr` (null = alle Jahre); mit `personId` nur die dieses Schuldners */
async function offenePosten(einheitId: number, arten: string[], jahr: string | null, personId?: number | null): Promise<Row[]> {
  const l = arten.map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
  return (await db.select(`SELECT s.id, s.art, s.monat, s.faellig, s.betrag, s.person_id,
      ROUND(s.betrag - COALESCE((SELECT SUM(x.betrag) FROM buchungen x WHERE x.sollstellung_id = s.id), 0), 2) AS offen
    FROM sollstellungen s WHERE s.einheit_id = $1 AND s.art IN (${l}) AND ($2 IS NULL OR substr(s.monat, 1, 4) <= $2)
      AND ($3 IS NULL OR s.person_id = $3)
    ORDER BY s.faellig, s.monat, s.id`, [einheitId, jahr, personId ?? null])).filter((o) => Number(o.offen) > 0.005);
}

// Mieterwechsel (Wunsch 17.12.2026): Eine Mietzahlung geht nur auf die Posten des Mieters, der zahlt. Haben in der Einheit
// zwei Mieter offene Posten (alter und neuer Mieter), fragt das Buchen-Fenster „Wer zahlt?“. Kommt das Geld über die Bank,
// wird der Zahler an der IBAN erkannt.

export interface Zahler { personId: number; name: string; monate: string[] }

/** Mieter mit offenen Miet-Posten in der Einheit (nur Mietkonten). Mehr als einer → nachfragen, wer zahlt. */
export async function zahlerDerEinheit(einheitId: number, kontoNummer: string | null | undefined): Promise<Zahler[]> {
  const arten = artenFuerHand(kontoNummer);
  if (!einheitId || !arten.length || istHausgeld(arten)) return [];
  const ops = await offenePosten(einheitId, arten, null);
  const ids = [...new Set(ops.map((o) => Number(o.person_id)).filter((x) => x > 0))];
  if (!ids.length) return [];
  const p = await db.select(`SELECT id, TRIM(COALESCE(firma, '') || CASE WHEN firma IS NOT NULL AND nachname IS NOT NULL THEN ', ' ELSE '' END ||
      COALESCE(nachname, '') || CASE WHEN vorname IS NOT NULL THEN ', ' || vorname ELSE '' END) AS name FROM personen WHERE id IN (${ids.join(',')})`);
  return ids.map((id) => ({ personId: id, name: String(p.find((x) => Number(x.id) === id)?.name ?? 'Mieter'),
    monate: [...new Set(ops.filter((o) => Number(o.person_id) === id).map((o) => String(o.monat)))].sort() }));
}

/** Zahler einer Bankzahlung an der IBAN erkennen (nur unter den möglichen Zahlern), sonst null */
export async function zahlerAusIban(ibanText: unknown, kandidaten: number[]): Promise<number | null> {
  const i = String(ibanText ?? '').replace(/\s/g, '').toUpperCase();
  if (!i || !kandidaten.length) return null;
  const r = await db.select(`SELECT id FROM personen WHERE id IN (${kandidaten.map(Number).join(',')}) AND UPPER(REPLACE(COALESCE(iban, ''), ' ', '')) = $1`, [i]);
  return r.length === 1 ? Number(r[0].id) : null;
}

/** Text der Buchung ohne vorangestellte Art und Monat */
const grundText = (t: unknown) => String(t ?? '').replace(PREFIX, '').replace(/^Überzahlung \/ Guthaben:\s*/, '').trim();

/** Kann diese Buchung auf Posten verteilt werden? Liefert die Buchung (mit Kontonummer) oder null */
async function geeignet(buchungId: number): Promise<Row | null> {
  const b = (await db.select(`SELECT b.*, k.nummer FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE b.id = $1`, [buchungId]))[0];
  if (!b || !(Number(b.betrag) > 0.005) || !b.einheit_id || b.rechnung_id) return null;
  if (!artenFuerHand(b.nummer).length) return null;
  if (b.sollstellung_id && (await db.select('SELECT 1 FROM sollstellungen WHERE id = $1', [b.sollstellung_id])).length) return null;
  return b;
}

/**
 * Verteilt eine Buchung (Miet-/Hausgeldkonto, Einheit, ohne Posten) auf die offenen Posten der Einheit.
 * `monate`: nur auf die Posten dieser Monate (in dieser Reihenfolge), kein Rest auf andere Monate. Hausgeld nur mit `monate`.
 * Reicht ein Posten nicht, wird die Buchung in Teile je Posten zerlegt (bei Handbuchungen als Aufteilung, damit sie
 * zusammen bleiben; bei Bankzahlungen hält der Kontoumsatz sie zusammen). Ein Rest bleibt als „Überzahlung / Guthaben“.
 * Gibt null zurück, wenn die Buchung nicht passt (anderes Konto, keine Einheit, schon verbunden, Jahr abgeschlossen).
 */
export async function handzahlungAufPosten(buchungId: number, monate?: string[], zahlerId?: number | null): Promise<HandVerteilung | null> {
  const b = await geeignet(buchungId);
  if (!b) return null;
  const arten = artenFuerHand(b.nummer);
  // Nie automatisch (Hausgeld seit 12.12.2026, Mieten seit 17.12.2026): ohne ausdrücklich gewählten Monat bleibt die Buchung, wie sie ist
  if (!monate?.length) return null;
  if (await buchungGesperrt(Number(b.objekt_id), b.datum, b.jahr)) return null;
  const datumMonat = String(b.datum).slice(0, 7);
  const jahr = String(b.jahr || String(b.datum).slice(0, 4));
  const gewaehlt = monate?.length ? [...new Set(monate)].sort() : null;
  // Mieten: nur die Posten des zahlenden Mieters. Ohne Angabe wird er bei zwei Mietern an der IBAN des Kontoumsatzes erkannt.
  let person = zahlerId ?? null;
  if (!person && !istHausgeld(arten)) {
    const alle = (await offenePosten(Number(b.einheit_id), arten, null)).filter((o) => !gewaehlt || gewaehlt.includes(String(o.monat)));
    const ids = [...new Set(alle.map((o) => Number(o.person_id)).filter((x) => x > 0))];
    if (ids.length > 1 && b.bankumsatz_id) {
      const u = (await db.select('SELECT gegen_iban FROM bankumsaetze WHERE id = $1', [b.bankumsatz_id]))[0];
      person = await zahlerAusIban(u?.gegen_iban, ids);
    }
  }
  const ops = gewaehlt ? (await offenePosten(Number(b.einheit_id), arten, null, person)).filter((o) => gewaehlt.includes(String(o.monat)))
    : await offenePosten(Number(b.einheit_id), arten, jahr, person);
  const betrag = r2(Number(b.betrag));
  const aeltere = async () => (await offenePosten(Number(b.einheit_id), arten, jahr, person))
    .filter((o) => String(o.monat).slice(0, 4) === jahr && String(o.monat) < (datumMonat.slice(0, 4) === jahr ? datumMonat : `${jahr}-13`))
    .map((o) => ({ art: String(o.art), monat: String(o.monat), offen: r2(Number(o.offen)) }));
  if (!ops.length) return { arten, teile: [], ueber: betrag, keinPosten: true, aeltereOffen: [] };

  // Reihenfolge: genannter Monat, Monat des Buchungsdatums, dann die ältesten
  const text = String(b.text ?? '');
  const genannt = PREFIX.exec(text.trim())?.[2] ?? monatImText(text, ops);
  const rang = (o: Row) => (gewaehlt ? gewaehlt.indexOf(String(o.monat)) : o.monat === genannt ? 0 : o.monat === datumMonat ? 1 : 2);
  const reihe = (a: string) => REIHE.indexOf(a);
  const sortiert = [...ops].sort((x, y) => rang(x) - rang(y) || String(x.faellig).localeCompare(String(y.faellig))
    || String(x.monat).localeCompare(String(y.monat)) || reihe(x.art) - reihe(y.art) || Number(x.id) - Number(y.id));

  let rest = betrag;
  let wahl: { o: Row; t: number }[] = [];
  // Mehr- oder Minderzahlung auf die NK (bzw. das Hausgeld) desselben Monats statt auf den Folgemonat
  const aus = ausgleichVerteilen(sortiert, betrag, (o) => Number(o.offen), datumMonat);
  if (aus) { wahl = aus.teile; rest = aus.rest; }
  else for (const o of sortiert) {
    if (rest <= 0.005) break;
    const t = r2(Math.min(rest, Number(o.offen)));
    wahl.push({ o, t }); rest = r2(rest - t);
  }
  const grund = grundText(text);
  const textFuer = (o: Row) => `${o.art} ${o.monat}${grund ? ': ' + grund : ''}`.slice(0, 200);
  const teileN = wahl.length + (rest > 0.005 ? 1 : 0);
  // Teil einer Splittbuchung bleibt in ihrer Aufteilung; sonst Handbuchungen mit mehreren Teilen als eigene Aufteilung
  const gruppe = b.aufteilung ? Number(b.aufteilung) : teileN > 1 && !b.bankumsatz_id ? Number(b.id) : null;
  // Jeder Teil auf das Konto seiner Art (Mietzahlung auf 1000: Kaltmiete 1000, NK 1001, HK 1002, USt 1003)
  const konten = await db.select('SELECT id, nummer FROM buchungskonten');
  const kontoFuer = (art: string) => konten.find((k) => k.nummer === (KONTO_FUER_ART[art] ?? '1000'))?.id ?? b.buchungskonto_id;
  const kopie = { datum: b.datum, objekt_id: b.objekt_id, einheit_id: b.einheit_id, buchungskonto_id: b.buchungskonto_id, jahr: b.jahr ?? null,
    notiz: b.notiz ?? null, zahlweg: b.zahlweg ?? null, bankumsatz_id: b.bankumsatz_id ?? null, aufteilung: gruppe };

  const [erst, ...weitere] = wahl;
  await db.execute('UPDATE buchungen SET betrag = $1, sollstellung_id = $2, text = $3, aufteilung = $4, buchungskonto_id = $5 WHERE id = $6',
    [erst.t, erst.o.id, textFuer(erst.o), gruppe, kontoFuer(String(erst.o.art)), b.id]);
  for (const w of weitere) await insert('buchungen', { ...kopie, buchungskonto_id: kontoFuer(String(w.o.art)), betrag: w.t, sollstellung_id: w.o.id, text: textFuer(w.o) });
  if (rest > 0.005) await insert('buchungen', { ...kopie, betrag: rest, text: `Überzahlung / Guthaben: ${grund || `${arten[0]} ${datumMonat}`}`.slice(0, 200) });

  return {
    arten,
    teile: wahl.map((w) => ({ art: String(w.o.art), monat: String(w.o.monat), betrag: w.t, nochOffen: r2(Math.max(0, Number(w.o.offen) - w.t)), mehr: r2(Math.max(0, w.t - Number(w.o.offen))) })),
    ueber: rest > 0.005 ? rest : 0,
    keinPosten: false,
    aeltereOffen: await aeltere(),
  };
}

/** Meldung zur Verteilung, mit den Abweichungen */
export function handzahlungText(v: HandVerteilung | null): string {
  if (!v) return '';
  const art = v.arten.join(' / ');
  if (v.keinPosten) return `Abweichung: Für diese Einheit gibt es keinen offenen ${art}-Posten. ${eurT(v.ueber)} stehen als Zahlung ohne Posten (siehe Sollstellungen › Abweichungen).`;
  const teile = v.teile.map((t) => `${t.art} ${monatT(t.monat)} ${eurT(t.betrag)}${t.nochOffen > 0.005 ? ` (noch ${eurT(t.nochOffen)} offen)` : ''}`);
  const s = [`In den Sollstellungen verbucht: ${teile.join(', ')}.`];
  // Zu wenig nur, wenn schon der erste (genannte bzw. Buchungs-)Monat nicht voll ist; sonst ist es nur ein Rest auf einen weiteren Monat
  const offenT = r2(v.teile.reduce((a, t) => a + t.nochOffen, 0));
  if (new Set(v.teile.map((t) => t.monat)).size === 1 && offenT > 0.005) s.push(`Abweichung: ${eurT(offenT)} zu wenig gezahlt.`);
  else if (v.teile.some((t) => t.nochOffen > 0.005)) s.push('Ein Rest ging auf einen weiteren Monat, der damit nur teilweise bezahlt ist.');
  for (const t of v.teile) if ((t.mehr ?? 0) > 0.005) s.push(`Abweichung: ${eurT(t.mehr ?? 0)} mehr gezahlt, als Mehrzahlung auf ${t.art} ${monatT(t.monat)} verbucht.`);
  if (v.ueber > 0.005) s.push(`Abweichung: ${eurT(v.ueber)} zu viel, kein weiterer offener Posten. Der Betrag steht als Guthaben.`);
  if (v.aeltereOffen.length) s.push(`Noch offen: ${v.aeltereOffen.slice(0, 4).map((o) => `${o.art} ${monatT(o.monat)} ${eurT(o.offen)}`).join(', ')}${v.aeltereOffen.length > 4 ? ' …' : ''}.`);
  return s.join(' ');
}

export interface Abweichung { id: number; datum: string; betrag: number; text: string; einheit: string; einheit_id: number; konto: string; nummer: string; hausgeld: boolean; grund: string; offen: number; bank: boolean }

/** Zahlungen auf Miet-/Hausgeldkonten mit Einheit, die an keinem Posten hängen (Zeitraum in Monaten YYYY-MM) */
export async function abweichungen(objektId: number | null, von: string, bis: string): Promise<Abweichung[]> {
  const rows = await db.select(`SELECT b.id, b.datum, b.jahr, b.betrag, b.text, b.einheit_id, b.bankumsatz_id, k.nummer, k.name AS konto, e.nummer AS einheit
    FROM buchungen b JOIN einheiten e ON e.id = b.einheit_id JOIN buchungskonten k ON k.id = b.buchungskonto_id
    WHERE b.betrag > 0 AND b.rechnung_id IS NULL AND k.nummer IN ('1000', '1001', '1002', '1003', '1010')
      AND (b.sollstellung_id IS NULL OR NOT EXISTS (SELECT 1 FROM sollstellungen s WHERE s.id = b.sollstellung_id))
      AND substr(b.datum, 1, 7) BETWEEN $1 AND $2 ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''}
    ORDER BY b.datum, b.id`, [von, bis]);
  const out: Abweichung[] = [];
  for (const r of rows) {
    // Hausgeld und Mieten: der Monat wird von Hand gewählt (nie automatisch verteilt)
    const hg = true;
    // Hausgeld: alle offenen Monate zählen, der Monat wird von Hand gewählt
    const ops = await offenePosten(Number(r.einheit_id), artenFuerHand(r.nummer), null);
    const offen = r2(ops.reduce((a, o) => a + Number(o.offen), 0));
    const ueber = /^Überzahlung/.test(String(r.text ?? ''));
    out.push({ id: Number(r.id), datum: String(r.datum), betrag: Number(r.betrag), text: String(r.text ?? ''), einheit: String(r.einheit ?? ''), einheit_id: Number(r.einheit_id),
      konto: `${r.nummer} ${r.konto}`, nummer: String(r.nummer), hausgeld: hg, bank: !!r.bankumsatz_id, offen,
      grund: hg && ueber ? 'zu viel gezahlt (Guthaben)' : offen > 0.005 ? (hg ? `keinem Monat zugeordnet, ${eurT(offen)} sind offen` : `nicht mit den Sollstellungen verbunden, ${eurT(offen)} sind offen`) : ueber ? 'zu viel gezahlt (Guthaben)' : 'kein offener Posten' });
  }
  return out;
}

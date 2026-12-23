// Zahlungsstand je Einheit (Wunsch 16.12.2026, Über- und Unterzahlungen besser behandeln):
//  - Kontoblatt je Einheit: Monate mit Soll, Ist und offen, dazu Guthaben ohne Monat und der Saldo (Rückstand oder Guthaben)
//  - Guthaben automatisch verrechnen: Geld, das als „Überzahlung / Guthaben“ ohne Monat steht, wird mit der nächsten fälligen
//    Rate derselben Einheit verrechnet. Nur innerhalb desselben Buchungsjahres, damit der Vermögensbericht des Vorjahres das
//    Guthaben zum 31.12. weiter zeigt. Abschaltbar unter Einstellungen (Schlüssel guthaben_auto = 0).
import { db, insert } from '../db';
import { buchungGesperrt } from './abschluss';
import { KONTO_FUER_ART } from './soll';

const r2 = (n: number) => Math.round(n * 100) / 100;
const heute = () => new Date().toISOString().slice(0, 10);
const eurT = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const REIHE = ['Rücklage', 'Hausgeld', 'Kaltmiete', 'NK', 'HK', 'USt'];
const MIETE = ['Kaltmiete', 'NK', 'HK', 'USt'], HAUSGELD = ['Hausgeld', 'Rücklage'];
const artenVon = (nummer: string) => (nummer === '1010' ? HAUSGELD : MIETE);
const ZAHL_KONTEN = `('1000', '1001', '1002', '1003', '1010')`;
/** Buchung hängt an keinem (noch vorhandenen) Posten */
const OHNE_POSTEN = `(b.sollstellung_id IS NULL OR NOT EXISTS (SELECT 1 FROM sollstellungen s0 WHERE s0.id = b.sollstellung_id))`;

export const guthabenAutoAn = async () => (await db.select(`SELECT wert FROM einstellungen WHERE schluessel = 'guthaben_auto'`))[0]?.wert !== '0';
export async function guthabenAutoSetzen(an: boolean) {
  await db.execute(`INSERT INTO einstellungen (schluessel, wert) VALUES ('guthaben_auto', $1) ON CONFLICT (schluessel) DO UPDATE SET wert = excluded.wert`, [an ? '1' : '0']);
}

export interface Verrechnet { einheit: string; art: string; monat: string; betrag: number }

/**
 * Guthaben ohne Monat („Überzahlung / Guthaben: …“) mit fälligen offenen Raten derselben Einheit verrechnen, älteste Rate zuerst.
 * Hausgeld-Guthaben (1010) nur mit Hausgeld/Rücklage, Miet-Guthaben (1000–1003) nur mit Miete/NK/HK/USt. Nur Raten im selben
 * Buchungsjahr wie das Guthaben. Ist eine Rate kleiner als das Guthaben, wird die Buchung geteilt (gleicher Kontoumsatz, gleiche Summe).
 * `immer`: auch wenn das automatische Verrechnen ausgeschaltet ist (Knopf in der Übersicht).
 */
export async function guthabenAutomatisch(objektId?: number | null, opt: { einheitId?: number; stichtag?: string; immer?: boolean } = {}): Promise<Verrechnet[]> {
  if (!opt.immer && !(await guthabenAutoAn())) return [];
  const stichtag = opt.stichtag ?? heute();
  const gut = await db.select(`SELECT b.*, k.nummer, e.nummer AS einheit_nr, e.objekt_id AS e_objekt FROM buchungen b
      JOIN buchungskonten k ON k.id = b.buchungskonto_id JOIN einheiten e ON e.id = b.einheit_id
    WHERE b.betrag > 0.005 AND b.rechnung_id IS NULL AND b.text LIKE 'Überzahlung%' AND k.nummer IN ${ZAHL_KONTEN} AND ${OHNE_POSTEN}
      ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''} ${opt.einheitId ? 'AND b.einheit_id = ' + Number(opt.einheitId) : ''}
    ORDER BY b.einheit_id, b.datum, b.id`);
  const out: Verrechnet[] = [];
  const konten = new Map<string, number | null>();
  const kontoId = async (art: string) => {
    const n = KONTO_FUER_ART[art] ?? '1000';
    if (!konten.has(n)) konten.set(n, (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0]?.id ?? null);
    return konten.get(n)!;
  };
  for (const g of gut) {
    let rest = r2(Number(g.betrag));
    const jahr = String(g.jahr || String(g.datum).slice(0, 4));
    if (await buchungGesperrt(Number(g.objekt_id), g.datum, g.jahr)) continue;
    const arten = artenVon(String(g.nummer));
    const ops = (await db.select(`SELECT s.*, ROUND(s.betrag - COALESCE((SELECT SUM(x.betrag) FROM buchungen x WHERE x.sollstellung_id = s.id), 0), 2) AS offen
      FROM sollstellungen s WHERE s.einheit_id = $1 AND s.art IN (${arten.map((a) => `'${a}'`).join(',')}) AND substr(s.monat, 1, 4) = $2 AND s.faellig <= $3
      ORDER BY s.faellig, s.monat, s.id`, [g.einheit_id, jahr, stichtag]))
      .filter((o) => Number(o.offen) > 0.005)
      .sort((a, b) => String(a.faellig).localeCompare(String(b.faellig)) || String(a.monat).localeCompare(String(b.monat)) || REIHE.indexOf(a.art) - REIHE.indexOf(b.art));
    const grund = String(g.text ?? '').replace(/^Überzahlung \/ Guthaben:\s*/, '').trim();
    for (const o of ops) {
      if (rest < 0.005) break;
      const teil = r2(Math.min(rest, Number(o.offen)));
      const text = `${o.art} ${o.monat}: verrechnet aus Guthaben${grund ? ' ' + grund : ''}`.slice(0, 200);
      const k = await kontoId(String(o.art));
      if (teil >= rest - 0.005) {
        await db.execute('UPDATE buchungen SET sollstellung_id = $1, buchungskonto_id = $2, text = $3 WHERE id = $4', [o.id, k, text, g.id]);
      } else {
        await db.execute('UPDATE buchungen SET betrag = $1 WHERE id = $2', [r2(rest - teil), g.id]);
        await insert('buchungen', { datum: g.datum, betrag: teil, buchungskonto_id: k, objekt_id: g.objekt_id, einheit_id: g.einheit_id, sollstellung_id: o.id,
          bankumsatz_id: g.bankumsatz_id ?? null, text, jahr: g.jahr ?? null, zahlweg: g.zahlweg ?? null, aufteilung: g.aufteilung ?? null });
      }
      rest = r2(rest - teil);
      out.push({ einheit: String(g.einheit_nr), art: String(o.art), monat: String(o.monat), betrag: teil });
    }
  }
  return out;
}

/** Meldung nach dem Verrechnen (leer, wenn nichts passiert ist) */
export function guthabenText(v: Verrechnet[] | null): string {
  if (!v?.length) return '';
  const s = r2(v.reduce((a, x) => a + x.betrag, 0));
  return `Guthaben verrechnet: ${eurT(s)} auf ${v.slice(0, 4).map((x) => `${x.art} ${x.monat.slice(5)}/${x.monat.slice(0, 4)}`).join(', ')}${v.length > 4 ? ' …' : ''}.`;
}

export interface KontoMonat { monat: string; faellig: string; soll: number; ist: number; offen: number; arten: string[]; mahnstufe: number }
export interface EinheitKonto {
  einheit_id: number; einheit: string; lfd: number; objekt: string; objekt_id: number; schuldner: string; verwaltungsart: string;
  monate: KontoMonat[];
  /** Summen der bis heute fälligen Monate */
  soll: number; ist: number; rueckstand: number;
  /** Zahlungen ohne Monat (Guthaben, Überzahlung, nicht zugeordnet) */
  guthaben: number;
  /** Rückstand minus Guthaben: > 0 schuldet noch, < 0 hat Guthaben */
  saldo: number;
  mehr: number;
}

/** Kontoblatt je Einheit für ein Jahr: Monate mit Soll, Ist, offen; Guthaben ohne Monat; Saldo zum Stichtag */
export async function einheitKonten(objektId: number | null, jahr: number, stichtag = heute()): Promise<EinheitKonto[]> {
  const ps = await db.select(`SELECT s.id, s.einheit_id, s.monat, s.art, s.betrag, s.faellig, COALESCE(s.mahnstufe, 0) AS mahnstufe,
      COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS bezahlt,
      e.nummer AS einheit, e.lfd_nr, o.name AS objekt, o.id AS objekt_id, o.verwaltungsart,
      TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
        COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS schuldner
    FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id JOIN objekte o ON o.id = e.objekt_id LEFT JOIN personen p ON p.id = s.person_id
    WHERE substr(s.monat, 1, 4) = $1 AND s.art IN ('Kaltmiete', 'NK', 'HK', 'USt', 'Hausgeld', 'Rücklage') ${objektId ? 'AND o.id = ' + Number(objektId) : ''}
    ORDER BY o.name, e.lfd_nr, e.nummer, s.monat`, [String(jahr)]);
  const gut = await db.select(`SELECT b.einheit_id, SUM(b.betrag) AS summe FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
    JOIN einheiten e ON e.id = b.einheit_id
    WHERE b.betrag > 0.005 AND b.rechnung_id IS NULL AND k.nummer IN ${ZAHL_KONTEN} AND ${OHNE_POSTEN}
      AND COALESCE(b.jahr, CAST(substr(b.datum, 1, 4) AS INTEGER)) = $1 ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''}
    GROUP BY b.einheit_id`, [jahr]);
  const map = new Map<number, EinheitKonto>();
  for (const p of ps) {
    let k = map.get(Number(p.einheit_id));
    if (!k) {
      k = { einheit_id: Number(p.einheit_id), einheit: String(p.einheit), lfd: Number(p.lfd_nr ?? 9999), objekt: String(p.objekt), objekt_id: Number(p.objekt_id),
        schuldner: String(p.schuldner || ''), verwaltungsart: String(p.verwaltungsart ?? ''), monate: [], soll: 0, ist: 0, rueckstand: 0, guthaben: 0, saldo: 0, mehr: 0 };
      map.set(k.einheit_id, k);
    }
    if (p.schuldner) k.schuldner = String(p.schuldner);
    let m = k.monate.find((x) => x.monat === p.monat);
    if (!m) { m = { monat: String(p.monat), faellig: String(p.faellig), soll: 0, ist: 0, offen: 0, arten: [], mahnstufe: 0 }; k.monate.push(m); }
    m.soll = r2(m.soll + Number(p.betrag)); m.ist = r2(m.ist + Number(p.bezahlt)); m.offen = r2(m.soll - m.ist);
    if (!m.arten.includes(p.art)) m.arten.push(p.art);
    m.mahnstufe = Math.max(m.mahnstufe, Number(p.mahnstufe) || 0);
    if (String(p.faellig) < m.faellig) m.faellig = String(p.faellig);
  }
  for (const g of gut) {
    const k = map.get(Number(g.einheit_id));
    if (k) k.guthaben = r2(Number(g.summe));
  }
  for (const k of map.values()) {
    const f = k.monate.filter((m) => m.faellig <= stichtag);
    k.soll = r2(f.reduce((a, m) => a + m.soll, 0));
    k.ist = r2(f.reduce((a, m) => a + m.ist, 0));
    k.rueckstand = r2(f.reduce((a, m) => a + Math.max(0, m.offen), 0));
    k.mehr = r2(k.monate.reduce((a, m) => a + Math.max(0, -m.offen), 0));
    k.saldo = r2(k.rueckstand - k.mehr - k.guthaben);
  }
  return [...map.values()].sort((a, b) => a.objekt.localeCompare(b.objekt, 'de') || a.lfd - b.lfd || a.einheit.localeCompare(b.einheit, 'de'));
}

export interface MieterStand { soll: number; gezahlt: number; mieteOffen: number; guthaben: number }

/** Zahlungsstand eines Mieters für die NK-Abrechnung: NK/HK-Vorauszahlungen laut Vertrag gegen gezahlt, dazu offene Kaltmiete und Guthaben ohne Monat */
export async function mieterStand(vertragId: number | null | undefined, einheitId: number, jahr: number, sollVz: number, gezahltVz: number, stichtag = heute()): Promise<MieterStand> {
  const miete = vertragId ? await db.select(`SELECT s.betrag, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS bezahlt
    FROM sollstellungen s WHERE s.vertrag_id = $1 AND s.art IN ('Kaltmiete', 'USt') AND substr(s.monat, 1, 4) = $2 AND s.faellig <= $3`, [vertragId, String(jahr), stichtag]) : [];
  const gut = await db.select(`SELECT COALESCE(SUM(b.betrag), 0) AS s FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
    WHERE b.einheit_id = $1 AND b.betrag > 0.005 AND b.rechnung_id IS NULL AND k.nummer IN ('1000', '1001', '1002', '1003') AND ${OHNE_POSTEN}
      AND COALESCE(b.jahr, CAST(substr(b.datum, 1, 4) AS INTEGER)) = $2`, [einheitId, jahr]);
  return { soll: r2(sollVz), gezahlt: r2(gezahltVz), mieteOffen: r2(miete.reduce((a, x) => a + Math.max(0, Number(x.betrag) - Number(x.bezahlt)), 0)), guthaben: r2(Number(gut[0]?.s ?? 0)) };
}

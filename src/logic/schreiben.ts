// Schreiben je Liegenschaft: Brief auf dem Briefpapier an eine Person, einen Dienstleister, eine freie Anschrift
// oder als Serienbrief an alle aktuellen Eigentümer bzw. Mieter der Liegenschaft (ein Brief je Empfänger in einer PDF).
import { db, type Row } from '../db';
import { AKTIV } from '../db/labels';
import { Brief, absender, dDatum, type Absender } from '../lib/pdf';
import { briefanrede, fuellen } from './ms365';
import { heuteLokal } from '../lib/heute';

export type EmpfaengerArt = 'person' | 'firma' | 'eigentuemer' | 'mieter' | 'frei';
export const EMPFAENGER_ARTEN: { wert: EmpfaengerArt; label: string; nurWeg?: boolean }[] = [
  { wert: 'person', label: 'Eine Person' },
  { wert: 'eigentuemer', label: 'Alle Eigentümer' },
  { wert: 'mieter', label: 'Alle Mieter' },
  { wert: 'firma', label: 'Dienstleister' },
  { wert: 'frei', label: 'Freie Anschrift' },
];
/** Felder, die NEOSS im Text je Empfänger ausfüllt */
export const SCHREIBEN_FELDER = ['Briefanrede', 'Name', 'Einheit', 'Objekt', 'Anschrift Objekt', 'Datum', 'Sachbearbeiter'];

export interface Schreiben {
  id?: number; objekt_id: number; datum: string; betreff: string; text: string; empfaenger: EmpfaengerArt;
  person_id?: number | null; firma_id?: number | null; anschrift?: string | null; gruss: number; pfad?: string | null;
}
export interface Empfaenger { anschrift: string[]; werte: Record<string, string>; name: string; person_id?: number | null; email?: string | null }

export const VORGABE_TEXT = '{Briefanrede},\n\n';

const personName = (p: Row) => [p.anrede === 'Firma' ? '' : p.anrede, p.titel, p.vorname, p.nachname].filter(Boolean).join(' ');
const kurzName = (p: Row) => [p.vorname, p.nachname].filter(Boolean).join(' ') || p.firma || '';
const ortZeile = (x: Row) => [x.plz, x.ort].filter(Boolean).join(' ');

/** Anschrift einer Person; ohne eigene Anschrift die der Liegenschaft (der Empfänger wohnt im Haus) */
function personAnschrift(p: Row, o: Row, weitere?: Row | null): string[] {
  const hat = !!(p.strasse && (p.plz || p.ort));
  const namen = [p.firma, personName(p), weitere ? personName(weitere) : ''].filter(Boolean);
  return [...namen, hat ? p.strasse : o.strasse, hat ? ortZeile(p) : ortZeile(o)].filter(Boolean);
}

/** Anrede für eine oder zwei Personen, z. B. „Sehr geehrte Frau A, sehr geehrter Herr B“ */
function anrede(p: Row, zweite?: Row | null) {
  const a = briefanrede(p);
  if (!zweite) return a;
  const b = briefanrede(zweite);
  if (b === a || b === 'Sehr geehrte Damen und Herren') return a;
  if (a === 'Sehr geehrte Damen und Herren') return b;
  return `${a}, ${b.charAt(0).toLowerCase()}${b.slice(1)}`;
}

/** Personen der Liegenschaft zur Auswahl: aktuelle Eigentümer, Mieter und (Mietverwaltung) der Eigentümer des Hauses */
export async function personenDerLiegenschaft(objektId: number): Promise<Row[]> {
  const rows = await db.select(`
    SELECT p.id, p.vorname, p.nachname, p.firma, 'Eigentümer' AS rolle, GROUP_CONCAT(DISTINCT e.nummer) AS einheiten
      FROM eigentum ei JOIN einheiten e ON e.id = ei.einheit_id JOIN personen p ON p.id = ei.person_id
      WHERE e.objekt_id = $1 AND (ei.bis IS NULL OR ei.bis >= date('now')) GROUP BY p.id
    UNION ALL
    SELECT p.id, p.vorname, p.nachname, p.firma, 'Mieter', GROUP_CONCAT(DISTINCT e.nummer)
      FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id JOIN personen p ON p.id IN (v.mieter_id, v.mieter2_id)
      WHERE e.objekt_id = $1 AND ${AKTIV()} GROUP BY p.id
    UNION ALL
    SELECT p.id, p.vorname, p.nachname, p.firma, 'Eigentümer des Hauses', NULL FROM objekte o JOIN personen p ON p.id = o.eigentuemer_id WHERE o.id = $1`, [objektId]);
  return rows.map((r): Row => ({ ...r, name: kurzName(r) }))
    .sort((a, b) => String(a.rolle).localeCompare(String(b.rolle)) || String(a.einheiten ?? '').localeCompare(String(b.einheiten ?? ''), 'de', { numeric: true }) || String(a.name).localeCompare(String(b.name)));
}

/** Alle Empfänger eines Schreibens (beim Serienbrief einer je Eigentümer bzw. Mietvertrag) */
export async function empfaengerLaden(s: Schreiben): Promise<Empfaenger[]> {
  const o = (await db.select('SELECT * FROM objekte WHERE id = $1', [s.objekt_id]))[0] ?? {};
  const objAnschrift = [o.strasse, ortZeile(o)].filter(Boolean).join(', ');
  const basis = { Objekt: o.name ?? '', 'Anschrift Objekt': objAnschrift, Datum: s.datum ? dDatum(s.datum) : '' };
  const einheitenVon = async (personId: number) => (await db.select(`
    SELECT DISTINCT e.nummer FROM einheiten e WHERE e.objekt_id = $1 AND (
      e.id IN (SELECT einheit_id FROM eigentum WHERE person_id = $2 AND (bis IS NULL OR bis >= date('now')))
      OR e.id IN (SELECT v.einheit_id FROM mietvertraege v WHERE (v.mieter_id = $2 OR v.mieter2_id = $2) AND ${AKTIV()})) ORDER BY e.nummer`, [s.objekt_id, personId]))
    .map((r) => r.nummer).join(', ');

  if (s.empfaenger === 'person') {
    if (!s.person_id) return [];
    const p = (await db.select('SELECT * FROM personen WHERE id = $1', [s.person_id]))[0];
    if (!p) return [];
    return [{ anschrift: personAnschrift(p, o), name: kurzName(p), person_id: p.id, email: p.email,
      werte: { ...basis, Briefanrede: anrede(p), Name: kurzName(p), Einheit: await einheitenVon(p.id) } }];
  }
  if (s.empfaenger === 'firma') {
    if (!s.firma_id) return [];
    const f = (await db.select('SELECT * FROM firmen WHERE id = $1', [s.firma_id]))[0];
    if (!f) return [];
    const z = [f.name, f.ansprechpartner ? `z. Hd. ${f.ansprechpartner}` : '', f.strasse, ortZeile(f)].filter(Boolean);
    return [{ anschrift: z, name: f.name, email: f.email, werte: { ...basis, Briefanrede: 'Sehr geehrte Damen und Herren', Name: f.name, Einheit: '' } }];
  }
  if (s.empfaenger === 'frei') {
    const z = String(s.anschrift ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (!z.length) return [];
    return [{ anschrift: z, name: z[0], werte: { ...basis, Briefanrede: 'Sehr geehrte Damen und Herren', Name: z[0], Einheit: '' } }];
  }
  if (s.empfaenger === 'eigentuemer') {
    const rows = await db.select(`SELECT p.*, GROUP_CONCAT(DISTINCT e.nummer) AS einheiten, MIN(e.nummer) AS erste
      FROM eigentum ei JOIN einheiten e ON e.id = ei.einheit_id JOIN personen p ON p.id = ei.person_id
      WHERE e.objekt_id = $1 AND (ei.bis IS NULL OR ei.bis >= date('now')) GROUP BY p.id`, [s.objekt_id]);
    // Mietverwaltung ohne Eigentümer je Einheit: der Eigentümer des Hauses
    if (!rows.length && o.eigentuemer_id) rows.push(...await db.select('SELECT *, NULL AS einheiten, NULL AS erste FROM personen WHERE id = $1', [o.eigentuemer_id]));
    return rows.sort((a, b) => String(a.erste ?? '').localeCompare(String(b.erste ?? ''), 'de', { numeric: true }))
      .map((p) => ({ anschrift: personAnschrift(p, o), name: kurzName(p), person_id: p.id, email: p.email,
        werte: { ...basis, Briefanrede: anrede(p), Name: kurzName(p), Einheit: String(p.einheiten ?? '').split(',').join(', ') } }));
  }
  // Alle Mieter: ein Brief je laufendem Mietvertrag, beide Mieter im Anschriftfeld
  const vs = await db.select(`SELECT v.mieter_id, v.mieter2_id, e.nummer FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id
    WHERE e.objekt_id = $1 AND ${AKTIV()} ORDER BY e.nummer`, [s.objekt_id]);
  const aus: Empfaenger[] = [];
  for (const v of vs.sort((a, b) => String(a.nummer).localeCompare(String(b.nummer), 'de', { numeric: true }))) {
    const p = (await db.select('SELECT * FROM personen WHERE id = $1', [v.mieter_id]))[0];
    if (!p) continue;
    const p2 = v.mieter2_id ? (await db.select('SELECT * FROM personen WHERE id = $1', [v.mieter2_id]))[0] : null;
    const name = [kurzName(p), p2 ? kurzName(p2) : ''].filter(Boolean).join(' und ');
    aus.push({ anschrift: personAnschrift(p, o, p2), name, person_id: p.id, email: p.email,
      werte: { ...basis, Briefanrede: anrede(p, p2), Name: name, Einheit: v.nummer ?? '' } });
  }
  return aus;
}

/** Ein Schreiben als PDF auf dem Briefpapier (Serienbrief: alle Briefe hintereinander). nur = nur die ersten n Empfänger (Vorschau). */
export async function schreibenPdf(s: Schreiben, opt: { abs?: Absender; empfaenger?: Empfaenger[]; nur?: number } = {}): Promise<{ bytes: Uint8Array; anzahl: number }> {
  const abs = opt.abs ?? await absender();
  const alle = opt.empfaenger ?? await empfaengerLaden(s);
  const liste = opt.nur ? alle.slice(0, opt.nur) : alle;
  const sachbearbeiter = abs.unterschrift?.name || abs.name;
  const b = new Brief(abs);
  // Ohne Empfänger trotzdem eine Seite zeigen, damit die Vorschau das Briefpapier zeigt
  const starts: number[] = [];
  for (const e of liste.length ? liste : [{ anschrift: [], name: '', werte: { Briefanrede: 'Sehr geehrte Damen und Herren', Name: '', Einheit: '', Objekt: '', Datum: '' } } as Empfaenger]) {
    b.neuerBrief();
    starts.push(b.doc.getNumberOfPages());
    const w = { Sachbearbeiter: sachbearbeiter, ...e.werte };
    b.kopf(e.anschrift, s.datum || heuteLokal());
    if (s.betreff?.trim()) b.betreff(fuellen(s.betreff.trim(), w));
    const text = fuellen(String(s.text ?? '').replace(/\r/g, ''), w).replace(/\s+$/, '');
    for (const absatz of text.split(/\n{2,}/)) if (absatz.trim()) b.absatz(absatz.replace(/^\n+/, ''));
    if (s.gruss) b.gruss();
  }
  // Seitenzahlen je Brief („Seite 1 von 2“), nicht über den ganzen Serienbrief
  const d = b.doc, n = d.getNumberOfPages();
  starts.forEach((von, i) => {
    const bis = (starts[i + 1] ?? n + 1) - 1;
    if (bis <= von) return;
    for (let k = von; k <= bis; k++) {
      d.setPage(k); d.setFontSize(7.5); d.setTextColor(130);
      d.text(`Seite ${k - von + 1} von ${bis - von + 1}`, 190, b.grenzeUnten + 3.2, { align: 'right' });
    }
  });
  d.setTextColor(0); d.setFontSize(10.5);
  return { bytes: b.bytes(), anzahl: alle.length };
}

/** Text einer Textvorlage für den Brief: der Gruß am Ende kommt mit Unterschrift aus dem Briefpapier, darum hier abschneiden */
export function vorlageAlsBrief(text: string): string {
  const i = text.search(/\n\s*Mit freundlichen Grüßen/i);
  return (i >= 0 ? text.slice(0, i) : text).replace(/\s+$/, '') + '\n';
}

export async function schreibenSpeichern(s: Schreiben): Promise<number> {
  const jetzt = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const werte = [s.datum, s.betreff ?? '', s.text ?? '', s.empfaenger, s.empfaenger === 'person' ? s.person_id ?? null : null,
    s.empfaenger === 'firma' ? s.firma_id ?? null : null, s.empfaenger === 'frei' ? s.anschrift ?? '' : null, s.gruss ? 1 : 0, s.pfad ?? null];
  if (s.id) {
    await db.execute(`UPDATE schreiben SET datum = $1, betreff = $2, text = $3, empfaenger = $4, person_id = $5, firma_id = $6, anschrift = $7, gruss = $8, pfad = $9, geaendert_am = $10 WHERE id = $11`,
      [...werte, jetzt, s.id]);
    return s.id;
  }
  const r = await db.execute(`INSERT INTO schreiben (objekt_id, datum, betreff, text, empfaenger, person_id, firma_id, anschrift, gruss, pfad, erstellt_am, geaendert_am)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`, [s.objekt_id, ...werte, jetzt]);
  return Number(r.lastInsertId);
}

export async function schreibenListe(objektId: number): Promise<Row[]> {
  return db.select(`SELECT s.*, TRIM(COALESCE(p.vorname || ' ', '') || COALESCE(p.nachname, p.firma, '')) AS person, f.name AS firma
    FROM schreiben s LEFT JOIN personen p ON p.id = s.person_id LEFT JOIN firmen f ON f.id = s.firma_id
    WHERE s.objekt_id = $1 ORDER BY s.datum DESC, s.id DESC`, [objektId]);
}

/** Kurzer Empfängertext für die Liste */
export function empfaengerText(r: Row): string {
  switch (r.empfaenger) {
    case 'eigentuemer': return 'Alle Eigentümer';
    case 'mieter': return 'Alle Mieter';
    case 'firma': return r.firma || 'Dienstleister';
    case 'frei': return String(r.anschrift ?? '').split('\n')[0] || 'Freie Anschrift';
    default: return r.person || '–';
  }
}

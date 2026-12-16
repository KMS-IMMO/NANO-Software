// Rückgängig in der Abrechnung (Serkans Wunsch vom 16.12.2026): Änderungen Schritt für Schritt zurücknehmen, so oft man will,
// bis zum Stand, an dem die Abrechnung angelegt wurde. Der Verlauf liegt in der Datenbank (Tabelle abrechnung_verlauf) und bleibt
// nach einem Neustart erhalten.
//
// Zwei Arten von Schritten:
//  1. Eingaben zur Abrechnung (Schlüssel, Verbrauch, Heizkosten, Anpassungen, Rücklage …): Vor jeder Neuberechnung wird ihr Stand
//     mit dem zuletzt gemerkten verglichen; was sich geändert hat, wird ein Schritt mit den alten Zeilen.
//  2. Buchungen, Rechnungen und Kosten nur für die NK-Abrechnung, die in der Übersicht der Abrechnung geändert, hinzugefügt oder
//     gelöscht werden: Die Übersicht meldet jede solche Änderung mit dem Stand davor und danach. Gelöschtes kommt aus dem Papierkorb zurück.
// Ein Schritt wird ausgeführt, indem jeder Teil seinen Zielstand schreibt; dabei entsteht der Gegenschritt für „Wiederherstellen“.
import { db, type Row } from '../db';
import { loeschen as inPapierkorb, wiederherstellen as ausPapierkorb } from '../db/papierkorb';
import { buchungLoeschen } from './buchung';

type Tabelle = { name: string; text: string; wo: (o: number, j: number) => string };
const jeEinheit = (o: number, j: number) => `jahr = ${j} AND einheit_id IN (SELECT id FROM einheiten WHERE objekt_id = ${o})`;
const jeObjekt = (o: number, j: number) => `objekt_id = ${o} AND jahr = ${j}`;

/** Eingaben zur Abrechnung je Liegenschaft und Jahr (wie in abschluss.ts „Abrechnung in Bearbeitung“).
 *  nk_kosten fehlt hier: die ändert nur die Übersicht, und die meldet jede Änderung einzeln (siehe unten). */
export const EINGABEN: Tabelle[] = [
  { name: 'objekt_schluessel_jahr', text: 'Verteilerschlüssel', wo: jeObjekt },
  { name: 'verbrauch', text: 'Verbrauch / manuelle Verteilung', wo: jeEinheit },
  { name: 'heizkosten_ergebnisse', text: 'Heizkosten vom Messdienst', wo: jeEinheit },
  { name: 'zaehlerstaende', text: 'Zählerstände', wo: jeEinheit },
  { name: 'abrechnung_betraege', text: 'Gesamtkosten angepasst / Kosten herausgenommen', wo: jeObjekt },
  { name: 'abrechnung_ruecklage', text: 'Bezahlt aus der Rücklage', wo: jeObjekt },
  { name: 'ruecklage_auszug', text: 'Erhaltungsrücklage', wo: jeObjekt },
  { name: 'vermoegen_hand', text: 'Werte von Hand im Vermögensbericht', wo: jeObjekt },
];
/** Tabellen, deren einzelne Zeilen die Übersicht ändern darf */
export type ZeilenTabelle = 'buchungen' | 'rechnungen' | 'nk_kosten';

export type Teil =
  | { art: 'eingaben'; tabelle: string; zeilen: Row[] }                                   // alle Zeilen des Jahres auf diesen Stand
  | { art: 'zeile'; tabelle: ZeilenTabelle; id: number; ziel: Row | null; erwartet: Row | null }   // eine Zeile auf ziel (null = weg)
  | { art: 'wieder'; tabelle: ZeilenTabelle; id: number; papierkorb: number }              // Gelöschtes aus dem Papierkorb zurückholen
  | { art: 'loeschen'; tabelle: ZeilenTabelle; id: number };                               // wieder löschen (in den Papierkorb)
export type Schritt = { was: string; zeit: string; teile: Teil[] };
export type Kopf = { id: number; was: string; zeit: string };
export type Uebersicht = { zurueck: number; vor: number; obenZurueck: Kopf | null; obenVor: Kopf | null };

/* ---------- Ablage in der Datenbank ---------- */

// Tabelle abrechnung_verlauf (Migration in schema.ts). liste: 'zurueck' (Rückgängig), 'vor' (Wiederherstellen) oder
// 'stand' (zuletzt gemerkter Stand der Eingaben, eine Zeile je Jahr)

const ganz = (n: number) => Math.trunc(Number(n));
const jetztText = () => new Date().toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

async function ablegen(o: number, j: number, liste: 'zurueck' | 'vor', s: Schritt) {
  await db.execute('INSERT INTO abrechnung_verlauf (objekt_id, jahr, liste, was, zeit, daten) VALUES ($1, $2, $3, $4, $5, $6)',
    [ganz(o), ganz(j), liste, s.was, s.zeit, JSON.stringify(s.teile)]);
}
async function oben(o: number, j: number, liste: 'zurueck' | 'vor'): Promise<(Schritt & { id: number }) | null> {
  const r = (await db.select('SELECT * FROM abrechnung_verlauf WHERE objekt_id = $1 AND jahr = $2 AND liste = $3 ORDER BY id DESC LIMIT 1', [ganz(o), ganz(j), liste]))[0];
  return r ? { id: Number(r.id), was: String(r.was ?? ''), zeit: String(r.zeit ?? ''), teile: JSON.parse(r.daten) } : null;
}

export async function uebersicht(objekt: number, jahr: number): Promise<Uebersicht> {
  const o = ganz(objekt), j = ganz(jahr);
  const n = await db.select(`SELECT liste, COUNT(*) AS n FROM abrechnung_verlauf WHERE objekt_id = $1 AND jahr = $2 AND liste IN ('zurueck', 'vor') GROUP BY liste`, [o, j]);
  const zahl = (l: string) => Number(n.find((x) => x.liste === l)?.n ?? 0);
  const kopf = async (l: 'zurueck' | 'vor') => { const s = await oben(o, j, l); return s ? { id: s.id, was: s.was, zeit: s.zeit } : null; };
  return { zurueck: zahl('zurueck'), vor: zahl('vor'), obenZurueck: await kopf('zurueck'), obenVor: await kopf('vor') };
}

/** Ein neuer Schritt: kommt oben auf „Rückgängig“, „Wiederherstellen“ wird leer (wie in jedem Programm) */
async function neuerSchritt(o: number, j: number, s: Schritt) {
  await ablegen(o, j, 'zurueck', s);
  await db.execute(`DELETE FROM abrechnung_verlauf WHERE objekt_id = $1 AND jahr = $2 AND liste = 'vor'`, [ganz(o), ganz(j)]);
}

/* ---------- Eingaben zur Abrechnung ---------- */

type Stand = Record<string, Row[]>;
const vergleich = (zeilen: Row[]) => zeilen.map((z) => JSON.stringify(Object.keys(z).sort().map((k) => [k, z[k]]))).sort().join('\n');

async function eingabenLesen(o: number, j: number): Promise<Stand> {
  const s: Stand = {};
  for (const t of EINGABEN) s[t.name] = await db.select(`SELECT * FROM ${t.name} WHERE ${t.wo(o, j)}`);
  return s;
}

/** Vor jeder Neuberechnung: geänderte Eingaben seit dem letzten Mal als Schritt merken (der erste Aufruf merkt nur den Stand) */
export async function eingabenMerken(objekt: number, jahr: number) {
  const o = ganz(objekt), j = ganz(jahr);
  const jetzt = await eingabenLesen(o, j);
  const alt = (await db.select(`SELECT id, daten FROM abrechnung_verlauf WHERE objekt_id = $1 AND jahr = $2 AND liste = 'stand'`, [o, j]))[0];
  const daten = JSON.stringify(jetzt);
  if (!alt) { await db.execute(`INSERT INTO abrechnung_verlauf (objekt_id, jahr, liste, zeit, daten) VALUES ($1, $2, 'stand', $3, $4)`, [o, j, jetztText(), daten]); return; }
  const vorher: Stand = JSON.parse(alt.daten);
  const teile: Teil[] = EINGABEN.filter((t) => vergleich(vorher[t.name] ?? []) !== vergleich(jetzt[t.name])).map((t) => ({ art: 'eingaben', tabelle: t.name, zeilen: vorher[t.name] ?? [] }));
  if (!teile.length) return;
  await neuerSchritt(o, j, { was: tabellenText(teile.map((t) => t.tabelle)), zeit: jetztText(), teile });
  await db.execute('UPDATE abrechnung_verlauf SET daten = $1, zeit = $2 WHERE id = $3', [daten, jetztText(), alt.id]);
}

export const tabellenText = (namen: string[]) => [...new Set(namen)].map((n) => EINGABEN.find((t) => t.name === n)?.text ?? n).join(', ');

/* ---------- Einzelne Buchungen, Rechnungen, NK-Kosten aus der Übersicht ---------- */

const zeileLesen = async (t: ZeilenTabelle, id: number): Promise<Row | null> => (await db.select(`SELECT * FROM ${t} WHERE id = $1`, [ganz(id)]))[0] ?? null;
const papierkorbOben = async () => Number((await db.select('SELECT MAX(id) AS m FROM papierkorb'))[0]?.m ?? 0);

/** Eine Zeile ändern (aktion macht das UPDATE) und als Schritt merken */
export async function aenderungMerken(objekt: number, jahr: number, was: string, tabelle: ZeilenTabelle, id: number, aktion: () => Promise<unknown>) {
  const vorher = await zeileLesen(tabelle, id);
  await aktion();
  const nachher = await zeileLesen(tabelle, id);
  if (vergleich(vorher ? [vorher] : []) === vergleich(nachher ? [nachher] : [])) return;
  await neuerSchritt(objekt, jahr, { was, zeit: jetztText(), teile: [{ art: 'zeile', tabelle, id: ganz(id), ziel: vorher, erwartet: nachher }] });
}

/** Eine neue Zeile anlegen (aktion gibt die neue id zurück) und als Schritt merken */
export async function neuMerken(objekt: number, jahr: number, was: string, tabelle: ZeilenTabelle, aktion: () => Promise<number | undefined>) {
  const id = await aktion();
  if (!id) return;
  const nachher = await zeileLesen(tabelle, id);
  if (nachher) await neuerSchritt(objekt, jahr, { was, zeit: jetztText(), teile: [{ art: 'zeile', tabelle, id: ganz(id), ziel: null, erwartet: nachher }] });
}

/** Löschen in den Papierkorb (aktion) und als Schritt merken; Rückgängig holt es aus dem Papierkorb zurück */
export async function loeschenMerken(objekt: number, jahr: number, was: string, tabelle: ZeilenTabelle, id: number, aktion: () => Promise<unknown>) {
  const vor = await papierkorbOben();
  await aktion();
  const pk = await papierkorbOben();
  if (pk > vor) await neuerSchritt(objekt, jahr, { was, zeit: jetztText(), teile: [{ art: 'wieder', tabelle, id: ganz(id), papierkorb: pk }] });
}

/** Löschen wie in der Übersicht: Buchung samt Rechnung, Rechnung oder NK-Kosten in den Papierkorb */
export async function zeileLoeschen(tabelle: ZeilenTabelle, id: number) {
  if (tabelle === 'buchungen') await buchungLoeschen(id, { mitRechnung: true });
  else await inPapierkorb(tabelle, id);
}

/* ---------- Ausführen ---------- */

const wert = (v: unknown) => (v === null || v === undefined ? 'NULL'
  : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : 'NULL')
  : typeof v === 'boolean' ? (v ? '1' : '0')
  : `'${String(v).replace(/'/g, "''")}'`);
const spalte = (k: string) => `"${k.replace(/"/g, '""')}"`;
const NAME: Record<ZeilenTabelle, string> = { buchungen: 'Die Buchung', rechnungen: 'Die Rechnung', nk_kosten: 'Der Betrag nur für die NK-Abrechnung' };

/** Einen Teil ausführen und den Gegenteil zurückgeben */
async function teilAusfuehren(o: number, j: number, t: Teil): Promise<Teil> {
  if (t.art === 'eingaben') {
    const def = EINGABEN.find((x) => x.name === t.tabelle);
    if (!def) throw new Error(`Unbekannte Eingabe ${t.tabelle}`);
    const jetzt = await db.select(`SELECT * FROM ${def.name} WHERE ${def.wo(o, j)}`);
    const sql = ['BEGIN;', `DELETE FROM ${def.name} WHERE ${def.wo(o, j)};`,
      ...t.zeilen.map((z) => { const k = Object.keys(z); return `INSERT OR REPLACE INTO ${def.name} (${k.map(spalte).join(', ')}) VALUES (${k.map((x) => wert(z[x])).join(', ')});`; }), 'COMMIT;'];
    try { await db.execute(sql.join('\n')); } catch (e) { await db.execute('ROLLBACK').catch(() => {}); throw e; }
    return { art: 'eingaben', tabelle: t.tabelle, zeilen: jetzt };
  }
  if (t.art === 'zeile') {
    const jetzt = await zeileLesen(t.tabelle, t.id);
    if (vergleich(jetzt ? [jetzt] : []) !== vergleich(t.erwartet ? [t.erwartet] : []))
      throw new Error(`${NAME[t.tabelle]} wurde inzwischen an anderer Stelle geändert. Dieser Schritt lässt sich nicht mehr zurücknehmen.`);
    if (!t.ziel) await db.execute(`DELETE FROM ${t.tabelle} WHERE id = $1`, [t.id]);
    else if (jetzt) {
      const k = Object.keys(t.ziel).filter((x) => x !== 'id' && String(t.ziel![x] ?? '') !== String(jetzt[x] ?? ''));
      if (k.length) await db.execute(`UPDATE ${t.tabelle} SET ${k.map((x, i) => `${spalte(x)} = $${i + 1}`).join(', ')} WHERE id = $${k.length + 1}`, [...k.map((x) => t.ziel![x]), t.id]);
    } else {
      const k = Object.keys(t.ziel);
      await db.execute(`INSERT INTO ${t.tabelle} (${k.map(spalte).join(', ')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(', ')})`, k.map((x) => t.ziel![x]));
    }
    return { art: 'zeile', tabelle: t.tabelle, id: t.id, ziel: t.erwartet, erwartet: await zeileLesen(t.tabelle, t.id) };
  }
  if (t.art === 'wieder') {
    if (!(await db.select('SELECT 1 FROM papierkorb WHERE id = $1', [t.papierkorb])).length)
      throw new Error(`${NAME[t.tabelle]} ist nicht mehr im Papierkorb (nach 30 Tagen endgültig gelöscht oder schon zurückgeholt).`);
    await ausPapierkorb(t.papierkorb);
    return { art: 'loeschen', tabelle: t.tabelle, id: t.id };
  }
  const vor = await papierkorbOben();
  await zeileLoeschen(t.tabelle, t.id);
  const pk = await papierkorbOben();
  if (pk <= vor) throw new Error(`${NAME[t.tabelle]} war schon gelöscht.`);
  return { art: 'wieder', tabelle: t.tabelle, id: t.id, papierkorb: pk };
}

/** Obersten Schritt von „Rückgängig“ (bzw. „Wiederherstellen“) ausführen; der Gegenschritt kommt auf die andere Liste */
export async function schrittAusfuehren(objekt: number, jahr: number, richtung: 'zurueck' | 'vor'): Promise<string | null> {
  const o = ganz(objekt), j = ganz(jahr);
  await eingabenMerken(o, j);   // Änderungen, die noch nicht gemerkt sind (z. B. auf einer anderen Seite), werden zuerst ein eigener Schritt
  const s = await oben(o, j, richtung);
  if (!s) return null;
  const gegen: Teil[] = [];
  for (const t of [...s.teile].reverse()) gegen.unshift(await teilAusfuehren(o, j, t));
  await db.execute('DELETE FROM abrechnung_verlauf WHERE id = $1', [s.id]);
  await ablegen(o, j, richtung === 'zurueck' ? 'vor' : 'zurueck', { was: s.was, zeit: s.zeit, teile: gegen });
  // Der gemerkte Stand der Eingaben ist jetzt der zurückgeschriebene, damit die Neuberechnung keinen neuen Schritt daraus macht
  await db.execute(`UPDATE abrechnung_verlauf SET daten = $1 WHERE objekt_id = $2 AND jahr = $3 AND liste = 'stand'`, [JSON.stringify(await eingabenLesen(o, j)), o, j]);
  return richtung === 'zurueck' ? `Rückgängig gemacht: ${s.was}.` : `Wiederhergestellt: ${s.was}.`;
}

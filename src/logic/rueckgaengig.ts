// Rückgängig in der Abrechnung (Serkans Wunsch vom 16.12.2026): Änderungen an den Eingaben zur Abrechnung eines Jahres
// Schritt für Schritt zurücknehmen. Vor jeder Neuberechnung wird der Stand der Eingaben gelesen; hat er sich seit dem letzten Mal
// geändert, kommt der alte Stand als ein Schritt auf den Stapel. „Rückgängig“ schreibt den letzten Stand zurück.
// Buchungen, Rechnungen und Bankumsätze gehören nicht dazu: die bleiben, wie sie sind.
import { db, type Row } from '../db';

type Tabelle = { name: string; text: string; wo: (o: number, j: number) => string };
const jeEinheit = (o: number, j: number) => `jahr = ${j} AND einheit_id IN (SELECT id FROM einheiten WHERE objekt_id = ${o})`;
const jeObjekt = (o: number, j: number) => `objekt_id = ${o} AND jahr = ${j}`;

/** Eingaben zur Abrechnung je Liegenschaft und Jahr (wie in abschluss.ts „Abrechnung in Bearbeitung“) */
export const EINGABEN: Tabelle[] = [
  { name: 'objekt_schluessel_jahr', text: 'Verteilerschlüssel', wo: jeObjekt },
  { name: 'verbrauch', text: 'Verbrauch / manuelle Verteilung', wo: jeEinheit },
  { name: 'heizkosten_ergebnisse', text: 'Heizkosten vom Messdienst', wo: jeEinheit },
  { name: 'zaehlerstaende', text: 'Zählerstände', wo: jeEinheit },
  { name: 'abrechnung_betraege', text: 'Gesamtkosten angepasst / Kosten herausgenommen', wo: jeObjekt },
  { name: 'abrechnung_ruecklage', text: 'Bezahlt aus der Rücklage', wo: jeObjekt },
  { name: 'ruecklage_auszug', text: 'Erhaltungsrücklage', wo: jeObjekt },
  { name: 'vermoegen_hand', text: 'Werte von Hand im Vermögensbericht', wo: jeObjekt },
  { name: 'nk_kosten', text: 'Kosten nur für die Nebenkostenabrechnung', wo: jeObjekt },
];

/** Stand der Eingaben: je Tabelle die Zeilen und ein Vergleichstext (Zeilen sortiert, damit die Reihenfolge nicht zählt) */
export type Stand = Record<string, { zeilen: Row[]; text: string }>;

export async function standLesen(objekt: number, jahr: number): Promise<Stand> {
  const o = Math.trunc(Number(objekt)), j = Math.trunc(Number(jahr));
  const s: Stand = {};
  for (const t of EINGABEN) {
    const zeilen = await db.select(`SELECT * FROM ${t.name} WHERE ${t.wo(o, j)}`);
    s[t.name] = { zeilen, text: zeilen.map((z) => JSON.stringify(z)).sort().join('\n') };
  }
  return s;
}

/** Welche Eingaben sich zwischen zwei Ständen unterscheiden (Tabellennamen) */
export function unterschied(a: Stand, b: Stand): string[] {
  return EINGABEN.filter((t) => (a[t.name]?.text ?? '') !== (b[t.name]?.text ?? '')).map((t) => t.name);
}

export const tabellenText = (namen: string[]) => namen.map((n) => EINGABEN.find((t) => t.name === n)?.text ?? n).join(', ');

const wert = (v: unknown) => (v === null || v === undefined ? 'NULL'
  : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : 'NULL')
  : typeof v === 'boolean' ? (v ? '1' : '0')
  : `'${String(v).replace(/'/g, "''")}'`);
const spalte = (k: string) => `"${k.replace(/"/g, '""')}"`;

/** Einen früheren Stand zurückschreiben. Nur die Eingaben, die sich gegenüber jetzt unterscheiden, in einem Schritt (alles oder nichts). */
export async function standZurueckschreiben(objekt: number, jahr: number, ziel: Stand): Promise<string[]> {
  const o = Math.trunc(Number(objekt)), j = Math.trunc(Number(jahr));
  const jetzt = await standLesen(o, j);
  const namen = unterschied(jetzt, ziel);
  if (!namen.length) return [];
  const teile: string[] = ['BEGIN;'];
  for (const n of namen) {
    const t = EINGABEN.find((x) => x.name === n)!;
    teile.push(`DELETE FROM ${n} WHERE ${t.wo(o, j)};`);
    for (const z of ziel[n].zeilen) {
      const k = Object.keys(z);
      teile.push(`INSERT OR REPLACE INTO ${n} (${k.map(spalte).join(', ')}) VALUES (${k.map((x) => wert(z[x])).join(', ')});`);
    }
  }
  teile.push('COMMIT;');
  try { await db.execute(teile.join('\n')); }
  catch (e) { await db.execute('ROLLBACK').catch(() => {}); throw e; }
  return namen;
}

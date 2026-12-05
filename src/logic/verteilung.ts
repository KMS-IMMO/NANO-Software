// Verteilungsrechnung für Nebenkosten- und WEG-Jahresabrechnung.
// Kosten je Buchungskonto werden nach Umlageschlüssel auf Einheiten und innerhalb
// der Einheit zeitanteilig auf die Nutzer (Mieter, Eigentümer, Leerstand) verteilt.
import { db, type Row } from '../db';
import { BJ } from './buchung';

export type Schluessel = 'Fläche' | 'Personen' | 'Einheiten' | 'MEA' | 'Summe' | 'Verbrauch' | 'Direkt' | 'Messdienst';

export const tageImJahr = (jahr: number) => ((jahr % 4 === 0 && jahr % 100 !== 0) || jahr % 400 === 0 ? 366 : 365);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const tag = (s: string) => new Date(s + 'T00:00:00Z').getTime() / 86400000;

/** Überschneidung eines Zeitraums mit dem Jahr in Tagen (inklusive) */
export function tageIn(von: string | null, bis: string | null, jahr: number): { von: string; bis: string; tage: number } | null {
  const a = Math.max(tag(von ?? `${jahr}-01-01`), tag(`${jahr}-01-01`));
  const b = Math.min(tag(bis ?? `${jahr}-12-31`), tag(`${jahr}-12-31`));
  if (b < a) return null;
  return { von: iso(new Date(a * 86400000)), bis: iso(new Date(b * 86400000)), tage: b - a + 1 };
}

export interface Nutzer {
  key: string;            // eindeutig, z. B. "v12" (Vertrag) oder "e3-p7" (Eigentum) oder "leer-5"
  art: 'Mieter' | 'Eigentümer' | 'Leerstand';
  einheit_id: number;
  person_id: number | null;
  vertrag_id?: number | null;
  name: string;
  von: string; bis: string; tage: number;
  personen: number;       // Personenzahl (für Schlüssel Personen)
  anteil: number;         // Eigentumsanteil in % (WEG mit mehreren Eigentümern)
}

export interface Position {
  konto_id: number; nummer: string; name: string; gruppe: string;
  umlagefaehig: boolean; hdl: boolean; hwl: boolean; hbg?: boolean;   // § 35a Abs. 2 / Abs. 3 / Abs. 1 (Minijob)
  euer?: boolean;         // Konto zählt in der Einnahmen-Überschuss-Rechnung (Schalter EÜR im Kontenrahmen)
  betrag: number;         // Kosten gesamt im Jahr (positiv = Kosten)
  betrag35a?: number;     // davon begünstigt nach § 35a (nur bei Konten mit HDL/HWL); ohne Angabe gilt der ganze Betrag
  schluessel: Schluessel;
  direkt?: Record<number, number>; // Kosten, die direkt einer Einheit zugeordnet sind
  gebucht?: number;       // nur bei angepasstem Betrag: Summe laut Buchhaltung
  grund?: string | null;  // nur bei angepasstem Betrag: Begründung
  nurNk?: number;         // darin enthaltene Kosten nur für die Nebenkostenabrechnung (keine Buchung, z. B. Grundsteuer je Einheit)
}

export interface Zeile { pos: Position; gesamtBasis: number; nutzerBasis: number; betrag: number; direkt?: number; direktEinheit?: number; direktGesamt?: number }

/** Eine Zeile der Abrechnung für den Ausdruck: Gesamt × Schlüssel ergibt den Anteil, deshalb werden direkt zugeordnete Kosten
 *  in eine eigene Zeile genommen („gemeinschaftlich“ nach Schlüssel und „direkt Ihrer Einheit“).
 *  anderen: Betrag, der direkt anderen Einheiten zugeordnet ist (für den Hinweis unter der Tabelle). */
export interface Teil { name: string; gesamt: number; direkt: boolean; betrag: number; zeile: Zeile }
const r2 = (x: number) => Math.round(x * 100) / 100;
export function zeileTeile(z: Zeile): { teile: Teil[]; anderen: number } {
  const dg = z.direktGesamt ?? 0;
  if (Math.abs(dg) < 0.005) return { teile: [{ name: z.pos.name, gesamt: z.pos.betrag, direkt: false, betrag: z.betrag, zeile: z }], anderen: 0 };
  const d = z.direkt ?? 0, de = z.direktEinheit ?? 0;
  const teile: Teil[] = [];
  const rest = r2(z.pos.betrag - dg), restAnteil = r2(z.betrag - d);
  if (Math.abs(rest) >= 0.005 || Math.abs(restAnteil) >= 0.005) teile.push({ name: `${z.pos.name}, gemeinschaftlich`, gesamt: rest, direkt: false, betrag: restAnteil, zeile: z });
  if (Math.abs(d) >= 0.005 || Math.abs(de) >= 0.005) teile.push({ name: `${z.pos.name}, direkt Ihrer Einheit`, gesamt: de, direkt: true, betrag: r2(d), zeile: z });
  return { teile, anderen: r2(dg - de) };
}

/** Hinweis unter der Tabelle: direkt anderen Einheiten zugeordnete Beträge je Kostenart */
export function direktHinweis(zeilen: Zeile[], geld: (x: number) => string): string {
  const l = zeilen.map((z) => ({ n: z.pos.name, a: zeileTeile(z).anderen })).filter((x) => Math.abs(x.a) >= 0.005);
  if (!l.length) return '';
  return `Direkt anderen Einheiten zugeordnet und deshalb nicht in den gemeinschaftlichen Kosten: ${l.map((x) => `${x.n} ${geld(x.a)}`).join(', ')}.`;
}

export interface Ergebnis {
  nutzer: Nutzer;
  einheit: Row;
  // direkt: darin enthaltener, der Einheit direkt zugeordneter Betrag (Anteil des Nutzers);
  // direktEinheit: der Einheit direkt zugeordneter Betrag gesamt; direktGesamt: allen Einheiten direkt zugeordnet zusammen
  zeilen: Zeile[];
  summe: number;
  hdl: number; hwl: number; hbg: number;
}

/**
 * Verteilt die Positionen auf die Nutzer.
 * - Fläche, MEA, Einheiten: Anteil der Einheit am Objekt × Tage des Nutzers / Tage im Jahr
 * - Personen: Personenzahl × Tage (Personentage), Leerstand zählt mit 0 Personen und zahlt dafür nichts
 * - Verbrauch / Messdienst: Wert je Einheit, zeitanteilig auf die Nutzer der Einheit
 * - Summe: fest eingetragener Betrag je Einheit (z. B. 1.000 € = W1 800 €, W2 100 €, W3 100 €), zeitanteilig auf deren Nutzer
 * - Direkt: in der Rechnung direkt einer Einheit zugeordnete Beträge, zeitanteilig auf deren Nutzer
 * Bei allen anderen Schlüsseln außer Summe und Messdienst gehen direkt zugeordnete Beträge vorab an die Einheit,
 * nur der nicht zugeordnete Rest wird nach dem Schlüssel verteilt.
 */
export function verteilen(jahr: number, einheiten: Row[], nutzer: Nutzer[], positionen: Position[],
  werte: { verbrauch: Record<string, number>; messdienst: Record<number, number> }): Ergebnis[] {
  const T = tageImJahr(jahr);
  const res = new Map<string, Ergebnis>();
  for (const n of nutzer) res.set(n.key, { nutzer: n, einheit: einheiten.find((e) => e.id === n.einheit_id)!, zeilen: [], summe: 0, hdl: 0, hwl: 0, hbg: 0 });

  const basisEinheit = (e: Row, s: Schluessel, p: Position): number => {
    switch (s) {
      case 'Fläche': return Number(e.flaeche) || 0;
      case 'MEA': return Number(e.mea) || 0;
      case 'Einheiten': return 1;
      case 'Verbrauch': return werte.verbrauch[`${e.id}-${p.konto_id}`] ?? 0;
      case 'Messdienst': return werte.messdienst[e.id] ?? 0;
      case 'Summe': return werte.verbrauch[`${e.id}-${p.konto_id}`] ?? 0;
      case 'Direkt': return p.direkt?.[e.id] ?? 0;
      default: return 0;
    }
  };

  // In Einnahmen & Ausgaben (Buchung oder Rechnung) direkt einer Einheit zugeordnete Kosten gehören dieser Einheit.
  // Sie gehen vorab an die Nutzer der Einheit (zeitanteilig); nur der Rest wird nach dem Schlüssel verteilt.
  // Ausnahmen: „Manuell“ (Summe) legt den ganzen Betrag je Einheit selbst fest, „Messdienst“ kommt komplett aus der
  // Heizkostenabrechnung, und „Direkt“ verteilt ohnehin alles nach den Zuordnungen.
  const ids = new Set(einheiten.map((e) => e.id));
  const direktTeile = (p: Position): Record<number, number> => {
    if (p.schluessel === 'Summe' || p.schluessel === 'Messdienst' || p.schluessel === 'Direkt' || !p.direkt) return {};
    return Object.fromEntries(Object.entries(p.direkt).map(([k, v]) => [Number(k), Number(v)]).filter(([k, v]) => ids.has(k) && Math.abs(v) >= 0.005));
  };

  for (const p of positionen) {
    if (Math.abs(p.betrag) < 0.005) continue;
    const dt = direktTeile(p);
    const dSumme = Object.values(dt).reduce((a, v) => a + v, 0);
    const rest = p.betrag - dSumme;
    // Anteil am direkt zugeordneten Betrag je Nutzer
    const direktVon = (n: Nutzer) => (dt[n.einheit_id] ?? 0) * (n.tage / T) * (n.anteil / 100);
    if (p.schluessel === 'Personen') {
      // Personentage; bei mehreren Eigentümern einer Einheit zählen deren Personen nur einmal (Anteil am Eigentum)
      const gesamt = nutzer.reduce((a, n) => a + n.personen * n.tage * (n.anteil / 100), 0);
      centGenau(nutzer.map((n) => { const nb = n.personen * n.tage * (n.anteil / 100), d = direktVon(n); return { r: res.get(n.key)!, gb: gesamt, nb, d, betrag: (gesamt ? (rest * nb) / gesamt : 0) + d }; }))
        .forEach((z) => add(z.r, p, z.gb, z.nb, z.betrag, z.d, dt, dSumme));
      continue;
    }
    const gesamt = einheiten.reduce((a, e) => a + basisEinheit(e, p.schluessel, p), 0);
    // Bei Summe ist die Basis der eingetragene Betrag je Einheit und wird genau so übernommen;
    // bei Direkt werden die direkt zugeordneten Rechnungsbeträge auf die Kontosumme bezogen
    const faktor = p.schluessel === 'Direkt' && gesamt ? p.betrag / gesamt : 1;
    centGenau(nutzer.map((n) => {
      const e = einheiten.find((x) => x.id === n.einheit_id)!;
      const eb = basisEinheit(e, p.schluessel, p);
      const nb = eb * (n.tage / T) * (n.anteil / 100);
      const d = direktVon(n);
      const betrag = (p.schluessel === 'Direkt' || p.schluessel === 'Summe') ? eb * faktor * (n.tage / T) * (n.anteil / 100) : (gesamt ? (rest * nb) / gesamt : 0) + d;
      return { r: res.get(n.key)!, gb: gesamt, nb, d, betrag };
    })).forEach((z) => add(z.r, p, z.gb, z.nb, z.betrag, z.d, dt, dSumme));
  }
  return [...res.values()];

  /** Auf Cent runden, ohne dass die Summe abweicht: fehlende bzw. überzählige Cent bekommen die Anteile mit dem größten Rundungsrest */
  function centGenau<Z extends { betrag: number }>(l: Z[]): Z[] {
    const ziel = Math.round(l.reduce((a, z) => a + z.betrag, 0) * 100);
    const out = l.map((z) => ({ ...z, betrag: Math.round(z.betrag * 100) }));
    let diff = ziel - out.reduce((a, z) => a + z.betrag, 0);
    const rang = l.map((z, i) => ({ i, rest: z.betrag * 100 - out[i].betrag })).filter((x) => l[x.i].betrag !== 0)
      .sort((a, b) => (diff > 0 ? b.rest - a.rest : a.rest - b.rest));
    for (const x of rang) { if (!diff) break; const d = diff > 0 ? 1 : -1; out[x.i].betrag += d; diff -= d; }
    return out.map((z) => ({ ...z, betrag: z.betrag / 100 }));
  }

  function add(r: Ergebnis, p: Position, gb: number, nb: number, betrag: number, d = 0, dt: Record<number, number> = {}, dSumme = 0) {
    const b = Math.round(betrag * 100) / 100;
    const de = dt[r.nutzer.einheit_id] ?? 0;
    r.zeilen.push({ pos: p, gesamtBasis: gb, nutzerBasis: nb, betrag: b, ...(Math.abs(d) >= 0.005 ? { direkt: Math.round(d * 100) / 100 } : {}),
      ...(Math.abs(dSumme) >= 0.005 ? { direktGesamt: Math.round(dSumme * 100) / 100, direktEinheit: Math.round(de * 100) / 100 } : {}) });
    r.summe = Math.round((r.summe + b) * 100) / 100;
    // § 35a: nur der begünstigte Teil (Arbeitskosten) der Position, anteilig wie die Kosten verteilt
    const f = p.betrag ? (p.betrag35a ?? p.betrag) / p.betrag : 0;
    if (p.hdl) r.hdl = Math.round((r.hdl + b * f) * 100) / 100;
    if (p.hwl) r.hwl = Math.round((r.hwl + b * f) * 100) / 100;
    if (p.hbg) r.hbg = Math.round((r.hbg + b * f) * 100) / 100;
  }
}

/** Nutzer der Einheiten eines Objekts im Jahr: Mietverträge, Leerstand (Mietverwaltung) bzw. Eigentümer (WEG) */
export async function nutzerErmitteln(objektId: number, jahr: number, modus: 'Mieter' | 'Eigentümer'): Promise<{ einheiten: Row[]; nutzer: Nutzer[] }> {
  const einheiten = await db.select('SELECT * FROM einheiten WHERE objekt_id = $1 ORDER BY lfd_nr, nummer', [objektId]);
  const nutzer: Nutzer[] = [];
  const name = (p: Row) => [p.firma, [p.nachname, p.vorname].filter(Boolean).join(', ')].filter(Boolean).join(', ');
  const T = tageImJahr(jahr);
  for (const e of einheiten) {
    if (modus === 'Mieter') {
      const vs = await db.select(`SELECT v.*, p.vorname, p.nachname, p.firma FROM mietvertraege v JOIN personen p ON p.id = v.mieter_id
        WHERE v.einheit_id = $1 ORDER BY v.beginn`, [e.id]);
      let belegt = 0;
      for (const v of vs) {
        const z = tageIn(v.beginn, v.ende, jahr);
        if (!z) continue;
        belegt += z.tage;
        nutzer.push({ key: `v${v.id}`, art: 'Mieter', einheit_id: e.id, person_id: v.mieter_id, vertrag_id: v.id, name: name(v),
          ...z, personen: Number(v.personenzahl) || 0, anteil: 100 });
      }
      if (belegt < T) {
        // Leerstand trägt der Eigentümer
        nutzer.push({ key: `leer${e.id}`, art: 'Leerstand', einheit_id: e.id, person_id: null, name: 'Leerstand (Eigentümer)',
          von: `${jahr}-01-01`, bis: `${jahr}-12-31`, tage: T - belegt, personen: 0, anteil: 100 });
      }
    } else {
      const es = await db.select(`SELECT ei.*, p.vorname, p.nachname, p.firma FROM eigentum ei JOIN personen p ON p.id = ei.person_id
        WHERE ei.einheit_id = $1 ORDER BY ei.von`, [e.id]);
      for (const x of es) {
        const z = tageIn(x.von, x.bis, jahr);
        if (!z) continue;
        nutzer.push({ key: `e${x.id}`, art: 'Eigentümer', einheit_id: e.id, person_id: x.person_id, name: name(x), ...z, personen: e.personenzahl != null ? Number(e.personenzahl) : 1,
          anteil: Number(x.anteil) || 100 });
      }
    }
  }
  return { einheiten, nutzer };
}

/** Buchungskonten, für die in der Liegenschaft ein eigener Schlüssel gilt (für das Jahr oder als Standard) */
export async function eigeneSchluessel(objektId: number, jahr: number): Promise<Set<number>> {
  const r = await db.select(`SELECT buchungskonto_id FROM objekt_schluessel WHERE objekt_id = $1
    UNION SELECT buchungskonto_id FROM objekt_schluessel_jahr WHERE objekt_id = $1 AND jahr = $2`, [objektId, jahr]);
  return new Set(r.map((x) => Number(x.buchungskonto_id)));
}

/**
 * Kosten je Buchungskonto im Jahr (Abflussprinzip):
 * gebuchte Bankausgänge plus erfasste Rechnungen, die (noch) keiner Bankbuchung zugeordnet sind.
 * Direkt einer Einheit zugeordnete Kosten werden zusätzlich je Einheit gemerkt.
 */
/** Kosten und Erträge je Konto im Jahr. Für Hausgeld- und Eigentümerabrechnung (nurUmlagefaehig = false) zählen nur Konten mit EÜR-Häkchen.
 *  `nurBezahlt` (WEG-Hausgeldabrechnung, Abflussprinzip): Rechnungen zählen erst, wenn sie im Jahr bezahlt sind; offene Rechnungen bleiben draußen. */
export async function kostenErmitteln(objektId: number, jahr: number, nurUmlagefaehig: boolean, opt: { nurBezahlt?: boolean } = {}): Promise<Position[]> {
  const von = `${jahr}-01-01`, bis = `${jahr}-12-31`;
  const konten = await db.select(`SELECT k.*, COALESCE(sj.schluessel, s.schluessel) AS objekt_schluessel FROM buchungskonten k
    LEFT JOIN objekt_schluessel s ON s.buchungskonto_id = k.id AND s.objekt_id = $1
    LEFT JOIN objekt_schluessel_jahr sj ON sj.buchungskonto_id = k.id AND sj.objekt_id = $1 AND sj.jahr = $2
    WHERE k.art IN ('Aufwand', 'Ertrag') ${nurUmlagefaehig ? 'AND k.umlagefaehig = 1' : 'AND COALESCE(k.euer, 1) = 1'} ORDER BY k.nummer`, [objektId, jahr]);
  // § 35a: eingetragener Anteil an der Buchung, sonst Arbeitskosten der zugehörigen Rechnung, sonst der ganze Betrag
  const buch = await db.select(`SELECT b.buchungskonto_id, b.einheit_id, -SUM(b.betrag) AS kosten,
      SUM(COALESCE(b.anteil_35a, CASE WHEN r.anteil_lohn IS NOT NULL AND r.betrag <> 0 THEN r.anteil_lohn * (-b.betrag) / r.betrag END, -b.betrag)) AS k35a
    FROM buchungen b LEFT JOIN rechnungen r ON r.id = b.rechnung_id
    WHERE b.objekt_id = $1 AND ${BJ('b')} = CAST(substr($2, 1, 4) AS INTEGER) AND b.buchungskonto_id IS NOT NULL GROUP BY b.buchungskonto_id, b.einheit_id`, [objektId, von]);
  const rech = await db.select(`SELECT buchungskonto_id, einheit_id, SUM(betrag) AS kosten, SUM(COALESCE(anteil_lohn, betrag)) AS k35a FROM rechnungen r
    WHERE objekt_id = $1 AND ${opt.nurBezahlt ? 'bezahlt_am' : 'COALESCE(bezahlt_am, datum)'} BETWEEN $2 AND $3
      AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.rechnung_id = r.id) GROUP BY buchungskonto_id, einheit_id`, [objektId, von, bis]);
  // Für die Abrechnung angepasste Gesamtkosten (Buchhaltung bleibt unverändert)
  const anp = await db.select('SELECT buchungskonto_id, betrag, grund, ausgeschlossen FROM abrechnung_betraege WHERE objekt_id = $1 AND jahr = $2', [objektId, jahr]);
  const out: Position[] = [];
  for (const k of konten) {
    const zeilen = [...buch, ...rech].filter((x) => x.buchungskonto_id === k.id);
    const gebucht = Math.round(zeilen.reduce((a, x) => a + Number(x.kosten), 0) * 100) / 100;
    const a = anp.find((x) => x.buchungskonto_id === k.id);
    if (Math.abs(gebucht) < 0.005 && !a) continue;
    if (a && Number(a.ausgeschlossen)) continue;   // aus der Abrechnung genommen
    const betrag = a ? Math.round(Number(a.betrag) * 100) / 100 : gebucht;
    // Angepasster Betrag: direkt zugeordnete Kosten und § 35a-Anteil im gleichen Verhältnis
    const f = a ? (Math.abs(gebucht) >= 0.005 ? betrag / gebucht : 0) : 1;
    const direkt: Record<number, number> = {};
    for (const z of zeilen) if (z.einheit_id) direkt[z.einheit_id] = (direkt[z.einheit_id] ?? 0) + Number(z.kosten) * f;
    const k35 = zeilen.reduce((s, x) => s + Number(x.k35a ?? x.kosten), 0) * f;
    const betrag35a = Math.round((a && Math.abs(gebucht) < 0.005 ? betrag : k35) * 100) / 100;
    out.push({ konto_id: k.id, nummer: k.nummer, name: k.name, gruppe: k.gruppe ?? '', umlagefaehig: !!k.umlagefaehig, hdl: !!k.hdl, hwl: !!k.hwl, hbg: !!k.hbg, euer: Number(k.euer ?? 1) === 1,
      betrag, betrag35a, schluessel: (k.objekt_schluessel ?? k.schluessel ?? 'Fläche') as Schluessel, direkt, ...(a ? { gebucht, grund: a.grund } : {}) });
  }
  return out;
}

/** Bezahlte Vorauszahlungen (Ist) je Nutzer und Art im Jahr */
export async function vorauszahlungen(jahr: number, arten: string[]): Promise<Row[]> {
  return db.select(`SELECT s.vertrag_id, s.einheit_id, s.person_id, s.art, SUM(b.betrag) AS gezahlt, SUM(DISTINCT s.id) AS x
    FROM sollstellungen s JOIN buchungen b ON b.sollstellung_id = s.id
    WHERE substr(s.monat, 1, 4) = $1 AND s.art IN (${arten.map((a) => `'${a}'`).join(',')})
    GROUP BY s.vertrag_id, s.einheit_id, s.person_id, s.art`, [String(jahr)]);
}

/** Positionen, deren Betrag nicht vollständig bei den Nutzern ankommt (z. B. Schlüssel Verbrauch oder Messdienst ohne Werte) */
export function nichtVerteilteKosten(pos: Position[], erg: Ergebnis[]): { name: string; rest: number }[] {
  return pos.map((p) => {
    const verteilt = erg.reduce((a, r) => a + r.zeilen.filter((z) => z.pos.konto_id === p.konto_id).reduce((b, z) => b + z.betrag, 0), 0);
    return { name: `${p.nummer} ${p.name}`, rest: Math.round((p.betrag - verteilt) * 100) / 100 };
  }).filter((x) => Math.abs(x.rest) >= 0.01);
}

/** Schlüssel, bei denen die Einheit an der Buchung nicht zählt (ganzer Betrag nach Werten je Einheit) */
const OHNE_DIREKT: Schluessel[] = ['Summe', 'Messdienst', 'Direkt'];

/**
 * Verteilung einzelner Belege (Buchungen bzw. Rechnungen) eines Kontos auf die Einheiten, passend zur Abrechnung:
 * Einer Einheit zugeordnete Belege gehen ganz an diese Einheit, Belege für alle Einheiten anteilig nach dem Schlüssel,
 * also im Verhältnis, in dem der nicht direkt zugeordnete Rest in der Abrechnung verteilt wurde.
 * `jeEinheit` ist das Ergebnis der Abrechnung für das Konto (Summe je Einheit über alle Nutzer).
 * Bei angepasstem Gesamtbetrag werden die Belege im gleichen Verhältnis umgerechnet.
 */
export function belegAnteile(p: Position, belege: { betrag: number; einheit_id?: number | null }[], jeEinheit: Record<number, number>): Record<number, number>[] {
  const gebucht = p.gebucht ?? belege.reduce((a, b) => a + Number(b.betrag), 0);
  const f = p.gebucht !== undefined ? (Math.abs(gebucht) >= 0.005 ? p.betrag / gebucht : 0) : 1;
  const mitDirekt = !OHNE_DIREKT.includes(p.schluessel);
  const direkt: Record<number, number> = {};
  if (mitDirekt) for (const b of belege) if (b.einheit_id && jeEinheit[b.einheit_id] !== undefined) direkt[b.einheit_id] = (direkt[b.einheit_id] ?? 0) + Number(b.betrag) * f;
  // Rest je Einheit = Abrechnungsanteil ohne die direkt zugeordneten Belege
  const rest: Record<number, number> = {};
  for (const [k, v] of Object.entries(jeEinheit)) rest[Number(k)] = v - (direkt[Number(k)] ?? 0);
  const restSumme = Object.values(rest).reduce((a, v) => a + v, 0);
  const istDirekt = (b: { einheit_id?: number | null }) => mitDirekt && !!b.einheit_id && jeEinheit[b.einheit_id] !== undefined;
  const alleSumme = belege.filter((b) => !istDirekt(b)).reduce((a, b) => a + Number(b.betrag) * f, 0);
  const basis = Math.abs(alleSumme) >= 0.005 ? alleSumme : restSumme;
  // Ungerundeter Anteil je Beleg und Einheit: Belegbetrag / alle „für alle“-Belege × Rest der Einheit
  const ids = Object.keys(rest).map(Number);
  const alle = belege.map((b, i) => ({ b, i })).filter((x) => !istDirekt(x.b));
  const roh = alle.map(({ b }) => ids.map((k) => (Math.abs(basis) >= 0.005 ? Number(b.betrag) * f * rest[k] / basis : 0)));
  // Cent-genau: jeder Beleg ergibt genau seinen Betrag und jede Einheit genau ihren Anteil laut Abrechnung,
  // statt jede Zelle einzeln zu runden (sonst summieren sich die Rundungscent in der Zeile „Ergibt je Einheit“)
  const gerundet = centMatrix(roh);
  const out: Record<number, number>[] = belege.map((b) => (istDirekt(b) ? { [b.einheit_id!]: Math.round(Number(b.betrag) * f * 100) / 100 } : {}));
  alle.forEach(({ i }, z) => { out[i] = Object.fromEntries(ids.map((k, s) => [k, gerundet[z][s]])); });
  return out;
}

/**
 * Rundet eine Tabelle (Zeilen = Belege, Spalten = Einheiten) auf Cent, ohne dass Zeilen- oder Spaltensummen abweichen:
 * gerundet werden die aufsummierten Werte (Summe aller Zellen oben links), jede Zelle ist die Differenz daraus.
 * Ergibt jede Zeilensumme und jede Spaltensumme genau so, wie sie ungerundet auf den Cent gerundet herauskommt.
 */
export function centMatrix(m: number[][]): number[][] {
  const R = m.length, C = m[0]?.length ?? 0;
  const S: number[][] = Array.from({ length: R + 1 }, () => new Array(C + 1).fill(0));
  for (let i = 0; i < R; i++) for (let k = 0; k < C; k++) S[i + 1][k + 1] = m[i][k] + S[i][k + 1] + S[i + 1][k] - S[i][k];
  const c = (x: number) => Math.round(Number((x * 100).toFixed(6)));
  return m.map((_, i) => m[i].map((__, k) => (c(S[i + 1][k + 1]) - c(S[i][k + 1]) - c(S[i + 1][k]) + c(S[i][k])) / 100));
}

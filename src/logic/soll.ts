// Soll-Stellung: erzeugt die monatlichen Forderungen (offene Posten)
// für Mietverträge (inkl. Staffel-/Index-/Erhöhungen und USt) und für Hausgeld (WEG).
import { db, type Row } from '../db';
import { buchungGesperrt, gesperrt, sperrText } from './abschluss';
import { ablegen, artVon, bezeichnungVon, erfassen, loeschen as papierkorbLoeschen } from '../db/papierkorb';

export function monate(von: string, bis: string): string[] {
  const out: string[] = [];
  let [y, m] = von.split('-').map(Number);
  const [by, bm] = bis.split('-').map(Number);
  while (y < by || (y === by && m <= bm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Miete eines Vertrags in einem Monat (YYYY-MM): Ausgangswerte plus alle Anpassungen bis Monatsbeginn. */
export function mieteImMonat(v: Row, anpassungen: Row[], monat: string) {
  const stichtag = `${monat}-01`;
  let kalt = Number(v.kaltmiete) || 0;
  let nk = Number(v.nk_vorauszahlung) || 0;
  let hk = Number(v.hk_vorauszahlung) || 0;
  for (const a of [...anpassungen].sort((x, y) => String(x.gueltig_ab).localeCompare(String(y.gueltig_ab)))) {
    if (a.gueltig_ab > stichtag) break;
    if (a.kaltmiete !== null && a.kaltmiete !== undefined) kalt = Number(a.kaltmiete);
    if (a.nk_vorauszahlung !== null && a.nk_vorauszahlung !== undefined) nk = Number(a.nk_vorauszahlung);
    if (a.hk_vorauszahlung !== null && a.hk_vorauszahlung !== undefined) hk = Number(a.hk_vorauszahlung);
  }
  const satz = Number(v.ust_satz) || 0;
  const ust = satz ? r2(((kalt + nk + hk) * satz) / 100) : 0;
  return { kalt, nk, hk, ust };
}

const faelligAm = (monat: string, tag: number) => `${monat}-${String(Math.min(Math.max(tag || 3, 1), 28)).padStart(2, '0')}`;

// Ein- oder Auszug mitten im Monat (Wunsch 17.12.2026, Mieterwechsel): der Monat wird taggenau anteilig gefordert,
// z. B. Einzug am 16.10. → 16 von 31 Tagen. Schaltjahre zählen mit (Februar 2028 hat 29 Tage). Gerundet wird je Art auf Cent.

/** Tage im Monat (YYYY-MM), mit Schaltjahr */
export const tageImMonat = (monat: string) => { const [y, m] = monat.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

/** Mietzeit eines Vertrags in einem Monat: Tage mit Vertrag und Tage des Monats. Ganzer Monat → tage = monatTage. */
export function vertragsTage(v: Row, monat: string): { tage: number; monatTage: number; von: number; bis: number } {
  const monatTage = tageImMonat(monat);
  const b = String(v.beginn ?? '').slice(0, 10), e = String(v.ende ?? '').slice(0, 10);
  const von = b.slice(0, 7) === monat ? Number(b.slice(8, 10)) || 1 : b.slice(0, 7) > monat ? monatTage + 1 : 1;
  const bis = e && e.slice(0, 7) === monat ? Number(e.slice(8, 10)) || monatTage : e && e.slice(0, 7) < monat ? 0 : monatTage;
  return { tage: Math.max(0, Math.min(bis, monatTage) - Math.max(von, 1) + 1), monatTage, von, bis };
}

/** Miete eines Vertrags in einem Monat, bei Ein- oder Auszug im Monat taggenau anteilig */
export function mieteAnteilig(v: Row, anpassungen: Row[], monat: string) {
  const voll = mieteImMonat(v, anpassungen, monat);
  const t = vertragsTage(v, monat);
  if (t.tage >= t.monatTage) return { ...voll, anteilig: false as const, tage: t.tage, monatTage: t.monatTage };
  const f = (x: number) => r2((x * t.tage) / t.monatTage);
  const kalt = f(voll.kalt), nk = f(voll.nk), hk = f(voll.hk);
  const satz = Number(v.ust_satz) || 0;
  const ust = satz ? r2(((kalt + nk + hk) * satz) / 100) : 0;
  return { kalt, nk, hk, ust, anteilig: true as const, tage: t.tage, monatTage: t.monatTage };
}

/** Fälligkeit eines Miet-Postens: Fälligkeitstag, bei Einzug nach diesem Tag der Einzugstag */
export const faelligMiete = (v: Row, monat: string, tag?: number) => {
  const f = faelligAm(monat, tag ?? v.faellig_tag), b = String(v.beginn ?? '').slice(0, 10);
  return b.slice(0, 7) === monat && b > f ? b : f;
};

export async function soll(row: Row): Promise<number> {
  const r = await db.execute(
    `INSERT OR IGNORE INTO sollstellungen (vertrag_id, einheit_id, person_id, monat, art, betrag, faellig)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [row.vertrag_id ?? null, row.einheit_id, row.person_id, row.monat, row.art, row.betrag, row.faellig]);
  return r.rowsAffected;
}

/** Legt alle fehlenden Soll-Stellungen bis einschließlich `bisMonat` an (optional erst ab `von` und nur für eine Liegenschaft).
 *  Gibt die Anzahl neuer Posten zurück. Vorhandene Posten bleiben unverändert. */
export async function sollStellen(bisMonat: string, opt: { von?: string; objektId?: number; nurHausgeld?: boolean; vertragId?: number } = {}): Promise<number> {
  let n = 0;
  const imZeitraum = (m: string) => !opt.von || m >= opt.von;
  const nurObjekt = opt.objektId ? ` AND einheit_id IN (SELECT id FROM einheiten WHERE objekt_id = ${Number(opt.objektId)})` : '';

  // Mieten
  // Zahlt der Mieter an den Eigentümer (vermietete WEG-Einheit), entstehen bei uns keine Soll-Stellungen
  const vertraege = opt.nurHausgeld ? [] : await db.select(`SELECT * FROM mietvertraege WHERE COALESCE(zahlung_an, 'Verwaltung') <> 'Eigentümer'${nurObjekt}${opt.vertragId ? ` AND id = ${Number(opt.vertragId)}` : ''}`);
  const alleAnp = await db.select('SELECT * FROM mietanpassungen');
  for (const v of vertraege) {
    const anp = alleAnp.filter((a) => a.vertrag_id === v.id);
    const start = String(v.beginn).slice(0, 7);
    const ende = v.ende ? String(v.ende).slice(0, 7) : bisMonat;
    const last = ende < bisMonat ? ende : bisMonat;
    for (const monat of monate(start, last).filter(imZeitraum)) {
      const m = mieteAnteilig(v, anp, monat);
      if (!m.tage) continue;
      const base = { vertrag_id: v.id, einheit_id: v.einheit_id, person_id: v.mieter_id, monat, faellig: faelligMiete(v, monat) };
      for (const [art, betrag] of [['Kaltmiete', m.kalt], ['NK', m.nk], ['HK', m.hk], ['USt', m.ust]] as const) {
        if (betrag) n += await soll({ ...base, art, betrag });
      }
    }
  }

  // Hausgeld (WEG): Schuldner ist der jeweilige Eigentümer im Monat
  const hg = opt.vertragId ? [] : await db.select(`SELECT h.*, e.objekt_id, o.ruecklage_zahlweise FROM hausgeld h JOIN einheiten e ON e.id = h.einheit_id
    JOIN objekte o ON o.id = e.objekt_id WHERE o.verwaltungsart = 'WEG'${opt.objektId ? ` AND o.id = ${Number(opt.objektId)}` : ''} ORDER BY h.gueltig_ab`);
  const eig = await db.select('SELECT * FROM eigentum ORDER BY anteil DESC');
  const einheiten = [...new Set(hg.map((h) => h.einheit_id))];
  for (const eid of einheiten) {
    const saetze = hg.filter((h) => h.einheit_id === eid);
    for (const monat of monate(String(saetze[0].gueltig_ab).slice(0, 7), bisMonat).filter(imZeitraum)) {
      const stichtag = `${monat}-01`;
      const satz = [...saetze].reverse().find((h) => h.gueltig_ab <= stichtag);
      if (!satz || !satz.betrag) continue;
      const owner = eig.find((e) => e.einheit_id === eid && (!e.von || e.von <= `${monat}-31`) && (!e.bis || e.bis >= stichtag));
      if (!owner) continue;
      const base = { einheit_id: eid, person_id: owner.person_id, monat, faellig: faelligAm(monat, 3) };
      const rl = Math.round((Number(satz.davon_ruecklage) || 0) * 100) / 100;
      const getrennt = (owner.zahlweise || satz.ruecklage_zahlweise) === 'getrennt' && rl > 0 && rl < satz.betrag;
      if (!getrennt) { n += await soll({ ...base, art: 'Hausgeld', betrag: satz.betrag }); continue; }
      // Getrennte Überweisung: Hausgeld ohne Rücklage und Rücklage als eigener Posten.
      // Gibt es für den Monat schon einen Hausgeld-Posten (früher gemeinsam erzeugt), bleibt es dabei, damit nichts doppelt gefordert wird.
      const schon = await db.select(`SELECT 1 FROM sollstellungen WHERE einheit_id = $1 AND COALESCE(person_id, 0) = $2 AND monat = $3 AND art = 'Hausgeld' AND vertrag_id IS NULL`,
        [eid, owner.person_id ?? 0, monat]);
      if (schon.length) continue;
      n += await soll({ ...base, art: 'Hausgeld', betrag: Math.round((satz.betrag - rl) * 100) / 100 });
      n += await soll({ ...base, art: 'Rücklage', betrag: rl });
    }
  }
  return n;
}

export type Posten = { einheit_id: number; monat: string; art: string; betrag: number; person_id: number | null; vertrag_id: number | null; faellig: string };
export const ALLE_ARTEN = 'Alles laut Stammdaten';

/**
 * Beträge laut Stammdaten für einzelne Einheiten und Monate: Miete (Kalt, NK, HK, USt) aus dem Mietvertrag inkl. Anpassungen,
 * Hausgeld und Rücklage aus dem Hausgeld der Einheit. `art` = eine Art oder ALLE_ARTEN. Arten ohne Stammdaten liefern nichts.
 */
export async function stammdatenPosten(einheitIds: number[], monateListe: string[], art: string, faelligTag?: number): Promise<Posten[]> {
  if (!einheitIds.length || !monateListe.length) return [];
  const ids = einheitIds.map(Number).join(',');
  const vertraege = await db.select(`SELECT * FROM mietvertraege WHERE einheit_id IN (${ids}) AND COALESCE(zahlung_an, 'Verwaltung') <> 'Eigentümer' ORDER BY beginn`);
  const anp = vertraege.length ? await db.select(`SELECT * FROM mietanpassungen WHERE vertrag_id IN (${vertraege.map((v) => v.id).join(',')})`) : [];
  const hg = await db.select(`SELECT h.*, o.ruecklage_zahlweise FROM hausgeld h JOIN einheiten e ON e.id = h.einheit_id JOIN objekte o ON o.id = e.objekt_id
    WHERE h.einheit_id IN (${ids}) ORDER BY h.gueltig_ab`);
  const eig = await db.select(`SELECT * FROM eigentum WHERE einheit_id IN (${ids}) ORDER BY anteil DESC`);
  const out: Posten[] = [];
  const will = (a: string) => art === ALLE_ARTEN || art === a;
  for (const eid of einheitIds) {
    for (const monat of monateListe) {
      const anfang = `${monat}-01`, ende = `${monat}-31`;
      // Beim Mieterwechsel im Monat gibt es zwei Verträge: jeder bekommt seinen taggenauen Anteil
      for (const v of vertraege.filter((x) => x.einheit_id === eid && String(x.beginn) <= ende && (!x.ende || String(x.ende) >= anfang))) {
        const m = mieteAnteilig(v, anp.filter((a) => a.vertrag_id === v.id), monat);
        if (!m.tage) continue;
        const f = faelligMiete(v, monat, faelligTag);
        for (const [a, b] of [['Kaltmiete', m.kalt], ['NK', m.nk], ['HK', m.hk], ['USt', m.ust]] as const)
          if (b && will(a)) out.push({ einheit_id: eid, monat, art: a, betrag: b, person_id: v.mieter_id, vertrag_id: v.id, faellig: f });
      }
      const satz = [...hg].reverse().find((h) => h.einheit_id === eid && h.gueltig_ab <= anfang);
      const owner = eig.find((e) => e.einheit_id === eid && (!e.von || e.von <= ende) && (!e.bis || e.bis >= anfang));
      if (satz?.betrag && owner) {
        const f = faelligAm(monat, faelligTag ?? 3);
        const rl = r2(Number(satz.davon_ruecklage) || 0);
        const getrennt = (owner.zahlweise || satz.ruecklage_zahlweise) === 'getrennt' && rl > 0 && rl < satz.betrag;
        const base = { einheit_id: eid, monat, person_id: owner.person_id, vertrag_id: null, faellig: f };
        if (will('Hausgeld')) out.push({ ...base, art: 'Hausgeld', betrag: getrennt ? r2(satz.betrag - rl) : Number(satz.betrag) });
        if (getrennt && will('Rücklage')) out.push({ ...base, art: 'Rücklage', betrag: rl });
      }
    }
  }
  return out;
}

/** Hausgeld-Posten einer Liegenschaft ab `abMonat` neu stellen, z. B. nach geändertem Hausgeld, Rücklage oder Zahlweise.
 *  Nur unbezahlte Posten werden ersetzt; bereits (teilweise) bezahlte bleiben unverändert. Gibt die Zahl neuer Posten zurück. */
export async function hausgeldNeuStellen(objektId: number, abMonat: string): Promise<number> {
  const r = (await db.select(`SELECT MIN(s.monat) AS a, MAX(s.monat) AS m FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id
    WHERE e.objekt_id = $1 AND s.art IN ('Hausgeld', 'Rücklage') AND s.monat >= $2`, [objektId, abMonat]))[0];
  const bis = r?.m;
  if (!bis) return 0;
  // Nie Monate vor dem ersten vorhandenen Posten neu anlegen (z. B. wenn die Sollstellung erst ab einem bestimmten Monat begonnen wurde)
  if (r.a > abMonat) abMonat = r.a;
  await db.execute(`DELETE FROM sollstellungen WHERE art IN ('Hausgeld', 'Rücklage') AND monat >= $2 AND vertrag_id IS NULL
    AND einheit_id IN (SELECT id FROM einheiten WHERE objekt_id = $1)
    AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.sollstellung_id = sollstellungen.id)`, [objektId, abMonat]);
  return sollStellen(bis, { von: abMonat, objektId, nurHausgeld: true });
}

/** Miet-Posten eines Vertrags neu stellen, z. B. nach einer Mietanpassung oder neuen Vorauszahlung.
 *  Noch nicht (teilweise) bezahlte Posten werden mit den Beträgen gestellt, die im jeweiligen Monat gelten. Bezahlte bleiben unverändert. */
export async function mieteNeuStellen(vertragId: number): Promise<number> {
  const bis = (await db.select(`SELECT MAX(monat) AS m FROM sollstellungen WHERE vertrag_id = $1 AND art IN ('Kaltmiete', 'NK', 'HK', 'USt')`, [vertragId]))[0]?.m;
  if (!bis) return 0;
  const offen = `vertrag_id = $1 AND art IN ('Kaltmiete', 'NK', 'HK', 'USt') AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.sollstellung_id = sollstellungen.id)`;
  const vorher = (await db.select(`SELECT COUNT(*) AS n FROM sollstellungen WHERE ${offen}`, [vertragId]))[0]?.n ?? 0;
  await db.execute(`DELETE FROM sollstellungen WHERE ${offen}`, [vertragId]);
  await sollStellen(bis, { vertragId });
  return Number(vorher);
}

/** Buchungskonto (Einnahme) je Art des offenen Postens */
export const KONTO_FUER_ART: Record<string, string> = {
  Kaltmiete: '1000', NK: '1001', HK: '1002', USt: '1003', Hausgeld: '1010', Rücklage: '1010', Mahngebühr: '1011', 'NK-Abrechnung': '1001', 'WEG-Abrechnung': '1010',
};

/** Offene Posten mit bezahltem Betrag, Objekt, Einheit und Schuldner */
export const OP_SQL = `
  SELECT s.*, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS bezahlt,
    o.id AS objekt_id, o.name AS objekt, o.verwaltungsart, e.nummer AS einheit, e.lfd_nr AS einheit_lfd,
    TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
      COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS schuldner
  FROM sollstellungen s
  JOIN einheiten e ON e.id = s.einheit_id
  JOIN objekte o ON o.id = e.objekt_id
  LEFT JOIN personen p ON p.id = s.person_id`;

/** Zahldatum für „Als bezahlt buchen“: Posten aus einem früheren Jahr gelten am Fälligkeitstag als bezahlt, sonst heute.
 *  Sonst stünde z. B. Hausgeld 2025, das erst im November 2026 nachgetragen wird, zum 31.12.2025 noch als offene Forderung im Vermögensbericht. */
export function zahldatumFuer(r: Row, heute = new Date().toISOString().slice(0, 10)): string {
  const f = String(r.faellig ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(f) && f.slice(0, 4) < heute.slice(0, 4) ? f : heute;
}

/** Restbetrag eines offenen Postens als Zahlung buchen (z. B. bar oder ohne Bankumsatz) */
/** Guthaben verrechnen: Geld, das schon in Einnahmen & Ausgaben steht, aber an keinem Posten hängt (z. B. „Überzahlung / Guthaben“
 *  oder eine Mietzahlung ohne Posten) derselben Einheit oder desselben Zahlers, wird dem Posten zugeordnet. Reicht eine Buchung
 *  für mehr als den Posten, wird sie aufgeteilt (gleicher Kontoumsatz, gleiche Summe). Die Summen in Einnahmen & Ausgaben bleiben gleich.
 *  Gibt den Betrag zurück, der danach noch offen ist. */
export async function guthabenVerrechnen(r: Row): Promise<number> {
  let rest = await offenVon(Number(r.id));
  if (rest < 0.005 || !r.einheit_id) return rest;
  const jahr = String(r.monat).slice(0, 4);
  const kandidaten = await db.select(`SELECT b.*, k.nummer FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id
    WHERE b.objekt_id = $1 AND b.betrag > 0.005 AND b.rechnung_id IS NULL AND b.aufteilung IS NULL
      AND (b.sollstellung_id IS NULL OR NOT EXISTS (SELECT 1 FROM sollstellungen s0 WHERE s0.id = b.sollstellung_id))
      AND (b.text LIKE 'Überzahlung%' OR k.nummer IN ('1000', '1001', '1002', '1003', '1010'))
      AND (b.einheit_id = $2 OR (b.bankumsatz_id IS NOT NULL AND $3 IS NOT NULL AND b.bankumsatz_id IN (
        SELECT b2.bankumsatz_id FROM buchungen b2 JOIN sollstellungen s2 ON s2.id = b2.sollstellung_id WHERE s2.person_id = $3 AND b2.bankumsatz_id IS NOT NULL)))
      AND substr(b.datum, 1, 4) >= $4
    ORDER BY CASE WHEN b.einheit_id = $2 THEN 0 ELSE 1 END, CASE WHEN substr(b.datum, 1, 4) = $4 THEN 0 ELSE 1 END, b.datum, b.id`,
    [r.objekt_id, r.einheit_id, r.person_id ?? null, jahr]);
  const konto = (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [KONTO_FUER_ART[r.art] ?? '1000']))[0]?.id ?? null;
  for (const c of kandidaten) {
    if (rest < 0.005) break;
    if (await buchungGesperrt(c.objekt_id, c.datum, c.jahr)) continue;
    const teil = r2(Math.min(Number(c.betrag), rest));
    const text = `${r.art} ${r.monat}: verrechnet aus ${String(c.text ?? 'Zahlung').replace(/^Überzahlung \/ Guthaben:\s*/, 'Guthaben ')}`.slice(0, 200);
    if (teil >= Number(c.betrag) - 0.005) {
      await db.execute('UPDATE buchungen SET sollstellung_id = $1, buchungskonto_id = $2, einheit_id = $3, text = $4 WHERE id = $5', [r.id, konto, r.einheit_id, text, c.id]);
    } else {
      await db.execute('UPDATE buchungen SET betrag = $1 WHERE id = $2', [r2(Number(c.betrag) - teil), c.id]);
      await db.execute(`INSERT INTO buchungen (datum, betrag, buchungskonto_id, objekt_id, einheit_id, sollstellung_id, bankumsatz_id, text, jahr, zahlweg)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [c.datum, teil, konto, c.objekt_id, r.einheit_id, r.id, c.bankumsatz_id ?? null, text, c.jahr ?? null, c.zahlweg ?? null]);
    }
    rest = r2(rest - teil);
  }
  return rest;
}

/** „Als bezahlt buchen“. Zuerst wird Geld gesucht, das schon gebucht ist (Zahlung ohne Posten, Guthaben derselben Einheit oder
 *  desselben Zahlers): es wird verbunden bzw. verrechnet, die Summen in Einnahmen & Ausgaben bleiben gleich.
 *  Eine neue Buchung (bar / ohne Kontoauszug) entsteht nur mit `neu: true`, für den Rest, der dann noch offen ist.
 *  Rückgabe: noch offener Betrag (0 = bezahlt). */
export async function zahlungBuchen(r: Row, datum = zahldatumFuer(r), opt: { neu?: boolean } = { neu: true }): Promise<number> {
  const sp = await gesperrt(r.objekt_id, datum);
  if (sp) throw new Error(sperrText(sp));
  let rest = r2(Number(r.betrag) - Number(r.bezahlt ?? 0));
  if (r.einheit_id) {
    await loseZahlungenVerbinden(r.objekt_id);
    rest = await guthabenVerrechnen(r);
  }
  if (rest < 0.005 || !opt.neu) return rest;
  const konto = (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [KONTO_FUER_ART[r.art] ?? '1000']))[0];
  const jahr = /^\d{4}-\d{2}$/.test(String(r.monat)) ? Number(String(r.monat).slice(0, 4)) : Number(datum.slice(0, 4));
  await db.execute(`INSERT INTO buchungen (datum, betrag, buchungskonto_id, objekt_id, einheit_id, sollstellung_id, text, jahr) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [datum, rest, konto?.id ?? null, r.objekt_id, r.einheit_id, r.id, `Zahlung ${r.art} ${r.monat} (manuell)`, jahr]);
  return 0;
}

/** Von Hand als bezahlt gebuchte Posten eines Jahres, deren Zahldatum erst nach dem 31.12. liegt (früher: Datum des Klicks) */
export async function spaeteHandzahlungen(objekt: number, jahr: number): Promise<Row[]> {
  return db.select(`SELECT b.id, b.datum, b.betrag, s.faellig, s.monat, s.art, e.nummer AS einheit FROM buchungen b JOIN sollstellungen s ON s.id = b.sollstellung_id
      JOIN einheiten e ON e.id = s.einheit_id
    WHERE e.objekt_id = $1 AND b.bankumsatz_id IS NULL AND b.text LIKE 'Zahlung % (manuell)' AND substr(s.monat, 1, 4) = $2 AND b.datum > $3 AND s.faellig <= $3
    ORDER BY e.lfd_nr, e.nummer, s.monat`, [objekt, String(jahr), `${jahr}-12-31`]);
}

/** Diese Handzahlungen auf den Fälligkeitstag des Postens datieren. Ist das Jahr abgeschlossen, bricht es ohne Änderung ab. */
export async function handzahlungenDatieren(objekt: number, jahr: number): Promise<number> {
  const sp = await gesperrt(objekt, `${jahr}-12-31`);
  if (sp) throw new Error(sperrText(sp));
  const l = await spaeteHandzahlungen(objekt, jahr);
  for (const b of l) await db.execute('UPDATE buchungen SET datum = $1, jahr = $2 WHERE id = $3', [b.faellig, jahr, b.id]);
  return l.length;
}

/** Status eines Postens: bezahlt, erwartet (noch nicht fällig), fällig (überfällig in der Frist), mahnen, gemahnt */
export function postenStatus(r: Row, mahnenAbTage = 14, heute = new Date().toISOString().slice(0, 10)): 'bezahlt' | 'erwartet' | 'fällig' | 'mahnen' | 'gemahnt' {
  if (r.betrag - r.bezahlt <= 0.005) return 'bezahlt';
  if (r.faellig >= heute) return 'erwartet';
  if (Number(r.mahnstufe) > 0) return 'gemahnt';
  const grenze = new Date(heute); grenze.setDate(grenze.getDate() - mahnenAbTage);
  return r.faellig < grenze.toISOString().slice(0, 10) ? 'mahnen' : 'fällig';
}

export const mahnenAbTage = async () => Number((await db.select(`SELECT wert FROM einstellungen WHERE schluessel = 'mahnen_ab_tage'`))[0]?.wert) || 14;

/**
 * Offene Posten löschen (in den Papierkorb). Darauf gebuchte Zahlungen bleiben in der Buchhaltung, werden aber vom Posten gelöst
 * (sollstellung_id leer). Bankzahlungen erscheinen danach unter „Zahlungen ohne Posten“ und lassen sich neu zuordnen.
 * Beim Wiederherstellen aus dem Papierkorb werden sie wieder verbunden, solange sie noch keinem anderen Posten gehören.
 * Posten mit Zahlungen in einem abgeschlossenen Jahr bleiben stehen. Rückgabe: gelöscht, gelöste Zahlungen, gesperrt (mit Grund).
 */
export async function postenLoeschen(ids: number[]): Promise<{ geloescht: number; geloest: number; gesperrt: { id: number; grund: string }[] }> {
  const l = [...new Set(ids.map(Number).filter((i) => Number.isFinite(i)))];
  const res = { geloescht: 0, geloest: 0, gesperrt: [] as { id: number; grund: string }[] };
  if (!l.length) return res;
  const buchungen = await db.select(`SELECT id, sollstellung_id, objekt_id, datum, jahr FROM buchungen WHERE sollstellung_id IN (${l.join(',')})`);
  const frei: number[] = [];
  for (const id of l) {
    let grund: string | null = null;
    for (const b of buchungen.filter((x) => Number(x.sollstellung_id) === id)) if ((grund = await buchungGesperrt(b.objekt_id, b.datum, b.jahr))) break;
    if (grund) res.gesperrt.push({ id, grund }); else frei.push(id);
  }
  if (!frei.length) return res;
  const inhalt = await erfassen([{ t: 'sollstellungen', where: `id IN (${frei.join(',')})` }]);
  for (const id of frei) {
    const b = buchungen.filter((x) => Number(x.sollstellung_id) === id).map((x) => Number(x.id));
    if (b.length) inhalt.verweise.push({ t: 'buchungen', spalte: 'sollstellung_id', wert: id, ids: b });
    res.geloest += b.length;
  }
  await db.execute(`UPDATE buchungen SET sollstellung_id = NULL WHERE sollstellung_id IN (${frei.join(',')})`);
  await db.execute(`DELETE FROM sollstellungen WHERE id IN (${frei.join(',')})`);
  const erste = inhalt.gruppen[0]?.rows ?? [];
  const name = frei.length === 1 ? `${erste[0]?.art ?? ''} ${String(erste[0]?.monat ?? '').slice(5, 7)}/${String(erste[0]?.monat ?? '').slice(0, 4)}`.trim()
    : erste.slice(0, 3).map(bezeichnungVon).filter(Boolean).join('; ');
  await ablegen(artVon('sollstellungen') + (frei.length > 1 ? ` (${frei.length})` : ''), name, inhalt);
  res.geloescht = frei.length;
  return res;
}

// ---------------------------------------------------------------------------------------------------------------
// Zahlungen aus der Transaktionsliste und Sollstellungen gehören zusammen (Wunsch 08.12.2026: „einfach übernehmen“).
// Eine Miet- oder Hausgeldzahlung ohne (gültigen) Posten wird automatisch mit dem passenden Posten verbunden:
//   1. Der Buchungstext nennt Art und Monat („Kaltmiete 2025-01: …“, „Zahlung NK 2025-03 (manuell)“) → Posten gleicher Einheit, Art, Monat.
//   2. Sonst: Konto (1000 Kaltmiete, 1001 NK, 1002 HK, 1003 USt, 1010 Hausgeld) und Monat des Zahldatums → Posten gleicher Einheit,
//      Art und Monat, der noch mindestens den Betrag offen hat.
// „Als bezahlt buchen“ legt keine zweite Buchung an, wenn die Zahlung schon gebucht ist, sondern verbindet sie.
// Doppelt erfasste Zahlungen (von Hand „als bezahlt“ gebucht und zusätzlich die echte Zahlung) werden aufgeräumt:
// die Handbuchung wandert in den Papierkorb. Abgeschlossene Jahre bleiben unverändert.
// Hausgeld (Wunsch 12.12.2026): wird nicht mehr automatisch zugeordnet. Eine Hausgeldzahlung ohne Posten wird nur noch
// verbunden, wenn ihr Text den Monat ausdrücklich nennt („Hausgeld 2025-03: …“, so wie beim Buchen auf einen gewählten Monat
// geschrieben), nie nach dem Zahldatum geraten. Doppelte Hausgeld-Handbuchungen bleiben stehen (nichts wird von selbst gelöscht).
// Mieten (Wunsch 17.12.2026) ebenso: ohne Monat im Text kein Verbinden nach Zahldatum.

const ART_TEXT = /^(?:Zahlung\s+)?(Kaltmiete|NK|HK|USt|Hausgeld|Rücklage)\s+(\d{4}-\d{2})\b/;
const HAND = (b: Row) => !b.bankumsatz_id && /^Zahlung .+ \(manuell\)$/.test(String(b.text ?? ''));

export interface LoseZahlung { buchungId: number; sollId: number; einheit: string; art: string; monat: string; betrag: number; datum: string; objekt_id: number }

const offenVon = async (sollId: number) => r2(Number((await db.select(`SELECT s.betrag - COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS o
  FROM sollstellungen s WHERE s.id = $1`, [sollId]))[0]?.o ?? 0));

/** Passender Posten für eine Zahlung ohne Posten, sonst null */
async function postenFuer(x: Row): Promise<{ id: number; art: string; monat: string } | null> {
  const posten = (art: string, monat: string) => db.select(`SELECT s.id FROM sollstellungen s LEFT JOIN mietvertraege v ON v.id = s.vertrag_id
      WHERE s.einheit_id = $1 AND s.art = $2 AND s.monat = $3
      ORDER BY CASE WHEN v.id IS NULL OR (v.beginn <= $4 AND (v.ende IS NULL OR v.ende >= $4)) THEN 0 ELSE 1 END, s.id`, [x.einheit_id, art, monat, x.datum]);
  const m = ART_TEXT.exec(String(x.text ?? '').trim());
  if (m) {
    const [, art, monat] = m;
    // Das Konto muss zur Art passen (z. B. NK auf 1001), sonst ist es eine andere Buchung mit ähnlichem Text
    if (x.nummer && x.nummer !== (KONTO_FUER_ART[art] ?? '1000')) return null;
    const s = (await posten(art, monat))[0];
    return s ? { id: Number(s.id), art, monat } : null;
  }
  // Ohne ausdrücklichen Monat im Text nie nach Zahldatum verbinden: Hausgeld (12.12.2026) und Mieten (17.12.2026) bekommen
  // ihren Monat von Hand (Buchen-Fenster bzw. Sollstellungen › Abweichungen › „Monat zuordnen“)
  return null;
}

const LOSE_SQL = (objektId?: number | null) => `SELECT b.id, b.einheit_id, b.text, b.datum, b.jahr, b.betrag, b.objekt_id, b.bankumsatz_id, k.nummer, e.nummer AS einheit
    FROM buchungen b JOIN einheiten e ON e.id = b.einheit_id LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id
    WHERE b.betrag > 0 AND b.rechnung_id IS NULL AND b.aufteilung IS NULL
      AND (b.sollstellung_id IS NULL OR NOT EXISTS (SELECT 1 FROM sollstellungen s0 WHERE s0.id = b.sollstellung_id))
      ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''}
    ORDER BY b.datum, b.id`;

/** Zahlungen ohne (gültigen) Posten, zu denen es einen passenden Posten gibt */
export async function loseZahlungen(objektId?: number | null): Promise<LoseZahlung[]> {
  const out: LoseZahlung[] = [];
  for (const x of await db.select(LOSE_SQL(objektId))) {
    const s = await postenFuer(x);
    if (s) out.push({ buchungId: Number(x.id), sollId: s.id, einheit: String(x.einheit ?? ''), art: s.art, monat: s.monat, betrag: Number(x.betrag), datum: String(x.datum), objekt_id: Number(x.objekt_id) });
  }
  return out;
}

/** Doppelt bezahlte Posten aufräumen: hängt an einem Posten neben echten Zahlungen noch eine Handbuchung „Zahlung … (manuell)“
 *  ohne Kontoumsatz, und ist der Posten auch ohne sie bezahlt, wandert die Handbuchung in den Papierkorb. */
async function doppelteHandzahlungen(objektId?: number | null): Promise<{ entfernt: number; gesperrt: number }> {
  let entfernt = 0, gesperrtN = 0;
  const ps = await db.select(`SELECT s.id, s.betrag, SUM(b.betrag) AS bezahlt FROM sollstellungen s JOIN buchungen b ON b.sollstellung_id = s.id JOIN einheiten e ON e.id = s.einheit_id
    WHERE s.art NOT IN ('Hausgeld', 'Rücklage') ${objektId ? 'AND e.objekt_id = ' + Number(objektId) : ''} GROUP BY s.id HAVING SUM(b.betrag) > s.betrag + 0.005`);
  for (const p of ps) {
    const bs = await db.select('SELECT * FROM buchungen WHERE sollstellung_id = $1 ORDER BY id', [p.id]);
    let bezahlt = r2(Number(p.bezahlt));
    for (const h of bs.filter(HAND).reverse()) {
      if (r2(bezahlt - Number(h.betrag)) < Number(p.betrag) - 0.005) continue;
      if (await buchungGesperrt(h.objekt_id, h.datum, h.jahr)) { gesperrtN++; continue; }
      await papierkorbLoeschen('buchungen', Number(h.id), 'Buchung (doppelt: schon über die Bank bezahlt)');
      bezahlt = r2(bezahlt - Number(h.betrag)); entfernt++;
    }
  }
  return { entfernt, gesperrt: gesperrtN };
}

/** Zahlungen ohne Posten mit ihrem Posten verbinden und doppelte Handzahlungen entfernen. Abgeschlossene Jahre bleiben unverändert. */
export async function loseZahlungenVerbinden(objektId?: number | null): Promise<{ verbunden: number; gesperrt: number; doppelt: number }> {
  let verbunden = 0, gesperrtN = 0;
  // Erst die Bankzahlungen, dann Handbuchungen: so hängt am Posten zuerst das echte Geld
  const rows = (await db.select(LOSE_SQL(objektId))).sort((a, b) => (a.bankumsatz_id ? 0 : 1) - (b.bankumsatz_id ? 0 : 1));
  for (const x of rows) {
    const s = await postenFuer(x);
    if (!s) continue;
    if (await buchungGesperrt(x.objekt_id, x.datum, x.jahr)) { gesperrtN++; continue; }
    await db.execute('UPDATE buchungen SET sollstellung_id = $1 WHERE id = $2', [s.id, x.id]);
    verbunden++;
  }
  const d = await doppelteHandzahlungen(objektId);
  return { verbunden, gesperrt: gesperrtN + d.gesperrt, doppelt: d.entfernt };
}

/** Text für die Meldung nach dem automatischen Verbinden (leer, wenn nichts passiert ist) */
export function verbindenText(v: { verbunden: number; doppelt: number }): string {
  return [v.verbunden ? `${v.verbunden} gebuchte ${v.verbunden === 1 ? 'Zahlung wurde' : 'Zahlungen wurden'} mit ${v.verbunden === 1 ? 'ihrem' : 'ihren'} Posten verbunden.` : '',
    v.doppelt ? `${v.doppelt} doppelte ${v.doppelt === 1 ? 'Handbuchung' : 'Handbuchungen'} „als bezahlt“ (schon über die Bank bezahlt) in den Papierkorb gelegt.` : ''].filter(Boolean).join(' ');
}

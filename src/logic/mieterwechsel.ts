// Mieterwechsel (Wunsch 17.12.2026): In „Mieter und Mietverträge“ den neuen Mieter ab einem Datum aktiv schalten.
//   - Der bisherige Vertrag endet am Vortag.
//   - Der neue Mieter wird angelegt (oder ein vorhandener Vertrag der Einheit beginnt am Wechseltag).
//   - Die Sollstellungen werden ab dem Wechseltag angepasst: Posten des alten Mieters ab dem Folgemonat entfallen,
//     der Wechselmonat wird taggenau aufgeteilt (alter Mieter bis zum Vortag, neuer ab dem Wechseltag), der neue Mieter
//     bekommt seine Posten bis zum selben Monat wie vorher der alte.
//   - Bereits (teilweise) bezahlte Posten werden nie still geändert: sie bleiben stehen und erscheinen als Hinweis.
// Vorschau (wechselPlanen) und Ausführen (wechselAusfuehren) rechnen mit denselben Regeln wie die Soll-Stellung.
import { db, insert, type Row } from '../db';
import { gesperrt, sperrText } from './abschluss';
import { mieteAnteilig, monate, sollStellen } from './soll';

const r2 = (n: number) => Math.round(n * 100) / 100;
const ARTEN = ['Kaltmiete', 'NK', 'HK', 'USt'] as const;
const ART_IN = `('Kaltmiete', 'NK', 'HK', 'USt')`;
const eurT = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const monatT = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
export const datumT = (d: string) => (d ? d.slice(0, 10).split('-').reverse().join('.') : '');

/** Tag davor (YYYY-MM-DD) */
export function vortag(d: string): string {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
}

export interface NeuerMieter {
  /** vorhandener Vertrag derselben Einheit, der am Wechseltag beginnt */
  vertragId?: number | null;
  /** vorhandener Kontakt als Mieter; sonst Name für einen neuen Kontakt */
  personId?: number | null;
  vorname?: string; nachname?: string; firma?: string; iban?: string;
  kaltmiete?: number; nk_vorauszahlung?: number; hk_vorauszahlung?: number; ust_satz?: number;
  personenzahl?: number | null; kaution?: number | null; faellig_tag?: number | null;
}

export interface WechselZeile {
  monat: string; art: string;
  /** alter Mieter: Posten heute (null = keiner), danach (0 = entfällt), davon bezahlt */
  altVorher: number | null; altNachher: number; altBezahlt: number;
  /** neuer Mieter: Posten heute (bei vorhandenem Vertrag), danach, davon bezahlt */
  neuVorher: number | null; neuNachher: number; neuBezahlt: number;
  /** z. B. „15 von 31 Tagen“ im Wechselmonat */
  altTage?: string; neuTage?: string;
}

export interface WechselPlan {
  alt: Row; neu: Row; ab: string; altEnde: string; bis: string | null;
  zeilen: WechselZeile[];
  /** bezahlte Posten, die nicht geändert werden */
  hinweise: string[];
  sperre: string | null;
  mitSoll: boolean;
}

const vertragSql = `SELECT v.*, e.objekt_id, e.nummer AS einheit, o.name AS objekt,
    TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END || COALESCE(p.nachname, '') ||
      CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS mieter
  FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id JOIN objekte o ON o.id = e.objekt_id LEFT JOIN personen p ON p.id = v.mieter_id`;

export const vertragLaden = async (id: number) => (await db.select(`${vertragSql} WHERE v.id = $1`, [id]))[0] ?? null;

/** Andere Verträge derselben Einheit (zum „aktiv schalten“) */
export const andereVertraege = (v: Row) => db.select(`${vertragSql} WHERE v.einheit_id = $1 AND v.id <> $2 ORDER BY v.beginn DESC`, [v.einheit_id, v.id]);

/** Aktiver bzw. zuletzt laufender Vertrag einer Einheit am Stichtag außer `ohne` */
export async function laufenderVertrag(einheitId: number, stichtag: string, ohne?: number): Promise<Row | null> {
  const l = await db.select(`${vertragSql} WHERE v.einheit_id = $1 AND v.id <> $2 AND v.beginn < $3 ORDER BY v.beginn DESC`, [einheitId, ohne ?? 0, stichtag]);
  return l[0] ?? null;
}

async function postenVon(vertragId: number | null | undefined): Promise<Row[]> {
  if (!vertragId) return [];
  return db.select(`SELECT s.id, s.monat, s.art, s.betrag, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0) AS bezahlt
    FROM sollstellungen s WHERE s.vertrag_id = $1 AND s.art IN ${ART_IN}`, [vertragId]);
}

/** Vorschau: was sich bei einem Wechsel zum Datum `ab` ändert. Ändert nichts in der Datenbank. */
export async function wechselPlanen(altId: number, ab: string, neuer: NeuerMieter): Promise<WechselPlan> {
  const alt = await vertragLaden(altId);
  if (!alt) throw new Error('Der bisherige Vertrag wurde nicht gefunden.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ab)) throw new Error('Bitte das Datum angeben, ab dem der neue Mieter gilt.');
  if (ab <= String(alt.beginn).slice(0, 10)) throw new Error(`Der Wechsel muss nach dem Beginn des bisherigen Vertrags (${datumT(alt.beginn)}) liegen.`);
  // Endete der alte Vertrag schon früher (Leerstand dazwischen), bleibt sein Ende
  const altEnde = alt.ende && String(alt.ende) < vortag(ab) ? String(alt.ende).slice(0, 10) : vortag(ab);
  let neu: Row;
  if (neuer.vertragId) {
    const v = await vertragLaden(Number(neuer.vertragId));
    if (!v || v.einheit_id !== alt.einheit_id) throw new Error('Der neue Vertrag gehört nicht zu dieser Einheit.');
    if (v.ende && String(v.ende) < ab) throw new Error(`Der Vertrag von ${v.mieter} endet schon am ${datumT(v.ende)}.`);
    neu = { ...v, beginn: ab };
  } else {
    if (!neuer.personId && !String(neuer.nachname ?? '').trim() && !String(neuer.firma ?? '').trim()) throw new Error('Bitte den neuen Mieter angeben (Nachname oder Firma).');
    const name = neuer.personId ? (await db.select(`SELECT TRIM(COALESCE(firma, '') || CASE WHEN firma IS NOT NULL AND nachname IS NOT NULL THEN ', ' ELSE '' END || COALESCE(nachname, '') ||
        CASE WHEN vorname IS NOT NULL THEN ', ' || vorname ELSE '' END) AS n FROM personen WHERE id = $1`, [neuer.personId]))[0]?.n
      : [String(neuer.firma ?? '').trim(), [neuer.nachname, neuer.vorname].map((x) => String(x ?? '').trim()).filter(Boolean).join(', ')].filter(Boolean).join(', ');
    neu = { id: null, einheit_id: alt.einheit_id, mieter_id: neuer.personId ?? null, mieter: name, beginn: ab, ende: null,
      kaltmiete: neuer.kaltmiete ?? 0, nk_vorauszahlung: neuer.nk_vorauszahlung ?? 0, hk_vorauszahlung: neuer.hk_vorauszahlung ?? 0,
      ust_satz: neuer.ust_satz ?? 0, faellig_tag: neuer.faellig_tag ?? alt.faellig_tag ?? 3, zahlung_an: alt.zahlung_an, zahlweise: alt.zahlweise, mietart: 'Standard' };
  }
  const anpAlt = await db.select('SELECT * FROM mietanpassungen WHERE vertrag_id = $1', [alt.id]);
  const anpNeu = neu.id ? await db.select('SELECT * FROM mietanpassungen WHERE vertrag_id = $1', [neu.id]) : [];
  const pAlt = await postenVon(alt.id), pNeu = await postenVon(neu.id);
  const abM = ab.slice(0, 7);
  const mitSoll = String(alt.zahlung_an ?? 'Verwaltung') !== 'Eigentümer';
  // Bis zu welchem Monat gibt es Posten? So weit bekommt auch der neue Mieter seine Posten.
  const alleMonate = [...pAlt, ...pNeu].map((p) => String(p.monat));
  const bis = alleMonate.length ? alleMonate.reduce((a, b) => (a > b ? a : b)) : null;
  const zeilen: WechselZeile[] = [];
  const hinweise: string[] = [];
  const altV = { ...alt, ende: altEnde };
  const tageT = (m: ReturnType<typeof mieteAnteilig>) => (m.anteilig ? `${m.tage} von ${m.monatTage} Tagen` : undefined);
  const neuEnde = neu.ende ? String(neu.ende).slice(0, 7) : null;
  if (mitSoll && bis) {
    // Monate: ab dem Wechselmonat bis zum letzten Posten, dazu frühere Posten eines vorhandenen neuen Vertrags (vor dem Wechsel)
    const ms = [...new Set([...pNeu.map((p) => String(p.monat)).filter((m) => m < abM), ...(abM <= bis ? monate(abM, bis) : [])])].sort();
    for (const monat of ms) {
      const ma = monat >= abM ? mieteAnteilig(altV, anpAlt, monat) : null;
      const mn = monat >= abM && (!neuEnde || monat <= neuEnde) ? mieteAnteilig(neu, anpNeu, monat) : null;
      for (const art of ARTEN) {
        const key = art === 'Kaltmiete' ? 'kalt' : art === 'NK' ? 'nk' : art === 'HK' ? 'hk' : 'ust';
        const pa = monat >= abM ? pAlt.find((p) => p.monat === monat && p.art === art) : undefined;
        const pn = pNeu.find((p) => p.monat === monat && p.art === art);
        const altNach = ma && ma.tage ? Number(ma[key]) : 0;
        const neuNach = mn && mn.tage ? Number(mn[key]) : 0;
        if (!pa && !pn && !altNach && !neuNach) continue;
        const z: WechselZeile = { monat, art, altVorher: pa ? r2(Number(pa.betrag)) : null, altNachher: altNach, altBezahlt: pa ? r2(Number(pa.bezahlt)) : 0,
          neuVorher: pn ? r2(Number(pn.betrag)) : null, neuNachher: neuNach, neuBezahlt: pn ? r2(Number(pn.bezahlt)) : 0,
          altTage: ma && ma.tage ? tageT(ma) : undefined, neuTage: mn && mn.tage ? tageT(mn) : undefined };
        // Bezahlte Posten bleiben, wie sie sind
        if (pa && z.altBezahlt > 0.005) {
          if (Math.abs(z.altNachher - z.altVorher!) > 0.005) hinweise.push(`${art} ${monatT(monat)} von ${alt.mieter}: schon ${eurT(z.altBezahlt)} bezahlt. Der Posten bleibt mit ${eurT(z.altVorher!)} stehen`
            + `${z.altNachher ? ` (anteilig wären es ${eurT(z.altNachher)})` : ' (nach dem Wechsel entfällt er eigentlich)'}. Bitte die Zahlung prüfen und ggf. auf den neuen Mieter umbuchen oder erstatten.`);
          z.altNachher = z.altVorher!; z.altTage = undefined;
        }
        if (pn && z.neuBezahlt > 0.005) {
          if (Math.abs(z.neuNachher - z.neuVorher!) > 0.005) hinweise.push(`${art} ${monatT(monat)} von ${neu.mieter}: schon ${eurT(z.neuBezahlt)} bezahlt. Der Posten bleibt mit ${eurT(z.neuVorher!)} stehen`
            + `${z.neuNachher ? ` (anteilig wären es ${eurT(z.neuNachher)})` : ' (liegt vor dem Wechsel)'}. Bitte die Zahlung prüfen.`);
          z.neuNachher = z.neuVorher!; z.neuTage = undefined;
        }
        zeilen.push(z);
      }
    }
  }
  const sp = await gesperrt(Number(alt.objekt_id), ab);
  return { alt, neu, ab, altEnde, bis, zeilen, hinweise, sperre: sp ? sperrText(sp) : null, mitSoll };
}

/** Führt den Mieterwechsel aus. Gibt die Meldung und die Id des neuen Vertrags zurück. */
export async function wechselAusfuehren(altId: number, ab: string, neuer: NeuerMieter): Promise<{ text: string; vertragId: number; plan: WechselPlan }> {
  const plan = await wechselPlanen(altId, ab, neuer);
  if (plan.sperre) throw new Error(plan.sperre);
  const { alt } = plan;
  const abM = ab.slice(0, 7);
  // 1. Neuer Vertrag: vorhandenen am Wechseltag beginnen lassen oder neu anlegen
  let neuId: number;
  if (neuer.vertragId) {
    neuId = Number(neuer.vertragId);
    await db.execute('UPDATE mietvertraege SET beginn = $1 WHERE id = $2', [ab, neuId]);
  } else {
    let pid = neuer.personId ?? null;
    if (!pid) {
      const o = (await db.select('SELECT strasse, plz, ort FROM objekte WHERE id = $1', [alt.objekt_id]))[0] ?? {};
      const leer = (s?: string) => (String(s ?? '').trim() || null);
      pid = await insert('personen', { rolle: 'Mieter', vorname: leer(neuer.vorname), nachname: leer(neuer.nachname), firma: leer(neuer.firma),
        iban: leer(neuer.iban)?.replace(/\s/g, '').toUpperCase() ?? null, strasse: o.strasse ?? null, plz: o.plz ?? null, ort: o.ort ?? null });
    }
    neuId = await insert('mietvertraege', { einheit_id: alt.einheit_id, mieter_id: pid, beginn: ab, kaltmiete: neuer.kaltmiete ?? 0,
      nk_vorauszahlung: neuer.nk_vorauszahlung ?? 0, hk_vorauszahlung: neuer.hk_vorauszahlung ?? 0, ust_satz: neuer.ust_satz ?? 0,
      kaution: neuer.kaution ?? 0, personenzahl: neuer.personenzahl ?? 1, faellig_tag: neuer.faellig_tag ?? alt.faellig_tag ?? 3,
      zahlung_an: alt.zahlung_an ?? 'Verwaltung', zahlweise: alt.zahlweise ?? null, mietart: 'Standard',
      notiz: `Mieterwechsel: folgt auf ${alt.mieter} ab ${datumT(ab)}` });
  }
  // 2. Alter Vertrag endet am Vortag
  await db.execute('UPDATE mietvertraege SET ende = $1 WHERE id = $2', [plan.altEnde, alt.id]);
  let entfallen = 0, neuN = 0;
  if (plan.mitSoll && plan.bis) {
    // 3. Alter Mieter: unbezahlte Posten ab dem Wechselmonat entfernen, Wechselmonat anteilig neu stellen
    const offenAlt = `vertrag_id = $1 AND art IN ${ART_IN} AND monat >= $2 AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.sollstellung_id = sollstellungen.id)`;
    entfallen = Number((await db.select(`SELECT COUNT(*) AS n FROM sollstellungen WHERE ${offenAlt}`, [alt.id, abM]))[0]?.n ?? 0);
    await db.execute(`DELETE FROM sollstellungen WHERE ${offenAlt}`, [alt.id, abM]);
    if (plan.altEnde.slice(0, 7) >= abM) entfallen -= await sollStellen(plan.altEnde.slice(0, 7), { von: abM, vertragId: alt.id });
    // 4. Neuer Mieter: unbezahlte Posten neu stellen (Wechselmonat anteilig), bis zum letzten Monat mit Posten
    await db.execute(`DELETE FROM sollstellungen WHERE vertrag_id = $1 AND art IN ${ART_IN} AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.sollstellung_id = sollstellungen.id)`, [neuId]);
    if (plan.bis >= abM) neuN = await sollStellen(plan.bis, { von: abM, vertragId: neuId });
  }
  const s = [`Mieterwechsel ${plan.alt.einheit}: ${alt.mieter} bis ${datumT(plan.altEnde)}, ${plan.neu.mieter} ab ${datumT(ab)}.`];
  if (plan.mitSoll && plan.bis) {
    const anteil = plan.zeilen.find((z) => z.monat === abM && (z.altTage || z.neuTage));
    s.push(`${Math.max(0, entfallen)} Posten des bisherigen Mieters entfallen, ${neuN} Posten für den neuen Mieter bis ${monatT(plan.bis)} angelegt.`);
    if (anteil) s.push(`Der Wechselmonat ${monatT(abM)} ist taggenau aufgeteilt (${anteil.altTage ? `bisher ${anteil.altTage}` : ''}${anteil.altTage && anteil.neuTage ? ', ' : ''}${anteil.neuTage ? `neu ${anteil.neuTage}` : ''}).`);
  }
  if (plan.hinweise.length) s.push(`${plan.hinweise.length} bezahlte${plan.hinweise.length === 1 ? 'r Posten bleibt' : ' Posten bleiben'} unverändert, bitte prüfen.`);
  return { text: s.join(' '), vertragId: neuId, plan };
}

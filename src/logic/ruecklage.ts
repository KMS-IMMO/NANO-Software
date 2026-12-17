// Erhaltungsrücklage einer WEG: Bestand bei Übernahme + Zuführungen (Rücklagenanteil im Hausgeld-Soll; daneben der tatsächlich gezahlte Teil)
// + Sonderzuführungen (Buchungen auf Konto 1260, z. B. Antennenmiete laut Beschluss) − Entnahmen (Konto 1261) + Zinsen (Konto 1262). Bewegungen zählen erst nach dem Stichtag des Übernahmebestands.
import { db } from '../db';

export interface Bewegung { zufuehrung: number; zufuehrungIst: number; sonder: number; entnahme: number; zinsen: number; offen: number }

/** Gezahlter Rücklagen-Anteil aller Hausgeld-Posten (Monat nach dem Übernahme-Stichtag, optional nur bis `monatBis`) mit Zahlungen bis zum Tag `d`.
 *  Rücklagenanteil jedes Hausgeld-Postens im Verhältnis der gezahlten Summe; wird die Rücklage getrennt überwiesen (eigener Posten „Rücklage“
 *  im Monat), zählt, was auf diesen Posten gezahlt ist. */
async function gezahltBis(objektId: number, stichtag: string, d: string, monatBis?: string): Promise<number> {
  return Number((await db.select(`SELECT COALESCE(SUM(CASE WHEN r.id IS NOT NULL
        THEN MIN(r.betrag, MAX(0.0, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = r.id AND b.datum <= $3), 0)))
        ELSE h.davon_ruecklage * MIN(1.0, MAX(0.0, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id AND b.datum <= $3), 0)) / s.betrag) END), 0) AS x
      FROM sollstellungen s
      JOIN hausgeld h ON h.id = (SELECT h2.id FROM hausgeld h2 WHERE h2.einheit_id = s.einheit_id AND h2.gueltig_ab <= s.monat || '-01' ORDER BY h2.gueltig_ab DESC LIMIT 1)
      JOIN einheiten e ON e.id = s.einheit_id
      LEFT JOIN sollstellungen r ON r.id = (SELECT r2.id FROM sollstellungen r2 WHERE r2.einheit_id = s.einheit_id AND COALESCE(r2.person_id, 0) = COALESCE(s.person_id, 0)
        AND r2.monat = s.monat AND r2.art = 'Rücklage' AND r2.vertrag_id IS NULL AND r2.betrag > 0 LIMIT 1)
      WHERE s.art = 'Hausgeld' AND s.betrag > 0 AND e.objekt_id = $1 AND s.monat || '-01' > $2 AND ($4 IS NULL OR s.monat || '-01' <= $4)`,
  [objektId, stichtag, d, monatBis ?? null]))[0].x);
}

/** Bewegungen im Zeitraum (von exklusiv, bis inklusiv, jeweils JJJJ-MM-TT). `stichtag` = Tag des Übernahmebestands.
 *  Zuführung (Soll) nach dem Monat des Hausgeld-Postens; Zuführung gezahlt (Ist) nach dem Zahltag: Hausgeld für Dezember, das erst im
 *  Januar kommt, ist eine Zuführung des neuen Jahres (so wie es auch erst dann auf dem Konto ist). */
async function bewegungen(objektId: number, nach: string, bis: string, stichtag = nach): Promise<Bewegung> {
  const zuf = Number((await db.select(`SELECT COALESCE(SUM(h.davon_ruecklage), 0) AS x FROM sollstellungen s
      JOIN hausgeld h ON h.id = (SELECT h2.id FROM hausgeld h2 WHERE h2.einheit_id = s.einheit_id AND h2.gueltig_ab <= s.monat || '-01' ORDER BY h2.gueltig_ab DESC LIMIT 1)
      JOIN einheiten e ON e.id = s.einheit_id
      WHERE s.art = 'Hausgeld' AND e.objekt_id = $1 AND s.monat || '-01' > $2 AND s.monat || '-01' <= $3`, [objektId, nach, bis]))[0].x);
  const konto = async (nr: string) => Math.abs(Number((await db.select(`SELECT COALESCE(SUM(b.betrag), 0) AS x FROM buchungen b
      JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE k.nummer = $1 AND b.objekt_id = $2 AND b.datum > $3 AND b.datum <= $4`,
    [nr, objektId, nach, bis]))[0].x));
  const zufIst = (await gezahltBis(objektId, stichtag, bis)) - (await gezahltBis(objektId, stichtag, nach));
  // Noch nicht gezahlter Rücklagen-Anteil am Stichtag bis: Soll aller fälligen Monate seit der Übernahme minus darauf bis dahin gezahlt
  const sollBis = Number((await db.select(`SELECT COALESCE(SUM(h.davon_ruecklage), 0) AS x FROM sollstellungen s
      JOIN hausgeld h ON h.id = (SELECT h2.id FROM hausgeld h2 WHERE h2.einheit_id = s.einheit_id AND h2.gueltig_ab <= s.monat || '-01' ORDER BY h2.gueltig_ab DESC LIMIT 1)
      JOIN einheiten e ON e.id = s.einheit_id
      WHERE s.art = 'Hausgeld' AND s.betrag > 0 AND e.objekt_id = $1 AND s.monat || '-01' > $2 AND s.monat || '-01' <= $3`, [objektId, stichtag, bis]))[0].x);
  const offen = Math.max(0, sollBis - (await gezahltBis(objektId, stichtag, bis, bis)));
  return { zufuehrung: zuf, zufuehrungIst: Math.round(zufIst * 100) / 100, sonder: await konto('1260'), entnahme: await konto('1261'), zinsen: await konto('1262'),
    offen: Math.round(offen * 100) / 100 };
}

async function basis(objektId: number) {
  const o = (await db.select('SELECT ruecklage_anfang, ruecklage_stichtag FROM objekte WHERE id = $1', [objektId]))[0] ?? {};
  return { anfang: Number(o.ruecklage_anfang) || 0, stichtag: (o.ruecklage_stichtag || '0000-00-00') as string };
}

/** Erhaltungsrücklage eines Kalenderjahres als eigener Bereich, getrennt von der Buchhaltung (Wunsch 07.12.2026, alle Werte von Hand 15.12.2026):
 *  Anfangsbestand 01.01.        von Hand (sonst Endbestand des Vorjahres, im Übernahmejahr der Übernahmebestand)
 *  + Zuführungen                von Hand, sonst tatsächlich gezahlter Rücklagen-Anteil der Hausgeld-Buchungen (je Einheit nachvollziehbar)
 *  + Sonderzuführungen          von Hand
 *  − Entnahmen                  von Hand
 *  + Zinserträge                von Hand, sonst errechnet als Rest: Endbestand − Anfang − Zuführungen − Sonder + Entnahmen + Soli + KapESt
 *  − Solidaritätszuschlag       von Hand (auf die Zinsen einbehalten)
 *  − Kapitalertragsteuer        von Hand (auf die Zinsen einbehalten)
 *  = Endbestand 31.12.          von Hand (vom Kontoauszug); ohne Eingabe rechnerisch.
 *  Sind Zinsen und Endbestand beide von Hand, zeigt `differenz` (Endbestand − rechnerisch), ob die Werte zum Kontoauszug passen.
 *  Buchungen auf 1260/1261/1262 fließen nicht ein. `offen` = Rücklagen-Anteil laut Hausgeld-Soll, der im Jahr nicht gezahlt wurde. */
export async function ruecklageJahr(objektId: number, jahr: number, ab?: number): Promise<RuecklageJahr> {
  const { anfang: ueb, stichtag } = await basis(objektId);
  const start = `${jahr - 1}-12-31`, ende = `${jahr}-12-31`;
  const h = await auszugLesen(objektId, jahr);
  const leer = { zufuehrung: 0, zufuehrungIst: 0, sonder: 0, entnahme: 0, zinsen: 0, offen: 0 };
  const b = ende < stichtag ? leer : await bewegungen(objektId, stichtag > start ? stichtag : start, ende, stichtag);
  // Frühestes Jahr mit Daten (Hausgeld oder Eingaben), damit die Kette der Vorjahre endet
  const erstes = ab ?? Number((await db.select(`SELECT MIN(j) AS j FROM (
      SELECT CAST(substr(s.monat, 1, 4) AS INTEGER) AS j FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1 AND s.art = 'Hausgeld'
      UNION ALL SELECT jahr FROM ruecklage_auszug WHERE objekt_id = $1)`, [objektId]))[0]?.j ?? jahr);
  let anfangsbestand = 0, uebernahme = 0;
  if (h.anfang !== null) anfangsbestand = h.anfang;
  else if (stichtag > start && stichtag <= ende) uebernahme = ueb;
  else if (stichtag <= start && jahr - 1 >= erstes) anfangsbestand = (await ruecklageJahr(objektId, jahr - 1, erstes)).bestand;
  else if (stichtag <= start && stichtag !== '0000-00-00') anfangsbestand = ueb;
  const zufuehrungAuto = b.zufuehrungIst;
  const zufuehrungIst = h.zufuehrung ?? zufuehrungAuto;
  const sonder = h.sonder ?? 0, entnahme = h.entnahme ?? 0, soli = h.soli ?? 0, kapest = h.kapest ?? 0;
  const zinsenHand = h.zinsen != null;
  const ohneZinsen = r2(anfangsbestand + uebernahme + zufuehrungIst + sonder - entnahme - soli - kapest);
  const endeHand = h.ende !== null && h.endeDatum === ende ? h.ende : null;
  // Zinsen von Hand gehen fest ein; sonst sind sie der Rest bis zum Endbestand laut Kontoauszug (ohne Endbestand 0)
  const zinsen = zinsenHand ? (h.zinsen as number) : endeHand === null ? 0 : r2(endeHand - ohneZinsen);
  const rechnerisch = r2(ohneZinsen + (zinsenHand ? zinsen : 0));
  const bestand = endeHand ?? r2(ohneZinsen + zinsen);
  const differenz = zinsenHand && endeHand !== null ? r2(endeHand - rechnerisch) : null;
  const offen = b.offen;
  return { anfangsbestand, uebernahme, zufuehrung: b.zufuehrung, zufuehrungIst, zufuehrungAuto, sonder, entnahme, zinsen, zinsenHand, soli, kapest,
    bestand, bestandIst: bestand, offen, rechnerisch, endeHand, differenz, hand: h };
}

/** Rücklagen-Anteil je Einheit im Jahr: laut Hausgeld-Soll und davon gezahlt (wer zahlt, wer nicht) */
export async function ruecklageJeEinheit(objektId: number, jahr: number) {
  const r = await db.select(`SELECT e.id, e.nummer, e.lfd_nr,
        TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
          COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS name,
        SUM(h.davon_ruecklage) AS soll,
        SUM(CASE WHEN r.id IS NOT NULL
          THEN MIN(r.betrag, MAX(0.0, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = r.id AND b.datum <= $3), 0)))
          ELSE h.davon_ruecklage * MIN(1.0, MAX(0.0, COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id AND b.datum <= $3), 0)) / s.betrag) END) AS ist
      FROM sollstellungen s
      JOIN hausgeld h ON h.id = (SELECT h2.id FROM hausgeld h2 WHERE h2.einheit_id = s.einheit_id AND h2.gueltig_ab <= s.monat || '-01' ORDER BY h2.gueltig_ab DESC LIMIT 1)
      JOIN einheiten e ON e.id = s.einheit_id LEFT JOIN personen p ON p.id = s.person_id
      LEFT JOIN sollstellungen r ON r.id = (SELECT r2.id FROM sollstellungen r2 WHERE r2.einheit_id = s.einheit_id AND COALESCE(r2.person_id, 0) = COALESCE(s.person_id, 0)
        AND r2.monat = s.monat AND r2.art = 'Rücklage' AND r2.vertrag_id IS NULL AND r2.betrag > 0 LIMIT 1)
      WHERE s.art = 'Hausgeld' AND s.betrag > 0 AND e.objekt_id = $1 AND substr(s.monat, 1, 4) = $2
      GROUP BY e.id, s.person_id ORDER BY e.lfd_nr, e.nummer`, [objektId, String(jahr), `${jahr}-12-31`]);
  return r.map((x) => ({ einheit: String(x.nummer ?? ''), name: String(x.name || 'ohne Eigentümer'), soll: r2(Number(x.soll) || 0), ist: r2(Number(x.ist) || 0),
    offen: r2((Number(x.soll) || 0) - (Number(x.ist) || 0)) })).filter((x) => x.soll > 0.004 || x.ist > 0.004);
}

/** Rücklagenzuführung je Monat (1–12) eines Kalenderjahres laut Hausgeld-Soll */
export async function ruecklageMonate(objektId: number, jahr: number): Promise<number[]> {
  const r = await db.select(`SELECT CAST(substr(s.monat, 6, 2) AS INTEGER) AS m, COALESCE(SUM(h.davon_ruecklage), 0) AS x FROM sollstellungen s
      JOIN hausgeld h ON h.id = (SELECT h2.id FROM hausgeld h2 WHERE h2.einheit_id = s.einheit_id AND h2.gueltig_ab <= s.monat || '-01' ORDER BY h2.gueltig_ab DESC LIMIT 1)
      JOIN einheiten e ON e.id = s.einheit_id
      WHERE s.art = 'Hausgeld' AND e.objekt_id = $1 AND substr(s.monat, 1, 4) = $2 GROUP BY m`, [objektId, String(jahr)]);
  return Array.from({ length: 12 }, (_, i) => Number(r.find((y) => Number(y.m) === i + 1)?.x) || 0);
}

/** Entwicklung der Rücklage in einem beliebigen Zeitraum (von, bis inklusiv, JJJJ-MM-TT), z. B. für die Auswertung.
 *  Ganze Kalenderjahre (01.01. bis 31.12.) rechnen genau wie die Jahresabrechnung und die Rücklagen-Seite (ruecklageJahr, mit den Werten von Hand).
 *  Andere Zeiträume beginnen mit dem Anfangsbestand des Jahres laut ruecklageJahr und zählen dann die tatsächlich gezahlten Zuführungen
 *  (nach Zahltag) und die Buchungen auf 1260 bis 1262. */
export async function ruecklageZeitraum(objektId: number, von: string, bis: string) {
  const { anfang, stichtag } = await basis(objektId);
  const d = new Date(von + 'T12:00:00'); d.setDate(d.getDate() - 1);
  const vorTag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const j1 = Number(von.slice(0, 4)), j2 = Number(bis.slice(0, 4));
  if (von.endsWith('-01-01') && bis.endsWith('-12-31') && j2 >= j1 && j2 - j1 < 50) {
    const l: RuecklageJahr[] = [];
    for (let y = j1; y <= j2; y++) l.push(await ruecklageJahr(objektId, y));
    const s = (f: (x: RuecklageJahr) => number) => r2(l.reduce((a, x) => a + f(x), 0));
    return { vorTag, anfangsbestand: l[0].anfangsbestand, uebernahme: s((x) => x.uebernahme), zufuehrung: s((x) => x.zufuehrung), zufuehrungIst: s((x) => x.zufuehrungIst),
      sonder: s((x) => x.sonder), entnahme: s((x) => x.entnahme), zinsen: s((x) => x.zinsen), soli: s((x) => x.soli), kapest: s((x) => x.kapest),
      offen: l[l.length - 1].offen, bestand: l[l.length - 1].bestand };
  }
  const J = await ruecklageJahr(objektId, j1);
  const jahrStart = `${j1 - 1}-12-31`;
  // Stand am Vortag: Anfangsbestand des Jahres (+ Übernahme, wenn sie davor liegt) + Bewegungen vom 01.01. bis zum Vortag
  let anfangsbestand = r2(J.anfangsbestand + (stichtag > jahrStart && stichtag <= vorTag ? J.uebernahme : 0));
  if (vorTag > jahrStart && vorTag >= stichtag) {
    const v = await bewegungen(objektId, stichtag > jahrStart ? stichtag : jahrStart, vorTag, stichtag);
    anfangsbestand = r2(anfangsbestand + v.zufuehrungIst + v.sonder - v.entnahme + v.zinsen);
  }
  const uebernahme = stichtag > vorTag && stichtag <= bis ? anfang : 0;
  const b = bis < stichtag ? { zufuehrung: 0, zufuehrungIst: 0, sonder: 0, entnahme: 0, zinsen: 0, offen: 0 } : await bewegungen(objektId, stichtag > vorTag ? stichtag : vorTag, bis, stichtag);
  return { vorTag, anfangsbestand, uebernahme, ...b, soli: 0, kapest: 0, bestand: r2(anfangsbestand + uebernahme + b.zufuehrungIst + b.sonder - b.entnahme + b.zinsen) };
}

/* ---------- Rücklagenkonto laut Kontoauszug (Anfangs- und Endbestand von Hand je Jahr) ----------
   Anfangsbestand 01.01. und Endbestand (zum Datum des letzten Auszugs, am Jahresende 31.12.) werden von Hand vom Kontoauszug des Rücklagenkontos
   übernommen. Verglichen wird mit dem Stand laut Buchungen: tatsächlich eingezahlte Zuführungen + Sonderzuführungen − Entnahmen + Zinsen.
   Ist ein Anfangsbestand eingegeben, beginnt der Stand laut Buchungen damit (wie der Stand 01.01. bei Einnahmen & Ausgaben); die Differenz
   am Ende zeigt dann nur, was im Jahr auf dem Auszug steht, aber nicht gebucht ist (oder umgekehrt). */

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface RuecklageAuszug {
  anfang: number | null; anfangAuszug: string; ende: number | null; endeDatum: string; endeAuszug: string;
  // Bewegungen im Jahr von Hand (laut Kontoauszug), null = laut Buchungen. Entnahme als positiver Betrag.
  zufuehrung?: number | null; sonder?: number | null; entnahme?: number | null; zinsen?: number | null;
  // Auf die Zinsen einbehaltene Steuern (Abzug, positiver Betrag)
  soli?: number | null; kapest?: number | null;
}
export interface RuecklageJahr extends Bewegung {
  anfangsbestand: number; uebernahme: number; bestand: number; bestandIst: number; offen: number;
  rechnerisch: number;      // Anfang + Zuführungen + Sonder − Entnahmen − Soli − KapESt (+ Zinsen, wenn von Hand)
  endeHand: number | null;  // Endbestand 31.12. von Hand (Kontoauszug)
  zufuehrungAuto: number;   // gezahlter Rücklagen-Anteil laut Hausgeld-Buchungen (ohne Eingabe von Hand)
  zinsenHand: boolean;      // Zinserträge von Hand (sonst Rest)
  soli: number; kapest: number;
  differenz: number | null; // Endbestand laut Kontoauszug − rechnerisch, nur wenn Zinsen und Endbestand von Hand
  hand: RuecklageAuszug;
}
/** Felder der Rücklage, die von Hand eingegeben werden können */
export type RlFeld = 'anfang' | 'zufuehrung' | 'sonder' | 'entnahme' | 'zinsen' | 'soli' | 'kapest' | 'ende';
const BEWEGUNG: RlFeld[] = ['zufuehrung', 'sonder', 'entnahme', 'zinsen', 'soli', 'kapest'];
const zahlOderNull = (x: unknown) => (x == null ? null : r2(Number(x)));

export async function auszugLesen(objektId: number, jahr: number): Promise<RuecklageAuszug> {
  const r = (await db.select('SELECT * FROM ruecklage_auszug WHERE objekt_id = $1 AND jahr = $2', [objektId, jahr]))[0];
  return {
    anfang: r?.anfang == null ? null : r2(Number(r.anfang)), anfangAuszug: r?.anfang_auszug ?? '',
    ende: r?.ende == null ? null : r2(Number(r.ende)), endeDatum: r?.ende_datum ?? '', endeAuszug: r?.ende_auszug ?? '',
    zufuehrung: zahlOderNull(r?.zufuehrung), sonder: zahlOderNull(r?.sonder), entnahme: zahlOderNull(r?.entnahme), zinsen: zahlOderNull(r?.zinsen),
    soli: zahlOderNull(r?.soli), kapest: zahlOderNull(r?.kapest),
  };
}

export async function auszugSpeichern(objektId: number, jahr: number, a: RuecklageAuszug) {
  if (a.ende !== null && !a.endeDatum) throw new Error('Bitte das Datum des Endbestands angeben.');
  if (a.endeDatum && !a.endeDatum.startsWith(String(jahr))) throw new Error(`Das Datum des Endbestands muss im Jahr ${jahr} liegen.`);
  if ([a.anfang, a.ende].some((n) => n !== null && !Number.isFinite(n))) throw new Error('Ein Betrag ist keine Zahl.');
  if (a.anfang === null && a.ende === null) {
    await db.execute('UPDATE ruecklage_auszug SET anfang = NULL, anfang_auszug = NULL, ende = NULL, ende_datum = NULL, ende_auszug = NULL WHERE objekt_id = $1 AND jahr = $2', [objektId, jahr]);
    await leereZeileLoeschen(objektId, jahr); return;
  }
  await db.execute(`INSERT INTO ruecklage_auszug (objekt_id, jahr, anfang, anfang_auszug, ende, ende_datum, ende_auszug, erfasst_am)
      VALUES ($1, $2, $3, $4, $5, $6, $7, datetime('now', 'localtime'))
    ON CONFLICT (objekt_id, jahr) DO UPDATE SET anfang = excluded.anfang, anfang_auszug = excluded.anfang_auszug, ende = excluded.ende,
      ende_datum = excluded.ende_datum, ende_auszug = excluded.ende_auszug, erfasst_am = excluded.erfasst_am`,
  [objektId, jahr, a.anfang === null ? null : r2(a.anfang), a.anfangAuszug || null, a.ende === null ? null : r2(a.ende), a.ende === null ? null : a.endeDatum, a.endeAuszug || null]);
}

async function leereZeileLoeschen(objektId: number, jahr: number) {
  await db.execute(`DELETE FROM ruecklage_auszug WHERE objekt_id = $1 AND jahr = $2 AND anfang IS NULL AND ende IS NULL
    AND zufuehrung IS NULL AND sonder IS NULL AND entnahme IS NULL AND zinsen IS NULL AND soli IS NULL AND kapest IS NULL`, [objektId, jahr]);
}

/** Einen Wert der Rücklage von Hand speichern (null = wieder laut Buchungen). Entnahmen, Soli und Kapitalertragsteuer zählen immer als Abgang (Betrag ohne Vorzeichen),
 *  der Endbestand gilt zum 31.12. des Jahres. */
export async function feldSpeichern(objektId: number, jahr: number, feld: RlFeld, wert: number | null) {
  if (!['anfang', 'ende', ...BEWEGUNG].includes(feld)) throw new Error(`Unbekanntes Feld ${feld}.`);
  if (wert !== null && !Number.isFinite(wert)) throw new Error('Der Betrag ist keine Zahl. Bitte z. B. 5.000,00 eingeben.');
  const w = wert === null ? null : r2(['entnahme', 'soli', 'kapest'].includes(feld) ? Math.abs(wert) : wert);
  await db.execute(`INSERT INTO ruecklage_auszug (objekt_id, jahr, erfasst_am) VALUES ($1, $2, datetime('now', 'localtime')) ON CONFLICT (objekt_id, jahr) DO NOTHING`, [objektId, jahr]);
  if (feld === 'ende') await db.execute(`UPDATE ruecklage_auszug SET ende = $1, ende_datum = $2, erfasst_am = datetime('now', 'localtime') WHERE objekt_id = $3 AND jahr = $4`,
    [w, w === null ? null : `${jahr}-12-31`, objektId, jahr]);
  else await db.execute(`UPDATE ruecklage_auszug SET ${feld} = $1, erfasst_am = datetime('now', 'localtime') WHERE objekt_id = $2 AND jahr = $3`, [w, objektId, jahr]);
  await leereZeileLoeschen(objektId, jahr);
}

/** Tatsächlicher Stand der Rücklage (gezahlte Zuführungen) am Stichtag bis, ohne Eingaben laut Kontoauszug */
export async function ruecklageIstStand(objektId: number, bis: string): Promise<number> {
  const { anfang, stichtag } = await basis(objektId);
  if (bis < stichtag) return 0;
  const b = await bewegungen(objektId, stichtag, bis);
  return r2(anfang + b.zufuehrungIst + b.sonder - b.entnahme + b.zinsen);
}

/** Bankkonto der Liegenschaft, das nach Rücklagenkonto heißt (für Vorschläge aus den Kontoumsätzen und offene Umsätze) */
export async function ruecklagenBankkonto(objektId: number) {
  const k = await db.select('SELECT * FROM bankkonten WHERE objekt_id = $1 ORDER BY id', [objektId]);
  return k.find((x) => /r(ü|ue)cklage|erhaltungsr/i.test(`${x.name ?? ''}`)) ?? null;
}

/** Übersicht je Jahr: Anfangs- und Endbestand, Zinsen (errechnet) und ob der Endbestand vom Kontoauszug stammt */
export async function ruecklageJahre(objektId: number, bisJahr: number, anzahl = 5) {
  const r = [];
  for (let y = bisJahr - anzahl + 1; y <= bisJahr; y++) {
    const g = await ruecklageJahr(objektId, y);
    r.push({ jahr: y, anfang: r2(g.anfangsbestand + g.uebernahme), ende: g.bestand, auszug: g.endeHand !== null, zinsen: g.zinsen });
  }
  return r;
}


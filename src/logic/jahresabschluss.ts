// Jahresabschluss-Checkliste je Liegenschaft und Jahr. Die Ampel prüft NEOSS selbst; Schritte ohne (vollständige) automatische
// Prüfung lassen sich von Hand abhaken (mit Datum und Name). Ein abgehakter Schritt gilt als erledigt.
import { db, mehrplatz, type Row } from '../db';
import { abschlussLaden, type AbschlussArt } from './abschluss';
import { BJ } from './buchung';
import { guvUeberleitung, type GuvUeberleitung } from './guvUeberleitung';
import { kontoabgleich } from './kontoabgleich';
import { ruecklageAbgleich, ruecklageJahr } from './ruecklage';
import { eigeneSchluessel } from './verteilung';
import { zahlungenOhnePosten } from './zahlungenOhnePosten';

const r2 = (n: number) => Math.round(n * 100) / 100;
const eurT = (n: number) => n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const dT = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10).split('-').reverse().join('.') : d ?? '');

export type Ampel = 'gruen' | 'gelb' | 'rot' | 'grau';
/** Zeile der Beschreibung; wichtig = fett (das ist der Grund für Gelb oder Rot) */
export interface Zeile { text: string; wichtig?: boolean }
export interface Schritt {
  nr: number; key: string; titel: string; ampel: Ampel; zeilen: Zeile[];
  /** Darf von Hand abgehakt werden */
  hand: boolean;
  haken: { am: string; von: string } | null;
  /** Unterseite der Liegenschaft (z. B. „bank“) oder „ueberleitung“ (Karte auf derselben Seite) */
  ziel?: { text: string; slug: string };
  erledigt: boolean;
}
export interface Checkliste { schritte: Schritt[]; erledigt: number; ueberleitung: GuvUeberleitung; bereit: boolean }

export async function hakenSetzen(objekt: number, jahr: number, schritt: string, an: boolean) {
  if (!an) { await db.execute('DELETE FROM jahresabschluss_haken WHERE objekt_id = $1 AND jahr = $2 AND schritt = $3', [objekt, jahr, schritt]); return; }
  const ich = mehrplatz.benutzer()?.name
    ?? (await db.select(`SELECT wert FROM einstellungen WHERE schluessel = 'chat_name'`).catch(() => []))[0]?.wert ?? '';
  await db.execute(`INSERT INTO jahresabschluss_haken (objekt_id, jahr, schritt, am, von) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (objekt_id, jahr, schritt) DO UPDATE SET am = excluded.am, von = excluded.von`, [objekt, jahr, schritt, new Date().toISOString().slice(0, 10), ich || null]);
}

export async function checkliste(objekt: number, jahr: number): Promise<Checkliste> {
  const o = (await db.select('SELECT * FROM objekte WHERE id = $1', [objekt]))[0] ?? {};
  const weg = o.verwaltungsart === 'WEG';
  const art: AbschlussArt = weg ? 'WEG' : 'Nebenkosten';
  const von = `${jahr}-01-01`, bis = `${jahr}-12-31`;
  const haken: Row[] = await db.select('SELECT * FROM jahresabschluss_haken WHERE objekt_id = $1 AND jahr = $2', [objekt, jahr]);
  const schritte: Omit<Schritt, 'nr' | 'haken' | 'erledigt'>[] = [];

  // 1. Bankstände
  {
    const kl = await kontoabgleich(objekt, jahr);
    const z: Zeile[] = [];
    let ampel: Ampel = kl.length ? 'gruen' : 'gelb';
    if (!kl.length) z.push({ text: 'Für diese Liegenschaft ist kein Bankkonto angelegt.', wichtig: true });
    for (const k of kl) {
      if (k.auszug === null) { if (ampel === 'gruen') ampel = 'gelb'; z.push({ text: `${k.name}: errechnet ${eurT(k.ende)}, Kontostand laut Auszug zum 31.12. noch nicht eingetragen`, wichtig: true }); }
      else if (Math.abs(k.differenz ?? 0) >= 0.005) { ampel = 'rot'; z.push({ text: `${k.name}: errechnet ${eurT(k.ende)}, laut Auszug ${eurT(k.auszug)}, Differenz ${eurT(k.differenz ?? 0)}`, wichtig: true }); }
      else z.push({ text: `${k.name}: ${eurT(k.ende)} = Kontoauszug ✓` });
    }
    if (weg) {
      const ra = await ruecklageAbgleich(objekt, jahr);
      if (ra.endeDiff !== null && Math.abs(ra.endeDiff) >= 0.005) { ampel = 'rot'; z.push({ text: `Rücklage laut Auszug ${eurT(ra.auszug.ende ?? 0)}, laut Buchungen ${eurT(ra.endeBuchungen)}, Differenz ${eurT(ra.endeDiff)}`, wichtig: true }); }
      else if (ra.endeDiff !== null) z.push({ text: `Rücklage: ${eurT(ra.auszug.ende ?? 0)} = Kontoauszug ✓` });
    }
    schritte.push({ key: 'bank', titel: 'Bankstände zum 31.12. abgeglichen', ampel, zeilen: z, hand: true, ziel: { text: 'Kontoabgleich', slug: 'bank' } });
  }

  // 2. Offene und ignorierte Kontoumsätze
  {
    const r = (await db.select(`SELECT SUM(u.status = 'offen') AS offen, COALESCE(SUM(CASE WHEN u.status = 'offen' THEN u.betrag END), 0) AS so,
        SUM(u.status = 'ignoriert') AS ign, COALESCE(SUM(CASE WHEN u.status = 'ignoriert' THEN u.betrag END), 0) AS si
      FROM bankumsaetze u JOIN bankkonten k ON k.id = u.bankkonto_id WHERE k.objekt_id = $1 AND u.datum BETWEEN $2 AND $3`, [objekt, von, bis]))[0] ?? {};
    const offen = Number(r.offen) || 0, ign = Number(r.ign) || 0;
    const z: Zeile[] = [{ text: `${offen} offen${offen ? ` (zusammen ${eurT(Number(r.so))}), bitte buchen` : ''}`, wichtig: offen > 0 },
      { text: ign ? `${ign} im Reiter „Ignoriert“ (zusammen ${eurT(Number(r.si))}). Bitte buchen oder bewusst so lassen und abhaken.` : '0 im Reiter „Ignoriert“', wichtig: ign > 0 }];
    schritte.push({ key: 'umsaetze', titel: 'Keine offenen oder ignorierten Kontoumsätze', ampel: offen ? 'rot' : ign ? 'gelb' : 'gruen', zeilen: z, hand: true, ziel: { text: 'Bank & Zuordnung', slug: 'bank' } });
  }

  // 3. Jede Zahlung gebucht
  {
    const ohne = (await db.select(`SELECT COUNT(*) AS n, COALESCE(SUM(r.betrag), 0) AS s FROM rechnungen r WHERE r.objekt_id = $1 AND r.bezahlt_am BETWEEN $2 AND $3
      AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.rechnung_id = r.id)`, [objekt, von, bis]))[0] ?? {};
    const unbez = (await db.select(`SELECT COUNT(*) AS n, COALESCE(SUM(r.betrag), 0) AS s FROM rechnungen r WHERE r.objekt_id = $1 AND r.bezahlt_am IS NULL AND r.datum BETWEEN $2 AND $3
      AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.rechnung_id = r.id)`, [objekt, von, bis]))[0] ?? {};
    const jan = Number((await db.select(`SELECT COUNT(*) AS n FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND b.betrag < 0 AND k.art = 'Aufwand' AND b.datum BETWEEN $2 AND $3 AND b.jahr IS NULL`, [objekt, `${jahr + 1}-01-01`, `${jahr + 1}-01-31`]))[0]?.n ?? 0);
    const n = Number(ohne.n) || 0, u = Number(unbez.n) || 0;
    const z: Zeile[] = [n ? { text: `${n === 1 ? '1 Rechnung ist als bezahlt markiert, hat' : `${n} Rechnungen sind als bezahlt markiert, haben`} aber keine Buchung (${eurT(Number(ohne.s))})`, wichtig: true } : { text: 'Jede bezahlte Rechnung hat eine Buchung ✓' }];
    if (u) z.push({ text: `${u} ${u === 1 ? 'Rechnung' : 'Rechnungen'} aus ${jahr} sind noch nicht bezahlt (${eurT(Number(unbez.s))})${weg ? ', sie zählen erst im Jahr der Zahlung' : ''}.`, wichtig: !weg });
    if (jan) z.push({ text: `${jan} ${jan === 1 ? 'Ausgabe' : 'Ausgaben'} im Januar ${jahr + 1} ohne „für Jahr“. Prüfen, ob sie für ${jahr} sind.`, wichtig: true });
    schritte.push({ key: 'rechnungen', titel: 'Jede bezahlte Rechnung hat eine Buchung', ampel: n ? 'rot' : (jan || (!weg && u)) ? 'gelb' : 'gruen', zeilen: z, hand: true, ziel: { text: 'Einnahmen & Ausgaben', slug: 'buchungen' } });
  }

  // 4. Hausgeld bzw. Miete zugeordnet
  {
    const arten = weg ? `('Hausgeld', 'Rücklage')` : `('Kaltmiete', 'NK', 'HK', 'USt')`;
    const r = (await db.select(`SELECT COUNT(*) AS n, COALESCE(SUM(s.betrag), 0) AS soll,
        COALESCE(SUM((SELECT COALESCE(SUM(b.betrag), 0) FROM buchungen b WHERE b.sollstellung_id = s.id)), 0) AS ist
      FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1 AND s.art IN ${arten} AND substr(s.monat, 1, 4) = $2`, [objekt, String(jahr)]))[0] ?? {};
    const ohne = await zahlungenOhnePosten(objekt, jahr);
    const wort = weg ? 'Hausgeld' : 'Miet';
    const z: Zeile[] = [Number(r.n) ? { text: `${wort}-Sollstellungen ${jahr} angelegt ✓` } : { text: `Für ${jahr} gibt es keine ${wort}-Sollstellungen.`, wichtig: true }];
    if (ohne.length) z.push({ text: `${ohne.length} ${ohne.length === 1 ? 'Zahlung' : 'Zahlungen'} ohne offenen Posten (${eurT(ohne.reduce((a, x) => a + x.betrag, 0))})`, wichtig: true });
    const rest = r2(Number(r.soll) - Number(r.ist));
    if (Math.abs(rest) >= 0.005) z.push({ text: `${rest > 0 ? 'Rückstände' : 'Überzahlungen'} ${jahr}: ${eurT(Math.abs(rest))} (nur zur Info)` });
    schritte.push({ key: 'hausgeld', titel: weg ? 'Hausgeld vollständig zugeordnet' : 'Mieten vollständig zugeordnet', ampel: !Number(r.n) ? 'rot' : ohne.length ? 'gelb' : 'gruen', zeilen: z, hand: true, ziel: { text: 'Offene Posten', slug: 'offene-posten' } });
  }

  // 5. Verteilschlüssel und Direktkosten (nur von Hand)
  {
    const eigene = (await eigeneSchluessel(objekt, jahr)).size;
    const direkt = Number((await db.select(`SELECT COUNT(DISTINCT b.buchungskonto_id) AS n FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND b.einheit_id IS NOT NULL AND k.art = 'Aufwand' AND ${BJ('b')} = $2`, [objekt, jahr]))[0]?.n ?? 0);
    schritte.push({ key: 'verteilung', titel: weg ? 'Verteilschlüssel und Direktkosten geprüft' : 'Umlageschlüssel und Direktkosten geprüft', ampel: 'gelb', hand: true,
      zeilen: [{ text: `${eigene} Konten mit eigenem Schlüssel, ${direkt} Konten mit direkt einer Einheit zugeordneten Kosten. Bitte in der Abrechnung je Konto den Schlüssel prüfen und dann abhaken.` }],
      ziel: { text: 'Umlageschlüssel', slug: 'schluessel' } });
  }

  // 6. Rücklage getrennt (nur WEG)
  if (weg) {
    const rl = await ruecklageJahr(objekt, jahr);
    const z: Zeile[] = [{ text: `Zuführung ${eurT(rl.zufuehrung)}, Zinsen ${eurT(rl.zinsen)}, Entnahmen ${eurT(rl.entnahme)}${rl.sonder ? `, Sonderzuführungen ${eurT(rl.sonder)}` : ''} (Konten 1260–1262)` }];
    let ampel: Ampel = 'gruen';
    if (rl.entnahme > 0.005) {
      const b = await db.select(`SELECT nummer, datum, betreff FROM beschluesse WHERE objekt_id = $1 AND datum BETWEEN $2 AND $3
        AND (betreff LIKE '%cklage%' OR betreff LIKE '%ntnahme%' OR notiz LIKE '%cklage%') ORDER BY datum`, [objekt, `${jahr - 1}-01-01`, bis]);
      if (b.length) z.push({ text: `Beschluss zur Rücklage: ${b.map((x) => `${x.nummer ?? ''} ${dT(x.datum)} ${x.betreff}`.trim()).join('; ')} ✓` });
      else { ampel = 'gelb'; z.push({ text: `Entnahme ${eurT(rl.entnahme)} gebucht, aber kein Beschluss ${jahr - 1}/${jahr} zur Rücklage gefunden`, wichtig: true }); }
    }
    if (Math.abs(rl.offen) >= 0.005) { if (ampel === 'gruen') ampel = 'gelb'; z.push({ text: `Rücklage laut Wirtschaftsplan noch nicht eingezahlt: ${eurT(rl.offen)}`, wichtig: true }); }
    schritte.push({ key: 'ruecklage', titel: 'Rücklage getrennt gebucht', ampel, zeilen: z, hand: true, ziel: { text: 'Beschlüsse', slug: 'beschluesse' } });
  }

  // 7. Erstattungen
  {
    const k = async (nr: string) => Number((await db.select(`SELECT COALESCE(SUM(b.betrag), 0) AS s FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND k.nummer = $2 AND ${BJ('b')} = $3`, [objekt, nr, jahr]))[0]?.s ?? 0);
    const schaden = r2(-(await k('1500'))), erst = r2(await k('1501'));
    const z: Zeile[] = [];
    let ampel: Ampel = 'gruen';
    if (Math.abs(schaden) < 0.005 && Math.abs(erst) < 0.005) z.push({ text: `Keine Versicherungsschäden ${jahr} gebucht.` });
    else {
      z.push({ text: `Versicherungsschäden (1500): ${eurT(schaden)} · Erstattungen (1501): ${eurT(erst)}${erst > 0.005 ? ' ✓' : ''}` });
      if (schaden > 0.005 && erst < 0.005) { ampel = 'gelb'; z.push({ text: 'Schäden gebucht, aber noch keine Erstattung. Ist die Versicherung schon gezahlt?', wichtig: true }); }
    }
    schritte.push({ key: 'erstattungen', titel: 'Erstattungen gebucht', ampel, zeilen: z, hand: true, ziel: { text: 'Einnahmen & Ausgaben', slug: 'buchungen' } });
  }

  // 8. GuV-Abstimmung
  const ue = await guvUeberleitung(objekt, jahr);
  {
    const rest = r2(Math.abs(ue.ausgaben.rest) + Math.abs(ue.einnahmen.rest));
    const z: Zeile[] = [rest >= 0.005 ? { text: `Nicht erklärter Rest: ${eurT(rest)}`, wichtig: true } : { text: 'Alle Differenzen haben einen Grund, Rest 0,00 € ✓' }];
    if (ue.zuKlaeren) z.push({ text: `${ue.zuKlaeren} ${ue.zuKlaeren === 1 ? 'Grund ist' : 'Gründe sind'} „zu klären“ (siehe Überleitung)`, wichtig: true });
    schritte.push({ key: 'guv', titel: 'GuV mit Abrechnung abgestimmt', ampel: rest >= 0.005 ? 'rot' : ue.zuKlaeren ? 'gelb' : 'gruen', zeilen: z, hand: true, ziel: { text: 'Überleitung öffnen', slug: 'ueberleitung' } });
  }

  const liste: Schritt[] = schritte.map((s, i) => {
    const h = haken.find((x) => x.schritt === s.key);
    return { ...s, nr: i + 1, haken: h ? { am: String(h.am), von: String(h.von ?? '') } : null, erledigt: s.ampel === 'gruen' || !!h };
  });
  const bereit = liste.every((s) => s.erledigt);
  // Letzter Schritt: abschließen
  const ab = await abschlussLaden(objekt, jahr, art);
  liste.push({ nr: liste.length + 1, key: 'abschluss', titel: weg ? 'Abrechnung abschließen und PDFs erzeugen' : 'Nebenkostenabrechnung abschließen und Eigentümerabrechnung erzeugen', hand: false, haken: null,
    ...(weg ? {} : { ziel: { text: 'Nebenkostenabrechnung', slug: 'nebenkosten' } }),
    ampel: ab ? 'gruen' : bereit ? 'gelb' : 'grau', erledigt: !!ab,
    zeilen: [{ text: ab ? `Abgeschlossen am ${dT(ab.abgeschlossen_am)} ✓` : bereit ? weg ? 'Alle Schritte erledigt. Du kannst jetzt unten abschließen.' : 'Alle Schritte erledigt. Du kannst jetzt abschließen.' : `Erst abschließen, wenn die Schritte 1 bis ${liste.length} grün oder abgehakt sind.` }] });
  return { schritte: liste, erledigt: liste.filter((s) => s.erledigt).length, ueberleitung: ue, bereit };
}

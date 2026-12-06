// Überleitung GuV → Abrechnung je Liegenschaft und Jahr.
//
// Die Auswertung (GuV) und die Abrechnung rechnen bewusst verschieden:
//   GuV:        alle Buchungen mit Buchungsdatum 01.01.–31.12., je Konto saldiert; Plus = Ertrag, Minus = Aufwand.
//               WEG ohne Rücklagenkonten 1260–1262, Hausgeld (1010) ohne Rücklagenanteil. Nur Konten mit EÜR-Häkchen.
//   Abrechnung: Ausgaben je Konto nach Buchungsjahr („für Jahr“), dazu Rechnungen ohne Buchung und angepasste Beträge;
//               Erträge auf Kostenkonten mindern die Kosten. WEG: Entnahme aus der Rücklage (1261) ist eine Kostenzeile,
//               Einnahmen = Zahlungseingänge laut Bank, Vorschüsse = Hausgeld-Soll ohne Rücklage.
//               Mietverwaltung: Einnahmen = Einnahmekonten nach Buchungsjahr.
// Jede Differenz wird in Gründe zerlegt. Die Summe der Gründe ist genau die Differenz; was übrig bleibt, steht als „nicht erklärt“.
import { db, type Row } from '../db';
import { BJ } from './buchung';
import { ruecklageZeitraum } from './ruecklage';
import { kostenErmitteln, nutzerErmitteln, type Nutzer } from './verteilung';

const r2 = (n: number) => Math.round(n * 100) / 100;
const RL = ['1260', '1261', '1262'];
const NICHT_IN_WEG_ABRECHNUNG = ['1260', '1262', '1601', '1602'];

export interface UePosten { datum?: string; text: string; konto: string; betrag: number }
export interface UeGrund {
  schluessel: string; text: string;
  /** erwartet = gewollter Unterschied; klaeren = meist fehlt eine Buchung oder Zuordnung */
  art: 'erwartet' | 'klaeren';
  betrag: number; posten: UePosten[];
}
export interface UeTeil { von: number; nach: number; gruende: UeGrund[]; rest: number }
export interface GuvUeberleitung {
  weg: boolean; jahr: number;
  ausgaben: UeTeil;   // Aufwendungen GuV → Ausgaben gesamt laut Abrechnung
  einnahmen: UeTeil;  // Erträge GuV → Einnahmen laut Abrechnung (WEG: Zahlungseingänge)
  /** nur WEG: Hausgeld laut GuV (ohne Rücklagenanteil) → Vorschüsse der Einzelabrechnungen */
  hausgeld?: { ist: number; soll: number; ruecklage: number; vorschuss: number; differenz: number };
  guvErgebnis: number; abrErgebnis: number;
  zuKlaeren: number;
}

const TEXT: Record<string, [string, 'erwartet' | 'klaeren']> = {
  entnahme: ['Entnahme aus der Rücklage (1261): in der GuV nicht enthalten, in der Abrechnung Kostenzeile', 'erwartet'],
  erstattung: ['Erträge auf Kostenkonten (z. B. Versicherungserstattung): in der GuV als Ertrag, in der Abrechnung von den Kosten abgezogen', 'erwartet'],
  jahrNachher: ['Jahreszuordnung: im Folgejahr bezahlt, aber für dieses Jahr gebucht („für Jahr“)', 'erwartet'],
  jahrVorher: ['Jahreszuordnung: in diesem Jahr bezahlt, aber für ein anderes Jahr gebucht', 'erwartet'],
  rechnungen: ['Rechnungen ohne Buchung (zählen nur in der Abrechnung)', 'klaeren'],
  anpassung: ['„Gesamtkosten anpassen“ oder „aus der Abrechnung nehmen“ (gilt nur in der Abrechnung)', 'erwartet'],
  nurGuv: ['In der GuV als Aufwand, in der Abrechnung nicht bei den Ausgaben', 'erwartet'],
  rlAnteil: ['Rücklagenanteil im Hausgeld: die GuV zieht ihn ab, die Zahlungseingänge enthalten ihn', 'erwartet'],
  ruecklage: ['Eingänge auf Rücklagenkonten (1260–1262): in der GuV nicht enthalten', 'erwartet'],
  ohneEuer: ['Eingänge auf Konten ohne EÜR-Häkchen (z. B. Kaution, Geldtransit)', 'erwartet'],
  verrechnet: ['Eingänge auf Kostenkonten (z. B. Gutschriften): in der GuV mit den Kosten verrechnet', 'erwartet'],
  ausgabenVerrechnet: ['Ausgaben auf Einnahmekonten (z. B. Rückbuchungen): in der GuV von den Erträgen abgezogen', 'erwartet'],
  ohneBank: ['Einnahmen ohne Kontoumsatz (z. B. „Als bezahlt buchen“ oder bar): nur in der GuV', 'klaeren'],
  ohneKonto: ['Zahlungen ohne Buchungskonto: nur in der GuV', 'klaeren'],
  offen: ['Zahlungseingänge noch ohne Zuordnung (unter „Bank & Zuordnung“)', 'klaeren'],
  nurGuvEin: ['In der GuV als Ertrag, in der Abrechnung nicht bei den Einnahmen', 'erwartet'],
  jahrEin: ['Jahreszuordnung der Einnahmen (Buchungsdatum gegen „für Jahr“)', 'erwartet'],
  einMinus: ['Einnahmekonten mit Minus: in der GuV als Aufwand', 'erwartet'],
};
const REIHE = Object.keys(TEXT);

class Sammler {
  m = new Map<string, UeGrund>();
  add(s: string, betrag: number, p?: UePosten) {
    if (Math.abs(betrag) < 0.005 && !p) return;
    const g = this.m.get(s) ?? { schluessel: s, text: TEXT[s][0], art: TEXT[s][1], betrag: 0, posten: [] };
    g.betrag = r2(g.betrag + betrag);
    if (p && Math.abs(p.betrag) >= 0.005) g.posten.push({ ...p, betrag: r2(p.betrag) });
    this.m.set(s, g);
  }
  liste() { return [...this.m.values()].filter((g) => Math.abs(g.betrag) >= 0.005).sort((a, b) => REIHE.indexOf(a.schluessel) - REIHE.indexOf(b.schluessel)); }
}

/** Rücklagenanteil im Hausgeld-Soll je Nutzer (Monate des Eigentümers), Hausgeld-Soll und -Ist – wie in der WEG-Jahresabrechnung */
export async function hausgeldVorschuesse(jahr: number, nutzer: Nutzer[]): Promise<Map<string, { soll: number; ist: number; ruecklage: number; vorschuss: number }>> {
  const hg = await db.select(`SELECT s.person_id, s.einheit_id, SUM(s.betrag) AS soll,
      SUM(COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0)) AS ist
    FROM sollstellungen s WHERE s.art IN ('Hausgeld', 'Rücklage') AND substr(s.monat, 1, 4) = $1 GROUP BY s.person_id, s.einheit_id`, [String(jahr)]);
  const saetze = await db.select('SELECT * FROM hausgeld ORDER BY gueltig_ab');
  // Tatsächlich gestellte Hausgeld-/Rücklage-Posten je Monat: Rücklage wird nur dort abgezogen, wo auch Hausgeld gefordert wurde
  const gestellt = await db.select(`SELECT person_id, einheit_id, monat, art, SUM(betrag) AS betrag FROM sollstellungen
    WHERE art IN ('Hausgeld', 'Rücklage') AND vertrag_id IS NULL AND substr(monat, 1, 4) = $1 GROUP BY person_id, einheit_id, monat, art`, [String(jahr)]);
  const out = new Map<string, { soll: number; ist: number; ruecklage: number; vorschuss: number }>();
  for (const n of nutzer) {
    const x = hg.find((y) => y.person_id === n.person_id && y.einheit_id === n.einheit_id) ?? { soll: 0, ist: 0 };
    let rs = 0;
    for (let m = 1; m <= 12; m++) {
      const monat = `${jahr}-${String(m).padStart(2, '0')}`, tag1 = `${monat}-01`;
      if (tag1 < n.von.slice(0, 8) + '01' || tag1 > n.bis) continue;
      const g = gestellt.filter((y) => y.monat === monat && y.einheit_id === n.einheit_id && y.person_id === n.person_id);
      const eigen = g.find((y) => y.art === 'Rücklage');
      if (eigen) { rs += Number(eigen.betrag) || 0; continue; }   // getrennt gestellt
      if (!g.some((y) => y.art === 'Hausgeld')) continue;           // kein Hausgeld gefordert, also auch keine Rücklage abziehen
      const s = [...saetze].reverse().find((h) => h.einheit_id === n.einheit_id && h.gueltig_ab <= tag1);
      rs += Math.min(Number(s?.davon_ruecklage) || 0, Number(g.find((y) => y.art === 'Hausgeld')?.betrag) || 0);
    }
    out.set(n.key, { soll: r2(Number(x.soll)), ist: r2(Number(x.ist)), ruecklage: r2(rs), vorschuss: r2(Number(x.soll) - rs) });
  }
  return out;
}

export async function guvUeberleitung(objekt: number, jahr: number): Promise<GuvUeberleitung> {
  const o = (await db.select('SELECT verwaltungsart FROM objekte WHERE id = $1', [objekt]))[0];
  const weg = o?.verwaltungsart === 'WEG';
  const von = `${jahr}-01-01`, bis = `${jahr}-12-31`;

  // Alle Buchungen, die in der GuV (Buchungsdatum im Jahr) oder in der Abrechnung (Buchungsjahr) zählen könnten
  const buch: Row[] = await db.select(`SELECT b.id, b.datum, b.betrag, b.text, b.bankumsatz_id, b.buchungskonto_id AS kid, ${BJ('b')} AS bj,
      k.nummer, k.name, k.art, COALESCE(k.euer, 1) AS euer
    FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id
    WHERE b.objekt_id = $1 AND (b.datum BETWEEN $2 AND $3 OR ${BJ('b')} = $4) ORDER BY b.datum, b.id`, [objekt, von, bis, jahr]);
  const imJahr = (b: Row) => String(b.datum) >= von && String(b.datum) <= bis;
  const kontoText = (b: Row) => (b.nummer ? `${b.nummer} ${b.name}` : 'ohne Konto');

  // GuV wie unter „Auswertung (GuV)“ für 01.01.–31.12.
  const inGuv = (b: Row) => b.kid == null || (Number(b.euer) === 1 && (weg ? !RL.includes(String(b.nummer)) : b.art !== 'Eigentümer'));
  type K = { kid: number | null; nummer: string | null; name: string; art: string; euer: number; x: number; bj: number; bankPos: number; neg: number; posOhne: number; guv: boolean };
  const konten = new Map<string, K>();
  const kon = (b: Row): K => {
    const key = String(b.kid ?? 'ohne');
    let k = konten.get(key);
    if (!k) { k = { kid: b.kid ?? null, nummer: b.nummer ?? null, name: b.name ?? 'ohne Konto', art: b.art ?? '', euer: Number(b.euer), x: 0, bj: 0, bankPos: 0, neg: 0, posOhne: 0, guv: inGuv(b) }; konten.set(key, k); }
    return k;
  };
  for (const b of buch) {
    const k = kon(b), v = Number(b.betrag);
    if (imJahr(b)) {
      k.x += v;
      if (v > 0 && b.bankumsatz_id != null) k.bankPos += v;
      else if (v > 0) k.posOhne += v;
      else k.neg += v;
    }
    if (Number(b.bj) === jahr) k.bj += v;
  }
  let rlZahlung = 0;
  const h1010 = [...konten.values()].find((k) => k.nummer === '1010');
  if (weg && h1010) {
    const rl = await ruecklageZeitraum(objekt, von, bis).catch(() => null);
    rlZahlung = rl ? Math.min(Math.max(0, h1010.x), rl.zufuehrung) : 0;
  }
  const guvWert = (k: K) => (!k.guv ? 0 : k.nummer === '1010' && weg ? k.x - rlZahlung : k.x);
  const sE = r2([...konten.values()].reduce((a, k) => a + Math.max(0, guvWert(k)), 0));
  const sA = r2([...konten.values()].reduce((a, k) => a + Math.max(0, -guvWert(k)), 0));

  // Abrechnung: Ausgaben je Konto
  const pos = (await kostenErmitteln(objekt, jahr, false, weg ? { nurBezahlt: true } : {})).filter((p) => p.euer !== false && (!weg || !NICHT_IN_WEG_ABRECHNUNG.includes(p.nummer)));
  const K = r2(pos.reduce((a, p) => a + p.betrag, 0));
  const rech: Row[] = await db.select(`SELECT r.id, r.datum, r.bezahlt_am, r.betrag, r.rechnungsnr, r.buchungskonto_id AS kid, COALESCE(f.name, '') AS firma, k.nummer, k.name
    FROM rechnungen r LEFT JOIN firmen f ON f.id = r.firma_id LEFT JOIN buchungskonten k ON k.id = r.buchungskonto_id
    WHERE r.objekt_id = $1 AND ${weg ? 'r.bezahlt_am' : 'COALESCE(r.bezahlt_am, r.datum)'} BETWEEN $2 AND $3
      AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.rechnung_id = r.id) ORDER BY r.datum, r.id`, [objekt, von, bis]);
  const anp: Row[] = await db.select('SELECT a.buchungskonto_id AS kid, a.grund, a.ausgeschlossen FROM abrechnung_betraege a WHERE a.objekt_id = $1 AND a.jahr = $2', [objekt, jahr]);
  const kontenInfo: Row[] = await db.select('SELECT id, nummer, name, art, COALESCE(euer, 1) AS euer FROM buchungskonten');
  const geeignet = (kid: number | null) => {
    const k = kontenInfo.find((y) => y.id === kid);
    return !!k && (k.art === 'Aufwand' || k.art === 'Ertrag') && Number(k.euer) === 1 && (!weg || !NICHT_IN_WEG_ABRECHNUNG.includes(String(k.nummer)));
  };

  const a = new Sammler();
  const ids = new Set<string>([...konten.keys(), ...pos.map((p) => String(p.konto_id)), ...rech.filter((r) => r.kid != null).map((r) => String(r.kid)), ...anp.map((x) => String(x.kid))]);
  for (const key of ids) {
    const k = konten.get(key);
    const kid = key === 'ohne' ? null : Number(key);
    const info = kontenInfo.find((y) => y.id === kid);
    const kt = info ? `${info.nummer} ${info.name}` : 'ohne Konto';
    const x = k ? guvWert(k) : 0;
    const Kc = pos.find((p) => p.konto_id === kid)?.betrag ?? 0;
    if (weg && info?.nummer === '1261') { a.add('entnahme', Kc, { text: kt, konto: kt, betrag: Kc }); continue; }
    if (!geeignet(kid)) { if (x < 0) a.add('nurGuv', x, { text: kt, konto: kt, betrag: x }); continue; }
    // x + K = (x − ΣBJ) + Rechnungen + Anpassung
    for (const b of buch.filter((y) => String(y.kid ?? 'ohne') === key)) {
      const inJ = imJahr(b), fuer = Number(b.bj) === jahr;
      const p = { datum: String(b.datum), text: String(b.text ?? ''), konto: kontoText(b) };
      if (inJ && !fuer) a.add('jahrVorher', Number(b.betrag), { ...p, betrag: Number(b.betrag) });
      if (!inJ && fuer) a.add('jahrNachher', -Number(b.betrag), { ...p, betrag: -Number(b.betrag) });
    }
    let rc = 0;
    for (const r of rech.filter((y) => y.kid === kid)) {
      rc += Number(r.betrag);
      a.add('rechnungen', Number(r.betrag), { datum: String(r.bezahlt_am ?? r.datum), text: [r.firma, r.rechnungsnr ? `Nr. ${r.rechnungsnr}` : ''].filter(Boolean).join(' · ') || `Rechnung ${r.id}`, konto: kt, betrag: Number(r.betrag) });
    }
    const gebucht = -(k?.bj ?? 0) + rc;
    const ad = r2(Kc - gebucht);
    if (Math.abs(ad) >= 0.005) {
      const g = anp.find((y) => y.kid === kid);
      a.add('anpassung', ad, { text: g && Number(g.ausgeschlossen) ? 'aus der Abrechnung genommen' : g?.grund ? `Grund: ${g.grund}` : 'angepasst', konto: kt, betrag: ad });
    }
    if (x > 0) a.add('erstattung', -x, { text: kt, konto: kt, betrag: -x });
  }
  const ausGr = a.liste();
  const ausgaben: UeTeil = { von: sA, nach: K, gruende: ausGr, rest: r2(K - sA - ausGr.reduce((s, g) => s + g.betrag, 0)) };

  // Einnahmen
  const e = new Sammler();
  let E = 0;
  if (weg) {
    // Abrechnung: Zahlungseingänge laut Bank je Konto und Eingänge ohne Zuordnung
    const einSumme = r2([...konten.values()].filter((k) => k.kid != null).reduce((s, k) => s + k.bankPos, 0));
    const zahlungsEin = r2(Number((await db.select(`SELECT COALESCE(SUM(u.betrag), 0) AS s FROM bankumsaetze u JOIN bankkonten k ON k.id = u.bankkonto_id
      WHERE k.objekt_id = $1 AND u.betrag > 0 AND u.datum BETWEEN $2 AND $3 AND (k.saldo_datum IS NULL OR u.datum > k.saldo_datum)`, [objekt, von, bis]))[0]?.s ?? 0));
    const einOffen = zahlungsEin - einSumme > 0.005 ? r2(zahlungsEin - einSumme) : 0;
    E = r2(einSumme + einOffen);
    for (const k of konten.values()) {
      const kt = k.nummer ? `${k.nummer} ${k.name}` : 'ohne Konto';
      if (k.kid == null) { if (k.x > 0) e.add('ohneKonto', -k.x, { text: kt, konto: kt, betrag: -k.x }); continue; }
      if (RL.includes(String(k.nummer))) { e.add('ruecklage', k.bankPos, { text: kt, konto: kt, betrag: k.bankPos }); continue; }
      if (k.euer !== 1) { e.add('ohneEuer', k.bankPos, { text: kt, konto: kt, betrag: k.bankPos }); continue; }
      if (k.nummer === '1010') { const d = Math.max(0, k.x) - Math.max(0, guvWert(k)); e.add('rlAnteil', d, { text: kt, konto: kt, betrag: d }); }
      if (k.x <= 0) { e.add('verrechnet', k.bankPos, { text: kt, konto: kt, betrag: k.bankPos }); continue; }
      e.add('ausgabenVerrechnet', -k.neg, { text: kt, konto: kt, betrag: -k.neg });
      e.add('ohneBank', -k.posOhne, { text: kt, konto: kt, betrag: -k.posOhne });
    }
    e.add('offen', einOffen);
    for (const b of buch.filter((y) => imJahr(y) && Number(y.betrag) > 0 && y.bankumsatz_id == null && y.kid != null && Number(y.euer) === 1 && !RL.includes(String(y.nummer)))) {
      const k = konten.get(String(b.kid));
      if (k && k.x > 0) e.m.get('ohneBank')?.posten.push({ datum: String(b.datum), text: String(b.text ?? ''), konto: kontoText(b), betrag: -Number(b.betrag) });
    }
  } else {
    for (const k of konten.values()) {
      const kt = k.nummer ? `${k.nummer} ${k.name}` : 'ohne Konto';
      const x = guvWert(k);
      if (k.art === 'Einnahme' && k.euer === 1 && k.kid != null) {
        E += k.bj;
        e.add('jahrEin', k.bj - k.x);
        if (k.x < 0) e.add('einMinus', k.x, { text: kt, konto: kt, betrag: k.x });
        continue;
      }
      if (x <= 0) continue;
      if (k.kid == null) e.add('ohneKonto', -x, { text: kt, konto: kt, betrag: -x });
      else if (geeignet(k.kid)) e.add('erstattung', -x, { text: kt, konto: kt, betrag: -x });
      else e.add('nurGuvEin', -x, { text: kt, konto: kt, betrag: -x });
    }
    for (const b of buch.filter((y) => y.art === 'Einnahme' && Number(y.euer) === 1)) {
      const inJ = imJahr(b), fuer = Number(b.bj) === jahr;
      if (inJ !== fuer) e.m.get('jahrEin')?.posten.push({ datum: String(b.datum), text: String(b.text ?? ''), konto: kontoText(b), betrag: r2(fuer ? Number(b.betrag) : -Number(b.betrag)) });
    }
    E = r2(E);
  }
  const einGr = e.liste();
  const einnahmen: UeTeil = { von: sE, nach: E, gruende: einGr, rest: r2(E - sE - einGr.reduce((s, g) => s + g.betrag, 0)) };

  let hausgeld: GuvUeberleitung['hausgeld'];
  let abrErgebnis = r2(E - K);
  if (weg) {
    const { nutzer } = await nutzerErmitteln(objekt, jahr, 'Eigentümer');
    const v = [...(await hausgeldVorschuesse(jahr, nutzer)).values()];
    const soll = r2(v.reduce((s, x) => s + x.soll, 0)), ruecklage = r2(v.reduce((s, x) => s + x.ruecklage, 0)), vorschuss = r2(v.reduce((s, x) => s + x.vorschuss, 0));
    const ist = h1010 ? r2(guvWert(h1010)) : 0;
    hausgeld = { ist, soll, ruecklage, vorschuss, differenz: r2(vorschuss - ist) };
    abrErgebnis = r2(vorschuss - K);
  }
  const zuKlaeren = [...ausGr, ...einGr].filter((g) => g.art === 'klaeren').length;
  return { weg, jahr, ausgaben, einnahmen, hausgeld, guvErgebnis: r2(sE - sA), abrErgebnis, zuKlaeren };
}

// WEG-Jahresabrechnung (Gesamtabrechnung, Einzelabrechnungen, Vermögensbericht)
// und jährliche Eigentümerabrechnung für die Mietverwaltung.
import { Fragment, useEffect, useState } from 'react';
import { BJ } from '../logic/buchung';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { db, type Row } from '../db';
import { wid } from '../db/labels';
import { AbrechnungsUebersicht } from '../components/AbrechnungsUebersicht';
import { SchluesselWahl, schluesselText } from '../components/SchluesselWahl';
import { AbschlussKarte } from '../components/AbschlussKarte';
import { AbschlussListe } from '../components/AbschlussListe';
import { KontoabgleichKarte } from '../components/KontoabgleichKarte';
import { ZahlungenOhnePostenKarte } from '../components/ZahlungenOhnePostenKarte';
import { ZahljahrKarte } from '../components/ZahljahrKarte';
import { zahlungenOhnePosten, type ZahlungOhnePosten } from '../logic/zahlungenOhnePosten';
import { handzahlungenDatieren, spaeteHandzahlungen } from '../logic/soll';
import { kontoabgleich } from '../logic/kontoabgleich';
import { bankStart } from '../logic/kontostart';
import { gruendeText, kontoentwicklung, type Kontoentwicklung } from '../logic/kontoentwicklung';
import { useObjektKontext } from '../logic/objektKontext';
import { eur, farbe, num, datum } from '../components/EntityTable';
import { direktHinweis, eigeneSchluessel, kostenErmitteln, nichtVerteilteKosten, nutzerErmitteln, tageImJahr, verteilen, zeileTeile, type Ergebnis, type Position, type Teil } from '../logic/verteilung';
import { Brief, EIGENTUEMER_HINWEIS, GRUEN, HINWEIS_35A_VERMIETER, ROT, absender, dDatum, eigentuemerGruppen, geld, saldoZelle } from '../lib/pdf';
import { oeffnen, speichern } from '../lib/dateien';
import { WerteJeEinheit } from '../components/WerteJeEinheit';
import { feldSpeichern, ruecklageJahr, type RlFeld, type RuecklageAuszug } from '../logic/ruecklage';
import { RlEingabe } from '../components/RlEingabe';
import { vermoegenHandLesen, vermoegenHandSpeichern } from '../logic/vermoegenHand';
import { HEIZ_HINWEIS, heizkostenOhneMessung, nkBerechnen } from '../logic/nebenkosten';
import { JahrWahl } from '../components/DatumFeld';
import { RueckgaengigKnoepfe, useRueckgaengig } from '../components/Rueckgaengig';

// Zuführung (1260) und Zinsen (1262) sind keine Kosten. Die Entnahme (1261) zählt wie jedes Konto mit EÜR-Häkchen:
// Sie steht als Zeile bei den nicht umlagefähigen Kosten und mindert die Summe (gegen die daraus bezahlten Rechnungen).
const RUECKLAGE = ['1260', '1262'];
// Nachzahlungen und Erstattungen aus der Abrechnung des Vorjahres sind keine Kosten des Jahres und werden nicht verteilt
const VORJAHRESABRECHNUNG = ['1601', '1602'];
const HEIZ_KONTO = '1200';
const r2 = (n: number) => Math.round(n * 100) / 100;

function useObjekte(art: 'WEG' | 'Mietverwaltung') {
  const fix = useObjektKontext();
  const [objekte, setObjekte] = useState<Row[]>([]);
  const [objekt, setObjekt] = useState<number | ''>(fix?.id ?? '');
  useEffect(() => {
    db.select(fix ? 'SELECT * FROM objekte WHERE id = $1' : 'SELECT * FROM objekte WHERE verwaltungsart = $1 ORDER BY name', [fix ? fix.id : art])
      .then((o) => { setObjekte(o); if (o.length && !fix) setObjekt(o[0].id); });
  }, []);
  return { objekte, objekt, setObjekt, o: objekte.find((x) => x.id === objekt) };
}

function Kopf({ titel, text, objekte, objekt, setObjekt, jahr, setJahr, children }: any) {
  const fix = useObjektKontext();
  return (
    <>
      <div className="page-head"><h1>{titel}</h1><p className="muted">{text}</p></div>
      <section className="card row">
        {!fix && <select style={{ width: 300 }} value={objekt} onChange={(e) => setObjekt(Number(e.target.value))}>
          {objekte.map((o: Row) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>}
        <label className="inline">Jahr <JahrWahl value={jahr} onChange={setJahr} /></label>
        <span className="grow" />
        {children}
      </section>
    </>
  );
}

/* =================== WEG-Jahresabrechnung =================== */

const teilSchluessel = (t: Teil) => `${t.zeile.pos.konto_id}|${t.direkt ? 'd' : 'g'}`;

/** Anteile des Vorjahres je Eigentümer und Einheit („einheit|person“) und Kostenzeile; nur wer das ganze Vorjahr Eigentümer war */
async function vorjahrAnteile(objektId: number, jahr: number): Promise<Record<string, Record<string, number>>> {
  try {
    const { einheiten, nutzer } = await nutzerErmitteln(objektId, jahr, 'Eigentümer');
    if (!nutzer.length) return {};
    const eigene = await eigeneSchluessel(objektId, jahr);
    const h = await db.select(`SELECT h.* FROM heizkosten_ergebnisse h JOIN einheiten e ON e.id = h.einheit_id WHERE e.objekt_id = $1 AND h.jahr = $2`, [objektId, jahr]);
    const messdienst = Object.fromEntries(h.map((x) => [x.einheit_id, Number(x.heizkosten) + Number(x.warmwasser)]));
    const v = await db.select(`SELECT v.* FROM verbrauch v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = $1 AND v.jahr = $2`, [objektId, jahr]);
    const verbrauch = Object.fromEntries(v.map((x) => [`${x.einheit_id}-${x.buchungskonto_id}`, Number(x.menge)]));
    const p = (await kostenErmitteln(objektId, jahr, false, { nurBezahlt: true }))
      .filter((x) => !RUECKLAGE.includes(x.nummer) && !VORJAHRESABRECHNUNG.includes(x.nummer))
      .map((x) => ({ ...x, schluessel: x.nummer === HEIZ_KONTO && h.length ? 'Messdienst' as const : eigene.has(x.konto_id) ? x.schluessel : 'MEA' as const }));
    if (!p.length) return {};
    const aus: Record<string, Record<string, number>> = {};
    for (const r of verteilen(jahr, einheiten, nutzer, p, { verbrauch, messdienst })) {
      if (r.nutzer.tage < tageImJahr(jahr)) continue;
      const m = aus[`${r.nutzer.einheit_id}|${r.nutzer.person_id}`] ??= {};
      for (const t of r.zeilen.flatMap((z) => zeileTeile(z).teile)) m[teilSchluessel(t)] = r2((m[teilSchluessel(t)] ?? 0) + t.betrag);
    }
    return aus;
  } catch { return {}; }
}

interface Einzel extends Ergebnis { soll: number; ist: number; ruecklageSoll: number; vorschuss: number; spitze: number; rueckstand: number;
  /** Zahlungsstand (Wunsch 16.12.2026): Hausgeld ohne Monat (Guthaben), gezahlt gesamt, Soll − gezahlt (> 0 Rückstand, < 0 mehr gezahlt) und Endbetrag = Spitze + Zahlungsstand */
  ohneMonat: number; gezahlt: number; zahlstand: number; endbetrag: number;
  mieter?: { name: string; kosten: number; vz: number; saldo: number; ueberEigentuemer: boolean } }


const OHNE_EIGENTUEMER = 'Für diese Liegenschaft ist kein Eigentümer eingetragen. Bitte beim Objekt den Eigentümer eintragen, sonst hat die Abrechnung keine Anschrift.';
export function WegAbrechnungPage() {
  const { objekte, objekt, setObjekt, o } = useObjekte('WEG');
  const [jahr, setJahr] = useState(new Date().getFullYear() - 1);
  const [pos, setPos] = useState<Position[]>([]);
  const [erg, setErg] = useState<Einzel[]>([]);
  const [verm, setVerm] = useState<Row>({});
  const ueberzahlt: Row[] = ((verm.opKonten ?? []) as Row[]).filter((z) => Number(z.saldo) < -0.005);
  const [info, setInfo] = useState('');
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [stand, setStand] = useState(0);
  const [zu, setZu] = useState<Row | null>(null);
  const [werteFehlen, setWerteFehlen] = useState('');
  const [heizOhne, setHeizOhne] = useState(false);
  const [ohnePosten, setOhnePosten] = useState<ZahlungOhnePosten[]>([]);
  const [spaet, setSpaet] = useState<Row[]>([]);
  const [vorjahr, setVorjahr] = useState<Record<string, Record<string, number>>>({});
  const nichtVerteilt = nichtVerteilteKosten(pos, erg);
  const rueck = useRueckgaengig(objekt, jahr);
  const anteile = (kontoId: number) => {
    const m: Record<number, number> = {};
    for (const r of erg) for (const z of r.zeilen) if (z.pos.konto_id === kontoId) m[r.nutzer.einheit_id] = (m[r.nutzer.einheit_id] ?? 0) + z.betrag;
    return m;
  };

  async function rechnen() {
    if (objekt === '') return;
    await rueck.merken();   // Änderung seit der letzten Berechnung als Schritt für „Rückgängig“ merken
    const { einheiten, nutzer } = await nutzerErmitteln(Number(objekt), jahr, 'Eigentümer');
    setEinheiten(einheiten);
    const eigene = await eigeneSchluessel(Number(objekt), jahr);
    const h = await db.select(`SELECT h.* FROM heizkosten_ergebnisse h JOIN einheiten e ON e.id = h.einheit_id WHERE e.objekt_id = $1 AND h.jahr = $2`, [objekt, jahr]);
    const messdienst = Object.fromEntries(h.map((x) => [x.einheit_id, Number(x.heizkosten) + Number(x.warmwasser)]));
    const v = await db.select(`SELECT v.* FROM verbrauch v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = $1 AND v.jahr = $2`, [objekt, jahr]);
    const verbrauch = Object.fromEntries(v.map((x) => [`${x.einheit_id}-${x.buchungskonto_id}`, Number(x.menge)]));
    // In der WEG gilt MEA, solange für das Objekt kein eigener Schlüssel eingestellt ist
    // Abflussprinzip: nur im Jahr bezahlte Ausgaben; offene Rechnungen stehen im Vermögensbericht
    const p = (await kostenErmitteln(Number(objekt), jahr, false, { nurBezahlt: true }))
      .filter((x) => !RUECKLAGE.includes(x.nummer) && !VORJAHRESABRECHNUNG.includes(x.nummer))
      .map((x) => ({ ...x, schluessel: x.nummer === HEIZ_KONTO && h.length ? 'Messdienst' as const : eigene.has(x.konto_id) ? x.schluessel : 'MEA' as const }));
    setPos(p);
    setHeizOhne(heizkostenOhneMessung(p, eigene));
    // Für den Abschluss: Konten mit Verbrauch/manueller Verteilung, für die Werte fehlen oder nicht aufgehen
    setWerteFehlen(p.filter((x) => x.schluessel === 'Verbrauch' || x.schluessel === 'Summe').filter((x) => {
      const w = v.filter((y) => y.buchungskonto_id === x.konto_id);
      return !w.length || (x.schluessel === 'Summe' && Math.abs(w.reduce((a, y) => a + Number(y.menge), 0) - x.betrag) > 0.005);
    }).map((x) => `${x.nummer} ${x.name}`).join(', '));
    const hg = await db.select(`SELECT s.person_id, s.einheit_id, SUM(s.betrag) AS soll,
        SUM(COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id), 0)) AS ist
      FROM sollstellungen s WHERE s.art IN ('Hausgeld', 'Rücklage') AND substr(s.monat, 1, 4) = $1 GROUP BY s.person_id, s.einheit_id`, [String(jahr)]);
    const saetze = await db.select('SELECT * FROM hausgeld ORDER BY gueltig_ab');
    // Tatsächlich gestellte Hausgeld-/Rücklage-Posten je Monat: Rücklage wird nur dort abgezogen, wo auch Hausgeld gefordert wurde
    const gestellt = await db.select(`SELECT person_id, einheit_id, monat, art, SUM(betrag) AS betrag FROM sollstellungen
      WHERE art IN ('Hausgeld', 'Rücklage') AND vertrag_id IS NULL AND substr(monat, 1, 4) = $1 GROUP BY person_id, einheit_id, monat, art`, [String(jahr)]);
    // Vermietete Einheiten: Nebenkostenabrechnung der Mieter (umlagefähige Kosten gegen deren Vorauszahlungen)
    const nk = (await nkBerechnen(Number(objekt), jahr)).erg.filter((x) => x.nutzer.art === 'Mieter');
    // Hausgeld ohne Monat (Überzahlung / Guthaben oder ohne gewählten Monat gebucht) im Jahr: zählt im Zahlungsstand als gezahlt
    const ohneM = await db.select(`SELECT b.einheit_id, b.datum, b.betrag FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id JOIN einheiten e ON e.id = b.einheit_id
      WHERE e.objekt_id = $1 AND k.nummer = '1010' AND b.betrag > 0 AND b.rechnung_id IS NULL
        AND (b.sollstellung_id IS NULL OR NOT EXISTS (SELECT 1 FROM sollstellungen s0 WHERE s0.id = b.sollstellung_id))
        AND COALESCE(b.jahr, CAST(substr(b.datum, 1, 4) AS INTEGER)) = $2`, [objekt, jahr]);
    const res = verteilen(jahr, einheiten, nutzer, p, { verbrauch, messdienst }).map((r): Einzel => {
      const x = hg.find((y) => y.person_id === r.nutzer.person_id && y.einheit_id === r.nutzer.einheit_id) ?? { soll: 0, ist: 0 };
      // Rücklagenanteil im Hausgeld (Soll) für die Monate des Eigentümers
      let rs = 0;
      for (let m = 1; m <= 12; m++) {
        const monat = `${jahr}-${String(m).padStart(2, '0')}`, tag1 = `${monat}-01`;
        if (tag1 < r.nutzer.von.slice(0, 8) + '01' || tag1 > r.nutzer.bis) continue;
        const g = gestellt.filter((y) => y.monat === monat && y.einheit_id === r.nutzer.einheit_id && y.person_id === r.nutzer.person_id);
        const eigen = g.find((y) => y.art === 'Rücklage');
        if (eigen) { rs += Number(eigen.betrag) || 0; continue; }   // getrennt gestellt
        if (!g.some((y) => y.art === 'Hausgeld')) continue;           // kein Hausgeld gefordert, also auch keine Rücklage abziehen
        const s = [...saetze].reverse().find((h) => h.einheit_id === r.nutzer.einheit_id && h.gueltig_ab <= tag1);
        rs += Math.min(Number(s?.davon_ruecklage) || 0, Number(g.find((y) => y.art === 'Hausgeld')?.betrag) || 0);
      }
      const vorschuss = r2(Number(x.soll) - rs);
      const m = nk.filter((y) => y.nutzer.einheit_id === r.nutzer.einheit_id);
      const mieter = m.length ? { name: m.map((y) => y.nutzer.name).join(', '), kosten: r2(m.reduce((a, y) => a + y.summe, 0)), vz: r2(m.reduce((a, y) => a + y.vz, 0)),
        saldo: r2(m.reduce((a, y) => a + y.saldo, 0)), ueberEigentuemer: m.some((y) => y.ueberEigentuemer) } : undefined;
      const ohneMonat = r2(ohneM.filter((y) => y.einheit_id === r.nutzer.einheit_id && String(y.datum) >= String(r.nutzer.von).slice(0, 10) && String(y.datum).slice(0, 10) <= String(r.nutzer.bis).slice(0, 10))
        .reduce((a, y) => a + Number(y.betrag), 0));
      const gezahlt = r2(Number(x.ist) + ohneMonat), zahlstand = r2(Number(x.soll) - gezahlt), spitze = r2(r.summe - vorschuss);
      return { ...r, mieter, soll: r2(Number(x.soll)), ist: r2(Number(x.ist)), ruecklageSoll: r2(rs), vorschuss, spitze, rueckstand: r2(Number(x.soll) - Number(x.ist)),
        ohneMonat, gezahlt, zahlstand, endbetrag: r2(spitze + zahlstand) };
    });
    setErg(res);
    setVorjahr(await vorjahrAnteile(Number(objekt), jahr - 1));
    // Vermögensbericht
    const ende = `${jahr}-12-31`;
    const rl = await ruecklageJahr(Number(objekt), jahr);
    const zufJahr = rl.zufuehrung || res.reduce((a, r) => a + r.ruecklageSoll, 0);
    const banken = await db.select(`SELECT b.*, b.anfangssaldo + COALESCE((SELECT SUM(u.betrag) FROM bankumsaetze u WHERE u.bankkonto_id = b.id
      AND u.datum <= $2 AND (b.saldo_datum IS NULL OR u.datum > b.saldo_datum)), 0) AS saldo FROM bankkonten b WHERE b.objekt_id = $1`, [objekt, ende]);
    // Offene Posten zum Stichtag: Soll bis 31.12. fällig, Zahlungen bis 31.12. gebucht. Je Eigentümer und Einheit saldiert,
    // damit Forderungen (zu wenig gezahlt) und Guthaben (zu viel gezahlt) getrennt ausgewiesen werden.
    const posten = await db.select(`SELECT s.id, s.person_id, s.einheit_id, s.monat, s.art, s.betrag, s.faellig, e.nummer AS einheit,
        COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id AND b.datum <= $2), 0) AS bezahlt,
        TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
          COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS name
      FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id LEFT JOIN personen p ON p.id = s.person_id
      WHERE e.objekt_id = $1 AND s.faellig <= $2 AND s.vertrag_id IS NULL ORDER BY e.lfd_nr, e.nummer, s.faellig, s.id`, [objekt, ende]);
    const konten: Row[] = [];
    for (const x of posten) {
      const k = `${x.person_id}|${x.einheit_id}`;
      let z = konten.find((y) => y.key === k);
      if (!z) { z = { key: k, name: x.name || 'ohne Eigentümer', einheit: x.einheit, soll: 0, ist: 0, posten: [] }; konten.push(z); }
      z.soll += Number(x.betrag); z.ist += Number(x.bezahlt); z.posten.push(x);
    }
    // Zahlungen ohne offenen Posten (Überzahlung oder frei auf Hausgeld gebucht) dem Eigentümer der Einheit am Zahltag zurechnen.
    // Ohne Einheit erscheinen sie als Guthaben „ohne Zuordnung“, damit kein Geld aus dem Bericht verschwindet.
    const ueber = await db.select(`SELECT b.betrag, b.datum, b.einheit_id, COALESCE(e.nummer, '–') AS einheit FROM buchungen b LEFT JOIN einheiten e ON e.id = b.einheit_id
      LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND b.sollstellung_id IS NULL AND b.rechnung_id IS NULL AND b.bankumsatz_id IS NOT NULL AND b.betrag > 0
        AND (b.text LIKE 'Überzahlung%' OR k.nummer = '1010') AND b.datum <= $2`, [objekt, ende]);
    for (const x of ueber) {
      if (!x.einheit_id) {
        let z = konten.find((y) => y.key === 'ohne');
        if (!z) { z = { key: 'ohne', name: 'Zahlung ohne Einheit/Eigentümer (siehe „Zahlungen ohne offenen Posten“)', einheit: '–', soll: 0, ist: 0, posten: [] }; konten.push(z); }
        z.ist += Number(x.betrag);
        continue;
      }
      const ei = (await db.select(`SELECT ei.person_id, TRIM(COALESCE(p.firma, '') || CASE WHEN p.firma IS NOT NULL AND p.nachname IS NOT NULL THEN ', ' ELSE '' END ||
          COALESCE(p.nachname, '') || CASE WHEN p.vorname IS NOT NULL THEN ', ' || p.vorname ELSE '' END) AS name
        FROM eigentum ei JOIN personen p ON p.id = ei.person_id WHERE ei.einheit_id = $1 AND (ei.von IS NULL OR ei.von <= $2) AND (ei.bis IS NULL OR ei.bis >= $2)
        ORDER BY ei.anteil DESC LIMIT 1`, [x.einheit_id, x.datum]))[0];
      const k = `${ei?.person_id ?? null}|${x.einheit_id}`;
      let z = konten.find((y) => y.key === k);
      if (!z) { z = { key: k, name: ei?.name || 'ohne Eigentümer', einheit: x.einheit, soll: 0, ist: 0, posten: [] }; konten.push(z); }
      z.ist += Number(x.betrag);
    }
    for (const z of konten) { z.soll = r2(z.soll); z.ist = r2(z.ist); z.saldo = r2(z.soll - z.ist); }
    const offen = konten.filter((z) => Math.abs(z.saldo) > 0.005);
    // Offene Rechnungen zum 31.12. (Verbindlichkeiten): Rechnungsdatum bis Jahresende, bis dahin nicht bezahlt
    const offeneRechnungen = await db.select(`SELECT r.id, r.datum, r.betrag, r.rechnungsnr, f.name AS firma, k.nummer, k.name AS konto FROM rechnungen r
        LEFT JOIN firmen f ON f.id = r.firma_id LEFT JOIN buchungskonten k ON k.id = r.buchungskonto_id
      WHERE r.objekt_id = $1 AND r.datum <= $2 AND (r.bezahlt_am IS NULL OR r.bezahlt_am > $2) ORDER BY r.datum, r.id`, [objekt, ende]);
    const hgImJahr = posten.filter((x) => (x.art === 'Hausgeld' || x.art === 'Rücklage') && String(x.monat).startsWith(String(jahr))).length;
    // Einnahmen des Jahres (Zahlungseingänge laut Bank, nach Buchungskonto) und Entwicklung der Bankkonten 01.01. bis 31.12.
    const anfang = `${jahr}-01-01`;
    const einnahmen = await db.select(`SELECT k.nummer, k.name, SUM(b.betrag) AS betrag FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND b.bankumsatz_id IS NOT NULL AND b.betrag > 0 AND b.datum BETWEEN $2 AND $3 GROUP BY k.id ORDER BY k.nummer`, [objekt, anfang, ende]);
    const entwicklung = await db.select(`SELECT b.id, b.name, b.iban, b.saldo_datum,
        b.anfangssaldo + COALESCE((SELECT SUM(u.betrag) FROM bankumsaetze u WHERE u.bankkonto_id = b.id AND u.datum < $2 AND (b.saldo_datum IS NULL OR u.datum > b.saldo_datum)), 0) AS start,
        COALESCE((SELECT SUM(u.betrag) FROM bankumsaetze u WHERE u.bankkonto_id = b.id AND u.betrag > 0 AND u.datum BETWEEN $2 AND $3 AND (b.saldo_datum IS NULL OR u.datum > b.saldo_datum)), 0) AS ein,
        COALESCE((SELECT SUM(u.betrag) FROM bankumsaetze u WHERE u.bankkonto_id = b.id AND u.betrag < 0 AND u.datum BETWEEN $2 AND $3 AND (b.saldo_datum IS NULL OR u.datum > b.saldo_datum)), 0) AS aus
      FROM bankkonten b WHERE b.objekt_id = $1 ORDER BY b.id`, [objekt, anfang, ende]);
    // Stand 01.01. wie unter „Einnahmen & Ausgaben“ und im Kontoabgleich: mit dem Stand von Hand, wenn er für die Bank gilt
    for (const b of entwicklung) b.start = await bankStart(b, anfang);
    for (const b of banken) { const e = entwicklung.find((x) => x.id === b.id); if (e) b.saldo = r2(Number(e.start) + Number(e.ein) + Number(e.aus)); }
    const zahlungsEin = r2(entwicklung.reduce((a, b) => a + Number(b.ein), 0));
    const einSumme = r2(einnahmen.reduce((a, x) => a + Number(x.betrag), 0));
    setOhnePosten(await zahlungenOhnePosten(Number(objekt), jahr));
    setSpaet(await spaeteHandzahlungen(Number(objekt), jahr));
    // Werte von Hand im Vermögensbericht (leer = wie berechnet)
    const vh = await vermoegenHandLesen(Number(objekt), jahr);
    for (const b of banken) if (vh[`bank:${b.id}`] !== undefined) { b.saldoBerechnet = b.saldo; b.saldo = vh[`bank:${b.id}`]; }
    const rlSoll = vh.rl_soll ?? r2(rl.bestand + rl.offen), rlIst = vh.rl_ist ?? rl.bestand;
    const rlOffen = vh.rl_offen ?? (vh.rl_soll !== undefined || vh.rl_ist !== undefined ? r2(rlSoll - rlIst) : rl.offen);
    const ford = r2(offen.filter((z) => z.saldo > 0).reduce((a, z) => a + z.saldo, 0)), guth = r2(offen.filter((z) => z.saldo < 0).reduce((a, z) => a - z.saldo, 0));
    const verb = r2(offeneRechnungen.reduce((a: number, x: Row) => a + Number(x.betrag), 0));
    setVerm({ vh, rlSoll, einnahmen, einSumme, einOffen: zahlungsEin - einSumme > 0.005 ? r2(zahlungsEin - einSumme) : 0, entwicklung, ruecklage: rl.bestand, ruecklageIst: rlIst, ruecklageOffen: rlOffen, zufIstJahr: vh.zuf_ist ?? rl.zufuehrungIst, zufJahr, sonderJahr: rl.sonder, entnahmeJahr: rl.entnahme, zinsJahr: rl.zinsen, zinsHand: rl.zinsenHand, soliJahr: rl.soli, kapestJahr: rl.kapest, rlZuf: rl.zufuehrungIst, rlZufHand: rl.hand.zufuehrung != null, rlDifferenz: rl.differenz, rlStart: rl.anfangsbestand + rl.uebernahme, rlHand: rl.hand, rlEndeHand: rl.endeHand, rlRechnerisch: rl.rechnerisch, rlKonto: rl.hand, banken,
      forderungen: vh.forderungen ?? ford, guthaben: vh.guthaben ?? guth,
      opKonten: offen, hgImJahr, offeneRechnungen, verbindlichkeiten: vh.verbindlichkeiten ?? verb });
  }
  useEffect(() => { if (jahr >= 1900 && jahr <= 2200) rechnen(); }, [objekt, jahr]);

  /** Rücklage: Kontostand 01.01. und 31.12. (wie eingetragen bzw. laut Kontoauszug, sonst rechnerisch); Veränderung = 31.12. − 01.01. */
  const rlWerte = () => {
    const st = r2(verm.rlStart ?? 0), en = r2(verm.ruecklage ?? 0);
    return { st, en, d: r2(en - st), stAuszug: (verm.rlKonto as RuecklageAuszug | undefined)?.anfang != null, enAuszug: verm.rlEndeHand != null };
  };

  /** Alle Schreiben erzeugen: einzeln ablegen oder (Vorschau) zusammen in einem PDF zurückgeben */
  async function erzeugen(vorschau: { entwurf: boolean } | null): Promise<Uint8Array | null> {
    if (!o) return null;
    const abs = await absender();
    const ordner = [o.name, 'WEG-Jahresabrechnung', String(jahr)];
    const gesamt = vorschau ? new Brief(abs) : null;
    const brief = () => (gesamt ? gesamt.neuerBrief() : new Brief(abs));
    // Gesamtabrechnung und Vermögensbericht
    const g = brief();
    g.kopf([`Wohnungseigentümergemeinschaft ${o.name.replace(/^WEG\s+/i, '')}`, o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')], new Date().toISOString().slice(0, 10));
    g.betreff(`Gesamtabrechnung ${jahr} (Wirtschaftsjahr 01.01.–31.12.${jahr})`);
    const pU = pos.filter((p) => p.umlagefaehig), pN = pos.filter((p) => !p.umlagefaehig);
    const sum = (l: Position[]) => l.reduce((a, p) => a + p.betrag, 0);
    if (pU.length) g.tabelle(['Konto', 'Umlagefähige Kosten', 'Schlüssel', 'Betrag'], pU.map((p) => [p.nummer, p.name, p.schluessel, geld(p.betrag)]),
      [['', 'Summe umlagefähige Kosten', '', geld(sum(pU))]], 3);
    if (pN.length) g.tabelle(['Konto', 'Nicht umlagefähige Kosten', 'Schlüssel', 'Betrag'], pN.map((p) => [p.nummer, p.name, p.schluessel, geld(p.betrag)]),
      [['', 'Summe nicht umlagefähige Kosten', '', geld(sum(pN))]], 3);
    g.tabelle(['', 'Betrag'], [['Umlagefähige Kosten', geld(sum(pU))], ['Nicht umlagefähige Kosten', geld(sum(pN))]], [['Summe Ausgaben gesamt', geld(sum(pos))]]);
    const einZ: Row[] = verm.einnahmen ?? [];
    if (einZ.length || verm.einOffen) g.tabelle(['Konto', `Einnahmen ${jahr} (Zahlungseingänge)`, 'Betrag'], [
      ...einZ.map((x) => [x.nummer, x.name, geld(Number(x.betrag))]),
      ...(verm.einOffen ? [['', 'Zahlungseingänge noch ohne Zuordnung', geld(verm.einOffen)]] : []),
    ], [['', 'Summe Einnahmen', geld((verm.einSumme ?? 0) + (verm.einOffen ?? 0))]], 2);
    else g.absatz(`Einnahmen ${jahr}: Es sind keine Zahlungseingänge über ein Bankkonto gebucht. Die gezahlten Vorschüsse stehen unten in der Verteilung auf die Einheiten.`, 4);
    const ent: Row[] = verm.entwicklung ?? [];
    if (ent.length) g.tabelle(['Bankkonto', 'Stand 01.01.', 'Eingänge', 'Ausgänge', 'Stand 31.12.'],
      ent.map((b) => [`${b.name}${b.iban ? ` (${b.iban})` : ''}`, geld(Number(b.start)), geld(Number(b.ein)), geld(Number(b.aus)), geld(Number(b.start) + Number(b.ein) + Number(b.aus))]), undefined, 1);
    // Kontoabgleich: Endbestand gegen den Kontoauszug zum 31.12. und ob alle Umsätze gebucht sind
    for (const k of await kontoabgleich(o.id, jahr)) {
      const teile = [k.auszug === null ? `Kontostand laut Kontoauszug zum 31.12.${jahr}: noch nicht abgeglichen.`
        : Math.abs(k.differenz ?? 0) < 0.005 ? `Der Endbestand stimmt mit dem Kontoauszug zum 31.12.${jahr} überein (${geld(k.auszug)}).`
        : `Laut Kontoauszug zum 31.12.${jahr}: ${geld(k.auszug)}, Differenz ${geld(k.differenz ?? 0)}.`,
        k.offen.length ? `${k.offen.length} Umsätze (${geld(k.offenSumme)}) sind noch nicht gebucht.` : `Alle ${k.anzahl} Umsätze des Jahres sind gebucht${k.ignoriert ? ` bzw. bewusst nicht gebucht (${k.ignoriert})` : ''}.`];
      g.absatz(`${k.name}: ${teile.join(' ')}`, 3);
    }
    const anteil = (r: typeof erg[number], u: boolean) => r.zeilen.filter((z) => z.pos.umlagefaehig === u).reduce((a, z) => a + z.betrag, 0);
    const summeAlle = (f: (r: typeof erg[number]) => number) => erg.reduce((a, r) => a + f(r), 0);
    g.platz(40);
    g.absatz('Verteilung auf die Einheiten (Vorschüsse ohne Zuführung zur Erhaltungsrücklage; Spitze: + Nachschuss, − Erstattung)', 1);
    g.tabelle(['Einheit', 'Eigentümer', 'umlagefähig', 'nicht umlagef.', 'Kostenanteil', 'Vorschüsse', 'Spitze'],
      erg.map((r) => [r.einheit.nummer, r.nutzer.name, geld(anteil(r, true)), geld(anteil(r, false)), geld(r.summe), geld(r.vorschuss), saldoZelle(r.spitze, geld(r.spitze))]),
      [['Summe', '', geld(summeAlle((r) => anteil(r, true))), geld(summeAlle((r) => anteil(r, false))), geld(summeAlle((r) => r.summe)), geld(summeAlle((r) => r.vorschuss)), geld(summeAlle((r) => r.spitze))]], 2);
    g.betreff(`Vermögensbericht zum 31.12.${jahr}`);
    // Gesamt-MEA der Liegenschaft; ist sie nicht eingetragen, die Summe der Einheiten (wie bei der Verteilung)
    const meaGes = Number(o.gesamt_mea) || einheiten.reduce((a, e) => a + (Number(e.mea) || 0), 0);
    const flGes = einheiten.reduce((a, e) => a + (Number(e.flaeche) || 0), 0);
    /** Schlüssel mit dem Anteil der Einheit, z. B. „12 / 100 MEA“ oder „83,64 / 697,00 m²“ */
    const anteilText = (sl: string, e: Row) => sl === 'MEA' && meaGes ? `${num(e.mea, 0)} / ${num(meaGes, 0)} MEA`
      : sl === 'Fläche' && flGes && Number(e.flaeche) ? `${num(e.flaeche)} / ${num(flGes)} m²`
      : sl === 'Einheiten' && einheiten.length ? `1 / ${einheiten.length} Einheiten` : sl;
    /** Erhaltungsrücklage: Kontostand 01.01. und 31.12. (wie eingegeben laut Kontoauszug, sonst laut Buchungen) und die Veränderung
     *  (grün Zunahme, rot Abnahme); mit r zusätzlich der Anteil der Einheit nach MEA */
    const rlTabelle = (brief: Brief, r?: typeof erg[number]) => {
      const q = r && meaGes ? (Number(r.einheit.mea) || 0) / meaGes : 0;
      const w = rlWerte(), ant = (n: number) => r2(n * q);
      const quelle = (x: boolean) => (x ? 'laut Kontoauszug' : 'rechnerisch');
      const veraenderung = (v: number) => saldoZelle(-v, (v > 0 ? '+' : '') + geld(v));
      const z = (t: string, n: number) => (r ? [t, geld(n), geld(ant(n))] : [t, geld(n)]);
      brief.tabelle(r ? [`Erhaltungsrücklage ${jahr}`, 'Gesamt', `Ihr Anteil (${num(r.einheit.mea, 0)} / ${num(meaGes, 0)} MEA)`] : [`Erhaltungsrücklage ${jahr}`, 'Betrag'], [
        z(`Kontostand 01.01.${jahr} ${quelle(w.stAuszug)}`, w.st),
        z(`Kontostand 31.12.${jahr} ${quelle(w.enAuszug)}`, w.en),
      ], [[w.d >= 0 ? 'Veränderung im Jahr (Zunahme)' : 'Veränderung im Jahr (Abnahme)', veraenderung(w.d), ...(r ? [veraenderung(r2(ant(w.en) - ant(w.st)))] : [])]], 1);
    };
    rlTabelle(g);
    g.tabelle(['Position', 'Betrag'], [
      ['Erhaltungsrücklage zum 31.12. laut Wirtschaftsplan (Soll)', geld(verm.rlSoll ?? verm.ruecklage ?? 0)],
      ['   davon tatsächlich eingezahlt (Ist)', geld(verm.ruecklageIst ?? 0)],
      ['   davon von Eigentümern noch nicht gezahlt', geld(verm.ruecklageOffen ?? 0)],
      [`Zuführung ${jahr} laut Wirtschaftsplan (Soll)`, geld(verm.zufJahr ?? 0)],
      [`   davon bis 31.12.${jahr} gezahlt (Ist)`, geld(verm.zufIstJahr ?? 0)],
      ...(verm.sonderJahr ? [[`Sonderzuführungen ${jahr}`, geld(verm.sonderJahr)]] : []),
      [`Entnahmen ${jahr}`, geld(-(verm.entnahmeJahr ?? 0))],
      [`Zinserträge ${jahr}`, geld(verm.zinsJahr ?? 0)],
      ...(verm.soliJahr ? [[`Solidaritätszuschlag auf Zinsen ${jahr}`, geld(-verm.soliJahr)]] : []),
      ...(verm.kapestJahr ? [[`Kapitalertragsteuer auf Zinsen ${jahr}`, geld(-verm.kapestJahr)]] : []),
      ...(verm.banken ?? []).map((b: Row) => [`Kontostand ${b.name} (${b.iban ?? ''})`, geld(Number(b.saldo))]),
      ['Offene Forderungen gegen Eigentümer', geld(verm.forderungen ?? 0)],
      // Guthaben von Eigentümern (Überzahlungen) steht bewusst nicht im PDF, nur als Info in NEOSS
      ...(verm.verbindlichkeiten ? [[`Offene Rechnungen zum 31.12.${jahr} (noch nicht bezahlt, nicht in der Abrechnung)`, geld(verm.verbindlichkeiten)]] : []),
    ]);
    const orl: Row[] = verm.offeneRechnungen ?? [];
    if (orl.length) { g.platz(30); g.absatz(`Offene Rechnungen zum 31.12.${jahr} (werden im Jahr der Zahlung abgerechnet)`, 1); }
    if (orl.length) g.tabelle(['Datum', 'Rechnung', 'Konto', 'Betrag'],
      orl.map((x) => [dDatum(x.datum), [x.firma, x.rechnungsnr].filter(Boolean).join(', ') || `Rechnung ${x.id}`, [x.nummer, x.konto].filter(Boolean).join(' '), geld(Number(x.betrag))]), undefined, 3);
    // Bericht: Gruß nur, wenn er noch auf die Seite passt (keine Seite nur mit dem Gruß)
    if (g.y + g.grussHoehe <= g.grenzeUnten) g.gruss();
    if (!gesamt) await speichern(g.seitenzahlen().bytes(), `Gesamtabrechnung und Vermögensbericht ${jahr}.pdf`, { bezug: 'Objekt', bezugId: o.id, ordner });
    // Einzelabrechnungen: Seite 1 Ergebnis auf einen Blick, dann Kosten nach Gruppen, dann Schlüssel erklärt und Rücklage
    const giro = ((verm.banken ?? []) as Row[]).find((x) => !/r(ü|ue)cklage|erhaltungsr/i.test(`${x.name ?? ''}`)) ?? (verm.banken ?? [])[0];
    const versammlung = (await db.select(`SELECT datum FROM versammlungen WHERE objekt_id = $1 AND datum >= date('now') AND COALESCE(status, '') <> 'Durchgeführt' ORDER BY datum LIMIT 1`, [o.id]))[0]?.datum as string | undefined;
    const beschluss = `nach dem Beschluss der Eigentümerversammlung${versammlung ? ` (geplant am ${dDatum(versammlung)})` : ''}`;
    const prozent = (x: number) => `${num(x * 100, 1).replace(/,0$/, '')} %`;
    const fl = (n: number) => num(n);
    for (const r of erg) {
      const p = (await db.select('SELECT * FROM personen WHERE id = $1', [r.nutzer.person_id]))[0] ?? {};
      const b = brief();
      const nr = r.einheit.nummer, meaE = Number(r.einheit.mea) || 0, q = meaGes ? meaE / meaGes : 0;
      const nach = r.spitze > 0.005, erst = r.spitze < -0.005, farbe = nach ? ROT : erst ? GRUEN : [31, 35, 40] as [number, number, number];
      const ergebnisText = nach ? 'Ihre Nachzahlung' : erst ? 'Ihr Guthaben' : 'Ausgeglichen';
      const wohnung = wid(o.objekt_nr, r.einheit.lfd_nr);
      b.kopf([p.firma, [p.anrede === 'Firma' ? '' : p.anrede, p.titel, p.vorname, p.nachname].filter(Boolean).join(' '), p.strasse, [p.plz, p.ort].filter(Boolean).join(' ')], new Date().toISOString().slice(0, 10));
      b.betreff(`Einzelabrechnung ${jahr}: ${/^weg\b/i.test(o.name) ? '' : 'WEG '}${o.name}, Einheit ${nr}${wohnung ? ` (W-ID ${wohnung})` : ''}`);
      b.y -= 4;
      b.y += b.klein(`Miteigentumsanteil ${num(meaE, 0)} von ${num(meaGes, 0)}${q ? ` (${prozent(q)})` : ''} · Fläche ${fl(r.einheit.flaeche)} m² · Eigentum im Jahr: ${dDatum(r.nutzer.von)} bis ${dDatum(r.nutzer.bis)}`, 20, b.y, 170, [107, 111, 118], 9) + 6;
      b.absatz(p.anrede === 'Frau' && p.nachname ? `Sehr geehrte Frau ${[p.titel, p.nachname].filter(Boolean).join(' ')},` : p.anrede === 'Herr' && p.nachname ? `Sehr geehrter Herr ${[p.titel, p.nachname].filter(Boolean).join(' ')},` : 'Sehr geehrte Damen und Herren,', 2);
      b.absatz(`hier ist Ihre Abrechnung für das Jahr ${jahr}. Auf dieser Seite sehen Sie das Wichtigste auf einen Blick, die Einzelheiten folgen auf den nächsten Seiten.`, 6);
      // Mit Zahlungsstand (mehr oder weniger gezahlt als laut Wirtschaftsplan): was unterm Strich zu tun ist, nichts doppelt
      const mitStand = Math.abs(r.zahlstand) > 0.005;
      const standTun = r.endbetrag > 0.005
        ? `Bitte überweisen Sie unterm Strich ${geld(r.endbetrag)}. ${r.zahlstand > 0 ? `Darin ist offenes Hausgeld von ${geld(r.zahlstand)} enthalten.` : `Ihre Mehrzahlung von ${geld(-r.zahlstand)} ist schon abgezogen.`}${nach ? ' Die Nachzahlung ist nach dem Beschluss fällig.' : ''}`
        : r.endbetrag < -0.005 ? `Sie erhalten unterm Strich ${geld(-r.endbetrag)} ${beschluss}. ${r.zahlstand < 0 ? 'Ihre Mehrzahlung ist schon eingerechnet.' : 'Ihr offenes Hausgeld ist schon abgezogen.'} Sie müssen nichts tun.`
        : 'Nichts. Mit Ihren Zahlungen verrechnet ist alles ausgeglichen.';
      // (1) Ergebnis vorne
      b.ergebnisKasten({ titel: `Ihr Ergebnis ${jahr}`, art: ergebnisText, betrag: geld(Math.abs(r.spitze)), farbe,
        tunTitel: (mitStand ? r.endbetrag > 0.005 : nach) ? 'Was Sie tun müssen' : 'Was wir tun',
        tun: mitStand ? standTun : nach ? `Bitte überweisen Sie den Betrag ${beschluss}. Den genauen Termin nennen wir Ihnen mit dem Beschluss.`
          : erst ? `Sie erhalten den Betrag ${beschluss}. Sie müssen nichts tun.` : 'Nichts. Ihre Vorschüsse und Ihre Kosten sind gleich hoch.',
        ...((mitStand ? r.endbetrag > 0.005 : nach) && giro?.iban ? { fett: `IBAN ${String(giro.iban).replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim()}`, klein: `Zweck: Hausgeldabrechnung ${jahr} ${nr}` } : {}) });
      // (2) Drei-Zeilen-Rechnung
      b.abschnitt('So entsteht Ihr Ergebnis'); b.y += 2;
      b.rechnung([
        { text: `Ihre Kosten ${jahr}`, betrag: geld(r.summe), erklaerung: 'Ihr Anteil an allen Ausgaben des Hauses, einzeln aufgeführt unter „Ihre Kosten im Einzelnen“' },
        { text: 'minus Ihre Vorschüsse', betrag: '− ' + geld(r.vorschuss), erklaerung: r.ruecklageSoll > 0.005
          ? `Hausgeld laut Wirtschaftsplan ${geld(r.soll)}. Davon gehen ${geld(r.ruecklageSoll)} in die Rücklage, das zählt hier nicht mit.` : `Hausgeld laut Wirtschaftsplan ${geld(r.soll)}.` },
        { text: nach ? '= Ihre Nachzahlung' : erst ? '= Ihr Guthaben' : '= Ergebnis', betrag: geld(Math.abs(r.spitze)),
          erklaerung: nach ? 'Die Vorschüsse haben nicht ganz gereicht.' : erst ? 'Sie haben mehr gezahlt, als an Kosten angefallen ist.' : 'Vorschüsse und Kosten sind gleich.' },
      ], farbe);
      // Unterm Strich mit dem Zahlungsstand (Wunsch 16.12.2026): nur wenn mehr oder weniger gezahlt wurde als laut Wirtschaftsplan
      if (Math.abs(r.zahlstand) > 0.005) {
        const e = r.endbetrag;
        b.hinweisKasten(`Unterm Strich mit Ihren Zahlungen: ${e > 0.005 ? 'Sie zahlen noch' : e < -0.005 ? 'Sie erhalten' : 'ausgeglichen'}`,
          `${nach ? 'Nachzahlung' : erst ? 'Guthaben' : 'Ergebnis'} aus der Abrechnung ${geld(Math.abs(r.spitze))}, ${r.zahlstand > 0 ? `dazu ${geld(r.zahlstand)} Hausgeld, das ${jahr} noch nicht gezahlt wurde` : `abzüglich ${geld(-r.zahlstand)}, die Sie ${jahr} mehr als das Hausgeld gezahlt haben`}. `
          + 'Einzelheiten unter „Ihr Zahlungsstand“ auf der nächsten Seite.', geld(Math.abs(e)));
      }
      b.klein('Auf den nächsten Seiten: Ihre Kosten, getrennt nach umlagefähig und nicht umlagefähig, und Ihre Rücklage. Auf dem Sonderblatt am Ende erklären wir die Verteilungsschlüssel mit Ihren Zahlen.', 20, b.y, 170, [107, 111, 118], 8.8);

      // (3, 4, 6) Kosten nach Gruppen mit Vorjahr und Mieter-Spalte
      b.neueSeite();
      b.abschnitt('Ihre Kosten im Einzelnen'); b.y += 2;
      const vj = vorjahr[`${r.nutzer.einheit_id}|${r.nutzer.person_id}`];
      const mitVj = !!vj && Object.keys(vj).length > 0;
      if (mitVj) b.y += b.klein(`Die Spalte „Vorjahr“ zeigt Ihren Anteil ${jahr - 1}, Änderungen ab 10 % sind farbig markiert.`, 20, b.y, 170, [107, 111, 118], 8.8) + 3;
      const teile = r.zeilen.filter((x) => Math.abs(x.betrag) > 0.004).flatMap((x) => zeileTeile(x).teile).filter((t) => Math.abs(t.betrag) > 0.004 || Math.abs(t.gesamt) > 0.004);
      const vjWert = (t: Teil) => vj?.[teilSchluessel(t)] ?? 0;
      const aenderung = (jetzt: number, vor: number): any => {
        if (Math.abs(vor) < 0.005) return { content: Math.abs(jetzt) < 0.005 ? '' : 'neu', styles: { textColor: [107, 111, 118] } };
        const pz = (jetzt - vor) / Math.abs(vor) * 100, auff = Math.abs(pz) >= 10 && Math.abs(jetzt - vor) >= 10;
        return { content: `${pz > 0.5 ? '+' : pz < -0.5 ? '−' : '±'}${Math.abs(Math.round(pz))} %`, styles: { textColor: auff ? (pz > 0 ? ROT : GRUEN) : [107, 111, 118], fontStyle: auff ? 'bold' : 'normal' } };
      };
      const summe = (l: Teil[], f: (t: Teil) => number = (t) => t.betrag) => r2(l.reduce((a, t) => a + f(t), 0));
      // Wie bisher getrennt nach umlagefähigen und nicht umlagefähigen Kosten, je mit Zwischensumme
      for (const [titel, filter] of [['Umlagefähige Kosten (für Ihre Betriebskostenabrechnung an Mieter)', true], ['Nicht umlagefähige Kosten', false]] as const) {
        const tl = teile.filter((t) => t.zeile.pos.umlagefaehig === filter);
        if (!tl.length) continue;
        b.platz(30);
        b.absatz(titel, 1);
        b.tabelle(['Kostenart', 'Gesamt', 'Schlüssel', 'Ihr Anteil', ...(mitVj ? ['Vorjahr', 'Änderung'] : [])],
          tl.map((t) => [t.name, geld(t.gesamt), t.direkt ? 'direkt' : anteilText(t.zeile.pos.schluessel, r.einheit), geld(t.betrag), ...(mitVj ? [vjWert(t) ? geld(vjWert(t)) : '–', aenderung(t.betrag, vjWert(t))] : [])]),
          [['Zwischensumme', '', '', geld(summe(tl)), ...(mitVj ? [summe(tl, vjWert) ? geld(summe(tl, vjWert)) : '–', aenderung(summe(tl), summe(tl, vjWert))] : [])]], 1);
      }
      const hw = direktHinweis(r.zeilen, geld); if (hw) { b.y -= 3; b.y += b.klein(hw, 20, b.y, 170, [107, 111, 118], 8.5) + 5; }
      // (6) Umlagefähig für den Mieter
      const uml = r2(r.zeilen.filter((z) => z.pos.umlagefaehig).reduce((a, z) => a + z.betrag, 0));
      b.hinweisKasten(r.mieter ? `Ihre Einheit ist vermietet (${r.mieter.name})` : 'Falls Sie Ihre Einheit vermieten', `Die umlagefähigen Kosten dürfen Sie auf Ihren Mieter umlegen, zusammen ${geld(uml)}. `
        + `Die übrigen Kosten (${geld(r2(r.summe - uml))}) tragen Sie als Eigentümer selbst.${r.mieter ? ' Die Nebenkostenabrechnung für Ihren Mieter erstellen wir gesondert.' : ''}`, geld(uml));
      if (r.mieter) {
        b.tabelle(['Verrechnung mit Ihrem Mieter (Nebenkostenabrechnung)', 'Betrag'], [
          ['Umlagefähige Kosten für den Mietzeitraum', geld(r.mieter.kosten)],
          [r.mieter.ueberEigentuemer ? 'Vorauszahlungen des Mieters laut Mietvertrag (an Sie gezahlt)' : 'Vorauszahlungen des Mieters', geld(r.mieter.vz)],
        ], [[r.mieter.saldo > 0 ? 'Nachzahlung des Mieters' : 'Guthaben des Mieters', geld(Math.abs(r.mieter.saldo))]]);
        if (r.mieter.ueberEigentuemer) b.absatz(`Die ${r.mieter.saldo > 0 ? 'Nachzahlung zahlt der Mieter an Sie' : 'Erstattung an den Mieter leisten Sie'}.`);
      }
      // Vorschüsse und Ergebnis
      b.platz(45);
      b.tabelle(['Ihre Vorschüsse', 'Betrag'], [
        ['Hausgeld-Vorschüsse laut Wirtschaftsplan (Soll)', geld(r.soll)],
        ['abzüglich Zuführung Erhaltungsrücklage', geld(-r.ruecklageSoll)],
      ], [['Vorschüsse für Bewirtschaftung (ohne Rücklage)', geld(r.vorschuss)]]);
      b.tabelle(['Ergebnis', 'Betrag'], [[`Ihre Kosten ${jahr}`, geld(r.summe)], ['minus Ihre Vorschüsse', geld(-r.vorschuss)]],
        [[nach ? 'Nachschuss (Abrechnungsspitze)' : 'Erstattung (Abrechnungsspitze)', geld(Math.abs(r.spitze))]]);
      // Ihr Zahlungsstand: Soll laut Wirtschaftsplan gegen tatsächlich gezahlt, getrennt von der Abrechnungsspitze; zeigt auch Überzahlungen
      const zs = r.zahlstand;
      b.platz(Math.abs(zs) > 0.005 ? 110 : 50);   // Zahlungsstand und Unterm Strich zusammen auf einer Seite
      b.abschnitt(`Ihr Zahlungsstand ${jahr}`); b.y += 2;
      b.tabelle(['Hausgeld', 'Betrag'], [
        ['Hausgeld laut Wirtschaftsplan (Soll, mit Rücklage)', geld(r.soll)],
        [`Tatsächlich gezahlt${r.ohneMonat > 0.005 ? ` (davon ${geld(r.ohneMonat)} ohne Monat, als Guthaben)` : ''}`, geld(-r.gezahlt)],
      ], [[zs > 0.005 ? 'Rückstand: noch nicht gezahlt' : zs < -0.005 ? 'Mehr gezahlt (Ihr Guthaben)' : 'Ausgeglichen: alles gezahlt', geld(Math.abs(zs))]]);
      if (Math.abs(zs) > 0.005) {
        const e = r.endbetrag;
        b.tabelle(['Unterm Strich', 'Betrag'], [
          [nach ? 'Nachschuss aus der Abrechnung (Abrechnungsspitze)' : 'Erstattung aus der Abrechnung (Abrechnungsspitze)', geld(r.spitze)],
          [zs > 0 ? 'plus Rückstand Hausgeld' : 'minus Ihr Guthaben aus Mehrzahlung', geld(zs)],
        ], [[e > 0.005 ? 'Sie zahlen noch' : e < -0.005 ? 'Sie erhalten' : 'Ausgeglichen', geld(Math.abs(e))]]);
        b.y += b.klein(zs > 0 ? 'Der Rückstand ergibt sich aus dem Wirtschaftsplan und ist unabhängig vom Beschluss über die Abrechnungsspitze fällig. Wir rechnen ihn hier nur zusammen, damit Sie sehen, was insgesamt offen ist. Nichts davon wird doppelt gefordert.'
          : 'Ihre Mehrzahlung verrechnen wir mit der Abrechnungsspitze bzw. mit dem nächsten fälligen Hausgeld. Sie müssen dafür nichts tun.', 20, b.y - 2, 170, [107, 111, 118], 8.5) + 4;
      }

      // Rücklage: Kontostand 01.01. und 31.12., Veränderung
      b.platz(50);
      b.abschnitt('Ihre Erhaltungsrücklage'); b.y += 2;
      rlTabelle(b, r);
      if (r.hdl || r.hwl || r.hbg) b.steuer35a(r, 'eigentuemer');
      // Schlusssatz und Gruß nach der Rücklage, wenn sie dort noch Platz haben; sonst am Ende des Sonderblatts (keine Seite nur mit dem Gruß)
      const schluss = () => { b.absatz('Die Abrechnung wird der Eigentümerversammlung zur Beschlussfassung über die Nachschüsse bzw. Anpassung der Vorschüsse vorgelegt (§ 28 Abs. 2 WEG). Bei Fragen rufen Sie uns gern an.'); b.gruss(); };
      const schlussHier = b.y + 14 + b.grussHoehe <= b.grenzeUnten;
      if (schlussHier) schluss();
      // Sonderblatt am Ende: Verteilungsschlüssel mit den Werten der Einheit erklärt (Rechenbeispiel nur, wenn es genau aufgeht), dazu die Begriffe
      b.neueSeite();
      b.abschnitt('Sonderblatt: So wurden Ihre Kosten verteilt'); b.y += 3;
      const beispiel = (sl: string, rechne: (t: Teil) => number, text: (t: Teil) => string) => {
        const t = teile.find((x) => !x.direkt && x.zeile.pos.schluessel === sl && x.gesamt > 0.005 && Math.abs(r2(rechne(x)) - x.betrag) < 0.015);
        return t ? ` Beispiel ${t.zeile.pos.name}: ${text(t)} = ${geld(t.betrag)}.` : '';
      };
      const flE = Number(r.einheit.flaeche) || 0, nE = einheiten.length;
      const karten: { kurz: string; titel: string; text: string }[] = [];
      const genutzt = new Set(teile.map((t) => (t.direkt ? 'direkt' : t.zeile.pos.schluessel)));
      const zeitHinweis = r.nutzer.tage < tageImJahr(jahr) ? ' Weil Sie nicht das ganze Jahr Eigentümer waren, zählt nur Ihre Zeit.' : '';
      if (genutzt.has('MEA')) karten.push({ kurz: 'MEA', titel: 'Miteigentumsanteil', text: `Ihre Einheit hat ${num(meaE, 0)} von ${num(meaGes, 0)} Anteilen am Haus. Sie tragen also ${prozent(q)} dieser Kosten.${zeitHinweis}`
        + beispiel('MEA', (t) => t.gesamt * q, (t) => `${geld(t.gesamt)} × ${num(meaE, 0)} / ${num(meaGes, 0)}`) });
      if (genutzt.has('Fläche')) karten.push({ kurz: 'Fläche', titel: 'Nach Wohnfläche', text: `Ihre Einheit hat ${fl(flE)} m² von ${fl(flGes)} m² im Haus. Sie tragen also ${prozent(flGes ? flE / flGes : 0)} dieser Kosten.${zeitHinweis}`
        + beispiel('Fläche', (t) => t.gesamt * flE / (flGes || 1), (t) => `${geld(t.gesamt)} × ${fl(flE)} / ${fl(flGes)} m²`) });
      if (genutzt.has('Einheiten')) karten.push({ kurz: 'Einheiten', titel: 'Gleich je Einheit', text: `Jede der ${nE} Einheiten zahlt gleich viel, egal wie groß sie ist.${zeitHinweis}`
        + beispiel('Einheiten', (t) => t.gesamt / (nE || 1), (t) => `${geld(t.gesamt)} ÷ ${nE}`) });
      if (genutzt.has('Personen')) karten.push({ kurz: 'Personen', titel: 'Nach Personen', text: 'Verteilt nach der Zahl der Personen im Haushalt und den Tagen, an denen sie dort gewohnt haben.' });
      if (genutzt.has('Messdienst')) karten.push({ kurz: 'Messdienst', titel: 'Nach Messung', text: 'Heizung und Warmwasser nach Ihrem gemessenen Verbrauch. Die Zahlen stammen aus der Abrechnung des Messdienstes.' });
      if (genutzt.has('Verbrauch')) karten.push({ kurz: 'Verbrauch', titel: 'Nach Zähler', text: 'Nach dem gemessenen Verbrauch Ihrer Einheit, zum Beispiel laut Wasserzähler.' });
      if (genutzt.has('Summe')) karten.push({ kurz: 'Betrag', titel: 'Fester Betrag', text: 'Für Ihre Einheit ist ein fester Betrag festgelegt (zum Beispiel laut Beschluss).' });
      if (genutzt.has('direkt') || genutzt.has('Direkt')) {
        const t = teile.find((x) => x.direkt || x.zeile.pos.schluessel === 'Direkt');
        karten.push({ kurz: 'direkt', titel: 'Nur Ihre Einheit', text: `Diese Kosten betreffen nur Ihre Einheit${t ? `, zum Beispiel ${t.zeile.pos.name} mit ${geld(t.betrag)}` : ''}. Sie tragen sie ganz, die anderen Eigentümer zahlen davon nichts.` });
      }
      if (karten.length) b.karten(karten);
      b.abschnitt('Begriffe kurz erklärt'); b.y += 2;
      b.tabelle(['Begriff', 'Bedeutung'], [
        ['Vorschüsse', 'Das monatliche Hausgeld ohne den Teil für die Rücklage. Es ist eine Anzahlung auf die Kosten des Jahres.'],
        ['Nachschuss / Erstattung', 'Der Unterschied zwischen Ihren Kosten und Ihren Vorschüssen (Abrechnungsspitze).'],
        ['Erhaltungsrücklage', 'Das Sparkonto der Gemeinschaft für größere Reparaturen. Ihr Anteil gehört weiter zu Ihrer Einheit.'],
      ], undefined, 9);
      if (!schlussHier) { b.y += 4; b.platz(14 + b.grussHoehe); schluss(); }
      if (!gesamt) await speichern(b.seitenzahlen().bytes(), `Einzelabrechnung ${jahr} ${r.einheit.nummer} ${r.nutzer.name}.pdf`, { bezug: 'Objekt', bezugId: o.id, ordner });
    }
    if (gesamt) return (vorschau?.entwurf ? gesamt.entwurf() : gesamt).bytes();
    setInfo(`Gesamtabrechnung, Vermögensbericht und ${erg.length} Einzelabrechnungen abgelegt unter ${ordner.join('/')}.`);
    return null;
  }

  async function buchen() {
    let n = 0;
    const f = new Date(); f.setDate(f.getDate() + 30);
    for (const r of erg.filter((x) => Math.abs(x.spitze) > 0.005)) {
      n += (await db.execute(`INSERT OR IGNORE INTO sollstellungen (einheit_id, person_id, monat, art, betrag, faellig) VALUES ($1, $2, $3, 'WEG-Abrechnung', $4, $5)`,
        [r.nutzer.einheit_id, r.nutzer.person_id, `${jahr}-JA`, r.spitze, f.toISOString().slice(0, 10)])).rowsAffected;
    }
    setInfo(n ? `${n} Nachschüsse/Erstattungen als offene Posten gebucht (nach Beschluss der Versammlung).` : 'Bereits gebucht.');
  }

  return (
    <>
      <Kopf titel="WEG-Jahresabrechnung" text="Gesamtabrechnung, Einzelabrechnungen je Eigentümer und Vermögensbericht nach § 28 WEG"
        {...{ objekte, objekt, setObjekt, jahr, setJahr }} />
      {!objekte.length && <p className="muted">Noch keine WEG angelegt.</p>}
      {info && <p className="info">{info}</p>}
      <div className="kpis">
        <div className="kpi"><span>Ausgaben {jahr}</span><b className="neg">{eur(pos.reduce((a, p) => a + p.betrag, 0))}</b>
          <small className="muted">umlagefähig {eur(pos.filter((p) => p.umlagefaehig).reduce((a, p) => a + p.betrag, 0))} · nicht umlagefähig {eur(pos.filter((p) => !p.umlagefaehig).reduce((a, p) => a + p.betrag, 0))}</small></div>
        <div className="kpi"><span>Hausgeld Soll / Ist</span><b>{eur(erg.reduce((a, r) => a + r.soll, 0))}</b><small>gezahlt {eur(erg.reduce((a, r) => a + r.ist, 0))}</small></div>
        <div className="kpi"><span>Erhaltungsrücklage 31.12.</span><b>{eur(verm.rlSoll ?? verm.ruecklage ?? 0)}</b><small>Ist {eur(verm.ruecklageIst ?? 0)} · Zuführung {eur(verm.zufJahr ?? 0)}</small></div>
        <div className="kpi"><span>Summe Abrechnungsspitzen</span><b className={farbe(erg.reduce((a, r) => a + r.spitze, 0))}>{eur(erg.reduce((a, r) => a + r.spitze, 0))}</b></div>
      </div>
      {objekt !== '' && <AbschlussListe objekt={Number(objekt)} art="WEG" jahr={jahr} stand={stand} onJahr={setJahr}
        onGeloescht={(j, t) => { setJahr(j); setInfo(t); setStand((x) => x + 1); }} />}
      {objekt !== '' && o && <AbschlussKarte objekt={Number(objekt)} jahr={jahr} art="WEG" stand={stand} ordner={[o.name, 'WEG-Jahresabrechnung', String(jahr)]}
        extra={[
          { ok: erg.length > 0, sperrt: true, text: 'Eigentümer und Einheiten für das Jahr vorhanden' },
          { ok: !werteFehlen, sperrt: true, text: 'Werte für Verbrauch und manuelle Verteilung eingetragen', hinweis: werteFehlen ? `Fehlt bei: ${werteFehlen}` : undefined },
          { ok: !heizOhne, sperrt: true, text: 'Heizkosten verbrauchsabhängig (Messdienst oder Verbrauch)', hinweis: heizOhne ? HEIZ_HINWEIS : undefined },
          { ok: !nichtVerteilt.length, sperrt: true, text: 'Alle Kosten sind vollständig verteilt', hinweis: nichtVerteilt.length ? `Nicht verteilt: ${nichtVerteilt.map((x) => `${x.name} ${eur(x.rest)}`).join(', ')}` : undefined },
          { ok: !spaet.length, sperrt: false, text: `Von Hand bezahlte Posten ${jahr} sind im Jahr ${jahr} datiert`,
            hinweis: spaet.length ? `${spaet.length} Zahlungen mit Datum nach dem 31.12.${jahr}. Sie zählen deshalb zum Stichtag als offen. Siehe Karte „Als bezahlt gebucht, aber nach dem Stichtag datiert“.` : undefined },
          { ok: !ueberzahlt.length, sperrt: false, text: 'Keine Überzahlungen von Eigentümern gebucht',
            hinweis: ueberzahlt.length ? `Info: Überzahlung bei ${ueberzahlt.map((z) => `${z.einheit} ${z.name} ${eur(-z.saldo)}`).join(', ')}. Steht nicht in der Abrechnung, nur hier zur Info.` : undefined },
          { ok: !ohnePosten.length, sperrt: false, text: 'Alle Hausgeldzahlungen sind offenen Posten zugeordnet',
            hinweis: ohnePosten.length ? `${ohnePosten.length === 1 ? "1 Zahlung" : `${ohnePosten.length} Zahlungen`} ohne offenen Posten: ${ohnePosten.slice(0, 3).map((z) => `${datum(z.datum)} ${z.gegenpartei} ${eur(z.betrag)} (${z.grund})`).join('; ')}. Siehe Karte „Zahlungen ohne offenen Posten“.` : undefined },
        ]}
        vorschau={async (entwurf) => (await erzeugen({ entwurf }))!} ablegen={async () => { await erzeugen(null); }}
        buchen={buchen} buchenText="Abrechnungsspitzen als offene Posten buchen"
        ergebnis={() => ({ ausgaben: r2(pos.reduce((a, p) => a + p.betrag, 0)), spitzen: r2(erg.reduce((a, r) => a + r.spitze, 0)), einheiten: erg.length })}
        onStatus={(a, t) => { setZu(a); if (t) setInfo(t); }} />}
      {objekt !== '' && <AbrechnungsUebersicht objekt={Number(objekt)} jahr={jahr} pos={pos} stand={stand} nurBezahlt titel={`Gesamtabrechnung ${jahr}: Übersicht der Buchungskonten`}
        verteilung={{ einheiten, jeEinheit: anteile }}
        onChanged={zu ? undefined : (t) => { setInfo(t); setStand(stand + 1); rechnen(); }}
        schluessel={(p) => zu ? <>{schluesselText(p.schluessel)}</> : <SchluesselWahl objekt={Number(objekt)} jahr={jahr} p={p} anteile={anteile} onChanged={(t) => { setInfo(t); setStand(stand + 1); rechnen(); }} />} />}
      {objekt !== '' && <fieldset className="gesperrt" disabled={!!zu}><WerteJeEinheit key={`${objekt}-${jahr}-${stand}`} objekt={Number(objekt)} jahr={jahr} einheiten={einheiten}
        konten={pos.filter((p) => p.schluessel === 'Summe' || p.schluessel === 'Verbrauch')} onSaved={() => { setInfo('Eingaben gespeichert und neu berechnet.'); setStand(stand + 1); rechnen(); }} /></fieldset>}
      <section className="card">
        <div className="card-head"><h2>Einzelabrechnungen</h2></div>
        <table className="list">
          <thead><tr><th>Einheit</th><th>Eigentümer</th><th>Zeitraum</th><th className="num">umlagefähig</th><th className="num">nicht umlagefähig</th><th className="num">Kostenanteil</th><th className="num">Hausgeld-Soll</th><th className="num">abzgl. Rücklage</th><th className="num">Vorschüsse (ohne Rücklage)</th><th className="num">Abrechnungsspitze</th><th className="num">Zahlungsstand</th><th className="num">Unterm Strich</th><th>Mieter (NK-Abrechnung)</th></tr></thead>
          <tbody>{erg.map((r) => (
            <tr key={r.nutzer.key}>
              <td>{r.einheit.nummer}</td><td>{r.nutzer.name}</td><td className="small">{datum(r.nutzer.von)} – {datum(r.nutzer.bis)}</td>
              <td className="num">{eur(r.zeilen.filter((z) => z.pos.umlagefaehig).reduce((a, z) => a + z.betrag, 0))}</td><td className="num">{eur(r.zeilen.filter((z) => !z.pos.umlagefaehig).reduce((a, z) => a + z.betrag, 0))}</td><td className="num"><b>{eur(r.summe)}</b></td>
              <td className="num">{eur(r.soll)}</td><td className="num">{eur(-r.ruecklageSoll)}</td><td className="num">{eur(r.vorschuss)}</td>
              <td className={'num ' + (r.spitze > 0 ? 'neg' : 'pos')}><b>{r.spitze > 0 ? 'Nachschuss ' : 'Erstattung '}{eur(Math.abs(r.spitze))}</b></td>
              <td className={'num ' + (r.zahlstand > 0.005 ? 'neg' : r.zahlstand < -0.005 ? 'pos' : '')} title={`Soll ${eur(r.soll)}, gezahlt ${eur(r.gezahlt)}${r.ohneMonat > 0.005 ? ` (davon ${eur(r.ohneMonat)} ohne Monat)` : ''}`}>
                {r.zahlstand > 0.005 ? <>{eur(r.zahlstand)}<div className="small">Rückstand</div></> : r.zahlstand < -0.005 ? <>{eur(-r.zahlstand)}<div className="small">mehr gezahlt</div></> : <span className="muted">alles gezahlt</span>}</td>
              <td className={'num ' + (r.endbetrag > 0.005 ? 'neg' : 'pos')}><b>{r.endbetrag > 0.005 ? 'zahlt ' : r.endbetrag < -0.005 ? 'erhält ' : ''}{eur(Math.abs(r.endbetrag))}</b></td>
              <td className="small">{r.mieter ? <>{r.mieter.name}<div className="muted">VZ {eur(r.mieter.vz)} · <span className={farbe(r.mieter.saldo)}>{r.mieter.saldo > 0 ? 'Nachzahlung' : 'Guthaben'} {eur(Math.abs(r.mieter.saldo))}</span></div></> : <span className="muted">selbst genutzt</span>}</td>
            </tr>))}
          </tbody>
        </table>
      </section>
      <section className="card abr-uebersicht">
        <div className="card-head"><h2>Einnahmen {jahr}</h2></div>
        <table className="list"><tbody>
          {(verm.einnahmen ?? []).map((x: Row) => <tr key={x.nummer}><td>{x.nummer} {x.name}</td><td className="num">{eur(Number(x.betrag))}</td></tr>)}
          {verm.einOffen ? <tr><td className="muted">Zahlungseingänge noch ohne Zuordnung (unter „Bank &amp; Zuordnung“)</td><td className="num muted">{eur(verm.einOffen)}</td></tr> : null}
          <tr><td><b>Summe Einnahmen {jahr}</b></td><td className="num"><b>{eur((verm.einSumme ?? 0) + (verm.einOffen ?? 0))}</b></td></tr>
        </tbody></table>
      </section>
      {objekt !== '' && spaet.length > 0 && <section className="card abr-uebersicht">
        <div className="card-head"><h2>Als bezahlt gebucht, aber nach dem Stichtag datiert</h2></div>
        <p className="muted small">Diese Hausgeld-Posten {jahr} wurden mit „Als bezahlt buchen“ erledigt. Die Zahlung trägt aber das Datum des Klicks
          (z. B. {datum(spaet[0].datum)}), also nach dem 31.12.{jahr}. Für den Vermögensbericht zum 31.12.{jahr} gelten sie deshalb als offen, obwohl das Soll gezahlt ist.
          Mit dem Knopf bekommen diese Zahlungen das Fälligkeitsdatum des jeweiligen Postens. Betrag, Konto und Zuordnung bleiben gleich.</p>
        <table className="list"><thead><tr><th>Einheit</th><th>Monat</th><th>Art</th><th>fällig</th><th>gebucht am</th><th className="num">Betrag</th></tr></thead>
          <tbody>{spaet.slice(0, 24).map((b) => <tr key={b.id}><td>{b.einheit}</td><td>{b.monat}</td><td>{b.art}</td><td>{datum(b.faellig)}</td><td className="neg">{datum(b.datum)}</td><td className="num">{eur(Number(b.betrag))}</td></tr>)}</tbody></table>
        {spaet.length > 24 && <p className="muted small">und {spaet.length - 24} weitere</p>}
        <div className="row"><button className="primary" disabled={!!zu} onClick={async () => {
          try { const n = await handzahlungenDatieren(Number(objekt), jahr); setInfo(`${n} Zahlungen auf den Fälligkeitstag datiert.`); setStand(stand + 1); rechnen(); }
          catch (e) { setInfo(String((e as Error)?.message ?? e)); } }}>Alle {spaet.length} auf den Fälligkeitstag datieren</button></div>
      </section>}
      {objekt !== '' && <ZahljahrKarte objekt={Number(objekt)} jahr={jahr} stand={stand} gesperrt={!!zu}
        onChanged={(t) => { setInfo(t); setStand(stand + 1); rechnen(); }} />}
      {objekt !== '' && <ZahlungenOhnePostenKarte objekt={Number(objekt)} jahr={jahr} liste={ohnePosten} gesperrt={!!zu}
        onChanged={(t) => { setInfo(t); setStand(stand + 1); rechnen(); }} />}
      {objekt !== '' && <KontoabgleichKarte objekt={Number(objekt)} jahr={jahr} stand={stand} gesperrt={!!zu} />}
      <section className="card abr-uebersicht">
        <div className="card-head"><h2>Vermögensbericht zum 31.12.{jahr}</h2></div>
        {(() => {
          const st = verm.rlStart ?? 0, en = verm.ruecklage ?? 0, d = r2(en - st), h: RuecklageAuszug | undefined = verm.rlHand;
          const sichern = (f: RlFeld) => async (n: number | null) => {
            await feldSpeichern(Number(objekt), jahr, f, n);
            setInfo(n === null ? 'Eingabe der Rücklage gelöscht.' : 'Wert der Rücklage gespeichert.'); setStand(stand + 1); rechnen();
          };
          const feld = (f: RlFeld, wert: number | null, text: string, hand: boolean, leer?: string) => objekt === ''
            ? <>{wert === null ? '–' : eur(wert)}</> : <RlEingabe wert={wert} hand={hand} leer={leer} label={text} disabled={!!zu} onSave={sichern(f)} />;
          const endeHand = verm.rlEndeHand != null;
          return (
        <table className="list rl-kontrolle" style={{ marginBottom: 16 }}><thead><tr><th>Erhaltungsrücklage {jahr} <span className="muted small">(eigener Bereich, getrennt von der Buchhaltung; gleiche Werte wie unter Rücklagen)</span></th><th className="num">Betrag</th></tr></thead><tbody>
          <tr><td>Anfangsbestand 01.01.{jahr}</td><td className="num"><b>{feld('anfang', st, `Rücklage Anfangsbestand 01.01.${jahr}`, h?.anfang != null)}</b></td></tr>
          <tr><td className="einzug">+ Zuführungen {jahr} (Rücklagen){!verm.rlZufHand && ' gezahlt, Rücklagen-Anteil Hausgeld'}<div className="muted small">Soll {eur(verm.zufJahr ?? 0)}{(verm.zufJahr ?? 0) - (verm.rlZuf ?? 0) > 0.005 ? `, offen ${eur(r2((verm.zufJahr ?? 0) - (verm.rlZuf ?? 0)))}` : ''}</div></td>
            <td className="num">{feld('zufuehrung', verm.rlZuf ?? 0, `Rücklage Zuführungen ${jahr}`, !!verm.rlZufHand)}</td></tr>
          <tr><td className="einzug">+ Sonderzuführungen {jahr}</td><td className="num">{feld('sonder', verm.sonderJahr ?? 0, `Rücklage Sonderzuführungen ${jahr}`, h?.sonder != null)}</td></tr>
          <tr><td className="einzug">− Entnahmen {jahr}</td><td className="num">{feld('entnahme', verm.entnahmeJahr ?? 0, `Rücklage Entnahmen ${jahr}`, h?.entnahme != null)}</td></tr>
          <tr><td className="einzug">+ Zinserträge {jahr} {!verm.zinsHand && <span className="muted small">(errechnet als Rest)</span>}</td>
            <td className="num">{feld('zinsen', verm.zinsHand || endeHand ? verm.zinsJahr ?? 0 : null, `Rücklage Zinserträge ${jahr}`, !!verm.zinsHand, '–')}</td></tr>
          <tr><td className="einzug">− Solidaritätszuschlag {jahr}</td><td className="num">{feld('soli', verm.soliJahr ?? 0, `Rücklage Solidaritätszuschlag ${jahr}`, h?.soli != null)}</td></tr>
          <tr><td className="einzug">− Kapitalertragsteuer {jahr}</td><td className="num">{feld('kapest', verm.kapestJahr ?? 0, `Rücklage Kapitalertragsteuer ${jahr}`, h?.kapest != null)}</td></tr>
          <tr><td>Endbestand 31.12.{jahr} laut Kontoauszug{!endeHand && <div className="small neg">fehlt noch, rechnerisch {eur(verm.rlRechnerisch ?? 0)}</div>}
            {verm.rlDifferenz != null && Math.abs(verm.rlDifferenz) > 0.005 && <div className="small neg">passt nicht: rechnerisch {eur(verm.rlRechnerisch ?? 0)}, Differenz {eur(verm.rlDifferenz)}</div>}</td>
            <td className="num"><b>{feld('ende', endeHand ? verm.rlEndeHand : null, `Rücklage Endbestand laut Kontoauszug 31.12.${jahr}`, endeHand, 'eintragen')}</b></td></tr>
          <tr><td><b>Veränderung im Jahr ({d >= 0 ? 'Zunahme' : 'Abnahme'})</b></td><td className={'num ' + (d >= 0 ? 'pos' : 'neg')}><b>{d > 0 ? '+' : ''}{eur(d)}</b></td></tr>
        </tbody></table>); })()}
        <table className="list"><tbody>
          {(() => {
            const vh: Record<string, number> = verm.vh ?? {};
            const hf = (key: string, wert: number, label: string) => objekt === '' ? <>{eur(wert)}</>
              : <RlEingabe wert={wert} hand={vh[key] !== undefined} label={label} disabled={!!zu} onSave={async (n) => {
                await vermoegenHandSpeichern(Number(objekt), jahr, key, n);
                setInfo(n === null ? 'Wert wieder wie berechnet.' : 'Wert von Hand gespeichert.'); setStand(stand + 1); rechnen(); }} />;
            return <>
          <tr><td>Erhaltungsrücklage laut Wirtschaftsplan (Soll)</td><td className="num"><b>{hf('rl_soll', verm.rlSoll ?? verm.ruecklage ?? 0, 'Vermögensbericht Rücklage Soll')}</b></td></tr>
          <tr><td className="einzug">davon tatsächlich eingezahlt (Ist)</td><td className="num">{hf('rl_ist', verm.ruecklageIst ?? 0, 'Vermögensbericht Rücklage Ist')}</td></tr>
          <tr><td className="einzug">davon von Eigentümern noch nicht gezahlt</td><td className="num">{hf('rl_offen', verm.ruecklageOffen ?? 0, 'Vermögensbericht Rücklage noch nicht gezahlt')}</td></tr>
          <tr><td className="muted">Zuführung {jahr} (Soll)</td><td className="num">{eur(verm.zufJahr ?? 0)}</td></tr>
          <tr><td className="muted einzug">davon gezahlt</td><td className="num">{hf('zuf_ist', verm.zufIstJahr ?? 0, `Vermögensbericht Zuführung ${jahr} gezahlt`)}</td></tr>
          <tr><td className="muted">Sonderzuführungen {jahr}</td><td className="num">{eur(verm.sonderJahr ?? 0)}</td></tr>
          <tr><td className="muted">Entnahmen {jahr}</td><td className="num">{eur(verm.entnahmeJahr ?? 0)}</td></tr>
          <tr><td className="muted">Zinserträge {jahr}</td><td className="num">{eur(verm.zinsJahr ?? 0)}</td></tr>
          {!!verm.soliJahr && <tr><td className="muted">Solidaritätszuschlag auf Zinsen {jahr}</td><td className="num">{eur(-verm.soliJahr)}</td></tr>}
          {!!verm.kapestJahr && <tr><td className="muted">Kapitalertragsteuer auf Zinsen {jahr}</td><td className="num">{eur(-verm.kapestJahr)}</td></tr>}
          {(verm.banken ?? []).map((b: Row) => <tr key={b.id}><td>Kontostand {b.name}</td><td className="num">{hf(`bank:${b.id}`, Number(b.saldo), `Vermögensbericht Kontostand ${b.name}`)}</td></tr>)}
          <tr><td>Offene Forderungen gegen Eigentümer</td><td className="num">{hf('forderungen', verm.forderungen ?? 0, 'Vermögensbericht offene Forderungen')}</td></tr>
          <tr><td>Guthaben von Eigentümern (Überzahlungen) <span className="muted small">(nur Info, steht nicht in der Abrechnung)</span></td><td className="num">{hf('guthaben', verm.guthaben ?? 0, 'Vermögensbericht Guthaben von Eigentümern')}</td></tr>
          <tr><td>Offene Rechnungen zum 31.12.{jahr} <span className="muted">(noch nicht bezahlt, zählen erst im Jahr der Zahlung)</span></td><td className="num">{hf('verbindlichkeiten', verm.verbindlichkeiten ?? 0, 'Vermögensbericht offene Rechnungen')}</td></tr>
            </>; })()}
        </tbody></table>
        {verm.hgImJahr === 0 && <p className="warn small">Für {jahr} sind keine Hausgeld-Sollstellungen angelegt. Zahlungen der Eigentümer erscheinen dann als Guthaben.
          Unter „Sollstellungen“ kannst du sie aus den Stammdaten erzeugen.</p>}
        {ueberzahlt.length > 0 && <p className="info small">Info: Überzahlung gebucht bei {ueberzahlt.map((z) => `${z.einheit} ${z.name} (Guthaben ${eur(-z.saldo)})`).join(', ')}.
          Das steht nur hier in NEOSS, nicht in der Abrechnung und nicht im PDF.</p>}
        <OpAufstellung konten={verm.opKonten ?? []} jahr={jahr} />
      </section>
      {objekt !== '' && o && <AbschlussKarte unten objekt={Number(objekt)} jahr={jahr} art="WEG" stand={stand} ordner={[o.name, 'WEG-Jahresabrechnung', String(jahr)]}
        extra={[
          { ok: erg.length > 0, sperrt: true, text: 'Eigentümer und Einheiten für das Jahr vorhanden' },
          { ok: !werteFehlen, sperrt: true, text: 'Werte für Verbrauch und manuelle Verteilung eingetragen', hinweis: werteFehlen ? `Fehlt bei: ${werteFehlen}` : undefined },
          { ok: !heizOhne, sperrt: true, text: 'Heizkosten verbrauchsabhängig (Messdienst oder Verbrauch)', hinweis: heizOhne ? HEIZ_HINWEIS : undefined },
          { ok: !nichtVerteilt.length, sperrt: true, text: 'Alle Kosten sind vollständig verteilt', hinweis: nichtVerteilt.length ? `Nicht verteilt: ${nichtVerteilt.map((x) => `${x.name} ${eur(x.rest)}`).join(', ')}` : undefined },
          { ok: !spaet.length, sperrt: false, text: `Von Hand bezahlte Posten ${jahr} sind im Jahr ${jahr} datiert`,
            hinweis: spaet.length ? `${spaet.length} Zahlungen mit Datum nach dem 31.12.${jahr}. Sie zählen deshalb zum Stichtag als offen. Siehe Karte „Als bezahlt gebucht, aber nach dem Stichtag datiert“.` : undefined },
          { ok: !ueberzahlt.length, sperrt: false, text: 'Keine Überzahlungen von Eigentümern gebucht',
            hinweis: ueberzahlt.length ? `Info: Überzahlung bei ${ueberzahlt.map((z) => `${z.einheit} ${z.name} ${eur(-z.saldo)}`).join(', ')}. Steht nicht in der Abrechnung, nur hier zur Info.` : undefined },
          { ok: !ohnePosten.length, sperrt: false, text: 'Alle Hausgeldzahlungen sind offenen Posten zugeordnet',
            hinweis: ohnePosten.length ? `${ohnePosten.length === 1 ? "1 Zahlung" : `${ohnePosten.length} Zahlungen`} ohne offenen Posten: ${ohnePosten.slice(0, 3).map((z) => `${datum(z.datum)} ${z.gegenpartei} ${eur(z.betrag)} (${z.grund})`).join('; ')}. Siehe Karte „Zahlungen ohne offenen Posten“.` : undefined },
        ]}
        vorschau={async (entwurf) => (await erzeugen({ entwurf }))!} ablegen={async () => { await erzeugen(null); }}
        buchen={buchen} buchenText="Abrechnungsspitzen als offene Posten buchen"
        ergebnis={() => ({ ausgaben: r2(pos.reduce((a, p) => a + p.betrag, 0)), spitzen: r2(erg.reduce((a, r) => a + r.spitze, 0)), einheiten: erg.length })}
        onStatus={(a, t) => { setZu(a); if (t) setInfo(t); }} />}
      {objekt !== '' && <RueckgaengigKnoepfe r={rueck} gesperrt={!!zu} fertig={(t) => { setInfo(t); setStand((x) => x + 1); rechnen(); }} />}
    </>
  );
}

/** Aufklappbare Aufstellung der offenen Beträge je Eigentümer und Einheit mit den einzelnen Posten */
function OpAufstellung({ konten, jahr }: { konten: Row[]; jahr: number }) {
  const [auf, setAuf] = useState<Set<string>>(new Set());
  if (!konten.length) return <p className="muted small">Zum 31.12.{jahr} sind alle Forderungen ausgeglichen.</p>;
  const um = (k: string) => { const n = new Set(auf); if (n.has(k)) n.delete(k); else n.add(k); setAuf(n); };
  return (
    <>
      <h3 className="sec">Woher kommen die Beträge?</h3>
      <table className="list op-aufstellung">
        <thead><tr><th style={{ width: 36 }} /><th>Einheit</th><th>Eigentümer</th><th className="num">Soll bis 31.12.</th><th className="num">gezahlt bis 31.12.</th><th className="num">Forderung</th><th className="num">Guthaben</th></tr></thead>
        <tbody>{konten.map((z) => (
          <Fragment key={z.key}>
            <tr className={auf.has(z.key) ? 'auf' : ''}>
              <td><button className="icon-btn aufklapp" title="Posten anzeigen" onClick={() => um(z.key)}>{auf.has(z.key) ? <ChevronDown size={17} /> : <ChevronRight size={17} />}</button></td>
              <td>{z.einheit}</td><td>{z.name}</td><td className="num">{eur(z.soll)}</td><td className="num">{eur(z.ist)}</td>
              <td className="num neg">{z.saldo > 0 ? eur(z.saldo) : '–'}</td><td className="num pos">{z.saldo < 0 ? eur(-z.saldo) : '–'}</td>
            </tr>
            {auf.has(z.key) && <tr className="belege-zeile"><td /><td colSpan={6}>
              <table className="list belege"><thead><tr><th>Monat</th><th>Art</th><th>fällig</th><th className="num">Soll</th><th className="num">gezahlt</th><th className="num">offen</th></tr></thead>
                <tbody>{z.posten.filter((x: Row) => Math.abs(Number(x.betrag) - Number(x.bezahlt)) > 0.005).map((x: Row) => (
                  <tr key={x.id}><td>{x.monat}</td><td>{x.art}</td><td>{datum(x.faellig)}</td><td className="num">{eur(Number(x.betrag))}</td><td className="num">{eur(Number(x.bezahlt))}</td>
                    <td className={'num ' + (Number(x.betrag) - Number(x.bezahlt) > 0 ? 'neg' : 'pos')}>{eur(Number(x.betrag) - Number(x.bezahlt))}</td></tr>))}</tbody></table>
              <p className="muted small">Ausgeglichene Posten sind ausgeblendet. Ein negativer Betrag heißt: mehr gezahlt als gefordert.</p>
            </td></tr>}
          </Fragment>))}
        </tbody>
        <tfoot><tr><td /><td colSpan={4}>Summe</td><td className="num">{eur(konten.filter((z) => z.saldo > 0).reduce((a, z) => a + z.saldo, 0))}</td><td className="num">{eur(konten.filter((z) => z.saldo < 0).reduce((a, z) => a - z.saldo, 0))}</td></tr></tfoot>
      </table>
    </>
  );
}

/* =================== Eigentümerabrechnung (Mietverwaltung) =================== */

export function EigentuemerAbrechnungPage() {
  const { objekte, objekt, setObjekt, o } = useObjekte('Mietverwaltung');
  const [jahr, setJahr] = useState(new Date().getFullYear() - 1);
  const [ein, setEin] = useState<Row[]>([]);
  const [aus, setAus] = useState<Position[]>([]);
  const [offen, setOffen] = useState(0);
  const [info, setInfo] = useState('');
  const [eig, setEig] = useState<Row[]>([]);
  const [bank, setBank] = useState<{ n: number; anfang: number; ende: number }>({ n: 0, anfang: 0, ende: 0 });
  const [stand, setStand] = useState(0);
  const [ke, setKe] = useState<Kontoentwicklung | null>(null);
  const [gruendeAuf, setGruendeAuf] = useState(false);

  useEffect(() => {
    if (objekt === '') return;
    (async () => {
      setEin(await db.select(`SELECT k.nummer, k.name, SUM(b.betrag) AS betrag FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
        WHERE b.objekt_id = $1 AND k.art = 'Einnahme' AND COALESCE(k.euer, 1) = 1 AND ${BJ('b')} = CAST($2 AS INTEGER) GROUP BY k.id ORDER BY k.nummer`, [objekt, String(jahr)]));
      // Nur Konten mit Haken „EÜR“ gehören in die Einnahmen-Überschuss-Rechnung des Eigentümers
      setAus((await kostenErmitteln(Number(objekt), jahr, false)).filter((p) => p.euer));
      // Stichtag 31.12.: nur Zahlungen bis zum 31.12. zählen (wie im Vermögensbericht der WEG)
      setOffen(Number((await db.select(`SELECT COALESCE(SUM(s.betrag - COALESCE((SELECT SUM(b.betrag) FROM buchungen b WHERE b.sollstellung_id = s.id AND b.datum <= $2), 0)), 0) AS x
        FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1 AND s.faellig <= $2`, [objekt, `${jahr}-12-31`]))[0].x));
      // Auszahlungen an / Einzahlungen vom Eigentümer: keine Einnahmen oder Kosten, nur Kontobewegung
      setEig(await db.select(`SELECT b.datum, b.betrag, b.text, k.nummer, k.name FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
        WHERE b.objekt_id = $1 AND k.art = 'Eigentümer' AND ${BJ('b')} = CAST($2 AS INTEGER) ORDER BY k.nummer, b.datum`, [objekt, String(jahr)]));
      // Kontostand 01.01. (von Hand oder laut Bank), Stand laut Bank 31.12. und die Gründe einer Differenz
      const k = await kontoentwicklung(Number(objekt), jahr);
      setKe(k);
      setBank({ n: k.n, anfang: k.anfang, ende: k.ende });
    })();
  }, [objekt, jahr, stand]);

  const summeEin = ein.reduce((a, x) => a + Number(x.betrag), 0);
  const uml = aus.filter((p) => p.umlagefaehig), nicht = aus.filter((p) => !p.umlagefaehig);
  const sU = uml.reduce((a, p) => a + p.betrag, 0), sN = nicht.reduce((a, p) => a + p.betrag, 0);
  const ueberschuss = summeEin - sU - sN;
  const sEig = eig.reduce((a, x) => a + Number(x.betrag), 0);   // Auszahlungen negativ, Einzahlungen positiv
  const eigBuch = eig.map((x) => ({ datum: String(x.datum), konto: `${x.nummer} ${x.name}`, text: x.text, betrag: Number(x.betrag) }));
  const endeRechnerisch = r2(bank.anfang + ueberschuss + sEig), differenz = r2(bank.ende - endeRechnerisch);
  const hdl = aus.filter((p) => p.hdl).reduce((a, p) => a + (p.betrag35a ?? p.betrag), 0), hwl = aus.filter((p) => p.hwl).reduce((a, p) => a + (p.betrag35a ?? p.betrag), 0);

  async function pdf() {
    if (!o) return;
    if (!o.eigentuemer_id) { setInfo(OHNE_EIGENTUEMER); return; }
    const p = (await db.select('SELECT * FROM personen WHERE id = $1', [o.eigentuemer_id]))[0] ?? {};
    const b = new Brief(await absender());
    b.kopf([p.firma, [p.anrede === 'Firma' ? '' : p.anrede, p.titel, p.vorname, p.nachname].filter(Boolean).join(' '), p.strasse, [p.plz, p.ort].filter(Boolean).join(' ')], new Date().toISOString().slice(0, 10));
    b.betreff(`Eigentümerabrechnung ${jahr}: ${o.name}`);
    b.y -= 4;
    b.y += b.klein(`${[o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ')}${o.strasse || o.ort ? ' · ' : ''}Abrechnungszeitraum 01.01.${jahr} bis 31.12.${jahr}`, 20, b.y, 170, [107, 111, 118], 9) + 6;
    b.absatz(p.anrede === 'Frau' && p.nachname ? `Sehr geehrte Frau ${[p.titel, p.nachname].filter(Boolean).join(' ')},` : p.anrede === 'Herr' && p.nachname ? `Sehr geehrter Herr ${[p.titel, p.nachname].filter(Boolean).join(' ')},` : 'Sehr geehrte Damen und Herren,', 2);
    b.absatz(`hier ist Ihre Abrechnung für das Jahr ${jahr}. Auf dieser Seite sehen Sie das Wichtigste auf einen Blick, die Einzelheiten folgen auf den nächsten Seiten.`, 6);
    const plus = ueberschuss > 0.005, minus = ueberschuss < -0.005, fb = plus ? GRUEN : minus ? ROT : [31, 35, 40] as [number, number, number];
    b.ergebnisKasten({ titel: `Ihr Ergebnis ${jahr}`, art: plus ? 'Ihr Überschuss' : minus ? 'Ihr Fehlbetrag' : 'Ausgeglichen', betrag: geld(Math.abs(ueberschuss)), farbe: fb,
      tunTitel: 'Gut zu wissen',
      tun: (minus ? 'Die Ausgaben waren höher als die Einnahmen. ' : plus ? 'Die Einnahmen waren höher als die Ausgaben. ' : 'Einnahmen und Ausgaben sind gleich hoch. ')
        + (eig.length ? `An Sie ausgezahlt haben wir im Jahr ${geld(Math.max(0, -sEig))}, Einzelheiten unter „Kontoentwicklung“.` : 'Einzelheiten folgen auf den nächsten Seiten.') });
    b.abschnitt('So entsteht Ihr Ergebnis'); b.y += 2;
    b.rechnung([
      { text: `Ihre Einnahmen ${jahr}`, betrag: geld(summeEin), erklaerung: 'Mieten und sonstige Einnahmen des Objekts, einzeln aufgeführt auf der nächsten Seite' },
      { text: 'minus umlagefähige Kosten', betrag: '− ' + geld(sU), erklaerung: 'Betriebskosten, die über die Nebenkostenabrechnung an die Mieter gehen' },
      { text: 'minus übrige Kosten', betrag: '− ' + geld(sN), erklaerung: 'Nicht umlagefähig: Kosten, die Sie als Eigentümer selbst tragen, z. B. Verwaltung und Instandhaltung' },
      { text: plus ? '= Ihr Überschuss' : minus ? '= Ihr Fehlbetrag' : '= Ergebnis', betrag: geld(Math.abs(ueberschuss)),
        erklaerung: plus ? 'Das ist Ihr Ergebnis aus dem Objekt vor Steuern.' : minus ? 'Die Kosten waren höher als die Einnahmen.' : 'Einnahmen und Kosten sind gleich.' },
    ], fb);
    b.klein('Auf den nächsten Seiten: Einnahmen und Kosten im Einzelnen, getrennt nach umlagefähig und nicht umlagefähig, und die Kontoentwicklung.', 20, b.y, 170, [107, 111, 118], 8.8);
    b.neueSeite();
    b.abschnitt('Einnahmen und Kosten im Einzelnen');
    b.tabelle(['Einnahmen', 'Betrag'], ein.map((x) => [`${x.nummer} ${x.name}`, geld(Number(x.betrag))]), [['Summe Einnahmen', geld(summeEin)]]);
    b.tabelle(['Umlagefähige Kosten', 'Betrag'], uml.map((x) => [`${x.nummer} ${x.name}`, geld(x.betrag)]), [['Summe umlagefähig', geld(sU)]]);
    b.tabelle(['Nicht umlagefähige Kosten', 'Betrag'], nicht.map((x) => [`${x.nummer} ${x.name}`, geld(x.betrag)]), [['Summe nicht umlagefähig', geld(sN)]]);
    if (eig.length) {
      b.abschnitt('Auszahlungen an den Eigentümer');
      b.gruppenTabelle(['Monat', 'Überwiesen am', 'Buchungstext', 'Betrag'], eigentuemerGruppen(eigBuch), geld(-sEig), [34, 30, 80, 26], [91, 104, 140]);
    }
    if (eig.length || bank.n) {
      const kz: [string, string][] = bank.n ? [[`Kontostand am 01.01.${jahr}`, geld(bank.anfang)]] : [];
      kz.push(['Überschuss / Fehlbetrag', geld(ueberschuss)]);
      if (eig.length) kz.push([eig.some((x) => Number(x.betrag) > 0) ? 'Auszahlungen und Einzahlungen Eigentümer' : 'Auszahlungen an den Eigentümer', geld(sEig)]);
      b.platz(kz.length * 8 + 34);   // Kontoentwicklung mit Abgleich nicht über zwei Seiten
      b.tabelle(['Kontoentwicklung', 'Betrag'], kz, [[bank.n ? `Kontostand am 31.12.${jahr} (rechnerisch)` : 'Veränderung des Kontostands', geld(bank.n ? endeRechnerisch : ueberschuss + sEig)]]);
      if (bank.n) b.absatz(Math.abs(differenz) < 0.01 ? `Der Kontostand stimmt mit dem Kontoauszug zum 31.12.${jahr} überein (${geld(bank.ende)}).`
        : `Kontostand laut Kontoauszug zum 31.12.${jahr}: ${geld(bank.ende)}. Differenz ${geld(differenz)}${ke?.gruende.length ? `. Sie ergibt sich aus: ${gruendeText(ke.gruende, geld)}.` : ', z. B. durch Kautionen, offene Rechnungen oder Buchungen ohne Bankumsatz.'}`, 4);
      if (eig.length) b.absatz(EIGENTUEMER_HINWEIS, 6);
    }
    b.tabelle(['Weitere Angaben', 'Betrag'], [['Offene Mietforderungen zum 31.12.', geld(offen)], ['Arbeitskosten § 35a Abs. 2 (haushaltsnahe Dienstleistungen)', geld(hdl)], ['Arbeitskosten § 35a Abs. 3 (Handwerkerleistungen)', geld(hwl)]]);
    if (hdl || hwl) b.absatz(HINWEIS_35A_VERMIETER, 6);
    b.gruss();
    const pfad = await speichern(b.seitenzahlen().bytes(), `Eigentümerabrechnung ${jahr} ${o.name}.pdf`, { bezug: 'Objekt', bezugId: o.id, ordner: [o.name, 'Eigentümerabrechnungen'] });
    setInfo(`Abrechnung abgelegt: ${pfad}`);
    oeffnen(pfad);
  }

  return (
    <>
      <Kopf titel="Eigentümerabrechnung" text="Jährliche Abrechnung für den Eigentümer: Einnahmen, umlagefähige und nicht umlagefähige Kosten"
        {...{ objekte, objekt, setObjekt, jahr, setJahr }}>
        <button className="primary" onClick={pdf} disabled={!o}>PDF erstellen</button>
      </Kopf>
      {info && <p className="info">{info}</p>}
      {o && !o.eigentuemer_id && <p className="warn">{OHNE_EIGENTUEMER}</p>}
      <div className="kpis">
        <div className="kpi"><span>Einnahmen</span><b>{eur(summeEin)}</b></div>
        <div className="kpi"><span>Umlagefähige Kosten</span><b className="neg">{eur(sU)}</b></div>
        <div className="kpi"><span>Nicht umlagefähige Kosten</span><b className="neg">{eur(sN)}</b></div>
        <div className="kpi"><span>Überschuss</span><b className={farbe(-(summeEin - sU - sN))}>{eur(summeEin - sU - sN)}</b></div>
        {eig.length > 0 && <div className="kpi"><span>An Eigentümer ausgezahlt</span><b>{eur(-sEig)}</b><small>{eig.filter((x) => Number(x.betrag) < 0).length} Auszahlungen</small></div>}
      </div>
      {bank.n > 0 && endeRechnerisch < 0 && <p className="warn">Achtung: Nach den Auszahlungen an den Eigentümer ist das Objektkonto zum 31.12.{jahr} rechnerisch im Minus ({eur(endeRechnerisch)}). Es fehlt Geld für laufende Kosten.</p>}
      {objekt !== '' && <AbrechnungsUebersicht objekt={Number(objekt)} jahr={jahr} pos={aus} stand={stand} mitEinnahmen={false} titel={`Kosten ${jahr}: Übersicht der Buchungskonten`}
        onChanged={(t) => { setInfo(t); setStand((x) => x + 1); }} schluessel={() => <span className="muted">–</span>} />}
      <div className="grid2">
        {[['Einnahmen', ein.map((x) => ({ k: x.nummer, n: x.name, b: Number(x.betrag) }))], ['Umlagefähige Kosten', uml.map((x) => ({ k: x.nummer, n: x.name, b: x.betrag }))],
          ['Nicht umlagefähige Kosten', nicht.map((x) => ({ k: x.nummer, n: x.name, b: x.betrag }))]].map(([t, rows]: any) => (
          <section className="card" key={t}>
            <div className="card-head"><h2>{t}</h2></div>
            {rows.length === 0 ? <p className="muted">Keine Buchungen im Jahr {jahr}.</p> : (
              <table className="list"><tbody>{rows.map((x: any) => <tr key={x.k}><td>{x.k}</td><td>{x.n}</td><td className="num">{eur(x.b)}</td></tr>)}</tbody></table>)}
          </section>))}
        {eig.length > 0 && <section className="card">
          <div className="card-head"><h2>Auszahlungen an den Eigentümer</h2></div>
          <table className="list"><tbody>
            <tr className="sum"><td colSpan={2}>Gesamt {jahr}</td><td className="num">{eur(-sEig)}</td></tr>
            {eig.map((x, i) => <tr key={i}><td>{datum(x.datum)}</td><td>{x.nummer === '1701' ? 'Einzahlung · ' : ''}{x.text || x.name}</td><td className={'num ' + (Number(x.betrag) > 0 ? 'pos' : '')}>{eur(Math.abs(Number(x.betrag)))}</td></tr>)}
          </tbody></table>
          <p className="muted small">{EIGENTUEMER_HINWEIS}</p>
        </section>}
        {(eig.length > 0 || bank.n > 0) && <section className="card">
          <div className="card-head"><h2>Kontoentwicklung</h2></div>
          <table className="list"><tbody>
            {bank.n > 0 && <tr><td>Kontostand am 01.01.{jahr}</td><td className="num">{eur(bank.anfang)}</td></tr>}
            <tr><td>+ Überschuss / Fehlbetrag</td><td className={'num ' + farbe(-ueberschuss)}>{eur(ueberschuss)}</td></tr>
            {eig.length > 0 && <tr><td>− Auszahlungen an den Eigentümer{eig.some((x) => Number(x.betrag) > 0) ? ' (abzüglich Einzahlungen)' : ''}</td><td className="num neg">{eur(-sEig)}</td></tr>}
            <tr className="sum"><td>{bank.n > 0 ? `Kontostand am 31.12.${jahr} (rechnerisch)` : 'Veränderung des Kontostands'}</td><td className={'num ' + ((bank.n ? endeRechnerisch : ueberschuss + sEig) < 0 ? 'neg' : '')}>{eur(bank.n ? endeRechnerisch : ueberschuss + sEig)}</td></tr>
            {bank.n > 0 && <tr><td>Kontostand laut Bank am 31.12.{jahr}</td><td className="num">{eur(bank.ende)}{Math.abs(differenz) < 0.01 ? ' ✓' : ''}</td></tr>}
          </tbody></table>
          {bank.n > 0 && Math.abs(differenz) >= 0.01 && (ke?.gruende.length ? <div className="diff-gruende">
            <p className="small"><b>Differenz {eur(differenz)}</b> zwischen Kontostand laut Bank und rechnerischem Kontostand. Sie setzt sich so zusammen:</p>
            <table className="list"><tbody>
              {ke.gruende.map((g) => <tr key={g.schluessel}><td>{g.text}{g.posten.length ? <span className="muted"> · {g.posten.length} Posten</span> : null}</td><td className="num">{eur(g.betrag)}</td></tr>)}
              {Math.abs(ke.rest) >= 0.01 && <tr><td className="muted">Nicht erklärter Rest</td><td className="num">{eur(ke.rest)}</td></tr>}
              <tr className="sum"><td>Differenz</td><td className="num">{eur(differenz)}</td></tr>
            </tbody></table>
            {ke.gruende.some((g) => g.posten.length) && <button className="link small" onClick={() => setGruendeAuf(!gruendeAuf)}>{gruendeAuf ? 'Einzelposten ausblenden' : 'Einzelposten anzeigen'}</button>}
            {gruendeAuf && <table className="list belege"><thead><tr><th>Grund</th><th>Datum</th><th>Text</th><th>Konto</th><th className="num">Betrag</th></tr></thead>
              <tbody>{ke.gruende.flatMap((g) => g.posten.slice(0, 50).map((x) => <tr key={g.schluessel + x.id}><td className="small">{g.text.replace(/ \(.*\)$/, '')}</td><td>{datum(x.datum)}</td><td className="small">{x.text}{x.einheit ? ` · ${x.einheit}` : ''}</td><td className="small">{x.konto}</td><td className="num">{eur(x.betrag)}</td></tr>))}</tbody></table>}
          </div> : <p className="muted small">Differenz {eur(differenz)}, z. B. durch Kautionen, offene Rechnungen oder Buchungen ohne Bankumsatz.</p>)}
        </section>}
        {objekt !== '' && <KontoabgleichKarte objekt={Number(objekt)} jahr={jahr} stand={stand} />}
        <section className="card">
          <div className="card-head"><h2>Weitere Angaben</h2></div>
          <table className="list"><tbody>
            <tr><td>Offene Mietforderungen zum 31.12.{jahr}</td><td className="num">{eur(offen)}</td></tr>
            <tr><td>Arbeitskosten § 35a Abs. 2 (haushaltsnahe Dienstleistungen)</td><td className="num">{eur(hdl)}</td></tr>
            <tr><td>Arbeitskosten § 35a Abs. 3 (Handwerkerleistungen)</td><td className="num">{eur(hwl)}</td></tr>
          </tbody></table>
          {(hdl > 0 || hwl > 0) && <p className="muted small">{HINWEIS_35A_VERMIETER}</p>}
        </section>
      </div>
    </>
  );
}

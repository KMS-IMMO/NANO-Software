// Buchhaltung: Buchungsjournal mit manueller Buchung, Buchungsregeln, Kontenübersicht (GuV) und Berichte.
import { BetragFeld } from '../components/BetragFeld';
import { kontoWechselNachfragen } from '../logic/kontoPosten';
import { betragZahl } from '../lib/betrag';
import { OffeneUmsaetze } from '../components/OffeneUmsaetze';
import { AuszugImport } from '../components/AuszugImport';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarChart3, BookOpen, ChevronDown, ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText, Gavel, Paperclip, Pencil, PiggyBank, Plus, Receipt, RefreshCw, Search, Sparkles, StickyNote, Trash2, Users, User, X } from 'lucide-react';
import { EntityTable, datum, eur, num } from '../components/EntityTable';
import { db, insert, remove, update, type Row } from '../db';
import { einheitLabel, einheitPerson, personLabel } from '../db/labels';
import { OP_SQL } from '../logic/soll';
import { tabellenSchluessel } from '../logic/nebenkosten';
import { csv, dDatum, einnahmenAusgabenPdf, einnahmenOderAusgabenPdf, geld, listePdf } from '../lib/pdf';
import { oeffnen, speichern } from '../lib/dateien';
import { useObjektKontext } from '../logic/objektKontext';
import { RechnungErfassen } from '../components/RechnungErfassen';
import { BELEGE_SQL, BuchungBelege } from '../components/BuchungBelege';
import { DatevDialog } from '../components/DatevDialog';
import { BuchenDialog } from '../components/BuchenDialog';
import { Wiederkehrend } from '../components/Wiederkehrend';
import { summeTeile, zahlungText, zahlungVerrechnung, zahlungenBuendeln } from '../logic/zahlungGruppen';
import { BJ, aufteilungLoeschen, buchungLoeschen, loeschHinweis } from '../logic/buchung';
import { buchungGesperrt, gesperrt, sperrText } from '../logic/abschluss';
import { ruecklageMonate, ruecklageZeitraum } from '../logic/ruecklage';
import { DatumFeld, JahrWahl } from '../components/DatumFeld';
import { KontostandLeiste, type StatusFilter } from '../components/KontostandLeiste';
import { KontoumsaetzeAnsicht } from '../components/KontoumsaetzeAnsicht';
import { STATUS_TEXT, bankStatus, barSetzen, passendeUmsaetze, saldoDatum, verbinden } from '../logic/kontostand';
import { heuteLokal } from '../lib/heute';

// Konten der Erhaltungsrücklage: bei einer WEG nicht in der GuV, sondern im eigenen Rücklagen-Ausweis
const RL_KONTEN = ['1260', '1261', '1262'];

const heute = () => heuteLokal();
const zahl = (s: string) => betragZahl(s) ?? 0;
const kontoOptions = `SELECT id AS value, nummer || ' ' || name AS label, hdl, hwl FROM buchungskonten ORDER BY nummer`;

/** Passt die Buchung (oder Rechnung) zur Suche? Mehrere Wörter müssen alle vorkommen. Beträge findet man als 350, 350,00, 1.234,50 oder 1234.5 */
function trifft(r: Row, suche: string): boolean {
  const b = Math.abs(Number(r.betrag) || 0);
  const betragTexte = [b.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), b.toFixed(2).replace('.', ','), b.toFixed(2), String(b)];
  const d = String(r.datum ?? ''), f = String(r.faellig ?? '');
  const heu = [r.id, d, d && `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, f && `${f.slice(8, 10)}.${f.slice(5, 7)}.${f.slice(0, 4)}`, r.objekt, r.einheit, r.person, r.einheit_person,
    r.nummer, r.konto, r.firma, r.text, r.notiz, r.rechnungsnr, ...betragTexte].filter(Boolean).join(' | ').toLowerCase();
  return suche.toLowerCase().split(/\s+/).filter(Boolean).every((w) => {
    if (/^-?[\d.,]+$/.test(w) && /\d/.test(w)) {
      // Zahl: als Betrag (auch ohne Tausenderpunkt) oder als Datumsteil/Nummer
      const n = Number(w.replace(/^-/, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
      if (Number.isFinite(n) && Math.abs(n - b) < 0.005) return true;
    }
    return heu.includes(w);
  });
}

function useObjekte() {
  const [objekte, setObjekte] = useState<Row[]>([]);
  useEffect(() => { db.select('SELECT id, name, verwaltungsart FROM objekte ORDER BY name').then(setObjekte); }, []);
  return objekte;
}

async function ablegen(bytes: Uint8Array, datei: string) {
  const pfad = await speichern(bytes, datei, { bezug: 'Objekt', bezugId: 0, ordner: ['Berichte'] });
  oeffnen(pfad);
  return pfad;
}

/* =================== Buchungsjournal =================== */

export function JournalPage() {
  const fix = useObjektKontext();
  const objekte = useObjekte();
  const [objekt, setObjekt] = useState<number | ''>(fix?.id ?? '');
  const [jahr, setJahr] = useState(new Date().getFullYear());
  const [monat, setMonat] = useState('');
  const [kontoWahl, setKontoWahl] = useState<number[]>([]);
  const [konten, setKonten] = useState<Row[]>([]);
  const [alleRows, setRows] = useState<Row[]>([]);
  const [alleRechnungen, setOffeneRechnungen] = useState<Row[]>([]);
  const [suche, setSuche] = useState('');
  const [aktualisiert, setAktualisiert] = useState('');
  const [ansicht, setAnsicht] = useState<'buchungen' | 'umsaetze' | 'rechnungen' | 'wiederkehrend'>('buchungen');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [saldoTag, setSaldoTag] = useState<string | null>(null);
  const [passendU, setPassendU] = useState<Record<number, Row[]>>({});
  const [edit, setEdit] = useState<Row | null>(null);
  const [modus, setModus] = useState<'rechnung' | 'buchung'>('rechnung');
  const [fehler, setFehler] = useState('');
  const [info, setInfo] = useState('');
  const [rEdit, setREdit] = useState<Row | null>(null);
  const [belegFuer, setBelegFuer] = useState<Row | null>(null);
  const [datev, setDatev] = useState(false);
  const [buchen, setBuchen] = useState(false);
  const [bankVersion, setBankVersion] = useState(0);
  const [wahl, setWahl] = useState<Set<number>>(new Set());
  const [pdfMenue, setPdfMenue] = useState(false);
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [schl, setSchl] = useState<Record<number, string>>({});   // Verteilerschlüssel je Konto für „Alle Einheiten“
  const [proSeite, setProSeite] = useState(100);
  const [seiteNr, setSeiteNr] = useState(0);
  const [aufgeklappt, setAufgeklappt] = useState<Set<string>>(new Set());

  useEffect(() => { db.select(kontoOptions).then(setKonten); }, []);
  // Jahr mit Buchungen zeigen: hat das gewählte Jahr keine, das neueste Jahr mit Buchungen wählen
  const jahrPruefen = async () => {
    const wo = objekt !== '' ? `WHERE b.objekt_id = ${Number(objekt)}` : '';
    const r = (await db.select(`SELECT MAX(${BJ('b')}) AS j, SUM(CASE WHEN ${BJ('b')} = ${Number(jahr)} THEN 1 ELSE 0 END) AS n FROM buchungen b ${wo}`))[0];
    if (r?.j && !Number(r.n) && Number(r.j) !== jahr) setJahr(Number(r.j));
  };
  useEffect(() => { jahrPruefen(); }, [objekt]);
  useEffect(() => { setWahl(new Set()); }, [objekt, jahr, monat, kontoWahl.join(',')]);
  const nachBank = (t?: string) => { if (t) setInfo(t); load(); jahrPruefen(); };
  async function auswahlLoeschen() {
    const liste = rows.filter((r) => wahl.has(r.id));
    for (const r of liste) { const sp = await buchungGesperrt(Number(r.objekt_id), r.datum, r.jahr); if (sp) { setInfo(sperrText(sp)); return; } }
    const bank = liste.filter((r) => r.bankumsatz_id).length;
    const gruppen = [...new Set(liste.filter((r) => r.aufteilung).map((r) => Number(r.aufteilung)))];
    if (!window.confirm(`${liste.length} Buchung(en) über zusammen ${eur(liste.reduce((a, r) => a + Math.abs(Number(r.betrag)), 0))} löschen?${gruppen.length ? `\n\n${gruppen.length === 1 ? 'Eine Aufteilung wird' : `${gruppen.length} Aufteilungen werden`} dabei mit allen Teilen gelöscht.` : ''}${bank ? `\n\n${bank} davon stammen aus dem Kontoauszug. Die Bankumsätze stehen danach wieder oben unter „Aus dem Kontoauszug“ zum Buchen bereit.` : ''}`)) return;
    for (const g of gruppen) await aufteilungLoeschen(g);
    for (const r of liste) if (!r.aufteilung) await buchungLoeschen(Number(r.id));
    setWahl(new Set()); setInfo(`${liste.length} Buchung(en) gelöscht.`); load(); setBankVersion((v) => v + 1);
  }
  const load = async () => {
    const w = [`${BJ('b')} = ${Number(jahr)}`];
    if (monat) w.push(`substr(b.datum, 6, 2) = '${monat}'`);
    if (objekt !== '') w.push(`b.objekt_id = ${Number(objekt)}`);
    if (kontoWahl.length) w.push(`b.buchungskonto_id IN (${kontoWahl.map(Number).join(',')})`);
    setRows(await db.select(`SELECT b.*, (SELECT COUNT(*) FROM buchungen x WHERE x.aufteilung = b.aufteilung) AS teile_n, (SELECT COUNT(*) FROM buchungen x WHERE x.aufteilung = b.aufteilung AND x.id <= b.id) AS teil_nr, (SELECT SUM(x.betrag) FROM buchungen x WHERE x.aufteilung = b.aufteilung) AS teile_summe, k.nummer, k.name AS konto, k.art AS kontoart, o.name AS objekt, e.nummer AS einheit, e.lfd_nr AS einheit_lfd, COALESCE(f.name, rf.name) AS firma, COALESCE(b.rechnungsnr, r.rechnungsnr) AS rechnungsnr, r.datum AS rechnungsdatum, r.zeitraum_von, r.zeitraum_bis, COALESCE(r.mwst_satz, k.mwst) AS mwst_satz, ${BJ('b')} AS abr_jahr, ${BELEGE_SQL} AS belege,
        (SELECT u.datum FROM bankumsaetze u WHERE u.id = b.bankumsatz_id) AS bankumsatz_datum,
        COALESCE((SELECT ${personLabel('pp')} FROM sollstellungen ss JOIN personen pp ON pp.id = ss.person_id WHERE ss.id = b.sollstellung_id),
          (SELECT u.gegenpartei FROM bankumsaetze u WHERE u.id = b.bankumsatz_id)) AS person,
        CASE WHEN b.einheit_id IS NOT NULL THEN ${einheitPerson('e')} END AS einheit_person
      FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id LEFT JOIN objekte o ON o.id = b.objekt_id LEFT JOIN einheiten e ON e.id = b.einheit_id
      LEFT JOIN firmen f ON f.id = b.firma_id LEFT JOIN rechnungen r ON r.id = b.rechnung_id LEFT JOIN firmen rf ON rf.id = r.firma_id
      WHERE ${w.join(' AND ')} ORDER BY b.datum, b.id`));
    // Bankstatus: Buchungen ohne Kontoumsatz und passende offene Umsätze (gleicher Betrag, nahes Datum) zum Verbinden
    if (objekt !== '') {
      const sd = await saldoDatum(Number(objekt)); setSaldoTag(sd);
      const ohne = (await db.select(`SELECT id, objekt_id, datum, betrag, bankumsatz_id, zahlweg FROM buchungen b WHERE ${w.join(' AND ')} AND b.bankumsatz_id IS NULL AND b.aufteilung IS NULL`))
        .filter((b) => ['ohne', 'bar'].includes(bankStatus(b, sd))).slice(0, 120);
      const pu: Record<number, Row[]> = {};
      for (const b of ohne) { const l = await passendeUmsaetze(b); if (l.length) pu[b.id] = l; }
      setPassendU(pu);
    } else { setSaldoTag(null); setPassendU({}); }
    const wr = ['r.bezahlt_am IS NULL'];
    if (objekt !== '') wr.push(`r.objekt_id = ${Number(objekt)}`);
    if (kontoWahl.length) wr.push(`r.buchungskonto_id IN (${kontoWahl.map(Number).join(',')})`);
    setOffeneRechnungen(await db.select(`SELECT r.*, f.name AS firma, k.nummer, k.name AS konto, o.name AS objekt, e.nummer AS einheit
      FROM rechnungen r LEFT JOIN firmen f ON f.id = r.firma_id LEFT JOIN buchungskonten k ON k.id = r.buchungskonto_id LEFT JOIN objekte o ON o.id = r.objekt_id LEFT JOIN einheiten e ON e.id = r.einheit_id
      WHERE ${wr.join(' AND ')} AND NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.rechnung_id = r.id) ORDER BY r.datum, r.id`));
  };
  useEffect(() => { load(); }, [objekt, jahr, monat, kontoWahl.join(',')]);
  /** Seite neu laden (z. B. nach Zahlungsanpassungen in einem anderen Fenster): Buchungen, Kontoauszug, Konten */
  async function aktualisieren() {
    await load(); setBankVersion((v) => v + 1); db.select(kontoOptions).then(setKonten);
    setAktualisiert(new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  // Suche über Betrag, Eigentümer/Mieter/Zahler, Datum, Einheit, Konto, Unternehmen, Text und Buchungsnummer
  const gesucht = suche.trim() ? alleRows.filter((r) => trifft(r, suche)) : alleRows;
  const mitBank = objekt !== '';
  const rows = mitBank && statusFilter ? gesucht.filter((r) => { const st = bankStatus(r, saldoTag); return statusFilter === 'ohne' ? st === 'ohne' : st === statusFilter; }) : gesucht;
  useEffect(() => { setStatusFilter(''); }, [objekt]);
  async function bankAktion(f: () => Promise<void>, text: string) {
    try { await f(); setInfo(text); load(); setBankVersion((v) => v + 1); } catch (e) { setInfo(String((e as Error)?.message ?? e)); }
  }
  const offeneRechnungen = suche.trim() ? alleRechnungen.filter((r) => trifft(r, suche)) : alleRechnungen;
  useEffect(() => { setWahl(new Set()); setSeiteNr(0); }, [suche]);
  useEffect(() => { setSeiteNr(0); }, [objekt, jahr, monat, kontoWahl.join(','), statusFilter]);
  useEffect(() => {
    if (objekt === '') { setEinheiten([]); return; }
    db.select(`SELECT e.id, e.nummer, ${einheitLabel('e')} AS label FROM einheiten e WHERE e.objekt_id = $1 ORDER BY e.lfd_nr, e.nummer`, [Number(objekt)]).then(setEinheiten);
  }, [objekt]);
  useEffect(() => {
    if (objekt === '') { setSchl({}); return; }
    tabellenSchluessel(Number(objekt), Number(jahr)).then(setSchl).catch(() => setSchl({}));
  }, [objekt, jahr]);
  /** „Alle Einheiten“ mit dem Schlüssel, nach dem die Abrechnung den Betrag verteilt */
  const alleText = (r: Row) => (r.buchungskonto_id && schl[r.buchungskonto_id] ? `Alle · ${schl[r.buchungskonto_id]}` : 'Alle Einheiten');
  // Seitenweise anzeigen (0 = alle)
  // Eine Überweisung, die auf mehrere offene Posten verrechnet wurde, steht als eine Zeile mit dem kompletten Betrag
  const zahlungen = zahlungenBuendeln(rows);
  const seiten = proSeite ? Math.max(1, Math.ceil(zahlungen.length / proSeite)) : 1;
  const seiteJetzt = Math.min(seiteNr, seiten - 1);
  const seiteAb = proSeite ? seiteJetzt * proSeite : 0;
  // Neueste Buchung oben; die Exporte bleiben chronologisch
  const neuesteZuerst = [...zahlungen].reverse();
  const seite = proSeite ? neuesteZuerst.slice(seiteAb, seiteAb + proSeite) : neuesteZuerst;
  const spalten = 16 + (mitBank ? 2 : 0) + (fix ? 0 : 1);
  /** Einheit direkt in der Tabelle ändern („Alle Einheiten“ = ganzes Objekt) */
  async function einheitSetzen(r: Row, wert: string) {
    const sp = await buchungGesperrt(Number(r.objekt_id), r.datum, r.jahr);
    if (sp) { setInfo(sperrText(sp)); return; }
    await update('buchungen', r.id, { einheit_id: wert ? Number(wert) : null });
    const e = einheiten.find((x) => String(x.id) === wert);
    setInfo(`Buchung ${r.id}: ${e ? `Einheit ${e.label}` : 'alle Einheiten'}.`); load();
  }

  const soll = rows.reduce((a, r) => a + (r.betrag < 0 ? -r.betrag : 0), 0), haben = rows.reduce((a, r) => a + (r.betrag > 0 ? r.betrag : 0), 0);
  const kontoText = kontoWahl.length ? konten.filter((k) => kontoWahl.includes(k.value)).map((k) => String(k.label).split(' ')[0]).join(', ') : '';
  const bez = [objekte.find((o) => o.id === objekt)?.name ?? 'Alle Liegenschaften', monat ? `${monat}/${jahr}` : String(jahr), kontoText && `Konten ${kontoText}`].filter(Boolean).join(' · ');

  async function speichernBuchung() {
    if (!edit) return;
    setFehler('');
    if (!edit.datum || !edit.objekt_id || !edit.buchungskonto_id || !edit.betrag) { setFehler('Bitte Datum, Liegenschaft, Konto und Betrag ausfüllen.'); return; }
    // Abgeschlossenes Jahr: weder das neue noch (beim Bearbeiten) das bisherige Datum darf darin liegen
    const sp = (await buchungGesperrt(Number(edit.objekt_id), edit.datum, edit.jahr)) ?? (edit.id ? await buchungGesperrt(Number(edit.alt_objekt ?? edit.objekt_id), edit.alt_datum, edit.jahr) : null);
    if (sp) { setFehler(sperrText(sp)); return; }
    const vz = edit.richtung === 'Einnahme' ? 1 : -1;
    const gesamt = Math.abs(zahl(String(edit.betrag)));
    // Firma: gewählter Kontakt oder neuer Name wird als Firmenkontakt angelegt
    let firma_id: number | null = null;
    const fname = String(edit.firma ?? '').trim();
    if (fname) {
      const da = (await db.select('SELECT id FROM firmen WHERE lower(name) = lower($1)', [fname]))[0];
      firma_id = da ? da.id : await insert('firmen', { name: fname, gewerk: 'Lieferant' });
    }
    const basis = { datum: edit.datum, objekt_id: Number(edit.objekt_id), buchungskonto_id: Number(edit.buchungskonto_id), text: edit.text || null, notiz: String(edit.notiz ?? '').trim() || null, firma_id };
    // § 35a-Anteil nur bei Konten mit HDL/HWL und nur für Ausgaben
    const k35 = konten.find((k) => Number(k.value) === Number(edit.buchungskonto_id));
    const a35 = k35 && (k35.hdl || k35.hwl) && vz < 0 && String(edit.anteil_35a ?? '').trim() !== '' ? Math.abs(zahl(String(edit.anteil_35a))) : null;
    if (a35 !== null && a35 > gesamt + 0.005) { setFehler(`Der § 35a-Anteil (${eur(a35)}) kann nicht größer sein als der Betrag (${eur(gesamt)}).`); return; }
    if (edit.id && (edit.bankumsatz_id || edit.sollstellung_id || edit.rechnung_id)) {
      const woher = edit.bankumsatz_id ? 'aus dem Bankimport' : edit.sollstellung_id ? 'zu einem offenen Posten' : 'zu einer Rechnung';
      if (Math.abs(Math.abs(Number(edit.alt_betrag)) - gesamt) > 0.005 && !window.confirm(`Diese Buchung gehört ${woher}. Wenn du den Betrag änderst, passt er nicht mehr dazu. Trotzdem speichern?`)) return;
    }
    if (edit.einheit_id === 'eigen') {
      if (edit.id) await buchungLoeschen(Number(edit.id));
      const teile = Object.entries((edit.anteile ?? {}) as Record<string, string>).filter(([, v]) => v !== '');
      const summe = Math.round(teile.reduce((a, [, v]) => a + zahl(v), 0) * 100) / 100;
      if (!teile.length) { setFehler('Bitte mindestens eine Einheit anhaken.'); return; }
      if (Math.abs(summe - gesamt) > 0.005) { setFehler(`Die Beträge der Einheiten (${eur(summe)}) ergeben nicht den Gesamtbetrag (${eur(gesamt)}).`); return; }
      for (const [eid, v] of teile) await insert('buchungen', { ...basis, einheit_id: Number(eid), betrag: vz * zahl(v),
        anteil_35a: a35 === null || !gesamt ? null : Math.round(a35 * zahl(v) / gesamt * 100) / 100 });
      setInfo(`Buchung über ${eur(gesamt)} auf ${teile.length} Einheiten verteilt.`);
    } else {
      const v = { ...basis, einheit_id: edit.einheit_id ? Number(edit.einheit_id) : null, betrag: vz * gesamt, anteil_35a: a35 };
      if (edit.id) await update('buchungen', edit.id, v); else await insert('buchungen', v);
      setInfo(edit.id ? `Buchung ${edit.id} geändert.` : `Buchung über ${eur(gesamt)} erfasst.`);
      if (edit.id && edit.sollstellung_id) { const m = await kontoWechselNachfragen(Number(edit.id)); if (m) setInfo(m); }
    }
    setEdit(null); load();
  }
  async function loeschen(r: Row | null = edit) {
    if (!r?.id) return;
    const sp = await buchungGesperrt(Number(r.alt_objekt ?? r.objekt_id), r.alt_datum ?? r.datum, r.jahr);
    if (sp) { setEdit(null); setInfo(sperrText(sp)); return; }
    const h = loeschHinweis(r);
    if (r.aufteilung) {
      const teile = await db.select('SELECT id, objekt_id, datum, jahr FROM buchungen WHERE aufteilung = $1', [r.aufteilung]);
      for (const t of teile) { const s2 = await buchungGesperrt(Number(t.objekt_id), t.datum, t.jahr); if (s2) { setEdit(null); setInfo(sperrText(s2)); return; } }
      if (!window.confirm(`Diese Buchung ist Teil einer Aufteilung in ${teile.length} Teile. Alle Teile zusammen löschen?${h ? '\n\n' + h : ''}`)) return;
      await aufteilungLoeschen(Number(r.aufteilung)); setEdit(null); setInfo(`Aufteilung mit ${teile.length} Teilen gelöscht.`); load(); setBankVersion((v) => v + 1);
      return;
    }
    if (!window.confirm(`Buchung ${r.id} über ${eur(Math.abs(Number(r.alt_betrag ?? r.betrag)))} löschen?${h ? '\n\n' + h : ''}`)) return;
    await buchungLoeschen(Number(r.id)); setEdit(null); setInfo(`Buchung ${r.id} gelöscht.`); load(); setBankVersion((v) => v + 1);
  }
  const bearbeiten = (r: Row) => { setFehler(''); setModus('buchung'); setEdit({ ...r, firma: r.firma ?? '', alt_betrag: r.betrag, alt_datum: r.datum, alt_objekt: r.objekt_id, anteil_35a: r.anteil_35a == null ? '' : String(r.anteil_35a).replace('.', ','), richtung: r.betrag > 0 ? 'Einnahme' : 'Ausgabe', betrag: String(Math.abs(r.betrag)).replace('.', ',') }); };
  async function rechnungLoeschen(r: Row) {
    const sp = await gesperrt(r.objekt_id, r.bezahlt_am ?? r.datum);
    if (sp) { setInfo(sperrText(sp)); return; }
    if (!window.confirm(`Rechnung ${r.rechnungsnr ?? ''} über ${eur(Number(r.betrag))} löschen?`)) return;
    await remove('rechnungen', r.id); setInfo(`Rechnung ${r.rechnungsnr ?? ''} gelöscht.`.replace('  ', ' ')); load();
  }
  async function rechnungSpeichern() {
    if (!rEdit) return;
    const betrag = Math.abs(zahl(String(rEdit.betrag)));
    if (!rEdit.datum || !rEdit.buchungskonto_id || !betrag) { setFehler('Bitte Datum, Konto und Betrag ausfüllen.'); return; }
    const sp = (await gesperrt(rEdit.objekt_id, rEdit.datum)) ?? (await gesperrt(rEdit.objekt_id, rEdit.alt_datum));
    if (sp) { setFehler(sperrText(sp)); return; }
    let firma_id: number | null = rEdit.firma_id ?? null;
    const fname = String(rEdit.firma ?? '').trim();
    if (fname) { const da = (await db.select('SELECT id FROM firmen WHERE lower(name) = lower($1)', [fname]))[0]; firma_id = da ? da.id : await insert('firmen', { name: fname, gewerk: 'Lieferant' }); }
    else firma_id = null;
    const lohn = String(rEdit.anteil_lohn ?? '').trim() === '' ? null : Math.abs(zahl(String(rEdit.anteil_lohn)));
    if (lohn !== null && lohn > betrag + 0.005) { setFehler('Der § 35a-Anteil kann nicht größer sein als der Betrag.'); return; }
    await update('rechnungen', rEdit.id, { datum: rEdit.datum, faellig: rEdit.faellig || null, rechnungsnr: rEdit.rechnungsnr || null, buchungskonto_id: Number(rEdit.buchungskonto_id), betrag, firma_id, anteil_lohn: lohn });
    setREdit(null); setFehler(''); setInfo(`Rechnung ${rEdit.rechnungsnr ?? ''} geändert.`.replace('  ', ' ')); load();
  }
  async function rechnungBezahlt(r: Row) {
    // Zahldatum abfragen (Vorschlag heute): Eine im Dezember bezahlte Rechnung, die erst im Januar abgehakt wird, gehört ins alte Jahr
    const eingabe = window.prompt(`Rechnung ${r.rechnungsnr ?? ''} über ${eur(Number(r.betrag))}: An welchem Tag wurde sie bezahlt? (TT.MM.JJJJ)`.replace('  ', ' '), datum(heute()));
    if (eingabe === null) return;
    const m = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$/.exec(eingabe) ?? /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(eingabe);
    const tag = !m ? '' : m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (!tag || Number.isNaN(new Date(tag + 'T12:00:00').getTime())) { setInfo('Bitte das Zahldatum als TT.MM.JJJJ eingeben, z. B. 15.12.2025.'); return; }
    if (tag > heute()) { setInfo('Das Zahldatum liegt in der Zukunft. Bitte den Tag der Zahlung eingeben.'); return; }
    const sp = (await gesperrt(r.objekt_id, tag)) ?? (await gesperrt(r.objekt_id, r.datum));   // offene Rechnung zählt bisher im Rechnungsjahr
    if (sp) { setInfo(sperrText(sp)); return; }
    await insert('buchungen', { datum: tag, betrag: -Number(r.betrag), buchungskonto_id: r.buchungskonto_id, objekt_id: r.objekt_id, einheit_id: r.einheit_id,
      rechnung_id: r.id, firma_id: r.firma_id, anteil_35a: r.anteil_lohn ?? null, text: `Rechnung ${r.rechnungsnr ?? ''} ${r.firma ?? ''}`.replace(/\s+/g, ' ').trim() });
    await update('rechnungen', r.id, { bezahlt_am: tag });
    setInfo(`Rechnung ${r.rechnungsnr ?? ''} als bezahlt gebucht.`); load();
  }

  // Nur Einnahmen oder nur Ausgaben: die angezeigte Liste mit allen gesetzten Filtern (Liegenschaft, Jahr, Monat, Konten)
  const exportRichtung = async (art: 'Einnahmen' | 'Ausgaben') => {
    const o = objekt !== '' ? (await db.select('SELECT name, strasse, plz, ort FROM objekte WHERE id = $1', [Number(objekt)]))[0] ?? {} : {};
    const bis = monat ? new Date(jahr, Number(monat), 0).getDate() : 31, mm = monat ? String(monat).padStart(2, '0') : '';
    const zeitraum = `Zeitraum ${monat ? `01.${mm}.${jahr} bis ${bis}.${mm}.${jahr}` : `01.01.${jahr} bis 31.12.${jahr}`}${kontoText ? ` · nur Konten ${kontoText}` : ''}`;
    const name = objekt !== '' ? o.name ?? bez : 'Alle Liegenschaften';
    await ablegen(await einnahmenOderAusgabenPdf({ art, objekt: name, adresse: [o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), zeitraum, mitLiegenschaft: objekt === '',
      buchungen: rows.map((r) => ({ datum: r.datum, konto: r.nummer ? `${r.nummer} ${r.konto}` : 'ohne Konto', firma: r.firma, text: r.text, objekt: r.objekt, einheit: r.einheit, einheit_lfd: r.einheit_lfd, betrag: Number(r.betrag), eigentuemer: r.kontoart === 'Eigentümer', bankumsatz_id: r.bankumsatz_id, sollstellung_id: r.sollstellung_id, aufteilung: r.aufteilung })) }),
      `${art} ${name} ${monat ? mm + '-' : ''}${jahr}.pdf`.replace(/\s+/g, ' '));
  };

  const exportieren = async (art: 'csv' | 'pdf') => {
    const head = ['Bu.-Nr.', 'Datum', 'Liegenschaft', 'Konto', 'Unternehmen', 'Buchungstext', 'Soll', 'Haben'];
    if (art === 'csv') {
      await ablegen(csv([...head, 'Notiz'], rows.map((r) => [r.id, datum(r.datum), r.objekt, `${r.nummer ?? ''} ${r.konto ?? ''}`.trim(), r.firma, r.text, r.betrag < 0 ? -r.betrag : null, r.betrag > 0 ? r.betrag : null, r.notiz])), `Buchungsjournal ${bez}.csv`);
    } else if (objekt !== '') {
      // Eine Liegenschaft: auf dem Briefpapier, nach Konten gegliedert, als Anlage zur Jahresabrechnung
      const o = (await db.select('SELECT name, strasse, plz, ort, verwaltungsart FROM objekte WHERE id = $1', [Number(objekt)]))[0] ?? {};
      const bis = monat ? new Date(jahr, Number(monat), 0).getDate() : 31, mm = monat ? String(monat).padStart(2, '0') : '';
      const zeitraum = `Zeitraum ${monat ? `01.${mm}.${jahr} bis ${bis}.${mm}.${jahr}` : `01.01.${jahr} bis 31.12.${jahr}`}${kontoText ? ` · nur Konten ${kontoText}` : ''}`;
      await ablegen(await einnahmenAusgabenPdf({ objekt: o.name ?? bez, adresse: [o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), zeitraum,
        anlage: monat ? '' : `Anlage zur ${o.verwaltungsart === 'WEG' ? 'Hausgeldabrechnung' : 'Eigentümerabrechnung'} ${jahr}`,
        buchungen: rows.map((r) => ({ datum: r.datum, konto: r.nummer ? `${r.nummer} ${r.konto}` : 'ohne Konto', firma: r.firma, text: r.text, einheit: r.einheit, einheit_lfd: r.einheit_lfd, betrag: Number(r.betrag), eigentuemer: r.kontoart === 'Eigentümer', bankumsatz_id: r.bankumsatz_id, sollstellung_id: r.sollstellung_id, aufteilung: r.aufteilung })) }),
        `Einnahmen und Ausgaben ${o.name ?? ''} ${monat ? mm + '-' : ''}${jahr}.pdf`.replace(/\s+/g, ' '));
    } else {
      await ablegen(await listePdf('Buchungsjournal', bez, head,
        rows.map((r) => [String(r.id), dDatum(r.datum), r.objekt ?? '', `${r.nummer ?? ''} ${r.konto ?? 'ohne Konto'}`, r.firma ?? '', r.text ?? '', r.betrag < 0 ? geld(-r.betrag) : '', r.betrag > 0 ? geld(r.betrag) : '']),
        [['', '', '', '', '', 'Summe', geld(soll), geld(haben)]], [6, 7]), `Buchungsjournal ${bez}.pdf`);
    }
  };

  /** Klick auf ein Bedienelement in der Zeile (Häkchen, Auswahl, Knopf, Link) öffnet nicht die Bearbeitung */
  const zeilenKlick = (e: React.MouseEvent) => !!(e.target as HTMLElement).closest('input, select, button, a, label, textarea') || !!window.getSelection()?.toString();
  /** Eine Buchungszeile; teil = Teil einer auf mehrere Posten verrechneten Zahlung (unter der Summenzeile) */
  const zeile = (r: Row, teil = false): ReactNode[] => { const st = bankStatus(r, saldoTag); const pu = passendU[r.id] ?? []; const wer = r.firma ?? (r.betrag > 0 ? (r.person || r.einheit_person) : null); return [
              <tr key={r.id} className={[mitBank && st === 'ohne' ? 'ks-rot' : '', teil ? 'zahlung-teil' : ''].filter(Boolean).join(' ')} title={teil ? `Buchung ${r.id}: Teil der Zahlung darüber · Klicken zum Bearbeiten` : `Buchung ${r.id} · Klicken zum Bearbeiten`} onClick={(e) => { if (!zeilenKlick(e)) bearbeiten(r); }}>
                <td className="wahl"><input type="checkbox" checked={wahl.has(r.id)} onChange={() => setWahl((w) => { const n = new Set(w); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                {mitBank && <td><i className={'ks-dot ' + ({ bank: 'gruen', ohne: 'rot', bar: 'grau', vorher: 'leer' } as const)[st]} title={STATUS_TEXT[st]} /></td>}
                <td className="ea-konto">{r.nummer ? <span title={`${r.nummer} ${r.konto}`}><b className="ea-nr">{r.nummer}</b><span className="ea-kurz">{r.konto}</span></span> : <span className="tag">ohne Konto</span>}</td>
                <td className="nowrap">{datum(r.datum)}</td>
                <td className="num"><span className={'ea-betrag ' + (r.betrag < 0 ? 'neg' : 'pos')}>{eur(Number(r.betrag))}</span></td>
                <td className="ea-notiz" title={r.notiz ? `Notiz: ${r.notiz}` : ''}>{r.notiz ? <span className="ea-notiz-text"><StickyNote size={12} />{r.notiz}</span> : ''}</td>
                {!fix && <td className="ea-kurz-zelle" title={r.objekt ?? ''}>{r.objekt}</td>}
                <td className="nowrap">{fix && !r.aufteilung && !r.sollstellung_id
                  ? <select className={'ea-einheit' + (r.einheit_id ? ' einzeln' : '')} value={r.einheit_id ?? ''} title="Einheit ändern" onChange={(e) => einheitSetzen(r, e.target.value)}>
                      <option value="">{alleText(r)}</option>{einheiten.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select>
                  : <span className={'ea-einheit fest' + (r.einheit_id ? ' einzeln' : '')}>{r.einheit ?? alleText(r)}</span>}
                  {r.aufteilung ? <span className="tag teil-tag" title={`Teil ${r.teil_nr} von ${r.teile_n} einer Aufteilung über ${eur(Math.abs(Number(r.teile_summe)))}`}>Teil {r.teil_nr}/{r.teile_n}</span> : ''}</td>
                <td className="nowrap">{r.mwst_satz == null ? <span className="muted">–</span> : Number(r.mwst_satz) ? `${String(r.mwst_satz).replace('.', ',')} % MwSt` : 'ohne MwSt'}</td>
                <td className="nowrap">{r.zeitraum_von || r.zeitraum_bis ? `${datum(r.zeitraum_von) || '…'} – ${datum(r.zeitraum_bis) || '…'}` : ''}</td>
                <td className="ea-kurz-zelle" title={wer ?? ''}>{wer ?? ''}</td>
                <td>{r.abr_jahr}</td>
                <td className="ea-kurz-zelle" title={r.rechnungsnr ?? ''}>{r.rechnungsnr ?? ''}</td>
                <td className="ea-text" title={r.text ?? ''}>{r.text}{!mitBank && r.bankumsatz_id ? <span className="muted"> · Bank</span> : ''}</td>
                <td className="nowrap">{datum(r.rechnungsdatum)}</td>
                <td className="nowrap"><button className={'ea-beleg ' + (r.belege ? 'hat' : 'kein')} title={r.belege ? `${r.belege} Beleg(e) ansehen oder anhängen` : 'Beleg anhängen'} onClick={() => setBelegFuer(r)}>
                  {r.belege ? <><Paperclip size={12} />{r.belege === 1 ? '1 Beleg' : `${r.belege} Belege`}</> : 'Kein Beleg'}</button></td>
                {mitBank && <td className="nowrap">{st === 'bank' ? <span className="pill ks-pill-gruen">Bank{r.bankumsatz_datum ? ` · ${datum(r.bankumsatz_datum)}` : ''}</span>
                  : st === 'bar' ? <button className="pill ks-pill-grau" title="Bewusst ohne Bankkonto. Klicken, um es wieder als Bankzahlung zu führen." onClick={() => bankAktion(() => barSetzen(Number(r.id), false), `Buchung ${r.id} wird wieder als Bankzahlung geführt.`)}>bar</button>
                  : st === 'vorher' ? <span className="muted small" title="Liegt vor dem ersten erfassten Kontoumsatz und steckt im Anfangssaldo">vor Kontostart</span>
                  : <span className="pill ks-pill-rot">kein Kontoumsatz</span>}</td>}
                <td className="actions nowrap">
                  <button className="icon-btn" title="Buchung bearbeiten" onClick={() => bearbeiten(r)}><Pencil size={15} /></button>
                  <button className="icon-btn" title="Buchung löschen" onClick={() => loeschen(r)}><Trash2 size={15} /></button></td>
              </tr>,
              mitBank && st === 'ohne' && <tr key={r.id + 'h'} className="ks-rot"><td /><td /><td colSpan={spalten - 2}>
                <div className="ks-hinweis">{pu.length
                  ? <span><b>Diese Buchung gibt es schon auf dem Konto:</b> Kontoumsatz vom {datum(pu[0].datum)}, {eur(Number(pu[0].betrag))}, „{[pu[0].gegenpartei, pu[0].verwendungszweck].filter(Boolean).join(' · ')}“ ist noch offen.{pu.length > 1 ? ` ${pu.length - 1} weitere passen ebenfalls.` : ''} Ohne Verbinden würde die Zahlung beim Zuordnen ein zweites Mal gebucht.</span>
                  : <span>Noch kein passender Kontoumsatz (gleicher Betrag, bis {20} Tage Abstand). Sobald der Kontoauszug eingelesen ist, erscheint hier „Verbinden“. Bar oder ohne Bank bezahlt? Dann so kennzeichnen.</span>}
                  <span className="grow" />
                  {pu.length > 0 && <button className="primary small-btn" onClick={() => bankAktion(() => verbinden(Number(r.id), Number(pu[0].id)), `Buchung ${r.id} mit dem Kontoumsatz vom ${datum(pu[0].datum)} verbunden. Die Zahlung zählt nur einmal.`)}>Verbinden</button>}
                  <button className="small-btn" onClick={() => bankAktion(() => barSetzen(Number(r.id), true), `Buchung ${r.id} als bar / ohne Bank gekennzeichnet. Sie zählt im Stand laut Buchungen weiter mit.`)}>Bar / ohne Bank</button>
                </div></td></tr>,
              mitBank && st === 'bar' && pu.length > 0 && <tr key={r.id + 'b'} className="ks-gelb"><td /><td /><td colSpan={spalten - 2}>
                <div className="ks-hinweis"><span><b>Passender Kontoumsatz gefunden:</b> {datum(pu[0].datum)}, {eur(Number(pu[0].betrag))}, „{[pu[0].gegenpartei, pu[0].verwendungszweck].filter(Boolean).join(' · ')}“. Verbinden, damit die Zahlung nur einmal zählt.</span>
                  <span className="grow" />
                  <button className="primary small-btn" onClick={() => bankAktion(() => verbinden(Number(r.id), Number(pu[0].id)), `Buchung ${r.id} mit dem Kontoumsatz vom ${datum(pu[0].datum)} verbunden. Die Zahlung zählt nur einmal.`)}>Verbinden</button>
                </div></td></tr>,
            ];
  };
  // Beim Suchen sind gebündelte Zahlungen aufgeklappt, damit der gefundene Teil (z. B. ein Betrag von 320 €) sichtbar ist
  const offenZeigen = (g: Row[]) => aufgeklappt.has(String(g[0].id)) !== !!suche.trim();
  /** Eine Überweisung, die auf mehrere offene Posten verrechnet wurde: eine Zeile mit dem kompletten Betrag, aufklappbar */
  const summenZeile = (g: Row[]): ReactNode => {
    const r = g[0], st = bankStatus(r, saldoTag), auf = offenZeigen(g), ids = g.map((x) => x.id);
    const alleGewaehlt = ids.every((id) => wahl.has(id));
    const konten = [...new Set(g.map((x) => x.nummer ? `${x.nummer} ${x.konto}` : ''))];
    const nr = [...new Set(g.map((x) => x.nummer).filter(Boolean))];
    const einh = [...new Set(g.map((x) => x.einheit).filter(Boolean))];
    const summe = summeTeile(g), wer = r.person || r.einheit_person;
    const umschalten = () => setAufgeklappt((s) => { const n = new Set(s); const k = String(r.id); if (n.has(k)) n.delete(k); else n.add(k); return n; });
    return (
      <tr key={'z' + r.id} className="zahlung-summe" title={`Zahlung über ${eur(summe)}, verrechnet auf ${g.length} Posten (Buchungen ${ids.join(', ')}) · Klicken zum Auf-/Zuklappen`} onClick={(e) => { if (!zeilenKlick(e)) umschalten(); }}>
        <td className="wahl"><input type="checkbox" checked={alleGewaehlt} onChange={() => setWahl((w) => { const n = new Set(w); for (const id of ids) { if (alleGewaehlt) n.delete(id); else n.add(id); } return n; })} /></td>
        {mitBank && <td><i className={'ks-dot ' + ({ bank: 'gruen', ohne: 'rot', bar: 'grau', vorher: 'leer' } as const)[st]} title={STATUS_TEXT[st]} /></td>}
        <td className="ea-konto">{konten.length === 1 && nr.length ? <span title={konten[0]}><b className="ea-nr">{r.nummer}</b><span className="ea-kurz">{r.konto}</span></span>
          : <span title={konten.join('\n')}><b className="ea-nr">{nr.join(' + ')}</b><span className="ea-kurz">mehrere Konten</span></span>}</td>
        <td className="nowrap">{datum(r.datum)}</td>
        <td className="num"><span className={'ea-betrag ' + (summe < 0 ? 'neg' : 'pos')}>{eur(summe)}</span></td>
        {(() => { const nz = [...new Set(g.map((x) => x.notiz).filter(Boolean))].join(' · '); return <td className="ea-notiz" title={nz ? `Notiz: ${nz}` : ''}>{nz ? <span className="ea-notiz-text"><StickyNote size={12} />{nz}</span> : ''}</td>; })()}
        {!fix && <td className="ea-kurz-zelle" title={r.objekt ?? ''}>{r.objekt}</td>}
        <td className="nowrap"><span className={'ea-einheit fest' + (einh.length ? ' einzeln' : '')}>{einh.join(', ') || alleText(r)}</span>
          <button className="tag teil-tag zahlung-auf" onClick={umschalten} title={zahlungVerrechnung(g, eur)}>{auf ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{g.length} Posten</button></td>
        <td className="nowrap"><span className="muted">–</span></td>
        <td />
        <td className="ea-kurz-zelle" title={wer ?? ''}>{wer ?? ''}</td>
        <td>{[...new Set(g.map((x) => x.abr_jahr))].join(', ')}</td>
        <td />
        <td className="ea-text" title={`${zahlungText(g)}\n${zahlungVerrechnung(g, eur)}`}>{zahlungText(g)}</td>
        <td />
        <td />
        {mitBank && <td className="nowrap">{st === 'bank' ? <span className="pill ks-pill-gruen">Bank{r.bankumsatz_datum ? ` · ${datum(r.bankumsatz_datum)}` : ''}</span> : ''}</td>}
        <td className="actions nowrap"><button className="icon-btn" title={auf ? 'Verrechnung zuklappen' : 'Verrechnung auf die Posten zeigen'} onClick={umschalten}>{auf ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button></td>
      </tr>);
  };

  return (
    <>
      <div className="page-head"><h1>{fix ? 'Einnahmen & Ausgaben' : 'Buchungsjournal'}</h1><p className="muted">{fix ? `Alle Buchungen und Rechnungen von ${fix.name}` : 'Alle Buchungen aus Bankimport, Rechnungen und manuellen Buchungen'}</p></div>
      <section className="card row">
        {!fix && <select style={{ width: 240 }} value={objekt} onChange={(e) => setObjekt(e.target.value ? Number(e.target.value) : '')}>
          <option value="">Alle Liegenschaften</option>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>}
        <label className="inline">Jahr <JahrWahl value={jahr} onChange={setJahr} /></label>
        <select style={{ width: 140 }} value={monat} onChange={(e) => setMonat(e.target.value)}>
          <option value="">Alle Monate</option>
          {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map((m) => <option key={m} value={m}>{new Date(2000, Number(m) - 1).toLocaleDateString('de-DE', { month: 'long' })}</option>)}
        </select>
        <KontenFilter konten={konten} wahl={kontoWahl} setWahl={setKontoWahl} />
        <span className="grow" />
        <button onClick={() => exportieren('csv')}><FileSpreadsheet size={16} />CSV</button>
        <span className="ol-menue pdf-menue">
          <button onClick={() => setPdfMenue(!pdfMenue)} aria-expanded={pdfMenue} title="PDF der angezeigten Auswahl"><Download size={16} />PDF ▾</button>
          {pdfMenue && <span className="ol-pop" onMouseLeave={() => setPdfMenue(false)}>
            <button onClick={() => { setPdfMenue(false); exportieren('pdf'); }}>Einnahmen und Ausgaben</button>
            <button onClick={() => { setPdfMenue(false); exportRichtung('Einnahmen'); }}>Nur Einnahmen</button>
            <button onClick={() => { setPdfMenue(false); exportRichtung('Ausgaben'); }}>Nur Ausgaben</button>
          </span>}
        </span>
        <button onClick={() => setDatev(true)} title="Buchungsstapel für den Steuerberater mit Belegen"><Download size={16} />DATEV</button>
        <button onClick={() => { setFehler(''); setModus('rechnung'); setEdit({ datum: heute(), richtung: 'Ausgabe', objekt_id: objekt || '' }); }}><Receipt size={16} />Rechnung erfassen</button>
        <button className="primary" onClick={() => setBuchen(true)}><Plus size={16} />Buchen</button>
      </section>
      {mitBank && <KontostandLeiste objekt={Number(objekt)} jahr={jahr} monat={monat} version={bankVersion} filter={statusFilter}
        onFilter={(f) => { setStatusFilter(f); setAnsicht('buchungen'); }} onUmsaetze={() => { setStatusFilter(''); setAnsicht('umsaetze'); }} />}
      {info && <p className="info">{info}</p>}
      <AuszugImport objektId={objekt === '' ? null : Number(objekt)} kompakt onDone={() => { setBankVersion((v) => v + 1); nachBank(); }} />
      <OffeneUmsaetze objektId={objekt === '' ? null : Number(objekt)} version={bankVersion} onChange={nachBank} />
      <div className="ea-suchleiste">
        <span className="ea-suche"><Search size={17} />
          <input type="text" placeholder="Suchen: Betrag, Eigentümer, Mieter, Datum, Einheit, Text …" value={suche} onChange={(e) => setSuche(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setSuche(''); }} aria-label="Buchungen durchsuchen" />
          {suche && <button className="icon-btn" title="Suche leeren" onClick={() => setSuche('')}><X size={15} /></button>}</span>
        {suche.trim() && <span className="muted small">{rows.length} von {alleRows.length} Buchungen{alleRechnungen.length ? `, ${offeneRechnungen.length} von ${alleRechnungen.length} offenen Rechnungen` : ''}</span>}
        <span className="grow" />
        {aktualisiert && <span className="muted small">aktualisiert {aktualisiert}</span>}
        <button onClick={aktualisieren} title="Buchungen, Kontoauszug und offene Posten neu laden (z. B. nach Zahlungsanpassungen)"><RefreshCw size={16} />Aktualisieren</button>
      </div>
      <div className="seg">
        <button className={ansicht === 'buchungen' ? 'on' : ''} onClick={() => setAnsicht('buchungen')}>Buchungen ({rows.length})</button>
        {mitBank && <button className={ansicht === 'umsaetze' ? 'on' : ''} onClick={() => setAnsicht('umsaetze')}>Kontoumsätze</button>}
        <button className={ansicht === 'rechnungen' ? 'on' : ''} onClick={() => setAnsicht('rechnungen')}>Offene Rechnungen ({offeneRechnungen.length})</button>
        <button className={ansicht === 'wiederkehrend' ? 'on' : ''} onClick={() => setAnsicht('wiederkehrend')}>Wiederkehrend</button>
      </div>
      {ansicht === 'umsaetze' && mitBank ? <KontoumsaetzeAnsicht objekt={Number(objekt)} jahr={jahr} monat={monat} version={bankVersion}
          suche={(r) => !suche.trim() || trifft({ ...r, text: `${r.gegenpartei ?? ''} ${r.verwendungszweck ?? ''}`, konto: r.konto }, suche)}
          onChange={(t) => { if (t) setInfo(t); load(); setBankVersion((v) => v + 1); }} />
      : ansicht === 'wiederkehrend' ? <Wiederkehrend objektId={fix?.id ?? (objekt === '' ? undefined : Number(objekt))} onChange={load} /> : ansicht === 'rechnungen' ? (
        <section className="card">
          <div className="card-head"><h2 className="title-ico"><Receipt size={22} />Offene Rechnungen</h2><span className="muted">noch nicht bezahlt: <b className="neg">{eur(offeneRechnungen.reduce((a, r) => a + Number(r.betrag), 0))}</b></span></div>
          {offeneRechnungen.length === 0 ? <p className="muted">Keine offenen Rechnungen.</p> : (
            <div className="tablewrap"><table className="list gross">
              <thead><tr><th>Datum</th><th>Fällig</th><th>Unternehmen</th><th>Rechnungs-Nr.</th><th>Konto</th><th>Einheit</th><th className="num">Betrag</th><th /></tr></thead>
              <tbody>{offeneRechnungen.map((r) => (
                <tr key={r.id}>
                  <td>{datum(r.datum)}</td><td className={r.faellig && r.faellig < heute() ? 'neg' : ''}>{datum(r.faellig) || '–'}</td>
                  <td>{r.firma ?? '–'}</td><td>{r.rechnungsnr ?? '–'}</td><td>{r.nummer} {r.konto}</td>
                  <td>{!fix && <span className="muted small">{r.objekt} · </span>}{r.einheit ?? 'alle'}</td>
                  <td className="num neg">{eur(Number(r.betrag))}</td>
                  <td className="actions nowrap"><button className="link" onClick={() => rechnungBezahlt(r)}>Als bezahlt buchen</button>
                    <button className="icon-btn" title="Rechnung bearbeiten" onClick={() => { setFehler(''); setREdit({ ...r, alt_datum: r.datum, betrag: String(r.betrag).replace('.', ','), anteil_lohn: r.anteil_lohn == null ? '' : String(r.anteil_lohn).replace('.', ',') }); }}><Pencil size={15} /></button>
                    <button className="icon-btn" title="Rechnung löschen" onClick={() => rechnungLoeschen(r)}><Trash2 size={15} /></button></td>
                </tr>))}</tbody>
            </table></div>)}
          <p className="muted small">Bezahlt per Bank? Dann ordnest du den Bankumsatz unter „Bank &amp; Zuordnung“ der Rechnung zu, dann wird sie automatisch gebucht.</p>
        </section>
      ) : (
      <section className="card">
        <div className="card-head"><h2 className="title-ico"><BookOpen size={22} />Buchungen ({rows.length})</h2>
          {mitBank && statusFilter && <span className="ks-filterinfo">Nur: {STATUS_TEXT[statusFilter]} · <button className="link" onClick={() => setStatusFilter('')}>alle zeigen</button></span>}</div>
        {wahl.size > 0 && (
          <div className="auswahl-leiste">
            <b>{wahl.size} ausgewählt</b>
            <button className="danger" onClick={auswahlLoeschen}><Trash2 size={14} /> Buchungen löschen</button>
            <button className="link" onClick={() => setWahl(new Set())}>Auswahl aufheben</button>
          </div>)}
        {rows.length === 0 ? <p className="muted">{suche.trim() ? `Keine Buchung passt zu „${suche.trim()}“.` : 'Keine Buchungen im Zeitraum.'}</p> : (<>
          <div className="tablewrap ea-wrap"><table className="list ea-tabelle">
            <thead><tr><th className="wahl"><input type="checkbox" title="Alle auswählen" checked={rows.length > 0 && rows.every((r) => wahl.has(r.id))}
              onChange={(e) => setWahl(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>{mitBank && <th className="ks-dot-sp" title="Bankstatus" />}
              <th>Konto</th><th>Datum</th><th className="num">Betrag</th><th>Notiz</th>{!fix && <th>Liegenschaft</th>}<th>Einheiten</th><th>MwSt</th><th>Leistungszeitraum</th><th>Lieferant / Zahler</th>
              <th title="Abrechnungsjahr">Abr.-Jahr</th><th>Rechnungs-Nr.</th><th>Buchungstext</th><th>Re.-Datum</th><th>Beleg</th>{mitBank && <th>Bank</th>}<th /></tr></thead>
            <tbody>{seite.flatMap((g) => g.length === 1 ? zeile(g[0]) : [summenZeile(g), ...(offenZeigen(g) ? g.flatMap((r) => zeile(r, true)) : [])])}
            </tbody>
          </table></div>
          <div className="ea-fuss">
            <label className="inline">Einträge pro Seite <select value={proSeite} onChange={(e) => { setProSeite(Number(e.target.value)); setSeiteNr(0); }}>
              {[25, 50, 100, 250, 0].map((n) => <option key={n} value={n}>{n || 'Alle'}</option>)}</select></label>
            <span className="muted small">{zahlungen.length > seite.length ? `${seiteAb + 1}–${seiteAb + seite.length} von ${zahlungen.length}` : `${zahlungen.length} ${zahlungen.length === rows.length ? 'Buchungen' : `Einträge (${rows.length} Buchungen)`}`}</span>
            {seiten > 1 && <span className="ea-blaettern">
              <button className="icon-btn" title="Vorherige Seite" disabled={seiteJetzt === 0} onClick={() => setSeiteNr(seiteJetzt - 1)}><ChevronLeft size={16} /></button>
              <span className="small">Seite {seiteJetzt + 1} von {seiten}</span>
              <button className="icon-btn" title="Nächste Seite" disabled={seiteJetzt >= seiten - 1} onClick={() => setSeiteNr(seiteJetzt + 1)}><ChevronRight size={16} /></button></span>}
            <span className="grow" />
            <span className="ea-summe">Ausgaben <b className="neg">{eur(-soll)}</b></span>
            <span className="ea-summe">Einnahmen <b className="pos">{eur(haben)}</b></span>
            <span className="ea-summe">Saldo <b className={haben - soll < 0 ? 'neg' : 'pos'}>{eur(haben - soll)}</b></span>
          </div></>)}
        <p className="muted small">Mit dem Stift änderst du eine Buchung, mit dem Papierkorb löschst du sie. Über „Kein Beleg“ hängst du einen Beleg an, über das Feld „Einheiten“ ordnest du die Buchung einer Einheit zu. Eine Buchung für eine Einheit trägt in der Abrechnung nur diese Einheit; „Alle“ wird nach dem angezeigten Schlüssel verteilt (z. B. „Alle · MEA“). Neue Einnahmen und Ausgaben buchst du über „Buchen“, Rechnungen mit Beleg über „Rechnung erfassen“.
          Mit den Häkchen wählst du mehrere Buchungen zum Löschen aus. Gelöschte Bankbuchungen stehen danach wieder oben unter „Aus dem Kontoauszug“ zum Buchen bereit.</p>
      </section>)}
      {edit && (
        <div className="modal-bg" onClick={() => setEdit(null)}>
          <div className={'modal' + (modus === 'rechnung' && !edit.id ? ' breit' : '')} onClick={(e) => e.stopPropagation()}>
            {(modus !== 'rechnung' || edit.id) && <div className="card-head"><h3>{edit.id ? 'Buchung bearbeiten' : 'Rechnung / Gutschrift erfassen'}</h3></div>}
            {modus === 'rechnung' && !edit.id
              ? <RechnungErfassen objektFest={fix?.id} onSaved={(t) => { setInfo(t); setEdit(null); load(); }} />
              : <>
                <BuchungForm edit={edit} setEdit={setEdit} objekte={objekte} konten={konten} fest={!!fix} />
                {edit.id && edit.aufteilung && <p className="muted small">Teil {edit.teil_nr} von {edit.teile_n} einer Aufteilung über {eur(Math.abs(Number(edit.teile_summe)))}. Konto und Text änderst du hier. Zum neu Aufteilen löschst du die Aufteilung und buchst den Betrag neu.</p>}
                {edit.id && (edit.bankumsatz_id || edit.sollstellung_id || edit.rechnung_id) && <p className="warn small">
                  Diese Buchung gehört {edit.bankumsatz_id ? 'zu einem Bankumsatz' : edit.sollstellung_id ? 'zu einem offenen Posten' : 'zu einer Rechnung'}. Konto, Text und Einheit kannst du frei ändern. Bei einem anderen Betrag fragt das Programm nach.</p>}
                {edit.id && <BuchungBelege buchung={edit} onChange={load} />}
                {fehler && <p className="error">{fehler}</p>}
                <div className="row end">
                  {edit.id && <button className="danger" onClick={() => loeschen()}>Löschen</button>}
                  <span className="grow" />
                  <button onClick={() => setEdit(null)}>Abbrechen</button>
                  <button className="primary" onClick={speichernBuchung}>Buchung speichern</button>
                </div></>}
          </div>
        </div>)}
      {buchen && <BuchenDialog vorlage={{ objektId: fix?.id ?? (objekt === '' ? undefined : Number(objekt)) }} onClose={() => setBuchen(false)}
        onSaved={(t) => { setBuchen(false); setInfo(t); load(); }} />}
      {datev && <DatevDialog objekte={objekte} objekt={fix?.id ?? (objekt === '' ? undefined : Number(objekt))} fest={!!fix} jahr={jahr} monat={monat} onClose={() => setDatev(false)} />}
      {belegFuer && (
        <div className="modal-bg" onClick={() => setBelegFuer(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="card-head"><h3>Buchung {belegFuer.id} · {datum(belegFuer.datum)}</h3><b className={belegFuer.betrag < 0 ? 'neg' : 'pos'}>{eur(belegFuer.betrag)}</b></div>
            <p className="muted small" style={{ margin: 0 }}>{[belegFuer.objekt, belegFuer.firma, belegFuer.text].filter(Boolean).join(' · ')}</p>
            <BuchungBelege buchung={belegFuer} onChange={load} />
            <div className="row end"><button onClick={() => setBelegFuer(null)}>Fertig</button></div>
          </div>
        </div>)}
      {rEdit && (
        <div className="modal-bg" onClick={() => setREdit(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Rechnung bearbeiten</h3>
            <div className="form">
              <label><span>Rechnungsdatum *</span><DatumFeld value={rEdit.datum ?? ''} onChange={(e) => setREdit({ ...rEdit, datum: e.target.value })} /></label>
              <label><span>Fällig am</span><DatumFeld value={rEdit.faellig ?? ''} onChange={(e) => setREdit({ ...rEdit, faellig: e.target.value })} /></label>
              <label><span>Unternehmen</span><input value={rEdit.firma ?? ''} onChange={(e) => setREdit({ ...rEdit, firma: e.target.value })} /></label>
              <label><span>Rechnungs-Nr.</span><input value={rEdit.rechnungsnr ?? ''} onChange={(e) => setREdit({ ...rEdit, rechnungsnr: e.target.value })} /></label>
              <label><span>Buchungskonto *</span><select value={rEdit.buchungskonto_id ?? ''} onChange={(e) => setREdit({ ...rEdit, buchungskonto_id: e.target.value })}>
                {konten.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
              <label><span>Betrag *</span><BetragFeld value={rEdit.betrag ?? ''} onChange={(e) => setREdit({ ...rEdit, betrag: e.target.value })} /></label>
              {(() => { const k = konten.find((x) => Number(x.value) === Number(rEdit.buchungskonto_id)); return k && (k.hdl || k.hwl) ? (
                <label><span>davon § 35a-Anteil (Arbeitskosten)</span><BetragFeld placeholder="leer = ganzer Betrag" value={rEdit.anteil_lohn ?? ''} onChange={(e) => setREdit({ ...rEdit, anteil_lohn: e.target.value })} /></label>) : null; })()}
            </div>
            {fehler && <p className="error">{fehler}</p>}
            <div className="row end"><button className="danger" onClick={() => { const r = rEdit; setREdit(null); rechnungLoeschen(r); }}>Löschen</button><span className="grow" />
              <button onClick={() => setREdit(null)}>Abbrechen</button><button className="primary" onClick={rechnungSpeichern}>Speichern</button></div>
          </div>
        </div>)}
    </>
  );
}

/** Mehrere Buchungskonten als Filter wählen */
function KontenFilter({ konten, wahl, setWahl }: { konten: Row[]; wahl: number[]; setWahl: (w: number[]) => void }) {
  const [offen, setOffen] = useState(false);
  const [suche, setSuche] = useState('');
  const liste = konten.filter((k) => !suche || String(k.label).toLowerCase().includes(suche.toLowerCase()));
  const text = !wahl.length ? 'Alle Konten' : wahl.length === 1 ? konten.find((k) => k.value === wahl[0])?.label : `${wahl.length} Konten gewählt`;
  return (
    <div className="kfilter">
      <button className="kfilter-btn" onClick={() => setOffen(!offen)}>{text}<span className="muted">▾</span></button>
      {offen && <>
        <div className="kfilter-bg" onClick={() => setOffen(false)} />
        <div className="kfilter-pop">
          <input autoFocus placeholder="Konto suchen …" value={suche} onChange={(e) => setSuche(e.target.value)} />
          <div className="kfilter-liste">{liste.map((k) => (
            <label key={k.value} className="check"><input type="checkbox" checked={wahl.includes(k.value)} onChange={() => setWahl(wahl.includes(k.value) ? wahl.filter((x) => x !== k.value) : [...wahl, k.value])} />{k.label}</label>))}</div>
          <div className="row"><button className="link" onClick={() => setWahl([])}>Alle Konten</button><span className="grow" /><button onClick={() => setOffen(false)}>Fertig</button></div>
        </div></>}
    </div>
  );
}

function BuchungForm({ edit, setEdit, objekte, konten, fest }: { edit: Row; setEdit: (r: Row) => void; objekte: Row[]; konten: Row[]; fest?: boolean }) {
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [firmen, setFirmen] = useState<Row[]>([]);
  useEffect(() => { db.select('SELECT id, name FROM firmen ORDER BY name').then(setFirmen); }, []);
  useEffect(() => { if (edit.objekt_id) db.select(`SELECT e.id, ${einheitLabel('e')} AS nummer FROM einheiten e WHERE e.objekt_id = $1 ORDER BY e.lfd_nr, e.nummer`, [Number(edit.objekt_id)]).then(setEinheiten); }, [edit.objekt_id]);
  const set = (k: string, v: any) => setEdit({ ...edit, [k]: v });
  const anteile: Record<string, string> = edit.anteile ?? {};
  const gesamt = Math.abs(zahl(String(edit.betrag ?? '')));
  const gewaehlt = Object.keys(anteile).filter((k) => anteile[k] !== '');
  const verteilen = (ids: string[]) => {
    if (!ids.length) return {};
    const teil = Math.floor((gesamt / ids.length) * 100) / 100, rest = Math.round((gesamt - teil * ids.length) * 100) / 100;
    return Object.fromEntries(ids.map((id, i) => [id, gesamt ? String(i === 0 ? Math.round((teil + rest) * 100) / 100 : teil).replace('.', ',') : '']));
  };
  const umschalten = (id: string) => set('anteile', verteilen(gewaehlt.includes(id) ? gewaehlt.filter((x) => x !== id) : [...gewaehlt, id]));
  const summe = Math.round(gewaehlt.reduce((a, k) => a + zahl(anteile[k]), 0) * 100) / 100;
  return (
    <div className="form">
      <label><span>Datum *</span><DatumFeld value={edit.datum ?? ''} onChange={(e) => set('datum', e.target.value)} /></label>
      <label><span>Art *</span><select value={edit.richtung} onChange={(e) => set('richtung', e.target.value)}><option>Ausgabe</option><option>Einnahme</option></select></label>
      {!fest && <label><span>Liegenschaft *</span><select value={edit.objekt_id ?? ''} onChange={(e) => setEdit({ ...edit, objekt_id: e.target.value, einheit_id: '', anteile: {} })}>
        <option value="">– bitte wählen –</option>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
      <label><span>Einheit</span><select value={edit.einheit_id ?? ''} onChange={(e) => setEdit({ ...edit, einheit_id: e.target.value, anteile: {} })}>
        <option value="">{edit.richtung === 'Einnahme' ? 'Gesamtes Objekt' : 'Alle Einheiten (Umlage nach Schlüssel)'}</option>
        {!edit.id && einheiten.length > 1 && <option value="eigen">Benutzerdefiniert (mehrere Einheiten) …</option>}
        {einheiten.map((x) => <option key={x.id} value={x.id}>{x.nummer}</option>)}</select></label>
      <label className="wide"><span>Konto *</span><select value={edit.buchungskonto_id ?? ''} onChange={(e) => set('buchungskonto_id', e.target.value)}>
        <option value="">– bitte wählen –</option>{konten.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
      <label><span>Betrag *</span><BetragFeld value={edit.betrag ?? ''} onChange={(e) => setEdit({ ...edit, betrag: e.target.value, ...(edit.einheit_id === 'eigen' && gewaehlt.length ? { anteile: {} } : {}) })} /></label>
      {(() => { const k = konten.find((x) => Number(x.value) === Number(edit.buchungskonto_id)); return k && (k.hdl || k.hwl) && edit.richtung !== 'Einnahme' ? (
        <label className="wide hint-35a"><span>davon § 35a-Anteil (Arbeitskosten) € · {k.hdl ? 'haushaltsnahe Dienstleistung' : 'Handwerkerleistung'}</span>
          <BetragFeld placeholder="leer = ganzer Betrag" value={edit.anteil_35a ?? ''} onChange={(e) => set('anteil_35a', e.target.value)} />
          <small className="muted">Dieser Betrag erscheint in der Abrechnung als § 35a-Anteil. Ohne Eintrag zählt der ganze Betrag.</small></label>) : null; })()}
      <label><span>Unternehmen</span><input list="buchung-firmen" value={edit.firma ?? ''} placeholder="z. B. Stadtwerke, Handwerker" onChange={(e) => set('firma', e.target.value)} /></label>
      <datalist id="buchung-firmen">{firmen.map((f) => <option key={f.id} value={f.name} />)}</datalist>
      <label className="wide"><span>Buchungstext</span><input value={edit.text ?? ''} onChange={(e) => set('text', e.target.value)} /></label>
      <label className="wide bf-notiz"><span>Notiz</span><textarea rows={2} value={edit.notiz ?? ''} placeholder="Interne Notiz zur Buchung (freiwillig)" onChange={(e) => set('notiz', e.target.value)} /></label>
      {edit.einheit_id === 'eigen' && (
        <div className="wide rerf-einheiten">
          {einheiten.map((x) => {
            const an = gewaehlt.includes(String(x.id));
            return (
              <div key={x.id} className="row">
                <label className="check grow"><input type="checkbox" checked={an} onChange={() => umschalten(String(x.id))} />{x.nummer}</label>
                {an && <BetragFeld zelle className="cell" value={anteile[x.id]} onChange={(e) => set('anteile', { ...anteile, [x.id]: e.target.value })} />}
              </div>);
          })}
          <p className={'small ' + (gewaehlt.length && Math.abs(summe - gesamt) > 0.005 ? 'warn' : 'muted')}>Summe {eur(summe)} von {eur(gesamt)}. Beim Anhaken wird gleichmäßig aufgeteilt, danach kannst du die Beträge ändern.</p>
        </div>)}
    </div>
  );
}

/* =================== Buchungsregeln =================== */

export function RegelnPage() {
  return (
    <>
      <div className="page-head"><h1>Buchungsregeln</h1>
        <p className="muted">Automatische Zuordnung: Steht der Text im Empfänger oder Verwendungszweck, wird der Bankumsatz auf das Konto gebucht. Mieter, Eigentümer und Rechnungen werden vorher erkannt.</p></div>
      <EntityTable
        title="Regeln"
        icon={<Sparkles size={22} />}
        newLabel="Regel hinzufügen"
        table="buchungsregeln"
        fields={[
          { key: 'prioritaet', label: 'Priorität', type: 'number', format: (v) => num(v, 0), required: true },
          { key: 'muster', label: 'Wenn Text enthält …', required: true, format: (v) => <b>{v}</b> },
          { key: 'richtung', label: 'Richtung', type: 'select', options: ['Ausgang', 'Eingang', 'Beide'], required: true },
          { key: 'buchungskonto_id', label: 'Buchen auf Konto', type: 'select', optionsSql: kontoOptions, required: true, wide: true },
          { key: 'objekt_id', label: 'Nur für Liegenschaft', type: 'select', optionsSql: 'SELECT id AS value, name AS label FROM objekte ORDER BY name', format: (v, r) => v ? r.objekt_id_label : <span className="muted">alle</span> },
          { key: 'aktiv', label: 'Aktiv', type: 'checkbox', format: (v) => <span className={'pill ' + (v ? 'aktiv' : '')}>{v ? 'Aktiv' : 'Aus'}</span> },
          { key: 'notiz', label: 'Notiz', type: 'textarea', hideInTable: true },
        ]}
        listSql={`SELECT r.*, k.nummer || ' ' || k.name AS buchungskonto_id_label, o.name AS objekt_id_label FROM buchungsregeln r
          JOIN buchungskonten k ON k.id = r.buchungskonto_id LEFT JOIN objekte o ON o.id = r.objekt_id ORDER BY r.prioritaet, r.id`}
        fixed={{ aktiv: 1 }}
        emptyText="Noch keine Regeln. Beispiel: „Allianz“ → 1250 Gebäudeversicherung."
      />
    </>
  );
}

/* =================== Jahresübersicht mit Statistik und Prognose =================== */

const MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

function Jahresuebersicht({ objektId, weg }: { objektId: number; weg: boolean }) {
  const [jahr, setJahr] = useState(new Date().getFullYear());
  const [d, setD] = useState<{ ist: { e: number; a: number }[]; vj: { e: number; a: number }[]; sollRest: number[]; top: Row[] } | null>(null);
  useEffect(() => {
    (async () => {
      const monate = async (j: number) => {
        const r = await db.select(`SELECT CAST(substr(b.datum, 6, 2) AS INTEGER) AS m, SUM(CASE WHEN b.betrag > 0 THEN b.betrag ELSE 0 END) AS e, SUM(CASE WHEN b.betrag < 0 THEN -b.betrag ELSE 0 END) AS a,
          SUM(CASE WHEN k.nummer = '1010' THEN b.betrag ELSE 0 END) AS hg
          FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE b.objekt_id = $1 AND substr(b.datum, 1, 4) = $2 AND COALESCE(k.art, '') <> 'Eigentümer' AND COALESCE(k.euer, 1) = 1
          ${weg ? `AND COALESCE(k.nummer, '') NOT IN ('1260', '1261', '1262')` : ''} GROUP BY m`, [objektId, String(j)]);
        // WEG: Rücklagenanteil des Hausgelds ist keine Einnahme der Bewirtschaftung. Wie in der GuV wird der Jahresanteil
        // laut Hausgeld-Soll aus den Hausgeldeingängen (Konto 1010) herausgerechnet, in der Reihenfolge der Eingänge.
        let rest = weg ? (await ruecklageMonate(objektId, j)).reduce((a, b) => a + b, 0) : 0;
        return Array.from({ length: 12 }, (_, i) => {
          const x = r.find((y) => Number(y.m) === i + 1), e = Number(x?.e) || 0;
          const ab = Math.min(rest, Math.max(0, Number(x?.hg) || 0), e); rest -= ab;
          return { e: e - ab, a: Number(x?.a) || 0 };
        });
      };
      const soll = await db.select(`SELECT CAST(substr(s.monat, 6, 2) AS INTEGER) AS m, SUM(s.betrag) AS b FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id
        WHERE e.objekt_id = $1 AND substr(s.monat, 1, 4) = $2 GROUP BY m`, [objektId, String(jahr)]);
      const rlSoll = weg ? await ruecklageMonate(objektId, jahr) : Array(12).fill(0);
      const top = await db.select(`SELECT k.nummer, k.name, -SUM(b.betrag) AS summe FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id
        WHERE b.objekt_id = $1 AND substr(b.datum, 1, 4) = $2 AND b.betrag < 0 AND k.art <> 'Eigentümer' AND COALESCE(k.euer, 1) = 1 ${weg ? `AND k.nummer NOT IN ('1260', '1261', '1262')` : ''} GROUP BY k.id ORDER BY summe DESC LIMIT 5`, [objektId, String(jahr)]);
      setD({ ist: await monate(jahr), vj: await monate(jahr - 1), sollRest: Array.from({ length: 12 }, (_, i) => Math.max(0, (Number(soll.find((y) => Number(y.m) === i + 1)?.b) || 0) - rlSoll[i])), top });
    })();
  }, [objektId, jahr, weg]);
  if (!d) return null;

  const jetzt = new Date();
  // Abgeschlossene Monate: im laufenden Jahr bis zum aktuellen Monat, frühere Jahre ganz, spätere gar nicht
  const bisMonat = jahr < jetzt.getFullYear() ? 12 : jahr > jetzt.getFullYear() ? 0 : jetzt.getMonth() + 1;
  const sum = (x: { e: number; a: number }[], k: 'e' | 'a', n = 12) => x.slice(0, n).reduce((s, v) => s + v[k], 0);
  const istE = sum(d.ist, 'e'), istA = sum(d.ist, 'a'), vjE = sum(d.vj, 'e'), vjA = sum(d.vj, 'a');
  const vergangen = Math.max(1, bisMonat);
  const schnittA = sum(d.ist, 'a', bisMonat) / vergangen, schnittE = sum(d.ist, 'e', bisMonat) / vergangen;
  // Prognose der Restmonate: Einnahmen aus den Sollstellungen (sonst Durchschnitt), Ausgaben aus dem bisherigen Durchschnitt
  const prog = d.ist.map((_v, i) => i < bisMonat ? null : { e: d.sollRest[i] || schnittE, a: schnittA });
  const progE = istE + prog.reduce((s, v) => s + (v?.e ?? 0), 0), progA = istA + prog.reduce((s, v) => s + (v?.a ?? 0), 0);
  const delta = (a: number, b: number) => b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)} % zum Vorjahr` : 'kein Vorjahr';

  const max = Math.max(1, ...d.ist.map((v, i) => Math.max(v.e, v.a, prog[i]?.e ?? 0, prog[i]?.a ?? 0)));
  const W = 920, H = 230, pad = 34, gw = (W - pad) / 12, bw = gw * 0.32;
  const y = (v: number) => H - 22 - (v / max) * (H - 40);
  const stufen = [0, 0.5, 1].map((f) => f * max);
  return (
    <section className="card">
      <div className="card-head"><h2 className="title-ico"><BarChart3 size={22} />Jahresübersicht {jahr}</h2>
        <div className="row"><button className="icon-btn" onClick={() => setJahr(jahr - 1)}>‹</button><b>{jahr}</b><button className="icon-btn" onClick={() => setJahr(jahr + 1)}>›</button></div></div>
      <div className="kpis">
        <div className="kpi"><span>Einnahmen {jahr}</span><b>{eur(istE)}</b><small>{delta(istE, vjE)}</small></div>
        <div className="kpi"><span>Ausgaben {jahr}</span><b className="neg">{eur(istA)}</b><small>{delta(istA, vjA)}</small></div>
        <div className="kpi"><span>Ergebnis {jahr}</span><b className={istE - istA < 0 ? 'neg' : ''}>{eur(istE - istA)}</b><small>Vorjahr {eur(vjE - vjA)}</small></div>
        {bisMonat < 12 && <div className="kpi prognose"><span>Prognose Jahresende</span><b className={progE - progA < 0 ? 'neg' : ''}>{eur(progE - progA)}</b><small>Einnahmen {eur(progE)} · Ausgaben {eur(progA)}</small></div>}
      </div>
      <svg className="jahr-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Einnahmen und Ausgaben je Monat ${jahr}`}>
        {stufen.map((v) => <g key={v}><line x1={pad} x2={W} y1={y(v)} y2={y(v)} className="gitter" /><text x={pad - 6} y={y(v) + 4} textAnchor="end" className="achse">{v >= 1000 ? `${Math.round(v / 1000)}k` : Math.round(v)}</text></g>)}
        {d.ist.map((v, i) => {
          const x = pad + i * gw + gw * 0.16, p = prog[i];
          const e = p ? p.e : v.e, a = p ? p.a : v.a;
          return (
            <g key={i}>
              <rect x={x} y={y(e)} width={bw} height={Math.max(0, H - 22 - y(e))} rx={3} className={'bar-e' + (p ? ' prog' : '')}><title>{`${MON[i]} ${jahr}: Einnahmen ${eur(e)}${p ? ' (Prognose)' : ''}`}</title></rect>
              <rect x={x + bw + 2} y={y(a)} width={bw} height={Math.max(0, H - 22 - y(a))} rx={3} className={'bar-a' + (p ? ' prog' : '')}><title>{`${MON[i]} ${jahr}: Ausgaben ${eur(a)}${p ? ' (Prognose)' : ''}`}</title></rect>
              <text x={x + bw} y={H - 6} textAnchor="middle" className="achse">{MON[i]}</text>
            </g>);
        })}
      </svg>
      <div className="row small muted" style={{ gap: 16 }}>
        <span><i className="leg bar-e" />Einnahmen</span><span><i className="leg bar-a" />Ausgaben</span>{bisMonat < 12 && <span><i className="leg prog-leg" />Prognose (Einnahmen aus Sollstellungen, Ausgaben aus dem bisherigen Monatsschnitt)</span>}
      </div>
      {d.top.length > 0 && <>
        <h3 style={{ margin: '18px 0 6px' }}>Größte Kostenarten {jahr}</h3>
        <table className="list"><tbody>{d.top.map((t) => (
          <tr key={t.nummer}><td style={{ width: 70 }}>{t.nummer}</td><td>{t.name}</td>
            <td style={{ width: '35%' }}><div className="bar"><div className="neg-bar" style={{ width: `${Math.round((t.summe / d.top[0].summe) * 100)}%` }} /></div></td>
            <td className="num neg">{eur(t.summe)}</td><td className="num muted small" style={{ width: 70 }}>{istA ? Math.round((t.summe / istA) * 100) : 0} %</td></tr>))}</tbody></table>
      </>}
    </section>
  );
}

/* =================== Kontenübersicht / GuV =================== */

export function AuswertungPage() {
  const fix = useObjektKontext();
  const objekte = useObjekte();
  const [objekt, setObjekt] = useState<number | ''>(fix?.id ?? '');
  const [von, setVon] = useState(`${new Date().getFullYear()}-01-01`);
  const [bis, setBis] = useState(heute());
  const [rows, setRows] = useState<Row[]>([]);
  const [banken, setBanken] = useState<Row[]>([]);
  useEffect(() => { if (objekte.length && objekt === '') setObjekt(objekte[0].id); }, [objekte]);
  useEffect(() => {
    if (objekt === '') return;
    db.select(`SELECT k.nummer, k.name, k.gruppe, k.art, k.euer, SUM(b.betrag) AS summe FROM buchungen b LEFT JOIN buchungskonten k ON k.id = b.buchungskonto_id
      WHERE b.objekt_id = $1 AND b.datum BETWEEN $2 AND $3 GROUP BY b.buchungskonto_id ORDER BY k.nummer`, [objekt, von, bis]).then(setRows);
    db.select(`SELECT b.*, b.anfangssaldo + COALESCE((SELECT SUM(u.betrag) FROM bankumsaetze u WHERE u.bankkonto_id = b.id
      AND u.datum <= $2 AND (b.saldo_datum IS NULL OR u.datum > b.saldo_datum)), 0) AS saldo FROM bankkonten b WHERE b.objekt_id = $1`, [objekt, bis]).then(setBanken);
  }, [objekt, von, bis]);
  const weg = objekte.find((o) => o.id === objekt)?.verwaltungsart === 'WEG';
  const [rl, setRl] = useState<Awaited<ReturnType<typeof ruecklageZeitraum>> | null>(null);
  useEffect(() => {
    if (objekt === '' || !weg) { setRl(null); return; }
    ruecklageZeitraum(Number(objekt), von, bis).then(setRl).catch(() => setRl(null));
  }, [objekt, von, bis, weg]);
  // WEG: Hausgeld und Rücklagenzahlungen getrennt. Der Rücklagenanteil (laut Hausgeld-Soll) kommt aus Konto 1010 heraus
  // und erscheint mit Entnahmen und Zinsen nur im Ausweis der Erhaltungsrücklage.
  const hgSumme = Number(rows.find((r) => r.nummer === '1010')?.summe) || 0;
  const rlZahlung = weg && rl ? Math.min(Math.max(0, hgSumme), rl.zufuehrungIst) : 0;
  const eigRows = rows.filter((r) => r.art === 'Eigentümer' && Math.abs(r.summe) > 0.004);
  const sEig = eigRows.reduce((a, r) => a + Number(r.summe), 0);
  // Konten ohne EÜR-Häkchen (z. B. Kaution, Geldtransit) zählen nicht als Ertrag oder Aufwand
  const guvRows = (!weg ? rows.filter((r) => r.art !== 'Eigentümer') : rows.filter((r) => !RL_KONTEN.includes(r.nummer))).filter((r) => r.nummer == null || Number(r.euer ?? 1) === 1).map((r) => r.nummer === '1010'
    ? { ...r, name: 'Hausgeld ohne Rücklagenanteil', summe: r.summe - rlZahlung } : r).filter((r) => Math.abs(r.summe) > 0.004);
  const ertraege = guvRows.filter((r) => r.summe > 0), aufwand = guvRows.filter((r) => r.summe < 0);
  // Konten ohne Haken „EÜR“ getrennt zeigen (Eigentümer- und Rücklagenkonten haben eigene Abschnitte)
  const ohneEuer = rows.filter((r) => r.nummer != null && Number(r.euer ?? 1) !== 1 && Math.abs(r.summe) > 0.004
    && (weg ? !RL_KONTEN.includes(r.nummer) : r.art !== 'Eigentümer'));
  const sE = ertraege.reduce((a, r) => a + r.summe, 0), sA = aufwand.reduce((a, r) => a - r.summe, 0);
  const zeile = (r: Row, wert: number) => <tr key={(r.nummer ?? 'x') + wert}><td>{r.nummer ?? '–'}</td><td>{r.name ?? 'ohne Konto (Überzahlung / Guthaben)'}</td><td className="num">{eur(wert)}</td></tr>;
  return (
    <>
      <div className="page-head"><h1>Auswertung (GuV)</h1><p className="muted">Jahresübersicht mit Statistik und Prognose, darunter Erträge und Aufwendungen je Konto im gewählten Zeitraum</p></div>
      <section className="card row">
        {!fix && <select style={{ width: 260 }} value={objekt} onChange={(e) => setObjekt(Number(e.target.value))}>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
        <label className="inline">von <DatumFeld value={von} onChange={(e) => setVon(e.target.value)} /></label>
        <label className="inline">bis <DatumFeld value={bis} onChange={(e) => setBis(e.target.value)} /></label>
      </section>
      {objekt !== '' && <Jahresuebersicht objektId={Number(objekt)} weg={weg} />}
      <div className="kpis">
        <div className="kpi"><span>Erträge</span><b>{eur(sE)}</b></div>
        <div className="kpi"><span>Aufwendungen</span><b className="neg">{eur(sA)}</b></div>
        <div className="kpi"><span>Ergebnis (Überschuss / Fehlbetrag)</span><b className={sE - sA < 0 ? 'neg' : ''}>{eur(sE - sA)}</b></div>
        {weg && rl && <div className="kpi"><span>Erhaltungsrücklage {datum(bis)}</span><b>{eur(rl.bestand)}</b><small>Zuführung {eur(rlZahlung)}</small></div>}
        <div className="kpi"><span>Kontostände {datum(bis)}</span><b>{eur(banken.reduce((a, b) => a + Number(b.saldo), 0))}</b><small>{banken.length} Bankkonten</small></div>
      </div>
      <section className="card">
        <div className="card-head"><h2 className="title-ico"><BarChart3 size={22} />GuV / EÜR {datum(von)} – {datum(bis)}</h2></div>
        <table className="list">
          <thead><tr><th>Konto</th><th>Bezeichnung</th><th className="num">Betrag</th></tr></thead>
          <tbody>
            <tr className="group"><td colSpan={3}>Erträge</td></tr>
            {ertraege.map((r) => zeile(r, r.summe))}
            <tr className="sum"><td colSpan={2}>Summe Erträge</td><td className="num">{eur(sE)}</td></tr>
            <tr className="group"><td colSpan={3}>Aufwendungen</td></tr>
            {aufwand.map((r) => zeile(r, -r.summe))}
            <tr className="sum"><td colSpan={2}>Summe Aufwendungen</td><td className="num">{eur(sA)}</td></tr>
          </tbody>
          <tfoot><tr><td colSpan={2}>{weg ? 'Ergebnis der Bewirtschaftung (ohne Rücklage)' : 'Ergebnis'}</td><td className={'num ' + (sE - sA < 0 ? 'neg' : '')}>{eur(sE - sA)}</td></tr></tfoot>
        </table>
        {ohneEuer.length > 0 && <>
          <div className="card-head" style={{ marginTop: 18 }}><h2>Nicht in der EÜR</h2></div>
          <p className="muted small">Konten ohne Haken „EÜR“ im Kontenrahmen. Sie zählen nicht zum Ergebnis oben (Plus = Eingang, Minus = Ausgang).</p>
          <table className="list"><tbody>{ohneEuer.map((r) => zeile(r, r.summe))}</tbody></table>
        </>}
        {!weg && eigRows.length > 0 && <>
          <div className="card-head" style={{ marginTop: 18 }}><h2>Auszahlungen an den Eigentümer</h2></div>
          <table className="list">
            <tbody>
              <tr><td>–</td><td>Ergebnis</td><td className="num">{eur(sE - sA)}</td></tr>
              {eigRows.map((r) => <tr key={r.nummer}><td>{r.nummer}</td><td>{Number(r.summe) < 0 ? '− ' : '+ '}{r.name}</td><td className={'num ' + (Number(r.summe) < 0 ? 'neg' : '')}>{eur(Math.abs(Number(r.summe)))}</td></tr>)}
            </tbody>
            <tfoot><tr><td colSpan={2}>Veränderung des Kontostands</td><td className={'num ' + (sE - sA + sEig < 0 ? 'neg' : '')}>{eur(sE - sA + sEig)}</td></tr></tfoot>
          </table>
          <p className="muted small">Auszahlungen an den Eigentümer sind keine Ausgaben. Sie mindern das Ergebnis nicht, nur den Kontostand.</p>
        </>}
        {weg && rl && <>
          <div className="card-head" style={{ marginTop: 18 }}><h2 className="title-ico"><PiggyBank size={22} />Erhaltungsrücklage {datum(von)} – {datum(bis)}</h2></div>
          <table className="list">
            <thead><tr><th>Konto</th><th>Bezeichnung</th><th className="num">Betrag</th></tr></thead>
            <tbody>
              <tr><td>–</td><td>Bestand am {datum(rl.vorTag)}</td><td className="num">{eur(rl.anfangsbestand)}</td></tr>
              {rl.uebernahme > 0 && <tr><td>–</td><td>+ Übernahmebestand</td><td className="num">{eur(rl.uebernahme)}</td></tr>}
              <tr><td>1010</td><td>+ Rücklagenzahlungen aus dem Hausgeld</td><td className="num">{eur(rlZahlung)}</td></tr>
              {rl.zufuehrungIst - rlZahlung > 0.004 && <tr><td>–</td><td>+ weitere Rücklagenzahlungen (z. B. getrennt überwiesen)</td><td className="num">{eur(rl.zufuehrungIst - rlZahlung)}</td></tr>}
              {rl.sonder > 0.004 && <tr><td>1260</td><td>+ Sonderzuführungen</td><td className="num">{eur(rl.sonder)}</td></tr>}
              <tr><td>1262</td><td>+ Zinsen</td><td className="num">{eur(rl.zinsen)}</td></tr>
              {rl.soli + rl.kapest > 0.004 && <tr><td>–</td><td>− Solidaritätszuschlag und Kapitalertragsteuer</td><td className="num neg">{eur(rl.soli + rl.kapest)}</td></tr>}
              <tr><td>1261</td><td>− Entnahmen</td><td className="num neg">{eur(rl.entnahme)}</td></tr>
            </tbody>
            <tfoot><tr><td colSpan={2}>Bestand am {datum(bis)}</td><td className="num">{eur(rl.bestand)}</td></tr></tfoot>
          </table>
          {rl.offen > 0.004 && <p className="muted small">Rücklagenanteil laut Hausgeld, den Eigentümer bis {datum(bis)} noch nicht gezahlt haben: {eur(rl.offen)} (nicht im Bestand).</p>}
          <p className="muted small">Die Rücklagenzahlungen gehören den Eigentümern und sind kein Ertrag der Bewirtschaftung. Der Rücklagenanteil wird nach dem Hausgeld je Einheit aus Konto 1010 herausgerechnet.</p>
        </>}
        {banken.length > 0 && <>
          <div className="card-head" style={{ marginTop: 18 }}><h2>Bankkonten</h2></div>
          <table className="list"><tbody>{banken.map((b) => <tr key={b.id}><td>{b.name}<div className="muted small">{b.bank} · {b.iban}</div></td><td className="num">{eur(Number(b.saldo))}</td></tr>)}</tbody></table>
        </>}
      </section>
    </>
  );
}

/* =================== Berichte =================== */

export function BerichtePage() {
  const nav = useNavigate();
  const [info, setInfo] = useState('');
  const run = (f: () => Promise<string>) => async () => { try { setInfo('Erstelle …'); setInfo('Gespeichert: ' + (await f())); } catch (e: any) { setInfo('Fehler: ' + (e?.message ?? e)); } };

  const mieterliste = async (art: 'pdf' | 'csv') => {
    const r = await db.select(`SELECT o.name AS objekt, e.nummer, ${personLabel('p')} AS mieter, p.telefon, p.email, v.beginn, v.ende, v.kaltmiete, v.nk_vorauszahlung + v.hk_vorauszahlung AS vz, v.kaution
      FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id JOIN objekte o ON o.id = e.objekt_id JOIN personen p ON p.id = v.mieter_id
      WHERE v.ende IS NULL OR v.ende >= date('now') ORDER BY o.name, e.lfd_nr, e.nummer`);
    const head = ['Liegenschaft', 'Einheit', 'Mieter', 'Telefon', 'E-Mail', 'Beginn', 'Ende', 'Kaltmiete', 'Vorauszahlungen', 'Kaution'];
    if (art === 'csv') return ablegen(csv(head, r.map((x) => [x.objekt, x.nummer, x.mieter, x.telefon, x.email, datum(x.beginn), datum(x.ende), x.kaltmiete, x.vz, x.kaution])), `Mieterliste ${heute()}.csv`);
    return ablegen(await listePdf('Mieterliste', `Stand ${dDatum(heute())}`, head, r.map((x) => [x.objekt, x.nummer, x.mieter, x.telefon ?? '', x.email ?? '', dDatum(x.beginn), x.ende ? dDatum(x.ende) : 'unbefristet', geld(x.kaltmiete), geld(x.vz), geld(x.kaution ?? 0)]),
      [['', '', `${r.length} Mietverhältnisse`, '', '', '', '', geld(r.reduce((a, x) => a + x.kaltmiete, 0)), geld(r.reduce((a, x) => a + x.vz, 0)), geld(r.reduce((a, x) => a + (x.kaution ?? 0), 0))]], [7, 8, 9]), `Mieterliste ${heute()}.pdf`);
  };
  const eigentuemerliste = async (art: 'pdf' | 'csv') => {
    const r = await db.select(`SELECT o.name AS objekt, e.nummer, e.mea, o.gesamt_mea, ${personLabel('p')} AS name, p.strasse, p.plz, p.ort, p.telefon, p.email, ei.anteil
      FROM eigentum ei JOIN einheiten e ON e.id = ei.einheit_id JOIN objekte o ON o.id = e.objekt_id JOIN personen p ON p.id = ei.person_id
      WHERE ei.bis IS NULL OR ei.bis >= date('now') ORDER BY o.name, e.lfd_nr, e.nummer`);
    const head = ['Liegenschaft', 'Einheit', 'MEA', 'MEA-Anteil', 'Eigentümer', 'Anschrift', 'Telefon', 'E-Mail'];
    const anteil = (x: Row) => x.gesamt_mea ? `${num((x.mea / x.gesamt_mea) * 100)} %` : '';
    if (art === 'csv') return ablegen(csv(head, r.map((x) => [x.objekt, x.nummer, x.mea, anteil(x), x.name, [x.strasse, [x.plz, x.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), x.telefon, x.email])), `Eigentümerliste ${heute()}.csv`);
    return ablegen(await listePdf('Eigentümerliste', `Stand ${dDatum(heute())}`, head, r.map((x) => [x.objekt, x.nummer, num(x.mea, 0), anteil(x), x.name, [x.strasse, [x.plz, x.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '), x.telefon ?? '', x.email ?? ''])), `Eigentümerliste ${heute()}.pdf`);
  };
  const opListe = async () => {
    const r = await db.select(`SELECT objekt, einheit, schuldner, art, monat, faellig, betrag, bezahlt, mahnstufe FROM (${OP_SQL}) WHERE betrag - bezahlt > 0.005 AND faellig <= date('now') ORDER BY objekt, einheit_lfd, einheit, faellig`);
    const offen = r.reduce((a, x) => a + x.betrag - x.bezahlt, 0);
    return ablegen(await listePdf('Offene Posten', `Fällig bis ${dDatum(heute())}`, ['Liegenschaft', 'Einheit', 'Schuldner', 'Posten', 'Monat', 'Fällig', 'Soll', 'Gezahlt', 'Offen', 'Mahnstufe'],
      r.map((x) => [x.objekt, x.einheit, x.schuldner, x.art, x.monat, dDatum(x.faellig), geld(x.betrag), geld(x.bezahlt), geld(x.betrag - x.bezahlt), x.mahnstufe ? String(x.mahnstufe) : '']),
      [['', '', `${r.length} Posten`, '', '', '', '', '', geld(offen), '']], [6, 7, 8]), `Offene Posten ${heute()}.pdf`);
  };
  const beschlussliste = async () => {
    const r = await db.select(`SELECT o.name AS objekt, b.* FROM beschluesse b JOIN objekte o ON o.id = b.objekt_id ORDER BY o.name, b.datum DESC`);
    return ablegen(await listePdf('Beschlusssammlung', `Stand ${dDatum(heute())}`, ['Liegenschaft', 'Nr.', 'Datum', 'Betreff', 'Art', 'Ergebnis', 'Status'],
      r.map((x) => [x.objekt, x.nummer ?? '', dDatum(x.datum), x.betreff, x.art ?? '', `${x.ergebnis}${x.zustimmung != null ? ` (${num(x.zustimmung, 0)} %)` : ''}`, x.status])), `Beschlusssammlung ${heute()}.pdf`);
  };

  const Karte = ({ icon, titel, text, children }: { icon: ReactNode; titel: string; text: string; children: ReactNode }) => (
    <section className="card bericht">{icon}<h2>{titel}</h2><p className="muted small">{text}</p><div className="row">{children}</div></section>);

  return (
    <>
      <div className="page-head"><h1>Berichte</h1><p className="muted">Listen und Auswertungen als PDF oder Excel (CSV). Dateien landen in der Ablage unter „Berichte“.</p></div>
      {info && <p className="info">{info}</p>}
      <div className="berichte">
        <Karte icon={<BarChart3 size={34} />} titel="Zahlungsübersicht" text="Hausgeld, Miete, NK je Objekt, Monat und Jahr"><button onClick={() => nav('/offene-posten')}>Öffnen</button></Karte>
        <Karte icon={<FileText size={34} />} titel="Offene Posten" text="Forderungen und Mahnstufen"><button onClick={run(opListe)}>PDF</button><button onClick={() => nav('/mahnungen')}>Mahnungen</button></Karte>
        <Karte icon={<Receipt size={34} />} titel="Betriebskosten" text="Nebenkostenabrechnung je Liegenschaft und Einheit"><button onClick={() => nav('/nebenkosten')}>Öffnen</button></Karte>
        <Karte icon={<PiggyBank size={34} />} titel="Jahresabrechnung und Rücklage" text="WEG-Gesamt- und Einzelabrechnung, Vermögensbericht"><button onClick={() => nav('/weg-abrechnung')}>Öffnen</button></Karte>
        <Karte icon={<User size={34} />} titel="Mieterliste" text="Übersicht aller laufenden Mietverhältnisse"><button onClick={run(() => mieterliste('pdf'))}>PDF</button><button onClick={run(() => mieterliste('csv'))}>Excel</button></Karte>
        <Karte icon={<Users size={34} />} titel="Eigentümerliste" text="Alle Eigentümer mit MEA und Kontakt"><button onClick={run(() => eigentuemerliste('pdf'))}>PDF</button><button onClick={run(() => eigentuemerliste('csv'))}>Excel</button></Karte>
        <Karte icon={<Gavel size={34} />} titel="Beschlussliste" text="Beschlusssammlung aller WEG"><button onClick={run(beschlussliste)}>PDF</button></Karte>
        <Karte icon={<BookOpen size={34} />} titel="Buchungsjournal / GuV" text="Buchungen und Kontenübersicht je Zeitraum"><button onClick={() => nav('/journal')}>Journal</button><button onClick={() => nav('/auswertung')}>GuV</button></Karte>
      </div>
    </>
  );
}

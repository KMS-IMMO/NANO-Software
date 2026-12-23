// Transaktionsliste unter „Einnahmen & Ausgaben“: alle gebuchten Zahlungen einer Liegenschaft, nach Buchungsdatum sortiert.
// Jede Zeile ist direkt bearbeitbar (Datum, Art, Betrag, Konto, Einheit, Buchungsjahr, Unternehmen, Text, Rechnungs-Nr., § 35a, Notiz, Bank/bar).
// Gespeichert wird beim Verlassen eines Feldes bzw. beim Auswählen. Abgeschlossene Jahre bleiben gesperrt.
import { buchungsjahre } from '../logic/buchungsjahre';
import { useEffect, useMemo, useState } from 'react';
import { kontoWechselNachfragen } from '../logic/kontoPosten';
import { ArrowDownUp, Check, Printer, Search, StickyNote, Trash2 } from 'lucide-react';
import { db, insert, update, type Row } from '../db';
import { einheitLabel } from '../db/labels';
import { useObjektKontext } from '../logic/objektKontext';
import { buchungGesperrt, sperrText } from '../logic/abschluss';
import { aufteilungLoeschen, buchungLoeschen, loeschHinweis } from '../logic/buchung';
import { betragZahl, betragText } from '../lib/betrag';
import { BetragFeld } from '../components/BetragFeld';
import { DatumFeld, JahrWahl } from '../components/DatumFeld';
import { eur } from '../components/EntityTable';
import { PdfVorschau } from '../components/PdfVorschau';
import { BestandAbgleich, type Bestand } from '../components/BestandAbgleich';
import { dDatum, geld, listePdf } from '../lib/pdf';

type Herkunft = '' | 'hand' | 'bank' | 'soll' | 'rechnung';
const HERKUNFT: Record<Exclude<Herkunft, ''>, string> = { hand: 'Von Hand', bank: 'Bank', soll: 'Hausgeld / Miete', rechnung: 'Rechnung' };
export const herkunftVon = (r: Row): Exclude<Herkunft, ''> => r.sollstellung_id ? 'soll' : r.rechnung_id ? 'rechnung' : r.bankumsatz_id ? 'bank' : 'hand';
const jahrVon = (d: unknown) => Number(String(d ?? '').slice(0, 4)) || new Date().getFullYear();

export function TransaktionslistePage() {
  const fix = useObjektKontext();
  const objektId = fix?.id;
  const [jahr, setJahr] = useState(new Date().getFullYear());
  const [rows, setRows] = useState<Row[]>([]);
  const [konten, setKonten] = useState<Row[]>([]);
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [firmen, setFirmen] = useState<Row[]>([]);
  const [suche, setSuche] = useState('');
  const [richtung, setRichtung] = useState<'' | 'Einnahme' | 'Ausgabe'>('');
  const [herkunft, setHerkunft] = useState<Herkunft>('');
  const [neueste, setNeueste] = useState(false);
  const [info, setInfo] = useState('');
  const [fehler, setFehler] = useState('');
  const [version, setVersion] = useState(0);
  const [proSeite, setProSeite] = useState(100);
  const [seite, setSeite] = useState(0);
  const [druck, setDruck] = useState<Uint8Array | null>(null);
  const [druckt, setDruckt] = useState(false);
  const [bestand, setBestand] = useState<Bestand | null>(null);

  useEffect(() => {
    db.select('SELECT id, nummer, name, hdl, hwl FROM buchungskonten ORDER BY nummer').then(setKonten);
    db.select('SELECT id, name FROM firmen ORDER BY name').then(setFirmen);
  }, []);
  useEffect(() => {
    if (objektId) db.select(`SELECT e.id, ${einheitLabel('e')} AS label FROM einheiten e WHERE e.objekt_id = $1 ORDER BY e.lfd_nr, e.nummer`, [objektId]).then(setEinheiten);
    // Jahr mit Buchungen zeigen
    if (objektId) db.select(`SELECT MAX(substr(datum, 1, 4)) AS j, SUM(CASE WHEN substr(datum, 1, 4) = $2 THEN 1 ELSE 0 END) AS n FROM buchungen WHERE objekt_id = $1`, [objektId, String(jahr)])
      .then((r) => { if (r[0]?.j && !Number(r[0].n)) setJahr(Number(r[0].j)); });
  }, [objektId]);

  const laden = async () => {
    if (!objektId) return;
    setRows(await db.select(`SELECT b.*, COALESCE(f.name, rf.name) AS firma, COALESCE(b.rechnungsnr, r.rechnungsnr) AS rg_nr,
        (SELECT u.gegenpartei FROM bankumsaetze u WHERE u.id = b.bankumsatz_id) AS gegenpartei
      FROM buchungen b LEFT JOIN firmen f ON f.id = b.firma_id LEFT JOIN rechnungen r ON r.id = b.rechnung_id LEFT JOIN firmen rf ON rf.id = r.firma_id
      WHERE b.objekt_id = $1 AND substr(b.datum, 1, 4) = $2 ORDER BY b.datum, b.id`, [objektId, String(jahr)]));
    setVersion((v) => v + 1);
  };
  useEffect(() => { laden(); setSeite(0); }, [objektId, jahr]);

  const liste = useMemo(() => {
    const w = suche.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const k = new Map(konten.map((x) => [Number(x.id), `${x.nummer} ${x.name}`]));
    const l = rows.filter((r) => (!richtung || (richtung === 'Einnahme') === (Number(r.betrag) > 0)) && (!herkunft || herkunftVon(r) === herkunft)
      && (!w.length || w.every((x) => [r.id, r.datum, String(r.datum ?? '').split('-').reverse().join('.'), k.get(Number(r.buchungskonto_id)), r.firma, r.gegenpartei,
        r.text, r.notiz, r.rg_nr, betragText(Math.abs(Number(r.betrag)))].filter(Boolean).join(' | ').toLowerCase().includes(x))));
    return neueste ? [...l].reverse() : l;
  }, [rows, suche, richtung, herkunft, neueste, konten]);
  const seiten = proSeite ? Math.max(1, Math.ceil(liste.length / proSeite)) : 1;
  const s = Math.min(seite, seiten - 1);
  const sichtbar = proSeite ? liste.slice(s * proSeite, (s + 1) * proSeite) : liste;
  const ein = liste.filter((r) => r.betrag > 0).reduce((a, r) => a + Number(r.betrag), 0);
  const aus = liste.filter((r) => r.betrag < 0).reduce((a, r) => a - Number(r.betrag), 0);

  /** Speichert eine Änderung an einer Buchung. Gibt false zurück, wenn nicht gespeichert wurde. */
  const aendern = async (r: Row, patch: Row): Promise<boolean> => {
    setFehler(''); setInfo('');
    const neu = { ...r, ...patch };
    if (!neu.datum) { setFehler('Das Datum darf nicht leer sein.'); return false; }
    const sp = (await buchungGesperrt(objektId, neu.datum, neu.jahr)) ?? (await buchungGesperrt(objektId, r.datum, r.jahr));
    if (sp) { setFehler(sperrText(sp)); return false; }
    if ('betrag' in patch && (r.bankumsatz_id || r.sollstellung_id || r.rechnung_id) && Math.abs(Math.abs(Number(r.betrag)) - Math.abs(Number(patch.betrag))) > 0.005) {
      const woher = r.bankumsatz_id ? 'zu einem Kontoumsatz' : r.sollstellung_id ? 'zu einem offenen Posten' : 'zu einer Rechnung';
      if (!window.confirm(`Buchung ${r.id} gehört ${woher}. Mit einem anderen Betrag passt sie nicht mehr dazu. Trotzdem speichern?`)) return false;
    }
    if (neu.anteil_35a != null && Number(neu.anteil_35a) > Math.abs(Number(neu.betrag)) + 0.005) { setFehler(`Der § 35a-Anteil (${eur(Number(neu.anteil_35a))}) kann nicht größer sein als der Betrag (${eur(Math.abs(Number(neu.betrag)))}).`); return false; }
    const v: Row = { ...patch };
    if ('firma' in v) {
      const name = String(v.firma ?? '').trim(); delete v.firma;
      if (!name) v.firma_id = null;
      else {
        const da = (await db.select('SELECT id FROM firmen WHERE lower(name) = lower($1)', [name]))[0];
        v.firma_id = da ? da.id : await insert('firmen', { name, gewerk: 'Lieferant' });
        if (!da) db.select('SELECT id, name FROM firmen ORDER BY name').then(setFirmen);
      }
    }
    // Buchungsjahr: gleich dem Jahr des Datums = leer lassen (wie im Buchen-Fenster)
    if ('jahr' in v || 'datum' in v) v.jahr = Number(neu.jahr) && Number(neu.jahr) !== jahrVon(neu.datum) ? Number(neu.jahr) : null;
    if ('rechnungsnr' in v) v.rechnungsnr = String(v.rechnungsnr ?? '').trim() || null;
    if ('text' in v) v.text = String(v.text ?? '').trim() || null;
    if ('notiz' in v) v.notiz = String(v.notiz ?? '').trim() || null;
    try {
      await update('buchungen', Number(r.id), v);
      setInfo(`Buchung ${r.id} gespeichert.`);
      if ('buchungskonto_id' in v && r.sollstellung_id) { const m = await kontoWechselNachfragen(Number(r.id)); if (m) setInfo(m); }
      await laden();
      return true;
    } catch (e: any) { setFehler('Speichern fehlgeschlagen: ' + (e?.message ?? e)); return false; }
  };

  const loeschen = async (r: Row) => {
    const sp = await buchungGesperrt(objektId, r.datum, r.jahr);
    if (sp) { setFehler(sperrText(sp)); return; }
    if (r.aufteilung) {
      const n = rows.filter((x) => x.aufteilung === r.aufteilung).length;
      if (!window.confirm(`Buchung ${r.id} ist Teil einer Aufteilung. Alle ${n} Teile löschen? ${loeschHinweis(r)}`)) return;
      await aufteilungLoeschen(Number(r.aufteilung)); setInfo(`Aufteilung mit ${n} Teilen gelöscht.`);
    } else {
      if (!window.confirm(`Buchung ${r.id} über ${eur(Number(r.betrag))} löschen? ${loeschHinweis(r)}`)) return;
      await buchungLoeschen(Number(r.id)); setInfo(`Buchung ${r.id} gelöscht. Sie liegt 30 Tage im Papierkorb.`);
    }
    laden();
  };

  // Drucken: die ganze gefilterte Liste (alle Seiten) als PDF auf dem Briefpapier, mit Vorschau und Druckdialog
  const druckTitel = `Transaktionsliste ${fix?.name ?? ''} ${jahr}`.replace(/\s+/g, ' ').trim();
  const drucken = async () => {
    setDruckt(true); setFehler('');
    try {
      const k = new Map(konten.map((x) => [Number(x.id), `${x.nummer} ${x.name}`]));
      const e = new Map(einheiten.map((x) => [Number(x.id), String(x.label)]));
      const filter = [richtung && (richtung === 'Einnahme' ? 'nur Einnahmen' : 'nur Ausgaben'), herkunft && `Herkunft: ${HERKUNFT[herkunft]}`, suche.trim() && `Suche: „${suche.trim()}“`].filter(Boolean).join(' · ');
      const unter = `${fix?.name ?? ''} · Jahr ${jahr} · ${liste.length} Buchungen${filter ? ' · ' + filter : ''} · ${neueste ? 'neueste zuerst' : 'nach Buchungsdatum'}`;
      setDruck(await listePdf('Transaktionsliste', unter,
        ['Nr.', 'Datum', 'Konto', 'Unternehmen', 'Buchungstext', 'Einheit', 'Ausgabe', 'Einnahme'],
        liste.map((r) => {
          const b = Number(r.betrag), bj = Number(r.jahr) && Number(r.jahr) !== jahrVon(r.datum) ? ` (Bj. ${r.jahr})` : '';
          const text = [r.text ?? r.gegenpartei ?? '', r.rg_nr ? `Rg.-Nr. ${r.rg_nr}` : '', r.notiz ? `Notiz: ${r.notiz}` : ''].filter(Boolean).join('\n');
          return [String(r.id), dDatum(r.datum) + bj, k.get(Number(r.buchungskonto_id)) ?? 'ohne Konto', r.firma ?? '', text, e.get(Number(r.einheit_id)) ?? '', b < 0 ? geld(-b) : '', b > 0 ? geld(b) : ''];
        }),
        [['', '', '', '', 'Summe', '', geld(aus), geld(ein)], ['', '', '', '', 'Saldo', '', '', geld(ein - aus)],
          // Ohne Filter: Bestandsabgleich darunter (Anfangsbestand + Einnahmen − Ausgaben = Endbestand)
          ...(bestand && !filter ? [['', '', '', '', 'Anfangsbestand 01.01.', '', '', geld(bestand.anfang)], ['', '', '', '', 'Endbestand laut Buchungen', '', '', geld(bestand.rechnerisch)],
            ...(bestand.ende !== null ? [['', '', '', '', 'Endbestand laut Kontoauszug', '', '', geld(bestand.ende)], ['', '', '', '', 'Differenz', '', '', Math.abs(bestand.differenz!) < 0.005 ? 'stimmt' : geld(bestand.differenz!)]] : [])] : [])], [6, 7]));
    } catch (x: any) { setFehler('PDF konnte nicht erstellt werden: ' + (x?.message ?? x)); }
    finally { setDruckt(false); }
  };

  if (!objektId) return <p className="muted">Bitte eine Liegenschaft öffnen.</p>;
  return (
    <>
      <div className="page-head"><h1>Transaktionsliste</h1>
        <p className="muted">Alle gebuchten Zahlungen von {fix?.name}, nach Buchungsdatum sortiert. Jedes Feld lässt sich direkt ändern und wird beim Verlassen gespeichert.</p></div>
      <section className="card row tl-filter">
        <label className="inline">Jahr <JahrWahl value={jahr} onChange={setJahr} /></label>
        <div className="seg">{([['', 'Alle'], ['Ausgabe', 'Ausgaben'], ['Einnahme', 'Einnahmen']] as const).map(([w, t]) =>
          <button key={w} className={richtung === w ? 'on' : ''} onClick={() => { setRichtung(w); setSeite(0); }}>{t}</button>)}</div>
        <select value={herkunft} onChange={(e) => { setHerkunft(e.target.value as Herkunft); setSeite(0); }} title="Woher die Buchung kommt">
          <option value="">Alle Herkünfte</option>{Object.entries(HERKUNFT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <label className="tl-suche"><Search size={15} /><input placeholder="Suchen: Betrag, Text, Notiz, Unternehmen …" value={suche} onChange={(e) => { setSuche(e.target.value); setSeite(0); }} /></label>
        <span className="grow" />
        <button onClick={() => setNeueste(!neueste)} title="Reihenfolge umkehren"><ArrowDownUp size={15} />{neueste ? 'Neueste zuerst' : 'Älteste zuerst'}</button>
        <button onClick={drucken} disabled={druckt || !liste.length} title="Die angezeigte Auswahl (alle Seiten) drucken oder als PDF speichern"><Printer size={15} />{druckt ? 'PDF wird erstellt …' : 'Drucken'}</button>
      </section>
      <BestandAbgleich objekt={objektId} jahr={jahr} rows={rows} onBestand={setBestand} />
      <PdfVorschau bytes={druck} titel={druckTitel} onClose={() => setDruck(null)} />
      {info && <p className="info tl-info"><Check size={14} /> {info}</p>}
      {fehler && <p className="error">{fehler}</p>}
      <section className="card">
        {liste.length === 0 ? <p className="muted">{rows.length ? 'Keine Buchung passt zum Filter.' : `Keine Buchungen mit Datum in ${jahr}.`}</p> : <>
          <div className="tablewrap ea-wrap"><table className="list tl-tabelle">
            <thead><tr><th>Nr.</th><th>Datum</th><th>Art</th><th className="num">Betrag</th><th>Konto</th><th>Einheit</th><th title="Abrechnungsjahr">Buchungsjahr</th>
              <th>Unternehmen</th><th>Buchungstext</th><th>Rechnungs-Nr.</th><th title="davon Arbeitskosten nach § 35a">§ 35a</th><th>Notiz</th><th>Bezahlt über</th><th>Herkunft</th><th /></tr></thead>
            <tbody>{sichtbar.map((r) => <Zeile key={`${r.id}-${version}`} r={r} konten={konten} einheiten={einheiten} aendern={aendern} loeschen={loeschen} />)}</tbody>
          </table></div>
          <datalist id="tl-firmen">{firmen.map((f) => <option key={f.id} value={f.name} />)}</datalist>
          <div className="ea-fuss">
            <label className="inline">Einträge pro Seite <select value={proSeite} onChange={(e) => { setProSeite(Number(e.target.value)); setSeite(0); }}>
              {[50, 100, 250, 0].map((n) => <option key={n} value={n}>{n || 'Alle'}</option>)}</select></label>
            {seiten > 1 && <span className="small">Seite <select value={s} onChange={(e) => setSeite(Number(e.target.value))}>{Array.from({ length: seiten }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select> von {seiten}</span>}
            <span className="muted small">{liste.length} Buchungen</span>
            <span className="grow" />
            <span className="ea-summe">Ausgaben <b className="neg">{eur(-aus)}</b></span>
            <span className="ea-summe">Einnahmen <b className="pos">{eur(ein)}</b></span>
            <span className="ea-summe">Saldo <b className={ein - aus < 0 ? 'neg' : 'pos'}>{eur(ein - aus)}</b></span>
          </div></>}
        <p className="muted small">Datum, Art, Konto, Einheit, Buchungsjahr und „Bezahlt über“ werden sofort gespeichert, Textfelder und Beträge beim Verlassen des Feldes (oder mit Enter). Buchungen aus Hausgeld- oder Mietzahlungen bleiben ihrer Einheit zugeordnet. Bei Buchungen zu einem Kontoumsatz, offenen Posten oder einer Rechnung fragt das Programm nach, bevor ein anderer Betrag gespeichert wird.</p>
      </section>
    </>
  );
}

function Zeile({ r, konten, einheiten, aendern, loeschen }: { r: Row; konten: Row[]; einheiten: Row[]; aendern: (r: Row, p: Row) => Promise<boolean>; loeschen: (r: Row) => void }) {
  const betragStart = betragText(Math.abs(Number(r.betrag)));
  const [betrag, setBetrag] = useState(betragStart);
  const [firma, setFirma] = useState<string>(r.firma ?? '');
  const [text, setText] = useState<string>(r.text ?? '');
  const [rg, setRg] = useState<string>(r.rg_nr ?? '');
  const [a35, setA35] = useState(r.anteil_35a == null ? '' : betragText(Number(r.anteil_35a)));
  const [notiz, setNotiz] = useState<string>(r.notiz ?? '');
  const vz = Number(r.betrag) < 0 ? -1 : 1;
  const k = konten.find((x) => Number(x.id) === Number(r.buchungskonto_id));
  const mit35 = !!k && !!(k.hdl || k.hwl) && vz < 0;
  const dj = jahrVon(r.datum), bj = Number(r.jahr) || dj;
  const h = herkunftVon(r);
  const enter = (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') (e.target as HTMLInputElement).blur(); };
  const betragSpeichern = async () => {
    const n = betragZahl(betrag);
    if (n === null || !Math.abs(n)) { setBetrag(betragStart); return; }
    if (Math.abs(Math.abs(n) - Math.abs(Number(r.betrag))) < 0.005) return;
    if (!(await aendern(r, { betrag: vz * Math.abs(n) }))) setBetrag(betragStart);
  };
  const textFeld = (wert: string, alt: string | null | undefined, feld: string, zurueck: (v: string) => void) => async () => {
    if (wert.trim() === String(alt ?? '').trim()) return;
    if (!(await aendern(r, { [feld]: wert }))) zurueck(alt ?? '');
  };
  return (
    <tr className={'tl-zeile' + (vz < 0 ? ' aus' : ' ein')} onKeyDown={enter}>
      <td className="muted small">{r.id}</td>
      <td><DatumFeld value={r.datum} onChange={(e) => { if (e.target.value && e.target.value !== r.datum) aendern(r, { datum: e.target.value }); }} /></td>
      <td><select className={'tl-art ' + (vz < 0 ? 'neg' : 'pos')} value={vz < 0 ? 'Ausgabe' : 'Einnahme'} onChange={(e) => aendern(r, { betrag: (e.target.value === 'Ausgabe' ? -1 : 1) * Math.abs(Number(r.betrag)) })}>
        <option>Ausgabe</option><option>Einnahme</option></select></td>
      <td className="num tl-betrag-zelle"><BetragFeld zelle vorzeichen={vz < 0 ? '−' : '+'} value={betrag} onChange={(e) => setBetrag(e.target.value)} onBlur={betragSpeichern} /></td>
      <td><select className="tl-konto" value={r.buchungskonto_id ?? ''} title={k ? `${k.nummer} ${k.name}` : ''} onChange={(e) => aendern(r, { buchungskonto_id: e.target.value ? Number(e.target.value) : null })}>
        <option value="">– ohne Konto –</option>{konten.map((x) => <option key={x.id} value={x.id}>{x.nummer} {x.name}</option>)}</select></td>
      <td><select className="tl-einheit" value={r.einheit_id ?? ''} disabled={!!r.sollstellung_id} title={r.sollstellung_id ? 'Zahlung zu einem offenen Posten: bleibt bei dieser Einheit' : ''}
        onChange={(e) => aendern(r, { einheit_id: e.target.value ? Number(e.target.value) : null })}>
        <option value="">{vz > 0 ? 'Gesamtes Objekt' : 'Alle Einheiten'}</option>{einheiten.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></td>
      <td><select className="tl-jahr" value={bj} onChange={(e) => aendern(r, { jahr: Number(e.target.value) })}>
        {buchungsjahre(dj, bj).map((j) => <option key={j} value={j}>{j}</option>)}</select></td>
      <td><input className="tl-text" list="tl-firmen" value={firma} placeholder={r.gegenpartei ?? ''} onChange={(e) => setFirma(e.target.value)} onBlur={textFeld(firma, r.firma, 'firma', setFirma)} /></td>
      <td><input className="tl-text breit" value={text} title={text} onChange={(e) => setText(e.target.value)} onBlur={textFeld(text, r.text, 'text', setText)} /></td>
      <td><input className="tl-text schmal" value={rg} onChange={(e) => setRg(e.target.value)} onBlur={textFeld(rg, r.rg_nr, 'rechnungsnr', setRg)} /></td>
      <td className="num tl-a35-zelle">{mit35 ? <BetragFeld zelle value={a35} placeholder="ganzer Betrag" title="davon Arbeitskosten nach § 35a, leer = ganzer Betrag" onChange={(e) => setA35(e.target.value)} onBlur={async () => {
        const n = a35.trim() === '' ? null : Math.abs(betragZahl(a35) ?? 0);
        if ((n ?? null) === (r.anteil_35a == null ? null : Number(r.anteil_35a))) return;
        if (!(await aendern(r, { anteil_35a: n }))) setA35(r.anteil_35a == null ? '' : betragText(Number(r.anteil_35a)));
      }} /> : <span className="muted">–</span>}</td>
      <td><span className="tl-notiz"><StickyNote size={12} /><input className="tl-text" value={notiz} title={notiz} placeholder="Notiz …" onChange={(e) => setNotiz(e.target.value)} onBlur={textFeld(notiz, r.notiz, 'notiz', setNotiz)} /></span></td>
      <td>{r.bankumsatz_id ? <span className="pill ks-pill-gruen" title="Hängt an einem Kontoumsatz">Kontoumsatz</span>
        : <select className="tl-zahlweg" value={r.zahlweg === 'bar' ? 'bar' : ''} onChange={(e) => aendern(r, { zahlweg: e.target.value || null })}>
            <option value="">Bankkonto</option><option value="bar">Bar / ohne Bank</option></select>}</td>
      <td><span className={'tag tl-herkunft ' + h}>{HERKUNFT[h]}</span>{r.aufteilung ? <span className="tag teil-tag" title="Teil einer Aufteilung">Teil</span> : null}</td>
      <td><button className="icon-btn" title="Buchung löschen" onClick={() => loeschen(r)}><Trash2 size={15} /></button></td>
    </tr>
  );
}

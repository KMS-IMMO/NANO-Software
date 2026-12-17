import { betragZahl, betragText } from '../lib/betrag';
import { MonatWahl } from '../components/MonatWahl';
// Sollstellungen: monatlich zu zahlende Beträge (Miete, Vorauszahlungen, Hausgeld) je Einheit auflisten,
// für einen Zeitraum aus den Stammdaten erzeugen, einzeln bearbeiten, löschen oder von Hand anlegen.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { CalendarRange, Download, Plus, Trash2 } from 'lucide-react';
import { zahlungslistePdf, type ZahlPosten } from '../lib/pdf';
import { oeffnen, speichern } from '../lib/dateien';
import { db, update, type Row } from '../db';
import { useObjektKontext } from '../logic/objektKontext';
import { eur } from '../components/EntityTable';
import { SollstellungNeu } from '../components/SollstellungNeu';
import { OP_SQL, postenStatus, sollStellen, zahlungBuchen, mahnenAbTage, postenLoeschen, loseZahlungenVerbinden, verbindenText } from '../logic/soll';
import { sperrText } from '../logic/abschluss';
import { DatumFeld } from '../components/DatumFeld';
import { HausgeldMonate } from '../components/HausgeldMonate';
import { abweichungen, handzahlungAufPosten, handzahlungText, type Abweichung } from '../logic/handzahlung';
import { aufPassendenPosten, kontoAnPostenAnpassen, kontoKonflikte, type KontoKonflikt } from '../logic/kontoPosten';
import { betragEinfuegen, betragTippen } from '../components/BetragFeld';

const heute = () => new Date().toISOString().slice(0, 10);
const zahl = (s: string) => betragZahl(s) ?? 0;
const monatName = (m: string) => /^\d{4}-\d{2}$/.test(m) ? new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) : m;
/** Rückfrage vor „Als bezahlt buchen“: es entsteht eine Buchung ohne Kontoumsatz (erscheint in Einnahmen & Ausgaben) */
/** „Als bezahlt buchen“: zuerst schon gebuchtes Geld verbinden bzw. verrechnen (Summen in Einnahmen & Ausgaben bleiben gleich).
 *  Nur wenn danach noch etwas offen ist, nach ausdrücklicher Rückfrage eine neue Buchung (bar / ohne Kontoauszug). Gibt eine Meldung zurück. */
export async function alsBezahlt(r: Row): Promise<string> {
  const name = `${r.art} ${String(r.monat).slice(5)}/${String(r.monat).slice(0, 4)}`;
  const rest = await zahlungBuchen(r, undefined, { neu: false });
  if (rest < 0.005) return `${name} ist bezahlt: mit dem schon gebuchten Geld verbunden. Einnahmen & Ausgaben bleiben unverändert.`;
  const teil = Math.round((Number(r.betrag) - Number(r.bezahlt ?? 0) - rest) * 100) / 100;
  if (!window.confirm(`${teil > 0.005 ? `${eur(teil)} wurden mit schon gebuchtem Geld verrechnet. ` : ''}Für ${eur(rest)} (${name}) ist in Einnahmen & Ausgaben keine Zahlung gebucht.\n\n`
    + `Nur wenn das Geld wirklich bar oder ohne Kontoauszug eingegangen ist: neue Buchung über ${eur(rest)} anlegen? Das erhöht die Einnahmen und den Stand laut Buchungen.`))
    return teil > 0.005 ? `${eur(teil)} verrechnet, ${eur(rest)} bleiben offen.` : `Nichts gebucht. ${name} bleibt offen.`;
  await zahlungBuchen(r);
  return `${name}: ${eur(rest)} bar / ohne Kontoauszug gebucht.`;
}
/** Gewählter Zeitraum je Liegenschaft merken, damit die Seite nach einer Buchung (neu geladen) nicht aufs aktuelle Jahr zurückspringt */
const zeitraumSchluessel = (o: number | '') => `nano-sollstellungen-zeitraum-${o === '' ? 'alle' : o}`;
const MONAT = /^\d{4}-\d{2}$/;
function zeitraumLesen(o: number | ''): { von: string; bis: string } {
  const j = new Date().getFullYear();
  try {
    const v = JSON.parse(localStorage.getItem(zeitraumSchluessel(o)) ?? 'null');
    if (v && MONAT.test(v.von) && MONAT.test(v.bis)) return { von: v.von, bis: v.bis };
  } catch { /* ohne Speicher: aktuelles Jahr */ }
  return { von: `${j}-01`, bis: `${j}-12` };
}
function zeitraumMerken(o: number | '', von: string, bis: string) {
  try { localStorage.setItem(zeitraumSchluessel(o), JSON.stringify({ von, bis })); } catch { /* nur für diese Sitzung */ }
}
export const STATUS_KLASSE: Record<string, string> = { bezahlt: 'aktiv', erwartet: 'erwartet', 'fällig': 'faellig', mahnen: 'mahnen', gemahnt: 'gemahnt' };

export function SollstellungenPage() {
  const fix = useObjektKontext();
  const [objekt, setObjekt] = useState<number | ''>(fix?.id ?? '');
  const [von, setVonRoh] = useState(() => zeitraumLesen(fix?.id ?? '').von);
  const [bis, setBisRoh] = useState(() => zeitraumLesen(fix?.id ?? '').bis);
  const setVon = (v: string) => { setVonRoh(v); zeitraumMerken(objekt, v, bis); };
  const setBis = (b: string) => { setBisRoh(b); zeitraumMerken(objekt, von, b); };
  const objektWaehlen = (o: number | '') => { const z = zeitraumLesen(o); setObjekt(o); setVonRoh(z.von); setBisRoh(z.bis); };
  const [objekte, setObjekte] = useState<Row[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [info, setInfo] = useState('');
  const [neu, setNeu] = useState<Row | null>(null);
  const [grenze, setGrenze] = useState(14);
  const [wahl, setWahl] = useState<Set<number>>(new Set());
  const [sicher, setSicher] = useState(false);
  const [pdfMenue, setPdfMenue] = useState(false);
  const [abw, setAbw] = useState<Abweichung[]>([]);
  const [konfl, setKonfl] = useState<KontoKonflikt[]>([]);
  const [monatFuer, setMonatFuer] = useState<number | null>(null);   // Hausgeld-Zahlung, für die gerade der Monat gewählt wird
  const [monatWahl, setMonatWahl] = useState<string[]>([]);

  useEffect(() => { db.select('SELECT id, name FROM objekte ORDER BY name').then(setObjekte); mahnenAbTage().then(setGrenze); }, []);
  const load = async () => {
    // Zahlungen aus der Transaktionsliste automatisch mit ihren Posten verbinden (und doppelte Handbuchungen entfernen)
    const v = await loseZahlungenVerbinden(objekt === '' ? null : Number(objekt)).catch(() => null);
    if (v && (v.verbunden || v.doppelt)) setInfo(verbindenText(v));
    const w = [`substr(s.monat, 1, 7) BETWEEN $1 AND $2`];
    if (objekt !== '') w.push(`o.id = ${Number(objekt)}`);
    const r = await db.select(`SELECT * FROM (${OP_SQL} WHERE ${w.join(' AND ')}) ORDER BY monat, objekt, einheit_lfd, einheit, art`, [von, bis]);
    setRows(r);
    setAbw(await abweichungen(objekt === '' ? null : Number(objekt), von, bis).catch(() => []));
    setKonfl(await kontoKonflikte(objekt === '' ? null : Number(objekt), von, bis).catch(() => []));
    const da = new Set(r.map((x) => Number(x.id)));
    setWahl((alt) => new Set([...alt].filter((id) => da.has(id))));
  };
  useEffect(() => { load(); }, [von, bis, objekt]);

  async function erzeugen() {
    if (von > bis) { setInfo('„Von“ muss vor „bis“ liegen.'); return; }
    const n = await sollStellen(bis, { von, objektId: objekt === '' ? undefined : Number(objekt) });
    // Zahlungen, deren Posten vorher gelöscht wurde, gleich wieder mit dem neuen Posten verbinden
    const v = await loseZahlungenVerbinden(objekt === '' ? null : Number(objekt));
    setInfo([n ? `${n} Posten aus den Stammdaten (Mietverträge, Hausgeld) angelegt.` : 'Für diesen Zeitraum ist schon alles angelegt.', verbindenText(v)].filter(Boolean).join(' '));
    load();
  }
  async function aendern(r: Row, feld: 'betrag' | 'faellig', wert: string) {
    const v = feld === 'betrag' ? zahl(wert) : wert;
    if ((feld === 'betrag' && !v) || v === r[feld]) return;
    await update('sollstellungen', r.id, { [feld]: v }); load();
  }
  const loeschText = (x: Awaited<ReturnType<typeof postenLoeschen>>) =>
    (x.geloescht === 1 ? '1 Posten gelöscht.' : `${x.geloescht} Posten gelöscht.`)
    + (x.geloest ? ` ${x.geloest === 1 ? '1 Zahlung wurde' : `${x.geloest} Zahlungen wurden`} vom Posten gelöst und ${x.geloest === 1 ? 'kann' : 'können'} neu zugeordnet werden (Zahlungen ohne Posten).` : '')
    + (x.gesperrt.length ? ` ${x.gesperrt.length} nicht gelöscht: ${[...new Set(x.gesperrt.map((g) => sperrText(g.grund)))].join(' ')}` : '');
  async function loeschen(r: Row) {
    if (r.bezahlt > 0.005 && !window.confirm(`Auf diesen Posten sind ${eur(r.bezahlt)} gebucht. Die Zahlung bleibt in der Buchhaltung und wird vom Posten gelöst. Posten löschen?`)) return;
    try { setInfo(loeschText(await postenLoeschen([Number(r.id)]))); } catch (e) { setInfo(String((e as Error)?.message ?? e)); }
    load();
  }

  const umschalten = (ids: number[], an: boolean) => { setSicher(false); setWahl((alt) => { const n = new Set(alt); ids.forEach((id) => (an ? n.add(id) : n.delete(id))); return n; }); };
  async function mehrereLoeschen() {
    if (!sicher) { setSicher(true); return; }
    try {
      const x = await postenLoeschen([...wahl]);
      setInfo(loeschText(x));
      setWahl(new Set(x.gesperrt.map((g) => g.id)));
    } catch (e) { setInfo(String((e as Error)?.message ?? e)); }
    setSicher(false); load();
  }

  /** Zahlungen ohne Posten auf die offenen Posten ihrer Einheit verteilen */
  async function abwVerteilen(ids: number[], monate?: string[]) {
    const texte: string[] = [];
    let n = 0;
    setMonatFuer(null); setMonatWahl([]);
    for (const id of ids) {
      try {
        const v = await handzahlungAufPosten(id, monate);
        if (v && !v.keinPosten) { n++; if (ids.length === 1) texte.push(handzahlungText(v)); }
      } catch (e) { texte.push(String((e as Error)?.message ?? e)); }
    }
    setInfo(ids.length === 1 ? (texte.join(' ') || 'Für diese Zahlung gibt es keinen offenen Posten, oder das Jahr ist abgeschlossen.')
      : `${n} von ${ids.length} Zahlungen mit den Sollstellungen verbunden.${n < ids.length ? ' Der Rest hat keinen offenen Posten oder liegt in einem abgeschlossenen Jahr.' : ''}`);
    load();
  }

  // Einheiten im angezeigten Zeitraum (für die Zahlungsliste als PDF)
  const einheiten = useMemo(() => {
    const m = new Map<number, { id: number; name: string; objekt: string; objektId: number; lfd: number }>();
    for (const r of rows) if (!m.has(Number(r.einheit_id))) m.set(Number(r.einheit_id), { id: Number(r.einheit_id), name: String(r.einheit ?? ''), objekt: String(r.objekt ?? ''), objektId: Number(r.objekt_id), lfd: Number(r.einheit_lfd ?? 0) });
    return [...m.values()].sort((a, b) => a.objekt.localeCompare(b.objekt, 'de') || a.lfd - b.lfd || a.name.localeCompare(b.name, 'de', { numeric: true }));
  }, [rows]);

  async function zahlungsliste(einheitId?: number) {
    setPdfMenue(false);
    try {
      const wahlE = einheiten.filter((e) => einheitId === undefined || e.id === einheitId);
      if (!wahlE.length) { setInfo('Im Zeitraum gibt es keine Sollstellungen für eine Zahlungsliste.'); return; }
      const ids = rows.filter((r) => wahlE.some((e) => e.id === Number(r.einheit_id))).map((r) => Number(r.id));
      const zahlungen = ids.length ? await db.select(`SELECT sollstellung_id AS s, datum FROM buchungen WHERE sollstellung_id IN (${ids.join(',')}) ORDER BY datum`) : [];
      const daten = new Map<number, string[]>();
      for (const z of zahlungen) daten.set(Number(z.s), [...(daten.get(Number(z.s)) ?? []), String(z.datum).slice(0, 10)]);
      const reihe = (a: string) => ['Hausgeld', 'Rücklage', 'Kaltmiete', 'NK', 'HK', 'USt'].indexOf(a) + 1 || 99;
      const objektIds = [...new Set(wahlE.map((e) => e.objektId))];
      const o = objektIds.length === 1 ? (await db.select('SELECT name, strasse, plz, ort FROM objekte WHERE id = $1', [objektIds[0]]))[0] : null;
      const name = o?.name ?? 'Alle Liegenschaften';
      const zeitraum = von === bis ? monatName(von) : `${monatName(von)} bis ${monatName(bis)}`;
      const bytes = await zahlungslistePdf({
        objekt: name, adresse: o ? [o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') : undefined, zeitraum,
        einheiten: wahlE.map((e) => ({ name: e.name, objekt: e.objekt, posten: rows.filter((r) => Number(r.einheit_id) === e.id)
          .sort((a, b) => String(a.monat).localeCompare(String(b.monat)) || reihe(a.art) - reihe(b.art) || String(a.art).localeCompare(String(b.art)))
          .map((r): ZahlPosten => ({ einheit: e.name, objekt: e.objekt, schuldner: r.schuldner, monat: String(r.monat), art: String(r.art), faellig: r.faellig, betrag: Number(r.betrag) || 0, bezahlt: Number(r.bezahlt) || 0, zahldaten: daten.get(Number(r.id)) ?? [] })) })),
      });
      const zr = von === bis ? von : `${von} bis ${bis}`;
      const datei = `Zahlungsliste ${name} ${wahlE.length === 1 ? wahlE[0].name + ' ' : ''}${zr}.pdf`;
      const ordner = o ? [o.name, 'Zahlungslisten'] : ['Berichte'];
      oeffnen(await speichern(bytes, datei, wahlE.length === 1 ? { bezug: 'Einheit', bezugId: wahlE[0].id, ordner } : { bezug: 'Objekt', bezugId: objektIds[0] ?? 0, ordner }));
      setInfo(`Zahlungsliste erstellt: ${datei}`);
    } catch (e) { setInfo(String((e as Error)?.message ?? e)); }
  }

  const monate = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) { const k = String(r.monat).slice(0, 7); m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.entries()];
  }, [rows]);
  const summe = rows.reduce((a, r) => a + r.betrag, 0), bezahlt = rows.reduce((a, r) => a + Math.min(r.bezahlt, r.betrag), 0);

  return (
    <>
      <div className="page-head"><h1 className="title-ico"><CalendarRange size={26} />Sollstellungen</h1>
        <p className="muted">Monatlich zu zahlende Beträge je Einheit. Aus den Stammdaten (Mietverträge, Hausgeld) erzeugen und bei Bedarf einzeln anpassen.</p></div>
      <section className="card row">
        {!fix && <select style={{ width: 240 }} value={objekt} onChange={(e) => objektWaehlen(e.target.value ? Number(e.target.value) : '')}>
          <option value="">Alle Liegenschaften</option>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>}
        <label className="inline">Zeitraum von <MonatWahl value={von} onChange={setVon} /></label>
        <label className="inline">bis <MonatWahl value={bis} onChange={setBis} /></label>
        <button className="primary" onClick={erzeugen}>Aus Stammdaten erzeugen</button>
        <span className="grow" />
        <span className="ol-menue pdf-menue">
          <button onClick={() => setPdfMenue(!pdfMenue)} aria-expanded={pdfMenue} disabled={!einheiten.length} title="Genaue Liste der Zahlungen je Einheit im gewählten Zeitraum"><Download size={16} />Zahlungsliste PDF ▾</button>
          {pdfMenue && <span className="ol-pop" onMouseLeave={() => setPdfMenue(false)}>
            <button onClick={() => zahlungsliste()}><b>Alle Einheiten</b></button>
            {einheiten.map((e) => <button key={e.id} onClick={() => zahlungsliste(e.id)}>{!fix && objekt === '' ? `${e.objekt} · ` : ''}{e.name}</button>)}
          </span>}
        </span>
        <button onClick={() => setNeu({ monat: heute().slice(0, 7), art: 'Kaltmiete' })} disabled={objekt === ''} title={objekt === '' ? 'Bitte zuerst eine Liegenschaft wählen' : ''}><Plus size={16} />Posten hinzufügen</button>
      </section>
      {info && <p className="info">{info}</p>}
      {wahl.size > 0 && (
        <div className="auswahl-leiste">
          <b>{wahl.size} ausgewählt</b>
          <span className="muted small">· zusammen {eur(rows.filter((r) => wahl.has(Number(r.id))).reduce((a, r) => a + r.betrag, 0))}</span>
          <span className="grow" />
          <button onClick={() => { setWahl(new Set()); setSicher(false); }}>Auswahl aufheben</button>
          <button className="danger" onClick={mehrereLoeschen}><Trash2 size={15} />{sicher ? `Wirklich ${wahl.size} Posten löschen?` : 'Ausgewählte löschen'}</button>
        </div>)}
      <div className="kpis">
        <div className="kpi"><span>Soll im Zeitraum</span><b>{eur(summe)}</b><small>{rows.length} Posten</small></div>
        <div className="kpi"><span>Bezahlt</span><b className="pos">{eur(bezahlt)}</b></div>
        <div className="kpi"><span>Offen</span><b className={summe - bezahlt > 0.005 ? 'neg' : ''}>{eur(summe - bezahlt)}</b></div>
        <div className="kpi"><span>Monatlich (Ø)</span><b>{eur(monate.length ? summe / monate.length : 0)}</b></div>
      </div>
      {konfl.length > 0 && (
        <section className="card konto-konflikte">
          <div className="card-head"><h2>Konto passt nicht zum Posten</h2></div>
          <p className="muted small">Diese Zahlungen hängen an einem Posten einer anderen Art als ihr Konto (z. B. auf 1001 Nebenkosten gebucht, aber mit „Kaltmiete“ verbunden). Für Sollstellungen und Nebenkostenabrechnung zählt der Posten. Gehört die Zahlung zu einem anderen Posten, hängst du sie um (der alte ist danach wieder offen). Stimmt der Posten und nur das Konto ist falsch, änderst du das Konto.</p>
          <div className="tablewrap"><table className="list">
            <thead><tr><th>Datum</th><th>Einheit</th><th>Konto</th><th>Text</th><th className="num">Betrag</th><th>Hängt an</th><th>Passend</th><th /></tr></thead>
            <tbody>{konfl.map((k) => (
              <tr key={k.id}>
                <td className="nowrap">{k.datum.split('-').reverse().join('.')}</td>
                <td>{k.einheit}</td>
                <td className="small">{k.konto}</td>
                <td className="small">{k.text || <span className="muted">–</span>}</td>
                <td className="num">{eur(k.betrag)}</td>
                <td><span className="pill st-mahnen">{k.alt}</span></td>
                <td>{k.ziel ?? <span className="muted">kein Posten</span>}</td>
                <td className="actions">
                  {k.ziel && <button className="link" title={k.zielOffen < k.betrag - 0.005 ? `${k.ziel} ist schon (fast) bezahlt: danach stünden dort ${eur(k.betrag - Math.max(0, k.zielOffen))} mehr gezahlt` : `${k.alt} ist danach wieder offen`} onClick={async () => { try { setInfo(await aufPassendenPosten(k.id)); } catch (e) { setInfo(String((e as Error)?.message ?? e)); } load(); }}>Auf {k.ziel} umhängen{k.zielOffen < k.betrag - 0.005 && <span className="small posten-mehr"> (dann {eur(k.betrag - Math.max(0, k.zielOffen))} mehr gezahlt)</span>}</button>}
                  {k.altKonto && <button className="link" title={`Die Zahlung bleibt bei ${k.alt}, nur das Konto wird korrigiert`} onClick={async () => { try { setInfo(await kontoAnPostenAnpassen(k.id)); } catch (e) { setInfo(String((e as Error)?.message ?? e)); } load(); }}>Konto auf {k.altKonto.split(' ')[0]} ändern</button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        </section>)}
      {abw.length > 0 && (
        <section className="card abweichungen">
          <div className="card-head"><h2>Abweichungen: Zahlungen ohne Posten</h2>
            {abw.some((a) => a.offen > 0.005 && !a.hausgeld) && <button className="primary small-btn" onClick={() => abwVerteilen(abw.filter((a) => a.offen > 0.005 && !a.hausgeld).map((a) => a.id))}>{abw.some((a) => a.hausgeld) ? 'Alle Mieten auf offene Posten verteilen' : 'Alle auf offene Posten verteilen'}</button>}</div>
          <p className="muted small">Diese Zahlungen sind auf ein Miet- oder Hausgeldkonto einer Einheit gebucht, hängen aber an keiner Sollstellung. Sie zählen deshalb oben nicht als bezahlt. Miete und Hausgeld ordnest du selbst einem Monat zu, es wird nie automatisch verteilt.</p>
          <div className="tablewrap"><table className="list">
            <thead><tr><th>Datum</th><th>Einheit</th><th>Konto</th><th>Text</th><th className="num">Betrag</th><th>Abweichung</th><th /></tr></thead>
            <tbody>{abw.map((a) => (<Fragment key={a.id}>
              <tr>
                <td className="nowrap">{a.datum.split('-').reverse().join('.')}</td>
                <td>{a.einheit}</td>
                <td className="small">{a.konto}</td>
                <td className="small">{a.text || <span className="muted">–</span>}{a.bank ? '' : <span className="muted"> · ohne Kontoumsatz</span>}</td>
                <td className="num">{eur(a.betrag)}</td>
                <td><span className={'pill ' + (a.offen > 0.005 ? 'st-faellig' : 'st-mahnen')}>{a.grund}</span></td>
                <td className="actions">{a.offen > 0.005 && (a.hausgeld
                  ? <button className="link" onClick={() => { setMonatFuer(monatFuer === a.id ? null : a.id); setMonatWahl([]); }}>Monat zuordnen</button>
                  : <button className="link" onClick={() => abwVerteilen([a.id])}>Auf Posten verteilen</button>)}</td>
              </tr>
              {monatFuer === a.id && <tr className="abw-monat"><td colSpan={7}>
                <HausgeldMonate einheitId={a.einheit_id} kontoNummer={a.nummer} wert={monatWahl} onChange={setMonatWahl} />
                <div className="row"><button className="primary small-btn" disabled={!monatWahl.length} onClick={() => abwVerteilen([a.id], monatWahl)}>Auf gewählte Monate buchen</button>
                  <button className="link" onClick={() => setMonatFuer(null)}>Abbrechen</button></div>
              </td></tr>}
            </Fragment>))}</tbody>
          </table></div>
        </section>)}
      {monate.length === 0 && <section className="card"><p className="muted">Keine Sollstellungen im Zeitraum. Klicke auf „Aus Stammdaten erzeugen“.</p></section>}
      {monate.map(([m, liste]) => {
        const s = liste.reduce((a, r) => a + r.betrag, 0);
        const ids = liste.map((r) => Number(r.id));
        const anz = ids.filter((id) => wahl.has(id)).length;
        return (
          <section key={m} className="card">
            <div className="card-head"><h2>{monatName(m)}</h2><span className="muted">monatlich zu zahlen <b>{eur(s)}</b></span></div>
            <div className="tablewrap"><table className="list">
              <thead><tr><th className="wahl"><input type="checkbox" title="Alle in diesem Monat auswählen" checked={anz === ids.length} ref={(el) => { if (el) el.indeterminate = anz > 0 && anz < ids.length; }} onChange={(e) => umschalten(ids, e.target.checked)} /></th><th>Einheit</th><th>Mieter / Eigentümer</th><th>Art</th><th>Fällig</th><th className="num">Betrag</th><th className="num">Bezahlt</th><th>Status</th><th /></tr></thead>
              <tbody>{liste.map((r) => {
                const st = postenStatus(r, grenze);
                return (
                  <tr key={r.id} className={wahl.has(Number(r.id)) ? 'gewaehlt' : ''}>
                    <td className="wahl"><input type="checkbox" checked={wahl.has(Number(r.id))} onChange={(e) => umschalten([Number(r.id)], e.target.checked)} /></td>
                    <td>{!fix && <span className="muted small">{r.objekt} · </span>}{r.einheit}</td>
                    <td>{r.schuldner || <span className="muted">–</span>}</td>
                    <td>{r.art}</td>
                    <td><DatumFeld className="cell" style={{ width: 140 }} defaultValue={r.faellig} onBlur={(e) => aendern(r, 'faellig', e.target.value)} /></td>
                    <td className="num"><span className="betrag-feld zelle"><input className="cell" inputMode="decimal" defaultValue={betragText(Number(r.betrag))} onFocus={(e) => { e.target.dataset.v = e.target.value; }} onChange={(e) => { const t = betragTippen(e, e.target.dataset.v ?? ''); e.target.value = t; e.target.dataset.v = t; }} onPaste={(e) => { const t = betragEinfuegen(e); if (t !== null) { e.currentTarget.value = t; e.currentTarget.dataset.v = t; } }} onBlur={(e) => { const n = betragZahl(e.target.value); if (n !== null) e.target.value = betragText(n); aendern(r, 'betrag', e.target.value); }} /><span className="betrag-eur">€</span></span></td>
                    <td className="num">{eur(r.bezahlt)}{r.bezahlt > 0.005 && r.betrag - r.bezahlt > 0.005 && <div className="small neg posten-weniger">{eur(r.betrag - r.bezahlt)} zu wenig gezahlt</div>}{r.bezahlt - r.betrag > 0.005 && <div className="small posten-mehr">{eur(r.bezahlt - r.betrag)} mehr gezahlt</div>}</td>
                    <td><span className={'pill st-' + STATUS_KLASSE[st]}>{st}</span></td>
                    <td className="actions">
                      {st !== 'bezahlt' && <button className="link" onClick={async () => { try { setInfo(await alsBezahlt(r)); } catch (e) { setInfo(String((e as Error)?.message ?? e)); } load(); }}>Als bezahlt buchen</button>}
                      <button className="icon-btn" title="Posten löschen" onClick={() => loeschen(r)}><Trash2 size={15} /></button>
                    </td>
                  </tr>);
              })}</tbody>
            </table></div>
          </section>);
      })}
      {neu && objekt !== '' && <SollstellungNeu objektId={Number(objekt)} onClose={() => setNeu(null)} onSaved={(t) => { setNeu(null); setInfo(t); load(); }} />}
    </>
  );
}

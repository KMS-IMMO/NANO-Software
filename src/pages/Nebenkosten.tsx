// Nebenkostenabrechnung je Objekt und Kalenderjahr (Mietverwaltung und vermietete WEG-Einheiten).
import { ZaehlerstaendeKnopf } from '../components/Zaehlerstaende';
import { BetragFeld, MengeFeld } from '../components/BetragFeld';
import { MASSEINHEITEN } from '../components/SchluesselWahl';
import { betragZahl } from '../lib/betrag';
import { useEffect, useState } from 'react';
import { db, type Row } from '../db';
import { wid } from '../db/labels';
import { AbrechnungsUebersicht } from '../components/AbrechnungsUebersicht';
import { SchluesselWahl, schluesselText } from '../components/SchluesselWahl';
import { AbschlussKarte } from '../components/AbschlussKarte';
import { AbschlussListe } from '../components/AbschlussListe';
import { useObjektKontext } from '../logic/objektKontext';
import { eur, farbe, num, datum } from '../components/EntityTable';
import { direktHinweis, eigeneSchluessel, nichtVerteilteKosten, tageImJahr, zeileTeile, type Position, type Schluessel } from '../logic/verteilung';
import { loseZahlungenVerbinden, verbindenText } from '../logic/soll';
import { HEIZ_HINWEIS, HEIZ_KONTO, heizkostenOhneMessung, nkBerechnen, type NkErgebnis } from '../logic/nebenkosten';
import { Brief, GRUEN, ROT, absender, dDatum, geld } from '../lib/pdf';
import { mieterStand, type MieterStand } from '../logic/zahlungsstand';
import { vorauszahlungSoll } from '../logic/nebenkosten';
import { oeffnen, speichern } from '../lib/dateien';
import { JahrWahl } from '../components/DatumFeld';
import { RueckgaengigKnoepfe, useRueckgaengig } from '../components/Rueckgaengig';

const einheitText: Record<string, string> = { Fläche: 'm²', MEA: 'MEA', Einheiten: 'Einh.', Personen: 'Pers.-Tage', Verbrauch: 'Verbr.', Messdienst: '€ lt. Messdienst', Direkt: '€', Summe: '€' };
const basisFmt = (s: Schluessel, v: number) => (s === 'Personen' ? num(v, 0) : s === 'Einheiten' ? num(v, 3) : num(v, 2));

export function NebenkostenPage() {
  const fix = useObjektKontext();
  const [objekte, setObjekte] = useState<Row[]>([]);
  const [objekt, setObjekt] = useState<number | ''>(fix?.id ?? '');
  const [jahr, setJahr] = useState(new Date().getFullYear() - 1);
  const [einheiten, setEinheiten] = useState<Row[]>([]);
  const [pos, setPos] = useState<Position[]>([]);
  const [erg, setErg] = useState<NkErgebnis[]>([]);
  const [heiz, setHeiz] = useState<Record<number, { heizkosten: string; warmwasser: string }>>({});
  const [verbr, setVerbr] = useState<Record<string, string>>({});
  /** Maßeinheit je Verbrauchskonto im Jahr (m³, kWh, € …), siehe Schlüssel „Verbrauch“ */
  const [masse, setMasse] = useState<Record<number, string>>({});
  const [info, setInfo] = useState('');
  const [, setBusy] = useState(false);
  const [zu, setZu] = useState<Row | null>(null);
  const [stand, setStand] = useState(0);
  const [eigene, setEigene] = useState<Set<number>>(new Set());
  const rueck = useRueckgaengig(objekt, jahr);

  useEffect(() => {
    db.select(`SELECT * FROM objekte ORDER BY verwaltungsart, name`).then((o) => { setObjekte(o); if (o.length && !fix) setObjekt(o[0].id); });
  }, []);

  async function laden() {
    if (objekt === '') return;
    const h = await db.select(`SELECT h.* FROM heizkosten_ergebnisse h JOIN einheiten e ON e.id = h.einheit_id WHERE e.objekt_id = $1 AND h.jahr = $2`, [objekt, jahr]);
    setHeiz(Object.fromEntries(h.map((x) => [x.einheit_id, { heizkosten: String(x.heizkosten ?? ''), warmwasser: String(x.warmwasser ?? '') }])));
    const v = await db.select(`SELECT v.* FROM verbrauch v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = $1 AND v.jahr = $2`, [objekt, jahr]);
    setVerbr(Object.fromEntries(v.map((x) => [`${x.einheit_id}-${x.buchungskonto_id}`, String(x.menge).replace('.', ',')])));
    const me = await db.select('SELECT buchungskonto_id, masseinheit FROM objekt_schluessel_jahr WHERE objekt_id = $1 AND jahr = $2 AND masseinheit IS NOT NULL', [objekt, jahr]);
    setMasse(Object.fromEntries(me.map((x) => [Number(x.buchungskonto_id), String(x.masseinheit)])));
    await rechnen();
  }
  useEffect(() => { if (jahr >= 1900 && jahr <= 2200) laden(); }, [objekt, jahr]);

  async function rechnen() {
    if (objekt === '') return;
    await rueck.merken();   // Änderung seit der letzten Berechnung als Schritt für „Rückgängig“ merken
    // Zahlungen aus der Transaktionsliste automatisch mit ihren Posten verbinden, damit sie als Vorauszahlung zählen
    const v = await loseZahlungenVerbinden(Number(objekt)).catch(() => null);
    if (v && (v.verbunden || v.doppelt)) setInfo(verbindenText(v));
    const r = await nkBerechnen(Number(objekt), jahr);
    setEigene(await eigeneSchluessel(Number(objekt), jahr));
    setEinheiten(r.einheiten); setPos(r.positionen); setErg(r.erg);
  }

  async function eingabenSpeichern() {
    for (const [eid, x] of Object.entries(heiz)) {
      if (x.heizkosten === '' && x.warmwasser === '') { await db.execute('DELETE FROM heizkosten_ergebnisse WHERE einheit_id = $1 AND jahr = $2', [Number(eid), jahr]); continue; }
      await db.execute(`INSERT INTO heizkosten_ergebnisse (einheit_id, jahr, heizkosten, warmwasser) VALUES ($1, $2, $3, $4)
        ON CONFLICT (einheit_id, jahr) DO UPDATE SET heizkosten = excluded.heizkosten, warmwasser = excluded.warmwasser`,
        [Number(eid), jahr, zahl(x.heizkosten), zahl(x.warmwasser)]);
    }
    for (const [k, m] of Object.entries(verbr)) {
      const [eid, kid] = k.split('-').map(Number);
      if (m === '') await db.execute('DELETE FROM verbrauch WHERE einheit_id = $1 AND jahr = $2 AND buchungskonto_id = $3', [eid, jahr, kid]);
      else await db.execute(`INSERT INTO verbrauch (einheit_id, jahr, buchungskonto_id, menge) VALUES ($1, $2, $3, $4)
        ON CONFLICT (einheit_id, jahr, buchungskonto_id) DO UPDATE SET menge = excluded.menge`, [eid, jahr, kid, zahl(m)]);
    }
    setInfo('Eingaben gespeichert und neu berechnet.'); setStand((x) => x + 1);
    await rechnen();
  }

  /** Alle Mieter-Abrechnungen in einem PDF (Vorschau) */
  async function vorschauPdf(entwurf: boolean): Promise<Uint8Array> {
    const o = objekte.find((x) => x.id === objekt)!;
    const b = new Brief(await absender());
    for (const r of erg.filter((x) => x.nutzer.art === 'Mieter')) abrechnungPdf(b.neuerBrief(), o, jahr, r, await vermieter(r.einheit.id, jahr), await mieterAnschrift(r.nutzer.person_id, o, r.nutzer.name), await standFuer(r, jahr));
    return (entwurf ? b.entwurf() : b).bytes();
  }

  async function pdfs() {
    setBusy(true);
    try {
      const o = objekte.find((x) => x.id === objekt)!;
      const abs = await absender();
      let n = 0, letzter = '';
      for (const r of erg.filter((x) => x.nutzer.art === 'Mieter')) {
        letzter = await speichern(abrechnungPdf(new Brief(abs), o, jahr, r, await vermieter(r.einheit.id, jahr), await mieterAnschrift(r.nutzer.person_id, o, r.nutzer.name), await standFuer(r, jahr)).seitenzahlen().bytes(), `NK-Abrechnung ${jahr} ${r.einheit.nummer} ${r.nutzer.name}.pdf`,
          { bezug: 'Objekt', bezugId: o.id, ordner: [o.name, 'Nebenkostenabrechnungen', String(jahr)] });
        n++;
      }
      setInfo(`${n} Abrechnungen erstellt und abgelegt unter ${o.name}/Nebenkostenabrechnungen/${jahr}.`);
      if (n === 1) oeffnen(letzter);
    } catch (e: any) { setInfo('Fehler: ' + (e?.message ?? e)); } finally { setBusy(false); }
  }

  async function buchen() {
    let n = 0;
    // Zahlt der Mieter an den Eigentümer, rechnet der Eigentümer das Ergebnis mit ihm ab: kein offener Posten bei uns
    for (const r of erg.filter((x) => x.nutzer.art === 'Mieter' && !x.ueberEigentuemer && Math.abs(x.saldo) > 0.005)) {
      const f = new Date(); f.setDate(f.getDate() + 30);
      const res = await db.execute(`INSERT OR IGNORE INTO sollstellungen (vertrag_id, einheit_id, person_id, monat, art, betrag, faellig)
        VALUES ($1, $2, $3, $4, 'NK-Abrechnung', $5, $6)`, [r.nutzer.vertrag_id ?? null, r.nutzer.einheit_id, r.nutzer.person_id, `${jahr}-NK`, r.saldo, f.toISOString().slice(0, 10)]);
      n += res.rowsAffected;
    }
    await db.execute(`INSERT INTO abrechnungen (objekt_id, art, jahr, status) VALUES ($1, 'Nebenkosten', $2, 'Gebucht')`, [objekt, jahr]);
    const ueber = erg.filter((x) => x.ueberEigentuemer).length;
    setInfo((n ? `${n} Nachzahlungen/Guthaben als offene Posten gebucht (fällig in 30 Tagen).` : 'Keine neuen offenen Posten.') +
      (ueber ? ` ${ueber} Mieter zahlen an ihren Eigentümer, deren Ergebnis wird dort verrechnet und nicht bei uns gebucht.` : ''));
  }

  const kosten = pos.reduce((a, p) => a + p.betrag, 0);
  const verbrauchsKonten = pos.filter((p) => p.schluessel === 'Verbrauch' || p.schluessel === 'Summe');
  const summenAbweichung = pos.filter((p) => p.schluessel === 'Summe').map((p) => ({ p, s: einheiten.reduce((a, e) => a + zahl(verbr[`${e.id}-${p.konto_id}`] ?? '0'), 0) }))
    .filter((x) => Math.abs(x.s - x.p.betrag) > 0.005);
  const mieter = erg.filter((r) => r.nutzer.art === 'Mieter');
  const leer = erg.filter((r) => r.nutzer.art === 'Leerstand');
  const weg = objekte.find((x) => x.id === objekt)?.verwaltungsart === 'WEG';
  const oAkt = objekte.find((x) => x.id === objekt);
  const werteFehlen = [...pos.filter((p) => p.schluessel === 'Verbrauch' && !einheiten.some((e) => zahl(verbr[`${e.id}-${p.konto_id}`] ?? '') > 0)),
    ...summenAbweichung.map((x) => x.p)].map((p) => `${p.nummer} ${p.name}`);
  // Kosten, die mangels Werten (Verbrauch, Messdienst, Personen) bei niemandem ankommen
  const nichtVerteilt = nichtVerteilteKosten(pos, erg);
  // Heizkostenverordnung: verbrauchsabhängig (Messdienst oder Verbrauch); ein für die Liegenschaft bewusst gewählter Schlüssel gilt als Ausnahme
  const heizFehlt = heizkostenOhneMessung(pos, eigene);

  // Einheit der Verbrauchswerte: gespeicherte Maßeinheit, beim Heizkosten-Konto (Abschlag/Abrechnung in Euro) sonst €
  const masseVon = (p: Position) => masse[p.konto_id] ?? (p.nummer === HEIZ_KONTO ? '€' : '');
  async function masseSetzen(p: Position, m: string) {
    await db.execute(`INSERT INTO objekt_schluessel_jahr (objekt_id, jahr, buchungskonto_id, schluessel, masseinheit) VALUES ($1, $2, $3, 'Verbrauch', $4)
      ON CONFLICT (objekt_id, jahr, buchungskonto_id) DO UPDATE SET masseinheit = excluded.masseinheit`, [objekt, jahr, p.konto_id, m || null]);
    setMasse({ ...masse, [p.konto_id]: m });
  }
  return (
    <>
      <div className="page-head"><h1>Nebenkostenabrechnung</h1><p className="muted">Kalenderjahr, Umlage nach den Schlüsseln des Objekts, Leerstand trägt der Eigentümer</p></div>
      <section className="card row">
        {!fix && <select style={{ width: 300 }} value={objekt} onChange={(e) => setObjekt(Number(e.target.value))}>
          {objekte.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.verwaltungsart})</option>)}
        </select>}
        <label className="inline">Jahr <JahrWahl value={jahr} onChange={setJahr} /></label>
        <span className="muted small">01.01.{jahr} bis 31.12.{jahr} · {tageImJahr(jahr)} Tage</span>
      </section>
      {info && <p className="info">{info}</p>}
      {objekt !== '' && <AbschlussListe objekt={Number(objekt)} art="Nebenkosten" jahr={jahr} stand={stand} onJahr={setJahr}
        onGeloescht={(j, t) => { setJahr(j); setInfo(t); setStand((x) => x + 1); }} />}
      {objekt !== '' && oAkt && <AbschlussKarte objekt={Number(objekt)} jahr={jahr} art="Nebenkosten" stand={stand} ordner={[oAkt.name, 'Nebenkostenabrechnungen', String(jahr)]}
        extra={[
          { ok: mieter.length > 0, sperrt: true, text: 'Mieter mit Abrechnung im Jahr vorhanden' },
          { ok: !werteFehlen.length, sperrt: true, text: 'Werte für Verbrauch und manuelle Verteilung eingetragen', hinweis: werteFehlen.length ? `Fehlt bei: ${werteFehlen.join(', ')}` : undefined },
          { ok: !heizFehlt, sperrt: true, text: 'Heizkosten verbrauchsabhängig (Messdienst oder Verbrauch)', hinweis: heizFehlt ? HEIZ_HINWEIS : undefined },
          { ok: !nichtVerteilt.length, sperrt: true, text: 'Alle Kosten sind vollständig verteilt', hinweis: nichtVerteilt.length ? `Nicht verteilt: ${nichtVerteilt.map((x) => `${x.name} ${eur(x.rest)}`).join(', ')}` : undefined },
        ]}
        vorschau={vorschauPdf} ablegen={pdfs} buchen={buchen} buchenText="Ergebnis als offene Posten buchen"
        ergebnis={() => ({ kosten: Math.round(kosten * 100) / 100, saldo: Math.round(mieter.reduce((a, r) => a + r.saldo, 0) * 100) / 100, mieter: mieter.length })}
        onStatus={(a, t) => { setZu(a); if (t) setInfo(t); }} />}

      <div className="kpis">
        <div className="kpi"><span>Umlagefähige Kosten</span><b>{eur(kosten)}</b></div>
        <div className="kpi"><span>Vorauszahlungen{mieter.some((r) => r.ueberEigentuemer) ? ' (gezahlt bzw. laut Vertrag)' : ' (gezahlt)'}</span><b>{eur(mieter.reduce((a, r) => a + r.vz, 0))}</b></div>
        <div className="kpi"><span>Nachzahlungen − Guthaben</span><b className={farbe(mieter.reduce((a, r) => a + r.saldo, 0))}>{eur(mieter.reduce((a, r) => a + r.saldo, 0))}</b></div>
        {weg ? <div className="kpi"><span>Mieter in der Abrechnung</span><b>{mieter.length}</b><small>{einheiten.length - new Set(mieter.map((r) => r.einheit.id)).size} Einheiten nicht vermietet</small></div>
          : <div className="kpi"><span>Anteil Leerstand (Eigentümer)</span><b>{eur(leer.reduce((a, r) => a + r.summe, 0))}</b></div>}
      </div>

      <fieldset className="gesperrt" disabled={!!zu}>
      <section className="card">
        <div className="card-head"><h2>Eingaben je Einheit für {jahr}</h2><div className="row">
          <ZaehlerstaendeKnopf objekt={Number(objekt)} jahr={jahr} einheiten={einheiten} konten={pos.filter((p) => p.schluessel === 'Verbrauch').map((p) => ({ konto_id: p.konto_id, name: p.name }))}
            onSaved={() => { setInfo('Zählerstände gespeichert, Verbrauch übernommen und neu berechnet.'); setStand((x) => x + 1); laden(); }} />
          <button onClick={eingabenSpeichern}>Speichern und neu berechnen</button></div></div>
        <table className="list">
          <thead><tr><th>Einheit</th><th className="num">Fläche</th><th className="num">Heizkosten lt. Messdienst</th><th className="num">Warmwasser lt. Messdienst</th>
            {verbrauchsKonten.map((k) => <th key={k.konto_id} className="num">{k.schluessel === 'Summe' ? `Betrag € ${k.name}` : <>Verbrauch {k.name}
              <select className="einheit-wahl" title="Maßeinheit der Werte" value={masseVon(k)} onChange={(e) => masseSetzen(k, e.target.value)}>
                {!masseVon(k) && <option value="">Einheit …</option>}{MASSEINHEITEN.map((m) => <option key={m} value={m}>{m}</option>)}</select></>}</th>)}</tr></thead>
          <tbody>{einheiten.map((e) => (
            <tr key={e.id}>
              <td>{e.nummer}</td><td className="num nowrap">{e.flaeche != null && e.flaeche !== '' ? `${num(e.flaeche)} m²` : '–'}</td>
              {(['heizkosten', 'warmwasser'] as const).map((f) => (
                <td key={f} className="num"><BetragFeld zelle className="cell" placeholder="" value={heiz[e.id]?.[f] ?? ''}
                  onChange={(ev) => setHeiz({ ...heiz, [e.id]: { heizkosten: heiz[e.id]?.heizkosten ?? '', warmwasser: heiz[e.id]?.warmwasser ?? '', [f]: ev.target.value } })} /></td>
              ))}
              {verbrauchsKonten.map((k) => (
                <td key={k.konto_id} className="num">{k.schluessel === 'Summe'
                  ? <BetragFeld zelle className="cell" placeholder="" value={verbr[`${e.id}-${k.konto_id}`] ?? ''} onChange={(ev) => setVerbr({ ...verbr, [`${e.id}-${k.konto_id}`]: ev.target.value })} />
                  : masseVon(k) === '€'
                    ? <BetragFeld zelle className="cell" placeholder="" value={verbr[`${e.id}-${k.konto_id}`] ?? ''} onChange={(ev) => setVerbr({ ...verbr, [`${e.id}-${k.konto_id}`]: ev.target.value })} />
                    : <MengeFeld zelle className="cell" einheit={masseVon(k)} value={verbr[`${e.id}-${k.konto_id}`] ?? ''}
                      onChange={(ev) => setVerbr({ ...verbr, [`${e.id}-${k.konto_id}`]: ev.target.value })} />}</td>
              ))}
            </tr>))}
          </tbody>
        </table>
        <p className="muted small">Sobald Messdienst-Werte eingetragen sind, wird Konto {HEIZ_KONTO} danach verteilt. Spalten für Verbrauch bzw. feste Beträge erscheinen für Konten mit Schlüssel „Verbrauch“ oder „Summe“.</p>
        {nichtVerteilt.length > 0 && <p className="warn">Nicht verteilt, weil Werte fehlen: {nichtVerteilt.map((x) => `${x.name} ${eur(x.rest)}`).join(', ')}. Bitte Verbrauch, Messdienst oder Personenzahl eintragen oder den Schlüssel ändern.</p>}
        {summenAbweichung.map(({ p, s }) => <p key={p.konto_id} className="warn">Schlüssel „Summe“ bei {p.name}: eingetragen {eur(s)}, Kosten laut Buchhaltung {eur(p.betrag)}. Bitte prüfen.</p>)}
      </section>
      </fieldset>

      {objekt !== '' && <AbrechnungsUebersicht objekt={Number(objekt)} jahr={jahr} pos={pos} titel={`Abrechnungsübersicht ${jahr}: umlagefähige Kosten`} nurUmlagefaehig
        verteilung={{ einheiten, jeEinheit: (k) => { const m: Record<number, number> = {}; for (const r of erg) for (const z of r.zeilen) if (z.pos.konto_id === k) m[r.nutzer.einheit_id] = (m[r.nutzer.einheit_id] ?? 0) + z.betrag; return m; } }}
        mitEinnahmen={!weg} einnahmeKonten={['1001', '1002']} einnahmenTitel="Vorauszahlungen der Mieter" nkEinheiten={weg ? einheiten : undefined}
        onChanged={zu ? undefined : (t) => { setInfo(t); setStand((x) => x + 1); laden(); }}
        schluessel={(p) => zu ? <>{schluesselText(p.schluessel)}</> : <SchluesselWahl objekt={Number(objekt)} jahr={jahr} p={p} onChanged={(t) => { setInfo(t); laden(); }} anteile={(k) => {
          const m: Record<number, number> = {};
          for (const r of erg) for (const z of r.zeilen) if (z.pos.konto_id === k) m[r.nutzer.einheit_id] = (m[r.nutzer.einheit_id] ?? 0) + z.betrag;
          return m; }} />} />}

      <section className="card">
        <div className="card-head"><h2>Ergebnis je Mieter</h2></div>
        {erg.length === 0 ? <p className="muted">Keine Nutzer im Jahr.</p> : (
          <table className="list">
            <thead><tr><th>Einheit</th><th>Nutzer</th><th>Zeitraum</th><th className="num">Kostenanteil</th><th className="num">Vorauszahlung</th><th className="num">Ergebnis</th><th className="num">§35a HDL / HWL</th></tr></thead>
            <tbody>{erg.filter((r) => !weg || r.nutzer.art === 'Mieter').map((r) => (
              <tr key={r.nutzer.key}>
                <td>{r.einheit.nummer}</td>
                <td>{r.nutzer.art === 'Leerstand' ? <span className="tag">{weg ? 'Eigentümer (selbst genutzt / nicht vermietet)' : 'Leerstand / nicht vermietet · Eigentümer'}</span>
                  : <>{r.nutzer.name}{r.ueberEigentuemer && <div className="muted small">zahlt an Eigentümer · Vorauszahlung laut Vertrag</div>}</>}</td>
                <td className="small">{datum(r.nutzer.von)} – {datum(r.nutzer.bis)} ({r.nutzer.tage} T.)</td>
                <td className="num">{eur(r.summe)}</td>
                <td className="num">{r.nutzer.art === 'Mieter' ? eur(r.vz) : ''}</td>
                <td className={'num ' + (r.saldo > 0 ? 'neg' : 'pos')}>{r.nutzer.art === 'Mieter' ? <b>{r.saldo > 0 ? 'Nachzahlung ' : 'Guthaben '}{eur(Math.abs(r.saldo))}</b> : ''}</td>
                <td className="num small">{eur(r.hdl)} / {eur(r.hwl)}</td>
              </tr>))}
            </tbody>
          </table>)}
        {weg && <p className="muted small">Hier steht nur, was die Mieter betrifft: umlagefähige Kosten und ihre Vorauszahlungen. Hausgeld, Erhaltungsrücklage und die Anteile selbst genutzter Einheiten gehören den Eigentümern und stehen nur in der Hausgeldabrechnung. Diese Abrechnung ändert an der Hausgeldabrechnung nichts. Kosten, die nur der Mieter einer Einheit trägt (z. B. Grundsteuer B laut Bescheid des Eigentümers), fügst du in der Abrechnungsübersicht mit „Gilt für: nur Mieter von …“ hinzu. Sie sind keine Buchung und erscheinen nicht in der Hausgeldabrechnung.</p>}
      </section>
      {objekt !== '' && oAkt && <AbschlussKarte unten objekt={Number(objekt)} jahr={jahr} art="Nebenkosten" stand={stand} ordner={[oAkt.name, 'Nebenkostenabrechnungen', String(jahr)]}
        extra={[
          { ok: mieter.length > 0, sperrt: true, text: 'Mieter mit Abrechnung im Jahr vorhanden' },
          { ok: !werteFehlen.length, sperrt: true, text: 'Werte für Verbrauch und manuelle Verteilung eingetragen', hinweis: werteFehlen.length ? `Fehlt bei: ${werteFehlen.join(', ')}` : undefined },
          { ok: !heizFehlt, sperrt: true, text: 'Heizkosten verbrauchsabhängig (Messdienst oder Verbrauch)', hinweis: heizFehlt ? HEIZ_HINWEIS : undefined },
          { ok: !nichtVerteilt.length, sperrt: true, text: 'Alle Kosten sind vollständig verteilt', hinweis: nichtVerteilt.length ? `Nicht verteilt: ${nichtVerteilt.map((x) => `${x.name} ${eur(x.rest)}`).join(', ')}` : undefined },
        ]}
        vorschau={vorschauPdf} ablegen={pdfs} buchen={buchen} buchenText="Ergebnis als offene Posten buchen"
        ergebnis={() => ({ kosten: Math.round(kosten * 100) / 100, saldo: Math.round(mieter.reduce((a, r) => a + r.saldo, 0) * 100) / 100, mieter: mieter.length })}
        onStatus={(a, t) => { setZu(a); if (t) setInfo(t); }} />}
      {objekt !== '' && <RueckgaengigKnoepfe r={rueck} gesperrt={!!zu} fertig={(t) => { setInfo(t); setStand((x) => x + 1); laden(); }} />}
    </>
  );
}

const zahl = (s: string) => betragZahl(s) ?? 0;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Eigentümer der Einheit am Jahresende (bei vermieteten WEG-Einheiten der Vermieter) */
/** Anschrift des Mieters: Anrede und Name, eigene Anschrift falls eingetragen, sonst die der Liegenschaft */
async function mieterAnschrift(personId: number | null, o: Row, ersatz: string): Promise<string[]> {
  const p: Row = personId ? (await db.select('SELECT * FROM personen WHERE id = $1', [personId]))[0] ?? {} : {};
  const name = [p.anrede === 'Firma' ? '' : p.anrede, p.titel, p.vorname, p.nachname].filter(Boolean).join(' ');
  const eigene = p.strasse && (p.plz || p.ort);
  return [p.firma, name || (p.firma ? '' : ersatz), eigene ? p.strasse : o.strasse, eigene ? [p.plz, p.ort].filter(Boolean).join(' ') : [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean);
}

async function vermieter(einheitId: number, jahr: number): Promise<string> {
  const p = (await db.select(`SELECT p.* FROM eigentum ei JOIN personen p ON p.id = ei.person_id WHERE ei.einheit_id = $1
    AND (ei.von IS NULL OR ei.von <= $2) ORDER BY ei.von DESC LIMIT 1`, [einheitId, `${jahr}-12-31`]))[0];
  return p ? [p.firma, [p.vorname, p.nachname].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';
}

/** Basis kurz und lesbar: ganze Zahlen ohne Nachkommastellen (z. B. „350 von 1.000 MEA“) */
const basisKurz = (s: Schluessel, v: number) => (Math.abs(v - Math.round(v)) < 0.0005 ? num(v, 0) : basisFmt(s, v));
const GRAU: [number, number, number] = [107, 111, 118];

/** Zahlungsstand des Mieters (Wunsch 16.12.2026): Soll der Vorauszahlungen laut Vertrag, offene Kaltmiete, Guthaben ohne Monat */
async function standFuer(r: NkErgebnis, jahr: number): Promise<MieterStand | undefined> {
  if (r.ueberEigentuemer || !r.nutzer.vertrag_id) return undefined;
  const v = (await db.select('SELECT * FROM mietvertraege WHERE id = $1', [r.nutzer.vertrag_id]))[0];
  if (!v) return undefined;
  const anp = await db.select('SELECT * FROM mietanpassungen WHERE vertrag_id = $1', [v.id]);
  return mieterStand(v.id, r.nutzer.einheit_id, jahr, vorauszahlungSoll(v, anp, jahr), r.vz);
}

function abrechnungPdf(b: Brief, o: Row, jahr: number, r: NkErgebnis, eigentuemer: string, anschrift?: string[], stand?: MieterStand): Brief {
  const nach = r.saldo > 0.005, gut = r.saldo < -0.005, farbe = nach ? ROT : gut ? GRUEN : [31, 35, 40] as [number, number, number];
  const ergebnisText = nach ? 'Ihre Nachzahlung' : gut ? 'Ihr Guthaben' : 'Ausgeglichen';
  const w = wid(o.objekt_nr, r.einheit.lfd_nr);
  b.kopf(anschrift ?? [r.nutzer.name, o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')], new Date().toISOString().slice(0, 10));
  b.betreff(`Betriebs- und Heizkostenabrechnung ${jahr}`);
  b.y -= 4;
  b.y += b.klein(`${o.name}, ${[o.strasse, [o.plz, o.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ')} · Einheit ${r.einheit.nummer}${w ? ` (W-ID ${w})` : ''}${r.einheit.flaeche ? `, ${num(r.einheit.flaeche)} m²` : ''}\n`
    + `Abrechnungszeitraum 01.01.${jahr} bis 31.12.${jahr} · Ihr Mietzeitraum ${dDatum(r.nutzer.von)} bis ${dDatum(r.nutzer.bis)} (${r.nutzer.tage} Tage)`, 20, b.y, 170, GRAU, 9) + 6;
  b.absatz(anrede(anschrift), 2);
  b.absatz(`hier ist Ihre Abrechnung der Betriebs- und Heizkosten für ${jahr}. Auf dieser Seite sehen Sie das Wichtigste auf einen Blick, darunter die Kosten im Einzelnen.`, 6);
  const an = eigentuemer ? `Ihren Vermieter (${eigentuemer})` : 'Ihren Vermieter';
  const er = eigentuemer ? `Ihr Vermieter (${eigentuemer})` : 'Ihr Vermieter';
  // Unterm Strich (Wunsch 16.12.2026): offene Kaltmiete und Guthaben ohne Monat mit dem Ergebnis zusammengerechnet, nichts doppelt
  const extra = stand ? r2(stand.mieteOffen - stand.guthaben) : 0, ende = r2(r.saldo + extra), mitStand = Math.abs(extra) > 0.005;
  b.ergebnisKasten({ titel: `Ihr Ergebnis ${jahr}`, art: ergebnisText, betrag: geld(Math.abs(r.saldo)), farbe,
    tunTitel: (mitStand ? ende <= 0.005 : gut) ? 'Was wir tun' : 'Was Sie tun müssen',
    tun: mitStand ? (ende > 0.005 ? `Wir verrechnen das Ergebnis mit Ihren offenen Zahlungen. Bitte überweisen Sie unterm Strich ${geld(ende)} innerhalb von 30 Tagen.`
      : ende < -0.005 ? `Wir verrechnen das Ergebnis mit Ihren offenen Zahlungen und erstatten Ihnen unterm Strich ${geld(-ende)}. Sie müssen nichts tun.`
      : 'Nichts. Mit Ihren Zahlungen verrechnet ist alles ausgeglichen.') : nach ? (r.ueberEigentuemer ? `Bitte überweisen Sie den Betrag innerhalb von 30 Tagen an ${an}.` : 'Bitte überweisen Sie den Betrag innerhalb von 30 Tagen nach Erhalt dieser Abrechnung.')
      : gut ? (r.ueberEigentuemer ? `${er} erstattet Ihnen den Betrag oder verrechnet ihn mit der nächsten Miete. Sie müssen nichts tun.` : 'Wir erstatten Ihnen den Betrag oder verrechnen ihn mit der nächsten Miete. Sie müssen nichts tun.')
      : 'Nichts. Ihre Vorauszahlungen und Ihre Kosten sind gleich hoch.',
    ...((mitStand ? ende > 0.005 : nach) ? { klein: `Zweck: Nebenkostenabrechnung ${jahr} ${r.einheit.nummer}` } : {}) });
  b.abschnitt('So entsteht Ihr Ergebnis'); b.y += 2;
  b.rechnung([
    { text: `Ihre Kosten ${jahr}`, betrag: geld(r.summe), erklaerung: 'Ihr Anteil an den umlagefähigen Kosten des Hauses, einzeln aufgeführt auf der nächsten Seite' },
    { text: 'minus Ihre Vorauszahlungen', betrag: '− ' + geld(r.vz), erklaerung: r.ueberEigentuemer ? 'Ihre Nebenkosten-Vorauszahlungen laut Mietvertrag' : 'Ihre Nebenkosten-Vorauszahlungen im Mietzeitraum' },
    { text: nach ? '= Ihre Nachzahlung' : gut ? '= Ihr Guthaben' : '= Ergebnis', betrag: geld(Math.abs(r.saldo)),
      erklaerung: nach ? 'Die Vorauszahlungen haben nicht ganz gereicht.' : gut ? 'Sie haben mehr vorausgezahlt, als an Kosten angefallen ist.' : 'Vorauszahlungen und Kosten sind gleich.' },
  ], farbe);
  if (stand && mitStand) b.hinweisKasten(`Unterm Strich mit Ihren Zahlungen: ${ende > 0.005 ? 'Sie zahlen noch' : ende < -0.005 ? 'Sie erhalten' : 'ausgeglichen'}`,
    [`${nach ? 'Nachzahlung' : gut ? 'Guthaben' : 'Ergebnis'} aus dieser Abrechnung ${geld(Math.abs(r.saldo))}`,
      stand.mieteOffen > 0.005 ? `dazu noch offene Kaltmiete ${jahr} ${geld(stand.mieteOffen)}` : '',
      stand.guthaben > 0.005 ? `abzüglich Ihr Guthaben aus Mehrzahlungen ${geld(stand.guthaben)}` : ''].filter(Boolean).join(', ') + '. Einzelheiten unter „Ihr Zahlungsstand“ auf der nächsten Seite.', geld(Math.abs(ende)));
  b.klein('Auf der nächsten Seite: Ihre Kosten im Einzelnen, mit Verteilungsschlüssel und Ihrem Anteil.', 20, b.y, 170, GRAU, 8.8);
  // Direkt zugeordnete Kosten als eigene Zeile, nur der gemeinschaftliche Rest wird nach dem Schlüssel verteilt
  b.neueSeite();
  b.abschnitt('Ihre Kosten im Einzelnen');
  const body = r.zeilen.flatMap((z) => zeileTeile(z).teile).map((t) => { const z = t.zeile, s = z.pos.schluessel; return t.direkt
    ? [t.name, geld(t.gesamt), 'direkt', 'nur Ihre Wohnung', geld(t.betrag)]
    : [t.name, geld(t.gesamt), s === 'Messdienst' ? 'Messdienst' : s === 'Summe' ? 'Betrag' : s,
      s === 'Messdienst' ? 'laut Abrechnung Messdienst' : `${basisKurz(s, z.nutzerBasis)} von ${basisKurz(s, z.gesamtBasis)} ${einheitText[s] ?? ''}`.trim(), geld(t.betrag)]; });
  b.tabelle(['Kostenart', 'Gesamtkosten', 'Verteilt nach', 'Ihr Anteil', 'Ihre Kosten'], body,
    [[{ content: 'Summe Ihrer Kosten', colSpan: 4 }, geld(r.summe)]], 1);
  const hw = direktHinweis(r.zeilen, geld); if (hw) b.absatz(hw);
  // Ihr Zahlungsstand: Vorauszahlungen laut Vertrag gegen gezahlt (die Differenz steckt schon im Ergebnis), dazu was sonst offen ist
  if (stand) {
    const d = r2(stand.soll - stand.gezahlt);
    b.platz(Math.abs(extra) > 0.005 ? 105 : 50);
    b.abschnitt(`Ihr Zahlungsstand ${jahr}`); b.y += 2;
    b.tabelle(['Vorauszahlungen Nebenkosten', 'Betrag'], [
      ['Vorauszahlungen laut Mietvertrag (Soll)', geld(stand.soll)],
      ['Tatsächlich gezahlt', geld(stand.gezahlt)],
    ], [[d > 0.005 ? 'Weniger gezahlt (im Ergebnis oben enthalten)' : d < -0.005 ? 'Mehr gezahlt (im Ergebnis oben angerechnet)' : 'Vollständig gezahlt', geld(Math.abs(d))]]);
    if (Math.abs(extra) > 0.005) b.tabelle(['Unterm Strich', 'Betrag'], [
      [nach ? 'Nachzahlung aus dieser Abrechnung' : 'Guthaben aus dieser Abrechnung', geld(r.saldo)],
      ...(stand.mieteOffen > 0.005 ? [[`plus noch offene Kaltmiete ${jahr}`, geld(stand.mieteOffen)]] : []),
      ...(stand.guthaben > 0.005 ? [['minus Ihr Guthaben aus Mehrzahlungen (ohne Monat)', geld(-stand.guthaben)]] : []),
    ], [[ende > 0.005 ? 'Sie zahlen noch' : ende < -0.005 ? 'Sie erhalten' : 'Ausgeglichen', geld(Math.abs(ende))]]);
  }
  if (r.ueberEigentuemer) b.absatz('Diese Abrechnung erstellen wir im Auftrag Ihres Vermieters.');
  if (r.hdl || r.hwl || r.hbg) b.steuer35a(r, 'mieter');
  b.platz(14 + b.grussHoehe);   // Schlusssatz und Gruß zusammen, aber nicht mehr Platz als nötig
  b.absatz('Belege können nach Terminvereinbarung bei uns eingesehen werden. Einwendungen gegen diese Abrechnung sind innerhalb von zwölf Monaten nach Zugang mitzuteilen.');
  b.gruss();
  return b;
}

/** Briefanrede aus der Anschrift (zweite oder erste Zeile beginnt mit Herr/Frau) */
function anrede(anschrift?: string[]): string {
  const n = (anschrift ?? []).find((z) => /^(Herr|Frau)\s/.test(z));
  if (!n) return 'Sehr geehrte Damen und Herren,';
  const teile = n.split(/\s+/), nach = teile[teile.length - 1];
  const titel = teile.slice(1, -1).filter((x) => /\.$/.test(x)).join(' ');
  return teile[0] === 'Frau' ? `Sehr geehrte Frau ${[titel, nach].filter(Boolean).join(' ')},` : `Sehr geehrter Herr ${[titel, nach].filter(Boolean).join(' ')},`;
}

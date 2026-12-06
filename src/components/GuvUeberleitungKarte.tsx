// Überleitung GuV → Abrechnung: jede Differenz mit Betrag und Grund, aufklappbar bis zur einzelnen Buchung.
import { Fragment, useEffect, useState } from 'react';
import { ArrowRightLeft, ChevronDown, ChevronRight } from 'lucide-react';
import { datum, eur } from './EntityTable';
import { DATEN_EVENT } from '../db';
import { guvUeberleitung, type GuvUeberleitung, type UeTeil } from '../logic/guvUeberleitung';

function Teil({ titel, start, ende, t }: { titel: string; start: string; ende: string; t: UeTeil }) {
  const [auf, setAuf] = useState<Set<string>>(new Set());
  const um = (k: string) => { const n = new Set(auf); if (n.has(k)) n.delete(k); else n.add(k); setAuf(n); };
  return (
    <>
      <h3 className="sec">{titel}</h3>
      <table className="list ue-tabelle">
        <thead><tr><th>Schritt</th><th className="num">Betrag</th></tr></thead>
        <tbody>
          <tr className="sum"><td>{start}</td><td className="num">{eur(t.von)}</td></tr>
          {!t.gruende.length && <tr><td className="muted">Keine Differenz.</td><td /></tr>}
          {t.gruende.map((g) => (
            <Fragment key={g.schluessel}>
              <tr className={g.posten.length ? 'klick' : ''} onClick={() => g.posten.length && um(g.schluessel)}>
                <td>{g.posten.length ? (auf.has(g.schluessel) ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null} {g.text}
                  <span className={'ue-tag ' + g.art}>{g.art === 'klaeren' ? 'zu klären' : 'erwartet'}</span></td>
                <td className={'num ' + (g.betrag < 0 ? 'neg' : '')}>{g.betrag > 0 ? '+' : ''}{eur(g.betrag)}</td>
              </tr>
              {auf.has(g.schluessel) && g.posten.slice(0, 50).map((p, i) => (
                <tr key={i} className="ue-posten"><td>{[p.datum ? datum(p.datum) : '', p.text, p.konto !== p.text ? p.konto : ''].filter(Boolean).join(' · ')}</td>
                  <td className="num">{p.betrag > 0 ? '+' : ''}{eur(p.betrag)}</td></tr>))}
              {auf.has(g.schluessel) && g.posten.length > 50 && <tr className="ue-posten"><td colSpan={2}>und {g.posten.length - 50} weitere</td></tr>}
            </Fragment>))}
          {Math.abs(t.rest) >= 0.005 && <tr><td><b>Nicht erklärt</b></td><td className="num neg"><b>{eur(t.rest)}</b></td></tr>}
        </tbody>
        <tfoot><tr><td>{ende}</td><td className="num">{eur(t.nach)}</td></tr></tfoot>
      </table>
    </>
  );
}

export function GuvUeberleitungAnsicht({ u }: { u: GuvUeberleitung }) {
  const rest = Math.abs(u.ausgaben.rest) + Math.abs(u.einnahmen.rest);
  return (
    <>
      <div className="kpis">
        <div className="kpi"><span>Ausgaben</span><b>{eur(u.ausgaben.von)} → {eur(u.ausgaben.nach)}</b><small>GuV → Abrechnung</small></div>
        <div className="kpi"><span>Einnahmen</span><b>{eur(u.einnahmen.von)} → {eur(u.einnahmen.nach)}</b><small>GuV → {u.weg ? 'Zahlungseingänge der Abrechnung' : 'Abrechnung'}</small></div>
        <div className="kpi"><span>Nicht erklärt</span><b className={rest >= 0.005 ? 'neg' : 'pos'}>{eur(rest)}</b><small>{rest >= 0.005 ? 'bitte melden, hier stimmt etwas nicht' : 'jede Differenz hat einen Grund'}</small></div>
      </div>
      <Teil titel="Ausgaben" start="Aufwendungen laut GuV" ende={u.weg ? 'Ausgaben gesamt laut Abrechnung' : 'Ausgaben laut Eigentümerabrechnung'} t={u.ausgaben} />
      <Teil titel="Einnahmen" start="Erträge laut GuV" ende={u.weg ? `Einnahmen ${u.jahr} laut Abrechnung (Zahlungseingänge)` : 'Einnahmen laut Eigentümerabrechnung'} t={u.einnahmen} />
      {u.hausgeld && <>
        <h3 className="sec">Hausgeld: Soll statt Ist</h3>
        <table className="list"><tbody>
          <tr><td>Hausgeld laut GuV (eingegangen, ohne Rücklagenanteil)</td><td className="num">{eur(u.hausgeld.ist)}</td></tr>
          <tr><td>{u.hausgeld.differenz >= 0 ? 'Rückstände' : 'Überzahlungen und Nachzahlungen'}: die Abrechnung rechnet mit dem Soll <span className="ue-tag erwartet">erwartet</span></td>
            <td className={'num ' + (u.hausgeld.differenz < 0 ? 'neg' : '')}>{u.hausgeld.differenz > 0 ? '+' : ''}{eur(u.hausgeld.differenz)}</td></tr>
        </tbody><tfoot><tr><td>Vorschüsse in den Einzelabrechnungen (Hausgeld-Soll {eur(u.hausgeld.soll)} − Rücklage {eur(u.hausgeld.ruecklage)})</td><td className="num">{eur(u.hausgeld.vorschuss)}</td></tr></tfoot></table>
      </>}
      <p className="muted small" style={{ marginTop: 10 }}>Ergebnis laut GuV {eur(u.guvErgebnis)} · laut Abrechnung ({u.weg ? 'Vorschüsse − Ausgaben' : 'Einnahmen − Ausgaben'}) {eur(u.abrErgebnis)}.
        Mit ▸ klappst du einen Grund auf und siehst die Buchungen. „Erwartet“ heißt: der Unterschied ist gewollt. „Zu klären“ heißt: hier fehlt meistens eine Buchung oder Zuordnung.</p>
    </>
  );
}

/** Karte mit eigener Berechnung (für Abrechnung und GuV) */
export function GuvUeberleitungKarte({ objekt, jahr, stand = 0, daten }: { objekt: number; jahr: number; stand?: number; daten?: GuvUeberleitung | null }) {
  const [u, setU] = useState<GuvUeberleitung | null>(daten ?? null);
  const [fehler, setFehler] = useState('');
  const [neu, setNeu] = useState(0);
  useEffect(() => {
    if (daten !== undefined) return;
    let t = 0;
    const neuRechnen = () => { window.clearTimeout(t); t = window.setTimeout(() => setNeu((n) => n + 1), 800); };
    window.addEventListener(DATEN_EVENT, neuRechnen);
    return () => { window.removeEventListener(DATEN_EVENT, neuRechnen); window.clearTimeout(t); };
  }, [daten]);
  useEffect(() => {
    if (daten !== undefined) { setU(daten); return; }
    guvUeberleitung(objekt, jahr).then((x) => { setU(x); setFehler(''); }).catch((e) => setFehler(String(e?.message ?? e)));
  }, [objekt, jahr, stand, daten, neu]);
  return (
    <section className="card" id="guv-ueberleitung">
      <div className="card-head"><h2 className="title-ico"><ArrowRightLeft size={22} />Überleitung GuV → Abrechnung {jahr}</h2><span className="muted small">GuV immer 01.01.{jahr} – 31.12.{jahr}</span></div>
      {fehler && <p className="warn small">{fehler}</p>}
      {u ? <GuvUeberleitungAnsicht u={u} /> : !fehler && <p className="muted small">Wird berechnet …</p>}
    </section>
  );
}

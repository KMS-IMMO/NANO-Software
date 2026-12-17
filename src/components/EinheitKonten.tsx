// Offene-Posten-Übersicht je Einheit (Wunsch 16.12.2026): je Eigentümer bzw. Mieter die Monate mit Soll, Ist und Saldo,
// dazu Guthaben ohne Monat. Rückstände und Guthaben sind sofort zu sehen, Mahnen und Guthaben verrechnen direkt von hier.
import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { eur } from './EntityTable';
import { einheitKonten, guthabenAutomatisch, guthabenAutoAn, guthabenAutoSetzen, guthabenText, type EinheitKonto } from '../logic/zahlungsstand';

const monatK = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
const heute = () => new Date().toISOString().slice(0, 10);

export function EinheitKonten({ objektId, basisPfad, onGeaendert }: { objektId: number | null; basisPfad: string; onGeaendert?: () => void }) {
  const [jahr, setJahr] = useState(new Date().getFullYear());
  const [liste, setListe] = useState<EinheitKonto[] | null>(null);
  const [auf, setAuf] = useState<Set<number>>(new Set());
  const [auto, setAuto] = useState(true);
  const [info, setInfo] = useState('');
  const laden = async () => setListe(await einheitKonten(objektId, jahr));
  useEffect(() => { guthabenAutoAn().then(setAuto); }, []);
  useEffect(() => { laden(); }, [objektId, jahr]);
  const umschalten = (id: number) => setAuf((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function verrechnen(k: EinheitKonto) {
    const v = await guthabenAutomatisch(k.objekt_id, { einheitId: k.einheit_id, immer: true });
    setInfo(guthabenText(v) || `${k.einheit}: keine fällige offene Rate im Jahr des Guthabens, nichts verrechnet.`);
    await laden(); onGeaendert?.();
  }
  if (!liste) return null;
  const summe = (f: (k: EinheitKonto) => number) => liste.reduce((a, k) => a + f(k), 0);
  return (
    <section className="card einheit-konten">
      <div className="card-head">
        <h2>Je Einheit: Soll, gezahlt und Saldo</h2>
        <span className="grow" />
        <label className="check small" title="Guthaben ohne Monat werden mit der nächsten fälligen Rate derselben Einheit verrechnet (nur im selben Jahr)">
          <input type="checkbox" checked={auto} onChange={async (e) => { setAuto(e.target.checked); await guthabenAutoSetzen(e.target.checked); }} /> Guthaben automatisch verrechnen</label>
        <select aria-label="Jahr" style={{ width: 100 }} value={jahr} onChange={(e) => setJahr(Number(e.target.value))}>
          {[0, 1, 2, 3].map((i) => new Date().getFullYear() + 1 - i).map((j) => <option key={j} value={j}>{j}</option>)}</select>
      </div>
      <p className="muted small">Fällig bis heute. <b className="neg">Rückstand</b> heißt: es fehlt noch Geld. <b className="pos">Guthaben</b> heißt: es wurde mehr gezahlt (am Monat oder ohne Monat). Klick auf eine Zeile zeigt die Monate.</p>
      {info && <p className="ok small">{info}</p>}
      {!liste.length ? <p className="muted">Keine Sollstellungen in {jahr}.</p> : (
        <div className="tablewrap"><table className="list">
          <thead><tr><th /><th>Einheit</th><th>Mieter / Eigentümer</th><th className="num">Soll fällig</th><th className="num">Gezahlt</th><th className="num">Rückstand</th><th className="num">Mehr gezahlt</th><th className="num">Guthaben ohne Monat</th><th className="num">Saldo</th><th /></tr></thead>
          <tbody>{liste.map((k) => {
            const offen = auf.has(k.einheit_id);
            return (
              <Fragment key={k.einheit_id}>
                <tr className={'ek-zeile' + (k.saldo > 0.005 ? ' rueck' : k.saldo < -0.005 ? ' gut' : '')} onClick={() => umschalten(k.einheit_id)}>
                  <td>{offen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                  <td><b>{k.einheit}</b>{!objektId && <div className="muted small">{k.objekt}</div>}</td>
                  <td>{k.schuldner || <span className="muted">–</span>}</td>
                  <td className="num">{eur(k.soll)}</td>
                  <td className="num">{eur(k.ist)}</td>
                  <td className={'num' + (k.rueckstand > 0.005 ? ' neg' : '')}>{k.rueckstand > 0.005 ? eur(k.rueckstand) : '–'}</td>
                  <td className="num">{k.mehr > 0.005 ? eur(k.mehr) : '–'}</td>
                  <td className="num">{k.guthaben > 0.005 ? eur(k.guthaben) : '–'}</td>
                  <td className={'num' + (k.saldo > 0.005 ? ' neg' : k.saldo < -0.005 ? ' pos' : '')}><b>{k.saldo > 0.005 ? `${eur(k.saldo)} Rückstand` : k.saldo < -0.005 ? `${eur(-k.saldo)} Guthaben` : 'ausgeglichen'}</b></td>
                  <td className="actions" onClick={(e) => e.stopPropagation()}>
                    {k.rueckstand > 0.005 && <Link className="primary small-btn btn-link" to={basisPfad + '/mahnungen'}>Mahnen</Link>}
                    {k.guthaben > 0.005 && k.rueckstand > 0.005 && <button className="link" onClick={() => verrechnen(k)}>Guthaben verrechnen</button>}
                  </td>
                </tr>
                {offen && <tr className="ek-detail"><td /><td colSpan={9}>
                  <table className="list ek-monate">
                    <thead><tr><th>Monat</th><th>Arten</th><th className="num">Soll</th><th className="num">Gezahlt</th><th className="num">Differenz</th><th>Stand</th></tr></thead>
                    <tbody>{k.monate.map((m) => {
                      const faellig = m.faellig <= heute();
                      return (
                        <tr key={m.monat} className={!faellig ? 'muted' : ''}>
                          <td>{monatK(m.monat)}</td><td className="small">{m.arten.join(', ')}</td>
                          <td className="num">{eur(m.soll)}</td><td className="num">{eur(m.ist)}</td>
                          <td className={'num' + (m.offen > 0.005 && faellig ? ' neg' : m.offen < -0.005 ? ' pos' : '')}>{Math.abs(m.offen) < 0.005 ? '–' : m.offen > 0 ? `− ${eur(m.offen)}` : `+ ${eur(-m.offen)}`}</td>
                          <td className="small">{m.offen < -0.005 ? `${eur(-m.offen)} mehr gezahlt` : m.offen > 0.005 ? (!faellig ? 'noch nicht fällig' : m.ist > 0.005 ? `${eur(m.offen)} zu wenig gezahlt${m.mahnstufe ? ' · gemahnt' : ''}` : `offen${m.mahnstufe ? ' · gemahnt' : ''}`) : 'bezahlt'}</td>
                        </tr>);
                    })}
                      {k.guthaben > 0.005 && <tr><td colSpan={3}><i>Guthaben ohne Monat</i></td><td className="num">{eur(k.guthaben)}</td><td className="num pos">+ {eur(k.guthaben)}</td><td className="small">{auto ? 'wird mit der nächsten fälligen Rate verrechnet' : 'steht als Guthaben'}</td></tr>}
                    </tbody>
                  </table>
                </td></tr>}
              </Fragment>);
          })}</tbody>
          <tfoot><tr><td /><td colSpan={2}><b>Summe</b></td><td className="num">{eur(summe((k) => k.soll))}</td><td className="num">{eur(summe((k) => k.ist))}</td>
            <td className="num neg">{eur(summe((k) => k.rueckstand))}</td><td className="num">{eur(summe((k) => k.mehr))}</td><td className="num">{eur(summe((k) => k.guthaben))}</td><td /><td /></tr></tfoot>
        </table></div>)}
    </section>
  );
}

// Jahresabschluss-Checkliste: Schritte mit Ampel, von Hand abhaken, Sprung zur passenden Seite.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ListChecks } from 'lucide-react';
import { datum } from './EntityTable';
import { checkliste, hakenSetzen, type Checkliste } from '../logic/jahresabschluss';
import { DATEN_EVENT } from '../db';

export function JahresabschlussKarte({ objekt, jahr, name, stand = 0, gesperrt, onDaten }: {
  objekt: number; jahr: number; name?: string; stand?: number; gesperrt?: boolean; onDaten?: (c: Checkliste) => void;
}) {
  const nav = useNavigate();
  const [c, setC] = useState<Checkliste | null>(null);
  const [fehler, setFehler] = useState('');
  const [neu, setNeu] = useState(0);
  const melden = useRef(onDaten); melden.current = onDaten;
  useEffect(() => {
    let weg = false;
    checkliste(objekt, jahr).then((x) => { if (weg) return; setC(x); setFehler(''); melden.current?.(x); }).catch((e) => setFehler(String(e?.message ?? e)));
    return () => { weg = true; };
  }, [objekt, jahr, stand, neu]);
  // Nach jeder Änderung an den Daten (z. B. Umsatz übernommen, Rechnung gebucht) neu prüfen
  useEffect(() => {
    let t = 0;
    const neuPruefen = () => { window.clearTimeout(t); t = window.setTimeout(() => setNeu((n) => n + 1), 800); };
    window.addEventListener(DATEN_EVENT, neuPruefen);
    return () => { window.removeEventListener(DATEN_EVENT, neuPruefen); window.clearTimeout(t); };
  }, []);
  const gehe = (slug: string) => {
    if (slug === 'ueberleitung') { document.getElementById('guv-ueberleitung')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    nav(`/objekte/${objekt}/${slug}`);
  };
  async function haken(key: string, an: boolean) {
    try { await hakenSetzen(objekt, jahr, key, an); setNeu((n) => n + 1); } catch (e) { setFehler(String((e as Error)?.message ?? e)); }
  }
  const n = c?.schritte.length ?? 0;
  return (
    <section className="card jahresabschluss" id="jahresabschluss">
      <div className="card-head">
        <h2 className="title-ico"><ListChecks size={22} />Jahresabschluss {jahr}{name ? ` · ${name}` : ''}</h2>
        {c && <span className="ja-fortschritt"><b>{c.erledigt} von {n}</b> erledigt<span className="ja-balken"><span style={{ width: `${Math.round((c.erledigt / Math.max(1, n)) * 100)}%` }} /></span></span>}
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>Die Ampel prüft NEOSS bei jedem Öffnen selbst. Was NEOSS nicht prüfen kann oder bewusst so bleiben soll, hakst du von Hand ab (mit Datum und Name).</p>
      {fehler && <p className="warn small">{fehler}</p>}
      {!c && !fehler && <p className="muted small">Wird geprüft …</p>}
      {c && <table className="list ja-liste"><tbody>
        {c.schritte.map((s) => (
          <tr key={s.key} className={'ja-schritt ' + s.ampel} data-schritt={s.key} data-ampel={s.haken ? 'abgehakt' : s.ampel}>
            <td className="ja-nr">{s.nr}</td>
            <td style={{ width: 22 }}><span className={'ja-amp ' + (s.haken && s.ampel !== 'gruen' ? 'gruen' : s.ampel)} title={s.haken ? 'von Hand abgehakt' : s.ampel} /></td>
            <td className="ja-text"><b>{s.titel}</b>
              {s.zeilen.map((z, i) => <div key={i} className={'small ' + (z.wichtig ? 'ja-wichtig' : 'muted')}>{z.text}</div>)}
              {s.haken && <div className="small muted">✔ von Hand abgehakt am {datum(s.haken.am)}{s.haken.von ? ` von ${s.haken.von}` : ''}</div>}
            </td>
            <td className="num ja-knoepfe">
              {s.ziel && <button className="small" onClick={() => gehe(s.ziel!.slug)}>{s.ziel.text}</button>}
              {s.hand && s.ampel !== 'gruen' && !gesperrt && (s.haken
                ? <button className="small" onClick={() => haken(s.key, false)}>Haken entfernen</button>
                : <button className="small" onClick={() => haken(s.key, true)}>Abhaken</button>)}
              {s.key === 'abschluss' && !s.erledigt && !s.ziel && <button className="small primary" disabled={!c.bereit}
                onClick={() => document.querySelector('.abschluss-karte, .abschluss')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Zum Abschluss</button>}
            </td>
          </tr>))}
      </tbody></table>}
    </section>
  );
}

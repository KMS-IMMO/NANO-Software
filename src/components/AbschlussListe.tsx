// Liste aller Abrechnungsjahre einer Liegenschaft (Hausgeld- bzw. Nebenkostenabrechnung), jüngstes Jahr zuerst.
// Abgeschlossene Jahre und Jahre „In Bearbeitung“ (Buchungen oder Eingaben, aber noch kein Abschluss).
// Der jüngste Abschluss lässt sich löschen, danach ist das Jahr wieder in Bearbeitung.
// Ein Jahr in Bearbeitung lässt sich löschen: alle Eingaben zur Abrechnung des Jahres, Buchungen bleiben.
import { useEffect, useState } from 'react';
import { History, Lock, Trash2, X, ArrowRight, PencilLine } from 'lucide-react';
import { sicherheit } from '../db';
import { ABSCHLUSS_TEXT, abrechnungsjahrLoeschen, abschluesseListe, abschlussLoeschen, jahreInBearbeitung, type AbschlussArt, type AbschlussEintrag } from '../logic/abschluss';
import { eur } from './EntityTable';

const datum = (d: string) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('de-DE') : '');
const WORT = 'LÖSCHEN';

export function AbschlussListe({ objekt, art, jahr, stand, onJahr, onGeloescht }: {
  objekt: number; art: AbschlussArt; jahr: number; stand?: number;
  onJahr: (jahr: number) => void; onGeloescht: (jahr: number, info: string) => void;
}) {
  const [liste, setListe] = useState<AbschlussEintrag[]>([]);
  const [weg, setWeg] = useState<AbschlussEintrag | null>(null);
  const [offen, setOffen] = useState<{ jahr: number; buchungen: number; eingaben: number }[]>([]);
  const [offenWeg, setOffenWeg] = useState<number | null>(null);
  const name = ABSCHLUSS_TEXT[art];

  async function laden() {
    setListe(objekt ? await abschluesseListe(objekt, art) : []);
    setOffen(objekt ? await jahreInBearbeitung(objekt, art) : []);
  }
  useEffect(() => { laden(); }, [objekt, art, stand]);
  useEffect(() => { const f = () => laden(); window.addEventListener('nano-abschluss', f); return () => window.removeEventListener('nano-abschluss', f); }, [objekt, art]);

  const zeilen = [...liste.map((a) => ({ jahr: a.jahr, a, o: null })), ...offen.map((o) => ({ jahr: o.jahr, a: null, o }))].sort((x, y) => y.jahr - x.jahr);
  const ergebnisText = (e: AbschlussEintrag['ergebnis']) => art === 'WEG'
    ? [e.ausgaben != null && `Ausgaben ${eur(e.ausgaben)}`, e.spitzen != null && `Spitzen ${eur(e.spitzen)}`, e.einheiten != null && `${e.einheiten} Einheiten`]
    : [e.kosten != null && `Kosten ${eur(e.kosten)}`, e.saldo != null && `Saldo ${eur(e.saldo)}`, e.mieter != null && `${e.mieter} Mieter`];

  return (
    <section className="card abschluss-liste">
      <div className="card-head">
        <h2 className="title-ico"><History size={20} />Abrechnungen {name}</h2>
        <span className="muted small">{liste.length} abgeschlossen · {offen.length} in Bearbeitung</span>
      </div>
      {!zeilen.length ? <p className="muted">Noch keine Abrechnung. Sobald es Buchungen gibt, erscheint das Jahr hier „In Bearbeitung“.</p> :
      <table className="list">
        <thead><tr><th>Jahr</th><th>Stand</th><th>Ergebnis</th><th>Offene Posten aus dem Ergebnis</th><th className="aktionen"></th></tr></thead>
        <tbody>{zeilen.map(({ jahr: zj, a, o }) => !a ? (
          <tr key={'o' + zj} className={'abr-bearbeitung' + (zj === jahr ? ' aktiv' : '')} onClick={() => zj !== jahr && onJahr(zj)} style={{ cursor: zj !== jahr ? 'pointer' : undefined }}>
            <td><b>{zj}</b></td>
            <td><span className="pill st-bearbeitung"><PencilLine size={12} /> In Bearbeitung</span></td>
            <td className="small muted">{o!.buchungen ? `${o!.buchungen} Buchungen` : 'keine Buchungen'}{o!.eingaben ? ` · ${o!.eingaben} Eingaben zur Abrechnung` : ''}</td>
            <td className="small muted">noch nicht abgeschlossen</td>
            <td className="aktionen" onClick={(e) => e.stopPropagation()}>
              {zj !== jahr ? <button className="link" onClick={() => onJahr(zj)}>Bearbeiten <ArrowRight size={14} /></button> : <span className="muted small">geöffnet</span>}
              <button className="icon-btn danger" title={`Abrechnung ${zj} löschen`} onClick={() => setOffenWeg(zj)}><Trash2 size={16} /></button>
            </td>
          </tr>) : (
          <tr key={a.id} className={a.jahr === jahr ? 'aktiv' : ''}>
            <td><b>{a.jahr}</b></td>
            <td><span className="pill st-aktiv"><Lock size={12} /> Abgeschlossen {datum(a.abgeschlossen_am)}</span></td>
            <td className="small">{ergebnisText(a.ergebnis).filter(Boolean).join(' · ') || <span className="muted">–</span>}</td>
            <td className="small">{a.posten ? `${a.posten} gebucht${a.bezahlt ? `, davon ${a.bezahlt} bezahlt` : ''}` : <span className="muted">nicht gebucht</span>}</td>
            <td className="aktionen">
              {a.jahr !== jahr && <button className="link" onClick={() => onJahr(a.jahr)}>Öffnen <ArrowRight size={14} /></button>}
              {a.juengster
                ? <button className="icon-btn danger" title={`Abschluss ${a.jahr} löschen`} onClick={() => setWeg(a)}><Trash2 size={16} /></button>
                : <button className="icon-btn" disabled title={`Erst den Abschluss ${liste[0].jahr} löschen`}><Trash2 size={16} /></button>}
            </td>
          </tr>))}
        </tbody>
      </table>}
      <p className="muted small">Ein Klick öffnet das Jahr. Bei einem abgeschlossenen Jahr löscht der Papierkorb den Abschluss, danach ist das Jahr wieder in Bearbeitung. Es lässt sich immer nur der jüngste Abschluss löschen, weil das Folgejahr darauf aufbaut. Bei einem Jahr in Bearbeitung löscht der Papierkorb die Abrechnung des Jahres. Die Buchungen bleiben.</p>
      {offenWeg !== null && <JahrLoeschenDialog objekt={objekt} jahr={offenWeg} art={art} onClose={() => setOffenWeg(null)} onDone={async (info) => {
        const j = offenWeg; setOffenWeg(null); await laden(); window.dispatchEvent(new Event('nano-abschluss')); onGeloescht(j, info);
      }} />}
      {weg && <LoeschenDialog objekt={objekt} a={weg} art={art} onClose={() => setWeg(null)} onDone={async (info) => {
        const j = weg.jahr; setWeg(null); await laden(); window.dispatchEvent(new Event('nano-abschluss')); onGeloescht(j, info);
      }} />}
    </section>
  );
}

function LoeschenDialog({ objekt, a, art, onClose, onDone }: { objekt: number; a: AbschlussEintrag; art: AbschlussArt; onClose: () => void; onDone: (info: string) => void }) {
  const [grund, setGrund] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  const name = ABSCHLUSS_TEXT[art];
  const ok = text.trim().toUpperCase() === WORT && !busy;
  const offen = a.posten - a.bezahlt;

  async function los() {
    if (!ok) return;
    setBusy(true); setFehler('');
    try {
      const r = await abschlussLoeschen(objekt, a.jahr, art, grund);
      onDone(`Abschluss der ${name} ${a.jahr} gelöscht. Das Jahr ist wieder offen und kann neu gebucht werden.`
        + (r.posten ? (r.posten === 1 ? ' 1 offener Posten aus dem Ergebnis wurde entfernt.' : ` ${r.posten} offene Posten aus dem Ergebnis wurden entfernt.`) : '')
        + (r.bezahlt ? (r.bezahlt === 1 ? ' 1 schon bezahlter Posten bleibt stehen.' : ` ${r.bezahlt} schon bezahlte Posten bleiben stehen.`) : '')
        + (r.sicherung ? ' Vorher wurde automatisch eine Sicherung erstellt.' : ''));
    } catch (e: any) { setFehler('Löschen fehlgeschlagen, es wurde nichts geändert: ' + String(e?.message ?? e)); setBusy(false); }
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="card-head"><h3 className="title-ico"><Trash2 size={20} />Abschluss {a.jahr} löschen</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p>Der Abschluss der <b>{name} {a.jahr}</b> vom {datum(a.abgeschlossen_am)} wird gelöscht.</p>
        <ul className="small">
          <li>Das Jahr {a.jahr} ist danach wieder offen: Buchungen und Rechnungen lassen sich ändern.</li>
          {offen > 0 && <li>{offen === 1 ? '1 offener Posten' : `${offen} offene Posten`} aus dem Ergebnis ({art === 'WEG' ? 'Abrechnungsspitzen' : 'Nachzahlungen/Guthaben'}) {offen === 1 ? 'wird' : 'werden'} entfernt.</li>}
          {a.bezahlt > 0 && <li><b>{a.bezahlt === 1 ? '1 Posten ist' : `${a.bezahlt} Posten sind`} schon bezahlt</b> und {a.bezahlt === 1 ? 'bleibt' : 'bleiben'} stehen. Nach dem neuen Abschluss prüfst du den Betrag.</li>}
          <li>Bereits abgelegte PDFs bleiben in der Ablage. Nach dem neuen Abschluss legst du sie neu ab.</li>
        </ul>
        <div className="form">
          <label><span>Grund (für das Änderungsprotokoll, freiwillig)</span>
            <input value={grund} onChange={(e) => setGrund(e.target.value)} placeholder="z. B. Rechnung Hausmeister Dezember nachgebucht" /></label>
          <label><span>Zur Bestätigung <b>{WORT}</b> eintippen</span>
            <input value={text} autoFocus onChange={(e) => setText(e.target.value)} placeholder={WORT} onKeyDown={(e) => e.key === 'Enter' && los()} /></label>
        </div>
        <p className="muted small">Der Vorgang steht mit Datum im Änderungsprotokoll.{sicherheit.aktiv ? ' Vor dem Löschen wird automatisch eine Sicherung der Datenbank erstellt.' : ''}</p>
        {fehler && <p className="error">{fehler}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={onClose}>Abbrechen</button>
          <button className="danger-voll" disabled={!ok} onClick={los}><Trash2 size={16} />{busy ? 'Wird gelöscht …' : 'Abschluss löschen'}</button>
        </div>
      </div>
    </div>
  );
}

/** Abrechnung eines Jahres in Bearbeitung löschen (Eingaben zur Abrechnung, unbezahlte Posten); Buchungen bleiben */
function JahrLoeschenDialog({ objekt, jahr, art, onClose, onDone }: { objekt: number; jahr: number; art: AbschlussArt; onClose: () => void; onDone: (info: string) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState('');
  const name = ABSCHLUSS_TEXT[art];
  const ok = text.trim().toUpperCase() === WORT && !busy;
  async function los() {
    if (!ok) return;
    setBusy(true); setFehler('');
    try {
      const r = await abrechnungsjahrLoeschen(objekt, jahr, art);
      onDone(`${name} ${jahr} gelöscht. Die Buchungen des Jahres sind unverändert.`
        + (r.posten ? ` ${r.posten === 1 ? '1 unbezahlter Posten' : `${r.posten} unbezahlte Posten`} aus dem Ergebnis entfernt.` : '')
        + (r.gemeinsam ? '' : ` Verbrauch, Zählerstände und Schlüssel bleiben, weil die ${ABSCHLUSS_TEXT[art === 'WEG' ? 'Nebenkosten' : 'WEG']} ${jahr} abgeschlossen ist.`)
        + (r.sicherung ? ' Vorher wurde automatisch eine Sicherung erstellt.' : ''));
    } catch (e: any) { setFehler('Löschen fehlgeschlagen, es wurde nichts geändert: ' + String(e?.message ?? e)); setBusy(false); }
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="card-head"><h3 className="title-ico"><Trash2 size={20} />{name} {jahr} löschen</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p>Alle Eingaben zur <b>{name} {jahr}</b> werden gelöscht:</p>
        <ul className="small">
          <li>Verbrauchswerte, Zählerstände und Heizkosten je Einheit</li>
          <li>Verteilerschlüssel des Jahres, angepasste Gesamtkosten und aus der Abrechnung genommene Konten</li>
          <li>{art === 'WEG' ? 'Anrechnung aus der Erhaltungsrücklage' : 'Kosten nur für den Mieter einer Einheit'}</li>
          <li>Noch nicht bezahlte Posten aus „Ergebnis buchen“</li>
        </ul>
        <p className="small"><b>Buchungen, Rechnungen und Bankumsätze bleiben.</b> Verbrauch, Zählerstände und Schlüssel gelten für Hausgeld- und Nebenkostenabrechnung gemeinsam. Sie bleiben stehen, wenn die andere Abrechnung des Jahres schon abgeschlossen ist.</p>
        <div className="form">
          <label><span>Zur Bestätigung <b>{WORT}</b> eintippen</span>
            <input value={text} autoFocus onChange={(e) => setText(e.target.value)} placeholder={WORT} onKeyDown={(e) => e.key === 'Enter' && los()} /></label>
        </div>
        {sicherheit.aktiv && <p className="muted small">Vor dem Löschen wird automatisch eine Sicherung der Datenbank erstellt.</p>}
        {fehler && <p className="error">{fehler}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={onClose}>Abbrechen</button>
          <button className="danger-voll" disabled={!ok} onClick={los}><Trash2 size={16} />{busy ? 'Wird gelöscht …' : 'Abrechnung löschen'}</button>
        </div>
      </div>
    </div>
  );
}

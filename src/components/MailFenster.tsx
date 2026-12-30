// Fenster „E-Mail schreiben“: neu, Antwort, Weiterleitung oder ein Dokument aus NEOSS als Anhang.
// Gesendet wird über Outlook (Microsoft 365); die Mail landet in „Gesendete Elemente“ und auf Wunsch in der Akte.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ChevronDown, ChevronRight, Folder, FolderOpen, List, MailCheck, Paperclip, PenLine, Search, Send, TriangleAlert, Truck, Users, X } from 'lucide-react';
import { MailEditor, textZuHtml } from './MailEditor';
import { db, type Row } from '../db';
import {
  adressen, adressVorschlaege, fuellen, GRENZE, neossDokumente, postfaecher, senden, setzeEinstellung, signatur, status, vorlagen, zuordnen, zurAkte,
  type Datei, type Entwurf, type Konto, type Postfach, type Vorschlag, type Zuordnung,
} from '../logic/ms365';
import { lesen } from '../lib/dateien';

export type MailStart = Partial<Entwurf> & {
  /** Name einer Textvorlage, die beim Öffnen eingesetzt wird */
  vorlage?: string;
  /** Werte für die Platzhalter der Vorlage */
  werte?: Record<string, string | undefined>;
  /** Akte, zu der die Mail gehört (sonst über die Empfängeradresse gesucht) */
  akte?: { person_id?: number | null; firma_id?: number | null; objekt_id?: number | null; name?: string } | null;
  titel?: string;
};

const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function MailFenster({ start, onClose, onGesendet }: { start: MailStart; onClose: () => void; onGesendet?: (info: string) => void }) {
  const [konto, setKonto] = useState<Konto | null | undefined>(undefined);
  const [boxen, setBoxen] = useState<Postfach[]>([]);
  const [vl, setVl] = useState<Row[]>([]);
  const [e, setE] = useState<Entwurf>({ postfach: start.postfach ?? 'me', an: start.an ?? '', cc: start.cc ?? '', bcc: start.bcc ?? '', betreff: start.betreff ?? '', text: start.text ?? '', dateien: start.dateien ?? [], modus: start.modus ?? 'neu', bezugId: start.bezugId });
  const [vorlage, setVorlage] = useState(start.vorlage ?? '');
  const [akte, setAkte] = useState<Zuordnung | null>(null);
  const [ablegen, setAblegen] = useState(true);
  const [busy, setBusy] = useState('');
  const [fehler, setFehler] = useState('');
  const datei = useRef<HTMLInputElement>(null);
  const [sig, setSig] = useState('');
  const [mitSig, setMitSig] = useState(true);
  /** Signatur direkt im Fenster eingeben oder ändern (null = zu) */
  const [sigEdit, setSigEdit] = useState<string | null>(null);
  /** Dateien werden gerade über das Fenster gezogen */
  const [ziehtDatei, setZiehtDatei] = useState(false);
  const zieh = useRef(0);
  const [bccZeigen, setBccZeigen] = useState(!!start.bcc);
  const [neossWahl, setNeossWahl] = useState(false);
  const [hinweis, setHinweis] = useState('');
  const [editorStand, setEditorStand] = useState(0);
  const [startHtml, setStartHtml] = useState(() => start.html ?? textZuHtml(start.text ?? ''));
  /** Text neu ins Textfeld setzen (Vorlage) */
  const textSetzen = (t: string) => { setStartHtml(textZuHtml(t)); setEditorStand((n) => n + 1); };

  useEffect(() => {
    (async () => {
      const k = await status().catch(() => null);
      setKonto(k);
      if (k) setBoxen(await postfaecher(k));
      const v = await vorlagen();
      setVl(v);
      setSig(await signatur().catch(() => ''));
      const w = { ...(start.werte ?? {}), Sachbearbeiter: start.werte?.Sachbearbeiter || k?.name || '' };
      const t = v.find((x) => x.name === start.vorlage);
      if (t && !start.text) { const tx = fuellen(t.text ?? '', w); setE((x) => ({ ...x, betreff: x.betreff || fuellen(t.betreff ?? '', w), text: tx, html: textZuHtml(tx) })); textSetzen(tx); }
      else if (t) setE((x) => ({ ...x, betreff: x.betreff || fuellen(t.betreff ?? '', w) }));
    })();
  }, []);

  // Akte: vorgegeben oder über die Adresse der Empfänger
  useEffect(() => {
    const a = start.akte;
    if (a?.person_id || a?.firma_id) {
      setAkte({ art: a.person_id ? 'person' : 'firma', id: (a.person_id ?? a.firma_id)!, name: a.name ?? '', rolle: '', objekt_id: a.objekt_id });
      return;
    }
    const t = setTimeout(() => { zuordnen(adressen(e.an).map((x) => x.emailAddress.address)).then(setAkte).catch(() => setAkte(null)); }, 300);
    return () => clearTimeout(t);
  }, [e.an]);

  function vorlageSetzen(name: string) {
    setVorlage(name);
    const t = vl.find((x) => x.name === name);
    if (!t) return;
    const w = { ...(start.werte ?? {}), Sachbearbeiter: start.werte?.Sachbearbeiter || konto?.name || '' };
    const tx = fuellen(t.text ?? '', w);
    setE({ ...e, betreff: fuellen(t.betreff ?? '', w), text: tx, html: textZuHtml(tx) });
    textSetzen(tx);
  }

  async function dateienDazu(f: FileList | null) {
    if (!f) return;
    const neu: Datei[] = [];
    for (const x of Array.from(f)) neu.push({ name: x.name, bytes: new Uint8Array(await x.arrayBuffer()) });
    setE((v) => ({ ...v, dateien: [...v.dateien, ...neu] }));
    if (datei.current) datei.current.value = '';
  }

  async function sigSpeichern() {
    const t = (sigEdit ?? '').replace(/\s+$/, '');
    await setzeEinstellung('ms_signatur', t);
    setSig(t); setMitSig(!!t.trim()); setSigEdit(null);
  }

  // Dateien aus dem Finder ins Fenster ziehen: werden Anhang (nicht in den Text eingefügt)
  const hatDateien = (x: React.DragEvent) => Array.from(x.dataTransfer?.types ?? []).includes('Files');
  const ziehRein = (x: React.DragEvent) => { if (!hatDateien(x)) return; x.preventDefault(); zieh.current++; setZiehtDatei(true); };
  const ziehUeber = (x: React.DragEvent) => { if (!hatDateien(x)) return; x.preventDefault(); x.stopPropagation(); x.dataTransfer.dropEffect = 'copy'; };
  const ziehRaus = (x: React.DragEvent) => { if (!hatDateien(x)) return; zieh.current = Math.max(0, zieh.current - 1); if (!zieh.current) setZiehtDatei(false); };
  const ablegenDatei = (x: React.DragEvent) => {
    if (!hatDateien(x)) return;
    x.preventDefault(); x.stopPropagation(); zieh.current = 0; setZiehtDatei(false);
    dateienDazu(x.dataTransfer.files);
  };

  const groesse = e.dateien.reduce((s, d) => s + d.bytes.length, 0);

  async function los(nurEntwurf: boolean) {
    setFehler('');
    if (e.modus !== 'antworten' && e.modus !== 'allen' && !e.an.trim() && !e.bcc?.trim()) { setFehler('Bitte einen Empfänger eintragen.'); return; }
    if (e.modus === 'neu' && !e.betreff.trim()) { setFehler('Bitte einen Betreff eintragen.'); return; }
    if (groesse > GRENZE) { setFehler('Die Anhänge sind zusammen größer als 3 MB.'); return; }
    setBusy(nurEntwurf ? 'entwurf' : 'senden');
    try {
      const html = e.html ?? textZuHtml(e.text);
      const mitText = { ...e, text: mitSig && sig.trim() ? `${e.text.replace(/\s+$/, '')}\n\n${sig}` : e.text,
        html: mitSig && sig.trim() ? `${html}<br><br><div class="neoss-signatur">${textZuHtml(sig)}</div>` : html };
      const r = await senden(mitText, nurEntwurf);
      const box = boxen.find((b) => b.adresse === e.postfach);
      let info = nurEntwurf ? 'Als Entwurf in Outlook abgelegt.' : 'Gesendet.';
      if (!nurEntwurf && ablegen && akte) {
        await zurAkte({
          postfach: e.postfach, conversation_id: r.conversationId ?? null, richtung: 'aus',
          von: box?.eigen ? konto?.mail ?? '' : e.postfach, an: [e.an, e.bcc].filter((x) => x?.trim()).join('; '), betreff: e.betreff || (start.titel ?? ''), datum: new Date().toISOString(), text: mitText.text,
          anhaenge: e.dateien.map((d) => d.name),
          person_id: akte.art === 'person' ? akte.id : null, firma_id: akte.art === 'firma' ? akte.id : null, objekt_id: akte.objekt_id ?? start.akte?.objekt_id ?? null,
        });
        info += ` Die Mail liegt in der Akte von ${akte.name || 'der Person'}.`;
      }
      onGesendet?.(info);
      onClose();
    } catch (x: any) {
      setFehler(String(x?.message ?? x));
    } finally { setBusy(''); }
  }

  const titel = start.titel ?? (e.modus === 'antworten' || e.modus === 'allen' ? 'Antworten' : e.modus === 'weiterleiten' ? 'Weiterleiten' : 'Neue E-Mail');

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={'modal mail-fenster' + (ziehtDatei ? ' zieht-datei' : '')} onClick={(x) => x.stopPropagation()}
        onDragEnterCapture={ziehRein} onDragOverCapture={ziehUeber} onDragLeaveCapture={ziehRaus} onDropCapture={ablegenDatei}>
        {ziehtDatei && <div className="mail-ablage"><Paperclip size={22} />Dateien hier loslassen, sie werden angehängt</div>}
        <div className="card-head"><h3>{titel}</h3><span className="pill ms-pill">über Outlook</span></div>
        {konto === null && <p className="info">Noch nicht mit Microsoft 365 verbunden. <Link to="/microsoft-365" onClick={onClose}>Jetzt verbinden</Link></p>}
        <div className="mail-felder">
          <label><span>Von</span>
            <select value={e.postfach} onChange={(x) => setE({ ...e, postfach: x.target.value })} disabled={e.modus !== 'neu'}>
              {(boxen.length ? boxen : [{ adresse: 'me', name: 'Mein Postfach', eigen: true }]).map((b) => <option key={b.adresse} value={b.adresse}>{b.eigen ? `${b.name}${konto?.mail ? ` <${konto.mail}>` : ''}` : b.adresse}</option>)}
            </select></label>
          <label><span>An</span><AdressFeld wert={e.an} setze={(v) => setE((x) => ({ ...x, an: v }))} gruppe={gruppeDazu}
            platzhalter={e.modus === 'antworten' || e.modus === 'allen' ? 'wie in der ursprünglichen Mail' : 'Name, Firma, Liegenschaft oder Adresse tippen'} /></label>
          <label><span>Cc</span><div className="mail-cc"><AdressFeld wert={e.cc ?? ''} setze={(v) => setE((x) => ({ ...x, cc: v }))} gruppe={gruppeDazu} />
            {!bccZeigen && <button type="button" className="link small" onClick={() => setBccZeigen(true)}>Bcc</button>}</div></label>
          {bccZeigen && <label><span>Bcc</span><AdressFeld wert={e.bcc ?? ''} setze={(v) => setE((x) => ({ ...x, bcc: v }))} gruppe={gruppeDazu} platzhalter="Empfänger sehen sich gegenseitig nicht" /></label>}
          {hinweis && <p className="muted small mail-hinweis">{hinweis}</p>}
          {e.modus === 'neu' && <label><span>Betreff</span><input value={e.betreff} onChange={(x) => setE({ ...e, betreff: x.target.value })} /></label>}
          {e.modus === 'neu' && vl.length > 0 && <label><span>Vorlage</span>
            <select value={vorlage} onChange={(x) => vorlageSetzen(x.target.value)}><option value="">– ohne Vorlage –</option>{vl.map((v) => <option key={v.id} value={v.name}>{v.name}</option>)}</select></label>}
        </div>
        <div className="mail-optionen" role="group" aria-label="Optionen">
          <button type="button" className={'mo' + (e.wichtigkeit === 'high' ? ' an' : '')} aria-pressed={e.wichtigkeit === 'high'} title="Hohe Wichtigkeit"
            onClick={() => setE({ ...e, wichtigkeit: e.wichtigkeit === 'high' ? 'normal' : 'high' })}><TriangleAlert size={14} />Wichtig</button>
          <button type="button" className={'mo' + (e.wichtigkeit === 'low' ? ' an' : '')} aria-pressed={e.wichtigkeit === 'low'} title="Niedrige Wichtigkeit"
            onClick={() => setE({ ...e, wichtigkeit: e.wichtigkeit === 'low' ? 'normal' : 'low' })}><ArrowDown size={14} />Niedrig</button>
          <button type="button" className={'mo' + (e.lesebestaetigung ? ' an' : '')} aria-pressed={!!e.lesebestaetigung} title="Lesebestätigung anfordern"
            onClick={() => setE({ ...e, lesebestaetigung: !e.lesebestaetigung })}><MailCheck size={14} />Lesebestätigung</button>
          <button type="button" className={'mo' + (e.zustellbestaetigung ? ' an' : '')} aria-pressed={!!e.zustellbestaetigung} title="Übermittlungsbestätigung anfordern"
            onClick={() => setE({ ...e, zustellbestaetigung: !e.zustellbestaetigung })}><Truck size={14} />Übermittlungsbestätigung</button>
          <button type="button" className={'mo' + (sig.trim() && mitSig ? ' an' : '')} aria-pressed={!!sig.trim() && mitSig} title={sig.trim() ? 'Signatur anfügen' : 'Signatur eingeben'}
            onClick={() => (sig.trim() ? setMitSig(!mitSig) : setSigEdit(''))}><PenLine size={14} />{sig.trim() ? 'Signatur' : 'Signatur eingeben'}</button>
        </div>
        <MailEditor html={startHtml} schluessel={editorStand} onChange={(h, t) => setE((x) => ({ ...x, html: h, text: t }))} />
        {sigEdit !== null ? <div className="mail-sig mail-sig-edit">
          <b className="small">Ihre Signatur</b>
          <textarea id="mail-sig-eingabe" rows={5} autoFocus value={sigEdit} onChange={(x) => setSigEdit(x.target.value)}
            placeholder={'Mit freundlichen Grüßen\n\nMax Mustermann\nKMS Immobilien\nTelefon …'} />
          <div className="row"><button className="primary small-btn" onClick={sigSpeichern}>Signatur speichern</button>
            <button className="small-btn" onClick={() => setSigEdit(null)}>Abbrechen</button>
            <span className="muted small">Gilt für alle neuen Mails. Ändern auch unter Microsoft 365.</span></div>
        </div> : sig.trim() && mitSig && <div className="mail-sig">
          <pre>{sig}</pre>
          <button type="button" className="link small" onClick={() => setSigEdit(sig)}>Signatur bearbeiten</button></div>}
        {(e.modus === 'antworten' || e.modus === 'allen' || e.modus === 'weiterleiten') && <p className="muted small">Die ursprüngliche Mail wird wie in Outlook unten angehängt.</p>}
        <div className="mail-anhaenge">
          {e.dateien.map((d, i) => (
            <span key={i} className="mail-datei"><b className="mail-pdf">{(d.name.split('.').pop() ?? '').toUpperCase().slice(0, 4)}</b>{d.name} · {kb(d.bytes.length)}
              <button className="icon-btn" title="Anhang entfernen" onClick={() => setE({ ...e, dateien: e.dateien.filter((_, k) => k !== i) })}><X size={14} /></button></span>))}
          <button className="small-btn" onClick={() => setNeossWahl(true)}><FolderOpen size={14} />Aus NEOSS anhängen</button>
          <button className="small-btn" onClick={() => datei.current?.click()}><Paperclip size={14} />Datei vom Rechner</button>
          {!e.dateien.length && <span className="muted small">oder Dateien einfach ins Fenster ziehen</span>}
          {groesse > 0 && <span className={'muted small' + (groesse > GRENZE ? ' neg' : '')}>zusammen {kb(groesse)} von 3 MB</span>}
          <input ref={datei} type="file" multiple hidden onChange={(x) => dateienDazu(x.target.files)} />
        </div>
        {fehler && <p className="info mail-fehler">{fehler}</p>}
        <div className="row end mail-fuss">
          <label className="inline">
            <input type="checkbox" checked={ablegen && !!akte} disabled={!akte} onChange={(x) => setAblegen(x.target.checked)} />
            {akte ? <>In der Akte von <b>{akte.name}</b> ablegen</> : <span className="muted">Empfänger ist keiner Akte zugeordnet</span>}
          </label>
          <span className="grow" />
          <button onClick={onClose}>Abbrechen</button>
          <button disabled={!!busy || !konto} onClick={() => los(true)}>{busy === 'entwurf' ? 'Wird abgelegt …' : 'Als Entwurf in Outlook'}</button>
          <button className="primary" disabled={!!busy || !konto} onClick={() => los(false)}><Send size={15} />{busy === 'senden' ? 'Wird gesendet …' : 'Senden'}</button>
        </div>
        {neossWahl && <NeossAnhang objektId={start.akte?.objekt_id ?? akte?.objekt_id ?? null} onClose={() => setNeossWahl(false)}
          onWahl={(d) => { setE((v) => ({ ...v, dateien: [...v.dateien, d] })); setNeossWahl(false); }} />}
      </div>
    </div>
  );

  /** Gruppe (alle Eigentümer / Mieter) immer in Bcc, damit sich die Empfänger nicht gegenseitig sehen */
  function gruppeDazu(v: Vorschlag) {
    const l = v.gruppe ?? [];
    setE((x) => {
      const da = new Set(adressen(x.bcc ?? '').map((a) => a.emailAddress.address.toLowerCase()));
      const neu = l.filter((a) => !da.has((a.match(/<([^>]+)>/)?.[1] ?? a).toLowerCase()));
      return { ...x, bcc: [x.bcc?.trim().replace(/;$/, ''), ...neu].filter(Boolean).join('; ') };
    });
    setBccZeigen(true);
    setHinweis(`${v.name}: ${l.length} Adressen stehen in Bcc, damit sich die Empfänger nicht gegenseitig sehen.`);
  }
}

/** Eingabefeld für Adressen mit Vorschlägen aus Eigentümern, Mietern, Firmen und ganzen Liegenschaften */
function AdressFeld({ wert, setze, gruppe, platzhalter }: { wert: string; setze: (v: string) => void; gruppe: (v: Vorschlag) => void; platzhalter?: string }) {
  const [liste, setListe] = useState<Vorschlag[]>([]);
  const [pos, setPos] = useState(0);
  const [offen, setOffen] = useState(false);
  const letztes = wert.split(/[;,]/).pop() ?? '';
  useEffect(() => {
    if (!offen) return;
    const t = setTimeout(() => { adressVorschlaege(letztes).then((l) => { setListe(l); setPos(0); }).catch(() => setListe([])); }, 150);
    return () => clearTimeout(t);
  }, [letztes, offen]);
  function nimm(v: Vorschlag) {
    const vorne = wert.slice(0, wert.length - letztes.length).trim();
    if (v.gruppe) { setze(vorne); gruppe(v); }
    else setze(`${vorne ? vorne + ' ' : ''}${v.name && v.name !== v.adresse ? `${v.name} <${v.adresse}>` : v.adresse}; `);
    setListe([]);
  }
  return (
    <div className="adr-feld">
      <input value={wert} placeholder={platzhalter} onFocus={() => setOffen(true)} onBlur={() => setTimeout(() => setOffen(false), 150)}
        onChange={(x) => { setze(x.target.value); setOffen(true); }}
        onKeyDown={(x) => {
          if (!offen || !liste.length) return;
          if (x.key === 'ArrowDown') { x.preventDefault(); setPos((p) => Math.min(p + 1, liste.length - 1)); }
          else if (x.key === 'ArrowUp') { x.preventDefault(); setPos((p) => Math.max(p - 1, 0)); }
          else if (x.key === 'Enter' || x.key === 'Tab') { x.preventDefault(); nimm(liste[pos]); }
          else if (x.key === 'Escape') { x.stopPropagation(); setListe([]); }
        }} />
      {offen && liste.length > 0 && <div className="adr-pop">
        {liste.map((v, i) => (
          <button type="button" key={v.name + v.adresse} className={i === pos ? 'an' : ''} onMouseEnter={() => setPos(i)} onMouseDown={(x) => { x.preventDefault(); nimm(v); }}>
            <span className={'adr-ic' + (v.gruppe ? ' gruppe' : '')}>{v.gruppe ? <Users size={14} /> : (v.name || '?').split(/[\s@.]+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span>
            <span className="adr-t"><b>{v.name}</b><small>{v.adresse}{v.info && !v.gruppe ? ` · ${v.info}` : ''}</small></span>
          </button>))}
      </div>}
    </div>
  );
}

/** Auswahl einer Datei aus der NEOSS-Ablage: Abrechnungen, Kontoumsätze, Schreiben, Belege … */
type Knoten = { name: string; schluessel: string; ordner: Map<string, Knoten>; dateien: Row[] };
/** Baut aus den Dokumenten einen Ordnerbaum: Liegenschaft/Person → Ordner → Unterordner → Dateien */
function baum(liste: Row[], mitWozu: boolean): Knoten {
  const wurzel: Knoten = { name: '', schluessel: '', ordner: new Map(), dateien: [] };
  for (const d of liste) {
    const teile = [...(mitWozu ? [String(d.wozu || 'Ohne Zuordnung')] : []), ...String(d.ordner ?? '').split('/').filter(Boolean)];
    let k = wurzel;
    for (const t of teile) {
      let n = k.ordner.get(t);
      if (!n) { n = { name: t, schluessel: k.schluessel + '/' + t, ordner: new Map(), dateien: [] }; k.ordner.set(t, n); }
      k = n;
    }
    k.dateien.push(d);
  }
  return wurzel;
}
const anzahl = (k: Knoten): number => k.dateien.length + [...k.ordner.values()].reduce((s, x) => s + anzahl(x), 0);
const endung = (d: Row) => (String(d.dateiname).split('.').pop() ?? '').toUpperCase().slice(0, 4);

function NeossAnhang({ objektId, onWahl, onClose }: { objektId: number | null; onWahl: (d: Datei) => void; onClose: () => void }) {
  const [suche, setSuche] = useState('');
  const [objekt, setObjekt] = useState<number | ''>(objektId ?? '');
  const [objekte, setObjekte] = useState<Row[]>([]);
  const [liste, setListe] = useState<Row[] | null>(null);
  const [fehler, setFehler] = useState('');
  const [ansicht, setAnsicht] = useState<'ordner' | 'liste'>('ordner');
  const [offen, setOffen] = useState<Set<string>>(new Set());
  useEffect(() => { db.select(`SELECT id, name FROM objekte ORDER BY name`).then(setObjekte).catch(() => {}); }, []);
  useEffect(() => {
    const t = setTimeout(() => { neossDokumente(suche, objekt || null).then(setListe).catch(() => setListe([])); }, 150);
    return () => clearTimeout(t);
  }, [suche, objekt]);
  async function nimm(d: Row) {
    setFehler('');
    const bytes = await lesen(d.pfad);
    if (!bytes) { setFehler(`„${d.dateiname}“ wurde in der Ablage nicht gefunden.`); return; }
    onWahl({ name: d.dateiname, bytes });
  }
  const dateiKnopf = (d: Row, mitPfad: boolean, tiefe = 0) => (
    <button key={d.id} className="neoss-datei" style={{ paddingLeft: 12 + tiefe * 18 }} onClick={() => nimm(d)}>
      <b className="mail-pdf">{endung(d)}</b>
      <span className="neoss-t"><b>{d.dateiname}</b>{mitPfad && <small>{[d.wozu, d.ordner].filter(Boolean).join(' · ')}</small>}</span>
      <span className="muted small">{d.hinzugefuegt ? new Date(d.hinzugefuegt).toLocaleDateString('de-DE') : ''}</span>
    </button>);
  // Bei einer Suche sind alle Ordner offen, damit die Treffer gleich zu sehen sind
  const istOffen = (k: string) => !!suche.trim() || offen.has(k);
  const umschalten = (k: string) => setOffen((o) => { const n = new Set(o); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const zeige = (k: Knoten, tiefe: number): React.ReactNode[] => [
    ...[...k.ordner.values()].sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })).flatMap((o) => {
      const auf = istOffen(o.schluessel);
      return [
        <button key={'o' + o.schluessel} className="neoss-ordner" style={{ paddingLeft: 12 + tiefe * 18 }} aria-expanded={auf} onClick={() => umschalten(o.schluessel)}>
          {auf ? <ChevronDown size={15} /> : <ChevronRight size={15} />}{auf ? <FolderOpen size={16} /> : <Folder size={16} />}
          <span className="neoss-t"><b>{o.name}</b></span><span className="muted small">{anzahl(o)} {anzahl(o) === 1 ? 'Datei' : 'Dateien'}</span>
        </button>,
        ...(auf ? zeige(o, tiefe + 1) : []),
      ];
    }),
    ...k.dateien.map((d) => dateiKnopf(d, false, tiefe)),
  ];
  const wurzel = liste ? baum(liste, !objekt) : null;
  return (
    <div className="modal-bg" onClick={(x) => { x.stopPropagation(); onClose(); }}>
      <div className="modal neoss-anhang" onClick={(x) => x.stopPropagation()}>
        <div className="card-head"><h3>Aus NEOSS anhängen</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p className="muted small" style={{ marginTop: 0 }}>Alles, was NEOSS abgelegt hat: Abrechnungen, Kontoumsätze, Schreiben, Mahnungen, Einladungen, Belege.</p>
        <div className="row neoss-filter">
          <div className="ol-suche grow"><Search size={15} /><input autoFocus placeholder="Suchen, z. B. Hausgeldabrechnung 2025" value={suche} onChange={(x) => setSuche(x.target.value)} /></div>
          <select value={objekt} onChange={(x) => setObjekt(x.target.value ? Number(x.target.value) : '')}>
            <option value="">Alle Liegenschaften</option>{objekte.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          <div className="seg neoss-ansicht" role="group" aria-label="Ansicht">
            <button className={ansicht === 'ordner' ? 'on' : ''} title="Ordner anzeigen" onClick={() => setAnsicht('ordner')}><Folder size={14} />Ordner</button>
            <button className={ansicht === 'liste' ? 'on' : ''} title="Alle Dateien als Liste, neueste zuerst" onClick={() => setAnsicht('liste')}><List size={14} />Liste</button>
          </div>
        </div>
        {fehler && <p className="info mail-fehler">{fehler}</p>}
        <div className="neoss-liste">
          {!liste ? <p className="muted small">Lädt …</p> : !liste.length ? <p className="muted small">Keine passende Datei in der Ablage.</p>
            : ansicht === 'liste' ? liste.map((d) => dateiKnopf(d, true)) : zeige(wurzel!, 0)}
        </div>
      </div>
    </div>
  );
}

/** Daten einer Person für die Platzhalter einer Vorlage */
export async function personWerte(personId?: number | null): Promise<{ an: string; werte: Record<string, string>; name: string; person?: Row }> {
  if (!personId) return { an: '', werte: {}, name: '' };
  const p = (await db.select(`SELECT * FROM personen WHERE id = $1`, [personId]))[0];
  if (!p) return { an: '', werte: {}, name: '' };
  const { briefanrede } = await import('../logic/ms365');
  const name = [p.vorname, p.nachname].filter(Boolean).join(' ') || p.firma || '';
  return { an: p.email ? `${name} <${p.email}>` : '', name, person: p, werte: { Briefanrede: briefanrede(p), Name: name } };
}

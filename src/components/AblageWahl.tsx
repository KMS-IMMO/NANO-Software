// Fenster „In Dokumente ablegen“: Liegenschaft, Person oder Firma wählen, Ordner im Baum anklicken, Datei landet dort.
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, X } from 'lucide-react';
import { db, type Row } from '../db';
import { speichern } from '../lib/dateien';
import { personLabel } from '../db/labels';
import { nameFehler, ordnerLaden, ordnerNeu, sichtbareOrdner, teile } from '../logic/dokumentOrdner';
import { basisOrdner } from '../pages/Dokumente';

type Art = 'Objekt' | 'Person' | 'Firma';
const AUSWAHL: Record<Art, string> = {
  Objekt: `SELECT id AS value, name AS label FROM objekte ORDER BY name`,
  Person: `SELECT p.id AS value, ${personLabel('p')} AS label FROM personen p ORDER BY label`,
  Firma: `SELECT id AS value, name AS label FROM firmen ORDER BY name`,
};
const NAME: Record<Art, string> = { Objekt: 'Liegenschaft', Person: 'Person', Firma: 'Firma' };

export function AblageWahl({ name, bytes, start, onFertig, onClose }: {
  name: string; bytes: Uint8Array;
  start?: { art: Art; id: number } | null;
  onFertig: (info: string) => void; onClose: () => void;
}) {
  const [art, setArt] = useState<Art>(start?.art ?? 'Objekt');
  const [opts, setOpts] = useState<Row[]>([]);
  const [id, setId] = useState<number | ''>(start?.id ?? '');
  const [ordner, setOrdner] = useState<string[]>([]);
  const [dateien, setDateien] = useState<Record<string, number>>({});
  const [ziel, setZiel] = useState('');
  const [offen, setOffen] = useState<Set<string>>(new Set());
  const [neu, setNeu] = useState<string | null>(null);
  const [fehler, setFehler] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    db.select(AUSWAHL[art]).then((o) => {
      setOpts(o);
      setId((v) => (v !== '' && o.some((x) => x.value === v) ? v : o[0]?.value ?? ''));
    }).catch(() => setOpts([]));
  }, [art]);

  async function laden() {
    if (id === '') { setOrdner([]); return; }
    const v = (await db.select('SELECT ordner FROM ordnervorlagen WHERE bezug = $1 ORDER BY name LIMIT 1', [art]))[0];
    const vorlage = String(v?.ordner ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
    const e = await ordnerLaden(art, Number(id));
    const docs = await db.select('SELECT ordner FROM dokumente WHERE bezug = $1 AND bezug_id = $2', [art, id]);
    const sicht = sichtbareOrdner(vorlage, e.eigene, e.aus, docs.map((d) => String(d.ordner || '')));
    const alle = new Set<string>();
    for (const o of sicht) { const t = teile(o); for (let i = 1; i <= t.length; i++) alle.add(t.slice(0, i).join('/')); }
    const n: Record<string, number> = {};
    for (const d of docs) { const k = teile(String(d.ordner || '')).join('/'); n[k] = (n[k] ?? 0) + 1; }
    setOrdner([...alle].sort((a, b) => a.localeCompare(b, 'de', { numeric: true })));
    setDateien(n);
  }
  useEffect(() => { setZiel(''); setOffen(new Set()); laden().catch(() => setOrdner([])); }, [art, id]);

  const kinder = (eltern: string) => ordner.filter((o) => (eltern ? o.startsWith(eltern + '/') && !o.slice(eltern.length + 1).includes('/') : !o.includes('/')));
  const umschalten = (k: string) => setOffen((o) => { const n = new Set(o); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const zeile = (k: string, tiefe: number): React.ReactNode[] => {
    const unter = kinder(k), auf = offen.has(k);
    return [
      <div key={k} className={'ablage-o' + (ziel === k ? ' gewaehlt' : '')} style={{ paddingLeft: 8 + tiefe * 18 }}>
        <button type="button" className="ablage-pfeil" aria-label={auf ? 'Zuklappen' : 'Aufklappen'} disabled={!unter.length} onClick={() => umschalten(k)}>
          {unter.length ? (auf ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : null}</button>
        <button type="button" className="ablage-name" onClick={() => { setZiel(k); if (unter.length && !auf) umschalten(k); }}>
          {ziel === k || auf ? <FolderOpen size={16} /> : <Folder size={16} />}<span>{teile(k).pop()}</span>
          {dateien[k] ? <small className="muted">{dateien[k]}</small> : null}</button>
      </div>,
      ...(auf ? unter.flatMap((u) => zeile(u, tiefe + 1)) : []),
    ];
  };
  const optName = opts.find((o) => o.value === id)?.label ?? '';

  async function ordnerAnlegen() {
    const f = nameFehler(neu ?? '');
    if (f) { setFehler(f); return; }
    if (id === '') return;
    const p = await ordnerNeu(art, Number(id), await basisOrdner(art, Number(id)), ziel, neu!);
    setNeu(null); setFehler('');
    await laden();
    setOffen((o) => new Set([...o, ...teile(p).map((_, i, t) => t.slice(0, i + 1).join('/'))]));
    setZiel(p);
  }
  async function ablegen() {
    if (id === '') return;
    setBusy(true); setFehler('');
    try {
      const basis = await basisOrdner(art, Number(id));
      await speichern(bytes, name, { bezug: art, bezugId: Number(id), ordner: [...basis, ...teile(ziel)] });
      onFertig(`„${name}“ liegt jetzt in Dokumente: ${[optName, ...teile(ziel)].join(' › ')}.`);
    } catch (x: any) { setFehler(String(x?.message ?? x)); setBusy(false); }
  }

  return (
    <div className="modal-bg" onClick={(x) => { x.stopPropagation(); onClose(); }}>
      <div className="modal ablage-wahl" onClick={(x) => x.stopPropagation()}>
        <div className="card-head"><h3>In Dokumente ablegen</h3><button className="icon-btn" title="Schließen" onClick={onClose}><X size={18} /></button></div>
        <p className="muted small" style={{ marginTop: 0 }}>„{name}“ – Ordner anklicken, dann „Hier ablegen“.</p>
        <div className="row ablage-filter">
          <div className="seg" role="group" aria-label="Ablage für">
            {(['Objekt', 'Person', 'Firma'] as Art[]).map((a) => <button key={a} className={art === a ? 'on' : ''} onClick={() => setArt(a)}>{NAME[a]}</button>)}
          </div>
          <select className="grow" value={id} onChange={(x) => setId(x.target.value ? Number(x.target.value) : '')}>
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        </div>
        <div className="ablage-baum">
          <div className={'ablage-o' + (ziel === '' ? ' gewaehlt' : '')} style={{ paddingLeft: 8 }}>
            <span className="ablage-pfeil" />
            <button type="button" className="ablage-name" onClick={() => setZiel('')}><FolderOpen size={16} /><b>{optName || NAME[art]}</b>
              {dateien[''] ? <small className="muted">{dateien['']}</small> : null}</button>
          </div>
          {kinder('').flatMap((k) => zeile(k, 1))}
        </div>
        {neu !== null && <div className="row ablage-neu">
          <input autoFocus placeholder={`Neuer Ordner in „${teile(ziel).pop() ?? optName}“`} value={neu} onChange={(x) => setNeu(x.target.value)}
            onKeyDown={(x) => { if (x.key === 'Enter') ordnerAnlegen(); if (x.key === 'Escape') setNeu(null); }} />
          <button className="small-btn" onClick={ordnerAnlegen}>Anlegen</button><button className="small-btn" onClick={() => setNeu(null)}>Abbrechen</button>
        </div>}
        {fehler && <p className="info mail-fehler">{fehler}</p>}
        <div className="row end mail-fuss">
          {neu === null && <button className="small-btn" onClick={() => setNeu('')}><FolderPlus size={14} />Neuer Ordner</button>}
          <span className="grow muted small ablage-ziel">Ziel: {[optName, ...teile(ziel)].join(' › ')}</span>
          <button onClick={onClose}>Abbrechen</button>
          <button className="primary" disabled={busy || id === ''} onClick={ablegen}>{busy ? 'Wird abgelegt …' : 'Hier ablegen'}</button>
        </div>
      </div>
    </div>
  );
}

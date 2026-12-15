// Kontoumsätze drucken: unter „Einnahmen & Ausgaben › Kontoumsätze“ erzeugt „PDF“ einen Auszug auf dem Briefpapier
// mit Datum, Gegenpartei, Verwendungszweck, Gebucht auf, Betrag, laufendem Kontostand sowie Anfangs- und Endstand.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE', acceptDownloads: true });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const ids = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const bank = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Druckhaus', strasse: 'Lindenweg 4', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto', iban: 'DE12370501980000123456', anfangssaldo: 18942.16, saldo_datum: '2024-12-31' });
    await bank.importieren(bk, [
      { datum: '2025-01-02', betrag: 320, verwendungszweck: 'nebenkosten', gegenpartei: 'Maria Wagner', gegen_iban: 'DE11' },
      { datum: '2025-01-02', betrag: 350, verwendungszweck: 'WOHNGELD 1 OG LINDENWEG', gegenpartei: 'Peter Schmitz', gegen_iban: 'DE22' },
      { datum: '2025-01-02', betrag: -900, verwendungszweck: '693.847.808-1 Abschl. 12/24 Lindenweg 4, Koeln EREF: 80V-L2024-0000343902 MREF: ML80RN5000000057597 CRED: DE38ZZZ00000080474', gegenpartei: 'Stadtwerke Druckstadt GmbH', gegen_iban: 'DE44' },
      { datum: '2025-02-03', betrag: 570, verwendungszweck: 'Hausgeld Februar + 100 Sonderzahlung', gegenpartei: 'Eva Druck', gegen_iban: 'DE55' },
    ]);
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    for (const [betrag, nr] of [[320, '1010'], [350, '1010'], [-900, '1200']]) {
      const u = (await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 AND betrag = $2', [bk, betrag]))[0];
      await bank.zuordnenKonto(u, await k(nr));
    }
    return { o, bk };
  });
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/buchungen`); await p.waitForTimeout(2500);
  await p.locator('select.jahr-wahl').first().selectOption('2025').catch(() => {});
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025').catch(() => {}); await p.waitForTimeout(1500);
  await p.locator('.seg button', { hasText: 'Kontoumsätze' }).click(); await p.waitForTimeout(1500);
  const knopf = p.locator('.ku-ansicht .card-head button', { hasText: 'PDF' });
  ok('Knopf „PDF“ in der Karte Kontoumsätze', await knopf.count() === 1);
  await p.screenshot({ path: `${AUS}/kontoumsaetze-knopf.png` });
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), knopf.click()]);
  const bytes = require('fs').readFileSync(await dl.path());
  require('fs').writeFileSync(`${AUS}/kontoumsaetze.pdf`, bytes);
  const r = await p.evaluate(async (b64) => {
    const { pdfjsLaden } = await import('/src/lib/pdfjs.ts'); const pdfjs = await pdfjsLaden();
    const by = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = await pdfjs.getDocument({ data: by }).promise; let t = ''; const bilder = [];
    for (let i = 1; i <= d.numPages; i++) {
      const s = await d.getPage(i); t += (await s.getTextContent()).items.map((x) => x.str).join(' ') + '\n';
      const vp = s.getViewport({ scale: 1654 / s.getViewport({ scale: 1 }).width }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await s.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c }).promise; bilder.push(c.toDataURL('image/png'));
    }
    return { t: t.replace(/\s+/g, ' '), bilder };
  }, bytes.toString('base64'));
  r.bilder.forEach((x, i) => require('fs').writeFileSync(`${AUS}/kontoumsaetze-seite-${i + 1}.png`, Buffer.from(x.split(',')[1], 'base64')));
  const name = (await p.evaluate(async () => { const { db } = await import('/src/db/index.ts'); return db.select(`SELECT dateiname FROM dokumente WHERE dateiname LIKE '%WEG Druckhaus%' ORDER BY id DESC LIMIT 1`); }))[0]?.dateiname;
  ok('Dateiname', name === 'Kontoumsätze WEG Druckhaus Hausgeldkonto 2025.pdf', name);
  ok('Kopf: Liegenschaft, Konto mit IBAN, Zeitraum', r.t.includes('WEG Druckhaus') && r.t.includes('IBAN DE12 3705') && r.t.includes('01.01.2025 bis 31.12.2025'), r.t.slice(0, 300));
  ok('Spalten', ['Datum', 'Gegenpartei', 'Verwendungszweck', 'Gebucht auf', 'Betrag', 'Kontostand'].every((x) => r.t.includes(x)));
  ok('Anfangsstand 18.942,16 €', r.t.includes('Kontostand zu Beginn des Zeitraums') && r.t.includes('18.942,16 €'));
  ok('Laufender Kontostand 19.262,16 → 19.612,16 → 18.712,16 → 19.282,16', ['19.262,16 €', '19.612,16 €', '18.712,16 €', '19.282,16 €'].every((x) => r.t.includes(x)));
  ok('Gebucht auf mit Konto und Nummer, offener Umsatz als „offen“', r.t.includes('1010 Hausgeld') && /Nr\. \d+/.test(r.t) && r.t.includes('offen'));
  ok('Endstand mit Anzahl Umsätze', r.t.includes('Kontostand am Ende des Zeitraums (4 Umsätze)'));
  ok('Ausgabe -900,00 €', r.t.includes('-900,00 €'));
  ok('Abgelegt unter Dokumente', (await p.evaluate(async () => { const { db } = await import('/src/db/index.ts'); return db.select(`SELECT COUNT(*) AS n FROM dokumente WHERE dateiname LIKE 'Kontoumsätze WEG Druckhaus%'`); }))[0].n >= 1);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });

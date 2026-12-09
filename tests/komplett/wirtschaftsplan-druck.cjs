// Wirtschaftsplan druckfertig (Serkan, 08.12.2026): PDF ohne „ENTWURF“, nach dem Drucken automatisch in den Dokumenten
// der Liegenschaft unter 09 - Beschluss - EGT/Wirtschaftsplan <Jahr> abgelegt; erneutes Drucken ersetzt die Fassung statt sie doppelt einzutragen.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE', acceptDownloads: true });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const ids = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Drucktest', strasse: 'Druckweg 1', plz: '50667', ort: 'Köln', gesamt_mea: 1000, ruecklage_anfang: 0, ruecklage_stichtag: '2025-12-31' });
    const e = []; for (const [n, m, l] of [['EG', 400, 1], ['1. OG', 600, 2]]) e.push(await insert('einheiten', { objekt_id: o, nummer: n, mea: m, lfd_nr: l }));
    for (const [i, [vn, nn]] of [['Erika', 'Druck'], ['Max', 'Plan']].entries()) {
      const pe = await insert('personen', { rolle: 'Eigentümer', vorname: vn, nachname: nn, strasse: 'Druckweg 1', plz: '50667', ort: 'Köln' });
      await insert('eigentum', { einheit_id: e[i], person_id: pe, anteil: 100, von: '2010-01-01' });
    }
    // „ENTWURF“-Stempel mitzählen und Drucken ohne Dialog
    const { Brief } = await import('/src/lib/pdf.ts'); const alt = Brief.prototype.entwurf;
    window.__entwurf = 0; Brief.prototype.entwurf = function (...a) { window.__entwurf++; return alt.apply(this, a); };
    window.print = () => Promise.resolve();
    return { o };
  });
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/wirtschaftsplan`); await p.waitForTimeout(2500);
  await p.locator('.wp-plan select.jahr-wahl').first().selectOption('2027'); await p.waitForTimeout(1500);
  const z = p.locator('.wp-plan table.list tbody tr:not(.group)');
  await z.nth(0).locator('td').last().locator('input').fill('3.000'); await z.nth(1).locator('td').last().locator('input').fill('1.200'); await p.waitForTimeout(400);
  await p.locator('button:has-text("PDF-Vorschau")').click();
  await p.locator('.pdf-vorschau .pdf-seiten img').first().waitFor({ timeout: 20000 }); await p.waitForTimeout(800);
  const titel = await p.locator('.pdf-vorschau h3').innerText();
  ok('Vorschau ohne „Entwurf“ im Titel', !/entwurf/i.test(titel), titel);
  ok('PDF ohne ENTWURF-Stempel', await p.evaluate(() => window.__entwurf) === 0, await p.evaluate(() => window.__entwurf));
  ok('Hinweis auf die automatische Ablage', (await p.locator('.pdf-vorschau .pdf-hinweis').innerText()).includes('09 - Beschluss - EGT › Wirtschaftsplan 2027'));
  await p.screenshot({ path: `${AUS}/wirtschaftsplan-druck-vorschau.png` });
  const docs = () => p.evaluate(async (o) => (await import('/src/db/index.ts')).db.select(`SELECT ordner, dateiname FROM dokumente WHERE bezug = 'Objekt' AND bezug_id = $1`, [o]), ids.o);
  ok('vor dem Drucken nichts abgelegt', (await docs()).length === 0, JSON.stringify(await docs()));
  await p.locator('.pdf-vorschau button:has-text("Drucken")').click(); await p.waitForTimeout(3000);
  let d = await docs();
  ok('nach dem Drucken abgelegt unter 09 - Beschluss - EGT/Wirtschaftsplan 2027', d.length === 1 && d[0].ordner === '09 - Beschluss - EGT/Wirtschaftsplan 2027' && d[0].dateiname === 'Wirtschaftsplan 2027 WEG Drucktest.pdf', JSON.stringify(d));
  await p.locator('.pdf-vorschau button:has-text("Drucken")').click(); await p.waitForTimeout(3000);
  d = await docs();
  ok('zweites Drucken ersetzt die Fassung (ein Eintrag)', d.length === 1, d.length);
  await p.locator('.pdf-vorschau button[title="Schließen"]').click(); await p.waitForTimeout(300);
  ok('Meldung nach dem Drucken', (await p.locator('.wp-plan ~ * .info, section .info').allInnerTexts()).join(' ').includes('Gedruckt und abgelegt'));
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/dokumente`); await p.waitForTimeout(2500);
  await p.locator('text=Beschluss - EGT').first().click(); await p.waitForTimeout(800);
  ok('Unterordner „Wirtschaftsplan 2027“ in 09 - Beschluss - EGT sichtbar', (await p.locator('body').innerText()).includes('Wirtschaftsplan 2027'));
  await p.screenshot({ path: `${AUS}/wirtschaftsplan-druck-dokumente.png` });
  ok('keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });

const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
// Einladung zur Versammlung: Text zur Vollmacht als Standard in den Einstellungen und je Versammlung änderbar (Demodaten im Browser)
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE', deviceScaleFactor: 1 });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql) => p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(s); }, sql);
  // Text der Einladung als PDF-Text (alle Seiten, ohne Zeilenumbrüche)
  const pdfText = (vid) => p.evaluate(async (id) => {
    const { versammlungLaden } = await import('/src/logic/versammlung.ts');
    const { einladungPdf } = await import('/src/lib/versammlungPdf.ts');
    const { pdfjsLaden } = await import('/src/lib/pdfjs.ts');
    const bytes = await einladungPdf(await versammlungLaden(id), undefined, false);
    const doc = await (await pdfjsLaden()).getDocument({ data: bytes }).promise;
    let t = '';
    for (let i = 1; i <= doc.numPages; i++) t += ' ' + (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ');
    return t.replace(/\s+/g, ' ');
  }, vid);
  const AB_WERK = 'vorausgefülltes Vollmachtsformular bei';

  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = (await q("SELECT id FROM objekte WHERE verwaltungsart = 'WEG' ORDER BY id LIMIT 1"))[0].id;
  await p.evaluate((k) => localStorage.removeItem(k), `nano-versammlung-entwurf:${o}:neu`);

  // 1) Einstellungen: Karte mit dem Text ab Werk, neuen Standard speichern
  await p.goto('http://localhost:5179/#/einstellungen'); await p.waitForTimeout(1500);
  const karte = p.locator('section.card:has(h2:has-text("Text zur Vollmacht"))');
  await karte.scrollIntoViewIfNeeded();
  ok('Einstellungen: Karte „Einladung: Text zur Vollmacht“', await karte.isVisible());
  ok('Einstellungen: Text ab Werk vorbelegt', (await karte.locator('textarea').inputValue()).includes(AB_WERK));
  const STANDARD = 'Falls Sie verhindert sind, kann Sie eine Person Ihres Vertrauens mit der beiliegenden Vollmacht vertreten (Test Standard).';
  await karte.locator('textarea').fill(STANDARD);
  await karte.locator('button:has-text("Speichern")').click(); await p.waitForTimeout(600);
  ok('Einstellungen: Standard gespeichert', (await q("SELECT wert FROM einstellungen WHERE schluessel = 'vollmacht_text'"))[0]?.wert === STANDARD);
  await karte.screenshot({ path: path.join(AUS, 'vollmacht-text-einstellungen.png') });

  // 2) Neue Versammlung: Schritt 3 zeigt den Standard, PDF enthält ihn
  await p.goto(`http://localhost:5179/#/objekte/${o}/versammlungen/neu`); await p.waitForSelector('.ev-form', { timeout: 15000 }); await p.waitForTimeout(500);
  await p.locator('button:has-text("Weiter zur Tagesordnung")').click(); await p.waitForSelector('.ev-top textarea', { timeout: 15000 }); await p.waitForTimeout(800);
  await p.locator('button:has-text("Weiter zur Einladung")').click(); await p.waitForTimeout(1500);
  const feld = p.locator('label:has-text("Text zur Vollmacht in dieser Einladung") textarea');
  ok('Einladung: Feld mit dem Standardtext', (await feld.inputValue()) === STANDARD, await feld.inputValue());
  const vid = (await q(`SELECT id FROM versammlungen WHERE objekt_id = ${o} ORDER BY id DESC LIMIT 1`))[0].id;
  let t = await pdfText(vid);
  ok('PDF: Standardtext statt Text ab Werk', t.includes('(Test Standard)') && !t.includes(AB_WERK));

  // 3) Nur für diese Versammlung ändern
  const EIGEN = 'Bitte nutzen Sie bei Verhinderung die beiliegende Vollmacht (Test nur diese Versammlung).';
  await feld.fill(EIGEN); await feld.blur(); await p.waitForTimeout(500);
  ok('Einladung: Hinweis „Nur für diese Versammlung geändert“', /Nur für diese Versammlung geändert/.test(await p.locator('.ev-glas').first().innerText()));
  t = await pdfText(vid);
  ok('PDF: eigener Text der Versammlung', t.includes('(Test nur diese Versammlung)') && !t.includes('(Test Standard)'));
  await p.locator('button:has-text("PDF-Vorschau")').click(); await p.waitForTimeout(2500);
  await p.screenshot({ path: path.join(AUS, 'vollmacht-text-einladung-vorschau.png') });
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  const schliessen = p.locator('button[title="Schließen"], button[aria-label="Schließen"]').last();
  if (await p.locator('text=Einladung (Vorschau)').isVisible().catch(() => false)) await schliessen.click().catch(() => {});
  await p.waitForTimeout(400);
  await p.locator('label:has-text("Text zur Vollmacht in dieser Einladung")').scrollIntoViewIfNeeded();
  await p.screenshot({ path: path.join(AUS, 'vollmacht-text-einladung.png') });

  // 4) Andere Versammlungen bleiben beim Standard
  const andere = await p.evaluate(async (oid) => {
    const { versammlungSpeichern } = await import('/src/logic/versammlung.ts');
    return versammlungSpeichern(oid, { art: 'Außerordentliche Versammlung', datum: '2027-03-01', uhrzeit: '18:00', ort: 'Test', online: false, leitung: '' }, [{ nr: 1, titel: 'Test', antrag: '', beschluss: false, aktiv: true, herkunft: 'eigen' }]);
  }, o);
  t = await pdfText(andere);
  ok('Andere Versammlung: weiter Standardtext', t.includes('(Test Standard)') && !t.includes('(Test nur diese Versammlung)'));

  // 5) Standardtext wiederherstellen
  await p.locator('button:has-text("Standardtext wiederherstellen")').click(); await p.waitForTimeout(500);
  ok('Wiederherstellen: Feld zeigt Standard', (await feld.inputValue()) === STANDARD);
  ok('Wiederherstellen: kein eigener Text mehr gespeichert', (await q(`SELECT COUNT(*) n FROM einstellungen WHERE schluessel = 'vollmacht_text:${vid}'`))[0].n === 0);

  // 6) Text ab Werk in den Einstellungen
  await p.goto('http://localhost:5179/#/einstellungen'); await p.waitForTimeout(1500);
  await karte.locator('button:has-text("Text ab Werk")').click(); await p.waitForTimeout(600);
  ok('Einstellungen: Text ab Werk wiederhergestellt', (await karte.locator('textarea').inputValue()).includes(AB_WERK) && (await q("SELECT COUNT(*) n FROM einstellungen WHERE schluessel = 'vollmacht_text'"))[0].n === 0);
  t = await pdfText(vid);
  ok('PDF: wieder Text ab Werk', t.includes(AB_WERK));

  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})();

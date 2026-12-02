// Liegenschaft wechseln über das drehende Rad oben links in der Liegenschaft. Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n) }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const a = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rad Haus A' });
    const b = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rad Haus B' });
    return { a, b };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.a}/buchungen`); await p.waitForTimeout(1500);
  const knopf = p.locator('.lrad-knopf');
  ok('Knopf zeigt die aktuelle Liegenschaft', (await knopf.innerText()).includes('Rad Haus A'));
  await knopf.click(); await p.waitForTimeout(900);
  ok('Rad öffnet sich', await p.locator('.lrad-pop .krad').count() === 1);
  ok('Aktuelle Liegenschaft steht in der Mitte', (await p.locator('.lrad-pop .krad-eintrag.mitte').innerText()).includes('Rad Haus A'));
  await bild('liegenschaft-rad.png');
  await p.locator('.lrad-pop .krad').focus(); await p.keyboard.press('ArrowDown'); await p.waitForTimeout(700);
  ok('Pfeiltaste dreht zur nächsten (Rad Haus B)', (await p.locator('.lrad-pop .krad-eintrag.mitte').innerText()).includes('Rad Haus B'));
  ok('Kein Wechsel ohne Bestätigung', p.url().includes(`/objekte/${d.a}/`));
  await p.locator('.lrad-fuss button:has-text("Öffnen")').click(); await p.waitForTimeout(1200);
  ok('Öffnen wechselt die Liegenschaft und bleibt auf der Seite', p.url().includes(`/objekte/${d.b}/buchungen`), p.url());
  ok('Rad wieder zu', await p.locator('.lrad-pop').count() === 0);
  await knopf.click(); await p.waitForTimeout(500); await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok('Escape schließt das Rad', await p.locator('.lrad-pop').count() === 0);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });

// Zwei Fenster: speichert ein anderes Fenster, lädt dieses seine Seite neu (Scrollstand bleibt). Mit offenem Eingabefenster erst beim Zurückwechseln.
// Im Browser gibt es nur ein Fenster; das Signal des anderen Fensters wird hier nachgestellt. Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    return insert('objekte', { verwaltungsart: 'WEG', name: 'Fenster Testhaus' });
  });
  await p.goto(`http://localhost:5179/#/objekte/${o}/transaktionen`); await p.waitForTimeout(1500);
  const jahr = new Date().getFullYear();
  const zeilen = () => p.locator('.puffer:not(.puffer-vor) tr.tl-zeile').count();
  ok('Knopf „Neues Fenster“ nur in der Desktop-App', await p.locator('button[title^="Neues Fenster"]').count() === 0);
  // „anderes Fenster“ bucht direkt in die Datenbank (ohne dass diese Seite es mitbekommt) und meldet sich
  const fremdBuchen = (text) => p.evaluate(async ([o, j, t]) => {
    const { db } = await import('/src/db/index.ts');
    await db.select(`INSERT INTO buchungen (objekt_id, datum, betrag, text) VALUES (${o}, '${j}-03-01', -10, '${t}') RETURNING id`);
  }, [o, jahr, text]);
  const melden = () => p.evaluate(async () => { const f = await import('/src/lib/fenster.ts'); window.dispatchEvent(new Event(f.FENSTER_DATEN)); });
  await fremdBuchen('aus Fenster 2'); await p.waitForTimeout(300);
  ok('Ohne Signal noch nicht sichtbar', await zeilen() === 0);
  await melden(); await p.waitForTimeout(1500);
  ok('Nach dem Signal neu geladen: Buchung sichtbar', await zeilen() === 1, await zeilen());
  // Ohne Aufblitzen: während des Neuladens bleibt die alte Liste stehen, bis die neue fertig ist
  await p.evaluate(() => { window.__leer = 0; window.__mo = new MutationObserver(() => { if (!document.querySelector('.puffer:not(.puffer-vor) tr.tl-zeile')) window.__leer++; }); window.__mo.observe(document.querySelector('.main'), { childList: true, subtree: true }); });
  await fremdBuchen('zweite aus Fenster 2'); await melden(); await p.waitForTimeout(2000);
  const leer = await p.evaluate(() => { window.__mo.disconnect(); return window.__leer; });
  ok('Neu geladen ohne Aufblitzen (Liste nie leer)', leer === 0, leer);
  ok('Danach beide Buchungen sichtbar, nur eine Fassung der Seite', await zeilen() === 2 && await p.locator('.puffer').count() === 1, await zeilen());
  // Offenes Eingabefenster: erst beim Zurückwechseln
  await p.goto(`http://localhost:5179/#/objekte/${o}/buchungen`); await p.waitForTimeout(1500);
  await p.locator('button:has-text("Buchen")').first().click(); await p.locator('.buchen-fenster').waitFor();
  await p.locator('.bf-notiz textarea').fill('halb fertig');
  await fremdBuchen('noch eine'); await melden(); await p.waitForTimeout(1200);
  ok('Mit offenem Buchen-Fenster wird nicht neu geladen, Eingabe bleibt', await p.locator('.bf-notiz textarea').inputValue() === 'halb fertig');
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });

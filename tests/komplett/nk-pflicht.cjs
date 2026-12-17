const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
// „Mieter anlegen“ (Mietverwaltung): Kaltmiete ist kein Pflichtfeld, die NK-Vorauszahlung schon.
// Ohne Kaltmiete entstehen Sollstellungen nur für NK/HK, keine Kaltmiete-Posten über 0 € (Demodaten)
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1100 }, locale: 'de-DE', deviceScaleFactor: 2 });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql) => p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(s); }, sql);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const ei = await insert('personen', { rolle: 'Eigentümer', vorname: 'Paul', nachname: 'Pflicht', plz: '50667', ort: 'Köln' });
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Pflichthaus Ulmenweg', strasse: 'Ulmenweg 5', plz: '50931', ort: 'Köln', eigentuemer_id: ei });
    const e = await insert('einheiten', { objekt_id: o, nummer: 'Stellplatz 4', flaeche: 12 });
    return { o, e };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}`); await p.waitForTimeout(1500);
  await p.locator('tr:has-text("Stellplatz 4")').first().click(); await p.waitForTimeout(800);
  const m = p.locator('.mieter-modal');
  ok('Fenster „Mieter anlegen“ offen', await m.count() === 1);
  const mf = (l) => m.locator(`label:has(> span:text-is("${l}")) input`).first();
  ok('Kaltmiete ohne Sternchen', await m.locator('label > span:text-is("Kaltmiete / Monat")').count() === 1 && await m.locator('label > span:text-is("Kaltmiete / Monat *")').count() === 0);
  ok('NK-Vorauszahlung mit Sternchen', await m.locator('label > span:text-is("NK-Vorauszahlung *")').count() === 1);
  const jahr = new Date().getFullYear();
  await mf('Nachname *').fill('Ohnekalt'); await mf('Mietbeginn *').fill(`${jahr}-01-01`);
  await m.locator('button.primary').click(); await p.waitForTimeout(800);
  const fehler = await m.innerText();
  ok('Ohne NK-Vorauszahlung: Hinweis statt Speichern', /Bitte die NK-Vorauszahlung eintragen/.test(fehler) && !/Bitte die Kaltmiete eintragen/.test(fehler));
  ok('Noch kein Vertrag gespeichert', (await q(`SELECT COUNT(*) n FROM mietvertraege WHERE einheit_id = ${d.e}`))[0].n === 0);
  await m.screenshot({ path: AUS + '/nk-pflicht-hinweis.png' });
  await mf('NK-Vorauszahlung *').fill('25');
  await m.locator('button.primary').click(); await p.waitForTimeout(1500);
  const v = (await q(`SELECT * FROM mietvertraege WHERE einheit_id = ${d.e}`))[0];
  ok('Ohne Kaltmiete gespeichert (Kaltmiete 0, NK 25)', v && Number(v.kaltmiete) === 0 && Number(v.nk_vorauszahlung) === 25, JSON.stringify(v && { k: v.kaltmiete, nk: v.nk_vorauszahlung }));
  const s = await q(`SELECT art, COUNT(*) n, MIN(betrag) mi, MAX(betrag) ma FROM sollstellungen WHERE vertrag_id = ${v ? v.id : 0} GROUP BY art`);
  ok('Sollstellungen nur NK zu 25 €, keine Kaltmiete-Posten', s.length === 1 && s[0].art === 'NK' && s[0].n >= 1 && s[0].mi === 25 && s[0].ma === 25, JSON.stringify(s));
  // Vertrag bearbeiten: NK-Vorauszahlung ist Pflicht, Kaltmiete nicht
  await p.goto('http://localhost:5179/#/vertraege'); await p.waitForTimeout(1500);
  await p.click('button.primary:has-text("Neu")'); await p.waitForTimeout(500);
  const f = p.locator('.modal');
  ok('Vertrag-Dialog: NK-Vorauszahlung Pflicht, Kaltmiete nicht', await f.locator('label > span:text-is("NK-Vorauszahlung (Start) *")').count() === 1 && await f.locator('label > span:text-is("Kaltmiete (Start)")').count() === 1);
  ok('Keine Fehler in der Konsole', !errs.length, errs.join(' | ').slice(0, 300));
  await b.close();
})();

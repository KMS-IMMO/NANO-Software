const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
// Schreiben je Liegenschaft: Leiste, Brief an eine Person, Serienbrief an alle Eigentümer/Mieter, Felder, PDF auf dem Briefpapier, Ablage, Löschen (Demodaten)
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE', deviceScaleFactor: 1 })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql) => p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(s); }, sql);
  await p.goto('http://localhost:5179/#/objekte/2'); await p.waitForTimeout(3500);
  ok('Leiste „Schreiben“ in der Liegenschaft', await p.locator('.oside-punkt', { hasText: 'Schreiben' }).count() === 1);
  await p.locator('.oside-punkt', { hasText: 'Schreiben' }).click(); await p.waitForTimeout(1200);
  ok('Seite Schreiben öffnet', p.url().endsWith('/objekte/2/schreiben') && await p.locator('#schreiben-neu').count() === 1);
  // Serienbrief an alle Eigentümer (WEG: Vorgabe)
  await p.click('#schreiben-neu'); await p.waitForTimeout(600);
  await p.fill('#schreiben-betreff', 'Test Rundschreiben {Objekt}');
  await p.fill('#schreiben-text', '{Briefanrede},\n\nIhre Einheit: {Einheit}. Objekt: {Objekt}.');
  await p.waitForTimeout(2500);
  const serie = await p.locator('.schreiben-serie').innerText();
  const eig = (await q(`SELECT COUNT(DISTINCT ei.person_id) n FROM eigentum ei JOIN einheiten e ON e.id = ei.einheit_id WHERE e.objekt_id = 2 AND (ei.bis IS NULL OR ei.bis >= date('now'))`))[0].n;
  ok('Serienbrief zählt alle Eigentümer', serie.includes(`${eig} Briefe`), serie);
  ok('Vorschau auf dem Briefpapier gezeichnet', await p.locator('.schreiben-vorschau .pdf-seiten img').count() >= 1);
  await p.click('#schreiben-pdf'); await p.waitForTimeout(2500);
  const s1 = (await q(`SELECT * FROM schreiben WHERE objekt_id = 2 ORDER BY id DESC LIMIT 1`))[0];
  ok('Schreiben gespeichert mit PDF (Dateiname ohne Klammern)', s1 && s1.empfaenger === 'eigentuemer' && !!s1.pfad && !s1.pfad.includes('{'), JSON.stringify(s1 && { e: s1.empfaenger, pfad: s1.pfad }));
  const dok = await q(`SELECT * FROM dokumente WHERE bezug = 'Objekt' AND bezug_id = 2 AND ordner = 'Schreiben'`);
  ok('PDF in Dokumente › Schreiben abgelegt', dok.length >= 1);
  // PDF-Inhalt: je Eigentümer ein Brief, Felder ausgefüllt
  const txt = await p.evaluate(async (id) => {
    const m = await import('/src/logic/schreiben.ts'); const { db } = await import('/src/db/index.ts'); const { pdfjsLaden } = await import('/src/lib/pdfjs.ts');
    const s = (await db.select('SELECT * FROM schreiben WHERE id = $1', [id]))[0];
    const r = await m.schreibenPdf(s); const pdfjs = await pdfjsLaden(); const d = await pdfjs.getDocument({ data: r.bytes }).promise;
    const seiten = []; for (let i = 1; i <= d.numPages; i++) seiten.push((await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join(' '));
    return { anzahl: r.anzahl, seiten };
  }, s1.id);
  ok('Ein Brief je Eigentümer', txt.anzahl === eig && txt.seiten.length >= eig, `${txt.anzahl} Briefe, ${txt.seiten.length} Seiten`);
  ok('Felder ausgefüllt, keine Klammern übrig', txt.seiten.every((s) => s.includes('WEG Rheinblick') && s.includes('Ihre Einheit: WE') && !/\{[A-Za-zÄÖÜäöü ]+\}/.test(s)), txt.seiten[0].slice(0, 200));
  ok('Anrede je Empfänger', txt.seiten.some((s) => /Sehr geehrte(r)? (Frau|Herr)/.test(s)));
  // Brief an eine Person
  await p.click('text=Alle Schreiben'); await p.waitForTimeout(800);
  await p.click('#schreiben-neu'); await p.waitForTimeout(600);
  await p.click('.schreiben-art >> text=Eine Person'); await p.waitForTimeout(400);
  const opt = await p.$$eval('#schreiben-person option', (o) => o.map((x) => x.value).filter(Boolean));
  ok('Personen der Liegenschaft zur Auswahl', opt.length >= 3, opt.length);
  await p.selectOption('#schreiben-person', opt[0]);
  await p.fill('#schreiben-betreff', 'Einzelbrief Test'); await p.waitForTimeout(1500);
  await p.click('text=Speichern'); await p.waitForTimeout(800);
  const s2 = (await q(`SELECT * FROM schreiben WHERE betreff = 'Einzelbrief Test'`))[0];
  ok('Brief an eine Person gespeichert', s2 && s2.empfaenger === 'person' && String(s2.person_id) === opt[0]);
  // Freie Anschrift und Mieter
  const frei = await p.evaluate(async () => {
    const m = await import('/src/logic/schreiben.ts');
    const f = await m.empfaengerLaden({ objekt_id: 2, datum: '2026-12-07', betreff: '', text: '', empfaenger: 'frei', anschrift: 'Stadt Köln\nAmt\n50679 Köln', gruss: 1 });
    const mi = await m.empfaengerLaden({ objekt_id: 1, datum: '2026-12-07', betreff: '', text: '', empfaenger: 'mieter', gruss: 1 });
    return { f: f.map((x) => x.anschrift.join('|')), mi: mi.length };
  });
  const mieter = (await q(`SELECT COUNT(*) n FROM mietvertraege v JOIN einheiten e ON e.id = v.einheit_id WHERE e.objekt_id = 1 AND v.beginn <= date('now') AND (v.ende IS NULL OR v.ende >= date('now'))`))[0].n;
  ok('Freie Anschrift übernommen', frei.f[0] === 'Stadt Köln|Amt|50679 Köln');
  ok('Alle Mieter: ein Brief je laufendem Mietvertrag', frei.mi === mieter, `${frei.mi} / ${mieter}`);
  // Liste und Löschen (Papierkorb)
  await p.click('text=Alle Schreiben'); await p.waitForTimeout(800);
  ok('Liste zeigt beide Schreiben', await p.locator('.schreiben-liste tbody tr').count() >= 2);
  await p.locator('.schreiben-liste tbody tr', { hasText: 'Einzelbrief Test' }).locator('button[title="Schreiben löschen"]').click(); await p.waitForTimeout(800);
  ok('Löschen legt in den Papierkorb', (await q(`SELECT COUNT(*) n FROM schreiben WHERE betreff = 'Einzelbrief Test'`))[0].n === 0 && (await q(`SELECT COUNT(*) n FROM papierkorb WHERE art = 'Schreiben'`))[0].n >= 1);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})();

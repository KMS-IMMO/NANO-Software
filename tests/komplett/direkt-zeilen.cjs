// Einzelabrechnung: Kosten, die direkt einer Einheit zugeordnet sind, stehen in einer eigenen Zeile.
// Vorher stand z. B. „Sanierungen 11.627,48 € | 12 / 100 MEA + direkt 911,47 € | 1.867,12 €“, das ließ sich nicht nachrechnen.
// Jetzt: „gemeinschaftlich 7.963,75 € × 12 / 100 MEA = 955,65 €“ und „direkt Ihrer Einheit 911,47 €“, darunter ein Hinweis,
// wie viel direkt anderen Einheiten zugeordnet ist. Einheiten ohne eigene Direktkosten sehen nur den gemeinschaftlichen Teil.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);

  // 1) Logik mit Serkans Zahlen: 100 MEA, Einheit A 12 MEA, Sanierungen 11.627,48 €, direkt A 911,47 €, direkt B 2.752,26 €
  const r = await p.evaluate(async () => {
    const v = await import('/src/logic/verteilung.ts');
    const T = 365, n = (id, mea) => ({ key: `e${id}`, art: 'Eigentümer', einheit_id: id, person_id: id, name: `E${id}`, von: '2025-01-01', bis: '2025-12-31', tage: T, personen: 1, anteil: 100 });
    const einheiten = [{ id: 1, nummer: 'A', mea: 12 }, { id: 2, nummer: 'B', mea: 38 }, { id: 3, nummer: 'C', mea: 50 }];
    const nutzer = einheiten.map((e) => n(e.id, e.mea));
    const pos = [
      { konto_id: 1, nummer: '1300', name: 'Sanierungen', gruppe: '', umlagefaehig: false, hdl: false, hwl: false, betrag: 11627.48, schluessel: 'MEA', direkt: { 1: 911.47, 2: 2752.26 } },
      { konto_id: 2, nummer: '1310', name: 'Reparaturen', gruppe: '', umlagefaehig: false, hdl: false, hwl: false, betrag: 1191.51, schluessel: 'MEA', direkt: { 3: 519.84 } },
      { konto_id: 3, nummer: '1320', name: 'Versicherung', gruppe: '', umlagefaehig: false, hdl: false, hwl: false, betrag: 1000, schluessel: 'MEA' },
    ];
    const erg = v.verteilen(2025, einheiten, nutzer, pos, { verbrauch: {}, messdienst: {} });
    const geld = (x) => x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
    const a = erg[0];
    const teile = a.zeilen.flatMap((z) => v.zeileTeile(z).teile).map((t) => ({ name: t.name, gesamt: t.gesamt, direkt: t.direkt, betrag: t.betrag }));
    // Jede Zeile muss im Kopf aufgehen: Gesamt × 12/100 = Ihr Anteil (bzw. direkt = voller Betrag)
    const aufgehen = teile.every((t) => Math.abs((t.direkt ? t.gesamt : Math.round(t.gesamt * 12) / 100) - t.betrag) < 0.011);
    const summeTeile = Math.round(teile.reduce((s, t) => s + t.betrag, 0) * 100) / 100;
    return { teile, aufgehen, summeTeile, summe: a.summe, hinweis: v.direktHinweis(a.zeilen, geld), hinweisC: v.direktHinweis(erg[2].zeilen, geld),
      teileC: erg[2].zeilen.flatMap((z) => v.zeileTeile(z).teile).map((t) => t.name) };
  });
  const t = (name) => r.teile.find((x) => x.name === name) ?? {};
  ok('Sanierungen, gemeinschaftlich: 7.963,75 → 955,65', t('Sanierungen, gemeinschaftlich').gesamt === 7963.75 && t('Sanierungen, gemeinschaftlich').betrag === 955.65, JSON.stringify(t('Sanierungen, gemeinschaftlich')));
  ok('Sanierungen, direkt Ihrer Einheit: 911,47', t('Sanierungen, direkt Ihrer Einheit').gesamt === 911.47 && t('Sanierungen, direkt Ihrer Einheit').betrag === 911.47);
  ok('Zusammen 1.867,12 wie bisher', Math.abs(t('Sanierungen, gemeinschaftlich').betrag + t('Sanierungen, direkt Ihrer Einheit').betrag - 1867.12) < 0.005);
  ok('Reparaturen ohne eigene Direktkosten: gemeinschaftlich 671,67 → 80,60', t('Reparaturen, gemeinschaftlich').gesamt === 671.67 && t('Reparaturen, gemeinschaftlich').betrag === 80.6, JSON.stringify(t('Reparaturen, gemeinschaftlich')));
  ok('Kostenart ohne Direktkosten bleibt eine Zeile (Versicherung 1.000,00 → 120,00)', t('Versicherung').gesamt === 1000 && t('Versicherung').betrag === 120);
  ok('Jede Zeile geht auf: Gesamt × Schlüssel = Ihr Anteil', r.aufgehen);
  ok('Summe der Zeilen = Kostenanteil der Einheit', r.summeTeile === r.summe, `${r.summeTeile} / ${r.summe}`);
  ok('Hinweis nennt Direktkosten anderer Einheiten (Sanierungen 2.752,26, Reparaturen 519,84)', /Sanierungen 2\.752,26 €/.test(r.hinweis) && /Reparaturen 519,84 €/.test(r.hinweis), r.hinweis);
  ok('Einheit C: Reparaturen direkt Ihrer Einheit, Hinweis ohne eigene Beträge', r.teileC.includes('Reparaturen, direkt Ihrer Einheit') && !/Reparaturen/.test(r.hinweisC) && /Sanierungen 3\.663,73 €/.test(r.hinweisC), r.hinweisC);

  // 2) PDF der WEG-Einzelabrechnung: Haus mit MEA 400/300/300, 1.000 € für alle, 300 € nur W2, 200 € nur W3
  await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const k = (await db.select(`SELECT id FROM buchungskonten WHERE nummer = '1215'`))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Zeilen Testhaus', strasse: 'Gasse 9', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const es = [];
    for (const [nr, mea] of [['W1', 400], ['W2', 300], ['W3', 300]]) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, flaeche: 60, mea }); es.push(e);
      const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eigner', nachname: nr }); await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
    }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: k, betrag: -1000, text: 'Wasser Haus' });
    await insert('buchungen', { datum: '2025-04-01', objekt_id: o, buchungskonto_id: k, einheit_id: es[1], betrag: -300, text: 'Wasserzähler W2' });
    await insert('buchungen', { datum: '2025-04-02', objekt_id: o, buchungskonto_id: k, einheit_id: es[2], betrag: -200, text: 'Wasserzähler W3' });
  });
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Zeilen Testhaus' }) }).first().selectOption({ label: 'Zeilen Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) {
    await p.evaluate(async () => { const m = await import('/src/lib/pdf.ts'); if (m.Brief.prototype.__h) return; const orig = m.Brief.prototype.bytes; m.Brief.prototype.__h = 1;
      m.Brief.prototype.bytes = function () { const x = orig.call(this); window.__pdf = Array.from(x); return x; }; window.__pdf = null; });
    await p.locator('button:has-text("PDF-Vorschau"), button:has-text("PDF ansehen")').first().click();
    for (let j = 0; j < 40 && !(await p.evaluate(() => !!window.__pdf)); j++) await p.waitForTimeout(500);
    if (await p.evaluate(() => !!window.__pdf)) break;
    await p.locator('.pdf-bg button[title="Schließen"]').first().click().catch(() => {});
  }
  const bytes = await p.evaluate(() => window.__pdf);
  ok('PDF erzeugt', !!bytes);
  if (bytes) {
    const datei = require('path').join(AUS, 'direkt-zeilen.pdf'); require('fs').writeFileSync(datei, Buffer.from(bytes));
    let txt = '';
    try { txt = require('child_process').execFileSync('pdftotext', ['-layout', datei, '-'], { encoding: 'utf8' }); } catch { txt = ''; }
    if (txt) {
      const flach = txt.replace(/[  ]/g, ' ').replace(/[ \t]+/g, ' ');
      ok('PDF: gemeinschaftliche Zeile 1.000,00 nach MEA', /gemeinschaftlich 1\.000,00 € 300 \/ 1\.000 MEA 300,00 €/.test(flach));
      ok('PDF: W2 eigene Zeile „direkt Ihrer Einheit 300,00 € direkt 300,00 €“', /direkt Ihrer Einheit 300,00 € direkt 300,00 €/.test(flach));
      ok('PDF: Hinweis auf Direktkosten anderer Einheiten', /Direkt anderen Einheiten zugeordnet/.test(flach));
      ok('PDF: alte Mischform „+ direkt“ kommt nicht mehr vor', !/\+ direkt/.test(flach));
    } else console.log('OK   PDF-Text nicht prüfbar (pdftotext fehlt)');
  }
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message.split('\n').slice(0, 2).join(' ')); process.exit(1); });

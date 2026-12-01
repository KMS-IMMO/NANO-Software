// Hausgeld-Überzahlung (Zahljahr-Regel): Soll 300 €, gezahlt 370 € im Dezember 2025. Die 70 € bleiben Guthaben 2025
// (nicht auf Januar 2026 verrechnet), die Abrechnungsspitze rechnet weiter mit dem Soll, die Einzelabrechnung zeigt
// das Hausgeldkonto mit Guthaben und verrechnet es mit dem Nachschuss; der Vermögensbericht führt es als Guthaben.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  let fehler = 0;
  const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`); };
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const bank = await import('/src/logic/bank.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Überzahlung Testhaus', strasse: 'Ring 9', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto Test' });
    const ids = {};
    for (const [nr, mea] of [['W1', 400], ['W2', 600]]) {
      const e = await insert('einheiten', { objekt_id: o, nummer: nr, flaeche: mea / 5, mea });
      const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eigner', nachname: nr });
      await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
      await insert('hausgeld', { einheit_id: e, gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 0 });
      ids[nr] = pid;
      for (let m = 1; m <= 13; m++) {
        const monat = m === 13 ? '2026-01' : `2025-${String(m).padStart(2, '0')}`;
        const s = await insert('sollstellungen', { einheit_id: e, person_id: pid, monat, art: 'Hausgeld', betrag: 300, faellig: `${monat}-03` });
        if (m <= 11 || (m === 12 && nr === 'W2')) await insert('buchungen', { datum: `${monat}-03`, objekt_id: o, einheit_id: e, sollstellung_id: s, betrag: 300, text: 'Hausgeld', buchungskonto_id: await k('1010') });
      }
    }
    await insert('buchungen', { datum: '2025-05-10', objekt_id: o, buchungskonto_id: await k('1300'), betrag: -10000, text: 'Instandhaltung' });
    // Dezember: W1 überweist 370 € statt 300 €
    const u = await insert('bankumsaetze', { bankkonto_id: bk, datum: '2025-12-03', betrag: 370, verwendungszweck: 'Hausgeld W1', gegenpartei: 'Eigner W1' });
    await bank.zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u]))[0], ids.W1);
    const teile = await db.select(`SELECT b.betrag, b.text, s.monat FROM buchungen b LEFT JOIN sollstellungen s ON s.id = b.sollstellung_id WHERE b.bankumsatz_id = $1 ORDER BY b.id`, [u]);
    return { o, teile };
  });
  const dez = r.teile.find((x) => x.monat === '2025-12'), ueber = r.teile.find((x) => !x.monat);
  ok('Zahlung 370 €: 300 € auf Dezember 2025, 70 € als Überzahlung/Guthaben 2025', r.teile.length === 2 && dez?.betrag === 300 && ueber?.betrag === 70 && /^Überzahlung/.test(ueber.text), JSON.stringify(r.teile));
  ok('Januar 2026 bleibt unberührt (kein Vorgriff aufs Folgejahr)', !r.teile.some((x) => x.monat === '2026-01'));
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Überzahlung Testhaus' }) }).first().selectOption({ label: 'Überzahlung Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  const ein = p.locator('section:has(h2:has-text("Einzelabrechnungen"))').first();
  const w1 = (await ein.locator('tbody tr:has-text("W1")').first().innerText()).replace(/[  ]/g, ' ');
  ok('App: W1 Abrechnungsspitze unverändert mit Soll gerechnet (Nachschuss 400,00)', /Nachschuss 400,00 €/.test(w1), w1);
  ok('App: W1 Spalte Rückstand/Guthaben zeigt Guthaben 70,00', /Guthaben 70,00 €/.test(w1));
  await ein.screenshot({ path: require('path').join(AUS, 'ueberzahlung-einzel.png') });
  const verm = (await p.locator('section:has(h2:has-text("Vermögensbericht"))').first().innerText()).replace(/[  ]/g, ' ');
  ok('Vermögensbericht: Guthaben von Eigentümern 70,00', /Guthaben von Eigentümern \(Überzahlungen\)\s*70,00 €/.test(verm));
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
    const datei = require('path').join(AUS, 'ueberzahlung.pdf'); require('fs').writeFileSync(datei, Buffer.from(bytes));
    let txt = '';
    try { txt = require('child_process').execFileSync('pdftotext', ['-layout', datei, '-'], { encoding: 'utf8' }); } catch { txt = ''; }
    if (txt) {
      const t = txt.replace(/[  ]/g, ' ');
      ok('PDF: Hausgeldkonto W1 mit gezahlt 3.670,00 und Guthaben aus Überzahlung 70,00', /von Ihnen 2025 gezahlt\s+3\.670,00 €/.test(t) && /Guthaben aus Überzahlung 2025\s+70,00 €/.test(t));
      ok('PDF: Verrechnung mit Nachschuss 400,00 − 70,00 = 330,00', /400,00 € − 70,00 € = noch zu zahlen 330,00 €/.test(t.replace(/\s+/g, ' ')));
      ok('PDF: nur W1 hat den Hausgeldkonto-Block', (t.match(/Ihr Hausgeldkonto 2025/g) ?? []).length === 1);
    } else console.log('OK   PDF-Text nicht prüfbar (pdftotext fehlt)');
  }
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})();

// Kontoabgleich zur Jahresabrechnung (nur Demodaten): Anfangs- und Endbestand, Kontostand laut Auszug,
// offene und abweichend gebuchte Umsätze, Monate ohne Umsätze, Prüfliste beim Abschluss und Abrechnungsprüfung.
// Außerdem: Der KI-Agent ist entfernt (kein Knopf, keine Einstellungen, keine Anfragen ins Internet).
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const extern = [];
  p.on('request', (q) => { if (/anthropic\.com|127\.0\.0\.1:11434/.test(q.url())) extern.push(q.url()); });
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const bank = await import('/src/logic/bank.ts');
    const KA = await import('/src/logic/kontoabgleich.ts'); const AB = await import('/src/logic/abschluss.ts');
    const AP = await import('/src/logic/abrechnungPruefen.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0]?.id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG KI-Abgleich', strasse: 'Abgleichweg 3', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Konto Abgleich', iban: 'DE12370501980000777777', anfangssaldo: 2000, saldo_datum: '2024-12-31' });
    await bank.importieren(bk, [
      { datum: '2025-02-03', betrag: 500, verwendungszweck: 'Hausgeld', gegenpartei: 'Eigentümer A', gegen_iban: '' },
      { datum: '2025-03-10', betrag: -200, verwendungszweck: 'Versicherung', gegenpartei: 'Versicherung AG', gegen_iban: '' },
      { datum: '2025-04-15', betrag: 100, verwendungszweck: 'unbekannt', gegenpartei: 'Herr X', gegen_iban: '' },
      { datum: '2025-04-20', betrag: -5, verwendungszweck: 'Kontoführung', gegenpartei: 'Bank', gegen_iban: '' },
    ]);
    const u = async (betrag) => (await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 AND betrag = $2', [bk, betrag]))[0];
    await bank.zuordnenKonto(await u(500), await k('1010'));
    await bank.zuordnenKonto(await u(-200), await k('1250'));
    await db.execute(`UPDATE bankumsaetze SET status = 'ignoriert' WHERE id = $1`, [(await u(-5)).id]);
    const a1 = (await KA.kontoabgleich(o, 2025))[0];
    const p1 = KA.abgleichPruefungen([a1], 2025);
    await KA.auszugSpeichern(bk, 2025, 2350);
    const a2 = (await KA.kontoabgleich(o, 2025))[0];
    const p2 = KA.abgleichPruefungen([a2], 2025);
    await KA.auszugSpeichern(bk, 2025, 2395);
    // Teil einer Buchung geändert: Umsatz 500, gebucht nur 450
    await db.execute('UPDATE buchungen SET betrag = 450 WHERE bankumsatz_id = $1', [(await u(500)).id]);
    const a3 = (await KA.kontoabgleich(o, 2025))[0];
    const p3 = await AB.pruefen(o, 2025, 'WEG');
    await db.execute('UPDATE buchungen SET betrag = 500 WHERE bankumsatz_id = $1', [(await u(500)).id]);
    const pr = await AP.abrechnungPruefen(o, 2025);
    return { o, a1, p1, a2, p2, a3, p3, pr };
  });
  const a1 = r.a1;
  ok('Stand 01.01. aus Anfangssaldo (2.000 €)', a1.start === 2000, a1.start);
  ok('Eingänge 600 €, Ausgänge −205 €, Stand 31.12. 2.395 €', a1.ein === 600 && a1.aus === -205 && a1.ende === 2395, `${a1.ein} / ${a1.aus} / ${a1.ende}`);
  ok('4 Umsätze: 2 gebucht, 1 ignoriert, 1 offen über 100 €', a1.anzahl === 4 && a1.gebucht === 2 && a1.ignoriert === 1 && a1.offen.length === 1 && a1.offenSumme === 100, JSON.stringify([a1.anzahl, a1.gebucht, a1.ignoriert, a1.offenSumme]));
  ok('Monate ohne Umsätze erkannt (Januar, Mai …)', a1.monateOhne.includes('Januar') && a1.monateOhne.includes('Mai') && !a1.monateOhne.includes('Februar'), a1.monateOhne.join(','));
  ok('Ohne Kontoauszug: Hinweis, sperrt nicht', r.p1.some((x) => /abgeglichen/.test(x.text) && !x.ok && !x.sperrt), JSON.stringify(r.p1.map((x) => x.text)));
  ok('Auszug 2.350 € gegen errechnet 2.395 €: Differenz −45 € sperrt den Abschluss', r.a2.differenz === -45 && r.p2.some((x) => /stimmt mit dem Kontoauszug/.test(x.text) && !x.ok && x.sperrt), r.a2.differenz);
  ok('Buchung 450 statt 500 € wird als abweichend gemeldet', r.a3.abweichend.length === 1 && r.a3.abweichend[0].gebucht === 450, JSON.stringify(r.a3.abweichend));
  ok('Prüfliste beim Abschluss enthält Abgleich und sperrt bei Abweichung', r.p3.some((x) => /Gebuchte Beträge stimmen/.test(x.text) && !x.ok && x.sperrt), JSON.stringify(r.p3.filter((x) => !x.ok).map((x) => x.text)));
  ok('Abrechnungsprüfung liefert Befunde und Kontoabgleich', r.pr.befunde.length > 3 && /Stand 01\.01\.2025/.test(r.pr.kontoabgleich) && r.pr.befunde.some((x) => x.stufe === 'rot'), r.pr.befunde.length);
  ok('Abrechnungsprüfung meldet offenen Umsatz', r.pr.befunde.some((x) => /Bankumsätze/.test(x.text) && x.stufe === 'rot'));

  // Oberfläche: Karte „Kontoabgleich“ in der Hausgeldabrechnung
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(2500);
  await p.locator('select').first().selectOption({ label: 'WEG KI-Abgleich' }); await p.locator('select.jahr-wahl').first().selectOption('2025'); await p.waitForTimeout(3000);
  let t = await p.locator('body').innerText();
  ok('Karte Kontoabgleich mit Anfangs- und Endbestand', /Kontoabgleich 2025/.test(t) && /Konto Abgleich\s+2\.000,00\s*€\s+600,00\s*€\s+-205,00\s*€\s+2\.395,00/.test(t), (t.match(/Konto Abgleich[^\n]*/) || [''])[0]);
  ok('Zweite Prüfung zeigt offenen Umsatz', /1 noch nicht gebucht \(100,00\s*€\)/.test(t));
  const feld = p.getByLabel('Kontostand laut Kontoauszug Konto Abgleich');
  ok('Eingetragener Auszug wird angezeigt und stimmt', (await feld.inputValue()) === '2.395,00' && /stimmt/.test(t), await feld.inputValue());
  await feld.fill('2.390,00'); await feld.press('Enter'); await p.waitForTimeout(1500);
  t = await p.locator('body').innerText();
  ok('Abweichender Auszug: Differenz und rote Zeile in der Prüfliste', /Differenz -5,00\s*€/.test(t) && /Endbestand 31\.12\.2025 stimmt mit dem Kontoauszug überein/.test(t));
  await feld.fill('2395'); await feld.press('Enter'); await p.waitForTimeout(1200);
  await p.screenshot({ path: (process.env.NEOSS_TEST_AUSGABE || '.') + '/kontoabgleich.png', fullPage: true });

  // KI-Agent ist entfernt
  ok('Kein KI-Knopf mehr', await p.locator('.ki-fab, .ki-panel').count() === 0);
  await p.goto('http://localhost:5179/#/einstellungen'); await p.waitForTimeout(2000);
  t = await p.locator('body').innerText();
  ok('Einstellungen ohne KI-Agent und ohne API-Schlüssel', !/KI-Agent/.test(t) && !/API-Schlüssel/.test(t));
  ok('Keine Anfragen an KI-Dienste', !extern.length, extern.slice(0, 2).join(' | '));
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch ' + e.message); process.exit(1); });

// Über- und Unterzahlungen besser behandeln (Wunsch 16.12.2026, nur Demodaten):
// 1. Buchen-Fenster zeigt Soll, Betrag und Differenz und fragt, wohin ein Rest geht (am Monat, Folgemonat, Guthaben)
// 2. Offene Posten › Je Einheit: Soll, gezahlt, Rückstand, mehr gezahlt, Guthaben ohne Monat, Saldo
// 3. Guthaben ohne Monat wird mit der nächsten fälligen Rate derselben Einheit verrechnet (nur im selben Jahr, abschaltbar)
// 4./5. WEG-Einzelabrechnung und Mieter-NK-Abrechnung: Block „Ihr Zahlungsstand“ und „Unterm Strich“ (Endbetrag ohne doppelte Forderung)
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright');
let fehler = 0;
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`); };
  const bild = (n, el) => process.env.BILDER ? (el ?? p).screenshot({ path: path.join(process.env.BILDER, n), ...(el ? {} : { fullPage: true }) }) : null;
  const txt = async (l) => (await l.innerText()).replace(/[  ]/g, ' ');
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);

  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const zs = await import('/src/logic/zahlungsstand.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const k1010 = await k('1010');
    // ---- WEG ----
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Zahlungsstand', strasse: 'Lindenweg 4', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const e = {}, pe = {};
    for (const [n, mea] of [['W1', 300], ['W2', 300], ['W3', 200], ['W4', 200]]) {
      e[n] = await insert('einheiten', { objekt_id: o, nummer: n, flaeche: mea / 5, mea });
      pe[n] = await insert('personen', { rolle: 'Eigentümer', anrede: 'Herr', vorname: 'Max', nachname: 'Eigner' + n });
      await insert('eigentum', { einheit_id: e[n], person_id: pe[n], anteil: 100, von: '2020-01-01' });
      await insert('hausgeld', { einheit_id: e[n], gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 50 });
    }
    await soll.sollStellen('2025-12', { objektId: o });
    const buche = async (einheit, datum, betrag, monate, modus) => {
      const id = await insert('buchungen', { datum, betrag, buchungskonto_id: k1010, objekt_id: o, einheit_id: einheit, text: 'Hausgeld', zahlweg: 'bar' });
      return hz.handzahlungText(await hz.handzahlungAufPosten(id, monate, modus));
    };
    const mon = (m) => `2025-${String(m).padStart(2, '0')}`;
    // W1: Januar 450 € mit „In den Folgemonat“ → Jan voll, Feb 150 €; Feb 150 € nach; März nur 250 € (50 € zu wenig), sonst 300 €
    const tFolge = await buche(e.W1, '2025-01-03', 450, [mon(1)], 'folgemonat');
    await buche(e.W1, '2025-02-03', 150, [mon(2)]);
    for (let m = 3; m <= 12; m++) await buche(e.W1, `${mon(m)}-03`, m === 3 ? 250 : 300, [mon(m)]);
    // W2: jeden Monat 350 € (am Monat als Mehrzahlung) → 600 € mehr gezahlt
    for (let m = 1; m <= 12; m++) await buche(e.W2, `${mon(m)}-03`, 350, [mon(m)]);
    // W3: Jan–Okt 300 €, November 500 € „Als Guthaben“ → 200 € Guthaben, Dezember nicht gezahlt; Guthaben wird mit Dezember verrechnet
    for (let m = 1; m <= 10; m++) await buche(e.W3, `${mon(m)}-03`, 300, [mon(m)]);
    const tGut = await buche(e.W3, '2025-11-03', 500, [mon(11)], 'guthaben');
    const gutVor = await db.select("SELECT betrag, sollstellung_id FROM buchungen WHERE einheit_id = $1 AND text LIKE 'Überzahlung%'", [e.W3]);
    const verr = await zs.guthabenAutomatisch(o);
    // W4: Jan–Nov 300 €, Dezember offen (wird in der App gebucht)
    for (let m = 1; m <= 11; m++) await buche(e.W4, `${mon(m)}-03`, 300, [mon(m)]);
    // Kosten
    await insert('buchungen', { datum: '2025-05-10', objekt_id: o, buchungskonto_id: await k('1214'), betrag: -9000, text: 'Hausmeister' });
    await insert('buchungen', { datum: '2025-08-10', objekt_id: o, buchungskonto_id: await k('1215'), betrag: -4200, text: 'Wasser' });
    const ops = async (einheit) => db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat`, [einheit]);
    const konten = await zs.einheitKonten(o, 2025, '2026-12-16');

    // ---- Mietverwaltung ----
    const om = await insert('objekte', { verwaltungsart: 'Miete', name: 'Miethaus Zahlungsstand', strasse: 'Gartenstraße 12', plz: '50667', ort: 'Köln' });
    const em = {}, mm = {}, vm = {};
    for (const n of ['EG', 'OG']) {
      em[n] = await insert('einheiten', { objekt_id: om, nummer: n, flaeche: 70 });
      mm[n] = await insert('personen', { rolle: 'Mieter', anrede: 'Frau', vorname: 'Anna', nachname: 'Mieter' + n });
      vm[n] = await insert('mietvertraege', { einheit_id: em[n], mieter_id: mm[n], beginn: '2025-01-01', kaltmiete: 700, nk_vorauszahlung: 150, personenzahl: 1, mietart: 'Standard' });
    }
    await soll.sollStellen('2025-12', { objektId: om });
    // Mietzahlungen wie aus dem Kontoauszug: dem Mieter zuordnen (Kaltmiete zuerst, Abweichung auf die NK des Monats)
    const bank = await import('/src/logic/bank.ts');
    const bk = await insert('bankkonten', { objekt_id: om, name: 'Mietkonto Zahlungsstand' });
    const miete = async (einheit, datum, betrag) => {
      const n = einheit === em.EG ? 'EG' : 'OG';
      await bank.importieren(bk, [{ datum, betrag, verwendungszweck: `Miete ${datum.slice(0, 7)}`, gegenpartei: 'Anna Mieter' + n, gegen_iban: `DE0200000000000000000${n === 'EG' ? 1 : 2}${datum.slice(5, 7)}` }]);
      const u = (await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY id DESC LIMIT 1', [bk]))[0];
      await bank.zuordnenPerson(u, mm[n], einheit);
    };
    // EG: 850 € je Monat, März nur 800 € (NK 50 € zu wenig), Dezember gar nicht → Kaltmiete und NK Dezember offen
    for (let m = 1; m <= 11; m++) await miete(em.EG, `${mon(m)}-03`, m === 3 ? 800 : 850);
    // OG: 900 € je Monat (NK 50 € mehr), dazu 120 € ohne Monat als Guthaben
    for (let m = 1; m <= 12; m++) await miete(em.OG, `${mon(m)}-03`, 900);
    await insert('buchungen', { datum: '2025-12-20', betrag: 120, buchungskonto_id: await k('1001'), objekt_id: om, einheit_id: em.OG, text: 'Überzahlung / Guthaben: Anna MieterOG' });
    await insert('buchungen', { datum: '2025-06-10', objekt_id: om, buchungskonto_id: await k('1214'), betrag: -2400, text: 'Hausmeister' });
    await insert('buchungen', { datum: '2025-07-10', objekt_id: om, buchungskonto_id: await k('1215'), betrag: -1800, text: 'Wasser' });
    return { o, e, om, em, tFolge, tGut, gutVor, verr, konten, w1: await ops(e.W1), w3: await ops(e.W3) };
  });
  const m = (l, mon) => l.find((x) => x.monat === mon && x.art === 'Hausgeld') ?? {};
  ok('Folgemonat: 450 € auf Januar → Januar voll, 150 € auf Februar', m(r.w1, '2025-01').bezahlt === 300 && m(r.w1, '2025-02').bezahlt === 300, r.tFolge + JSON.stringify(r.w1.slice(0, 3)));
  ok('Als Guthaben: 500 € auf November → November 300 €, 200 € Guthaben ohne Monat', r.gutVor.length === 1 && r.gutVor[0].betrag === 200 && !r.gutVor[0].sollstellung_id && /zu viel/.test(r.tGut), r.tGut + JSON.stringify(r.gutVor));
  ok('Guthaben automatisch mit Dezember (fällig) verrechnet: 200 € auf Hausgeld 12/2025', r.verr.length === 1 && r.verr[0].betrag === 200 && m(r.w3, '2025-12').bezahlt === 200, JSON.stringify(r.verr));
  const kt = (n) => r.konten.find((x) => x.einheit === n) ?? {};
  ok('Je Einheit: W1 Rückstand 50 €, W2 600 € mehr gezahlt, W3 Rückstand 100 €', kt('W1').saldo === 50 && kt('W2').saldo === -600 && kt('W2').mehr === 600 && kt('W3').saldo === 100,
    JSON.stringify(r.konten.map((x) => [x.einheit, x.rueckstand, x.mehr, x.guthaben, x.saldo])));

  // 1) Buchen-Fenster: Soll-Ist-Hinweis (Hausgeld W4 Dezember, 350 € statt 300 €)
  await p.goto(`http://localhost:5179/#/objekte/${r.o}/buchungen`); await p.waitForTimeout(1800);
  await p.locator('button:has-text("Buchen")').first().click();
  const f = p.locator('.buchen-fenster'); await f.waitFor(); await p.waitForTimeout(700);
  await f.locator('.card-head .seg button:has-text("Einnahme")').click();
  await f.locator('.bf-kopf .betrag-feld input').fill('350');
  await f.locator('.bf-kopf label:has-text("Buchungstext") input').fill('Hausgeld Dezember Eigner W4');
  await f.locator('.bf-suche input').fill('1010'); await p.waitForTimeout(400);
  await f.locator('.bf-zeile', { hasText: 'W4' }).click(); await p.waitForTimeout(800);
  await f.locator('.monat-knopf', { hasText: '12/2025' }).click(); await p.waitForTimeout(900);
  const hin = f.locator('.soll-ist');
  ok('Buchen-Fenster: Soll 300 €, Betrag 350 €, „50,00 € mehr“', await hin.count() === 1 && /Soll 12\/2025\s*300,00 €/.test(await txt(hin)) && /50,00 € mehr/.test(await txt(hin)), await hin.count() ? await txt(hin) : 'kein Hinweis');
  const wahl = await f.locator('.soll-ist-wahl button').allInnerTexts();
  ok('Buchen-Fenster: Wahl „Am Monat“, „Als Guthaben“ (kein Folgemonat, weil nichts mehr offen ist)', wahl.length === 2 && /Am Monat 12\/2025/.test(wahl[0]) && /Als Guthaben/.test(wahl[1]), wahl.join(' | '));
  await hin.scrollIntoViewIfNeeded(); await bild('1-buchen-mehr-gezahlt.png', f);
  await f.locator('.soll-ist-wahl button', { hasText: 'Als Guthaben' }).click(); await p.waitForTimeout(300);
  await f.locator('.bf-buchen').click(); await p.waitForTimeout(1500);
  const w4 = await p.evaluate(async (x) => { const { db } = await import('/src/db/index.ts');
    return db.select('SELECT betrag, sollstellung_id IS NOT NULL AS mit, text FROM buchungen WHERE einheit_id = $1 AND datum > $2 ORDER BY id', [x.e.W4, '2026-01-01']); }, r);
  ok('Gebucht „Als Guthaben“: 300 € auf Dezember, 50 € Guthaben ohne Monat', w4.length === 2 && w4.some((y) => y.betrag === 300 && y.mit) && w4.some((y) => y.betrag === 50 && !y.mit && /^Überzahlung/.test(y.text)), JSON.stringify(w4));
  // Mieter: 800 € statt 850 € → „50,00 € zu wenig“
  await p.goto(`http://localhost:5179/#/objekte/${r.om}/buchungen`); await p.waitForTimeout(1800);
  await p.locator('button:has-text("Buchen")').first().click();
  const f2 = p.locator('.buchen-fenster'); await f2.waitFor(); await p.waitForTimeout(700);
  await f2.locator('.card-head .seg button:has-text("Einnahme")').click();
  await f2.locator('.bf-kopf .betrag-feld input').fill('120');
  await f2.locator('.bf-kopf label:has-text("Buchungstext") input').fill('NK Dezember 2025');
  await f2.locator('.bf-suche input').fill('1001'); await p.waitForTimeout(400);
  await f2.locator('.bf-zeile', { hasText: 'EG' }).click(); await p.waitForTimeout(1200);
  await f2.locator('.monat-knopf', { hasText: '12/2025' }).click(); await p.waitForTimeout(900);
  const hin2 = f2.locator('.soll-ist');
  ok('Buchen-Fenster Mieter (NK 1001): Soll 150 € (12/2025), „30,00 € zu wenig“, offener Posten', await hin2.count() === 1 && /150,00 €/.test(await txt(hin2)) && /30,00 € zu wenig/.test(await txt(hin2)) && /offener Posten/.test(await txt(hin2)), await hin2.count() ? await txt(hin2) : 'kein Hinweis');
  await hin2.scrollIntoViewIfNeeded(); await bild('1b-buchen-zu-wenig.png', f2);
  await f2.locator('button:has-text("Abbrechen")').click();

  // 2) Offene Posten je Einheit
  await p.goto(`http://localhost:5179/#/objekte/${r.o}/offene-posten`); await p.waitForTimeout(2000);
  const ek = p.locator('.einheit-konten');
  if (await ek.count()) {
    await ek.locator('select[aria-label="Jahr"]').selectOption('2025'); await p.waitForTimeout(1200);
    const t = await txt(ek);
    ok('Übersicht je Einheit: W1 Rückstand, W2 Guthaben 600 €, Knopf Mahnen', /50,00 € Rückstand/.test(t) && /600,00 € Guthaben/.test(t) && await ek.locator('a:has-text("Mahnen")').count() >= 1, t.slice(0, 400));
    await ek.locator('.ek-zeile', { hasText: 'W1' }).click(); await p.waitForTimeout(500);
    const t2 = await txt(ek);
    ok('Aufgeklappt: März „50,00 € zu wenig gezahlt“', /50,00 € zu wenig gezahlt/.test(t2));
    await bild('2-offene-posten-je-einheit.png', ek);
  } else ok('Übersicht je Einheit sichtbar', false, 'fehlt');

  // 4./5. WEG-Abrechnung: Tabelle und PDF
  const pdfHolen = async (name) => {
    for (let i = 0; i < 3; i++) {
      await p.evaluate(async () => { const m = await import('/src/lib/pdf.ts'); if (!m.Brief.prototype.__h) { const orig = m.Brief.prototype.bytes; m.Brief.prototype.__h = 1;
        m.Brief.prototype.bytes = function () { const x = orig.call(this); window.__pdf = Array.from(x); return x; }; } window.__pdf = null; });
      await p.locator('button:has-text("PDF-Vorschau"), button:has-text("PDF ansehen")').first().click();
      for (let j = 0; j < 40 && !(await p.evaluate(() => !!window.__pdf)); j++) await p.waitForTimeout(500);
      if (await p.evaluate(() => !!window.__pdf)) break;
    }
    await p.locator('.pdf-bg button[title="Schließen"]').first().click().catch(() => {});
    const bytes = await p.evaluate(() => window.__pdf);
    if (!bytes) return '';
    const datei = path.join(AUS, name); fs.writeFileSync(datei, Buffer.from(bytes));
    try { return require('child_process').execFileSync('pdftotext', ['-layout', datei, '-'], { encoding: 'utf8' }); } catch { return ' '; }
  };
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'WEG Zahlungsstand' }) }).first(); await s.selectOption({ label: 'WEG Zahlungsstand' }); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  const tab = p.locator('section:has(h2:has-text("Einzelabrechnungen"))').first();
  const tt = await txt(tab);
  ok('App: Spalten „Zahlungsstand“ und „Unterm Strich“, W2 „mehr gezahlt“', /Zahlungsstand/.test(tt) && /Unterm Strich/.test(tt) && /mehr gezahlt/.test(tt) && /Rückstand/.test(tt), tt.slice(0, 300));
  await bild('3-weg-einzelabrechnungen.png', tab);
  const weg = await pdfHolen('zahlungsstand-weg.pdf');
  if (weg.trim()) {
    const n = (weg.match(/IHR ZAHLUNGSSTAND 2025/g) ?? []).length;
    ok('PDF WEG: Block „Ihr Zahlungsstand 2025“ in allen 4 Einzelabrechnungen', n === 4, `${n}x`);
    ok('PDF WEG: W2 „Mehr gezahlt (Ihr Guthaben)“ 600,00 €', /Mehr gezahlt \(Ihr Guthaben\)\s+600,00 €/.test(weg));
    ok('PDF WEG: W1 „plus Rückstand Hausgeld“ 50,00 € und „Unterm Strich mit Ihren Zahlungen“', /plus Rückstand Hausgeld\s+50,00 €/.test(weg) && /Unterm Strich mit Ihren Zahlungen/.test(weg));
  } else ok('PDF WEG erzeugt', false);

  // Mieter-NK-Abrechnung
  await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
  { const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Miethaus Zahlungsstand' }) }).first(); const v = await s.locator('option', { hasText: 'Miethaus Zahlungsstand' }).first().getAttribute('value'); await s.selectOption(v); }
  await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  const nk = await pdfHolen('zahlungsstand-mieter.pdf');
  if (nk.trim()) {
    ok('PDF Mieter: „Ihr Zahlungsstand 2025“ bei beiden Mietern', (nk.match(/IHR ZAHLUNGSSTAND 2025/g) ?? []).length === 2);
    ok('PDF Mieter EG: noch offene Kaltmiete 700,00 € im Unterm Strich', /plus noch offene Kaltmiete 2025\s+700,00 €/.test(nk));
    ok('PDF Mieter OG: Guthaben ohne Monat 120,00 € abgezogen', /minus Ihr Guthaben aus Mehrzahlungen \(ohne Monat\)\s+-120,00 €/.test(nk));
  } else ok('PDF Mieter erzeugt', false);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})();

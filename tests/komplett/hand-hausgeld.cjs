// Von Hand gebuchtes Hausgeld (Buchen-Fenster, Konto 1010, Einheit) spiegelt sich in den Sollstellungen (10.12.2026, nur Demodaten):
// Monat aus Text oder Datum, mehrere Monate, Hausgeld + Rücklage getrennt, Teilzahlung, Überzahlung, kein Posten.
// Abweichungen erscheinen in der Meldung und unter Sollstellungen › Abweichungen; dort lässt sich eine lose Zahlung verteilen.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Handbuchung', strasse: 'Weg 1', plz: '50667', ort: 'Köln' });
    const e = {};
    for (const n of ['W1', 'W2', 'W3', 'W4']) {
      e[n] = await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 50 });
      const pers = await insert('personen', { rolle: 'Eigentümer', nachname: 'Hand' + n });
      await insert('eigentum', { einheit_id: e[n], person_id: pers, anteil: 100, zahlweise: n === 'W2' ? 'getrennt' : null });
      if (n !== 'W4') await insert('hausgeld', { einheit_id: e[n], gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 50 });
    }
    await soll.sollStellen('2025-12', { objektId: o });
    await db.execute("DELETE FROM sollstellungen WHERE einheit_id = $1 AND monat > '2025-02'", [e.W3]);
    const k = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1010'"))[0].id;
    const buche = async (einheit, datum, betrag, text) => {
      const id = await insert('buchungen', { datum, betrag, buchungskonto_id: k, objekt_id: o, einheit_id: einheit, text, zahlweg: 'bar' });
      const v = await hz.handzahlungAufPosten(id);
      return { id, v, t: hz.handzahlungText(v) };
    };
    const ops = async (einheit) => db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [einheit]);
    const a = await buche(e.W1, '2025-03-05', 300, 'Hausgeld März');
    const b2 = await buche(e.W1, '2025-01-04', 600, '');
    const c = await buche(e.W1, '2025-04-03', 100, 'Hausgeld April');
    const d = await buche(e.W2, '2025-01-03', 300, 'Hausgeld + Rücklage');
    const f = await buche(e.W3, '2025-01-03', 700, 'Hausgeld');
    const g = await buche(e.W4, '2025-01-03', 300, 'Hausgeld');
    // Ältere Handbuchung (vor dem Update): 600 € im Mai ohne Posten, passt nicht in einen Posten
    const lose = await insert('buchungen', { datum: '2025-05-02', betrag: 600, buchungskonto_id: k, objekt_id: o, einheit_id: e.W1, text: 'Hausgeld Mai und Juni', zahlweg: 'bar' });
    const rows = async (id) => db.select('SELECT betrag, sollstellung_id, aufteilung, text FROM buchungen WHERE id = $1 OR aufteilung = $1 ORDER BY id', [id]);
    return { o, e, lose, a, b2, c, d, f, g, w1: await ops(e.W1), w2: await ops(e.W2), w3: await ops(e.W3), rB: await rows(b2.id), rF: await rows(f.id), rG: await rows(g.id),
      summe: (await db.select('SELECT ROUND(SUM(betrag), 2) AS s FROM buchungen WHERE objekt_id = $1', [o]))[0].s };
  });
  const m = (l, mon, art = 'Hausgeld') => l.find((x) => x.monat === mon && x.art === art) ?? {};
  ok('Text nennt März: März-Hausgeld bezahlt, Januar/Februar als noch offen gemeldet', m(r.w1, '2025-03').bezahlt === 300 && /Hausgeld 03\/2025 300,00/.test(r.a.t) && /Noch offen: Hausgeld 01\/2025/.test(r.a.t), r.a.t);
  ok('600 € im Januar: Januar und Februar bezahlt, zwei Teile als eine Aufteilung', m(r.w1, '2025-01').bezahlt === 300 && m(r.w1, '2025-02').bezahlt === 300
    && r.rB.length === 2 && r.rB.every((x) => x.sollstellung_id && x.aufteilung === r.b2.id), JSON.stringify(r.rB));
  ok('100 € im April: Teilzahlung, Abweichung „noch 200,00 € offen“', m(r.w1, '2025-04').bezahlt === 100 && /noch 200,00 € offen/.test(r.c.t) && /zu wenig/.test(r.c.t), r.c.t);
  ok('Getrennte Zahlweise: 300 € auf Hausgeld 250 + Rücklage 50', m(r.w2, '2025-01').bezahlt === 250 && m(r.w2, '2025-01', 'Rücklage').bezahlt === 50, JSON.stringify(r.w2.slice(0, 2)));
  ok('700 € bei nur zwei Posten: 600 verbunden, 100 als Guthaben, Abweichung „zu viel“', m(r.w3, '2025-01').bezahlt === 300 && m(r.w3, '2025-02').bezahlt === 300
    && r.rF.length === 3 && /^Überzahlung/.test(r.rF[2].text) && r.rF[2].betrag === 100 && /100,00 € zu viel/.test(r.f.t), r.f.t + ' ' + JSON.stringify(r.rF));
  ok('Kein Hausgeld-Posten: Buchung bleibt wie sie ist, Meldung „keinen offenen“', r.g.v.keinPosten && r.rG.length === 1 && !r.rG[0].sollstellung_id && /keinen offenen Hausgeld/.test(r.g.t), r.g.t);
  ok('Summe der Buchungen unverändert (Teilen ändert keinen Betrag)', Math.abs(r.summe - 2900) < 0.005, r.summe);

  // Sollstellungen: Abweichungen anzeigen und lose Zahlung verteilen
  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(1500);
  await p.locator('select').first().selectOption({ label: 'WEG Handbuchung' });
  await p.waitForTimeout(800);
  // Zeitraum Januar bis Dezember 2025
  await p.locator('select[aria-label="Jahr"]').nth(0).selectOption('2025'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Monat"]').nth(0).selectOption('1'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Jahr"]').nth(1).selectOption('2025'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Monat"]').nth(1).selectOption('12'); await p.waitForTimeout(2000);
  const t = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
  ok('Karte „Abweichungen“ zeigt lose Zahlung, Guthaben und Zahlung ohne Posten', /Abweichungen: Zahlungen ohne Posten/.test(t) && /Hausgeld Mai und Juni/.test(t) && /zu viel gezahlt/.test(t) && /kein offener Posten/.test(t), t.slice(0, 600));
  ok('Teilzahlung in der Liste: „noch 200,00 € offen“', /noch 200,00 € offen/.test(t));
  const knopf = p.locator('.abweichungen tr', { hasText: 'Hausgeld Mai und Juni' }).getByRole('button', { name: 'Auf Posten verteilen' });
  ok('Knopf „Auf Posten verteilen“ bei der losen Zahlung', await knopf.count() === 1);
  if (await knopf.count()) { await knopf.click(); await p.waitForTimeout(2000); }
  const t2 = (await p.locator('main').innerText()).replace(/\u00a0/g, ' ');
  const w1 = await p.evaluate(async (x) => { const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    return db.select(`SELECT monat, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat IN ('2025-05', '2025-06')`, [x.e.W1]); }, r);
  ok('Verteilt: Mai (Text) zuerst, Rest auf den ältesten offenen Posten (April 200 €), dann Juni 100 €', w1.find((x) => x.monat === '2025-05')?.bezahlt === 300 && w1.find((x) => x.monat === '2025-06')?.bezahlt === 100
    && /Hausgeld 05\/2025 300,00 €, Hausgeld 04\/2025 200,00 €, Hausgeld 06\/2025 100,00 €/.test(t2), JSON.stringify(w1) + ' ' + (t2.match(/In den Sollstellungen[^\n]*/) ?? [''])[0]);
  ok('Lose Zahlung nicht mehr unter Abweichungen', !/Hausgeld Mai und Juni\s*·/.test(t2) && !(await p.locator('.abweichungen tr', { hasText: 'Hausgeld Mai und Juni' }).getByRole('button', { name: 'Auf Posten verteilen' }).count()));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });

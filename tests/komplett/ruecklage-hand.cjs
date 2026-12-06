// Rücklagen: alle Werte von Hand eingeben. Auf der Seite „Rücklagen“ (Spalte „laut Kontoauszug“) und im Vermögensbericht der
// WEG-Jahresabrechnung lassen sich Anfangsbestand, Zuführung, Sonderzuführungen, Entnahmen, Zinsen und Endbestand überschreiben.
// Leeren bzw. ↺ = wieder laut Buchungen. Der Endbestand rechnet mit den Werten von Hand, das Folgejahr beginnt damit.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rücklage Handhaus', gesamt_mea: 1000, ruecklage_anfang: 10000, ruecklage_stichtag: '2024-12-31' });
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const e = await insert('einheiten', { objekt_id: o, nummer: 'W1', mea: 1000 });
    const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eva', nachname: 'Hand' });
    await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' });
    await insert('hausgeld', { einheit_id: e, gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 100 });
    for (let m = 1; m <= 12; m++) {
      const monat = `2025-${String(m).padStart(2, '0')}`;
      await insert('sollstellungen', { einheit_id: e, person_id: pid, monat, art: 'Hausgeld', betrag: 300, faellig: `${monat}-03` });
    }
    await insert('buchungen', { datum: '2025-06-10', objekt_id: o, buchungskonto_id: await k('1261'), betrag: 500, text: 'Entnahme' });
    return o;
  });
  const rl = async (j) => p.evaluate(async ([o, j]) => (await import('/src/logic/ruecklage.ts')).ruecklageJahr(o, j), [o, j]);
  let r = await rl(2025);
  ok('Ohne Eingaben: 10.000 + 1.200 − 500 = 10.700 laut Buchungen', Math.abs(r.bestand - 10700) < 0.005, JSON.stringify(r));

  // Seite Rücklagen: Werte in der Spalte „laut Kontoauszug“ eingeben
  await p.goto(`http://localhost:5179/#/objekte/${o}/ruecklagen`); await p.waitForTimeout(2500);
  await p.locator('.rl-kopf select, .rl-kopf input').first().selectOption?.('2025').catch(() => {});
  await p.waitForTimeout(1500);
  const feld = (l) => p.locator(`input[aria-label="${l}"]`);
  const setzen = async (l, w) => { await feld(l).click(); await feld(l).fill(w); await feld(l).press('Enter'); await p.waitForTimeout(1200); };
  ok('Rücklagen: Felder für alle Positionen', await feld('Zuführungen laut Kontoauszug 2025').count() === 1 && await feld('Sonderzuführungen laut Kontoauszug 2025').count() === 1
    && await feld('Zinsen laut Kontoauszug 2025').count() === 1 && await feld('Entnahmen laut Kontoauszug 2025').count() === 1
    && await feld('Anfangsbestand 01.01.2025 laut Kontoauszug').count() === 1 && await feld('Endbestand 31.12.2025 laut Kontoauszug').count() === 1);
  await setzen('Zuführungen laut Kontoauszug 2025', '1500');
  await setzen('Sonderzuführungen laut Kontoauszug 2025', '250');
  await setzen('Entnahmen laut Kontoauszug 2025', '800');
  await setzen('Zinsen laut Kontoauszug 2025', '12,5');
  const a = await p.evaluate(async (o) => (await import('/src/logic/ruecklage.ts')).auszugLesen(o, 2025), o);
  ok('Gespeichert: Zuführung 1.500, Sonder 250, Entnahme 800 (positiv), Zinsen 12,50', a.zufuehrung === 1500 && a.sonder === 250 && a.entnahme === 800 && a.zinsen === 12.5, JSON.stringify(a));
  ok('Entnahme wird als −800,00 angezeigt', (await feld('Entnahmen laut Kontoauszug 2025').inputValue()) === '-800,00', await feld('Entnahmen laut Kontoauszug 2025').inputValue());
  r = await rl(2025);
  ok('Jahresabrechnung rechnet mit den Werten von Hand: 10.000 + 1.500 + 250 − 800 + 12,50 = 10.962,50', Math.abs(r.bestand - 10962.5) < 0.005 && Math.abs(r.buchungen.bestand - 10700) < 0.005, JSON.stringify(r));
  const r26 = await rl(2026);
  ok('Folgejahr beginnt mit dem Endbestand von Hand (10.962,50)', Math.abs(r26.anfangsbestand - 10962.5) < 0.005, JSON.stringify(r26));

  // Vermögensbericht der WEG-Jahresabrechnung: Anfangsbestand überschreiben, Zuführung zurücksetzen
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Rücklage Handhaus' }) }).first().selectOption({ label: 'Rücklage Handhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
  const sec = p.locator('section:has(h2:has-text("Vermögensbericht"))').first();
  const txt = async () => (await sec.innerText()).replace(/[  ]/g, ' ');
  ok('Abrechnung zeigt die Werte von Hand', (await feld('Rücklage Zuführung 2025').inputValue()) === '1.500,00' && (await feld('Rücklage Sonderzuführungen 2025').inputValue()) === '250,00'
    && (await feld('Rücklage Entnahmen 2025').inputValue()) === '-800,00' && /Endbestand 31\.12\.2025\s*10\.962,50 €/.test(await txt()), await txt());
  await setzen('Rücklage Anfangsbestand 01.01.2025', '9.000,00'); await p.waitForTimeout(1500);
  ok('Anfangsbestand von Hand 9.000 → Endbestand 9.962,50', /Endbestand 31\.12\.2025\s*9\.962,50 €/.test(await txt()), (await txt()).slice(0, 500));
  await sec.getByRole('button', { name: 'Rücklage Zuführung 2025 wieder laut Buchungen' }).click(); await p.waitForTimeout(2500);
  ok('↺ Zuführung wieder laut Plan (1.200) → Endbestand 9.662,50', (await feld('Rücklage Zuführung 2025').inputValue()) === '1.200,00' && /Endbestand 31\.12\.2025\s*9\.662,50 €/.test(await txt()), (await txt()).slice(0, 500));
  await setzen('Rücklage Endbestand laut Kontoauszug 31.12.2025', '9662,50'); await p.waitForTimeout(1500);
  ok('Endbestand laut Kontoauszug eingetragen: stimmt überein', /✓ stimmt mit dem Endbestand überein/.test(await txt()), (await txt()).slice(0, 800));
  // Teil darunter: Soll / Ist / noch nicht gezahlt, Zuführung gezahlt, Forderungen, Guthaben von Hand
  const vw = async (l) => feld(`Vermögensbericht ${l}`).inputValue();
  ok('Vermögensbericht: Felder für Soll, Ist, noch nicht gezahlt, Zuführung, Forderungen, Guthaben', (await vw('Rücklage Soll')) === '9.662,50'
    && (await vw('Zuführung 2025 Soll')) === '1.200,00' && await feld('Vermögensbericht offene Forderungen').count() === 1 && await feld('Vermögensbericht Guthaben von Eigentümern').count() === 1,
    `${await vw('Rücklage Soll')} / ${await vw('Zuführung 2025 Soll')}`);
  await setzen('Vermögensbericht Rücklage Ist', '9.000,00'); await p.waitForTimeout(1200);
  ok('Ist von Hand 9.000 → noch nicht gezahlt rechnet 662,50', (await vw('Rücklage Ist')) === '9.000,00' && (await vw('Rücklage noch nicht gezahlt')) === '662,50', await vw('Rücklage noch nicht gezahlt'));
  await setzen('Vermögensbericht Guthaben von Eigentümern', '50'); await p.waitForTimeout(1200);
  await setzen('Vermögensbericht offene Forderungen', '123,45'); await p.waitForTimeout(1200);
  const vh = await p.evaluate(async (o) => (await import('/src/logic/vermoegenHand.ts')).vermoegenHandLesen(o, 2025), o);
  ok('Gespeichert: Ist 9.000, Forderungen 123,45, Guthaben 50', vh.rl_ist === 9000 && vh.forderungen === 123.45 && vh.guthaben === 50, JSON.stringify(vh));
  await sec.getByRole('button', { name: 'Vermögensbericht offene Forderungen wieder laut Buchungen' }).click(); await p.waitForTimeout(2500);
  ok('↺ Forderungen wieder wie berechnet', (await vw('offene Forderungen')) !== '123,45', await vw('offene Forderungen'));
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });

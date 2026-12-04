// Stammdaten der Liegenschaft in vier Abschnitten: Liegenschaft und Einheiten, Haustechnik, Energieversorger, Ableseunternehmen (nur Demodaten).
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const q = (sql, a = []) => p.evaluate(async ([s, x]) => { const { db } = await import('/src/db/index.ts'); return db.select(s, x); }, [sql, a]);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n) }) : null;
  const tippen = async (label, wert) => { const f = p.getByLabel(label, { exact: true }); await f.fill(wert); await f.press('Enter'); await p.waitForTimeout(500); };
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Stamm Testhaus', strasse: 'Hauptstraße 169', plz: '50169', ort: 'Kerpen', gesamt_mea: 1000 });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: '1', lfd_nr: 1, flaeche: 72.5, mea: 500 });
    const e2 = await insert('einheiten', { objekt_id: o, nummer: '2', lfd_nr: 2 });
    return { o, e1, e2 };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/stammdaten`); await p.locator('.sd-kachel').first().waitFor({ timeout: 20000 }); await p.waitForTimeout(800);
  ok('Menüpunkt „Stammdaten“ in der Seitenleiste', await p.locator('.oside-punkt:has-text("Stammdaten")').count() === 1);
  ok('Vier Kacheln und vier Abschnitte', await p.locator('.sd-kachel').count() === 4 && await p.locator('.sd-abschnitt').count() === 4);
  ok('Abschnitt 1 ist offen, die anderen zu', await p.locator('.sd-abschnitt.offen').count() === 1 && await p.locator('#sd-abschnitt-1.offen').count() === 1);
  // 1. Liegenschaft und Einheiten
  await tippen('Gesamtfläche (m²)', '675'); await tippen('Baujahr', '1968');
  await tippen('Lage 2', '1. OG rechts'); await tippen('Fläche 2', '68,5'); await tippen('MEA 2', '500');
  let o = (await q('SELECT gesamt_flaeche, baujahr FROM objekte WHERE id = $1', [d.o]))[0];
  let e = (await q('SELECT lage, flaeche, mea FROM einheiten WHERE id = $1', [d.e2]))[0];
  ok('Liegenschaft und Einheit gespeichert', o.gesamt_flaeche === 675 && o.baujahr === 1968 && e.lage === '1. OG rechts' && e.flaeche === 68.5 && e.mea === 500, JSON.stringify([o, e]));
  await bild('stammdaten-1.png');
  // 2. Haustechnik über die Kachel
  await p.locator('.sd-kachel').nth(1).click(); await p.waitForTimeout(600);
  ok('Klick auf Kachel öffnet Abschnitt 2', await p.locator('#sd-abschnitt-2.offen').count() === 1);
  await p.locator('#sd-abschnitt-2 select').first().selectOption('Gas-Zentralheizung'); await p.waitForTimeout(500);
  await p.locator('#sd-abschnitt-2 select').nth(1).selectOption('Zentral über die Heizung'); await p.waitForTimeout(500);
  await tippen('Baujahr der Anlage', '2012'); await tippen('Wartungsfirma', 'Heizung Müller');
  o = (await q('SELECT heizungsart, warmwasser, heizung_baujahr, heizung_wartung FROM objekte WHERE id = $1', [d.o]))[0];
  ok('Haustechnik gespeichert', o.heizungsart === 'Gas-Zentralheizung' && o.warmwasser === 'Zentral über die Heizung' && o.heizung_baujahr === 2012 && o.heizung_wartung === 'Heizung Müller', JSON.stringify(o));
  ok('Kachel 2 zeigt „4 von 4 Feldern“', (await p.locator('.sd-kachel').nth(1).innerText()).includes('4 von 4'));
  // 3. Energieversorger
  await p.locator('#sd-abschnitt-3 .sd-abschnitt-kopf').click(); await p.waitForTimeout(500);
  await tippen('Gas-Versorger', 'Stadtwerke Test'); await tippen('Kundennummer', 'K-4711'); await tippen('Zählernummer', 'Z-99');
  await tippen('Benutzername Gas-Versorger', 'kms'); await tippen('Passwort Gas-Versorger', 'geheim1');
  ok('Passwort ist verdeckt', await p.getByLabel('Passwort Gas-Versorger').getAttribute('type') === 'password');
  await p.locator('#sd-abschnitt-3 button[aria-label="Passwort zeigen"]').click(); await p.waitForTimeout(200);
  ok('Auge zeigt das Passwort', await p.getByLabel('Passwort Gas-Versorger').getAttribute('type') === 'text');
  await p.locator('.sd-medien button:has-text("Strom")').click(); await p.waitForTimeout(400);
  await tippen('Strom-Versorger', 'Strom AG'); await tippen('Kundennummer', 'S-1');
  let v = await q('SELECT art, firma, kundennummer, zaehlernummer, benutzer, passwort FROM objekt_versorger WHERE objekt_id = $1 ORDER BY art', [d.o]);
  ok('Gas und Strom getrennt gespeichert', v.length === 2 && v[0].art === 'gas' && v[0].firma === 'Stadtwerke Test' && v[0].kundennummer === 'K-4711' && v[0].zaehlernummer === 'Z-99' && v[0].passwort === 'geheim1'
    && v[1].art === 'strom' && v[1].firma === 'Strom AG', JSON.stringify(v));
  await p.locator('.sd-medien button:has-text("Gas")').click(); await p.waitForTimeout(400);
  ok('Zurück zu Gas zeigt die gespeicherten Werte', await p.getByLabel('Gas-Versorger', { exact: true }).inputValue() === 'Stadtwerke Test');
  await bild('stammdaten-3.png');
  // 4. Ableseunternehmen
  await p.locator('#sd-abschnitt-4 .sd-abschnitt-kopf').click(); await p.waitForTimeout(500);
  await tippen('Ableseunternehmen', 'Messdienst Test'); await tippen('Kundennummer / Liegenschaftsnummer', 'L-123');
  v = await q(`SELECT firma, kundennummer FROM objekt_versorger WHERE objekt_id = $1 AND art = 'ablese'`, [d.o]);
  ok('Ableseunternehmen gespeichert', v[0]?.firma === 'Messdienst Test' && v[0]?.kundennummer === 'L-123', JSON.stringify(v));
  ok('Kachel 3 zeigt „2 von 3 Versorgern“', (await p.locator('.sd-kachel').nth(2).innerText()).includes('2 von 3'));
  // Seite wechseln und zurück: alles bleibt
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/buchungen`); await p.waitForTimeout(1500);
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/stammdaten`); await p.locator('.sd-kachel').first().waitFor(); await p.waitForTimeout(800);
  await p.locator('.sd-kopf button:has-text("Alle aufklappen")').click(); await p.waitForTimeout(600);
  ok('Alle aufklappen öffnet alle vier', await p.locator('.sd-abschnitt.offen').count() === 4);
  ok('Nach dem Seitenwechsel ist alles da', await p.getByLabel('Lage 2').inputValue() === '1. OG rechts' && await p.getByLabel('Wartungsfirma').inputValue() === 'Heizung Müller');
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });

// Erzeugt src/lib/knopfIconsSvg.ts aus den Icon-Namen in src/lib/knopfIcons.ts (Lucide, wie im Rest der App).
// Aufruf: node scripts/knopf-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as L from 'lucide-react';

const quelle = readFileSync(new URL('../src/lib/knopfIcons.ts', import.meta.url), 'utf8');
const namen = [...new Set([...quelle.matchAll(/^\s*\["(?:[^"\\]|\\.)*",\s*"([A-Za-z0-9]+)"/gm)].map((m) => m[1]))].sort();
const zeilen = namen.map((n) => {
  if (!L[n]) throw new Error(`Icon ${n} gibt es in lucide-react nicht`);
  const svg = renderToStaticMarkup(createElement(L[n], { size: 24, strokeWidth: 2 })).replace(/ class="[^"]*"/, '').replace('stroke="currentColor"', 'stroke="#000"');
  return `  ${n}: ${JSON.stringify(svg)},`;
});
writeFileSync(new URL('../src/lib/knopfIconsSvg.ts', import.meta.url),
  `// Automatisch erzeugt von scripts/knopf-icons.mjs, bitte nicht von Hand ändern.\nexport const ICON_SVG: Record<string, string> = {\n${zeilen.join('\n')}\n};\n`);
console.log(`${namen.length} Icons geschrieben`);

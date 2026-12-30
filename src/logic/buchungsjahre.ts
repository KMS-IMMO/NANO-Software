// Wählbare Buchungsjahre (Abrechnungsjahre) zu einem Jahr: bis zu 4 Jahre zurück und 1 Jahr vor.
// Wunsch 17.12.2026: eine Abrechnung aus 2024 nachholen, auch wenn die Zahlung erst 2026 gebucht wird.
export const JAHRE_ZURUECK = 4;
export const JAHRE_VOR = 1;

/** Jahre von `basis - 4` bis `basis + 1`, aufsteigend; ein schon gewähltes Jahr außerhalb bleibt in der Liste. */
export function buchungsjahre(basis: number, gewaehlt?: number | null): number[] {
  const b = Math.trunc(Number(basis)) || new Date().getFullYear();
  const jahre = Array.from({ length: JAHRE_ZURUECK + JAHRE_VOR + 1 }, (_, i) => b - JAHRE_ZURUECK + i);
  const g = Math.trunc(Number(gewaehlt));
  if (g && !jahre.includes(g)) jahre.push(g);
  return jahre.sort((x, y) => x - y);
}

// Heutiges Datum als JJJJ-MM-TT in Ortszeit. new Date().toISOString() rechnet in UTC: zwischen Mitternacht und 1 bzw. 2 Uhr
// nachts wäre in Deutschland sonst noch „gestern“ (z. B. in der Nacht auf den 1.1. noch das alte Jahr).
export function heuteLokal(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

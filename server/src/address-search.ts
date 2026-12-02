/** Пошук адреси за словами: «Львів Калинова», «вулиця Калинова 12». Службові слова й розділові знаки не враховуються. */
export function matchesAddress(label: string, q: string): boolean {
  const words = (v: string) =>
    v.toLowerCase().replace(/[.,;:«»"'’ʼ]/g, ' ').split(/\s+/).filter((w) => w && !['вул', 'вулиця', 'просп', 'проспект', 'пров', 'провулок', 'м', 'місто'].includes(w));
  const have = words(label);
  return words(q).every((w) => have.some((h) => h.startsWith(w)));
}

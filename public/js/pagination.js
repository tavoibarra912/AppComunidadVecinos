/**
 * Ventana de páginas: primera, última y las cercanas a la actual, con elipsis.
 * Evita una fila de botones que crece sin límite en listados largos.
 */
export function pageItems(total, current) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const wanted = [...new Set([1, total, current, current - 1, current + 1])]
    .filter((page) => page >= 1 && page <= total)
    .sort((a, b) => a - b);
  const items = [];
  let previous = 0;
  for (const page of wanted) {
    if (previous && page - previous === 2) items.push(previous + 1);
    else if (previous && page - previous > 2) items.push("…");
    items.push(page);
    previous = page;
  }
  return items;
}

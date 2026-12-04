const SVG_NS = "http://www.w3.org/2000/svg";

/** Flecha del paginador, dibujada como SVG (sin HTML incrustado). */
function chevron(points) {
  const svg = document.createElementNS(SVG_NS, "svg");
  const attributes = {
    width: "15",
    height: "15",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2.2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  };
  for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value);
  const polyline = document.createElementNS(SVG_NS, "polyline");
  polyline.setAttribute("points", points);
  svg.append(polyline);
  return svg;
}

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

/**
 * Paginador único de la aplicación: flechas, ventana de páginas y página
 * actual. `onSelect(page)` repinta el paginador con la página elegida; como el
 * repintado sustituye los botones, el foco vuelve siempre a la página activa.
 */
export function renderPager(pager, { totalPages, page, onSelect }) {
  const select = (target) => {
    onSelect(target);
    pager.querySelector(".pager-page.active")?.focus();
  };
  const pageButton = (value) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pager-btn pager-page";
    button.textContent = String(value);
    button.setAttribute("aria-label", `Página ${value}`);
    if (value === page) {
      button.classList.add("active");
      button.setAttribute("aria-current", "page");
    }
    button.addEventListener("click", () => select(value));
    return button;
  };
  const arrowButton = (drawIcon, label, target, disabled) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pager-btn";
    button.append(drawIcon());
    button.setAttribute("aria-label", label);
    button.disabled = disabled;
    button.addEventListener("click", () => select(target));
    return button;
  };

  const nodes = [
    arrowButton(() => chevron("15 18 9 12 15 6"), "Página anterior", page - 1, page <= 1),
  ];
  for (const item of pageItems(totalPages, page)) {
    if (item === "…") {
      const gap = document.createElement("span");
      gap.className = "pager-ellipsis";
      gap.textContent = "…";
      gap.setAttribute("aria-hidden", "true");
      nodes.push(gap);
      continue;
    }
    nodes.push(pageButton(item));
  }
  nodes.push(
    arrowButton(() => chevron("9 18 15 12 9 6"), "Página siguiente", page + 1, page >= totalPages),
  );
  pager.replaceChildren(...nodes);
}

// Censo de coeficientes: se calcula en el cliente para avisar antes de emitir.
// El servidor vuelve a validar la suma al emitir, de modo que este aviso es
// solo orientativo y nunca sustituye la comprobación de la API.
export function coefficientCensus(properties = []) {
  let sum = 0;
  let missing = 0;
  for (const property of properties) {
    // Las vistas de cuotas entregan el coeficiente como `coefficient`.
    const raw = property?.participationCoef ?? property?.coefficient;
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      missing++;
      continue;
    }
    const value = Number(String(raw).trim().replace(",", "."));
    if (!Number.isFinite(value) || value < 0) {
      missing++;
      continue;
    }
    sum += value;
  }
  const rounded = Math.round(sum * 10000) / 10000;
  return {
    total: properties.length,
    missing,
    sum: rounded,
    complete: properties.length > 0 && missing === 0 && Math.round(rounded * 10000) === 1000000,
  };
}

export function coefficientPercent(value) {
  return (Math.round(Number(value || 0) * 100) / 100).toLocaleString("es-ES", {
    maximumFractionDigits: 2,
  });
}

export function coefficientCensusText(census, { association = false } = {}) {
  if (!census.total) return "Sin inmuebles censados";
  if (census.complete)
    return association
      ? `Coeficientes informativos: ${coefficientPercent(census.sum)} %`
      : "Censo completo: 100 %";
  return `Censo incompleto: ${coefficientPercent(census.sum)} %`;
}

export function coefficientCensusDetail(census) {
  if (!census.total) return "Añade inmuebles a la comunidad para calcular el censo.";
  if (census.missing)
    return `${census.missing} ${census.missing === 1 ? "inmueble no tiene" : "inmuebles no tienen"} coeficiente.`;
  if (!census.complete)
    return `Los coeficientes deben sumar 100 %. La emisión por coeficiente quedará bloqueada hasta completarlo.`;
  return "Los coeficientes suman el 100 %.";
}

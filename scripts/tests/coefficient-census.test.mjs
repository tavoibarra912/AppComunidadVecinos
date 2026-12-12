import { test } from "node:test";
import assert from "node:assert/strict";
import {
  coefficientCensus,
  coefficientCensusText,
  coefficientCensusDetail,
} from "../../public/js/coefficient-census.js";

test("censo de coeficientes: suma completa y detecta huecos", () => {
  const complete = coefficientCensus([
    { participationCoef: "50" },
    { participationCoef: "30,5" },
    { participationCoef: "19.5" },
  ]);
  assert.equal(complete.complete, true);
  assert.equal(complete.sum, 100);
  assert.equal(complete.missing, 0);
  assert.equal(coefficientCensusText(complete), "Censo completo: 100 %");

  const incomplete = coefficientCensus([
    { participationCoef: "50" },
    { participationCoef: "" },
    { participationCoef: "30,25" },
  ]);
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.missing, 1);
  assert.equal(incomplete.sum, 80.25);
  assert.equal(coefficientCensusText(incomplete), "Censo incompleto: 80,25 %");
  assert.match(coefficientCensusDetail(incomplete), /1 inmueble no tiene coeficiente/);

  const short = coefficientCensus([{ participationCoef: "60" }, { participationCoef: "39.9999" }]);
  assert.equal(short.complete, false);
  assert.match(coefficientCensusDetail(short), /deben sumar 100 %/);
});

test("censo de coeficientes: una asociación los muestra como informativos", () => {
  const census = coefficientCensus([{ participationCoef: "40" }, { participationCoef: "60" }]);
  assert.equal(
    coefficientCensusText(census, { association: true }),
    "Coeficientes informativos: 100 %",
  );
  assert.equal(coefficientCensusText(coefficientCensus([])), "Sin inmuebles censados");
});

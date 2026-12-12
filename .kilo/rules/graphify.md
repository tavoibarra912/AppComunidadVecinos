# graphify — regla siempre activa (Kilo Code)

Este proyecto tiene un grafo de conocimiento de Graphify en `graphify-out/`.

Cuando exista `graphify-out/graph.json`, consultá el grafo antes de explorar el
código con Read, Grep, Glob o comandos de shell. Esta regla es **always-on**:
aplica a todas las respuestas y a cada subagente que explore código.

- Pregunta amplia sobre una función o arquitectura: `graphify query "<pregunta>"`.
- Símbolo concreto: `graphify def NAME`, `graphify callers NAME`,
  `graphify callees NAME` u `graphify outline FILE`.
- Relación entre dos cosas: `graphify path "A" "B"` o `graphify explain "<concepto>"`.
- Impacto de un cambio: `graphify affected NAME --depth 2`.

`graphify callers` ya cruza el resultado con `rg`; no repitas el grep para
confirmarlo. Leé solo las líneas `archivo:línea` que devuelva el grafo y abrí el
archivo completo únicamente para esas líneas o para buscar literales, valores de
configuración o comentarios.

Después de modificar código, ejecutá `graphify update .` (solo AST, sin coste
de API). Los archivos de `graphify-out/` pueden quedar modificados; eso es normal
y no es motivo para dejar de usar el grafo. Si existe `graphify-out/wiki/index.md`,
usalo para navegar. Leé `graphify-out/GRAPH_REPORT.md` solo para una revisión de
arquitectura amplia.

Guía completa: `docs/graphify.md`.
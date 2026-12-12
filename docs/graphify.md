# Graphify en este repositorio

[Graphify](https://graphify.com) convierte el código, la documentación y los PDFs del
repositorio en un grafo de conocimiento consultable. La skill permite que los agentes
pregunten por la estructura del proyecto (`graphify query`, `graphify path`,
`graphify callers`, etc.) antes de leer archivos a ciegas.

## Estado

- CLI instalado con `uv` (paquete `graphifyy[pdf,sql]`, comando `graphify`).
- Versión registrada en cada skill: `.graphify_version`.
- La copia canónica de la skill está en `.agents/skills/graphify/` y usa la variante
  **Windows/PowerShell**. Las demás carpetas son copias sincronizadas de esa fuente.
- El grafo local ya está construido en `graphify-out/` (3905 nodos y 157
  comunidades al 2026-12-12) y no se versiona; está en `.gitignore`.

## Dónde lee cada herramienta

| Herramienta | Archivos versionados | Cómo se activa |
| --- | --- | --- |
| OpenCode | `.opencode/skills/graphify/`, `.opencode/plugins/graphify.js`, `AGENTS.md` | La skill se carga sola y el plugin recuerda consultar el grafo antes del primer comando de shell. |
| Kilo Code | `.kilo/skills/graphify/` | Skill de proyecto; Kilo también lee `.agents/skills/` como compatibilidad. |
| Cline | `.cline/skills/graphify/` | Skill de proyecto; Cline también lee `.claude/skills/`. |
| FreeBuff | `.agents/skills/graphify/` | FreeBuff lee `.agents/skills/` (y `.claude/skills/`). |
| Cursor | `.cursor/skills/graphify/`, `.cursor/rules/graphify.mdc`, `.agents/skills/graphify/` | La regla `alwaysApply` pide consultar el grafo; Cursor también descubre `.agents/skills/`. |
| Kimchi | `.kimchi/skills/graphify/` | Kimchi descubre `.kimchi/skills/` cuando el proyecto está marcado como confiable. |
| Antigravity IDE | `.agents/skills/graphify/`, `.agents/rules/graphify.md`, `.agents/workflows/graphify.md` | Skill + regla always-on + workflow nativo. |
| ChatGPT | No hay archivo local | Usa el plugin oficial de Graphify sobre el MCP alojado (ver abajo). |

## Uso rápido

El grafo se actualiza sin claves ni LLM para el código:

```powershell
graphify update .          # reextrae solo código y actualiza graphify-out/
graphify query "¿cómo se conecta la autenticación con la base de datos?"
graphify path "login" "db"
graphify explain "middleware"
```

Para reconstruir todo el corpus (código + docs + PDFs) hace falta un backend LLM:
`graphify .` con `GEMINI_API_KEY`, `OPENAI_API_KEY`, etc., o directamente la skill
`/graphify` desde el agente, que hace la extracción semántica con subagentes. Para un
grafo solo de código sin clave: `graphify . --code-only`.

Desde cualquier agente con la skill instalada:

```text
Usá la skill graphify para construir el grafo de este proyecto.
Usá la skill graphify para explicar cómo se conecta la autenticación con la base de datos.
```

Salidas:

- `graphify-out/graph.json`: grafo completo para consultas.
- `graphify-out/GRAPH_REPORT.md`: resumen de nodos centrales, comunidades y preguntas sugeridas.
- `graphify-out/graph.html`: visualización interactiva.

El código se analiza localmente con tree-sitter (sin LLM). La extracción semántica de
documentos, PDFs, imágenes o vídeos puede usar el modelo del agente o una clave
`GEMINI_API_KEY`/`GOOGLE_API_KEY`; un corpus solo de código no necesita ninguna clave.

## Requisitos en Windows

La skill usa PowerShell. El CLI necesita Python 3.11.5–3.14; en este equipo se instaló
Python 3.14 con `uv`:

```powershell
uv tool install "graphifyy[pdf,sql]"
graphify --version
```

Los extras `pdf` y `sql` permiten leer PDFs y esquemas SQL; sin ellos el grafo de
código sigue funcionando, pero avisa que esos archivos quedaron fuera.

Si `graphify` no aparece en una sesión nueva, agregá `%USERPROFILE%\.local\bin` al
`PATH` del usuario y reiniciá la terminal o el IDE.

## Compatibilidad entre herramientas

Las seis copias usan la misma variante Windows/PowerShell. Si el texto de la skill
menciona la «Agent tool» o `subagent_type="general-purpose"`, cada herramienta lo
traduce a su propio mecanismo de subagentes (`subagent` en OpenCode, `general` en
Kilo, etc.). En macOS/Linux habría que reemplazar la copia canónica por la variante
POSIX (`skill.md` o `skill-agents.md`) y volver a sincronizar.

## ChatGPT

ChatGPT no puede leer la skill local del repositorio. Para usar Graphify desde ChatGPT:

1. Instalá el plugin oficial desde el directorio de plugins de OpenAI:
   <https://chatgpt.com/plugins/plugin_asdk_app_6abe89f7f5d88191b9422522bb8562a4>
2. Elegí **Install plugin** y después **Connect**; iniciá sesión en Graphify con OAuth.
3. Indexá el repositorio en Graphify (el plan gratuito no requiere tarjeta).
4. En ChatGPT mencioná `@Graphify` y preguntá por el repositorio indexado.

El plugin usa el MCP alojado `https://api.graphify.com/mcp`; no usa el
`graphify-out/graph.json` local. Para el grafo local usá OpenCode, Kilo, Cline, FreeBuff,
Cursor, Kimchi o Antigravity.

## Actualizar la skill

1. Actualizá el CLI:

   ```powershell
   uv tool install --upgrade "graphifyy[pdf,sql]"
   ```

2. Refrescá la copia canónica desde el paquete instalado (variante Windows) y sincronizá
   las demás carpetas:

   ```powershell
   $py = Join-Path (uv tool dir) "graphifyy\Scripts\python.exe"
   $pkg = & $py -c "import graphify, pathlib; print(pathlib.Path(graphify.__file__).parent)"
   Copy-Item "$pkg\skill-windows.md" ".agents\skills\graphify\SKILL.md" -Force
   Copy-Item "$pkg\skills\windows\references\*" ".agents\skills\graphify\references\" -Force
   & $py -c "from importlib.metadata import version; print(version('graphifyy'), end='')" |
     Set-Content ".agents\skills\graphify\.graphify_version" -NoNewline
   node scripts/sync-graphify-skill.mjs
   ```

3. Verificá que no haya copias desactualizadas:

   ```powershell
   node scripts/sync-graphify-skill.mjs --check
   ```

4. Reextraé el código para que el grafo use el extractor actualizado:

   ```powershell
   graphify update .
   ```

El bloque `## graphify` de `AGENTS.md` lo mantiene el instalador de Graphify. Si se
actualiza desde el CLI, revisá que el bloque siga presente y sea el vigente.

# Onboarding — SYNAPTIC Sentinel

Guía para instalar, usar y desarrollar SYNAPTIC Sentinel — **the vibe-coding
security sentinel**.

## 1. Qué es

SYNAPTIC Sentinel es un toolkit **Apache-2.0** de **auditoría agéntica de
seguridad** pensado para la era del código generado por IA (_vibe-coding_).
Combina:

- una **capa Scout** determinista: wrappers de escáneres de seguridad que
  corren como procesos locales y normalizan sus hallazgos a un formato común;
- una **capa Cerebro** (Brain Layer) con tres agentes LLM que trían,
  contextualizan y proponen remediación de los hallazgos — **BYOK** (Bring Your
  Own Key): cada agente puede usar un proveedor distinto entre 12 en la nube
  (Anthropic, OpenAI, DeepSeek, Groq, Gemini, Mistral, Together, Fireworks,
  Perplexity, xAI, AWS Bedrock, Azure OpenAI) o un modelo local con Ollama.

**Todas las capas son Apache-2.0** — no hay versión premium ni código
proprietario gated. El usuario obtiene el producto completo bajo una sola
licencia; la única dependencia externa opcional es su propia API key del
proveedor LLM que elija (o ninguna, si usa un modelo local).

Es **VSCode-primary**: la superficie principal es la extensión, respaldada por
una CLI.

**Invariante de privacidad:** el código del cliente nunca cruza su perímetro.
Los escáneres corren localmente; las únicas llamadas salientes son las del Brain
Layer, directas a la API del proveedor que elegiste con tu propia API key — sin
backend de Synaptic en el medio. Con un modelo local (Ollama) no sale nada de tu
máquina.

## 2. Requisitos

- **Node.js ≥ 20** (probado con v24).
- **pnpm ≥ 10** (`npm install -g pnpm`).
- **git**.
- Para el Brain Layer (opcional): una **API key** de alguno de los proveedores
  soportados (BYOK), o **Ollama** corriendo en local.

## 3. Instalación

```bash
pnpm install              # dependencias del monorepo
pnpm scanners:install     # descarga los binarios de los escáneres OSS
pnpm build                # compila los 7 paquetes + bundle de la extensión
```

`pnpm scanners:install` descarga OpenGrep, Gitleaks, Trivy y Checkov a
`.scanners/`, verificando el checksum SHA-256 de cada binario. El quinto scout,
Vibe-Detect, es nativo (TypeScript) y no necesita binario.

> Si estás detrás de un proxy con inspección TLS o un antivirus que intercepta
> HTTPS, el script `scanners:install` ya corre con `--use-system-ca`. Ver §9.

## 4. La CLI

Tras `pnpm build`, la CLI vive en `packages/cli/dist/index.js`:

```bash
node packages/cli/dist/index.js --help
```

(El paquete declara también un bin `synaptic-sentinel`, para cuando se instale
o empaquete.)

### Escanear un proyecto

```bash
node packages/cli/dist/index.js scan --path /ruta/al/proyecto
```

Corre los 5 scouts, deduplica e imprime los hallazgos, y los persiste en
`.sentinel/colony.db` dentro del proyecto escaneado (mismo `.sentinel/` que
contiene `agents.yaml`). Si tu repo tiene `.synaptic-sentinel/colony.db` de
una versión anterior, la CLI lo sigue leyendo (dual-read, sin migración
automática) — mové el archivo manualmente cuando te quede cómodo.

Exportar el **tomo** (el informe de auditoría) en JSON, HTML y/o SARIF 2.1.0
(GitHub Code Scanning, Azure DevOps):

```bash
node packages/cli/dist/index.js scan --path /ruta --export informe.json --export-html informe.html --export-sarif informe.sarif
```

Para exportar el **último escaneo guardado sin volver a escanear** (costo cero:
ni escáneres ni LLM), usa `show` con los mismos flags:

```bash
node packages/cli/dist/index.js show --path /ruta --export-html informe.html --export-sarif informe.sarif
```

### Marcar un falso positivo

```bash
node packages/cli/dist/index.js mark-fp --path /ruta --fingerprint "<fingerprint>" --reason "motivo"
```

El hallazgo marcado se suprime en escaneos futuros.

### Triage con el Brain Layer (BYOK)

Elige el proveedor y el modelo de cada agente en `.sentinel/agents.yaml` (o
desde el panel **Configure Brain Layer Providers** de la extensión), y pasa la
API key por variable de entorno `SENTINEL_<PROVEEDOR>_API_KEY`:

```yaml
# .sentinel/agents.yaml
agents:
  triage:
    provider: deepseek
    model: deepseek-v4-flash
  context:
    provider: anthropic
    model: claude-haiku-4-5-20251001
  remediation:
    provider: anthropic
    model: claude-haiku-4-5-20251001
```

```bash
export SENTINEL_DEEPSEEK_API_KEY="..."    # PowerShell:  $env:SENTINEL_DEEPSEEK_API_KEY = "..."
export SENTINEL_ANTHROPIC_API_KEY="..."
node packages/cli/dist/index.js triage --path /ruta --limit 10
```

Sin `agents.yaml`, si existe `ANTHROPIC_API_KEY`, los tres agentes usan
Anthropic Haiku (compatibilidad con v0.2.0). También puedes sobrescribir un
agente puntual con `--agent-provider <agente>=<proveedor>/<modelo>`.

Corre el Brain Layer sobre los hallazgos del último escaneo: el Triage Agent
clasifica cada uno (verdadero positivo / falso positivo / inconcluso) y, sobre
los verdaderos positivos, el Context Agent explica la cadena de explotabilidad y
el Remediation Agent propone cómo corregirlos.

El `triage` hace una llamada LLM por hallazgo (clasificación) y, en los
verdaderos positivos, dos más (contexto y remediación). Los hallazgos que
comparten regla + paquete + versión se agrupan: solo el representante del grupo
gasta tokens. `--limit` acota cuántos hallazgos se procesan — por defecto 25.

Si en una corrida anterior el agente de contexto o de remediación falló (por
ejemplo, por un proveedor/modelo mal configurado), el siguiente `triage` genera
**solo lo que falta** para esos verdaderos positivos, sin volver a triarlos, y
el resumen final avisa en una línea cuántos fallaron, con qué proveedor y con
el error real del proveedor.

Si un agente no puede funcionar (key rechazada, cuenta sin crédito, modelo
inexistente), el `triage` lo detiene tras el **primer** fallo —o tras tres
fallos idénticos seguidos para otros errores— en vez de repetir el mismo error
por cada hallazgo. No se borra nada: la siguiente corrida retoma lo omitido.

**Hallazgos de dependencias (SCA).** En proyectos npm, Yarn, pnpm y Bun, el
`scan` registra en cada hallazgo SCA cómo usa el proyecto el paquete
vulnerable. Lo calcula a partir de los imports, sin LLM:

- si es una dependencia directa o transitiva, y qué dependencias directas la
  introducen;
- qué archivos la importan;
- cuáles la cargan en ejecución y cuáles solo como tipos o desde tests.

El Triage Agent recibe esa evidencia y algunas líneas reales de uso. Para las
dependencias **directas que se cargan en ejecución**, una llamada extra lista
las funciones que exige el advisory, por ejemplo `schema` o `trustProxy`, y
Sentinel las busca en todo el código fuente que no es de tests.

Un hallazgo SCA solo se descarta como falso positivo con evidencia
determinista: que el paquete no se cargue en ejecución fuera de tests, o que
una función que el advisory exige tenga cero apariciones (en ese caso la
confianza queda en 0.80 como máximo). Si no, queda inconcluso, y se muestra
como **Affected · reachability not established**, con una línea de evidencia
en lugar de la confianza del modelo.

La memoria de la colonia no se usa para los hallazgos SCA: siempre van al
modelo con su evidencia. Tras actualizar desde una versión anterior, corre un
`scan` para que los hallazgos tengan esa evidencia.

En el resumen de costo, un modelo que no está en la tabla de precios aparece
como `n/a`, queda fuera del total y una línea lo nombra; ya no se muestra como
$0.

Después de cambiar de proveedor, `triage --re-triage` (el botón **Re-triage
all** de la extensión) vuelve a enviar al modelo configurado también los
hallazgos ya triados, sin usar la memoria de la colonia (cuesta más llamadas
LLM que un `triage` normal). El veredicto de cada hallazgo se reemplaza solo
cuando llega el nuevo; si su triage falla, conserva el anterior.

Tras un `triage`, usa `show --export-html` (o **Export Report...** en la
extensión) para que el informe incluya el enriquecimiento del Brain Layer.

## 5. La extensión VSCode

**Para usarla**, instálala desde el Visual Studio Marketplace
(`code --install-extension RealGoLab.synaptic-sentinel`, o busca _SYNAPTIC
Sentinel_ en la vista de Extensiones).

**Para desarrollarla**, ejecútala en modo desarrollo:

1. Abre la carpeta del repo en VSCode.
2. `pnpm build` (genera el bundle de la extensión y la CLI).
3. Pulsa **F5** → se abre una segunda ventana, el _Extension Development Host_.
4. En esa ventana, abre el proyecto que quieras auditar.

Paleta de comandos (`Ctrl+Shift+P`):

- **SYNAPTIC Sentinel: Install Scanners** — descarga y verifica los binarios de
  los escáneres (una sola vez, en `~/.synaptic-sentinel/scanners`).
- **SYNAPTIC Sentinel: Scan Workspace** — escanea y pinta los hallazgos inline
  (también desde el ítem de Sentinel en la barra de estado).
- **SYNAPTIC Sentinel: Triage Findings (Brain Layer)** — corre el Brain Layer.
- **SYNAPTIC Sentinel: Export Report...** — guarda el último escaneo como HTML,
  SARIF 2.1.0 o JSON, sin volver a escanear (también con el botón **Export
  report** del panel lateral).
- **SYNAPTIC Sentinel: Configure Brain Layer Providers** — panel para elegir
  proveedor y modelo por agente (con una lista de los modelos que ofrece cada
  proveedor, consultada en vivo), y para guardar, borrar y **probar** las API
  keys (el botón _Test_ valida la key contra el proveedor).
- **SYNAPTIC Sentinel: Set Anthropic API Key (BYOK)** — guarda la key de
  Anthropic (se mantiene por compatibilidad; el panel cubre todos los
  proveedores).

Sobre cada hallazgo:

- el **hover** muestra el detalle del Brain Layer (triage, contexto, remediación);
- las **Code Actions** (bombilla) ofrecen "marcar como falso positivo" y
  "copiar remediación sugerida".

El panel lateral (_living tome_) muestra los hallazgos con sus veredictos, el
historial de veredictos anteriores y, cuando hay actividad de diff o grupos, un
filtro por chips (`new`, `reclassified`, `unchanged`, `grouped`, `untriaged`).
En su resumen están los botones **Export report**, **Triage N untriaged** y
**Re-triage all**.

Las API keys se guardan cifradas en el almacén de secretos del sistema operativo
(`vscode.SecretStorage`) — nunca en texto plano ni en la configuración — y nunca
llegan al webview.

## 6. El tomo

El **tomo** es el artefacto de auditoría: el resultado de un escaneo (más el
enriquecimiento del Brain Layer si se corrió `triage`), exportable en JSON,
HTML y SARIF 2.1.0 — desde la CLI (`scan` o `show`) o desde la extensión
(botón **Export report** o comando **Export Report...**). Lleva una firma de
integridad SHA-256 sobre su contenido canónico, como evidencia de
no-manipulación.

El informe HTML sirve como lista de trabajo para una persona o para un agente
de desarrollo con IA: empieza con un **plan de actualización** (una versión
objetivo por paquete vulnerable que corrige todos sus CVE conocidos, con el
_override_ listo para copiar cuando es una dependencia transitiva) y luego
detalla cada hallazgo con su veredicto, contexto y remediación. Los miembros
de un grupo muestran la remediación de su representante, marcada como
heredada.

## 7. Arquitectura en breve

Monorepo pnpm con 7 paquetes:

| Paquete            | Rol                                      | Licencia   |
| ------------------ | ---------------------------------------- | ---------- |
| `shared`           | utilidades comunes                       | Apache-2.0 |
| `core`             | tipos (zod), `Coordinator`, `colony.db`  | Apache-2.0 |
| `scouts`           | los 5 scouts deterministas               | Apache-2.0 |
| `reporters`        | modelo del tomo + export JSON/HTML/SARIF | Apache-2.0 |
| `cli`              | la CLI `synaptic-sentinel`               | Apache-2.0 |
| `vscode-extension` | la extensión                             | Apache-2.0 |
| `agents`           | Brain Layer (agentes LLM)                | Apache-2.0 |

Flujo: los **scouts** producen `Finding[]` → el **Coordinator** los deduplica y
persiste en `colony.db` → los **reporters** arman el tomo → los **agents**
enriquecen los hallazgos con triage / contexto / remediación.

Los 5 scouts: OpenGrep (SAST), Gitleaks (Secrets), Trivy (SCA), Checkov (IaC) y
Vibe-Detect (anti-patrones de código generado por IA — nativo, sin binario).

Más detalle en [.synaptic/DESIGN_DOC.md](.synaptic/DESIGN_DOC.md) y
[docs/colony-db.md](docs/colony-db.md).

## 8. Desarrollo

```bash
pnpm build              # compila todo (tsc -b + bundle de la extensión)
pnpm test               # suite Vitest completa (unit + integración)
pnpm test:unit          # solo tests unitarios (rápidos, sin binarios)
pnpm test:integration   # solo tests de integración (binarios reales)
pnpm lint               # ESLint
pnpm typecheck          # chequeo de tipos
pnpm format             # Prettier
pnpm verify             # gate de release: format:check + lint + build + test:unit + activación de la extensión + manifest
```

La suite Vitest se divide en dos proyectos: **`unit`** (lógica pura, rápida) e
**`integration`** (ejecutan los binarios reales de los escáneres y la CLI
construida; lentos). El gate por ciclo (`pnpm verify`) corre solo `test:unit`;
`test:integration` se invoca explícitamente antes de un commit de feature y de
un release. Los tests de integración se identifican por el sufijo
`*integration.test.ts`. Los tests del Brain Layer contra la API real están
_gated_ por `ANTHROPIC_API_KEY` (se omiten si la variable no está presente).

## 9. Troubleshooting

- **`UNABLE_TO_VERIFY_LEAF_SIGNATURE` al instalar** — un proxy o antivirus
  intercepta TLS. `pnpm scanners:install` ya agrega `--use-system-ca`; para
  `pnpm install`, exporta `NODE_OPTIONS=--use-system-ca` antes de correrlo.
- **`triage` falla con `Provider "<proveedor>" requires an API key`** — exporta
  `SENTINEL_<PROVEEDOR>_API_KEY` (por ejemplo `SENTINEL_DEEPSEEK_API_KEY`), o
  guarda la key desde el panel **Configure Brain Layer Providers**.
- **El resumen del `triage` dice `! <agente> agent stopped` o
  `! remediation failed for ...`** — la línea cita el error real del
  proveedor. Lo habitual: el proveedor no acepta el modelo configurado para ese
  agente (por ejemplo, un modelo de DeepSeek asignado al proveedor
  `anthropic`), la key fue rechazada o la cuenta no tiene crédito. Corrige la
  causa (el selector de modelos y el botón _Test_ del panel ayudan) y vuelve a
  correr `triage`: retoma lo omitido y genera lo que falta sin re-triar.
- **`database is locked`** — otro proceso de Sentinel está usando
  `.sentinel/colony.db`, o uno anterior murió con el lock tomado. Un lock
  huérfano de más de 5 minutos se recupera solo; si el error persiste, el
  mensaje indica la carpeta `colony.db.lock` exacta: bórrala si no hay ninguna
  corrida de Sentinel activa (nunca borres `colony.db-journal`).
- **El costo aparece como `n/a`** para un modelo en la nube — el modelo no está
  en la tabla de precios interna (precios públicos de lista; la mayoría a
  2026-05-23, revisados a 2026-12-02 los modelos que nombra el CHANGELOG).
  Significa _desconocido_, no gratis; los tokens sí son correctos. Cuando el
  modelo entra a la tabla, `cost-history` y la tarjeta de costo re-calculan
  también las sesiones pasadas desde sus tokens.
- **El primer scan del día tarda más en Trivy** — Trivy descarga su base de
  vulnerabilidades (~140 MB) cuando vence, una vez cada 24 h. Sentinel le da
  hasta 15 minutos. Si la descarga falla y ya hay una base anterior en disco,
  Trivy escanea con ella y su línea muestra `!` con la fecha de esa base; si no
  hay ninguna, la línea muestra `✗` con el motivo. Vuelve a escanear cuando
  tengas red.
- **La extensión no aparece al pulsar F5** — corre `pnpm build` primero: la
  extensión necesita su bundle (`dist/extension.cjs`) y la CLI compilada.
- **Un scanner no corre** — verifica que `pnpm scanners:install` haya terminado
  y que `.scanners/` contenga los binarios. Vibe-Detect corre siempre (es nativo).

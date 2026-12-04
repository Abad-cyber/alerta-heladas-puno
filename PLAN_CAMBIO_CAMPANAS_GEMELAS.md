# Plan Maestro de Cambio y Construcción: «Campañas Gemelas Puno»
## Sistema de Apoyo a la Toma de Decisiones Agrícolas mediante Búsqueda de Campañas de Lluvia Análogas

**Enfoque:** Apoyo a la toma de decisiones basado en evidencia histórica local con límites medidos *(no es pronóstico oficial, no predice cosechas y no reemplaza a SENAMHI)*.  
**Curso:** Estructuras de Datos Avanzadas (SIS220 · Unidad 2)

---

## 1. Resumen del Cambio (Qué cambia respecto a la demo anterior)

| Componente | Demo Anterior (*Días Gemelos · Heladas*) | Nueva Demo (*Campañas Gemelas Puno*) |
| :--- | :--- | :--- |
| **Problema** | Riesgo de helada nocturna ($T_{\min} \le 0\,^\circ\text{C}$) | Incertidumbre de lluvias durante la campaña agrícola en Puno (El Niño 2026) |
| **Pregunta central** | *¿Helará mañana?* | *En mi zona (~5 km), ¿esta campaña se parece a alguna desde 1981 y cómo terminaron las más parecidas?* |
| **Fuente de datos** | NASA POWER (~50 km, 11 celdas, 2020–2025) + Open-Meteo en vivo | **CHIRPS v3** por décadas (~5 km, ~2,400 celdas est. en Puno, **1981–presente**: `dekads/` + `prelim/`) + **NOAA RONI/ONI** |
| **Arquitectura de red** | Web + `fetch()` en vivo a Open-Meteo | **Web 100 % estática sin servidor ni API en vivo**, datos precalculados en `int8` por bloques + **modo offline** |
| **Vector de consulta** | 8D fijas diarias | **Dimensión creciente natural (`3D → 18D+`)**: anomalías de lluvia por década desde el 1 de septiembre |
| **Desenlace evaluado** | Helada al día siguiente (Sí/No) | **6 décadas siguientes**: terciles locales (`bajo / normal / alto`) + racha seca máxima (en décadas) |
| **Regla de búsqueda** | VP-Tree en la misma celda excluyendo $\pm 7$ días | Distancia euclidiana en celdas cercanas, pidiendo ~50 vecinos y conservando **máximo 1 por año** en cortes cercanos |
| **Diferenciador clave** | Semáforo explicable | **Control de confianza** (*«Sin señal útil»* si falla 1 de 3 filtros) + **Tasa base** + **Mapa de Utilidad** |
| **Evaluación** | POD / FAR / CSI vs Persistencia | **RPSS / Brier** por fecha de corte (bootstrap por ~45 años) vs Climatología, Persistencia y modelo solo-ENSO |
| **Escala del curso** | 24 mil vectores (Puno) | Experimento en recuadro andino mayor (**~1M–10M vectores reales est.**) midiendo VP-Tree, HNSW propio vs FAISS y `hnswlib` |

### Qué SÍ se reutiliza de la base actual
- Geometría SVG de los **109 distritos de Puno**, límites provinciales y Lago Titicaca (`js/mapa.js`).
- Implementaciones base en JavaScript del **VP-Tree** (`js/vptree.js`) y **HNSW propio** (`js/hnsw.js`), adaptadas al nuevo formato y dimensión variable.
- Diseño responsivo móvil y despliegue gratuito en **GitHub Pages**.

---

## 2. Arquitectura Completa del Nuevo Sistema

```mermaid
flowchart TD
    subgraph Prep ["1. Preprocesamiento (Python / Google Colab)"]
        C1["CHIRPS v3 Final (dekads/, 1981+)"] --> REC["Recorte Puno (~2,400 celdas 0.05°)"]
        C2["CHIRPS v3 Preliminar (prelim/, campaña actual)"] --> REC
        ENSO["NOAA RONI (principal) + ONI (contraste)"] --> REC
        REC --> ANOM["Anomalías por década (leave-one-year-out)<br/>+ Terciles + Racha seca (6 décadas sig.)"]
        ANOM --> EVAL["Evaluación RPSS / Brier (bootstrap por año)<br/>+ Mapa de Utilidad + Control de Confianza"]
        ANOM --> EXP["Cuantización int8 + Bloques por zona<br/>+ Ejemplo offline"]
        REC --> SCALE["Recuadro Andino Extendido (~1M-10M vec.)"] --> BENCH["Benchmark: VP-Tree vs HNSW vs FAISS / hnswlib"]
    end

    subgraph Web ["2. Demo Web Estática (GitHub Pages · Cero API en vivo)"]
        MAP["Mapa SVG 109 Distritos + Mapa de Utilidad"] -->|Clic en distrito| BLK["Carga diferida del bloque int8 de la zona"]
        BLK --> JS["Motor JS en navegador (VP-Tree / HNSW)"]
        JS --> CONF{"Control de Confianza<br/>(3 condiciones)"}
        CONF -->|Pasa las 3| RES["Barras campaña vs gemelas<br/>+ Distribución (bajo/normal/alto)<br/>+ Tasa base normal"]
        CONF -->|Falla alguna| NO["Estado honesto:<br/>'Sin señal útil'"]
        BLK --> TECH["Pestaña Técnica: ventana, vecinos,<br/>distancias, fuentes y descarga"]
    end

    EXP --> BLK
    EVAL --> MAP
```

---

## 3. Especificación Técnica Detallada (Paso a Paso)

### 3.1. Verificación Piloto Previa (Paso 0 obligatorio)
Antes de procesar los 45 años completos, un script de verificación comprobará:
1. Nombres exactos de archivos y estructura en Source Cooperative / CHC (`dekads/` y `prelim/`).
2. Última década disponible tanto en `final` como en `prelim`.
3. Diferencia real medida entre `prelim` y `final` sobre Puno (para declararla en la web y el artículo).
4. Número exacto de celdas dentro de Puno (`~2,400` estimadas), número total de vectores y licencia de la capa de distritos.
5. Disponibilidad de acceso por lectura parcial (COG / `rasterio`) para descargar solo el recorte sin bajar archivos globales completos si el servidor lo soporta.

### 3.2. Datos y Vectorización (3D → 18D+)
- **Unidad de cálculo:** Celdas de **CHIRPS v3** a $0.05^\circ$ ($\approx 5\text{ km}$). Los resultados se agregan/presentan por **distrito** en la interfaz.
- **Inicio de campaña:** **1 de septiembre**. Cada paso temporal es una **década** (10 días; 3 décadas por mes).
- **Construcción del vector en la fecha de corte $t$:**
  - Vector $x_t$ con la anomalía de lluvia de cada década desde septiembre hasta $t$.
  - Dimensión variable natural: desde **$d = 3$** (al inicio de campaña) hasta **$d = 18+$** (campaña avanzada).
  - **Cálculo de anomalía sin fuga de datos:** la normal climática de cada celda y década se calcula siempre **excluyendo el año que se está evaluando** (*leave-one-year-out*).
- **Desenlace guardado para cada campaña pasada y fecha de corte:**
  - Comportamiento agregado en las **6 décadas siguientes** ($2\text{ meses}$).
  - Clasificación en **terciles locales** de la propia celda (**bajo, normal, alto**).
  - **Racha seca más larga** medida en **décadas** (no en días, evitando el sesgo de desagregación diaria modelada de CHIRPS).

### 3.3. Motor de Búsqueda por Similitud
- **Métrica:** Distancia euclidiana sobre vectores de anomalías (permite poda exacta en **VP-Tree**).
- **Filtro espacial y anti-repetición:**
  - Se consulta en la vecindad espacial de la celda y en fechas de corte cercanas.
  - Se solicitan **$k \approx 50$ vecinos** y se conserva **máximo 1 representante por año**, evitando que celdas vecinas del mismo año saturen el resultado.
- **Respuesta probabilística ponderada:**
  - Inspirado en *AtmoSwing*, los análogos se ponderan por distancia.
  - Se muestra la distribución (*cuántas terminaron bajas, normales y altas* + rachas secas observadas) **siempre acompañada de la tasa base histórica normal** de esa zona.

### 3.4. Control de Confianza (Las 3 Reglas Congeladas)
La interfaz solo muestra distribución de apoyo a la decisión si se cumplen **simultáneamente**:
1. **Supera a la climatología:** en la evaluación retrospectiva de esa zona y fecha de corte, los análogos mejoran a la climatología ($RPSS > 0$).
2. **Suficientes análogos:** existe un mínimo predefinido de campañas análogas independientes disponibles.
3. **Dentro del rango histórico:** la distancia a los análogos no supera el umbral histórico (si El Niño 2026 u otro evento queda fuera de lo visto desde 1981, se bloquea la salida).

> **Si falla cualquiera de las 3 reglas:** la demo muestra explícitamente **«Sin señal útil»** con la explicación del motivo (ej. *«Esta campaña está fuera del rango histórico visto desde 1981 en esta zona»*).

### 3.5. Protocolo de Evaluación Científica
- **Validación *leave-one-year-out*:** se retira una campaña completa (de todas las celdas y de la normal), se consulta con ella y se evalúa su desenlace.
- **Métricas probabilísticas:** **RPSS** (*Ranked Probability Skill Score*) y **Brier Score**, desglosadas por fecha de corte.
- **Intervalos de confianza:** remuestreo (*bootstrap*) **por año** ($\approx 45$ campañas independientes), evitando sobreestimar la significancia estadística por correlación espacial entre celdas vecinas.
- **Líneas base (*Baselines*) obligatorias:**
  1. Climatología histórica (terciles base).
  2. Persistencia simple (*«si llovió poco, seguirá poco»*).
  3. Modelo basado solo en índice de El Niño (**RONI** oficial de NOAA desde feb-2026 como principal y **ONI** como contraste).
- **Producto principal de evaluación:** **Mapa de Utilidad** de Puno (en qué distritos y momentos de la campaña sí ayuda la similitud y dónde no).

### 3.6. Índice Propio y Benchmark de Estructuras de Datos (EDA)
- **Implementaciones propias:** `VP-Tree` (exacto, verificado 100 % contra fuerza bruta) y `HNSW` propio, en Python (benchmark) y JavaScript (demo).
- **Comparativa contra librerías industriales:** `FAISS` y `hnswlib`.
- **Métricas reportadas (sin sesgo de lenguaje):**
  - `Recall@10` vs. **QPS** (consultas por segundo).
  - **Número de distancias calculadas** (métrica algorítmica independiente de Python vs C++).
  - Tiempo de construcción y memoria (MB).
- **Experimento de dimensionalidad y escala real:**
  - Comportamiento del índice al crecer naturalmente de **3D → 9D → 18D+** (evidenciando dónde el VP-Tree exacto pierde poda por la maldición de la dimensionalidad).
  - Escala del recuadro andino mayor para alcanzar millones de vectores reales (**~1M–10M est.**) sin datos sintéticos.

---

## 4. Diseño de la Nueva Demo Web Estática

### 4.1. Interfaz Principal (Lenguaje simple para productores/técnicos)
1. **Selector / Mapa interactivo de Puno (109 distritos):**
   - Dos modos de visualización en el mapa: **Consulta actual** y **Mapa de Utilidad** (dónde el método sí aporta señal).
2. **Selector de fecha de corte / campaña:**
   - Permite probar la campaña actual y **casos retrospectivos de sequías históricas conocidas en Puno**.
3. **Gráfico de barras por década:**
   - Lluvia de la campaña actual en barras por década, superpuesta sobre las curvas/barras de las campañas gemelas encontradas y cómo terminaron.
4. **Panel de Apoyo a la Decisión:**
   - Si pasa el control de confianza: probabilidad ponderada (**Bajo / Normal / Alto**), **tasa base histórica** lado a lado, racha seca observada y aviso si hay pocos casos.
   - Si no pasa el control de confianza: tarjeta **«Sin señal útil»** explicando qué regla no se cumplió.
5. **Transparencia fija siempre visible:**
   - Fuente (`CHIRPS v3 final/prelim + NOAA RONI/ONI`), fecha exacta del último dato, diferencia `prelim` vs `final`, y texto: *«Apoyo a la toma de decisiones · Evidencia histórica local · No es pronóstico oficial ni reemplaza a SENAMHI»*.

### 4.2. Pestaña Técnica y Modo Sin Conexión
- **Pestaña Técnica:** ventana temporal y espacial utilizada, dimensión actual ($d$), lista exacta de campañas vecinas con distancias y años, botón de descarga de datos de la zona y benchmark en navegador.
- **Carga ligera por bloques (`int8`):** los datos precalculados en Colab se empaquetan en bloques por zona cuantizados a enteros de 8 bits (`int8`), descargando únicamente el bloque del distrito seleccionado.
- **Modo Sin Conexión (Respaldo de presentación):** incluye un distrito/ejemplo precargado localmente para funcionar aun si falla internet durante la sustentación.

---

## 5. Nueva Estructura Objetivo del Repositorio

```text
PROYECTO/
├── index.html                        # Demo web principal (interfaz simple + pestaña técnica)
├── css/
│   └── estilo.css                    # Estilos responsivos móvil-primero
├── js/
│   ├── app.js                        # Orquestación, carga de bloques int8, control de confianza
│   ├── mapa.js                       # SVG 109 distritos + capa Mapa de Utilidad
│   ├── vptree.js                     # VP-Tree exacto para dimensión variable (3D..18D+)
│   ├── hnsw.js                       # HNSW en JS (si el benchmark recomienda usarlo en 18D+)
│   ├── graficos.js                   # Barras por década superpuestas + distribución vs tasa base
│   └── offline_sample.js             # Caso de respaldo sin conexión para presentaciones
├── data/
│   ├── distritos_puno.json           # Metadatos y mapeo distrito -> celdas CHIRPS
│   ├── utilidad_puno.json            # Mapa de utilidad (RPSS por distrito y década)
│   ├── indices_enso.json             # RONI / ONI de NOAA
│   └── bloques/                      # Bloques precalculados cuantizados en int8 por zona
├── notebooks/
│   └── pipeline_colab.ipynb          # Pipeline completo reproducible en Google Colab
├── scripts/
│   ├── 01_verificar_chirps.py        # Comprueba archivos dekads/ y prelim/ + diferencia
│   ├── 02_descargar_recortar.py      # Descarga/recorta CHIRPS v3 Puno + recuadro andino
│   ├── 03_procesar_campanas.py       # Anomalías leave-one-year-out, terciles y racha seca
│   ├── 04_evaluar_rpss.py            # Leave-one-year-out RPSS/Brier + bootstrap + utilidad
│   ├── 05_benchmark_indices.py       # VP-Tree & HNSW propios vs FAISS / hnswlib (3D..18D+)
│   └── 06_exportar_bloques_int8.py   # Genera bloques int8, utilidad_puno.json y modo offline
├── docs/
│   ├── articulo_4pag.md              # Base para el artículo científico de 4 páginas
│   └── guion_video_2min.md           # Guion del video demostrativo de 2 minutos
└── README.md
```

---

## 6. Plan de Ejecución por Hitos (Para ejecutar al dar acceso/inicio)

1. **Hito 1 — Verificación de datos reales (`01_verificar_chirps.py`):** confirmar rutas exactas de CHIRPS v3 (`dekads/` y `prelim/`), última década, peso y diferencia preliminar-final en Puno, y verificar acceso a RONI/ONI de NOAA.
2. **Hito 2 — Protocolo congelado y Descarga (`02` y `03`):** fijar en config todos los umbrales antes de ver métricas; descargar recorte de Puno (~2,400 celdas) y construir vectores 3D→18D+ con anomalías sin el año evaluado.
3. **Hito 3 — Motor propio y Benchmark (`05`):** implementar VP-Tree y HNSW en Python, verificar VP-Tree = Fuerza Bruta (100 % exacto), correr escala andina contra FAISS y `hnswlib` midiendo `recall@10`, QPS, distancias, build time y memoria.
4. **Hito 4 — Evaluación científica (`04`):** correr *leave-one-year-out* con bootstrap anual, comparar contra Climatología, Persistencia y RONI/ONI, y generar el **Mapa de Utilidad**.
5. **Hito 5 — Exportación `int8` y Nueva Demo Web (`06` + `index.html`/`js/*`):** construir la web estática sin servidor, cargar bloques `int8`, implementar control de confianza (*«Sin señal útil»*), casos históricos de sequía, pestaña técnica y respaldo offline.
6. **Hito 6 — Despliegue y Entregables Finales:** publicar en GitHub Pages, validar en celular y PC con cero errores, y generar el material del **artículo de 4 páginas** y **video de 2 minutos** con cifras reales medidas.

---

## 7. Fases Futuras (Declaradas fuera del alcance inmediato de Fase 1)
- **Fase 2:** Validación con series diarias de estaciones de **SENAMHI Puno** (si se obtienen en formato de datos) y pruebas de campo con productores y técnicos agrarios reales.
- **Fase 3:** Incorporar módulo de ganadería con **NDVI (MODIS)**, módulo de heladas/temperatura y avisos automáticos por mensajería (y localización futura a quechua y aimara).

# Plan Integral de Mejoras y Actualizaciones: Proyecto «Días Gemelos»
## Sistema de Alerta Local Temprana de Heladas en Puno mediante Búsqueda por Similitud

**Curso:** Estructuras de Datos Avanzadas (SIS220 / EDA - Unidad 2)  
**Autores:** Blanca Rosario Llanos Ticona · Abad Poma Maquera  
**Fecha:** 2026-11-30  
**Versión:** 2.0 (Hacia el nivel de *Superproyecto*)

---

## 1. Diagnóstico y Visión del Proyecto

El proyecto **«Días Gemelos»** aborda una problemática crítica del altiplano puneño: las heladas agrometeorológicas extremas ($T_{\min} \le 0\,^\circ\text{C}$, alcanzando hasta $-20.8\,^\circ\text{C}$ en zonas como Mazocruz) que afectan a más de 90 000 familias alpaqueras y causan mortandad infantil y animal.

### Comparativa: Estado Actual vs. Estado Objetivo

| Componente | Estado Actual (MVP Prototipo) | Estado Objetivo (Superproyecto Completo) |
| :--- | :--- | :--- |
| **Fuente de Datos** | NASA POWER (MERRA-2) a $\approx 50\text{ km}$ ($0.5^\circ \times 0.625^\circ$), solo 11 celdas para 109 distritos. | **ERA5-Land (ECMWF)** a $\approx 10\text{--}11\text{ km}$ ($0.1^\circ$), con cobertura microclimática específica por distrito. |
| **Tiempo Real** | Datos históricos con rezago de 3 a 5 días. No predice la noche de *hoy*. | **Open-Meteo Forecast API** en vivo sin API key para el día de *hoy* combinado con histórico de 40 años. |
| **Vectorización** | 6 variables en el MVP web vs. 8 dimensiones en `benchmark_faiss.py`. | **8 dimensiones unificadas** ($T_{\min}, T_{\max}, RH, WS, SW, P, \sin(\text{doy}), \cos(\text{doy})$). |
| **Estructura Web** | Monolito HTML de 735 KB con datos incrustados en memoria de código. | **Arquitectura desacoplada**: HTML ligero (~40 KB) + JS modular (`vptree.js`, `hnsw.js`, `app.js`) + `clima_puno.json` cargado con `fetch()`. |
| **Validación** | Tablas de aciertos básicos frente a persistencia simple. | **Protocolo meteorológico riguroso**: Matriz de confusión completa ($TP, FP, FN, TN$), CSI (*Threat Score*), FAR, POD, F1 y ROC-AUC. |
| **Benchmark** | Script aislado en Python midiendo 1 punto estático vs. FAISS. | **Evaluación QPS vs. Recall@10** variando hiperparámetros ($efSearch, M$) comparando VP-Tree, HNSW propio y FAISS. |
| **Despliegue** | Archivo local en disco. | **Repositorio en GitHub con GitHub Pages activo** para acceso universal desde celulares. |

---

## 2. Incorporación de ERA5-Land y Open-Meteo

### 2.1. ¿Por qué ERA5-Land es superior para Puno?
1. **Orografía y efecto termorregulador del Lago Titicaca:** A $50\text{ km}$ de resolución (NASA POWER), distritos ribereños como Capachica o Chucuito se mezclan en la misma celda con zonas altas de pastizales. ERA5-Land ($0.1^\circ \approx 11\text{ km}$) separa la masa de agua de las pampas y quebradas.
2. **Eliminación del sesgo de no-helada:** En NASA POWER, la celda promedia valles y lagunas, por lo que en varios distritos la mínima jamás bajaba de $0\,^\circ\text{C}$. ERA5-Land captura las verdaderas temperaturas mínimas nocturnas a 2 metros.
3. **Escala de datos para el curso:** Pasar de 11 celdas a ~80 celdas puneñas sobre 40 años ($1985\text{--}2025 = 14\,600\text{ días}$) produce más de **1.1 millones de vectores diarios reales**, cumpliendo la meta de la Unidad 2 de operar a escala de $1\text{ M}$.

### 2.2. Flujo de Datos Híbrido (Histórico + Tiempo Real)
```mermaid
flowchart TD
    subgraph Histórico ["1. Base de Conocimiento (1985-2025)"]
        E[ERA5-Land / Open-Meteo Archive] -->|descargar_era5.py| JSON[clima_puno.json]
    end

    subgraph TiempoReal ["2. Consulta en Vivo (Día de HOY)"]
        OM[API Open-Meteo Forecast] -->|fetch en JS| Q[Vector q de Hoy]
    end

    subgraph Motor ["3. Motor de Búsqueda por Similitud"]
        JSON --> V[VP-Tree / HNSW en Navegador]
        Q --> V
        V --> K[Top 5 Días Gemelos del Pasado]
    end

    subgraph Salida ["4. Alerta Local Explicable"]
        K --> AL[Semáforo de Riesgo: Bajo / Medio / Alto]
        K --> EXP[Explicación: Noches posteriores de los gemelos]
    end
```

---

## 3. Vectorización y Espacio Métrico Unificado (8D)

Cada día $t$ para un distrito se modela como un vector en $\mathbb{R}^8$:

$$x = \left[ T_{\min}, T_{\max}, RH_{2m}, WS_{10m}, SW_{\text{dwn}}, P_{\text{tot}}, \sin\left(\frac{2\pi \cdot \text{doy}}{365.25}\right), \cos\left(\frac{2\pi \cdot \text{doy}}{365.25}\right) \right]$$

### Ponderaciones Afinadas ($W$):
* **$T_{\min}$ (peso 4):** Predictor principal de la masa de aire frío previa.
* **$RH_{2m}$ (peso 2):** Clave para heladas radiativas (cielo despejado + baja humedad disparan la pérdida térmica).
* **$\sin, \cos$ (peso 2 y 1):** Obligan al índice a buscar análogos dentro de la misma estación astronómica.
* **$SW_{\text{dwn}}$ (peso 1):** Radiación solar incidente (indicador de cobertura nubosa diurna).
* **$WS_{10m}$ (peso 1):** Viento calmo nocturno favorece la estratificación térmica.
* **$P_{\text{tot}}$ (peso 0):** En temporada de heladas (mayo–agosto) la precipitación es prácticamente nula; no debe distorsionar la distancia euclidiana.

### Estandarización y Distancia:
Para evitar que variables con rangos dispares dominen el cálculo:
$$z_i = \frac{x_i - \mu_i}{\sigma_i} \cdot \sqrt{w_i}$$
$$d(x, y) = \sqrt{\sum_{i=1}^8 (z_{x, i} - z_{y, i})^2}$$

---

## 4. Metodología de Validación Científica de Resultados

Para demostrar ante el jurado que el sistema realmente predice con rigor meteorológico y no por azar, se implementa una validación retrospectiva estricta (*backtesting*).

### 4.1. Prevención de Autocorrelación Temporal (*Data Leakage*)
Al evaluar el día $t$, se excluye de la base de búsqueda una ventana de **$\pm 7$ a $\pm 15$ días** alrededor de $t$. Esto garantiza que el sistema no haga trampa encontrando «ayer» o «anteayer» como gemelos de hoy.

### 4.2. Matriz de Confusión para el Evento Helada ($T_{\min}^{t+1} \le 0\,^\circ\text{C}$)

| Realidad \ Predicción | Predice Helada ($\ge 3$ gemelos con helada) | Predice Sin Helada ($< 3$ gemelos con helada) |
| :--- | :---: | :---: |
| **Ocurrió Helada real** | **$TP$** (Acierto / Verdadero Positivo) | **$FN$** (Falla / Falso Negativo) |
| **No ocurrió Helada** | **$FP$** (Falsa Alarma) | **$TN$** (Acierto Negativo) |

### 4.3. Métricas Meteorológicas Estándar

1. **Probability of Detection (POD / Sensibilidad / Recall):**
   $$\text{POD} = \frac{TP}{TP + FN}$$
   *Mide:* ¿De todas las noches que heló, qué porcentaje logramos alertar a los alpaqueros?
2. **False Alarm Ratio (FAR):**
   $$\text{FAR} = \frac{FP}{TP + FP}$$
   *Mide:* De todas las alertas que emitimos, ¿cuántas fueron falsas alarmas?
3. **Critical Success Index (CSI / Threat Score):**
   $$\text{CSI} = \frac{TP}{TP + FP + FN}$$
   *Métrica reina en meteorología:* ignora los días tranquilos de verano ($TN$) y evalúa el acierto neto en eventos de riesgo.
4. **Heidke Skill Score (HSS):**
   Evalúa la precisión del modelo descontando los aciertos que habrían ocurrido por pura casualidad.

### 4.4. Líneas Base de Comparación (*Baselines*)
El sistema debe batir obligatoriamente a:
* **Persistencia:** Regla simple que asume que el clima de mañana será igual al de hoy (*si hoy heló, mañana helará*). Días Gemelos supera a la persistencia en los días de **inicio** y **quiebre** de una ola de frío.
* **Climatología:** Probabilidad estacional histórica del día del año.

---

## 5. Estructuras de Datos y Benchmark de Rendimiento

### 5.1. Comparativa de Complejidad

| Algoritmo | Tipo | Construcción | Consulta Media | Espacio |
| :--- | :--- | :--- | :--- | :--- |
| **Fuerza Bruta** | Exacto | $O(1)$ | $O(N \cdot d)$ | $O(N \cdot d)$ |
| **VP-Tree** (Yianilos) | Exacto | $O(N \log N)$ | $O(\log N)$ a $O(N)$ (Maldición Dim.) | $O(N)$ |
| **HNSW propio** (Malkov) | Aproximado | $O(N \log N)$ | $O(\log N)$ | $O(N \cdot M)$ |
| **FAISS Flat** | Exacto | $O(1)$ | $O(N \cdot d)$ SIMD/BLAS | $O(N \cdot d)$ |
| **FAISS HNSW** | Aproximado | $O(N \log N)$ | $O(\log N)$ C++ nativo | $O(N \cdot M)$ |

### 5.2. Experimento de la Maldición de la Dimensionalidad
En el demo interactivo se mantiene el control interactivo que grafica cómo la relación $\frac{d_{\max} - d_{\min}}{d_{\min}} \to 0$ al subir la dimensión, justificando por qué para más de 10-20 variables el VP-Tree se degrada a fuerza bruta y se vuelve obligatorio el uso de **HNSW**.

### 5.3. Curva QPS vs. Recall@10
En `benchmark_faiss.py` se agregará la medición de consultas por segundo ($\text{QPS}$) frente al acierto ($\text{Recall@10}$) variando $efSearch \in [10, 20, 40, 80, 160]$.

---

## 6. Hoja de Ruta de Implementación (Paso a Paso)

```mermaid
gantt
    title Plan de Ejecución del Proyecto
    dateFormat  YYYY-MM-DD
    section Fase 1: Arquitectura y Limpieza
    Reestructuración de archivos y desacoplar JSON :a1, 2026-12-01, 2d
    Inicialización de Git y repo en GitHub       :a2, 2026-12-02, 1d
    section Fase 2: Datos y Tiempo Real
    Script Open-Meteo / ERA5-Land (Python)        :b1, 2026-12-03, 3d
    Integración de Fetch de HOY en demo web       :b2, 2026-12-05, 2d
    section Fase 3: Algoritmos y Validación
    Unificación del vector a 8D con sen/cos       :c1, 2026-12-06, 1d
    Módulo de validación meteorológica (CSI/FAR) :c2, 2026-12-07, 2d
    Benchmark completo QPS vs Recall             :c3, 2026-12-08, 2d
    section Fase 4: Entrega y Sustentación
    Actualización de diapositivas interactivas   :d1, 2026-12-09, 2d
    Despliegue GitHub Pages y pruebas móviles    :d2, 2026-12-10, 1d
```

### Detalle de Tareas:

1. **Reestructuración de la carpeta:**
   * Extraer `clima_puno.json` del HTML monolithic para dejar un `index.html` limpio.
   * Separar el código en módulos (`js/vptree.js`, `js/hnsw.js`, `js/app.js`).
2. **Subida a GitHub:**
   * Crear `.gitignore` (para excluir caches temporales como `cache_power/` y `__pycache__/`).
   * Configurar rama `main` y activar *GitHub Pages* apuntando a la raíz.
3. **Módulo de clima en vivo:**
   * Añadir función `consultarClimaHoy(lat, lon)` conectada a la API gratuita de Open-Meteo.
4. **Validación visual en el MVP:**
   * Mostrar en la pestaña de Evidencia Técnica la tabla comparativa con $POD$, $FAR$, $CSI$ y la ventaja sobre Persistencia.
5. **Actualización de la Presentación:**
   * Reemplazar las etiquetas provisionales `ILUSTRATIVO – POR MEDIR` en [Días gemelos · Alerta local de heladas en Puno.html](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/D%C3%ADas%20gemelos%20%C2%B7%20Alerta%20local%20de%20heladas%20en%20Puno.html) con los números reales calculados en el benchmark.

---

## 7. Estructura Final del Repositorio

```text
PROYECTO/
├── index.html                  # Demo web principal interactiva (MVP)
├── presentacion.html           # Diapositivas interactivas con Three.js
├── README.md                   # Presentación oficial del proyecto para GitHub
├── PLAN_MEJORAS.md             # Este documento técnico
├── .gitignore                  # Exclusión de archivos pesados y cachés
├── css/
│   └── estilo.css              # Estilos visuales del MVP
├── js/
│   ├── mapa.js                 # Geometría SVG de los 109 distritos
│   ├── vptree.js               # Implementación formal del VP-Tree
│   ├── hnsw.js                 # Implementación formal del HNSW en JS
│   ├── openmeteo.js            # Cliente API en tiempo real
│   └── app.js                  # Lógica del semáforo, eventos y métricas
├── data/
│   ├── clima_puno.json         # Dataset histórico optimizado (8D)
│   └── distritos_puno.json     # Metadatos geográficos (lat, lon, altitud)
└── scripts/
    ├── descargar_era5_land.py  # Pipeline de descarga de alta resolución
    └── benchmark_completo.py   # Comparador FAISS vs VP-Tree vs HNSW (QPS/Recall)
```

---

Con este plan, el proyecto no solo cumple la rúbrica del curso, sino que se posiciona con el mismo nivel técnico y visual que las aplicaciones de referencia mostradas en el curso (`Shazam por dentro`, `HNSW en 3D`, etc.).

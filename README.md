# Campañas Gemelas Puno

Sistema gratuito de **apoyo a la toma de decisiones agrícolas** para los **109 distritos de Puno**, basado en búsqueda por similitud de campañas de lluvia análogas sobre **CHIRPS v3.0 (1981–noviembre 2026)** a $\approx 5\text{ km}$ de resolución, con **control de confianza** y **evaluación probabilística (RPSS / Brier)**.

> **Transparencia:** No es pronóstico oficial, no predice cosechas y no reemplaza a **SENAMHI**. Entrega evidencia histórica local con límites medidos.

**Demo web estática (GitHub Pages):** https://abad-cyber.github.io/alerta-heladas-puno/

---

## Cómo funciona

1. **Datos reales (~5 km):** **2,272 celdas** de **CHIRPS v3.0** (`0.05°`, `1981.01.1`–`2026.10.3` final vía Source Cooperative COG + `2026.11.1`–`2026.11.3` preliminar vía CHC UCSB) + índices **NOAA CPC** (**RONI** oficial desde feb-2026 como principal y **ONI** como contraste).
2. **Vector de dimensión creciente (`3D → 21D`):** Cada campaña inicia el **1 de septiembre**. En cada corte por década (10 días), el vector almacena anomalías estandarizadas *leave-one-year-out* (sin el año evaluado).
3. **Búsqueda y desenlace:** El motor (**VP-Tree exacto** y **HNSW propio**) busca en celdas cercanas ($\le 25\text{ km}$) conservando **máximo 1 vecino por año** y entrega la distribución ponderada de las **6 décadas siguientes** (`bajo / normal / alto` + racha seca en décadas) junto a la **tasa base normal**.
4. **Control de confianza («Sin señal útil»):** Solo muestra resultado si (1) `RPSS > 0` en esa zona y corte, (2) hay al menos `10` análogos independientes y (3) la distancia top-5 no supera el percentil 90 histórico. Si falla alguna regla, declara **«Sin señal útil»**.
5. **Cero servidor y respaldo sin conexión:** Bloques precalculados cuantizados en **`int8`** por distrito (`data/bloques/d_<id>.json`) con ejemplo embebido en `js/offline_sample.js`.

---

## Resultados medidos

### Evaluación *leave-one-year-out* (45 campañas: 1981–2025)
- Celdas con utilidad positiva (`RPSS > 0`): **35.8 %** en `7D`, **37.3 %** en `16D` y **41.9 %** en `21D`.
- Campaña en curso `2026` al cierre de noviembre (`9D`, `RONI SON 2026 = +2.15`): **24 de 109 distritos** cumplen el control de confianza y **85** reportan honestamente *«Sin señal útil»*.
- Diferencia medida `prelim` vs `final` sobre Puno (6 décadas de 2026): MAE `0.37–18.26 mm`, correlación espacial $r = 0.949\text{–}0.991$.

### Benchmark de estructuras de datos (`N = 15,030` vectores reales de Puno, $k=10$)

| Dimensión | Método | ms/consulta | Recall@10 | Distancias / consulta |
| :--- | :--- | :---: | :---: | :---: |
| **3D (Sep)** | Fuerza bruta NumPy | 0.215 | 1.000 | 15,030 (100.0 %) |
| **3D (Sep)** | **VP-Tree propio** | 0.221 | 1.000 | **137.7 (0.9 %)** |
| **9D (Nov)** | **VP-Tree propio** | 2.621 | 1.000 | 1,648.5 (11.0 %) |
| **9D (Nov)** | **HNSW propio (`ef=40`)** | 0.479 | 1.000 | **246.9 (1.6 %)** |
| **18D (Feb)** | **VP-Tree propio** | 8.179 | 1.000 | 5,016.1 (33.4 %) |
| **18D (Feb)** | **HNSW propio (`ef=80`)** | 0.652 | 0.983 | **334.1 (2.2 %)** |

**Escala andina real (`N = 1,000,000` vectores en 12D de `26,053` celdas CHIRPS v3):** Fuerza bruta NumPy `37.196 ms` (`26.9 QPS`, `48.0 MB`) vs `cKDTree (SciPy)` `1.095 ms` (`913.1 QPS`, `76.4 MB`, `Recall@10 = 1.000`). Reproducible con `FAISS` y `hnswlib` en `notebooks/pipeline_colab.ipynb`.

---

## Estructura del repositorio

```text
├── index.html                        # Demo web principal estática (sin API en vivo)
├── css/estilo.css                    # Estilos responsivos móvil-primero
├── js/
│   ├── app.js                        # Bloques int8, control de confianza, búsqueda en JS
│   ├── graficos.js                   # Barras por década + distribución vs tasa base
│   ├── mapa.js                       # Geometría SVG de los 109 distritos de Puno
│   ├── vptree.js / hnsw.js           # Implementaciones propias en JavaScript
│   └── offline_sample.js             # Respaldo precargado sin conexión
├── data/
│   ├── utilidad_puno.json            # Mapa de utilidad (RPSS por distrito y corte)
│   ├── indices_enso.json             # NOAA RONI y ONI
│   ├── prelim_vs_final.json          # Diferencia medida preliminar vs final
│   ├── benchmark_campanas.json       # Resultados reales del benchmark
│   └── bloques/d_<id>.json           # 109 bloques cuantizados en int8
├── scripts/
│   ├── 01_verificar_chirps.py        # Verificación CHIRPS v3 y NOAA
│   ├── 02_descargar_recortar.py      # Descarga COG/prelim de Puno + recuadro andino
│   ├── 03_procesar_campanas.py       # Anomalías LOYO, terciles y racha seca
│   ├── 04_evaluar_rpss.py            # Evaluación RPSS/Brier + bootstrap anual
│   ├── 05_benchmark_indices.py       # VP-Tree, HNSW, cKDTree, FAISS/hnswlib (3D..18D, 1M)
│   └── 06_exportar_bloques_int8.py   # Exportación de bloques int8 y respaldo offline
├── notebooks/pipeline_colab.ipynb    # Pipeline reproducible completo en Google Colab
└── docs/
    ├── articulo_4pag.md              # Base del artículo científico (4 páginas)
    └── guion_video_2min.md           # Guion del video de 2 minutos
```

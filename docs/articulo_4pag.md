# Campañas Gemelas Puno: Búsqueda de Campañas Agrícolas Análogas con Control de Confianza y Evaluación Probabilística sobre CHIRPS v3

**Autores:** Blanca Rosario Llanos Ticona · Abad Poma Maquera  
**Curso:** Estructuras de Datos Avanzadas (SIS220 · Unidad 2)

---

## Resumen
La agricultura del altiplano de Puno depende fuertemente de la distribución de lluvias entre septiembre y mayo. Los boletines climáticos regionales rara vez responden a la pregunta local del productor o técnico agrario: *«en mi zona (~5 km), ¿esta campaña se parece a alguna anterior desde 1981 y cómo terminaron las más parecidas?»*. Presentamos **Campañas Gemelas Puno**, un sistema de apoyo a la toma de decisiones sin servidor basado en búsqueda métrica de análogos históricos sobre datos **CHIRPS v3.0** (1981–noviembre 2026, 2,272 celdas de 0.05° dentro de los 109 distritos de Puno). Cada campaña se representa mediante un vector de anomalías de lluvia por décadas cuya dimensión crece naturalmente de **3D a 21D** conforme avanza la campaña. Implementamos desde cero un **VP-Tree exacto** y un grafo **HNSW**, evaluando la maldición de la dimensionalidad sobre 15,030 vectores reales de Puno y escalando hasta **1,000,000 de vectores reales andinos**. La evaluación retrospectiva *leave-one-year-out* (45 campañas independientes, 1981–2025) mediante **RPSS** y **bootstrap anual** demuestra que la similitud de lluvia aporta señal positiva en hasta **41.9 % de las celdas** en cortes tardíos (`21D`) y en **24 de 109 distritos** al cierre de noviembre (`9D`), mientras un **control de confianza de tres reglas** bloquea explícitamente el resto declarando *«Sin señal útil»*.

---

## 1. Introducción y Motivación
En septiembre–noviembre de 2026, los índices de El Niño alcanzaron valores elevados (NOAA CPC `RONI = +2.15`, `ONI = +2.73` en `SON 2026`), aumentando la incertidumbre al inicio de la campaña agrícola puneña. En lugar de emitir predicciones categóricas opacas, el enfoque de *Analog Forecasting* (AtmoSwing; antecedentes en Andes centrales y sur de Perú) entrega evidencia histórica interpretable: las campañas pasadas más parecidas y su desenlace observado junto con la tasa base local.

---

## 2. Datos y Metodología
- **Precipitación por décadas:** CHIRPS v3.0 final (`1981.01.1`–`2026.10.3`) extraído vía HTTP Range Requests sobre Cloud-Optimized GeoTIFFs (Source Cooperative) y producto preliminar (`2026.11.1`–`2026.11.3`, CHC UCSB). La comparación empírica sobre Puno en 6 décadas de 2026 mostró correlaciones espaciales de $r = 0.949\text{–}0.991$ y MAE entre $0.37\text{ mm}$ y $18.26\text{ mm}$.
- **Vectorización sin fuga de datos:** Cada campaña inicia el 1 de septiembre (`27` décadas hasta mayo). En el corte $c \in [3, 21]$, el vector $x \in \mathbb{R}^c$ contiene anomalías estandarizadas respecto a las 44 campañas restantes (*leave-one-year-out*). El desenlace en las 6 décadas posteriores ($c..c+5$) se resume en terciles locales (`bajo`, `normal`, `alto`) y racha seca máxima medida en décadas.
- **Búsqueda y control de confianza:** Dentro de una vecindad espacial $\le 25\text{ km}$, se buscan candidatos con **VP-Tree** conservando máximo 1 vecino por año (top 15 años distintos) ponderados por distancia. Solo se emite distribución si: (1) $\text{RPSS} > 0$, (2) existen $\ge 10$ análogos independientes y (3) la distancia media top-5 no excede el percentil 90 histórico.

---

## 3. Resultados de Estructuras de Datos (3D → 18D y Escala 1M)
Medición sobre $N = 15,030$ vectores reales de Puno ($k = 10$, tolerante a empates exactos):

| Dimensión | Método | ms/consulta | QPS | Recall@10 | Distancias / consulta |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **3D (Sep)** | Fuerza bruta NumPy | 0.215 | 4,651.2 | 1.000 | 15,030 (100.0 %) |
| **3D (Sep)** | **VP-Tree propio** | 0.221 | 4,533.7 | **1.000** | **137.7 (0.9 %)** |
| **3D (Sep)** | HNSW propio (`ef=40`) | 0.383 | 2,608.9 | 1.000 | 201.0 (1.3 %) |
| **9D (Nov)** | **VP-Tree propio** | 2.621 | 381.5 | **1.000** | 1,648.5 (11.0 %) |
| **9D (Nov)** | HNSW propio (`ef=40`) | 0.479 | 2,087.8 | 1.000 | **246.9 (1.6 %)** |
| **18D (Feb)** | **VP-Tree propio** | 8.179 | 122.3 | **1.000** | 5,016.1 (33.4 %) |
| **18D (Feb)** | **HNSW propio (`ef=80`)** | 0.652 | 1,532.7 | **0.983** | **334.1 (2.2 %)** |

En el experimento a escala andina real ($N = 1,000,000$ vectores en 12D de 26,053 celdas CHIRPS v3), Fuerza bruta NumPy requirió `37.196 ms` (`26.9 QPS`, `48.0 MB`), mientras que `cKDTree (SciPy)` respondió en `1.095 ms` (`913.1 QPS`, `76.4 MB`, `Recall@10 = 1.000`). En Google Colab (`notebooks/pipeline_colab.ipynb`) se incluye la ejecución directa contra `FAISS` y `hnswlib` nativos en C++.

---

## 4. Evaluación Meteorológica, Mapa de Utilidad y Arquitectura Web
La evaluación *leave-one-year-out* con bootstrap anual (1,000 réplicas sobre 45 años independientes) mostró que la similitud de lluvia no mejora de forma uniforme todo el altiplano: el RPSS medio regional oscila entre `-0.056` y `-0.011`, pero alcanza utilidad positiva (`RPSS > 0`) en **35.8 % de celdas en 7D**, **37.3 % en 16D** y **41.9 % en 21D** (superando en esos cortes agregados a RONI y Persistencia en cobertura útil). Para el corte de fin de noviembre 2026 (`9D`), **24 de 109 distritos** superaron los 3 criterios del control de confianza y **85 distritos** activaron de forma transparente el estado *«Sin señal útil»*.

La demo web estática carga de manera diferida bloques por distrito cuantizados en `int8` (~240 KB promedio), corre VP-Tree y HNSW directo en JavaScript e incluye respaldo sin conexión.

---

## 5. Limitaciones y Trabajo Futuro
Los datos son estimaciones satelitales-estación CHIRPS v3 (sin mezclar con v2), la lluvia no equivale directamente a cosecha y el idioma inicial es español. Como Fase 2 se plantea validar con series de estaciones de SENAMHI Puno y pruebas con técnicos agrarios; como Fase 3, sumar NDVI (MODIS) para ganadería, heladas y alertas por mensajería.

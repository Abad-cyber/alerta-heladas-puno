# Días Gemelos — Alerta Local de Heladas en Puno

Sistema de alerta temprana local de heladas agrometeorológicas ($T_{\min} \le 0\,^\circ\text{C}$) para los **109 distritos de Puno**, basado en búsqueda por similitud (*k*-NN exacto con **VP-Tree** y aproximado con **HNSW**) sobre series climáticas históricas y datos en tiempo real vía **Open-Meteo**.

**Curso:** Estructuras de Datos Avanzadas (SIS220 · Unidad 2)  
**Autores:** Blanca Rosario Llanos Ticona · Abad Poma Maquera  
**Demo en vivo (GitHub Pages):** https://abad-cyber.github.io/alerta-heladas-puno/

---

## ¿Cómo funciona?

1. **Vectorización 8D unificada:** Cada día $t$ de un distrito se representa en $\mathbb{R}^8$:
   $$x = \left[ T_{\min},\, T_{\max},\, RH_{2m},\, WS_{10m},\, SW_{\text{dwn}},\, P_{\text{tot}},\, \sin\!\left(\frac{2\pi \cdot \text{doy}}{365.25}\right),\, \cos\!\left(\frac{2\pi \cdot \text{doy}}{365.25}\right) \right]$$
   Los vectores se estandarizan ($z$-score) y se ponderan priorizando la temperatura mínima, la humedad relativa y la época del año.
2. **Búsqueda por similitud:** El motor en navegador (**VP-Tree** de Yianilos y **HNSW** propio) recupera los **5 días gemelos** más parecidos del registro histórico (excluyendo una ventana de $\pm 7$ días alrededor de la fecha consultada para evitar autocorrelación temporal).
3. **Semáforo explicable:** Se evalúa cuántas de las noches *posteriores* a esos 5 días gemelos terminaron en helada ($T_{\min}^{t+1} \le 0\,^\circ\text{C}$):
   - **Verde (Riesgo bajo):** 0–1 de 5 gemelos con helada.
   - **Ámbar (Riesgo medio):** 2–3 de 5 gemelos con helada.
   - **Rojo (Riesgo alto):** 4–5 de 5 gemelos con helada.
4. **Consulta en vivo (Open-Meteo):** El botón **«⚡ Consultar hoy en tiempo real»** obtiene el clima de hoy para las coordenadas del distrito seleccionado y consulta sus días gemelos al instante.
5. **Validación meteorológica retrospectiva:** Calcula matriz de confusión ($TP, FN, FP, TN$), **POD**, **FAR**, **CSI** (*Threat Score*) y **HSS** (*Heidke Skill Score*), comparando **Días Gemelos** frente a la línea base de **Persistencia**.

---

## Estructura del proyecto

```text
├── index.html                        # Demo web principal (ligero y modular)
├── css/
│   └── estilo.css                    # Estilos oscuros y diseño responsivo móvil
├── js/
│   ├── app.js                        # Orquestación 8D, semáforo, validación POD/FAR/CSI
│   ├── vptree.js                     # Vantage-Point Tree (búsqueda exacta)
│   ├── hnsw.js                       # HNSW en JavaScript (búsqueda aproximada)
│   ├── openmeteo.js                  # Cliente Open-Meteo Forecast en tiempo real
│   └── mapa.js                       # Geometría SVG de los 109 distritos de Puno
├── data/
│   ├── clima_puno.json               # Serie histórica diaria (NASA POWER MERRA-2)
│   └── distritos_puno.json           # Coordenadas de los 109 distritos
├── scripts/
│   ├── descargar_era5_land.py        # Descarga histórica de alta resolución ERA5-Land (0.1°)
│   └── benchmark_completo.py         # Benchmark QPS vs Recall@10 (NumPy, cKDTree, FAISS)
├── PLAN_MEJORAS_Y_ACTUALIZACIONES.md # Plan técnico detallado
└── README.md
```

---

## Ejecución local

Al usar módulos ES (`<script type="module">`) y `fetch('data/clima_puno.json')`, abre el proyecto mediante un servidor HTTP local:

```bash
python -m http.server 8080
```

Luego abre `http://localhost:8080` en tu navegador.

### Descargar datos ERA5-Land de mayor resolución (~11 km)

```bash
python scripts/descargar_era5_land.py 2015-01-01 2025-11-25
```

El archivo generado (`data/clima_puno_era5land.json`) puede cargarse directamente en la interfaz web mediante **«Cargar otro clima (JSON)»**.

### Benchmark en Python (FAISS vs cKDTree vs Fuerza Bruta)

```bash
pip install faiss-cpu scipy numpy
python scripts/benchmark_completo.py data/clima_puno.json 200000
```

# Guía de Exposición de la Demo — «Días Gemelos»
## Alerta Local Temprana de Heladas en Puno mediante Búsqueda por Similitud (8D)

**URL de la demo en vivo:** `https://abad-cyber.github.io/alerta-heladas-puno/`  
**Curso:** Estructuras de Datos Avanzadas (SIS220 · Unidad 2)

---

## 1. ¿Cuál es el enfoque del proyecto y qué propone?

### El problema
En Puno, las heladas agrometeorológicas ($T_{\min} \le 0\,^\circ\text{C}$) golpean a zonas altoandinas con impactos graves en cultivos, ganado alpaquero y salud. Los pronósticos meteorológicos globales suelen dar un número general poco interpretable para una comunidad rural.

### El enfoque de «Días Gemelos» (k-NN climático explicable)
En lugar de usar una «caja negra» (como una red neuronal) que solo dice *"probabilidad 70 %"*, **Días Gemelos** aplica **búsqueda por similitud en espacios métricos**:

> **Idea central:** *"Toma las condiciones climáticas de hoy (temperatura, humedad, viento, radiación, lluvia y época del año), busca en el historial real los **5 días pasados más parecidos** (sus días gemelos), y observa qué pasó **la noche siguiente** a cada uno de ellos."*

### Regla de decisión y semáforo
- **Evento objetivo (helada):** $T_{\min}^{t+1} \le 0\,^\circ\text{C}$ (temperatura mínima del **día siguiente** menor o igual a $0\,^\circ\text{C}$).
- **Semáforo de alerta (sobre los 5 gemelos recuperados):**
  - 🟢 **Riesgo bajo:** `0–1` de 5 gemelos terminaron en helada.
  - 🟡 **Riesgo medio:** `2–3` de 5 gemelos terminaron en helada.
  - 🔴 **Riesgo alto:** `4–5` de 5 gemelos terminaron en helada.
- **Ventaja clave:** Es **100 % explicable** ante el usuario y el jurado: el sistema muestra exactamente *qué 5 fechas del pasado* se parecieron a hoy, su porcentaje de similitud y qué temperatura ocurrió la noche siguiente en cada una.
- **Escalabilidad modular a otros fenómenos:** La misma arquitectura sirve para alertar **sequías, lluvias extremas, granizadas o veranillos** cambiando únicamente las variables del vector y la regla de evento objetivo del día siguiente.

---

## 2. Arquitectura y Flujo Completo del Sistema

La demo está desacoplada en módulos web ligeros (`index.html`, `css/estilo.css`, `js/app.js`, `js/vptree.js`, `js/hnsw.js`, `js/openmeteo.js`, `js/mapa.js`) y corre completamente en el navegador del usuario sobre GitHub Pages.

```mermaid
flowchart TD
    subgraph Hist ["1. Base Histórica (Pasado)"]
        NP["NASA POWER MERRA-2<br/>data/clima_puno.json (2,192 días)"]
        E5["ERA5-Land 0.1° (Opcional ~11 km)<br/>scripts/descargar_era5_land.py"]
    end

    subgraph Live ["2. Consulta en Vivo (HOY)"]
        OM["Open-Meteo Forecast API<br/>js/openmeteo.js (fetch en vivo)"]
    end

    subgraph Motor ["3. Motor Métrico 8D en Navegador"]
        VEC["Vectorización 8D + Z-score + Pesos<br/>[Tmin, Tmax, RH, WS, SW, P, sin(doy), cos(doy)]"]
        IDX["Índice Métrico en Memoria<br/>VP-Tree (exacto) / HNSW (aprox.)"]
        FIL["Filtro anti-fuga temporal<br/>Excluye ±7 días (solo en modo histórico)"]
    end

    subgraph Out ["4. Salida Explicable y Validación"]
        SEM["Semáforo Local (Verde/Ámbar/Rojo)<br/>+ Tabla Top 5 Días Gemelos"]
        VAL["Validación Meteorológica<br/>POD, FAR, CSI, HSS vs Persistencia"]
    end

    NP -->|fetch al cargar| VEC
    E5 -.->|Cargar otro clima JSON| VEC
    OM -->|Botón ⚡ Consultar hoy| VEC
    VEC --> IDX --> FIL --> SEM
    IDX --> VAL
```

### Paso a paso de lo que ocurre internamente
1. **Carga inicial:** Al abrir `index.html`, [app.js](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/js/app.js) descarga [clima_puno.json](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/data/clima_puno.json) (`658 KB`) y renderiza el mapa SVG de los **109 distritos** ([mapa.js](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/js/mapa.js)).
2. **Vectorización 8D unificada:** Cada día $t$ se convierte en un vector en $\mathbb{R}^8$:
   $$x = \left[ T_{\min},\; T_{\max},\; RH_{2m},\; WS_{10m},\; SW_{\text{dwn}}\;(\text{MJ/m}^2),\; P_{\text{tot}},\; \sin\!\left(\frac{2\pi \cdot \text{doy}}{365.25}\right),\; \cos\!\left(\frac{2\pi \cdot \text{doy}}{365.25}\right) \right]$$
   Se estandariza cada dimensión ($z$-score usando media $\mu_i$ y desviación $\sigma_i$ de la celda) y se aplica el vector de pesos por defecto:
   $$W = [4,\; 1,\; 2,\; 1,\; 1,\; 0,\; 2,\; 1]$$
   *(Prioriza $T_{\min}$ con peso 4, humedad con 2 y componente estacional $\sin/\cos$ con 2 y 1; lluvia lleva peso 0 porque en época seca de heladas casi no llueve y distorsionaría la distancia).*
3. **Construcción del índice ([vptree.js](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/js/vptree.js)):** Para la celda del distrito consultado se construye un **VP-Tree** en memoria sobre los 2,192 días.
4. **Consulta (histórica o en vivo):**
   - Si el usuario elige una **fecha del pasado**, busca los vecinos más cercanos excluyendo una ventana de **$\pm 7$ días** alrededor de esa fecha (para no «hacer trampa» devolviendo ayer o anteayer como gemelo).
   - Si el usuario presiona **«⚡ Consultar hoy en tiempo real»**, [openmeteo.js](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/js/openmeteo.js) pide el clima de **hoy** en vivo, arma el vector 8D con la fecha de hoy y busca en todo el historial (sin exclusión de $\pm 7$ días porque hoy es un dato nuevo fuera del archivo histórico).
5. **Validación y benchmark:** En el panel técnico, evalúa retrospectivamente todas las noches del distrito con **POD, FAR, CSI y HSS** frente a la línea base de **Persistencia**, y mide en el navegador la velocidad de **Fuerza Bruta vs VP-Tree vs HNSW propio**.

---

## 3. Importancia de las APIs y Fuentes de Datos (¿Por qué usamos cada una?)

Una pregunta segura del jurado es **por qué hay dos APIs (NASA POWER y Open-Meteo)** y **por qué no usar solo una o una base de datos**. Esta es la lógica exacta:

### A. NASA POWER (MERRA-2) → El «archivo histórico rápido»
- **Qué aporta:** Serie diaria real y continua (`01/01/2020` a `31/12/2025`, 2,192 días) de las 6 variables físicas en 11 celdas que cubren los 109 distritos.
- **Por qué se guarda en JSON estático (`data/clima_puno.json`):** El navegador no tiene que esperar 11 peticiones a la NASA cada vez que alguien abre la web; descarga `658 KB` una sola vez en milisegundos.
- **Limitación conocida (importante decirlo con transparencia):**
  1. **Rezago de 3 a 5 días:** NASA POWER no publica datos del día de *hoy* al instante, por lo que **por sí sola no puede dar una alerta para esta noche**.
  2. **Resolución gruesa (~50 km):** Una misma celda agrupa distritos ribereños del Titicaca con zonas altas. Por ejemplo, **Santa Rosa (Mazocruz)** hereda en MERRA-2 la celda de **Juli**, donde el efecto termorregulador del lago suaviza las mínimas y hace parecer que casi no hay heladas.

### B. Open-Meteo Forecast API → El «sensor en tiempo real de HOY»
- **Qué resuelve:** Cubre exactamente el vacío de NASA POWER permitiendo consultar **el día de hoy en vivo** para las coordenadas exactas (`lat, lon`) de cualquiera de los 109 distritos.
- **Por qué es ideal para una demo web:**
  - Es **gratuita, sin API key y con CORS habilitado** (el navegador la consulta directo por `fetch()`, sin necesitar servidor backend ni exponer claves).
  - Devuelve las variables en **las mismas unidades exactas** que el histórico (`wind_speed_unit=ms` en `m/s` y `shortwave_radiation_sum` en `MJ/m²`), evitando sesgos en la distancia euclidiana.
  - Los datos de hoy **no se guardan en disco**: viven en memoria durante la sesión para disparar la consulta al VP-Tree.

### C. Open-Meteo Archive / ERA5-Land (`0.1° ≈ 11 km`) → La «ruta de alta resolución»
- Implementada en [descargar_era5_land.py](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/scripts/descargar_era5_land.py) usando [distritos_puno.json](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/data/distritos_puno.json).
- Reduce la malla de ~50 km (11 celdas) a **~11 km**, separando el Lago Titicaca de pampas y quebradas como Mazocruz.
- Permite escalar hasta 40 años (1985–2025) superando **1 millón de vectores** para pruebas con **FAISS** ([benchmark_completo.py](file:///c:/Users/abadp/Videos/6%20SEMESTRE/ESTRUCTURAS%20DE%20DATOS%20AVANZADAS/UNIDAD%202/PROYECTO/scripts/benchmark_completo.py)), y su salida JSON puede cargarse directo en la web con **«Cargar otro clima (JSON)»**.

### D. ¿Por qué no usar una Base de Datos (y cuándo sí usarla)?
- **En este demo (6 años / ~24 mil registros):** Un JSON de `658 KB` + índices en memoria en el navegador logra **latencia sub-milisegundo (< 0.1 ms)** y despliegue gratis 24/7 en GitHub Pages sin backend.
- **En producción real (> 1 millón de vectores):** Si se cargaran 40 años de ERA5-Land para todo el Perú + envío masivo de alertas SMS/WhatsApp + ingestión diaria automática, **sí** convendría un backend con **FastAPI + FAISS** o **PostgreSQL + pgvector**, devolviendo al celular únicamente los 5 gemelos.

---

## 4. Guion Paso a Paso para Presentar la Demo (3–4 minutos)

Abre **`https://abad-cyber.github.io/alerta-heladas-puno/`** y sigue este orden:

### Paso 1 — Panorama general y mapa interactivo (30 seg)
- **Qué mostrar:** Señala el título, el badge superior (`Datos reales · NASA POWER (MERRA-2) · 01/01/2020 a 31/12/2025 · 11 celdas → 109 distritos · Vector 8D`) y el mapa SVG de los 109 distritos coloreados según el nivel de riesgo.
- **Qué decir:** *"La web carga datos climáticos reales y construye un índice VP-Tree directamente en el navegador para los 109 distritos de Puno. Cada color en el mapa indica cuántos de los 5 días gemelos terminaron en helada."*

### Paso 2 — Caso histórico extremo: «Noche más fría del registro» (45 seg)
- **Qué hacer:** Haz clic en el chip **Macusani** (o selecciónalo en el mapa/lista) y luego presiona **«Noche más fría del registro»**.
- **Qué mostrar:** El semáforo cambia a **Riesgo alto** (rojo) y la tabla **«Los 5 días gemelos»** muestra las 5 fechas más similares de otros años con su `%` de parecido y la temperatura mínima de la noche siguiente ($\le 0\,^\circ\text{C}$).
- **Qué decir:** *"Excluimos $\pm 7$ días alrededor de la fecha consultada para evitar autocorrelación temporal. Aun así, el motor encuentra días análogos de otros años que también terminaron en helada."*

### Paso 3 — Conexión en vivo con Open-Meteo (45 seg)
- **Qué hacer:** Presiona el botón turquesa **«⚡ Consultar hoy en tiempo real»**.
- **Qué mostrar:** El panel aparece con las 6 variables reales de **hoy** traídas desde Open-Meteo en vivo y actualiza automáticamente el semáforo y los 5 gemelos.
- **Qué decir:** *"NASA POWER tiene un rezago de 3 a 5 días; por eso integramos Open-Meteo en tiempo real. Tomamos el clima de hoy, lo proyectamos al mismo espacio 8D (con $\sin/\cos$ de la fecha actual) y lo comparamos contra el histórico."*

### Paso 4 — Ajuste interactivo 8D (20 seg)
- **Qué hacer:** Despliega **«Ajustar variables y pesos 8D (avanzado)»**, baja el deslizador **Mín. (°C)** hacia `-4 °C` y muestra cómo cambian al instante el semáforo y los 5 gemelos.
- **Qué decir:** *"El espacio métrico es ponderado: la temperatura mínima y la estación tienen mayor peso, mientras que la lluvia tiene peso 0 para no distorsionar la distancia en temporada seca."*

### Paso 5 — Evidencia técnica, validación y benchmark (1 min)
- **Qué hacer:** Con **Macusani** seleccionado, despliega **«Evidencia técnica y validación meteorológica»** y haz clic en **«Medir con este distrito»**.
- **Qué mostrar:**
  1. **Métricas meteorológicas (Macusani, 2,191 noches, 36.1 % heladas):** `POD = 66.1%`, `FAR = 27.5%`, `CSI = 52.8%`, `HSS = 53.0%` y la tabla comparativa frente a Persistencia (`FAR 30.3%`, menos falsas alarmas con Días Gemelos).
  2. **Benchmark en navegador:** **Fuerza bruta** evalúa las `2,192` distancias (`~0.06 ms`), **VP-Tree** evalúa solo `364` distancias (`~0.02–0.03 ms`, evitando >83 % de comparaciones con `100 %` recall), y **HNSW propio** evalúa `223` distancias (`100 %` recall).
  3. **Maldición de la dimensionalidad:** Muestra las barras de 1 a 8 dimensiones (`2.7%` de los días examinados en 1D subiendo hasta `~20.6%` en 8D), explicando por qué cuando suben las dimensiones el VP-Tree pierde capacidad de poda y **HNSW / FAISS** se vuelven indispensables a gran escala.

---

## 5. Preguntas Frecuentes del Jurado (Respuestas Rápidas)

1. **¿Por qué no usaron Machine Learning o Deep Learning?**  
   *Porque un modelo de caja negra no le explica a una autoridad local o productor por qué da alerta. Nuestra búsqueda por similitud en 8D entrega evidencia auditable: los 5 días reales del pasado más parecidos a hoy.*
2. **¿Cómo evitan que el sistema «haga trampa» eligiendo el día de ayer?**  
   *En la validación retrospectiva y consultas históricas excluimos una ventana de $\pm 7$ días alrededor de la fecha consultada. En tiempo real (Open-Meteo), hoy no existe en el histórico, por lo que no hay fuga temporal.*
3. **¿Por qué en distritos como Santa Rosa (Mazocruz) no salen heladas en la validación?**  
   *Por una limitación conocida del dataset base NASA POWER MERRA-2 (~50 km): asigna a Santa Rosa la celda cercana a Juli/Lago Titicaca, suavizando los extremos. Para resolverlo incluimos el pipeline `scripts/descargar_era5_land.py` (ERA5-Land a ~11 km) compatible directo con la web.*
4. **¿Por qué no usaron una base de datos?**  
   *Para ~24 mil vectores (`658 KB`), cargar el JSON y construir el VP-Tree en memoria del navegador es más rápido (< 0.1 ms por consulta), gratuito en GitHub Pages y demuestra directamente las estructuras de datos del curso. Al escalar a millones de vectores (40 años ERA5-Land), se delega el índice FAISS a un backend o `pgvector`.*
5. **¿Qué diferencia hay entre el benchmark de la web y el script de Python?**  
   *En la web medimos JavaScript puro en el navegador (Fuerza bruta, VP-Tree, HNSW propio sobre 2,192 días). En `scripts/benchmark_completo.py` evaluamos en C++/Python (`FAISS Flat`, `FAISS HNSW` variando `efSearch`, `cKDTree` y `NumPy`) midiendo QPS vs. Recall@10 a escala de cientos de miles de vectores.*

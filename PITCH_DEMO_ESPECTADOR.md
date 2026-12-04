# Días Gemelos — Alerta Local de Heladas en Puno
### Cómo presentar y «vender» la demo de forma sencilla al público

**Pruébalo en vivo:** `https://abad-cyber.github.io/alerta-heladas-puno/`

---

## 1. El gancho (los primeros 15 segundos)

> *"En Puno, una sola noche de helada puede destruir cultivos enteros y matar crías de alpaca. El problema no es solo el frío, sino no saber a tiempo en tu propio distrito si **esta noche** va a helar y **por qué**. Por eso creamos **Días Gemelos**."*

---

## 2. ¿Qué resuelve y qué lo hace diferente?

La mayoría de apps del clima solo te muestran una temperatura genérica y no te explican de dónde sale. **Días Gemelos** cambia la pregunta:

> **No adivina al azar: busca en la memoria real del clima de Puno.**

Si hoy en tu distrito hace un día despejado, seco, con poco viento y frío al amanecer, el sistema busca en años anteriores **los 5 días más parecidos a hoy** (*sus días gemelos*) y te muestra **qué pasó la noche siguiente en cada uno**.

- 🟢 **0–1 gemelos helaron:** Riesgo bajo.
- 🟡 **2–3 gemelos helaron:** Riesgo medio (precaución).
- 🔴 **4–5 gemelos helaron:** Riesgo alto (alerta temprana para proteger ganado y cultivos).

**La gente confía en lo que puede ver:** en lugar de un número misterioso, el usuario ve **5 fechas reales de su propio distrito** y cómo terminaron.

---

## 3. ¿Por qué esta demo funciona tan bien? (3 puntos fuertes para destacar)

1. **Cobertura total y local (109 distritos de Puno):**  
   No es un promedio de todo el departamento; tocas tu distrito en el mapa interactivo (desde Puno o Juliaca hasta Macusani o Mazocruz) y obtienes el análisis para esa zona.
2. **Memoria histórica + Clima de HOY en vivo:**  
   - **Pasado:** Tiene cargados más de 2,190 días reales de NASA POWER listos para consultar al instante.
   - **Presente:** Con un clic en **«⚡ Consultar hoy en tiempo real»**, se conecta a **Open-Meteo** y evalúa el riesgo para **esta misma noche** sin instalar nada ni pagar servidores.
3. **Rápido y comprobado científicamente:**  
   - Funciona directo desde cualquier celular o computadora en menos de **1 milisegundo** gracias a un motor inteligente (**VP-Tree**), evitando revisar los miles de días uno por uno.
   - No es solo bonito: incluye validación meteorológica real (**POD, FAR, CSI**) y comparación frente a reglas simples para demostrar cuándo y cuánto acierta.

---

## 4. Demostración en 3 clics (para atrapar al espectador)

1. **«Mira tu distrito»:** Abre la página en el celular o proyector y toca un distrito en el mapa (ej. **Macusani**).
2. **«Mira la prueba del pasado»:** Presiona **«Noche más fría del registro»**. Al instante el semáforo se pone **rojo** y muestra los 5 días gemelos de otros años que también terminaron en helada.
3. **«Mira cómo funciona hoy»:** Presiona **«⚡ Consultar hoy en tiempo real»**. En 1 segundo trae el clima actual desde Open-Meteo y te da la alerta para hoy.

*(Extra si el público es técnico)*: Abre **«Evidencia técnica»** y pulsa **«Medir con este distrito»** para enseñar cómo el VP-Tree reduce de 2,192 comparaciones a ~364 con 100 % de precisión exacta.

---

## 5. Visión a futuro (por qué tiene impacto)

Lo mejor de **Días Gemelos** es que no está limitado a heladas: **es un motor reutilizable**.  
Cambiando las variables que compara, la misma herramienta puede alertar **sequías, granizadas, lluvias extremas o veranillos** para ayudar a comunidades rurales, municipalidades y agricultores a tomar decisiones con anticipación.

---

## 6. Pitch de 30 segundos (para memorizar)

> *"Días Gemelos es una alerta local de heladas gratuita para los 109 distritos de Puno. Toma el clima de hoy en tiempo real con Open-Meteo, busca en segundos los 5 días más parecidos de los últimos años usando un motor de búsqueda por similitud (VP-Tree) y te muestra un semáforo claro basado en lo que ocurrió la noche siguiente en esos días reales. Es rápida, funciona en cualquier celular, te explica el porqué de cada alerta y está validada con métricas meteorológicas."*

# Guion de Video Demostrativo (2 Minutos) — Campañas Gemelas Puno

## [0:00 – 0:25] El problema y la pregunta
*(Plano: portada de la demo en pantalla con el mapa de Puno)*  
«En Puno, cada campaña agrícola empieza con la misma pregunta: con el fenómeno de El Niño alto en 2026, ¿a qué campaña pasada se parece este año en mi zona? Los avisos regionales son muy generales. **Campañas Gemelas Puno** es una herramienta gratuita de apoyo a la toma de decisiones que compara la lluvia acumulada de cada distrito con 45 años de historia real.»

## [0:25 – 0:55] Cómo funciona (datos y motor de búsqueda 3D → 21D)
*(Plano: mover el deslizador de fecha de corte y mostrar el gráfico de barras por década)*  
«Usamos lluvia por décadas de **CHIRPS v3** a 5 km de resolución: más de **2,272 celdas** dentro de los 109 distritos de Puno desde **1981 hasta noviembre de 2026**.  
Cada campaña se convierte en un vector de anomalías cuya dimensión crece de **3D a 21D** según avanza el año. Nuestro índice **VP-Tree** busca en celdas cercanas, conservando máximo un año distinto por campaña, y muestra las 6 décadas siguientes junto a la tasa base normal.»

## [0:55 – 1:25] Lo más importante: Honestidad y Mapa de Utilidad
*(Plano: clic en un distrito con señal útil vs. un distrito con «Sin señal útil», y alternar el botón «Mapa de Utilidad»)*  
«La pieza que diferencia al proyecto es el **Control de Confianza**. Si la similitud de lluvia en un distrito y fecha no supera a la climatología, o está fuera del rango histórico, el sistema no inventa respuestas: dice **«Sin señal útil»**.  
Con nuestro **Mapa de Utilidad**, evaluado campaña por campaña desde 1981, sabemos exactamente dónde sí aporta la lluvia (hasta el 41.9 % de celdas en marzo y 24 de 109 distritos al cierre de noviembre) y dónde no.»

## [1:25 – 1:50] Ingeniería para Estructuras de Datos Avanzadas
*(Plano: abrir la Pestaña Técnica y ejecutar «Medir VP-Tree vs HNSW aquí»)*  
«Para que corra en cualquier celular sin servidor ni base de datos, precalculamos bloques cuantizados en `int8` que se cargan bajo demanda. En nuestras pruebas sobre vectores reales de Puno, el VP-Tree ahorra el 99 % de distancias en 3D, pero al llegar a 18D la maldición de la dimensionalidad lo obliga a revisar el 33 %, momento en que **HNSW** destaca manteniendo alta precisión con solo 2.2 % de comparaciones — escalando hasta 1 millón de vectores andinos reales.»

## [1:50 – 2:00] Cierre
*(Plano: URL de GitHub Pages y aviso de transparencia)*  
«Campañas Gemelas Puno: evidencia histórica local, gratuita, replicable a todos los Andes y honesta con sus límites.»

# Análisis y resultados

Esta página le indica cómo analizar una lista y cómo leer los resultados del análisis.

## Cuándo analiza la aplicación una lista

La aplicación analiza una lista en dos casos:

- Cuando usted pulsa **Cargar y analizar** en la página **Crear una lista nueva**.
- Cuando usted pulsa **Volver a ejecutar con datos actuales** para una lista que tiene.

La aplicación analiza las ubicaciones de la lista una a una. Los resultados de una ubicación se muestran solo cuando el análisis de esa ubicación está completo. Consulte [La regla de los resultados incompletos](#la-regla-de-los-resultados-incompletos).

## Supervisar el análisis de una carga

Después de pulsar **Cargar y analizar**, se muestra la página **Analizando carga…**. Esta página muestra una barra de progreso. Si el trabajo espera al servidor, la página también muestra "En espera en la cola…".

Cuando la aplicación tiene el número de ubicaciones del archivo, la página muestra un recuento. Un ejemplo es "57 / 278 parcelas analizadas". Este recuento le indica que la aplicación analizó 57 de las 278 ubicaciones.

Puede ir a una página diferente mientras el análisis continúa. Después, la página **Listas de ubicaciones** muestra un mensaje, por ejemplo "Carga en curso: 57 / 278 parcelas analizadas." Para volver a la página de progreso, pulse **Reanudar**.

Si la lista tiene factores de emisiones, la página muestra una fila de progreso para cada análisis. La primera fila es **EVALUACIÓN DE RIESGO POSTERIOR A 2020 + ALERTAS RECIENTES DE PERTURBACIÓN**. La segunda fila es **FACTOR DE EMISIONES**. Cada fila tiene un recuento, por ejemplo "57 / 278 parcelas analizadas". Cuando todas las filas están completas, la página muestra "Guardando resultados…".

Si pulsa **Detener y confirmar** durante el paso de emisiones, la lista conserva los resultados de posterior a 2020 y de alertas para cada ubicación que la aplicación analizó. La lista marca los factores de emisiones como no completo para las ubicaciones que el paso no alcanzó.

### Detener el análisis de una carga

La página **Analizando carga…** tiene dos botones que detienen el análisis. Puede pulsarlos solo mientras el análisis continúa.

**ADVERTENCIA:** No pulse **Cancelar** si quiere conservar los resultados. **Cancelar** elimina la carga y todos sus resultados.

- Pulse **Cancelar** para detener el análisis y descartar la carga. Después, la página muestra "Carga cancelada."
- Pulse **Detener y confirmar** para detener el análisis y conservar las ubicaciones que la aplicación analizó. Después, la página muestra "Deteniendo la carga y confirmando las ubicaciones analizadas…".

**PRECAUCIÓN:** No use una lista de **Detener y confirmar** como un resultado completo. La lista no contiene las ubicaciones que la aplicación no analizó.

Después de **Detener y confirmar**, la página **Lista creada** muestra una nota, por ejemplo "la carga de la lista fue incompleta en 57 de 278 ubicaciones". La aplicación marca esta lista como incompleta. Consulte [La regla de los resultados incompletos](#la-regla-de-los-resultados-incompletos).

### Revisar y confirmar la lista

Cuando el análisis de todas las ubicaciones está completo, se muestra la página **Revisar registros analizados**. Después, la página **Listas de ubicaciones** muestra "Una carga está esperando su revisión." y un botón **Revisar**.

La página **Revisar registros analizados** muestra tres números:

- **Ubicaciones**: el número de ubicaciones del archivo.

- **Analizado correctamente**: el número de ubicaciones que la aplicación analizó sin error.

- **Errores**: el número de ubicaciones que tienen un error.

Una tabla debajo de los números muestra cada ubicación. Sus columnas son **Orden de carga**, **Nombre**, **Fase**, **Estado** y **Explicación**. **Fase** le indica si el error ocurrió cuando la aplicación leyó el archivo (**Lectura**) o durante el análisis (**Análisis**). **Estado** es **Correcto** o **Error**. **Explicación** le indica la causa de un error.

Para conservar la lista, haga estos pasos:

1. Lea la tabla y asegúrese de que los resultados son correctos.
2. Pulse **Confirmar lista**.
3. Cuando se muestra la página **Lista creada**, pulse **Ver lista**.

Si no quiere la lista, pulse **Descartar**.

**NOTA:** No espere demasiado tiempo antes de pulsar **Confirmar lista**. La aplicación conserva una carga que usted no confirma solo durante un tiempo limitado. Después de ese tiempo, la aplicación muestra "Carga vencida".

## Ejecutar una lista otra vez

Use **Volver a ejecutar con datos actuales** para analizar una lista otra vez con las versiones de conjuntos de datos que la aplicación usa ahora. Este botón está en la página de resultados de la lista. También está en el menú **Acciones** de la lista en la página **Listas de ubicaciones**.

Si un conjunto de datos cambió después de la última ejecución de una lista, la columna **Último procesamiento** de la página **Listas de ubicaciones** muestra **Hay datos más recientes**.

Para el interruptor que elige los datos de una ejecución, consulte "Actualizar una lista" en [Listas de ubicaciones](02-lists.md). Leer la lista de WRI tiene un pequeño costo, que se muestra antes de pulsar **Volver a ejecutar**.

Para ejecutar una lista otra vez, haga estos pasos:

1. Pulse **Volver a ejecutar con datos actuales**.
2. Lea el cuadro de diálogo. Lee los Ajustes globales. La línea de estado indica qué configuración usa el cuadro de diálogo. Cuando el interruptor está desactivado, muestra uno de estos textos:

   - "Desactivado. Esta ejecución lee los Ajustes globales (ningún ajuste configurado)."
   - "Desactivado. Esta ejecución usa los Ajustes globales: (nombre), cargados el (fecha)."
   - "Desactivado. Esta ejecución usa los Ajustes globales: (nombre), ediciones hasta (asOf), cargados el (fecha)."
   - "Desactivado. Esta ejecución usa los Ajustes globales: (nombre), cargados el (fecha), modificados a mano después."

3. Lea los conjuntos de datos que cambiaron después del último análisis. El cuadro de diálogo muestra "Cambió desde que se ejecutó (nombre de la lista):" y una línea para cada conjunto de datos que cambió. Si ningún conjunto de datos cambió, muestra "Ningún conjunto de datos cambió desde que se ejecutó (nombre de la lista).".

   **ADVERTENCIA:** Lea la estimación del costo antes de continuar. Una ejecución que lee datos de WRI en línea causa un cargo en su cuenta de AWS.

4. Elija los datos para esta ejecución. El interruptor y su línea de estado se describen en "Actualizar una lista" en [Listas de ubicaciones](02-lists.md).
5. Si el cuadro de diálogo muestra "Se lee de WRI en línea, con cargo a su cuenta de AWS:", lea la estimación del costo debajo. Después, seleccione **Entiendo que esta ejecución se cobra a mi cuenta de AWS.**
6. Debajo de la pregunta "¿Cómo se debe aplicar la nueva ejecución?", seleccione **Actualizar esta lista** o **Crear una copia nueva**:

   - **Actualizar esta lista**: la nueva ejecución reemplaza los resultados de esta lista. El nombre, las notas y las fechas de la lista no cambian.

   - **Crear una copia nueva**: la aplicación crea una lista nueva con las mismas ubicaciones. La lista antigua no cambia, por eso usted puede comparar las dos listas.

7. Si seleccionó **Crear una copia nueva** y el cuadro de diálogo pregunta "¿Conservar las etiquetas de visualización", seleccione o borre **Sí**. Para las etiquetas de visualización, consulte [Mapas](04-maps.md).
8. Pulse **Volver a ejecutar**.

Si no quiere ejecutar la lista otra vez, pulse **Cancelar** en el cuadro de diálogo.

### Supervisar una nueva ejecución

Si seleccionó **Actualizar esta lista**, la página de resultados muestra los resultados de la ejecución anterior mientras la nueva ejecución continúa. La página muestra dos líneas, por ejemplo:

- "Mostrando la ejecución anterior, procesada el 10/1/2026."

- "Actualizando esta lista: 57 de 278 ubicaciones analizadas."

Durante este tiempo, el botón **Volver a ejecutar con datos actuales** no está en la página. La página **Listas de ubicaciones** muestra **Actualizando** para esta lista. Si la actualización falla, la página muestra "Esta actualización no terminó:" y la causa. La aplicación conserva los resultados anteriores.

Si seleccionó **Crear una copia nueva**, la aplicación abre la lista nueva. La página muestra una línea, por ejemplo "Ejecutando con datos actuales: 57 / 278 ubicaciones analizadas.". La lista nueva está incompleta hasta que la ejecución está completa. Si la ejecución falla, la página muestra "Esta ejecución no terminó:" y la causa.

**NOTA:** La aplicación no tiene un botón que detenga una nueva ejecución.

## La regla de los resultados incompletos

La aplicación no muestra un número para una ubicación hasta que el análisis de esa ubicación está completo. La aplicación no muestra un total para una lista hasta que el análisis de todas sus ubicaciones está completo. Esta regla evita un resultado que es solo una parte del resultado completo.

La aplicación también impide las exportaciones hasta que el análisis está completo. Consulte [Exportaciones](05-exports.md).

La regla también se aplica a los factores de emisión. Mientras una ubicación de la lista no tiene un análisis de emisiones completo, la pestaña **FACTOR DE EMISIONES** no muestra ningún factor para ninguna ubicación. La pestaña muestra este texto: "Calculando los factores de emisiones. No se muestra ningún factor hasta que todas las ubicaciones hayan terminado." El estado de cada ubicación es **Procesando…**. El botón **⬇ Descargar CSV** de la pestaña no está disponible hasta que todas las ubicaciones están terminadas.

La etiqueta **Falta el rendimiento** no es un estado del análisis. Le indica que la ubicación no tiene rendimiento para el año que seleccionó. Consulte "Las columnas de la pestaña FACTOR DE EMISIONES" más abajo.

### Las etiquetas de estado

Si el análisis de una ubicación no está completo, cada celda de resultado de esa ubicación muestra una etiqueta de estado en lugar de un número. Las mismas etiquetas se muestran en el panel **Detalles de la ubicación**.

| Etiqueta | Significado |
|---|---|
| **Inactivo** | La aplicación no analizó esta ubicación. Por ejemplo, **Detener y confirmar** detuvo el análisis antes de esta ubicación. |
| **Solicitado** | El trabajo de esta ubicación está en la cola. |
| **Procesando…** | La aplicación hace ahora el trabajo de esta ubicación. |
| **Fallido** | El análisis de esta ubicación tuvo un error. La ubicación no tiene resultados. |
| **Desactualizado** | Los resultados de alertas de esta ubicación no están actualizados. Esta etiqueta se muestra solo para el análisis de alertas. |
| **No disponible** | La aplicación no puede leer el estado de esta ubicación. |

### Las marcas de lista incompleta

Si el análisis de una lista no está completo, la aplicación muestra estas marcas:

- En la página de resultados, debajo del nombre de la lista: una nota. Un ejemplo es "Incompleta — 57 de 278 ubicaciones analizadas (20%)". El porcentaje se queda en 99% o menos hasta que la lista está completa.

- Si la aplicación no puede contar las ubicaciones analizadas, la nota es "Incompleta — no se pudo confirmar cuántas ubicaciones fueron analizadas".

- En la página **Listas de ubicaciones**: la marca **Incompleta** junto al nombre de la lista.

- En la fila **Todas las ubicaciones** de la tabla de resultados: un recuento en lugar de los totales, por ejemplo "221 de 278 pendientes".

Cuando el análisis de la lista está completo y algunas ubicaciones tienen un error, los totales de la fila **Todas las ubicaciones** no incluyen esas ubicaciones. La fila muestra entonces un botón de información (ⓘ) junto a cada total. Púlselo para leer una nota, por ejemplo "Totales de 270 de 278 ubicaciones: no se incluyen las ubicaciones con errores (8)." Si todas las ubicaciones tienen un error, la fila muestra "N de M sin datos" en lugar de los totales. Un ejemplo es "278 de 278 sin datos". Estas ubicaciones no cambiarán, porque su análisis se detuvo con un error.

La página de resultados muestra dos líneas más solo después de que el análisis de la lista está completo:

- Los datos que la ejecución leyó de WRI en línea. La línea da la cantidad en MB, el número de solicitudes y el costo a precios de lista de AWS.

- El tiempo de procesamiento, por ejemplo "Tiempo de procesamiento 19 min 47 s (14:21-14:41)". Las horas están en la zona horaria de su navegador.

## La página de resultados

La parte superior de la página de resultados muestra esta información sobre la lista:

- El nombre de la lista y el botón **Volver a ejecutar con datos actuales**.

- El número de ubicaciones, por ejemplo "278 ubicaciones".

- El producto básico, después de "Producto básico:", si la lista tiene uno.

- La fecha de la última ejecución, después de "Análisis actualizado:".

- Una línea que empieza con "Datos:". Esta línea muestra el perfil de conjuntos de datos y el intervalo de fechas de los conjuntos de datos que usó la ejecución. Ponga el puntero sobre la línea para ver una línea para cada conjunto de datos. Si la ejecución no registró las fechas de los conjuntos de datos, la línea muestra "Vigencia de los datos: no registrada". La línea es una de estas:

| Línea de datos | Cuándo |
|---|---|
| "Datos: Último (manifiesto), lista de WRI leída el (fecha)" | Sus Ajustes globales eran Último (manifiesto) y la ejecución leyó la lista de WRI. |
| "Datos: Último (manifiesto) solo para esta ejecución, lista de WRI leída el (fecha). Configuración global: (nombre)" | El interruptor estaba activado. |
| "Datos: lista de WRI guardada el (fecha). No se pudo leer la lista de WRI al iniciar la ejecución, así que esta ejecución no es Último (manifiesto)." | La ejecución usó la lista guardada. |
| "Datos: Configuración Último (manifiesto), de una lista guardada de WRI (no leída al iniciar la ejecución)" | Una ejecución hecha antes de este cambio. |
| "Datos: (nombre de la configuración)" | Cualquier otro Ajuste global. |

La burbuja de información del control de fechas de alertas nombra la edición de alertas y su fecha, por ejemplo "Edición de alertas del (fecha)".

Para los perfiles de conjuntos de datos y las versiones de conjuntos de datos, consulte [Configuración](06-settings.md).

### Las pestañas

La página de resultados tiene una pestaña para cada análisis de la lista:

- **EVALUACIÓN DE RIESGO POSTERIOR A 2020**: la pérdida de bosque después de 2020 y los factores de pérdida de cobertura arbórea.
- **ALERTAS RECIENTES DE PERTURBACIÓN**: las alertas de perturbación recientes.
- **FACTOR DE EMISIONES**: los factores de emisión para un año de presentación de informes.

Una pestaña se muestra solo si la lista tiene ese análisis.

### La barra de herramientas

Cada pestaña tiene una barra de herramientas encima de la tabla. La barra de herramientas tiene estos controles:

- **HECTÁREAS** y **% DE UBICACIÓN**: estos botones definen la unidad de las columnas de pérdida y de alertas. **HECTÁREAS** muestra la superficie en hectáreas (ha), con dos decimales. **% DE UBICACIÓN** muestra cada valor como un porcentaje entero de **Tamaño (ha)**.

- **Filtrar años de pérdida:** (solo en la pestaña **EVALUACIÓN DE RIESGO POSTERIOR A 2020**): este control define los años que incluyen las columnas **SBTN** y **JRC**. **Todos** selecciona o borra todos los años. La tabla cambia inmediatamente. No tiene que ejecutar la lista otra vez. Si borra todos los años, las columnas de pérdida muestran "—".

- El intervalo de fechas de las alertas (solo en la pestaña **ALERTAS RECIENTES DE PERTURBACIÓN**): este control define las fechas que incluyen las columnas de alertas. Tiene los valores preestablecidos **Posterior a TCL** y **Año hasta la fecha**. La tabla cambia sin una nueva ejecución. Para más información sobre el intervalo de fechas, consulte [Mapas](04-maps.md).

- **Año del informe** (solo en la pestaña **FACTOR DE EMISIONES**): este control define el año de los factores de emisión. La pestaña no tiene un botón **HECTÁREAS** ni un botón **% DE UBICACIÓN**.

- **⬇ Descargar CSV**: consulte [Exportaciones](05-exports.md).

- Un botón que abre un mapa de todas las ubicaciones: consulte [Mapas](04-maps.md).

Algunos encabezados de columna tienen un botón de información. Púlselo para leer lo que muestra la columna.

### Usar la tabla

- La primera fila es **Todas las ubicaciones**. Cuando el análisis de la lista está completo, esta fila muestra el total de cada columna.

- La tabla muestra 50 filas en cada página. Pulse **Anterior** o **Siguiente** para ir a una página diferente. El texto entre los botones muestra el número de página, por ejemplo "Página 1 de 6".

- Para ordenar la tabla, pulse el encabezado de una columna. Púlselo otra vez para cambiar el sentido del orden. Púlselo una tercera vez para quitar el orden.

- Al principio, la aplicación ordena la tabla por la columna **Visualización**.

- Un valor de pérdida o de alertas mayor que cero tiene un color de resaltado.

- Para abrir el panel **Detalles de la ubicación**, pulse **DETALLES** en la fila de una ubicación.

- Para abrir el mapa de una ubicación, pulse **MAPA** en la fila de una ubicación. Consulte [Mapas](04-maps.md).

## Las columnas de la pestaña EVALUACIÓN DE RIESGO POSTERIOR A 2020

La pérdida "posterior a 2020" es la pérdida de cobertura arbórea desde el 1 de enero de 2021. De forma predeterminada, los años de pérdida son de 2021 a 2025.

| Columna | Qué muestra | Unidad | Conjuntos de datos |
|---|---|---|---|
| **Orden** | La secuencia en la que la aplicación cargó las ubicaciones, desde 1. Este número no es el ID de la ubicación (Location ID). | Número | Ninguno |
| **Nombre de ubicación** | El nombre de la ubicación. | Texto | Ninguno |
| **Tamaño (ha)** | La superficie medida de la ubicación. La aplicación suma la superficie del terreno de cada píxel de 10 m de la ubicación. | ha | Área de píxel |
| **SBTN** | La superficie de pérdida de cobertura arbórea en los años de pérdida seleccionados, en terreno que el mapa de tierras naturales de SBTN muestra como bosque al final de 2020. | ha o % | Año de pérdida de cobertura arbórea, Bosques naturales SBTN |
| **JRC** | La superficie de pérdida de cobertura arbórea en los años de pérdida seleccionados, en terreno que el mapa de cobertura forestal mundial 2020 del JRC muestra como bosque al final de 2020. | ha o % | Año de pérdida de cobertura arbórea, Cobertura forestal mundial JRC 2020 |
| **Factor dominante** | La clase de factor con la mayor superficie de pérdida de cobertura arbórea en 2001–2025. | Texto y % | Factores de pérdida de cobertura arbórea |
| Las siete clases de factores | La superficie de pérdida de cobertura arbórea de cada clase de factor en 2001–2025. Pulse ⊞ en el encabezado **Factor dominante** para mostrar estas columnas. Pulse ⊟ para ocultarlas. | ha | Factores de pérdida de cobertura arbórea |
| **Visualización** | El estado de los datos de mapa de la ubicación, y un botón para ellos. Consulte [Mapas](04-maps.md). | Texto | Ninguno |

La Cobertura forestal mundial JRC 2020 no distingue entre bosque natural y bosque plantado.

**PRECAUCIÓN:** No sume los valores **SBTN** y **JRC**. Los dos mapas de bosque son mapas independientes. Compárelos, pero no los combine.

**PRECAUCIÓN:** No use los valores de los factores como pérdida posterior a 2020. Los valores de los factores son de 2001–2025. Vienen de un mapa con una resolución de aproximadamente 1 km. La aplicación no los compara con un mapa de bosque. Para una ubicación pequeña, úselos solo como una indicación.

### Los valores de Factor dominante

La celda **Factor dominante** muestra uno de estos valores:

- Una clase de factor y su porcentaje de la pérdida, por ejemplo "Agricultura permanente · 64%".

- "Mixto · principal: (clase) (porcentaje)%": ninguna clase es más del 50% de la pérdida. La celda muestra la clase mayor.

- "Mixto (empate)": dos o más clases tienen la misma superficie mayor.

- "Ninguno detectado": la superficie de pérdida con un factor es menor que la superficie mínima. De forma predeterminada, la superficie mínima es 0.01 ha.

Las siete clases de factores son **Agricultura permanente**, **Productos básicos duros**, **Agricultura migratoria o itinerante**, **Manejo forestal**, **Incendios forestales**, **Asentamientos e infraestructura** y **Otras perturbaciones naturales**. Pulse el botón de información de una clase para leer su definición.

## Las columnas de la pestaña ALERTAS RECIENTES DE PERTURBACIÓN

Esta pestaña tiene las columnas **Orden**, **Nombre de ubicación**, **Tamaño (ha)** y **Visualización**, como la otra pestaña. También tiene tres columnas de alertas debajo del encabezado **Alertas de perturbación (confianza alta + máxima)**.

| Columna | Qué muestra | Unidad | Conjuntos de datos |
|---|---|---|---|
| **Alertas en bosque natural (SBTN)** | La superficie de alertas en el intervalo de fechas, en terreno que el mapa de tierras naturales de SBTN muestra como bosque. | ha o % | Alertas de perturbación, Bosques naturales SBTN |
| **Alertas en bosque JRC** | La superficie de alertas en el intervalo de fechas, en terreno que el mapa de cobertura forestal mundial 2020 del JRC muestra como bosque. | ha o % | Alertas de perturbación, Cobertura forestal mundial JRC 2020 |
| **Todas las alertas** | La superficie de todas las alertas en el intervalo de fechas, en la ubicación completa. | ha o % | Alertas de perturbación |

Las columnas de alertas incluyen solo las alertas de confianza alta y de confianza máxima. De forma predeterminada, el intervalo de fechas empieza el día después del último año disponible de pérdida de cobertura arbórea. Abra el control de fechas de alertas: una línea en él le indica el intervalo, por ejemplo "Las alertas se cuentan desde 2026-01-01 hasta 2026-10-01, la última fecha de los datos de alertas. Ambas fechas están incluidas.". Si esa fecha no se pudo confirmar, la línea lo indica. Si la lista no registra de dónde proviene su fecha de fin, no aparece ninguna línea. Cuando usted elige sus propias fechas, ambas fechas están incluidas.

## Las columnas de la pestaña FACTOR DE EMISIONES

Esta pestaña muestra los factores de emisión descontados en 20 años de cada ubicación, para un año de presentación de informes. La pestaña se muestra solo si seleccionó **Factores de emisiones (cambio directo de uso del suelo)** cuando creó la lista, o si añadió los factores de emisión después. Consulte [Listas de ubicaciones](02-lists.md).

La pestaña tiene una tabla con una fila para cada ubicación. Encima de la tabla, la pestaña muestra el control **Año del informe** y la línea que le indica el método. Un ejemplo es: "Factores de emisión descontados en 20 años para 2025, usando emisiones de 2006 a 2025, en MgCO2e por Mg de producción." El control muestra los años que tienen un rendimiento. El año más reciente muestra, por ejemplo, "2025 (último)".

| Columna | Qué muestra | Unidad |
|---|---|---|
| **Orden** | La secuencia en la que la aplicación cargó las ubicaciones, desde 1. | Número |
| **Nombre de ubicación** | El nombre de la ubicación. | Texto |
| **Producto básico** | El producto básico de la ubicación. | Texto |
| **Estado** | El estado del factor de emisión de la ubicación. Consulte la lista más abajo. | Texto |
| **Total (suma de gases)** | La suma de los factores de los tres gases. La aplicación suma los tres valores redondeados. Pulse ⊞ en el encabezado para mostrar las columnas de los gases. Pulse ⊟ para ocultarlas. | t CO2e / t |
| **CO2**, **CH4**, **N2O** | El factor de cada gas. CH4 y N2O están en equivalentes de CO2. | t CO2e / t |
| **Área (ha)** | La superficie de la ubicación. | ha |
| **Rendimiento (kg/ha)** | El rendimiento de la ubicación para el año seleccionado. | kg/ha |
| **Producción (t)** | La superficie multiplicada por el rendimiento. | t |
| **Visualización** | El estado de los datos de mapa de la ubicación, y un botón para ellos. Consulte [Mapas](04-maps.md). | Texto |

La columna **Estado** muestra uno de estos valores:

- **OK**: la ubicación tiene un factor para el año seleccionado.

- **Falta el rendimiento**, con el botón **Añadir rendimiento**: la ubicación no tiene rendimiento para el año seleccionado. Las celdas de factores están vacías. Consulte "Añadir un rendimiento" en [Listas de ubicaciones](02-lists.md).

- **Error**, con una nota: el análisis de la ubicación tuvo un error. La ubicación no tiene factor. Consulte [Problemas y acciones correctivas](07-troubleshooting.md).

- **Procesando…**: el análisis no está terminado. Consulte "La regla de los resultados incompletos" arriba.

Algunas celdas tienen una nota:

- "Sin pérdida de cobertura arbórea contada en 2006-2025": el total es 0, porque la aplicación no contó ninguna pérdida de cobertura arbórea en los 20 años. Los años son los del año de presentación de informes.

- La marca ⚠ delante de un total: "Fuera de la cobertura de pérdida de cobertura arbórea; resultado no fiable". No confíe en el factor. Una ubicación fuera de los datos de pérdida de cobertura arbórea para emisiones muestra **Error** con "2003 - Sin datos de pérdida de cobertura arbórea" y ningún factor; consulte [Problemas y acciones correctivas](07-troubleshooting.md). La marca se muestra solo en resultados de una versión anterior de la aplicación; desaparece cuando se pulsa **Volver a ejecutar con datos actuales**.

**NOTA:** La pestaña no muestra un total para la lista. Cada factor es de una ubicación. La aplicación no suma los factores ni encuentra un promedio, porque las ubicaciones superpuestas se cuentan dos veces. La pestaña muestra este texto debajo de la tabla.

**PRECAUCIÓN:** No use un factor de un año de presentación de informes diferente como el factor de este año. Cada año tiene su propio rendimiento y sus propios 20 años de pérdida.

La tabla tiene los mismos controles de búsqueda, filtro, orden y página que las otras pestañas. Para abrir el panel **Detalles de la ubicación**, pulse **DETALLES**. Para abrir el mapa de la ubicación, pulse **MAPA**. Consulte [Mapas](04-maps.md).

### Cómo calcula la aplicación los factores

Pulse el enlace **Cómo se calculan estos factores** debajo de la tabla para leer el método en un panel. Estas son las reglas:

- La aplicación cuenta solo la pérdida de cobertura arbórea que es adecuada para emisiones. La trata toda como deforestación. Los factores son para cultivos, una ubicación a la vez. No son para productos animales, pulpa y papel, o regiones de abastecimiento.

- Las emisiones son emisiones brutas. La aplicación no resta el regrecimiento.

- La aplicación pondera la pérdida de los 20 años que terminan en el año de presentación de informes. Una pérdida en el año de presentación de informes tiene un peso de 0.0975. Cada año anterior tiene un peso que es 0.005 menor. Una pérdida 19 años antes tiene un peso de 0.0025. Los pesos suman 1.

- La producción es la superficie multiplicada por el rendimiento. Usted da el rendimiento en kg/ha para cada ubicación.

- CH4 y N2O están en equivalentes de CO2 (valores de 100 años). Por eso la aplicación puede sumar los tres gases.

- La aplicación redondea cada factor a cuatro decimales. La unidad es MgCO2e por Mg de producción (t CO2e / t).

## La marca de conciliación de superficie

Para algunas ubicaciones, la aplicación conoce la superficie que usted solicitó. Un ejemplo es una ubicación puntual con un radio, o un anillo alrededor de un punto. La aplicación compara el **Tamaño (ha)** medido con la superficie solicitada.

Si la diferencia es mayor que un límite, la aplicación muestra una marca junto a la superficie medida. Un ejemplo de la marca es "ⓘ No conciliado con el tamaño solicitado (−12.5%)". El porcentaje es la diferencia entre la superficie medida y la superficie solicitada. De forma predeterminada, el límite es 10%.

La marca se muestra en la columna **Tamaño (ha)** de las dos pestañas y junto a "Área total:" en el panel **Detalles de la ubicación**. La aplicación no cambia el valor medido. La marca solo le indica que el valor es diferente del tamaño solicitado.

**PRECAUCIÓN:** Si una ubicación tiene esta marca, examine la ubicación antes de usar sus resultados. La superficie medida es la superficie que la aplicación analizó. Todos los valores de porcentaje usan esta superficie medida.

Una ubicación con un límite poligonal no tiene superficie solicitada. Por eso, nunca tiene esta marca.

## El panel Detalles de la ubicación

Para abrir el panel **Detalles de la ubicación**, pulse **DETALLES** en la fila de una ubicación. Para cerrarlo, pulse **×**.

### El encabezado del panel

El encabezado tiene **⬇ Descargar CSV** y **Descargar PDF**. Si la lista tiene factores de emisión, **Descargar PDF** puede abrir un menú de informes. Consulte [Exportaciones](05-exports.md).

Si el análisis de la ubicación no está completo, no puede pulsar estos botones. Después, el encabezado muestra una etiqueta de estado junto a los botones, por ejemplo **Procesando…**.

### Las secciones del panel

El panel tiene estas secciones, de arriba abajo:

1. **El mapa.** Muestra el límite de la ubicación. Se muestra cuando el análisis posterior a 2020 de la ubicación está completo. Si abre el panel desde la pestaña **FACTOR DE EMISIONES**, el mapa muestra la capa **Ventana de píxeles de retrospectiva de EF**. Entonces el mapa también se muestra cuando solo el análisis de emisiones de la ubicación está completo. Consulte [Mapas](04-maps.md).
2. **La ubicación.** El encabezado es el nombre de la ubicación. Debajo, "Área total:" muestra **Tamaño (ha)** y, si es necesario, la marca de conciliación de superficie. Aquí puede cambiar **Nombre** y **Notas**. Pulse **Guardar** para conservar el cambio. El nombre no debe estar vacío.
3. **Pérdida de bosque posterior a 2020.** Un gráfico de barras muestra la pérdida de cada año, con una barra para **SBTN** y una barra para **JRC**. Una tabla debajo del gráfico tiene las filas **Pérdida SBTN en ha** y **Pérdida JRC en ha**. La columna **Todos los años** muestra el total. Cada año tiene su propia columna. Cada valor muestra la superficie en ha y su porcentaje del área total. Si no hay pérdida, la sección muestra "No se registró pérdida posterior a 2020.".
4. **Alertas recientes de perturbación.** Esta sección se muestra solo si la lista tiene el análisis de alertas. La línea "Ventana de alertas:" muestra la fecha de inicio y la fecha de fin. Tres barras muestran **Alertas en bosque natural (SBTN)**, **Alertas en bosque JRC** y **Todas las alertas**, en ha y como porcentaje del área total. Si no hay alertas, la sección muestra "Ninguno detectado".
5. **Factores de pérdida de cobertura arbórea 2001–2025.** Pulse ⊞ para mostrar un gráfico circular de las clases de factores. La leyenda divide las clases en dos grupos: "Factores de perturbaciones temporales" y "Factores de deforestación". Cada clase muestra su superficie en ha y su porcentaje del área total. Debajo del gráfico, "Factor dominante:" muestra el factor dominante. Si no hay datos de factores, la sección muestra "No hay atribución de factores disponible.".

6. **Factores de emisiones (cambio directo de uso del suelo).** Esta sección se muestra solo si la lista tiene factores de emisión. Viene después de la sección de factores. La línea de unidad muestra "t CO2e / t". Una tabla tiene una fila para cada año de presentación de informes. Las columnas son **Año del informe**, **Total (suma de gases)**, **CO2**, **CH4** y **N2O**. El año más reciente muestra, por ejemplo, "2025 (último)". Un año sin rendimiento muestra "Falta el rendimiento" en lugar de números. Una ubicación fuera de los datos de pérdida de cobertura arbórea para emisiones muestra **Error** con "2003 - Sin datos de pérdida de cobertura arbórea" y ningún factor. Debajo de la tabla, una línea le indica cada año que tiene la nota "Fuera de la cobertura de pérdida de cobertura arbórea; resultado no fiable"; esta nota se muestra solo en resultados de una versión anterior de la aplicación y desaparece cuando se pulsa **Volver a ejecutar con datos actuales**. Mientras el análisis de emisiones no está terminado, la sección muestra **Procesando…**.

### Cuándo muestran resultados las secciones

Cada sección que tiene resultados los muestra solo cuando su análisis está completo. Hasta entonces, la sección muestra en su lugar una etiqueta de estado, por ejemplo **Procesando…** o **Fallido**.

- El análisis posterior a 2020 controla el mapa, la sección **Pérdida de bosque posterior a 2020** y la sección **Factores de pérdida de cobertura arbórea 2001–2025**. En el panel abierto desde la pestaña **FACTOR DE EMISIONES**, el análisis de emisiones también puede mostrar el mapa.
- El análisis de alertas controla la sección **Alertas recientes de perturbación**.
- El análisis de emisiones controla la sección **Factores de emisiones (cambio directo de uso del suelo)**.

Por eso, una sección puede mostrar resultados mientras una sección diferente muestra una etiqueta de estado.

## Fuentes de datos y licencias

La parte inferior de cada página tiene el texto **Fuentes de datos y licencias**. Púlselo para abrir el panel. Púlselo otra vez para cerrar el panel.

El panel le indica estos hechos:

- LUC Analytics es un proyecto de código abierto independiente. No es un producto de World Resources Institute (WRI).

- WRI es la fuente de los conjuntos de datos. El panel tiene un enlace a la página de WRI Data Explorer para los conjuntos de datos.

- Cualquier persona que acepta el pago por solicitante puede leer el bucket de WRI. Cada solicitud y cada byte que la aplicación transfiere causan un cargo en su cuenta de AWS.

- Cada exportación CSV y cada informe PDF contienen la cita del panel. La cita incluye la fecha en que la aplicación leyó los datos.

Debajo del encabezado **Cómo citar los datos**, el panel muestra las líneas de la cita. La primera línea es la cita de Global Nature Watch. Después, cada conjunto de datos tiene una o más líneas con su nombre, su licencia y su cita. El último enlace es "Condiciones especiales de uso del WRI para GNW Self-Hosted Monitoring".

Las licencias de los conjuntos de datos son:

| Conjunto de datos | Licencia |
|---|---|
| Pérdida de cobertura arbórea | CC BY 4.0 |
| Causas dominantes de la pérdida de bosque | CC BY 4.0 |
| Bosques naturales SBTN | CC BY 4.0 |
| Cobertura forestal mundial JRC 2020 | Gratuito, sin restricciones de uso (Reglamento Copernicus de la Comisión Europea) |
| Alertas integradas de perturbación mundiales | CC BY 4.0 |

**NOTA:** Si comparte resultados de la aplicación, debe dar la cita de los datos como la muestra el panel. No debe decir a otras personas que WRI le aprueba a usted o aprueba su uso de los datos.

Si la aplicación no puede obtener las líneas de la cita, el panel muestra "No se pudieron cargar las fuentes de datos. Consulte DATA-ATTRIBUTION.md en el repositorio del proyecto.".

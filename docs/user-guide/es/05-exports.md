<!-- SPDX-License-Identifier: Apache-2.0 -->

# Exportaciones

Esta página le indica cómo sacar datos e informes de LUC Analytics (LUCA), y cuándo no está disponible cada exportación.

En esta página, un control o una etiqueta de la aplicación está en **negrita**. Un mensaje de la aplicación está entre "comillas dobles".

## Resumen de las exportaciones

| Exportación | Dónde está el control | Formato | Nombre del archivo |
| --- | --- | --- | --- |
| Resultados de la lista, posterior a 2020 | El menú **⋯** de la lista en la página de listas, elemento **Exportar** | CSV | `<list name> - post2020.csv` |
| Resultados de la lista, posterior a 2020 | La pestaña **EVALUACIÓN DE RIESGO POSTERIOR A 2020** de una lista, botón **⬇ Descargar CSV** | CSV | `<list name> - post2020.csv` |
| Resultados de la lista, alertas | La pestaña **ALERTAS RECIENTES DE PERTURBACIÓN** de una lista, botón **⬇ Descargar CSV** | CSV | `<list name> - alerts.csv` |
| Resultados de la lista, factores de emisión | El menú **⋯** de la lista en la página de listas, elemento **Descargar factores de emisiones (CSV)** | CSV | `<list name> - ef.csv` |
| Resultados de la lista, factores de emisión | La pestaña **FACTOR DE EMISIONES** de una lista, botón **⬇ Descargar CSV** | CSV | `<list name> - ef-<year>.csv` |
| Una ubicación | El panel **Detalles de la ubicación**, botón **⬇ Descargar CSV** | CSV | `<list name> - location <id> detail.csv` |
| Informe de una ubicación | El panel **Detalles de la ubicación**, botón **Descargar PDF** | PDF | `location-<id>-report.pdf`, `location-<id>-post2020-alerts-report.pdf` o `location-<id>-ef-report.pdf` |
| Datos usados | Viene con cada exportación CSV, como un segundo archivo | CSV | `<CSV name>.data-used.csv` |
| Configuración de mapa | Un mapa, panel **Configuración**, botón **Descargar una copia** | `.mpky` (JSON) | El nombre de la configuración, por ejemplo `mapkey_0001.mpky` |

Si el nombre de la lista no da un nombre de archivo que se pueda usar, la aplicación usa el ID de la lista, por ejemplo `list-<list id>-post2020.csv` o `location-<id>-detail.csv`. La aplicación reemplaza los caracteres que Windows, macOS o Linux no permiten en un nombre de archivo.

## Cuándo está disponible una exportación

El navegador y el servidor hacen cada uno una comprobación antes de una exportación. Las dos comprobaciones usan la misma regla:

- Una exportación de una lista completa está disponible solo cuando el análisis de la lista está completo.

- Una exportación de una ubicación está disponible solo cuando el análisis de esa ubicación está terminado.

| Exportación | Condición necesaria |
| --- | --- |
| CSV de la lista y su archivo de datos usados (**Exportar** y los dos botones **⬇ Descargar CSV**) | El estado de la lista es completo. Antes, la información sobre herramientas (tooltip) muestra "La exportación CSV estará disponible cuando finalice el análisis de esta lista." |
| CSV de la ubicación y su archivo de datos usados | Cada análisis de la lista está terminado para esa ubicación. |
| CSV de factores de emisión y su archivo de datos usados (elemento de menú **Descargar factores de emisiones (CSV)** y el botón de la pestaña **FACTOR DE EMISIONES**) | El estado de la lista es completo, y ninguna ubicación de la lista sigue procesando sus factores de emisión. Antes, el botón no está disponible y la información sobre herramientas (tooltip) muestra el mismo texto. |
| PDF de la ubicación | El análisis posterior a 2020 de esa ubicación está terminado. El mapa también debe estar listo para la captura. Si la lista tiene factores de emisión, el análisis de emisiones de esa ubicación también debe estar terminado para un informe que contiene factores de emisión. Antes, los elementos de menú **Un informe - todos los análisis** e **Informe de FE** no están disponibles. En el panel abierto desde la pestaña **FACTOR DE EMISIONES**, también puede obtener el informe de FE cuando solo el análisis de emisiones está terminado. |

Estos son los resultados de las comprobaciones:

- No puede exportar el CSV de una lista que no está completa. Una lista con la etiqueta **Incompleta** (por ejemplo, después de **Detener y confirmar**) se queda en esta condición. Para una lista así, exporte cada ubicación terminada.

- Puede descargar el CSV o el PDF de una ubicación terminada. Las otras ubicaciones de la lista no tienen que estar terminadas.

- El PDF de una ubicación de una lista que no está completa tiene una nota, por ejemplo "Informe generado a partir de una lista parcialmente analizada: 40/50 ubicaciones analizadas (80%)". Si la aplicación no puede contar las ubicaciones, la nota es "Informe generado a partir de una lista parcialmente analizada: no se pudo confirmar el número de ubicaciones analizadas".

- La aplicación no escribe un cero en lugar de un valor que no calculó. No hay ninguna forma de anular estas comprobaciones.

Si el servidor rechaza una exportación, la aplicación muestra uno de estos mensajes:

- "Exportación no disponible — aún no se ha analizado ninguna ubicación de esta lista, por lo que no hay nada para exportar."

- "La exportación CSV estará disponible cuando finalice el análisis de esta lista."

- "Exportación no disponible — el análisis de esta ubicación aún no ha finalizado. La exportación estará disponible cuando todos sus análisis estén completos."

- "Exportación PDF no disponible: aún no se ha analizado ninguna ubicación de esta lista."

Para más información sobre los estados del análisis, consulte [03-analysis-and-results.md](03-analysis-and-results.md).

## Exportar los resultados de una lista como CSV

Puede iniciar la exportación posterior a 2020 desde la página de listas o desde la lista. Los dos controles dan el mismo archivo.

Desde la página de listas:

1. Vaya a la página de listas (**Listas**).
2. En la fila de la lista, pulse **⋯**.
3. Seleccione **Exportar**.

Desde la lista:

1. Abra la lista.
2. Seleccione la pestaña **EVALUACIÓN DE RIESGO POSTERIOR A 2020** o la pestaña **ALERTAS RECIENTES DE PERTURBACIÓN**.
3. Si usa la pestaña de alertas, defina las fechas de las alertas en el chip de fechas **Alertas**. El CSV usa las mismas fechas.
4. Pulse **⬇ Descargar CSV**.

El navegador descarga dos archivos: el CSV y su archivo de datos usados. Para el archivo de datos usados, consulte "El archivo de datos usados" más abajo.

### Contenido del CSV posterior a 2020

El CSV tiene una fila para cada ubicación. Las columnas son:

- La identidad de la ubicación: `location_id`, `location_name`, `load_order`, `status`, `centroid_lat`, `centroid_lon`.

- La fecha del análisis y la versión del conjunto de datos: `post2020_analysis_date`, `post2020_dataset_version`.

- Las superficies en hectáreas: `total_area_ha`, `sbtn_area_ha`, `jrc_area_ha`, y los indicadores `sbtn_flag` y `jrc_flag`.

- La pérdida después de 2020 para cada mapa base de bosque: `sbtn_loss_ha_post2020`, `jrc_loss_ha_post2020`. También hay una columna para cada año de pérdida, por ejemplo `sbtn_loss_ha_2021`.

- Los factores de pérdida de cobertura arbórea: una columna `driver_<name>_ha` para cada factor. Después, `dominant_driver`, `dominant_share`, `dominant_is_mixed` y `dominant_is_none`.

- Los errores: `error_code`, `error_number` y `explanation`. El número de `error_number` es el número estándar del error, y la explicación empieza con ese número, en el idioma de la exportación. Para el significado de cada número y la acción que lo corrige, consulte [07-troubleshooting.md](07-troubleshooting.md#códigos-de-error), sección "Códigos de error".

- El estado: `finished_state`, `list_status`, `list_locations_computed`, `list_locations_total`.

La columna de tierras indígenas (`indig_area`) que el script de WRI añade para los usuarios con acceso a
los datos privados de WRI no se proporciona.

### Contenido del CSV de factores de emisión

El CSV de factores de emisión tiene una fila para cada ubicación, para un año de presentación de informes. El elemento de menú proporciona el año más reciente. El botón de la pestaña **FACTOR DE EMISIONES** proporciona el año que seleccionó en **Año del informe**. El archivo tiene las mismas columnas de identidad, error y estado que el CSV posterior a 2020. También tiene estas columnas:

- La fecha de análisis y la versión del conjunto de datos: `ef_analysis_date`, `ef_dataset_version`.

- La superficie en hectáreas: `total_area_ha`.

- El año y el cultivo: `reporting_year`, `commodity`, `commodity_code`.

- El rendimiento y la producción: `yield_kg_ha`, `production_Mg`.

- Los factores: `ef_total_MgCO2e_per_Mg_production`, `ef_co2_MgCO2e_per_Mg_production`, `ef_ch4_MgCO2e_per_Mg_production` y `ef_n2o_MgCO2e_per_Mg_production`.

Una ubicación sin rendimiento tiene celdas vacías para la producción y los factores. Su columna `explanation` dice, por ejemplo: "Sin rendimiento para 2025: añada uno para calcular el factor de emisión." El archivo no tiene una fila para el total de la lista. Cada factor es de una ubicación.

### Contenido del CSV de alertas

El CSV de alertas tiene una fila para cada ubicación. Tiene las mismas columnas de identidad, superficie, error y estado que el CSV posterior a 2020. También tiene estas columnas: `alerts_analysis_date`, `alerts_dataset_version`, `alert_area_ha`, `alert_sbtn_area_ha`, `alert_jrc_area_ha`, `window_start` y `window_end`. Las dos columnas de ventana muestran las fechas de las alertas que cuenta el archivo.

## Exportar una ubicación como CSV

1. Abra la lista.
2. En la fila de la ubicación, pulse **DETALLES**. Se abre el panel **Detalles de la ubicación**.
3. Pulse **⬇ Descargar CSV**.

El CSV tiene una fila. Contiene las columnas de identidad, superficie, pérdida y factores del CSV posterior a 2020, y las columnas de alertas del CSV de alertas. También contiene la columna `annotation`, que es su nota sobre la ubicación. Si la lista tiene factores de emisión, el CSV también tiene la columna `ef_total_area_ha`. Para cada año de presentación de informes tiene las columnas `yield_kg_ha_<year>`, `production_Mg_<year>`, `ef_total_MgCO2e_per_Mg_production_<year>` y las tres columnas de los gases de ese año. El navegador también descarga el archivo de datos usados de esa ubicación.

## Descargar un informe PDF de una ubicación

1. Abra la lista.
2. En la fila de la ubicación, pulse **DETALLES**.
3. Espere hasta que el mapa del panel **Detalles de la ubicación** está dibujado por completo.
4. Pulse **Descargar PDF**.
5. Si la lista tiene factores de emisión, se abre un menú. Pulse uno de estos elementos:
   - **Un informe - todos los análisis**: un PDF con todos los análisis de la ubicación (`location-<id>-report.pdf`).
   - **Informe de Post-2020 y Alertas**: solo las partes posterior a 2020 y de alertas (`location-<id>-post2020-alerts-report.pdf`).
   - **Informe de FE**: solo los factores de emisión (`location-<id>-ef-report.pdf`).

Si el análisis de emisiones de la ubicación no está terminado, **Un informe - todos los análisis** e **Informe de FE** no están disponibles. Si abre el panel desde la pestaña **FACTOR DE EMISIONES** y solo el análisis de emisiones está terminado, **Descargar PDF** crea el informe de FE.

Mientras la aplicación crea el PDF, el mapa muestra "Preparando el informe...". Antes de crear el PDF, la aplicación espera las teselas del mapa base y las capas de análisis. Si no están listas, la aplicación no crea el archivo. Muestra un mensaje que le indica la causa. Por ejemplo: "Exportación PDF no disponible: aún se espera: la carga de las teselas del mapa base (6 de 9 cargadas). Espere e inténtelo de nuevo." Si el análisis de emisiones no está terminado, el mensaje es "Factores de emisión aún se está procesando para esta ubicación."

El PDF está en horizontal. El informe de todos los análisis contiene estos elementos:

1. Un título: el nombre y el ID de la ubicación.
2. Una nota, solo si la lista no está completa. La nota da el número de ubicaciones terminadas. Consulte "Cuándo está disponible una exportación" más arriba.
3. Dos imágenes de mapa: "Límite sobre mapa base" y "Límite + capas de análisis activas sobre mapa base".
4. "Configuración de capas usada para estas imágenes". Esta parte da el color y la opacidad de cada capa, los años de pérdida, las fechas de las alertas y la resolución del mapa.
5. Los detalles de la ubicación: el nombre, la superficie y sus notas.
6. La tabla de pérdida de bosque de cada año, para el mapa base SBTN y el mapa base JRC.
7. Las alertas, si la lista tiene el análisis de alertas.
8. Los factores de pérdida de cobertura arbórea, como un gráfico circular con una leyenda. Si no hay datos de factores, el PDF lo indica.
9. Los factores de emisión, solo si la lista tiene factores de emisión. Antes de esta página, una página muestra dos imágenes de mapa del grupo de mapas **FE**, con la capa **Ventana de píxeles de retrospectiva de EF** y su leyenda. El encabezado es "Factores de emisiones (cambio directo de uso del suelo)". La línea de unidad muestra "t CO2e / t". Una tabla muestra una fila para cada año de presentación de informes, con las columnas **Año del informe**, **Total (suma de gases)**, CO2, CH4 y N2O. Una línea proporciona el nombre, el producto básico, la superficie, el rendimiento y la producción del año más reciente. Una nota le indica el método. Un año sin rendimiento muestra "Falta el rendimiento" en lugar de números.
10. "Datos usados": los conjuntos de datos y sus versiones. Si el informe tiene factores de emisión, una segunda parte "Datos usados" proporciona los conjuntos de datos del análisis de emisiones.
11. "Cómo citar los datos": el texto de atribución.

El **Informe de Post-2020 y Alertas** contiene los elementos 1 a 8, 10 y 11, sin los factores de emisión.

El **Informe de FE** contiene estos elementos:

1. Un título: el nombre y el ID de la ubicación, y la nota si la lista no está completa.
2. Dos imágenes de mapa del grupo de mapas **FE** y la leyenda de la capa **Ventana de píxeles de retrospectiva de EF**.
3. Los factores de emisión, como en el elemento 9 anterior.
4. "Datos usados": solo los conjuntos de datos del análisis de emisiones.
5. "Cómo citar los datos": el texto de atribución.

El informe de FE no tiene los detalles de la ubicación, la pérdida de bosque, las alertas ni los factores de pérdida.

**NOTA:** Las imágenes de mapa pueden ser mayores que en la pantalla. Entonces, el PDF le indica la escala, por ejemplo "Paneles de mapa escalados ×2.00 de la resolución en pantalla para este informe."

Para los controles del mapa que cambian las imágenes, consulte [04-maps.md](04-maps.md).

## El archivo de datos usados

Cada exportación CSV viene con un segundo archivo. Su nombre es el nombre del CSV con `.data-used.csv` en lugar de `.csv`. Contiene una fila para cada conjunto de datos de origen, con estas columnas: `dataset`, `version_id`, `date`, `date_kind`, `local_or_s3`, `profile`, `currency_at_run`, `hash`, `location`.

El archivo de datos usados se escribe de la misma forma que el CSV con el que viene: UTF-8 con una marca de orden de bytes, las líneas terminan con CR LF, y el separador es el que usa el CSV (`;` en la forma de punto y coma). Léalo con `encoding="utf-8-sig"` (o `utf-8-sig` en pandas) para que la marca no forme parte del nombre de la primera columna.

Si el análisis se ejecutó antes de que la aplicación registrara la vigencia (las fechas de los conjuntos de datos y el perfil), el archivo tiene igualmente una fila para cada conjunto de datos de origen, con la versión, la fecha, el tipo de fecha, local o S3, el hash y la ubicación que registró la ejecución. Donde la ejecución no registró ninguna fecha, la fila dice `fecha no registrada`; la columna del perfil dice `ninguno`.

El archivo de datos usados del CSV de factores de emisión nombra solo los conjuntos de datos que lee el análisis de emisiones: `pixel_area`, `filtered_tcl_year`, `emis_co2`, `emis_ch4` y `emis_n2o`. No nombra Bosques naturales SBTN ni Cobertura forestal mundial JRC 2020.

El archivo tiene una fila con el texto `vigencia no registrada` solo cuando la ejecución no registró ningún conjunto de datos (por ejemplo, la lista de demostración).

El CSV puede descargarse cuando el archivo de datos usados no se descarga. Entonces, la aplicación muestra "El CSV se descargó, pero su archivo complementario «Datos usados» (las fechas de los conjuntos de datos de origen) no se pudo descargar." Pulse el botón otra vez para obtener los dos archivos.

## Formato de los archivos CSV

- El texto es UTF-8 con una marca de orden de bytes (BOM). Las líneas terminan con CR LF.

- La primera línea es un encabezado legible por máquina (consulte "Leer este archivo en código" más abajo). Después vienen las líneas de atribución. La fila de encabezados de la tabla viene después de ellas.

- Las líneas de atribución son líneas de comentario: cada una empieza con `# `. Cada línea se escribe como UNA celda entre comillas, en las dos formas de la tabla y para cada línea, incluso una línea que no contiene ningún separador. Así, una hoja de cálculo conserva cada línea en la columna A, y un programa que lee el archivo con cualquiera de los dos separadores obtiene igualmente un campo por línea de comentario. Una cita contiene comas (las listas de autores), y sin las comillas una hoja de cálculo dividiría la cita en muchas celdas encima de la tabla. El texto de la cita no cambia. La jerarquía se muestra con sangría: un conjunto de datos es una línea de encabezado con su nombre y su licencia, y sus citas vienen después con dos espacios delante (el nombre de un componente y su cita comparten la línea, por ejemplo `#   GLAD-L: Hansen, M.C., ...`).

- Los números no tienen separador de miles. Las superficies tienen un máximo de 4 decimales.

- Una celda está vacía cuando la aplicación no tiene ningún valor para ella, por ejemplo una ubicación con un error. La aplicación no escribe un cero en lugar de un valor que no calculó.

**NOTA:** Si una celda de texto empieza con `=`, `+`, `-`, `@` o una tabulación, la aplicación pone `'` antes del texto. Así, un programa de hoja de cálculo no lee el texto como una fórmula.

### Coma o punto y coma

Una hoja de cálculo de una región que escribe una coma decimal (por ejemplo pt-BR, es-CO o fr) espera `;` entre los valores y `,` en los números. La aplicación escribe dos formas de la misma tabla:

| Forma | Separador | Marca decimal | Ejemplo |
| --- | --- | --- | --- |
| Coma (la predeterminada) | `,` | `.` | `3043.26` |
| Punto y coma | `;` | `,` | `3043,26` |

En **Configuración**, en **CSV para hojas de cálculo**, elija **Automático (idioma de este navegador)**, **Coma + punto decimal** o **Punto y coma + coma decimal**. La opción automática sigue la configuración regional de su navegador, no el idioma de la aplicación: un navegador configurado para una región con coma decimal obtiene la forma de punto y coma, y un navegador configurado para México (un punto decimal) conserva la forma de coma.

El encabezado de máquina de cada archivo indica qué forma usa el archivo, así que un programa no tiene que saberlo. El comando `luc-analytics export --csv-format semicolon` escribe la forma de punto y coma, y la API acepta `?csv_format=semicolon` en las tres rutas de exportación.

### Las columnas de versión del conjunto de datos

Las columnas `post2020_dataset_version`, `alerts_dataset_version` y `ef_dataset_version` contienen un sello corto, por ejemplo:

```
recorded=2026-10-20T05:36:26Z | data-used: tcl_year=v5 | jrc_area=v4
```

Cada par `<dataset>=<version_id>` nombra exactamente una fila del archivo de datos usados que viene con la exportación (consulte "El archivo de datos usados" más arriba): compare el par con las columnas `dataset` y `version_id` de ese archivo. La declaración completa (la fecha, el tipo de fecha, local o S3, el perfil, la vigencia en el momento de la ejecución, el hash y la ubicación) está solo en el archivo de datos usados, así que el mismo texto no se repite en cada fila de la tabla. El sello de `ef_dataset_version` nombra solo los conjuntos de datos del análisis de emisiones.

Una ejecución que la aplicación registró antes de guardar la vigencia escribe el mismo sello, sin nada después de `recorded=`:

```
recorded= | data-used: tcl_year=v5 | jrc_area=v4
```

La versión, la fecha, el tipo de fecha, local o S3, el hash y la ubicación de esa ejecución están en las filas del archivo de datos usados, como se describe arriba.

## Leer este archivo en código

No indique a su programa que omita las líneas que empiezan con `#`. En esas líneas la comilla viene primero, así que un lector que busca un `#` al principio (por ejemplo `pandas.read_csv(..., comment="#")`) no las omite y lee las citas como filas de datos.

En su lugar, lea la primera línea. Es una línea de comentario escrita como una celda entre comillas, y da el número de líneas que se deben omitir y el separador y la marca decimal del archivo:

```
# luc-analytics-csv | format=1 | preamble=12 | delimiter=',' | decimal='.' | lang=en
```

`preamble` cuenta las líneas iniciales que se deben omitir, incluida esta línea de encabezado. Así, el encabezado de las columnas es la primera línea después de las líneas omitidas. Su valor depende del análisis: más conjuntos de datos (y más componentes de alertas) añaden líneas.

Los valores están separados por ` | `, y `delimiter` y `decimal` están entre comillas porque los propios valores son signos de puntuación. Un archivo exportado por una versión anterior tiene las mismas claves separadas por espacios y sin comillas; los fragmentos de abajo leen la forma nueva (el lector propio de la aplicación, `csv_format.read_export`, lee las dos).

Con el módulo `csv` de Python:

```python
import csv

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }
    for _ in range(int(fields["preamble"]) - 1):
        f.readline()
    rows = list(csv.reader(f, delimiter=fields["delimiter"]))
```

Con pandas:

```python
import pandas as pd

with open(path, encoding="utf-8-sig", newline="") as f:
    first_line = f.readline()
    fields = {
        key: value.strip("'")
        for key, value in (token.split("=", 1) for token in first_line.strip().strip('"').split(" | ")[1:])
    }

df = pd.read_csv(
    path,
    encoding="utf-8-sig",
    sep=fields["delimiter"],
    decimal=fields["decimal"],
    skiprows=int(fields["preamble"]),
)
```

En los dos fragmentos, `path` es la ruta del archivo CSV. `fields["delimiter"]` y `fields["decimal"]` son los dos valores que declara el archivo, así que el mismo código lee la forma de coma y la forma de punto y coma.

## Atribución y licencias

Las "Condiciones especiales de uso del WRI para GNW Self-Hosted Monitoring" se aplican a los datos. Usted debe atribuir los datos cuando comparte un resultado. No debe sugerir que WRI le respalda, le patrocina, le certifica o le aprueba a usted o aprueba su uso de los datos.

La aplicación añade el texto de atribución a cada exportación CSV y a cada informe PDF. El texto tiene estas partes:

1. La cita de GNW, con la fecha de acceso: "Global Nature Watch. [year]. World Resources Institute. Consultado el [date]." La fecha de acceso es la fecha en que terminó la última ejecución de la lista.
2. La cita de cada conjunto de datos que usa la exportación, con su licencia.
3. "Calculado con LUC Analytics, un proyecto independiente, con métodos adaptados de los scripts publicados por el WRI (post2020.py, GNW Self-Hosted Monitoring). El WRI no respalda este proyecto ni sus resultados."
4. "El uso de estos datos está sujeto a las Condiciones especiales de uso del WRI para GNW Self-Hosted Monitoring: https://www.wri.org/about/legal/gnw-shm-tos"

Los conjuntos de datos de cada exportación son:

| Exportación | Conjuntos de datos |
| --- | --- |
| CSV posterior a 2020 | Pérdida de cobertura arbórea, Bosques naturales SBTN, Cobertura forestal mundial JRC 2020, Causas dominantes de la pérdida de bosque |
| CSV de alertas | Alertas integradas de perturbación mundiales, Bosques naturales SBTN, Cobertura forestal mundial JRC 2020 |
| CSV de factores de emisión | Pérdida de cobertura arbórea, Emisiones brutas (modelo de flujo de carbono forestal) |
| CSV de la ubicación y PDF de la ubicación | Los cinco conjuntos de datos anteriores. Para una lista que tiene factores de emisión, también Emisiones brutas (modelo de flujo de carbono forestal). |
| Informe de FE (PDF) | Pérdida de cobertura arbórea, Emisiones brutas (modelo de flujo de carbono forestal) |

Las licencias son:

| Licencia | Conjuntos de datos |
| --- | --- |
| CC BY 4.0 | Pérdida de cobertura arbórea, Bosques naturales SBTN, Causas dominantes de la pérdida de bosque, Alertas integradas de perturbación mundiales, Emisiones brutas (modelo de flujo de carbono forestal) |
| Gratuito, sin restricciones de uso (Reglamento Copernicus de la Comisión Europea) | Cobertura forestal mundial JRC 2020 |

Para una lista con datos de demostración sintéticos, el texto de atribución es diferente. Dice "Datos sintéticos de demostración generados por LUC Analytics. No se leyó ningún conjunto de datos del WRI para estas cifras."

Para leer el texto de atribución en la aplicación, pulse **Fuentes de datos y licencias** en la parte inferior de la página. El texto completo está en el archivo `DATA-ATTRIBUTION.md` del repositorio del proyecto.

**PRECAUCIÓN:** Conserve las líneas de atribución cuando copia datos de un CSV a un archivo diferente. Si las quita, el archivo nuevo no indica a los lectores la fuente y la licencia de los datos.

## Descargar una configuración de mapa

Una configuración de mapa guarda los ajustes de sus mapas en un archivo, para que usted pueda usarlos otra vez. No es una exportación de resultados.

1. En un mapa, pulse **Configuración**.
2. En **Configuraciones guardadas**, seleccione la configuración.
3. Pulse **Descargar una copia**.

El archivo es un documento JSON con la extensión `.mpky`. Para añadir el archivo a una instalación diferente, pulse **Añadir desde este equipo…** en un mapa de esa instalación. Para más información, consulte [04-maps.md](04-maps.md).

## Exportación por línea de comandos

El programa también tiene el comando `luc-analytics export` para los administradores. Escribe el CSV de una lista (`--analysis post2020` o `--analysis alerts`) o de una ubicación (`--analysis detail --location-id <id>`). Los argumentos `--start` y `--end` definen las fechas de las alertas. El argumento `--output` define el archivo. Sin `--output`, el comando escribe en la salida estándar.

El comando usa las mismas comprobaciones que la aplicación. Para una lista entera, la lista debe estar completa. Para una sola ubicación, esa ubicación debe estar terminada. Si la comprobación falla, el comando no escribe ningún archivo. Muestra un mensaje que empieza con `export_refused:` y se detiene con el código de salida 1. El comando no escribe el archivo de datos usados.

# Guía del usuario de LUC Analytics

> **No cuenta con el apoyo de WRI.** LUC Analytics es un proyecto independiente. El World Resources Institute (WRI) no lo respalda, no le presta apoyo ni lo mantiene. Envíe consultas y errores a info@orchestratedcommons.org (tenga en cuenta que no hay compromiso de soporte).

> Esta guía se tradujo automáticamente del inglés y puede contener errores.

Esta guía le indica cómo instalar y usar LUC Analytics (LUCA).

[English](../README.md), [Français](../fr/README.md), [Bahasa Indonesia](../id/README.md), [Português](../pt/README.md)

La guía en inglés está escrita en ASD-STE100 Simplified Technical English. Esta edición en español usa un español controlado y sencillo con las mismas reglas cuando es posible.

## Páginas

| Página | Qué le indica la página |
|---|---|
| [1. Instalar e iniciar la aplicación](01-install-and-start.md) | Cómo instalar, iniciar, detener, actualizar y eliminar la aplicación en un portátil con Windows o en un equipo Mac, con Docker Desktop. |
| [2. Listas de ubicaciones](02-lists.md) | Cómo crear, cambiar y eliminar una lista de ubicaciones. |
| [3. Análisis y resultados](03-analysis-and-results.md) | Cómo analizar una lista y cómo leer los resultados. |
| [4. Mapas](04-maps.md) | Cómo usar los mapas y los mapas base. |
| [5. Exportaciones](05-exports.md) | Cómo sacar datos e informes de la aplicación, y cuándo no está disponible cada exportación. |
| [6. Configuración](06-settings.md) | Cada sección de la página **Configuración**, y el archivo de configuración. |
| [7. Problemas y acciones correctivas](07-troubleshooting.md) | Las causas de los problemas frecuentes y las acciones que los corrigen. |

## Antes de empezar

Lea primero la página 1. Después, lea la página 2 y la página 3 en orden.

**ADVERTENCIA:** Lea el texto sobre coste y privacidad en **Fuentes de conjuntos de datos** de la página 6 antes de analizar una lista. El análisis lee datos de un bucket con pago por solicitante, y AWS envía el cargo a su cuenta.

## Fuentes

La aplicación usa datos del World Resources Institute (WRI). La aplicación también usa métodos de scripts de código abierto que WRI publica: `post2020.py`, `ghg.py` y `hash_zarr.py` en [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring). WRI publica estos scripts con la Licencia Apache 2.0. La aplicación cambia estos métodos. WRI no publica, patrocina ni respalda la aplicación.

Para las citas completas de los datos, consulte la página de atribución de datos. Para los créditos del código, consulte el archivo NOTICE.

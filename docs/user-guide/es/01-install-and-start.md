<!-- SPDX-License-Identifier: Apache-2.0 -->

# Instalar e iniciar la aplicación

> **No cuenta con el apoyo de WRI.** LUC Analytics es un proyecto independiente. El World Resources Institute (WRI) no lo respalda, no le presta apoyo ni lo mantiene. Envíe consultas y errores a info@orchestratedcommons.org (tenga en cuenta que no hay compromiso de soporte).

Esta página le indica cómo instalar, iniciar, detener, actualizar y eliminar LUC Analytics (LUCA) en un portátil con Windows o en un equipo Mac, con Docker Desktop. El script de instalación también funciona en Linux.

En un equipo Mac, haga primero los pasos de "Instalar en un equipo Mac". Luego continúe en "Iniciar el contenedor".

## Antes de empezar

Necesita Docker Desktop antes del primer inicio.

La aplicación lee los 6 conjuntos de datos principales de WRI en línea de forma predeterminada. Para esto, también necesita una cuenta de AWS y una clave de acceso, porque cada lectura en línea es un cargo a su cuenta de AWS. Si no tiene una cuenta, cree una en [How to Create an AWS Account](https://aws.amazon.com/resources/create-account/). Para los pasos para crear una clave de acceso, consulte [Managing access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html). Cree una clave de solo lectura: conceda al usuario de IAM solo acceso de lectura a Amazon S3 (por ejemplo, la política administrada de AWS AmazonS3ReadOnlyAccess). Nunca cree una clave de acceso para el usuario raíz de su cuenta de AWS.

Un primer análisis de una ubicación cuesta menos de un centavo de dólar estadounidense. Más ubicaciones y áreas más grandes leen más datos.

Si no tiene una cuenta de AWS, puede descargar los conjuntos de datos usted mismo. Después, asigne las carpetas locales en **Configuración > Fuentes de conjuntos de datos**. Entonces la aplicación no pide una clave, y una copia en su disco no es un cargo a su cuenta.

## Instalar o actualizar con un solo comando

El script de instalación es la forma más rápida de instalar o actualizar la aplicación. El script hace por usted los pasos de esta página. Las secciones que siguen a esta sección le indican cómo hacer los pasos a mano. Úselas si no puede usar el script.

El script hace estos pasos:

- Encuentra la compilación correcta (amd64 o arm64) para su equipo.

- Lee cuál es la versión más reciente. Si la aplicación ya tiene esta versión, el script se detiene y no descarga ningún archivo.

- Descarga el archivo de imagen más reciente y su archivo de comprobación, y comprueba el archivo de imagen. Si la comprobación falla, el script se detiene y no cambia la aplicación.

- En la primera instalación, inicia el contenedor y abre una página de bienvenida con el enlace con la clave de acceso.

- En cada ejecución correcta, escribe un acceso directo «LUC Analytics» (en su escritorio y en el menú Inicio) que abre la aplicación. Agregue `-NoShortcut` (Windows) o `--no-shortcut` (Mac y Linux) para omitirlo, por ejemplo en un servidor.

- Si la aplicación ya está instalada, la actualiza. Escribe una copia de seguridad del volumen, inicia la versión nueva con el mismo volumen, el mismo puerto y los mismos ajustes, y conserva la imagen anterior.

- Si la versión nueva no se inicia, el script inicia otra vez la versión anterior.

Hay dos scripts: `install-luca.ps1` para Windows e `install-luca.sh` para un equipo Mac. Descargue los scripts en **?** > **Descargas** en la aplicación, o desde estos enlaces: [install-luca.ps1](https://luca.orchestratedcommons.org/install-luca.ps1) (Windows) e [install-luca.sh](https://luca.orchestratedcommons.org/install-luca.sh) (Mac).

**ADVERTENCIA:** Mantenga privado el archivo de copia de seguridad. Contiene la clave de acceso, el almacén cifrado de credenciales y la clave de ese almacén. El script escribe el archivo de copia de seguridad en la carpeta actual. Su nombre empieza por `luc-analytics-data-backup-`.

### Comprobar el script de instalación (opcional, recomendado)

Opcional, recomendado si desea confirmar que el script de instalación no se ha modificado desde su publicación. El script de instalación comprueba automáticamente el archivo de imagen de la aplicación. Los valores SHA-256 siguientes son de la versión 0.9.0b0. Cambian cada vez que cambia un script de instalación.

Linux:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | sha256sum -c -
```

Mac:

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | shasum -a 256 -c -
```

Windows (PowerShell), una línea:

```powershell
Invoke-WebRequest -Uri https://luca.orchestratedcommons.org/install-luca.ps1 -OutFile install-luca.ps1; if ((Get-FileHash .\install-luca.ps1).Hash -ne '9ee41e5c98902bcf131529c82282c2e52fdd95a20a394a6938c335d146ac8592'.ToUpper()) { throw 'install-luca.ps1 checksum mismatch' }
```

Estos comandos solo descargan y comprueban el script. Los pasos siguientes se aplican igualmente después de la comprobación.

### Usar el script en Windows

1. Instale Docker Desktop (consulte "Instalar Docker Desktop").
2. Inicie Docker Desktop. Espere hasta que Docker Desktop muestre **Engine running** (el motor está en ejecución).
3. Descargue el archivo `install-luca.ps1` en su carpeta **Descargas**.
4. Abra PowerShell y escriba estos comandos:

   ```powershell
   cd $HOME\Downloads
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
   ```

5. Espere hasta que el script muestre `is installed`, `is upgraded` o `is already up to date` (el script muestra sus mensajes en inglés). La descarga puede tardar unos minutos.

### Usar el script en un equipo Mac

1. Instale Docker Desktop para Mac (consulte "Instalar Docker Desktop para Mac").
2. Inicie Docker Desktop. Espere hasta que Docker Desktop muestre **Engine running** (el motor está en ejecución).
3. Descargue el archivo `install-luca.sh` en su carpeta **Descargas**.
4. Abra la aplicación Terminal y escriba este comando:

   ```bash
   cd ~/Downloads && bash install-luca.sh
   ```

5. Espere hasta que el script muestre `is installed`, `is upgraded` o `is already up to date` (el script muestra sus mensajes en inglés). La descarga puede tardar unos minutos.

### Después del script

En la primera instalación, el navegador abre una página de bienvenida. **Guarde el enlace de esta página en sus favoritos (marcadores)**: es su forma de volver a entrar. La página tiene un botón «Copiar enlace». El instalador también pone un acceso directo «LUC Analytics» en su escritorio (y en el menú Inicio en Windows). El navegador conserva el acceso durante mucho tiempo, también después de cerrarlo.

**Si pierde el acceso** (por ejemplo, ve la página «Se requiere la clave de acceso»): abra LUC Analytics desde el acceso directo «LUC Analytics» o desde el enlace de sus favoritos. Si no tiene ninguno, ejecute el instalador de nuevo: abre la aplicación y vuelve a escribir el acceso directo.

El script abre la aplicación en su navegador. No dé este enlace a otras personas. Para leer otra vez la clave de acceso, consulte "Abrir la aplicación con la clave de acceso".

El script conserva la imagen de la versión anterior. Para eliminar las imágenes más antiguas cuando actualiza, añada `-PruneOld` (Windows) o `--prune-old` (Mac) al comando. Para volver a la versión anterior, añada `-Rollback` (Windows) o `--rollback` (Mac) al comando.

### Si el script se detiene con un error

| Mensaje | Causa y acción correctiva |
| --- | --- |
| `Docker does not run` | Docker Desktop no se inició. Inicie Docker Desktop y espere hasta que muestre **Engine running**. Luego haga otra vez el paso. |
| `checksum mismatch` | El archivo descargado no es correcto. El script no cambió la aplicación. Haga otra vez el paso. |
| `Could not download` | Asegúrese de que su equipo tiene conexión a internet. O use un archivo de imagen que ya tiene (consulte la sección siguiente). |
| `Could not read` | El script no puede saber cuál es la versión más reciente. El script no cambió la aplicación. Asegúrese de que su equipo tiene conexión a internet. Luego haga otra vez el paso. |
| `The download folder changed` | Salió una versión nueva durante la descarga. El script no cambió la aplicación. Haga otra vez el paso. |
| `docker run failed` | Es posible que el puerto 8000 no esté libre. Añada `-Port 8080` (Windows) o `--port 8080` (Mac) al comando. Luego abra la aplicación en `http://localhost:8080/`. |
| `ROLLED BACK` | La versión nueva no se inició. La versión anterior funciona otra vez con sus datos. Envíe la salida del script a la persona que le dio la aplicación. |

### Usar un archivo de imagen que ya tiene

Si su equipo no tiene conexión a internet, puede usar un archivo de imagen y su archivo de comprobación que ya tiene. El script comprueba el archivo y luego hace los mismos pasos.

En Windows:

1. Ponga `install-luca.ps1` en la carpeta que tiene el archivo de imagen y el archivo de comprobación.
2. Haga los pasos 1 a 3 de "Comprobar el archivo de imagen". El comando guarda el nombre del archivo de imagen en `$f`.
3. En la misma ventana de PowerShell, escriba este comando:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1 -ImageFile $f
   ```


En un equipo Mac:

1. Ponga `install-luca.sh`, el archivo de imagen y el archivo de comprobación en su carpeta **Descargas**.
2. Haga los pasos 1 y 2 de "Comprobar el archivo de imagen en un equipo Mac". El comando guarda el nombre del archivo de imagen en `$f`.
3. En la misma ventana de Terminal, escriba este comando:

   ```bash
   bash install-luca.sh --image-file "$f"
   ```


## Requisitos del sistema

Su portátil con Windows debe tener estos elementos:

- Una versión de 64 bits de Windows 10 o de Windows 11.

- Un procesador Intel o AMD, o un procesador ARM.

- 8 GB de memoria (RAM) o más.

- Espacio libre en el disco para la imagen, el archivo de imagen, sus datos y las copias de conjuntos de datos que usted descarga. La imagen puede usar hasta 3.5 GB.

- Docker Desktop para Windows con el back end WSL 2.

Usted no necesita una cuenta de Docker.

## Instalar Docker Desktop

1. Descargue Docker Desktop para Windows de docker.com.
2. Inicie el instalador.
3. No cambie los valores predeterminados en el instalador.
4. Asegúrese de que selecciona **Use WSL 2 instead of Hyper-V** (usar WSL 2 en lugar de Hyper-V).
5. Si el instalador le indica que reinicie Windows, reinicie Windows.
6. Inicie Docker Desktop.
7. Espere hasta que Docker Desktop muestre **Engine running** (el motor está en ejecución).
8. Abra PowerShell y escriba este comando:

   ```powershell
   docker version
   ```

9. Asegúrese de que la salida tiene una parte **Server** (servidor). Si la parte **Server** no está, el motor de Docker no se inició.

## Seleccionar la compilación correcta (amd64 o arm64)

Usted recibe el archivo de imagen en dos compilaciones. La compilación debe corresponder al procesador de su portátil:

| Compilación | Procesador | Archivo de imagen | Archivo de comprobación |
| --- | --- | --- | --- |
| amd64 | Intel o AMD | `luc-analytics-beta-...-amd64.tar.gz` | `luc-analytics-beta-...-amd64.tar.gz.sha256` |
| arm64 | ARM (por ejemplo, Snapdragon) | `luc-analytics-beta-...-arm64.tar.gz` | `luc-analytics-beta-...-arm64.tar.gz.sha256` |

En el nombre del archivo, la parte entre `beta-` y la compilación es el commit, por ejemplo `105ef19`. El commit es un código corto que identifica la versión de la aplicación. Usted no escribe el commit. Los comandos de esta guía lo encuentran en el nombre del archivo.

Cada compilación tiene un enlace a su archivo de imagen más reciente y un enlace a su archivo de comprobación. Descargue los dos archivos de su compilación en la misma carpeta. Cuando la aplicación está en ejecución, puede descargar los archivos desde la aplicación: pulse **?** en la barra superior y luego pulse **Descargas**. Para la primera instalación, pida los enlaces a la persona que le dio la aplicación.

1. En PowerShell, escriba este comando:

   ```powershell
   $env:PROCESSOR_ARCHITECTURE
   ```

2. Lea la salida. Si la salida es `AMD64`, use la compilación amd64. Si la salida es `ARM64`, use la compilación arm64.
3. Asegúrese de que tiene el archivo de imagen y el archivo de comprobación de esa compilación.

**NOTA:** Si no tiene los archivos de su compilación, descárguelos con los enlaces de su compilación (**?** > **Descargas** en la aplicación). O pida los archivos a la persona que le dio la aplicación.

## Comprobar el archivo de imagen

**NOTA:** Haga los pasos de esta sección y de "Cargar la imagen" en la misma ventana de PowerShell. Los comandos guardan el nombre del archivo en `$f`.

1. Abra PowerShell en la carpeta que tiene el archivo de imagen y el archivo de comprobación.
2. Escriba este comando. Encuentra el archivo de imagen para el procesador de su portátil y muestra su nombre:

   ```powershell
   $f = (Get-ChildItem ".\luc-analytics-beta-*-$($env:PROCESSOR_ARCHITECTURE.ToLower()).tar.gz" | Sort-Object LastWriteTime | Select-Object -Last 1).Name; $f
   ```

3. Asegúrese de que la salida es el nombre de su archivo de imagen. Si la carpeta tiene más de un archivo de imagen, el comando usa el archivo más reciente.
4. Escriba este comando:

   ```powershell
   (Get-FileHash $f -Algorithm SHA256).Hash -eq (Get-Content "$f.sha256").Split(' ')[0]
   ```

5. Lea la salida. Si la salida es `True`, el archivo es correcto.

**ADVERTENCIA:** No use el archivo de imagen si la salida es `False`. El archivo está dañado, o no es el archivo correcto. Descargue otra vez el archivo de imagen y el archivo de comprobación.

## Cargar la imagen

1. Escriba este comando:

   ```powershell
   docker load -i $f
   ```

2. La salida muestra la línea `Loaded image: luc-analytics:beta-...`.
3. Dé a la imagen el nombre corto `luc-analytics`. Este comando obtiene el commit del nombre del archivo:

   ```powershell
   docker tag ("luc-analytics:" + ($f -replace '^luc-analytics-(beta-[0-9a-f]+)-.*$','$1')) luc-analytics
   ```

4. Para ver la compilación de la imagen, escriba este comando:

   ```powershell
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Asegúrese de que la salida (`amd64` o `arm64`) corresponde a la compilación que encontró antes.

Después de cargar la imagen, puede eliminar el archivo de imagen. Guarde el archivo si quiere cargar la imagen otra vez.

## Instalar en un equipo Mac

En un equipo Mac, haga los pasos de esta sección en lugar de las secciones desde "Requisitos del sistema" hasta "Cargar la imagen". Use la aplicación Terminal para todos los comandos de esta guía. Los comandos `docker` son los mismos que en PowerShell.

### Requisitos del sistema en un equipo Mac

Su equipo Mac debe tener estos elementos:

- Una versión de macOS que la versión actual de Docker Desktop para Mac admite.

- Un chip de Apple (M1 o posterior), o un procesador Intel.

- 8 GB de memoria (RAM) o más.

- Espacio libre en el disco para la imagen, el archivo de imagen, sus datos y las copias de conjuntos de datos que usted descarga. La imagen puede usar hasta 3.5 GB.

### Instalar Docker Desktop para Mac

1. Busque el chip de su equipo Mac. Abra el menú Apple y seleccione **About This Mac** (Acerca de este Mac).
2. Lea la línea **Chip** o **Processor** (procesador):
   - Si la línea empieza por `Apple M`, su equipo Mac tiene un chip de Apple. Use la compilación arm64 de la aplicación.
   - Si la línea contiene `Intel`, su equipo Mac tiene un procesador Intel. Use la compilación amd64 de la aplicación.
3. Descargue Docker Desktop para Mac de docker.com. Seleccione la descarga para su chip: chip de Apple o chip de Intel.
4. Abra el archivo descargado `Docker.dmg`.
5. Mueva el icono **Docker** a la carpeta **Applications** (Aplicaciones).
6. Inicie Docker desde la carpeta **Applications**.
7. Acepte las condiciones del acuerdo de servicio. No cambie los ajustes recomendados.
8. Espere hasta que Docker Desktop muestre **Engine running** (el motor está en ejecución).
9. Abra la aplicación Terminal. Está en la carpeta **Applications > Utilities** (Aplicaciones > Utilidades).
10. Escriba este comando:

    ```bash
    docker version
    ```

11. Asegúrese de que la salida tiene una parte **Server** (servidor). Si la parte **Server** no está, el motor de Docker no se inició.

### Comprobar el archivo de imagen en un equipo Mac

**NOTA:** Haga los pasos de esta sección y de "Cargar la imagen en un equipo Mac" en la misma ventana de Terminal. Los comandos guardan el nombre del archivo en `$f`.

Los comandos siguientes usan la carpeta **Downloads** (Descargas). Si sus archivos están en otra carpeta, use esa carpeta en lugar de `~/Downloads`.

1. Escriba este comando. Encuentra el archivo de imagen para el chip de su equipo Mac y muestra su nombre:

   ```bash
   cd ~/Downloads && a=$(uname -m | sed s/x86_64/amd64/) && f=$(ls -t luc-analytics-beta-*-$a.tar.gz | head -1) && echo $f
   ```

2. Asegúrese de que la salida es el nombre de su archivo de imagen. Si la carpeta tiene más de un archivo de imagen, el comando usa el archivo más reciente.
3. Escriba este comando:

   ```bash
   shasum -a 256 -c "$f.sha256"
   ```

4. Lea la salida. Si la salida es el nombre del archivo y `OK`, el archivo es correcto.

**ADVERTENCIA:** No use el archivo de imagen si la salida muestra `FAILED`. El archivo está dañado, o no es el archivo correcto. Descargue otra vez el archivo de imagen y el archivo de comprobación.

**NOTA:** Si el comando del paso 1 no encuentra ningún archivo, es posible que Safari abriera el archivo después de la descarga. Entonces la carpeta tiene un archivo `.tar`, no un archivo `.tar.gz`. En Safari, vaya a **Settings > General** (Ajustes > General) y desmarque **Open "safe" files after downloading** (abrir archivos "seguros" después de descargarlos). Luego descargue los archivos otra vez.

### Cargar la imagen en un equipo Mac

1. Escriba este comando:

   ```bash
   docker load -i "$f"
   ```

2. La salida muestra la línea `Loaded image: luc-analytics:beta-...`.
3. Dé a la imagen el nombre corto `luc-analytics`. Este comando obtiene el commit del nombre del archivo:

   ```bash
   docker tag "luc-analytics:$(echo $f | sed -E 's/^luc-analytics-(beta-[0-9a-f]+)-.*$/\1/')" luc-analytics
   ```

4. Para ver la compilación de la imagen, escriba este comando:

   ```bash
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Asegúrese de que la salida corresponde a su equipo Mac: `arm64` para un chip de Apple, `amd64` para un procesador Intel.

Luego continúe en "Iniciar el contenedor". Escriba los mismos comandos en Terminal.

### Memoria en un equipo Mac

Docker Desktop para Mac define la memoria que Docker puede usar. La aplicación necesita 5 GB de memoria o más en Docker. Para cambiar la memoria, haga estos pasos:

1. En Docker Desktop, vaya a **Settings > Resources** (Configuración > Recursos).
2. Defina el límite de memoria en 5 GB o más. Recomendamos de 5 GB a 6 GB en un equipo Mac con 8 GB de memoria.
3. Pulse **Apply & restart** (aplicar y reiniciar).

La sección "Ajustes de memoria" de más abajo es solo para Windows. La última parte de esa sección, sobre **Configuración** > **Memoria** en la aplicación, también es correcta en un equipo Mac.

## Iniciar el contenedor

**NOTA:** Asegúrese de que el puerto 8000 está libre en su portátil. Si el puerto 8000 no está libre, `docker run` falla. Para la acción correctiva, consulte [07-troubleshooting.md](07-troubleshooting.md).

1. Escriba estos comandos:

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   docker logs luc-analytics
   ```

El primer comando crea un contenedor con el nombre `luc-analytics`. Solo los programas de su portátil pueden conectarse a él, en el puerto 8000. El contenedor guarda todos sus datos en un volumen de Docker con el nombre `luc-analytics-data`.

Después de aproximadamente 40 segundos, la página **Containers** (contenedores) de Docker Desktop muestra el contenedor como sano (healthy).

### El archivo de configuración

En el primer inicio, el contenedor crea el archivo de configuración `/data/config.yaml` en el volumen. Copia el archivo `config.example.yaml` de la imagen, con dos cambios:

- Las cargas de listas están activadas.

- Usted puede descargar copias de conjuntos de datos en la carpeta `/data/datasets`.

El archivo copiado también tiene activado el mapa base Copernicus (CDSE). El mapa base CDSE también necesita un ID de instancia. Para el ID de instancia, consulte [06-settings.md](06-settings.md).

El contenedor crea este archivo solo en el primer inicio. Si el archivo `/data/config.yaml` existe, el contenedor no lo cambia.

## Abrir la aplicación con la clave de acceso

La aplicación no tiene cuentas de usuario. La aplicación usa una clave de acceso para que otras personas no puedan usarla. La aplicación crea su clave de acceso en el primer inicio y la guarda en el volumen, en el archivo `/data/state/access-key`. No hay ninguna clave de acceso en la imagen.

**ADVERTENCIA:** No dé el enlace con la clave de acceso a otras personas. Una persona con el enlace puede usar la aplicación y su credencial de AWS.

1. En la salida de `docker logs luc-analytics`, busque esta línea:

   ```text
   serve: open http://localhost:8000/?access_key=... (once per browser).
   ```

2. Copie el enlace completo de esa línea.
3. Pegue el enlace en la barra de direcciones de su navegador.

La aplicación guarda la clave en una cookie del navegador. Después, la barra de direcciones muestra `http://localhost:8000/`. Haga estos pasos una vez en cada navegador que usa.

El registro muestra el enlace solo en el primer inicio. Para leer la clave de acceso otra vez (por ejemplo, para un navegador nuevo), haga estos pasos:

1. Asegúrese de que el contenedor está en ejecución.
2. Escriba este comando:

   ```powershell
   docker exec luc-analytics cat /data/state/access-key
   ```

3. Abra `http://localhost:8000/?access_key=<key>` en su navegador. Use la clave del paso 2 en lugar de `<key>`.

## Introducir su clave de AWS

1. Vaya a **Configuración > Credenciales**.
2. En la tarjeta **AWS (conjuntos de datos S3)**, escriba el **ID de clave de acceso** y la **Clave secreta de acceso**.
3. Pulse **Comprobar credenciales**.
4. Asegúrese de que la línea del resultado muestra que la clave es válida.
5. Pulse **Guardar**.

Los 6 conjuntos de datos principales se leen de WRI en línea hasta que usted los cambie.

## Detener e iniciar la aplicación

1. Para detener la aplicación, escriba este comando:

   ```powershell
   docker stop luc-analytics
   ```

2. Para iniciar la aplicación otra vez, escriba este comando:

   ```powershell
   docker start luc-analytics
   ```

También puede usar los botones de detener e iniciar en la página **Containers** de Docker Desktop. Cuando detiene la aplicación, conserva todos sus datos. La clave de acceso no cambia, por eso el navegador no la pide otra vez.

## Iniciar la aplicación después de reiniciar el portátil

El contenedor no se inicia automáticamente después de reiniciar Windows o macOS. Haga estos pasos:

1. Inicie Docker Desktop.
2. Espere hasta que Docker Desktop muestre **Engine running**.
3. Escriba este comando:

   ```powershell
   docker start luc-analytics
   ```

Si quiere que el contenedor se inicie cada vez que se inicia el motor de Docker, escriba este comando una vez:

```powershell
docker update --restart unless-stopped luc-analytics
```

Para esto, Docker Desktop también debe iniciarse cuando usted inicia sesión en su equipo. Usted configura esto en la configuración de Docker Desktop.

## Actualizar a una imagen nueva

Para actualizar con un solo comando, haga otra vez los pasos de "Instalar o actualizar con un solo comando". El script escribe la copia de seguridad por usted. Si no puede usar el script, haga los pasos de esta sección.

Todos sus datos están en el volumen `luc-analytics-data`. Una actualización conserva el volumen, por eso usted conserva sus listas, resultados, credenciales y clave de acceso. El registro no muestra un enlace nuevo después de la actualización.

En su primer inicio, una versión nueva puede cambiar la base de datos de resultados. Es posible que una versión anterior no pueda leer la base de datos cambiada. Por eso, la copia de seguridad es la única forma de volver a la versión anterior.

**ADVERTENCIA:** Haga una copia de seguridad del volumen antes de actualizar. Si no tiene una copia de seguridad, no puede volver a la versión anterior.

1. Lea el registro de cambios (changelog) de la versión nueva.
2. Detenga el contenedor:

   ```powershell
   docker stop luc-analytics
   ```

3. Abra PowerShell (en un equipo Mac, Terminal) en la carpeta donde quiere guardar la copia de seguridad.

   **ADVERTENCIA:** Mantenga privado el archivo de copia de seguridad. Contiene la clave de acceso, el almacén cifrado de credenciales y la clave de ese almacén.

4. Escriba el archivo de copia de seguridad en esa carpeta:

   ```powershell
   docker run --rm --user 0 --entrypoint tar -v luc-analytics-data:/data -v "${PWD}:/backup" luc-analytics -C /data -czf /backup/luc-analytics-data-backup.tgz .
   ```

5. Asegúrese de que el archivo `luc-analytics-data-backup.tgz` está en la carpeta.
6. Haga otra vez los pasos de "Comprobar el archivo de imagen" con el archivo de imagen nuevo. En un equipo Mac, haga los pasos de "Comprobar el archivo de imagen en un equipo Mac".
7. Haga otra vez los pasos de "Cargar la imagen" en la misma ventana. En un equipo Mac, haga los pasos de "Cargar la imagen en un equipo Mac".
8. Elimine el contenedor antiguo. Este comando no elimina el volumen:

   ```powershell
   docker rm luc-analytics
   ```

9. Cree un contenedor nuevo en el mismo volumen:

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   ```

### El archivo de configuración después de una actualización

La actualización no cambia su archivo `/data/config.yaml`. La imagen nueva no copia su nuevo `config.example.yaml` en el volumen. Esto tiene estos resultados:

- Un ajuste que está en su archivo conserva su valor antiguo. Un valor predeterminado nuevo de la versión nueva no lo reemplaza.

- Un ajuste que no está en su archivo recibe el valor que está integrado en el programa. Este valor puede ser diferente del valor del nuevo `config.example.yaml`.

Por eso, un valor predeterminado nuevo no entra en una instalación que usted actualiza. Para usar un valor predeterminado nuevo, cambie el ajuste en `/data/config.yaml` y reinicie el contenedor. Si el ajuste tiene la marca [live] en `config.example.yaml`, también puede cambiarlo en la página **Configuración**. El registro de cambios le informa de los ajustes nuevos. Para el archivo de configuración, consulte [06-settings.md](06-settings.md).

## Eliminar la aplicación y sus datos

**ADVERTENCIA:** Haga una copia de seguridad antes de eliminar el volumen (consulte "Actualizar a una imagen nueva", pasos 2 a 5). Cuando elimina el volumen, borra todas las listas, los resultados, las credenciales guardadas, la clave de acceso y todas las copias descargadas de conjuntos de datos. No puede recuperarlos.

1. Elimine el contenedor. Los datos se quedan en el volumen:

   ```powershell
   docker rm -f luc-analytics
   ```

2. Elimine el volumen. Este comando borra todos sus datos:

   ```powershell
   docker volume rm luc-analytics-data
   ```

3. Elimine la imagen. Este comando elimina la imagen con todos sus nombres:

   ```powershell
   docker image rm -f $(docker image inspect luc-analytics --format "{{.Id}}")
   ```

Para eliminar Docker Desktop, vaya a **Settings > Apps** (Configuración > Aplicaciones) en Windows. En un equipo Mac, use el procedimiento de desinstalación de la documentación de Docker Desktop.

## Ajustes de memoria

Con el back end WSL 2, Docker puede usar una parte de la memoria de su portátil. De forma predeterminada, esta parte es aproximadamente la mitad de la memoria. Para ver la memoria que Docker puede usar, escriba este comando:

```powershell
docker info --format "{{.MemTotal}}"
```

La salida está en bytes.

La aplicación no usa toda la memoria. Deja libres 3 GB o el 10 % de la memoria, el mayor de los dos valores. El mínimo recomendado para la aplicación es 2 GB. Por eso, Docker debe tener 5 GB de memoria o más. Le recomendamos que dé a Docker de 5 GB a 6 GB en un portátil con 8 GB de memoria.

Para cambiar la memoria que Docker puede usar, haga estos pasos:

1. Si el archivo `C:\Users\<your user name>\.wslconfig` no existe, créelo.
2. Abra el archivo en un editor de texto.
3. Escriba estas líneas en el archivo:

   ```text
   [wsl2]
   memory=6GB
   ```

4. Guarde el archivo.
5. Cierre Docker Desktop.
6. Escriba este comando en PowerShell:

   ```powershell
   wsl --shutdown
   ```

7. Inicie Docker Desktop.

Dentro de Docker Desktop, normalmente la aplicación no puede encontrar el límite de memoria. Si esto ocurre, la aplicación le pide el límite. Haga estos pasos:

1. En la aplicación, vaya a **Configuración** > **Memoria**.
2. En **Límite de memoria del host / VM (GB)**, escriba la memoria que tiene Docker.

**NOTA:** Cierre otros programas grandes mientras la aplicación hace un análisis. Estos programas usan memoria que posiblemente necesita la aplicación.

## Si la aplicación no responde

1. Para ver los mensajes de la aplicación, escriba este comando:

   ```powershell
   docker logs luc-analytics
   ```

2. Para ver si el contenedor está en ejecución, escriba este comando:

   ```powershell
   docker ps -a
   ```

3. Si Docker Desktop no muestra **Engine running**, haga estos pasos:
   1. Cierre Docker Desktop.
   2. Escriba `wsl --shutdown` en PowerShell.
   3. Inicie Docker Desktop otra vez.

Para más problemas y sus acciones correctivas, consulte [07-troubleshooting.md](07-troubleshooting.md).

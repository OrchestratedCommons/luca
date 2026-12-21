<!-- SPDX-License-Identifier: Apache-2.0 -->

# Installer et démarrer l'application

> **Non pris en charge par le WRI.** LUC Analytics est un projet indépendant. Le World Resources Institute (WRI) ne l'approuve pas, ne le soutient pas et ne le maintient pas. Envoyez vos questions et vos bogues à info@orchestratedcommons.org (notez qu'il n'y a aucun engagement d'assistance).

Cette page vous indique comment installer, démarrer, arrêter, mettre à niveau et supprimer LUC Analytics (LUCA) sur un ordinateur portable Windows ou sur un Mac, avec Docker Desktop. Le script d'installation fonctionne aussi sous Linux.

Sur un Mac, faites d'abord les étapes de "Installer sur un Mac". Puis continuez à "Démarrer le conteneur".

## Avant de commencer

Vous avez besoin de Docker Desktop avant le premier démarrage.

L'application lit les 6 principaux jeux de données en ligne chez WRI par défaut. Pour cela, vous avez aussi besoin d'un compte AWS et d'une clé d'accès, car chaque lecture en ligne est facturée à votre compte AWS. Si vous n'avez pas de compte, créez-en un sur [How to Create an AWS Account](https://aws.amazon.com/resources/create-account/). Pour les étapes de création d'une clé d'accès, consultez [Managing access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html). Créez une clé en lecture seule : accordez à l'utilisateur IAM uniquement un accès en lecture à Amazon S3 (par exemple la politique gérée AWS AmazonS3ReadOnlyAccess). Ne créez jamais de clé d'accès pour l'utilisateur racine de votre compte AWS.

Une première analyse d'un emplacement coûte moins d'un centime de dollar américain. Plus d'emplacements et des zones plus grandes lisent plus de données.

Si vous n'avez pas de compte AWS, vous pouvez télécharger les jeux de données vous-même. Ensuite, associez les dossiers locaux dans **Paramètres > Sources de jeux de données**. L'application ne demande alors pas de clé, et une copie sur votre disque n'est pas facturée à votre compte.

## Installer ou mettre à niveau avec une seule commande

Le script d'installation est le moyen le plus rapide d'installer ou de mettre à niveau l'application. Le script fait pour vous les étapes de cette page. Les sections qui suivent cette section vous indiquent comment faire les étapes à la main. Utilisez-les si vous ne pouvez pas utiliser le script.

Le script fait ces étapes :

- Il trouve la version correcte (amd64 ou arm64) pour votre ordinateur.

- Il lit quelle version est la plus récente. Si l'application a déjà cette version, le script s'arrête et ne télécharge aucun fichier.

- Il télécharge le fichier image le plus récent et son fichier de contrôle, puis contrôle le fichier image. Si le contrôle échoue, le script s'arrête et ne modifie pas l'application.

- À la première installation, il démarre le conteneur et ouvre une page de bienvenue avec le lien avec la clé d'accès.

- À chaque exécution réussie, il écrit un raccourci « LUC Analytics » (sur votre bureau et dans le menu Démarrer) qui ouvre l'application. Ajoutez `-NoShortcut` (Windows) ou `--no-shortcut` (Mac et Linux) pour l'ignorer, par exemple sur un serveur.

- Si l'application est déjà installée, il la met à niveau. Il écrit une sauvegarde du volume, démarre la nouvelle version avec le même volume, le même port et les mêmes réglages, et garde l'image plus ancienne.

- Si la nouvelle version ne démarre pas, le script démarre à nouveau la version plus ancienne.

Il y a deux scripts : `install-luca.ps1` pour Windows et `install-luca.sh` pour un Mac. Téléchargez les scripts dans **?** > **Téléchargements** dans l'application, ou depuis ces liens : [install-luca.ps1](https://luca.orchestratedcommons.org/install-luca.ps1) (Windows) et [install-luca.sh](https://luca.orchestratedcommons.org/install-luca.sh) (Mac).

**AVERTISSEMENT :** Gardez le fichier de sauvegarde privé. Il contient la clé d'accès, le coffre chiffré des identifiants et la clé de ce coffre. Le script écrit le fichier de sauvegarde dans le dossier actuel. Son nom commence par `luc-analytics-data-backup-`.

### Contrôler le script d'installation (facultatif, recommandé)

Facultatif, recommandé si vous voulez confirmer que le script d'installation n'a pas été modifié depuis sa publication. Le script d'installation contrôle automatiquement le fichier image de l'application. Les valeurs SHA-256 ci-dessous correspondent à la version 0.9.0b0. Elles changent chaque fois qu'un script d'installation change.

Linux :

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | sha256sum -c -
```

Mac :

```bash
curl -fsSLO https://luca.orchestratedcommons.org/install-luca.sh && echo "d1577c79df3515e324865bdad0bcb138162cf50253b1b6c629d1a841d192697d  install-luca.sh" | shasum -a 256 -c -
```

Windows (PowerShell), une ligne :

```powershell
Invoke-WebRequest -Uri https://luca.orchestratedcommons.org/install-luca.ps1 -OutFile install-luca.ps1; if ((Get-FileHash .\install-luca.ps1).Hash -ne '9ee41e5c98902bcf131529c82282c2e52fdd95a20a394a6938c335d146ac8592'.ToUpper()) { throw 'install-luca.ps1 checksum mismatch' }
```

Ces commandes ne font que télécharger et contrôler le script. Les étapes ci-dessous s'appliquent aussi après le contrôle.

### Utiliser le script sur Windows

1. Installez Docker Desktop (consultez "Installer Docker Desktop").
2. Démarrez Docker Desktop. Attendez que Docker Desktop affiche **Engine running** (le moteur fonctionne).
3. Téléchargez le fichier `install-luca.ps1` dans votre dossier **Téléchargements**.
4. Ouvrez PowerShell et saisissez ces commandes :

   ```powershell
   cd $HOME\Downloads
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1
   ```

5. Attendez que le script affiche `is installed`, `is upgraded` ou `is already up to date` (le script affiche ses messages en anglais). Le téléchargement peut prendre quelques minutes.

### Utiliser le script sur un Mac

1. Installez Docker Desktop pour Mac (consultez "Installer Docker Desktop pour Mac").
2. Démarrez Docker Desktop. Attendez que Docker Desktop affiche **Engine running** (le moteur fonctionne).
3. Téléchargez le fichier `install-luca.sh` dans votre dossier **Téléchargements**.
4. Ouvrez l'application Terminal et saisissez cette commande :

   ```bash
   cd ~/Downloads && bash install-luca.sh
   ```

5. Attendez que le script affiche `is installed`, `is upgraded` ou `is already up to date` (le script affiche ses messages en anglais). Le téléchargement peut prendre quelques minutes.

### Après le script

À la première installation, le navigateur ouvre une page de bienvenue. **Enregistrez le lien de cette page dans vos favoris (marque-pages)** : c'est votre moyen d'y revenir. La page a un bouton « Copier le lien ». L'installateur place aussi un raccourci « LUC Analytics » sur votre bureau (et dans le menu Démarrer sous Windows). Le navigateur garde l'accès longtemps, même après sa fermeture.

**Si vous perdez l'accès** (par exemple, vous voyez la page « Clé d'accès requise ») : ouvrez LUC Analytics depuis le raccourci « LUC Analytics » ou depuis le lien de vos favoris. Si vous n'avez ni l'un ni l'autre, relancez l'installateur : il ouvre l'application et réécrit le raccourci.

Le script ouvre l'application dans votre navigateur. Ne donnez pas ce lien à d'autres personnes. Pour lire à nouveau la clé d'accès, consultez "Ouvrir l'application avec la clé d'accès".

Le script garde l'image de la version précédente. Pour supprimer les images plus anciennes lors d'une mise à niveau, ajoutez `-PruneOld` (Windows) ou `--prune-old` (Mac) à la commande. Pour revenir à la version précédente, ajoutez `-Rollback` (Windows) ou `--rollback` (Mac) à la commande.

### Si le script s'arrête avec une erreur

| Message | Cause et action corrective |
| --- | --- |
| `Docker does not run` | Docker Desktop n'a pas démarré. Démarrez Docker Desktop et attendez **Engine running**. Puis refaites l'étape. |
| `checksum mismatch` | Le fichier téléchargé n'est pas correct. Le script n'a pas modifié l'application. Refaites l'étape. |
| `Could not download` | Assurez-vous que votre ordinateur est connecté à internet. Ou utilisez un fichier image que vous avez déjà (consultez la section suivante). |
| `Could not read` | Le script ne peut pas savoir quelle version est la plus récente. Le script n'a pas modifié l'application. Assurez-vous que votre ordinateur est connecté à internet. Puis refaites l'étape. |
| `The download folder changed` | Une nouvelle version est sortie pendant le téléchargement. Le script n'a pas modifié l'application. Refaites l'étape. |
| `docker run failed` | Le port 8000 n'est peut-être pas libre. Ajoutez `-Port 8080` (Windows) ou `--port 8080` (Mac) à la commande. Puis ouvrez l'application à `http://localhost:8080/`. |
| `ROLLED BACK` | La nouvelle version n'a pas démarré. La version plus ancienne fonctionne à nouveau avec vos données. Envoyez la sortie du script à la personne qui vous a donné l'application. |

### Utiliser un fichier image que vous avez déjà

Si votre ordinateur n'est pas connecté à internet, vous pouvez utiliser un fichier image et son fichier de contrôle que vous avez déjà. Le script contrôle le fichier puis fait les mêmes étapes.

Sur Windows :

1. Mettez `install-luca.ps1` dans le dossier qui contient le fichier image et le fichier de contrôle.
2. Faites les étapes 1 à 3 de "Contrôler le fichier image". La commande garde le nom du fichier image dans `$f`.
3. Dans la même fenêtre PowerShell, saisissez cette commande :

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-luca.ps1 -ImageFile $f
   ```


Sur un Mac :

1. Mettez `install-luca.sh`, le fichier image et le fichier de contrôle dans votre dossier **Téléchargements**.
2. Faites les étapes 1 et 2 de "Contrôler le fichier image sur un Mac". La commande garde le nom du fichier image dans `$f`.
3. Dans la même fenêtre Terminal, saisissez cette commande :

   ```bash
   bash install-luca.sh --image-file "$f"
   ```


## Configuration nécessaire

Votre ordinateur portable Windows doit avoir ces éléments :

- Une version 64 bits de Windows 10 ou de Windows 11.

- Un processeur Intel ou AMD, ou un processeur ARM.

- 8 GB de mémoire (RAM) ou plus.

- De l'espace disque libre pour l'image, le fichier image, vos données et les copies de jeux de données que vous téléchargez. L'image peut utiliser jusqu'à 3.5 GB.

- Docker Desktop pour Windows avec le moteur WSL 2.

Vous n'avez pas besoin d'un compte Docker.

## Installer Docker Desktop

1. Téléchargez Docker Desktop pour Windows sur docker.com.
2. Démarrez le programme d'installation.
3. Ne modifiez pas les valeurs par défaut du programme d'installation.
4. Assurez-vous de sélectionner **Use WSL 2 instead of Hyper-V** (utiliser WSL 2 au lieu de Hyper-V).
5. Si le programme d'installation vous demande de redémarrer Windows, redémarrez Windows.
6. Démarrez Docker Desktop.
7. Attendez que Docker Desktop affiche **Engine running** (le moteur fonctionne).
8. Ouvrez PowerShell et saisissez cette commande :

   ```powershell
   docker version
   ```

9. Assurez-vous que la sortie a une partie **Server** (serveur). Si la partie **Server** n'est pas là, le moteur Docker n'a pas démarré.

## Sélectionner la version correcte (amd64 ou arm64)

Vous recevez le fichier image en deux versions. La version doit correspondre au processeur de votre ordinateur portable :

| Version | Processeur | Fichier image | Fichier de contrôle |
| --- | --- | --- | --- |
| amd64 | Intel ou AMD | `luc-analytics-beta-...-amd64.tar.gz` | `luc-analytics-beta-...-amd64.tar.gz.sha256` |
| arm64 | ARM (par exemple, Snapdragon) | `luc-analytics-beta-...-arm64.tar.gz` | `luc-analytics-beta-...-arm64.tar.gz.sha256` |

Dans le nom du fichier, la partie entre `beta-` et la version est le commit, par exemple `105ef19`. Le commit est un code court qui identifie la version de l'application. Vous ne saisissez pas le commit. Les commandes de ce guide le trouvent dans le nom du fichier.

Chaque version a un lien vers son fichier image le plus récent et un lien vers son fichier de contrôle. Téléchargez les deux fichiers de votre version dans le même dossier. Quand l'application fonctionne, vous pouvez télécharger les fichiers depuis l'application : appuyez sur **?** dans la barre supérieure, puis appuyez sur **Téléchargements**. Pour la première installation, demandez les liens à la personne qui vous a donné l'application.

1. Dans PowerShell, saisissez cette commande :

   ```powershell
   $env:PROCESSOR_ARCHITECTURE
   ```

2. Lisez la sortie. Si la sortie est `AMD64`, utilisez la version amd64. Si la sortie est `ARM64`, utilisez la version arm64.
3. Assurez-vous d'avoir le fichier image et le fichier de contrôle de cette version.

**REMARQUE :** Si vous n'avez pas les fichiers de votre version, téléchargez-les avec les liens de votre version (**?** > **Téléchargements** dans l'application). Ou demandez les fichiers à la personne qui vous a donné l'application.

## Contrôler le fichier image

**REMARQUE :** Faites les étapes de cette section et de "Charger l'image" dans la même fenêtre PowerShell. Les commandes gardent le nom du fichier dans `$f`.

1. Ouvrez PowerShell dans le dossier qui contient le fichier image et le fichier de contrôle.
2. Saisissez cette commande. Elle trouve le fichier image pour le processeur de votre ordinateur portable et affiche son nom :

   ```powershell
   $f = (Get-ChildItem ".\luc-analytics-beta-*-$($env:PROCESSOR_ARCHITECTURE.ToLower()).tar.gz" | Sort-Object LastWriteTime | Select-Object -Last 1).Name; $f
   ```

3. Assurez-vous que la sortie est le nom de votre fichier image. Si le dossier contient plus d'un fichier image, la commande utilise le fichier le plus récent.
4. Saisissez cette commande :

   ```powershell
   (Get-FileHash $f -Algorithm SHA256).Hash -eq (Get-Content "$f.sha256").Split(' ')[0]
   ```

5. Lisez la sortie. Si la sortie est `True`, le fichier est correct.

**AVERTISSEMENT :** N'utilisez pas le fichier image si la sortie est `False`. Le fichier est endommagé, ou ce n'est pas le bon fichier. Téléchargez à nouveau le fichier image et le fichier de contrôle.

## Charger l'image

1. Saisissez cette commande :

   ```powershell
   docker load -i $f
   ```

2. La sortie affiche la ligne `Loaded image: luc-analytics:beta-...`.
3. Donnez à l'image le nom court `luc-analytics`. Cette commande prend le commit dans le nom du fichier :

   ```powershell
   docker tag ("luc-analytics:" + ($f -replace '^luc-analytics-(beta-[0-9a-f]+)-.*$','$1')) luc-analytics
   ```

4. Pour voir la version de l'image, saisissez cette commande :

   ```powershell
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Assurez-vous que la sortie (`amd64` ou `arm64`) correspond à la version que vous avez trouvée avant.

Après le chargement de l'image, vous pouvez supprimer le fichier image. Gardez le fichier si vous voulez charger l'image à nouveau.

## Installer sur un Mac

Sur un Mac, faites les étapes de cette section à la place des sections de "Configuration nécessaire" à "Charger l'image". Utilisez l'application Terminal pour toutes les commandes de ce guide. Les commandes `docker` sont les mêmes que dans PowerShell.

### Configuration nécessaire sur un Mac

Votre Mac doit avoir ces éléments :

- Une version de macOS que la version actuelle de Docker Desktop pour Mac prend en charge.

- Une puce Apple (M1 ou plus récente), ou un processeur Intel.

- 8 Go de mémoire (RAM) ou plus.

- De l'espace disque libre pour l'image, le fichier image, vos données et les copies de jeux de données que vous téléchargez. L'image peut utiliser jusqu'à 3,5 Go.

### Installer Docker Desktop pour Mac

1. Trouvez la puce de votre Mac. Ouvrez le menu Apple et sélectionnez **About This Mac** (À propos de ce Mac).
2. Lisez la ligne **Chip** (puce) ou **Processor** (processeur) :
   - Si la ligne commence par `Apple M`, votre Mac a une puce Apple. Utilisez la version arm64 de l'application.
   - Si la ligne contient `Intel`, votre Mac a un processeur Intel. Utilisez la version amd64 de l'application.
3. Téléchargez Docker Desktop pour Mac depuis docker.com. Sélectionnez le téléchargement pour votre puce : puce Apple ou puce Intel.
4. Ouvrez le fichier téléchargé `Docker.dmg`.
5. Déplacez l'icône **Docker** dans le dossier **Applications**.
6. Démarrez Docker depuis le dossier **Applications**.
7. Acceptez les conditions du contrat de service. Ne changez pas les réglages recommandés.
8. Attendez que Docker Desktop affiche **Engine running** (le moteur fonctionne).
9. Ouvrez l'application Terminal. Elle est dans le dossier **Applications > Utilities** (Applications > Utilitaires).
10. Saisissez cette commande :

    ```bash
    docker version
    ```

11. Assurez-vous que la sortie a une partie **Server** (serveur). Si la partie **Server** n'est pas là, le moteur Docker n'a pas démarré.

### Contrôler le fichier image sur un Mac

**REMARQUE :** Faites les étapes de cette section et de "Charger l'image sur un Mac" dans la même fenêtre Terminal. Les commandes gardent le nom du fichier dans `$f`.

Les commandes ci-dessous utilisent le dossier **Downloads** (Téléchargements). Si vos fichiers sont dans un autre dossier, utilisez ce dossier à la place de `~/Downloads`.

1. Saisissez cette commande. Elle trouve le fichier image pour la puce de votre Mac et affiche son nom :

   ```bash
   cd ~/Downloads && a=$(uname -m | sed s/x86_64/amd64/) && f=$(ls -t luc-analytics-beta-*-$a.tar.gz | head -1) && echo $f
   ```

2. Assurez-vous que la sortie est le nom de votre fichier image. Si le dossier contient plus d'un fichier image, la commande utilise le fichier le plus récent.
3. Saisissez cette commande :

   ```bash
   shasum -a 256 -c "$f.sha256"
   ```

4. Lisez la sortie. Si la sortie est le nom du fichier et `OK`, le fichier est correct.

**AVERTISSEMENT :** N'utilisez pas le fichier image si la sortie affiche `FAILED`. Le fichier est endommagé, ou ce n'est pas le bon fichier. Téléchargez à nouveau le fichier image et le fichier de contrôle.

**REMARQUE :** Si la commande de l'étape 1 ne trouve aucun fichier, Safari a peut-être ouvert le fichier après le téléchargement. Alors le dossier contient un fichier `.tar`, pas un fichier `.tar.gz`. Dans Safari, allez dans **Settings > General** (Réglages > Général) et décochez **Open "safe" files after downloading** (ouvrir les fichiers "fiables" après téléchargement). Puis téléchargez à nouveau les fichiers.

### Charger l'image sur un Mac

1. Saisissez cette commande :

   ```bash
   docker load -i "$f"
   ```

2. La sortie affiche la ligne `Loaded image: luc-analytics:beta-...`.
3. Donnez à l'image le nom court `luc-analytics`. Cette commande prend le commit dans le nom du fichier :

   ```bash
   docker tag "luc-analytics:$(echo $f | sed -E 's/^luc-analytics-(beta-[0-9a-f]+)-.*$/\1/')" luc-analytics
   ```

4. Pour voir la version de l'image, saisissez cette commande :

   ```bash
   docker image inspect luc-analytics --format "{{.Architecture}}"
   ```

5. Assurez-vous que la sortie correspond à votre Mac : `arm64` pour une puce Apple, `amd64` pour un processeur Intel.

Puis continuez à "Démarrer le conteneur". Saisissez les mêmes commandes dans Terminal.

### Mémoire sur un Mac

Docker Desktop pour Mac règle la mémoire que Docker peut utiliser. L'application a besoin de 5 Go de mémoire ou plus dans Docker. Pour changer la mémoire, faites ces étapes :

1. Dans Docker Desktop, allez dans **Settings > Resources** (Paramètres > Ressources).
2. Réglez la limite de mémoire sur 5 Go ou plus. Nous recommandons 5 Go à 6 Go sur un Mac avec 8 Go de mémoire.
3. Appuyez sur **Apply & restart** (appliquer et redémarrer).

La section "Réglages de la mémoire" ci-dessous est pour Windows uniquement. La dernière partie de cette section, sur **Paramètres > Mémoire** dans l'application, est aussi correcte sur un Mac.

## Démarrer le conteneur

**REMARQUE :** Assurez-vous que le port 8000 est libre sur votre ordinateur portable. Si le port 8000 n'est pas libre, `docker run` échoue. Pour l'action corrective, consultez [07-troubleshooting.md](07-troubleshooting.md).

1. Saisissez ces commandes :

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   docker logs luc-analytics
   ```

La première commande crée un conteneur avec le nom `luc-analytics`. Seuls les programmes de votre ordinateur portable peuvent s'y connecter, sur le port 8000. Le conteneur garde toutes ses données dans un volume Docker avec le nom `luc-analytics-data`.

Après environ 40 secondes, la page **Containers** (conteneurs) de Docker Desktop affiche le conteneur comme sain (healthy).

### Le fichier de configuration

Au premier démarrage, le conteneur crée le fichier de configuration `/data/config.yaml` dans le volume. Il copie le fichier `config.example.yaml` de l'image, avec deux modifications :

- Les téléversements de listes sont activés.

- Vous pouvez télécharger des copies de jeux de données dans le dossier `/data/datasets`.

Le fichier copié active aussi le fond de carte Copernicus (CDSE). Le fond de carte CDSE a aussi besoin d'un ID d'instance. Pour l'ID d'instance, consultez [06-settings.md](06-settings.md).

Le conteneur crée ce fichier uniquement au premier démarrage. Si le fichier `/data/config.yaml` existe, le conteneur ne le modifie pas.

## Ouvrir l'application avec la clé d'accès

L'application n'a pas de comptes d'utilisateur. L'application utilise une clé d'accès pour que d'autres personnes ne puissent pas l'utiliser. L'application crée sa clé d'accès au premier démarrage et la garde dans le volume, dans le fichier `/data/state/access-key`. L'image ne contient pas de clé d'accès.

**AVERTISSEMENT :** Ne donnez pas le lien avec la clé d'accès à d'autres personnes. Une personne qui a le lien peut utiliser l'application et votre identifiant AWS.

1. Dans la sortie de `docker logs luc-analytics`, trouvez cette ligne :

   ```text
   serve: open http://localhost:8000/?access_key=... (once per browser).
   ```

2. Copiez le lien complet de cette ligne.
3. Collez le lien dans la barre d'adresse de votre navigateur.

L'application garde la clé dans un cookie du navigateur. Ensuite, la barre d'adresse affiche `http://localhost:8000/`. Faites ces étapes une fois dans chaque navigateur que vous utilisez.

Le journal affiche le lien uniquement au premier démarrage. Pour lire la clé d'accès à nouveau (par exemple, pour un nouveau navigateur), faites ces étapes :

1. Assurez-vous que le conteneur fonctionne.
2. Saisissez cette commande :

   ```powershell
   docker exec luc-analytics cat /data/state/access-key
   ```

3. Ouvrez `http://localhost:8000/?access_key=<key>` dans votre navigateur. Utilisez la clé de l'étape 2 à la place de `<key>`.

## Saisir votre clé AWS

1. Allez dans **Paramètres > Identifiants**.
2. Dans la carte **AWS (jeux de données S3)**, saisissez l'**ID de clé d'accès** et la **Clé d'accès secrète**.
3. Appuyez sur **Vérifier les identifiants**.
4. Assurez-vous que la ligne de résultat indique que la clé est valide.
5. Appuyez sur **Enregistrer**.

Les 6 principaux jeux de données sont lus en ligne chez WRI jusqu'à ce que vous les modifiiez.

## Arrêter et démarrer l'application

1. Pour arrêter l'application, saisissez cette commande :

   ```powershell
   docker stop luc-analytics
   ```

2. Pour démarrer l'application à nouveau, saisissez cette commande :

   ```powershell
   docker start luc-analytics
   ```

Vous pouvez aussi utiliser les boutons d'arrêt et de démarrage de la page **Containers** de Docker Desktop. Quand vous arrêtez l'application, vous gardez toutes vos données. La clé d'accès ne change pas, donc le navigateur ne la demande pas à nouveau.

## Démarrer l'application après un redémarrage de l'ordinateur portable

Le conteneur ne démarre pas automatiquement après un redémarrage de Windows ou de macOS. Faites ces étapes :

1. Démarrez Docker Desktop.
2. Attendez que Docker Desktop affiche **Engine running**.
3. Saisissez cette commande :

   ```powershell
   docker start luc-analytics
   ```

Si vous voulez que le conteneur démarre chaque fois que le moteur Docker démarre, saisissez cette commande une fois :

```powershell
docker update --restart unless-stopped luc-analytics
```

Pour cela, Docker Desktop doit aussi démarrer quand vous ouvrez une session sur votre ordinateur. Vous réglez cela dans les paramètres de Docker Desktop.

## Mettre à niveau vers une nouvelle image

Pour mettre à niveau avec une seule commande, refaites les étapes de "Installer ou mettre à niveau avec une seule commande". Le script écrit la sauvegarde pour vous. Si vous ne pouvez pas utiliser le script, faites les étapes de cette section.

Toutes vos données sont dans le volume `luc-analytics-data`. Une mise à niveau garde le volume, donc vous gardez vos listes, vos résultats, vos identifiants et votre clé d'accès. Le journal n'affiche pas de nouveau lien après la mise à niveau.

À son premier démarrage, une nouvelle version peut modifier la base de données des résultats. Une version plus ancienne ne peut peut-être pas lire la base de données modifiée. Donc, la sauvegarde est le seul moyen de revenir à la version plus ancienne.

**AVERTISSEMENT :** Faites une sauvegarde du volume avant la mise à niveau. Si vous n'avez pas de sauvegarde, vous ne pouvez pas revenir à la version plus ancienne.

1. Lisez le journal des modifications (changelog) de la nouvelle version.
2. Arrêtez le conteneur :

   ```powershell
   docker stop luc-analytics
   ```

3. Ouvrez PowerShell (sur un Mac, Terminal) dans le dossier où vous voulez garder la sauvegarde.

   **AVERTISSEMENT :** Gardez le fichier de sauvegarde privé. Il contient la clé d'accès, le coffre chiffré des identifiants et la clé de ce coffre.

4. Écrivez le fichier de sauvegarde dans ce dossier :

   ```powershell
   docker run --rm --user 0 --entrypoint tar -v luc-analytics-data:/data -v "${PWD}:/backup" luc-analytics -C /data -czf /backup/luc-analytics-data-backup.tgz .
   ```

5. Assurez-vous que le fichier `luc-analytics-data-backup.tgz` est dans le dossier.
6. Faites à nouveau les étapes de "Contrôler le fichier image" avec le nouveau fichier image. Sur un Mac, faites les étapes de "Contrôler le fichier image sur un Mac".
7. Faites à nouveau les étapes de "Charger l'image" dans la même fenêtre. Sur un Mac, faites les étapes de "Charger l'image sur un Mac".
8. Supprimez l'ancien conteneur. Cette commande ne supprime pas le volume :

   ```powershell
   docker rm luc-analytics
   ```

9. Créez un nouveau conteneur sur le même volume :

   ```powershell
   docker run -d --name luc-analytics -p 127.0.0.1:8000:8000 -v luc-analytics-data:/data luc-analytics
   ```

### Le fichier de configuration après une mise à niveau

La mise à niveau ne modifie pas votre fichier `/data/config.yaml`. La nouvelle image ne copie pas son nouveau `config.example.yaml` dans le volume. Cela a ces conséquences :

- Un réglage qui est dans votre fichier garde son ancienne valeur. Une nouvelle valeur par défaut de la nouvelle version ne la remplace pas.

- Un réglage qui n'est pas dans votre fichier reçoit la valeur intégrée au programme. Cette valeur peut être différente de la valeur du nouveau `config.example.yaml`.

Donc, une nouvelle valeur par défaut n'entre pas dans une installation que vous mettez à niveau. Pour utiliser une nouvelle valeur par défaut, modifiez le réglage dans `/data/config.yaml` et redémarrez le conteneur. Si le réglage a la marque [live] dans `config.example.yaml`, vous pouvez aussi le modifier sur la page **Paramètres**. Le journal des modifications vous informe des nouveaux réglages. Pour le fichier de configuration, consultez [06-settings.md](06-settings.md).

## Supprimer l'application et ses données

**AVERTISSEMENT :** Faites une sauvegarde avant de supprimer le volume (consultez "Mettre à niveau vers une nouvelle image", étapes 2 à 5). Quand vous supprimez le volume, vous supprimez toutes les listes, tous les résultats, les identifiants enregistrés, la clé d'accès et toutes les copies de jeux de données téléchargées. Vous ne pouvez pas les récupérer.

1. Supprimez le conteneur. Les données restent dans le volume :

   ```powershell
   docker rm -f luc-analytics
   ```

2. Supprimez le volume. Cette commande supprime toutes vos données :

   ```powershell
   docker volume rm luc-analytics-data
   ```

3. Supprimez l'image. Cette commande supprime l'image avec tous ses noms :

   ```powershell
   docker image rm -f $(docker image inspect luc-analytics --format "{{.Id}}")
   ```

Pour supprimer Docker Desktop, allez dans **Settings > Apps** (Paramètres > Applications) dans Windows. Sur un Mac, utilisez la procédure de désinstallation de la documentation de Docker Desktop.

## Réglages de la mémoire

Avec le moteur WSL 2, Docker peut utiliser une partie de la mémoire de votre ordinateur portable. Par défaut, cette partie est environ la moitié de la mémoire. Pour voir la mémoire que Docker peut utiliser, saisissez cette commande :

```powershell
docker info --format "{{.MemTotal}}"
```

La sortie est en octets.

L'application n'utilise pas toute la mémoire. Elle laisse libres 3 GB ou 10% de la mémoire, la plus grande des deux valeurs. Le minimum recommandé pour l'application est 2 GB. Donc, Docker doit avoir 5 GB de mémoire ou plus. Nous vous recommandons de donner 5 GB à 6 GB à Docker sur un ordinateur portable avec 8 GB de mémoire.

Pour modifier la mémoire que Docker peut utiliser, faites ces étapes :

1. Si le fichier `C:\Users\<your user name>\.wslconfig` n'existe pas, créez-le.
2. Ouvrez le fichier dans un éditeur de texte.
3. Écrivez ces lignes dans le fichier :

   ```text
   [wsl2]
   memory=6GB
   ```

4. Enregistrez le fichier.
5. Quittez Docker Desktop.
6. Saisissez cette commande dans PowerShell :

   ```powershell
   wsl --shutdown
   ```

7. Démarrez Docker Desktop.

Dans Docker Desktop, l'application ne trouve généralement pas la limite de mémoire. Dans ce cas, l'application vous demande la limite. Faites ces étapes :

1. Dans l'application, allez dans **Paramètres > Mémoire**.
2. Dans **Limite de mémoire de l'hôte / VM (Go)**, saisissez la mémoire que Docker a.

**REMARQUE :** Fermez les autres grands programmes pendant que l'application fait une analyse. Ces programmes utilisent de la mémoire dont l'application a peut-être besoin.

## Si l'application ne répond pas

1. Pour voir les messages de l'application, saisissez cette commande :

   ```powershell
   docker logs luc-analytics
   ```

2. Pour voir si le conteneur fonctionne, saisissez cette commande :

   ```powershell
   docker ps -a
   ```

3. Si Docker Desktop n'affiche pas **Engine running**, faites ces étapes :
   1. Quittez Docker Desktop.
   2. Saisissez `wsl --shutdown` dans PowerShell.
   3. Démarrez Docker Desktop à nouveau.

Pour d'autres problèmes et leurs actions correctives, consultez [07-troubleshooting.md](07-troubleshooting.md).

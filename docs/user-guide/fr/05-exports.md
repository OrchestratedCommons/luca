<!-- SPDX-License-Identifier: Apache-2.0 -->

# Exports

Cette page vous indique comment obtenir des données et des rapports hors de LUC Analytics (LUCA), et quand chaque export n'est pas disponible.

Dans cette page, une commande ou une étiquette de l'application est en **gras**. Un message de l'application est entre "guillemets droits".

## Résumé des exports

| Export | Emplacement de la commande | Format | Nom du fichier |
| --- | --- | --- | --- |
| Résultats de la liste, post-2020 | Le menu **⋯** de la liste sur la page des listes, élément **Exporter** | CSV | `<list name> - post2020.csv` |
| Résultats de la liste, post-2020 | L'onglet **ÉVALUATION DU RISQUE POST-2020** d'une liste, bouton **⬇ Télécharger le CSV** | CSV | `<list name> - post2020.csv` |
| Résultats de la liste, alertes | L'onglet **ALERTES DE PERTURBATION RÉCENTES** d'une liste, bouton **⬇ Télécharger le CSV** | CSV | `<list name> - alerts.csv` |
| Résultats de la liste, facteurs d'émissions | Le menu **⋯** de la liste sur la page des listes, élément **Télécharger les facteurs d'émissions (CSV)** | CSV | `<list name> - ef.csv` |
| Résultats de la liste, facteurs d'émissions | L'onglet **FACTEUR D'ÉMISSIONS** d'une liste, bouton **⬇ Télécharger le CSV** | CSV | `<list name> - ef-<year>.csv` |
| Un emplacement | Le panneau **Détails de l'emplacement**, bouton **⬇ Télécharger le CSV** | CSV | `<list name> - location <id> detail.csv` |
| Rapport d'un emplacement | Le panneau **Détails de l'emplacement**, bouton **Télécharger le PDF** | PDF | `location-<id>-report.pdf`, `location-<id>-post2020-alerts-report.pdf` ou `location-<id>-ef-report.pdf` |
| Données utilisées | Avec chaque export CSV, comme deuxième fichier | CSV | `<CSV name>.data-used.csv` |
| Configuration de carte | Une carte, panneau **Configuration**, bouton **Télécharger une copie** | `.mpky` (JSON) | Le nom de la configuration, par exemple `mapkey_0001.mpky` |

Si le nom de la liste ne donne pas de nom de fichier utilisable, l'application utilise l'ID de la liste, par exemple `list-<list id>-post2020.csv` ou `location-<id>-detail.csv`. L'application remplace les caractères que Windows, macOS ou Linux n'acceptent pas dans un nom de fichier.

## Quand un export est disponible

Le navigateur et le serveur font chacun un contrôle avant un export. Les deux contrôles utilisent la même règle :

- Un export d'une liste complète est disponible uniquement quand l'analyse de la liste est complète.

- Un export d'un emplacement est disponible uniquement quand l'analyse de cet emplacement est terminée.

| Export | Condition nécessaire |
| --- | --- |
| CSV de la liste et son fichier des données utilisées (**Exporter** et les deux boutons **⬇ Télécharger le CSV**) | Le statut de la liste est complet. Avant cela, l'info-bulle affiche "L'export CSV sera disponible une fois l'analyse de cette liste terminée." |
| CSV de l'emplacement et son fichier des données utilisées | Chaque analyse de la liste est terminée pour cet emplacement. |
| CSV des facteurs d'émissions et son fichier des données utilisées (élément de menu **Télécharger les facteurs d'émissions (CSV)** et le bouton de l'onglet **FACTEUR D'ÉMISSIONS**) | Le statut de la liste est complet, et aucun emplacement de la liste ne traite encore ses facteurs d'émissions. Avant cela, le bouton n'est pas disponible et l'info-bulle affiche le même texte. |
| PDF de l'emplacement | L'analyse post-2020 de cet emplacement est terminée. La carte doit aussi être prête pour la capture. Si la liste a des facteurs d'émissions, l'analyse des émissions de cet emplacement doit aussi être terminée pour un rapport qui contient les facteurs d'émissions. Avant cela, les éléments de menu **Un rapport - toutes les analyses** et **Rapport FE** ne sont pas disponibles. Dans le panneau ouvert à partir de l'onglet **FACTEUR D'ÉMISSIONS**, vous pouvez aussi obtenir le rapport FE quand seule l'analyse des émissions est terminée. |

Voici les résultats des contrôles :

- Vous ne pouvez pas exporter le CSV d'une liste qui n'est pas complète. Une liste avec l'étiquette **Incomplète** (par exemple, après **Arrêter et valider**) reste dans cette condition. Pour une telle liste, exportez chaque emplacement terminé.

- Vous pouvez télécharger le CSV ou le PDF d'un emplacement terminé. Les autres emplacements de la liste n'ont pas besoin d'être terminés.

- Le PDF d'un emplacement d'une liste qui n'est pas complète a une remarque, par exemple "Rapport généré à partir d'une liste partiellement analysée — 40/50 emplacements analysés (80%)". Si l'application ne peut pas compter les emplacements, la remarque est "Rapport généré à partir d'une liste partiellement analysée — nombre d'emplacements analysés non confirmé".

- L'application n'écrit pas de zéro à la place d'une valeur qu'elle n'a pas calculée. Il n'y a pas de dérogation pour ces contrôles.

Si le serveur refuse un export, l'application affiche un de ces messages :

- "Export indisponible — aucun emplacement de cette liste n'a encore été analysé, il n'y a donc rien à exporter."

- "L'export CSV sera disponible une fois l'analyse de cette liste terminée."

- "Export indisponible — l’analyse de cet emplacement n’est pas terminée. L’export sera disponible une fois que toutes ses analyses seront terminées."

- "Export PDF indisponible — aucun emplacement n'a encore été analysé pour cette liste."

Pour plus d'informations sur les états d'analyse, consultez [03-analysis-and-results.md](03-analysis-and-results.md).

## Exporter les résultats d'une liste en CSV

Vous pouvez démarrer l'export post-2020 depuis la page des listes ou depuis la liste. Les deux commandes donnent le même fichier.

Depuis la page des listes :

1. Allez sur la page des listes (**Listes**).
2. Sur la ligne de la liste, appuyez sur **⋯**.
3. Sélectionnez **Exporter**.

Depuis la liste :

1. Ouvrez la liste.
2. Sélectionnez l'onglet **ÉVALUATION DU RISQUE POST-2020** ou l'onglet **ALERTES DE PERTURBATION RÉCENTES**.
3. Si vous utilisez l'onglet des alertes, réglez les dates des alertes sur la puce de date **Alertes**. Le CSV utilise les mêmes dates.
4. Appuyez sur **⬇ Télécharger le CSV**.

Le navigateur télécharge deux fichiers : le CSV et son fichier des données utilisées. Pour le fichier des données utilisées, consultez "Le fichier des données utilisées" plus bas.

### Contenu du CSV post-2020

Le CSV a une ligne pour chaque emplacement. Les colonnes sont :

- L'identité de l'emplacement : `location_id`, `location_name`, `load_order`, `status`, `centroid_lat`, `centroid_lon`.

- La date d'analyse et la version du jeu de données : `post2020_analysis_date`, `post2020_dataset_version`.

- Les superficies en hectares : `total_area_ha`, `sbtn_area_ha`, `jrc_area_ha`, et les indicateurs `sbtn_flag` et `jrc_flag`.

- La perte après 2020 pour chaque carte de forêt de référence : `sbtn_loss_ha_post2020`, `jrc_loss_ha_post2020`. Il y a aussi une colonne pour chaque année de perte, par exemple `sbtn_loss_ha_2021`.

- Les facteurs de perte du couvert arboré : une colonne `driver_<name>_ha` pour chaque facteur. Ensuite `dominant_driver`, `dominant_share`, `dominant_is_mixed` et `dominant_is_none`.

- Les erreurs : `error_code`, `error_number` et `explanation`. Le numéro de `error_number` est le numéro standard de l’erreur, et l’explication commence par ce numéro, dans la langue de l’export. Pour la signification de chaque numéro et l’action qui le corrige, consultez [07-troubleshooting.md](07-troubleshooting.md#codes-derreur), section "Codes d’erreur".

- L'état : `finished_state`, `list_status`, `list_locations_computed`, `list_locations_total`.

La colonne des terres autochtones (`indig_area`) que le script de WRI ajoute pour les utilisateurs ayant
accès aux données privées de WRI n'est pas fournie.

### Contenu du CSV des facteurs d'émissions

Le CSV des facteurs d'émissions a une ligne pour chaque emplacement, pour une année de référence. L'élément de menu donne la dernière année. Le bouton de l'onglet **FACTEUR D'ÉMISSIONS** donne l'année que vous avez sélectionnée dans **Année de référence**. Le fichier a les mêmes colonnes d'identité, d'erreur et d'état que le CSV post-2020. Il a aussi ces colonnes :

- La date d'analyse et la version de l'ensemble de données : `ef_analysis_date`, `ef_dataset_version`.

- La superficie en hectares : `total_area_ha`.

- L'année et la culture : `reporting_year`, `commodity`, `commodity_code`.

- Le rendement et la quantité produite : `yield_kg_ha`, `production_Mg`.

- Les facteurs : `ef_total_MgCO2e_per_Mg_production`, `ef_co2_MgCO2e_per_Mg_production`, `ef_ch4_MgCO2e_per_Mg_production` et `ef_n2o_MgCO2e_per_Mg_production`.

Un emplacement sans rendement a des cellules vides pour la quantité produite et les facteurs. Sa colonne `explanation` affiche, par exemple : « Aucun rendement pour 2025 : ajoutez-en un pour calculer le facteur d'émissions. » Le fichier n'a pas de ligne pour le total de la liste. Chaque facteur est pour un emplacement.

### Contenu du CSV des alertes

Le CSV des alertes a une ligne pour chaque emplacement. Il a les mêmes colonnes d'identité, de superficie, d'erreur et d'état que le CSV post-2020. Il a aussi ces colonnes : `alerts_analysis_date`, `alerts_dataset_version`, `alert_area_ha`, `alert_sbtn_area_ha`, `alert_jrc_area_ha`, `window_start` et `window_end`. Les deux colonnes de fenêtre affichent les dates des alertes que le fichier compte.

## Exporter un emplacement en CSV

1. Ouvrez la liste.
2. Sur la ligne de l'emplacement, appuyez sur **DÉTAILS**. Le panneau **Détails de l'emplacement** s'ouvre.
3. Appuyez sur **⬇ Télécharger le CSV**.

Le CSV a une ligne. Il contient les colonnes d'identité, de superficie, de perte et de facteurs du CSV post-2020, et les colonnes d'alertes du CSV des alertes. Il contient aussi la colonne `annotation`, qui est votre remarque sur l'emplacement. Si la liste a des facteurs d'émissions, le CSV a aussi la colonne `ef_total_area_ha`. Pour chaque année de référence, il a les colonnes `yield_kg_ha_<year>`, `production_Mg_<year>`, `ef_total_MgCO2e_per_Mg_production_<year>` et les trois colonnes des gaz pour cette année. Le navigateur télécharge aussi le fichier des données utilisées pour cet emplacement.

## Télécharger un rapport PDF d'un emplacement

1. Ouvrez la liste.
2. Sur la ligne de l'emplacement, appuyez sur **DÉTAILS**.
3. Attendez que la carte du panneau **Détails de l'emplacement** soit entièrement dessinée.
4. Appuyez sur **Télécharger le PDF**.
5. Si la liste a des facteurs d'émissions, un menu s'ouvre. Appuyez sur un de ces éléments :
   - **Un rapport - toutes les analyses** : un PDF avec toutes les analyses de l'emplacement (`location-<id>-report.pdf`).
   - **Rapport Post-2020 et Alertes** : uniquement les parties post-2020 et alertes (`location-<id>-post2020-alerts-report.pdf`).
   - **Rapport FE** : uniquement les facteurs d'émissions (`location-<id>-ef-report.pdf`).

Si l'analyse des émissions de l'emplacement n'est pas terminée, **Un rapport - toutes les analyses** et **Rapport FE** ne sont pas disponibles. Si vous ouvrez le panneau à partir de l'onglet **FACTEUR D'ÉMISSIONS** et que seule l'analyse des émissions est terminée, **Télécharger le PDF** fait le rapport FE.

Pendant que l'application fait le PDF, la carte affiche "Préparation du rapport...". Avant de faire le PDF, l'application attend les tuiles du fond de carte et les couches d'analyse. Si elles ne sont pas prêtes, l'application ne fait pas le fichier. Elle affiche un message qui vous indique la cause. Par exemple : "Export PDF indisponible — en attente de : le chargement des tuiles du fond de carte (6 sur 9 chargées). Veuillez patienter et réessayer." Si l'analyse des émissions n'est pas terminée, le message est "Facteurs d'émission est encore en cours de traitement pour cet emplacement."

Le PDF est au format paysage. Le rapport de toutes les analyses contient ces éléments :

1. Un titre : le nom et l'ID de l'emplacement.
2. Une remarque, uniquement si la liste n'est pas complète. La remarque donne le nombre d'emplacements terminés. Consultez "Quand un export est disponible" plus haut.
3. Deux images de carte : "Limite sur fond de carte" et "Limite + couches d’analyse actives sur fond de carte".
4. "Paramètres des couches utilisés pour ces images". Cette partie donne la couleur et l'opacité de chaque couche, les années de perte, les dates des alertes et la résolution de la carte.
5. Les détails de l'emplacement : le nom, la superficie et vos remarques.
6. Le tableau de la perte de forêt pour chaque année, pour la carte de forêt SBTN et la carte de forêt JRC.
7. Les alertes, si la liste a l'analyse des alertes.
8. Les facteurs de perte du couvert arboré, sous forme de graphique circulaire avec une légende. S'il n'y a pas de données de facteurs, le PDF l'indique.
9. Les facteurs d'émissions, uniquement si la liste a des facteurs d'émissions. Avant cette page, une page affiche deux images de carte du groupe de cartes **FE**, avec la couche **Fenêtre de pixels de rétrospective FE** et sa légende. Le titre est « Facteurs d'émissions (changement direct d'affectation des terres) ». La ligne d'unité affiche « t CO2e / t ». Un tableau affiche une ligne pour chaque année de référence, avec les colonnes **Année de référence**, **Total (somme des gaz)**, CO2, CH4 et N2O. Une ligne donne le nom, le produit de base, la superficie, le rendement et la quantité produite de la dernière année. Une remarque vous indique la méthode. Une année sans rendement affiche « Rendement requis » à la place des nombres.
10. "Données utilisées" : les jeux de données et leurs versions. Si le rapport a les facteurs d'émissions, une deuxième partie "Données utilisées" donne les jeux de données de l'analyse des émissions.
11. "Comment citer les données" : le texte d'attribution.

Le **Rapport Post-2020 et Alertes** contient les éléments 1 à 8, 10 et 11, sans les facteurs d'émissions.

Le **Rapport FE** contient ces éléments :

1. Un titre : le nom et l'ID de l'emplacement, et la remarque si la liste n'est pas complète.
2. Deux images de carte du groupe de cartes **FE** et la légende de la couche **Fenêtre de pixels de rétrospective FE**.
3. Les facteurs d'émissions, comme dans l'élément 9 ci-dessus.
4. "Données utilisées" : uniquement les jeux de données de l'analyse des émissions.
5. "Comment citer les données" : le texte d'attribution.

Le rapport FE n'a pas les détails de l'emplacement, la perte de forêt, les alertes et les facteurs de perte.

**REMARQUE :** Les images de carte peuvent être plus grandes qu'à l'écran. Le PDF vous indique alors l'échelle, par exemple "Panneaux cartographiques mis à l'échelle ×2.00 par rapport à la résolution à l'écran pour ce rapport."

Pour les commandes de la carte qui modifient les images, consultez [04-maps.md](04-maps.md).

## Le fichier des données utilisées

Chaque export CSV a un deuxième fichier. Son nom est le nom du CSV avec `.data-used.csv` à la place de `.csv`. Il contient une ligne pour chaque jeu de données source, avec ces colonnes : `dataset`, `version_id`, `date`, `date_kind`, `local_or_s3`, `profile`, `currency_at_run`, `hash`, `location`.

Le fichier des données utilisées est écrit de la même manière que le CSV qu'il accompagne : UTF-8 avec une marque d'ordre des octets, les lignes se terminent par CR LF, et le séparateur est celui du CSV (`;` dans la forme point-virgule). Lisez-le avec `encoding="utf-8-sig"` (ou `utf-8-sig` dans pandas) pour que la marque ne fasse pas partie du nom de la première colonne.

Si l'analyse a eu lieu avant que l'application n'enregistre le millésime (les dates des jeux de données et le profil), le fichier a quand même une ligne pour chaque jeu de données source, avec la version, la date, le type de date, local ou S3, l'empreinte et l'emplacement que l'exécution a enregistrés. Là où l'exécution n'a enregistré aucune date, la ligne indique `date non enregistrée` ; la colonne du profil indique `aucun`.

Le fichier des données utilisées du CSV des facteurs d'émissions nomme uniquement les jeux de données que l'analyse des émissions lit : `pixel_area`, `filtered_tcl_year`, `emis_co2`, `emis_ch4` et `emis_n2o`. Il ne nomme pas Forêts naturelles SBTN et Couvert forestier mondial JRC 2020.

Le fichier a une ligne avec le texte `millésime non enregistré` uniquement quand l'exécution n'a enregistré aucun jeu de données (par exemple la liste de démonstration).

Le CSV peut se télécharger alors que le fichier des données utilisées ne se télécharge pas. L'application affiche alors "Le CSV a été téléchargé, mais son fichier annexe « Données utilisées » (les dates des jeux de données sources) n’a pas pu être téléchargé." Appuyez à nouveau sur le bouton pour obtenir les deux fichiers.

## Format des fichiers CSV

- Le texte est en UTF-8 avec une marque d'ordre des octets (BOM). Les lignes se terminent par CR LF.

- La première ligne est un en-tête lisible par une machine (consultez "Lire ce fichier dans un programme" plus bas). Après elle viennent les lignes d'attribution. La ligne d'en-tête du tableau vient après elles.

- Les lignes d'attribution sont des lignes de commentaire : chacune commence par `# `. Chaque ligne est écrite comme UNE cellule entre guillemets, dans les deux formes du tableau et pour chaque ligne, même une ligne qui ne contient pas de séparateur. Ainsi, un tableur garde chaque ligne dans la colonne A, et un programme qui lit le fichier avec l'un ou l'autre séparateur obtient un seul champ par ligne de commentaire. Une citation contient des virgules (les listes d'auteurs), et sans les guillemets un tableur la diviserait en plusieurs cellules au-dessus du tableau. Le texte de la citation lui-même ne change pas. La hiérarchie est indiquée par l'indentation : un jeu de données est une ligne de titre avec son nom et sa licence, et ses citations suivent avec deux espaces devant (le nom d'un composant et sa citation partagent la ligne, par exemple `#   GLAD-L: Hansen, M.C., ...`).

- Les nombres n'ont pas de séparateur des milliers. Les superficies ont au maximum 4 décimales.

- Une cellule est vide quand l'application n'a pas de valeur pour elle, par exemple pour un emplacement avec une erreur. L'application n'écrit pas de zéro à la place d'une valeur qu'elle n'a pas calculée.

**REMARQUE :** Si une cellule de texte commence par `=`, `+`, `-`, `@` ou une tabulation, l'application met `'` avant le texte. Ainsi, un tableur ne lit pas le texte comme une formule.

### Virgule ou point-virgule

Un tableur dans une région qui écrit une virgule décimale (par exemple pt-BR, es-CO ou fr) attend `;` entre les valeurs et `,` dans les nombres. L'application écrit deux formes du même tableau :

| Forme | Séparateur | Marque décimale | Exemple |
| --- | --- | --- | --- |
| Virgule (par défaut) | `,` | `.` | `3043.26` |
| Point-virgule | `;` | `,` | `3043,26` |

Dans **Paramètres**, dans **CSV pour tableurs**, choisissez **Automatique**, **Virgule + point décimal** ou **Point-virgule + virgule décimale**. **Automatique** suit les paramètres régionaux de votre navigateur, pas la langue de l'application : un navigateur réglé sur une région à virgule décimale obtient la forme point-virgule, et un navigateur réglé sur le Mexique (un point décimal) garde la forme virgule.

L'en-tête machine de chaque fichier indique la forme que le fichier utilise, donc un programme n'a pas besoin de la connaître. La commande `luc-analytics export --csv-format semicolon` écrit la forme point-virgule, et l'API accepte `?csv_format=semicolon` sur les trois routes d'export.

### Les colonnes de version des jeux de données

Les colonnes `post2020_dataset_version`, `alerts_dataset_version` et `ef_dataset_version` contiennent un court tampon, par exemple :

```
recorded=2026-10-20T05:36:26Z | data-used: tcl_year=v5 | jrc_area=v4
```

Chaque paire `<dataset>=<version_id>` nomme exactement une ligne du fichier des données utilisées qui accompagne l'export (consultez "Le fichier des données utilisées" plus haut) : faites correspondre la paire avec les colonnes `dataset` et `version_id` de ce fichier. La déclaration complète — la date, le type de date, local ou S3, le profil, l'actualité au moment de l'exécution, l'empreinte et l'emplacement — est uniquement dans le fichier des données utilisées, donc le même texte n'est pas répété dans chaque ligne du tableau. Le tampon de `ef_dataset_version` nomme uniquement les jeux de données de l'analyse des émissions.

Une exécution que l'application a enregistrée avant que le millésime soit conservé écrit le même tampon, sans rien après `recorded=` :

```
recorded= | data-used: tcl_year=v5 | jrc_area=v4
```

La version, la date, le type de date, local ou S3, l'empreinte et l'emplacement de cette exécution sont dans les lignes du fichier des données utilisées, comme décrit plus haut.

## Lire ce fichier dans un programme

N'indiquez pas à votre programme d'ignorer les lignes qui commencent par `#`. Le guillemet vient en premier dans ces lignes, donc un lecteur qui cherche un `#` au début (par exemple `pandas.read_csv(..., comment="#")`) ne les ignore pas et lit les citations comme des lignes de données.

Lisez plutôt la première ligne. C'est une ligne de commentaire écrite comme une seule cellule entre guillemets, et elle donne le nombre de lignes à ignorer ainsi que le séparateur et la marque décimale du fichier :

```
# luc-analytics-csv | format=1 | preamble=12 | delimiter=',' | decimal='.' | lang=en
```

`preamble` compte les lignes du début à ignorer, y compris cette ligne d'en-tête. Ainsi, l'en-tête des colonnes est la première ligne après les lignes ignorées. Sa valeur dépend de l'analyse : plus de jeux de données (et plus de composants d'alertes) ajoutent des lignes.

Les valeurs sont séparées par ` | `, et `delimiter` et `decimal` sont entre guillemets, car les valeurs elles-mêmes sont des signes de ponctuation. Un fichier exporté par une version antérieure a les mêmes clés séparées par des espaces et sans guillemets ; les extraits ci-dessous lisent la nouvelle forme (le lecteur de l'application, `csv_format.read_export`, lit les deux).

Avec le module `csv` de Python :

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

Avec pandas :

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

Dans les deux extraits, `path` est le chemin du fichier CSV. `fields["delimiter"]` et `fields["decimal"]` sont les deux valeurs que le fichier déclare, donc le même code lit la forme virgule et la forme point-virgule.

## Attribution et licences

Les "Conditions d'utilisation spéciales du WRI pour GNW Self-Hosted Monitoring" s'appliquent aux données. Vous devez attribuer les données quand vous partagez un résultat. Vous ne devez pas suggérer que le WRI vous soutient, vous parraine, vous certifie ou vous approuve, ou soutient, parraine, certifie ou approuve votre utilisation des données.

L'application ajoute le texte d'attribution à chaque export CSV et à chaque rapport PDF. Ce texte est dans la langue de l'application. Il a ces parties :

1. La citation GNW, avec la date d'accès : "Global Nature Watch. [année]. World Resources Institute. Consulté le [date]." La date d'accès est la date à laquelle la dernière exécution de la liste s'est terminée.
2. La citation de chaque jeu de données que l'export utilise, avec sa licence.
3. "Calculé avec LUC Analytics, un projet indépendant, selon des méthodes adaptées des scripts publiés par le WRI (post2020.py, GNW Self-Hosted Monitoring). Le WRI ne cautionne ni ce projet ni ses résultats."
4. "L'utilisation de ces données est soumise aux Conditions d'utilisation spéciales du WRI pour GNW Self-Hosted Monitoring : https://www.wri.org/about/legal/gnw-shm-tos"

Les jeux de données de chaque export sont :

| Export | Jeux de données |
| --- | --- |
| CSV post-2020 | Perte de couvert arboré, Forêts naturelles SBTN, Couvert forestier mondial JRC 2020, Causes dominantes de la perte forestière |
| CSV des alertes | Alertes de perturbation intégrées mondiales, Forêts naturelles SBTN, Couvert forestier mondial JRC 2020 |
| CSV des facteurs d'émissions | Perte de couvert arboré, Émissions brutes (modèle de flux de carbone forestier) |
| CSV de l'emplacement et PDF de l'emplacement | Les cinq jeux de données ci-dessus. Pour une liste qui a des facteurs d'émissions, aussi Émissions brutes (modèle de flux de carbone forestier). |
| Rapport FE (PDF) | Perte de couvert arboré, Émissions brutes (modèle de flux de carbone forestier) |

Les licences sont :

| Licence | Jeux de données |
| --- | --- |
| CC BY 4.0 | Perte de couvert arboré, Forêts naturelles SBTN, Causes dominantes de la perte forestière, Alertes de perturbation intégrées mondiales, Émissions brutes (modèle de flux de carbone forestier) |
| Gratuit, sans restriction d'utilisation (règlement Copernicus de la Commission européenne) | Couvert forestier mondial JRC 2020 |

Pour une liste avec des données de démonstration synthétiques, le texte d'attribution est différent. Il indique "Données de démonstration synthétiques générées par LUC Analytics. Aucun jeu de données du WRI n'a été lu pour ces chiffres."

Pour lire le texte d'attribution dans l'application, appuyez sur **Sources de données et licences** en bas de la page. Le texte complet est dans le fichier `DATA-ATTRIBUTION.md` du dépôt du projet.

**ATTENTION :** Gardez les lignes d'attribution quand vous copiez des données d'un CSV dans un autre fichier. Si vous les supprimez, le nouveau fichier n'indique pas aux lecteurs la source et la licence des données.

## Télécharger une configuration de carte

Une configuration de carte garde les paramètres de vos cartes dans un fichier, pour que vous puissiez les utiliser à nouveau. Ce n'est pas un export de résultats.

1. Sur une carte, appuyez sur **Configuration**.
2. Dans **Configurations enregistrées**, sélectionnez la configuration.
3. Appuyez sur **Télécharger une copie**.

Le fichier est un document JSON avec l'extension `.mpky`. Pour ajouter le fichier à une autre installation, appuyez sur **Ajouter depuis cet ordinateur…** sur une carte de cette installation. Pour plus d'informations, consultez [04-maps.md](04-maps.md).

## Export en ligne de commande

Le programme a aussi la commande `luc-analytics export` pour les administrateurs. Elle écrit le CSV d'une liste (`--analysis post2020` ou `--analysis alerts`) ou d'un emplacement (`--analysis detail --location-id <id>`). Les arguments `--start` et `--end` règlent les dates des alertes. L'argument `--output` règle le fichier. Sans `--output`, la commande écrit sur la sortie standard.

La commande utilise les mêmes contrôles que l'application. Pour une liste entière, la liste doit être complète. Pour un seul emplacement, cet emplacement doit être terminé. Si le contrôle échoue, la commande n'écrit pas de fichier. Elle affiche un message qui commence par `export_refused:` et s'arrête avec le code de sortie 1. La commande n'écrit pas le fichier des données utilisées.

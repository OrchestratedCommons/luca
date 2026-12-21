# Analyse et résultats

Cette page vous indique comment analyser une liste et comment lire les résultats de l'analyse.

## Quand l'application analyse une liste

L'application analyse une liste dans deux cas :

- Quand vous appuyez sur **Téléverser et analyser** sur la page **Créer une nouvelle liste**.
- Quand vous appuyez sur **Relancer avec les données actuelles** pour une liste que vous avez.

L'application analyse les emplacements de la liste un par un. Les résultats d'un emplacement s'affichent uniquement quand l'analyse de cet emplacement est terminée. Consultez [La règle des résultats incomplets](#la-règle-des-résultats-incomplets).

## Suivre l'analyse d'un téléversement

Après un appui sur **Téléverser et analyser**, la page **Analyse du téléversement…** s'affiche. Cette page affiche une barre de progression. Si la tâche attend le serveur, la page affiche aussi "En attente dans la file…".

Quand l'application connaît le nombre d'emplacements du fichier, la page affiche un compte. Un exemple est "57 / 278 parcelles analysées". Ce compte vous indique que l'application a analysé 57 des 278 emplacements.

Vous pouvez aller sur une autre page pendant que l'analyse continue. La page **Listes d'emplacements** affiche alors un message, par exemple "Téléversement en cours — 57 / 278 parcelles analysées." Pour revenir à la page de progression, appuyez sur **Reprendre**.

Si la liste a des facteurs d'émissions, la page affiche une ligne de progression pour chaque analyse. La première ligne est **ÉVALUATION DU RISQUE POST-2020 + ALERTES DE PERTURBATION RÉCENTES**. La deuxième ligne est **FACTEUR D'ÉMISSIONS**. Chaque ligne a un compte, par exemple « 57 / 278 parcelles analysées ». Quand toutes les lignes sont terminées, la page affiche « Enregistrement des résultats… ».

Si vous appuyez sur **Arrêter et valider** pendant la passe des émissions, la liste garde les résultats post-2020 et d'alertes pour chaque emplacement que l'application a analysé. La liste marque les facteurs d'émissions comme incomplets pour les emplacements que la passe n'a pas atteints.

### Arrêter l'analyse d'un téléversement

La page **Analyse du téléversement…** a deux boutons qui arrêtent l'analyse. Vous pouvez appuyer sur ces boutons uniquement pendant que l'analyse continue.

**AVERTISSEMENT :** N'appuyez pas sur **Annuler** si vous voulez garder les résultats. **Annuler** supprime le téléversement et tous ses résultats.

- Appuyez sur **Annuler** pour arrêter l'analyse et abandonner le téléversement. La page affiche alors "Téléversement annulé."
- Appuyez sur **Arrêter et valider** pour arrêter l'analyse et garder les emplacements que l'application a analysés. La page affiche alors "Arrêt du téléversement et validation des emplacements analysés…".

**ATTENTION :** N'utilisez pas une liste issue de **Arrêter et valider** comme un résultat complet. La liste ne contient pas les emplacements que l'application n'a pas analysés.

Après **Arrêter et valider**, la page **Liste créée** affiche une remarque, par exemple "le chargement de la liste était incomplet à 57 sur 278 emplacements". L'application marque cette liste comme incomplète. Consultez [La règle des résultats incomplets](#la-règle-des-résultats-incomplets).

### Vérifier et valider la liste

Quand l'analyse de tous les emplacements est terminée, la page **Vérifier les enregistrements analysés** s'affiche. La page **Listes d'emplacements** affiche alors "Un téléversement attend votre validation." et un bouton **Vérifier**.

La page **Vérifier les enregistrements analysés** affiche trois nombres :

- **Emplacements** : le nombre d'emplacements du fichier.

- **Analyse réussie** : le nombre d'emplacements que l'application a analysés sans erreur.

- **Erreurs** : le nombre d'emplacements qui ont une erreur.

Un tableau sous les nombres affiche chaque emplacement. Ses colonnes sont **Ordre de chargement**, **Nom**, **Étape**, **Statut** et **Explication**. **Étape** vous indique si l'erreur s'est produite quand l'application a lu le fichier (**Lecture**) ou pendant l'analyse (**Analyse**). **Statut** est **Réussi** ou **Erreur**. **Explication** vous indique la cause d'une erreur.

Pour garder la liste, faites ces étapes :

1. Lisez le tableau et assurez-vous que les résultats sont corrects.
2. Appuyez sur **Valider la liste**.
3. Quand la page **Liste créée** s'affiche, appuyez sur **Voir la liste**.

Si vous ne voulez pas la liste, appuyez sur **Abandonner**.

**REMARQUE :** N'attendez pas trop longtemps avant d'appuyer sur **Valider la liste**. L'application garde un téléversement que vous ne validez pas uniquement pendant une durée limitée. Après cette durée, l'application affiche "Téléversement expiré".

## Relancer une liste

Utilisez **Relancer avec les données actuelles** pour analyser à nouveau une liste avec les versions de jeux de données que l'application utilise maintenant. Ce bouton est sur la page des résultats de la liste. Il est aussi dans le menu **Actions** de la liste sur la page **Listes d'emplacements**.

Si un jeu de données a changé après la dernière exécution d'une liste, la colonne **Dernier traitement** de la page **Listes d'emplacements** affiche **Données plus récentes disponibles**.

Pour l'interrupteur qui choisit les données d'une exécution, consultez « Mettre à jour une liste » dans [Listes d'emplacements](02-lists.md). La lecture de la liste WRI a un petit coût, affiché avant que vous n'appuyiez sur **Relancer**.

Pour relancer une liste, faites ces étapes :

1. Appuyez sur **Relancer avec les données actuelles**.
2. Lisez la boîte de dialogue. Elle lit les Paramètres globaux. La ligne d'état indique quelle configuration la boîte de dialogue utilise. Quand l'interrupteur est désactivé, elle affiche un de ces textes :

   - "Désactivé. Cette exécution lit les Paramètres globaux (aucune configuration en cours)."
   - "Désactivé. Cette exécution utilise les Paramètres globaux : (nom), chargés le (date)."
   - "Désactivé. Cette exécution utilise les Paramètres globaux : (nom), éditions jusqu'au (asOf), chargés le (date)."
   - "Désactivé. Cette exécution utilise les Paramètres globaux : (nom), chargés le (date), modifiés à la main depuis."

3. Lisez les jeux de données qui ont changé après la dernière analyse. La boîte de dialogue affiche "Modifié depuis l'exécution de (nom de la liste) :" et une ligne pour chaque jeu de données qui a changé. Si aucun jeu de données n'a changé, elle affiche "Aucun jeu de données n'a changé depuis l'exécution de (nom de la liste).".

   **AVERTISSEMENT :** Lisez l'estimation du coût avant de continuer. Une exécution qui lit des données depuis WRI en ligne entraîne des frais sur votre compte AWS.

4. Choisissez les données pour cette exécution. L'interrupteur et sa ligne d'état sont décrits dans « Mettre à jour une liste » dans [Listes d'emplacements](02-lists.md).
5. Si la boîte de dialogue affiche "Lu depuis WRI en ligne, facturé à votre compte AWS :", lisez l'estimation du coût en dessous. Ensuite, sélectionnez **Je comprends que cette exécution est facturée à mon compte AWS.**
6. Sous la question "Comment appliquer la nouvelle exécution ?", sélectionnez **Mettre à jour cette liste** ou **Créer une nouvelle copie** :

   - **Mettre à jour cette liste** : la nouvelle exécution remplace les résultats de cette liste. Le nom, les remarques et les dates de la liste restent.

   - **Créer une nouvelle copie** : l'application crée une nouvelle liste avec les mêmes emplacements. L'ancienne liste ne change pas, donc vous pouvez comparer les deux listes.

7. Si vous avez sélectionné **Créer une nouvelle copie** et que la boîte de dialogue demande "Conserver les marquages de visualisation", sélectionnez ou effacez **Oui**. Consultez [Cartes](04-maps.md) pour les marquages de visualisation.
8. Appuyez sur **Relancer**.

Si vous ne voulez pas relancer la liste, appuyez sur **Annuler** dans la boîte de dialogue.

### Suivre une relance

Si vous avez sélectionné **Mettre à jour cette liste**, la page des résultats affiche les résultats de l'exécution précédente pendant que la nouvelle exécution continue. La page affiche deux lignes, par exemple :

- "Affichage de l'exécution précédente, traitée le 10/1/2026."

- "Mise à jour de cette liste : 57 sur 278 emplacements analysés."

Pendant ce temps, le bouton **Relancer avec les données actuelles** n'est pas sur la page. La page **Listes d'emplacements** affiche **Mise à jour** pour cette liste. Si la mise à jour échoue, la page affiche "Cette mise à jour ne s'est pas terminée :" et la cause. L'application garde les résultats précédents.

Si vous avez sélectionné **Créer une nouvelle copie**, l'application ouvre la nouvelle liste. La page affiche une ligne, par exemple "Exécution avec les données actuelles : 57 / 278 emplacements analysés.". La nouvelle liste est incomplète jusqu'à la fin de l'exécution. Si l'exécution échoue, la page affiche "Cette exécution ne s'est pas terminée :" et la cause.

**REMARQUE :** L'application n'a pas de bouton qui arrête une relance.

## La règle des résultats incomplets

L'application n'affiche pas de nombre pour un emplacement tant que l'analyse de cet emplacement n'est pas terminée. L'application n'affiche pas de total pour une liste tant que l'analyse de tous ses emplacements n'est pas terminée. Cette règle empêche un résultat qui n'est qu'une partie du résultat complet.

L'application empêche aussi les exports tant que l'analyse n'est pas terminée. Consultez [Exports](05-exports.md).

La règle s'applique aussi aux facteurs d'émissions. Tant qu'un emplacement de la liste n'a pas d'analyse d'émissions terminée, l'onglet **FACTEUR D'ÉMISSIONS** n'affiche pas de facteur pour aucun emplacement. L'onglet affiche ce texte : « Calcul des facteurs d'émissions en cours. Aucun facteur n'est affiché tant que tous les emplacements ne sont pas terminés. » Le statut de chaque emplacement est **En cours…**. Le bouton **⬇ Télécharger CSV** de l'onglet n'est pas disponible tant que tous les emplacements ne sont pas terminés.

L'étiquette **Rendement requis** n'est pas un état de l'analyse. Elle vous indique que l'emplacement n'a pas de rendement pour l'année que vous avez sélectionnée. Consultez « Les colonnes de l'onglet FACTEUR D'ÉMISSIONS » ci-dessous.

### Les étiquettes d'état

Si l'analyse d'un emplacement n'est pas terminée, chaque cellule de résultat de cet emplacement affiche une étiquette d'état à la place d'un nombre. Les mêmes étiquettes s'affichent dans le panneau **Détails de l'emplacement**.

| Étiquette | Signification |
|---|---|
| **Inactif** | L'application n'a pas analysé cet emplacement. Par exemple, **Arrêter et valider** a arrêté l'analyse avant cet emplacement. |
| **Demandé** | Le travail pour cet emplacement est dans la file d'attente. |
| **En cours…** | L'application fait maintenant le travail pour cet emplacement. |
| **Échec** | L'analyse de cet emplacement a eu une erreur. L'emplacement n'a pas de résultats. |
| **Périmé** | Les résultats d'alertes de cet emplacement ne sont pas à jour. Cette étiquette s'affiche uniquement pour l'analyse des alertes. |
| **Non disponible** | L'application ne peut pas lire l'état de cet emplacement. |

### Les marques d'incomplétude d'une liste

Si l'analyse d'une liste n'est pas terminée, l'application affiche ces marques :

- Sur la page des résultats, sous le nom de la liste : une remarque. Un exemple est "Incomplète — 57 sur 278 emplacements analysés (20%)". Le pourcentage reste à 99% ou moins jusqu'à ce que la liste soit complète.

- Si l'application ne peut pas compter les emplacements analysés, la remarque est "Incomplète — impossible de confirmer combien d'emplacements ont été analysés".

- Sur la page **Listes d'emplacements** : la marque **Incomplète** à côté du nom de la liste.

- Dans la ligne **Tous les emplacements** du tableau des résultats : un compte à la place des totaux, par exemple "221 sur 278 en attente".

Quand l'analyse de la liste est terminée et que certains emplacements ont une erreur, les totaux de la ligne **Tous les emplacements** n'incluent pas ces emplacements. La ligne affiche alors un bouton d'information (ⓘ) à côté de chaque total. Appuyez sur ce bouton pour lire une remarque, par exemple "Totaux pour 270 emplacements sur 278 : les emplacements en erreur (8) ne sont pas inclus." Si tous les emplacements ont une erreur, la ligne affiche "N sur M sans données" à la place des totaux. Un exemple est "278 sur 278 sans données". Ces emplacements ne changeront pas, car leur analyse s'est arrêtée avec une erreur.

La page des résultats affiche deux autres lignes uniquement après la fin de l'analyse de la liste :

- Les données que l'exécution a lues depuis WRI en ligne. La ligne donne la quantité en MB, le nombre de requêtes et le coût aux prix publics d'AWS.

- La durée de traitement, par exemple "Durée de traitement 19 min 47 s (14:21-14:41)". Les heures sont dans le fuseau horaire de votre navigateur.

## La page des résultats

Le haut de la page des résultats affiche ces informations sur la liste :

- Le nom de la liste et le bouton **Relancer avec les données actuelles**.

- Le nombre d'emplacements, par exemple "278 emplacements".

- Le produit de base, après "Produit de base :", si la liste en a un.

- La date de la dernière exécution, après "Analyse mise à jour :".

- Une ligne qui commence par "Données :". Cette ligne affiche le profil de jeux de données et la plage de dates des jeux de données que l'exécution a utilisés. Mettez le pointeur sur la ligne pour voir une ligne pour chaque jeu de données. Si l'exécution n'a pas enregistré les dates des jeux de données, la ligne affiche "Millésime des données : non enregistré". La ligne est l'une de ces lignes :

| Ligne de données | Quand |
|---|---|
| "Données : Dernier (manifeste), liste de WRI lue le (date)" | Vos Paramètres globaux étaient Dernier (manifeste) et l'exécution a lu la liste WRI. |
| "Données : Dernier (manifeste) pour cette exécution uniquement, liste de WRI lue le (date). Paramètres globaux : (nom)" | L'interrupteur était activé. |
| "Données : liste de WRI enregistrée le (date). La liste de WRI n’a pas pu être lue au démarrage de l’exécution ; cette exécution n’est donc pas Dernier (manifeste)." | L'exécution a utilisé la liste enregistrée. |
| "Données : Configuration Dernier (manifeste), à partir d'une liste WRI enregistrée (non lue au démarrage de l'exécution)" | Une exécution faite avant ce changement. |
| "Données : (nom de la configuration)" | Tout autre Paramètre global. |

La bulle d'information de la commande des dates d'alertes nomme l'édition des alertes et sa date, par exemple « Édition des alertes du (date) ».

Consultez [Paramètres](06-settings.md) pour les profils de jeux de données et les versions de jeux de données.

### Les onglets

La page des résultats a un onglet pour chaque analyse de la liste :

- **ÉVALUATION DU RISQUE POST-2020** : la perte de forêt après 2020 et les facteurs de perte du couvert arboré.
- **ALERTES DE PERTURBATION RÉCENTES** : les alertes de perturbation récentes.
- **FACTEUR D'ÉMISSIONS** : les facteurs d'émissions pour une année de référence.

Un onglet s'affiche uniquement si la liste a cette analyse.

### La barre d'outils

Chaque onglet a une barre d'outils au-dessus du tableau. La barre d'outils a ces commandes :

- **HECTARES** et **% DE L'EMPLACEMENT** : ces boutons règlent l'unité des colonnes de perte et d'alertes. **HECTARES** affiche la superficie en hectares (ha), avec deux décimales. **% DE L'EMPLACEMENT** affiche chaque valeur en pourcentage entier de **Taille (ha)**.

- **Filtrer les années de perte :** (onglet **ÉVALUATION DU RISQUE POST-2020** uniquement) : cette commande règle les années que les colonnes **SBTN** et **JRC** incluent. **Tous** sélectionne ou efface toutes les années. Le tableau change immédiatement. Vous n'avez pas besoin de relancer la liste. Si vous effacez toutes les années, les colonnes de perte affichent "—".

- La plage de dates des alertes (onglet **ALERTES DE PERTURBATION RÉCENTES** uniquement) : cette commande règle les dates que les colonnes d'alertes incluent. Elle a les préréglages **Après TCL** et **Cumul annuel**. Le tableau change sans nouvelle exécution. Consultez [Cartes](04-maps.md) pour plus d'informations sur la plage de dates.

- **Année de référence** (onglet **FACTEUR D'ÉMISSIONS** uniquement) : cette commande règle l'année des facteurs d'émissions. L'onglet n'a pas de bouton **HECTARES** et pas de bouton **% DE L'EMPLACEMENT**.

- **⬇ Télécharger le CSV** : consultez [Exports](05-exports.md).

- Un bouton qui ouvre une carte de tous les emplacements : consultez [Cartes](04-maps.md).

Certains en-têtes de colonnes ont un bouton d'information. Appuyez sur ce bouton pour lire ce que la colonne affiche.

### Utiliser le tableau

- La première ligne est **Tous les emplacements**. Quand l'analyse de la liste est terminée, cette ligne affiche le total de chaque colonne.

- Le tableau affiche 50 lignes sur chaque page. Appuyez sur **Précédent** ou **Suivant** pour aller sur une autre page. Le texte entre les boutons affiche le numéro de page, par exemple "Page 1 sur 6".

- Pour trier le tableau, appuyez sur un en-tête de colonne. Appuyez à nouveau pour changer le sens du tri. Appuyez une troisième fois pour supprimer le tri.

- Au début, l'application trie le tableau selon la colonne **Visualisation**.

- Une valeur de perte ou d'alerte supérieure à zéro a une couleur de mise en évidence.

- Pour ouvrir le panneau **Détails de l'emplacement**, appuyez sur **DÉTAILS** dans la ligne d'un emplacement.

- Pour ouvrir la carte d'un emplacement, appuyez sur **CARTE** dans la ligne d'un emplacement. Consultez [Cartes](04-maps.md).

## Les colonnes de l'onglet ÉVALUATION DU RISQUE POST-2020

La perte "post-2020" est la perte du couvert arboré à partir du 1er janvier 2021. Par défaut, les années de perte sont 2021 à 2025.

| Colonne | Ce qu'elle affiche | Unité | Jeux de données |
|---|---|---|---|
| **Ordre** | L'ordre dans lequel l'application a chargé les emplacements, à partir de 1. Ce nombre n'est pas l'ID de l'emplacement. | Nombre | Aucun |
| **Nom de l'emplacement** | Le nom de l'emplacement. | Texte | Aucun |
| **Taille (ha)** | La superficie mesurée de l'emplacement. L'application additionne la surface au sol de chaque pixel de 10 m de l'emplacement. | ha | Surface des pixels |
| **SBTN** | La superficie de perte du couvert arboré pendant les années de perte sélectionnées, sur les terres que la carte SBTN des terres naturelles indique comme forêt à la fin de 2020. | ha ou % | Année de perte de couvert arboré, Forêts naturelles SBTN |
| **JRC** | La superficie de perte du couvert arboré pendant les années de perte sélectionnées, sur les terres que la carte JRC du couvert forestier mondial 2020 indique comme forêt à la fin de 2020. | ha ou % | Année de perte de couvert arboré, Couvert forestier mondial JRC 2020 |
| **Facteur dominant** | La classe de facteur qui a la plus grande superficie de perte du couvert arboré en 2001–2025. | Texte et % | Causes de la perte de couvert arboré |
| Les sept classes de facteurs | La superficie de perte du couvert arboré pour chaque classe de facteur en 2001–2025. Appuyez sur ⊞ dans l'en-tête **Facteur dominant** pour afficher ces colonnes. Appuyez sur ⊟ pour les masquer. | ha | Causes de la perte de couvert arboré |
| **Visualisation** | L'état des données cartographiques de l'emplacement, et un bouton pour ces données. Consultez [Cartes](04-maps.md). | Texte | Aucun |

Le Couvert forestier mondial JRC 2020 ne distingue pas la forêt naturelle de la forêt plantée.

**ATTENTION :** N'additionnez pas les valeurs **SBTN** et **JRC**. Les deux cartes de forêt sont des cartes indépendantes. Comparez-les, mais ne les combinez pas.

**ATTENTION :** N'utilisez pas les valeurs des facteurs comme perte post-2020. Les valeurs des facteurs sont pour 2001–2025. Elles viennent d'une carte avec une résolution d'environ 1 km. L'application ne les compare pas avec une carte de forêt. Pour un petit emplacement, utilisez-les uniquement comme une indication.

### Les valeurs de Facteur dominant

La cellule **Facteur dominant** affiche une de ces valeurs :

- Une classe de facteur et son pourcentage de la perte, par exemple "Agriculture permanente · 64 %".

- "Mixte · principal : (classe) (pourcentage) %" : aucune classe seule ne dépasse 50% de la perte. La cellule affiche la plus grande classe.

- "Mixte (égalité)" : deux classes ou plus ont la même plus grande superficie.

- "Aucun détecté" : la superficie de perte avec un facteur est inférieure à la superficie minimale. Par défaut, la superficie minimale est 0.01 ha.

Les sept classes de facteurs sont **Agriculture permanente**, **Produits de base industriels**, **Agriculture sur brûlis**, **Gestion forestière / Exploitation**, **Feux de forêt**, **Établissements et infrastructures** et **Autres perturbations naturelles**. Appuyez sur le bouton d'information d'une classe pour lire sa définition.

## Les colonnes de l'onglet ALERTES DE PERTURBATION RÉCENTES

Cet onglet a les colonnes **Ordre**, **Nom de l'emplacement**, **Taille (ha)** et **Visualisation**, comme l'autre onglet. Il a aussi trois colonnes d'alertes sous l'en-tête **Alertes de perturbation (confiance élevée + maximale)**.

| Colonne | Ce qu'elle affiche | Unité | Jeux de données |
|---|---|---|---|
| **Alertes en forêt naturelle (SBTN)** | La superficie des alertes dans la plage de dates, sur les terres que la carte SBTN des terres naturelles indique comme forêt. | ha ou % | Alertes de perturbation, Forêts naturelles SBTN |
| **Alertes en forêt JRC** | La superficie des alertes dans la plage de dates, sur les terres que la carte JRC du couvert forestier mondial 2020 indique comme forêt. | ha ou % | Alertes de perturbation, Couvert forestier mondial JRC 2020 |
| **Toutes les alertes** | La superficie de toutes les alertes dans la plage de dates, dans l'emplacement complet. | ha ou % | Alertes de perturbation |

Les colonnes d’alertes incluent uniquement les alertes de confiance élevée et de confiance maximale. Par défaut, la plage de dates commence le jour après la dernière année disponible de perte du couvert arboré. Ouvrez la commande des dates d’alertes : une ligne dans celle-ci vous indique la plage, par exemple "Les alertes sont comptées du 2026-01-01 au 2026-10-01, la dernière date des données d’alertes. Les deux dates sont incluses.". Si cette date n’a pas pu être confirmée, la ligne l’indique. Si la liste n’enregistre pas l’origine de sa date de fin, aucune ligne n’apparaît. Lorsque vous choisissez vos propres dates, les deux dates sont incluses.

## Les colonnes de l’onglet FACTEUR D’ÉMISSIONS

Cet onglet affiche les facteurs d’émissions actualisés sur 20 ans de chaque emplacement, pour une année de référence. L’onglet s’affiche uniquement si vous avez sélectionné **Facteurs d’émissions (changement direct d’affectation des terres)** quand vous avez créé la liste, ou si vous avez ajouté les facteurs d’émissions après. Consultez [Listes d’emplacements](02-lists.md).

L’onglet a un tableau avec une ligne pour chaque emplacement. Au-dessus du tableau, l’onglet affiche la commande **Année de référence** et la ligne qui vous indique la méthode. Un exemple est : « Facteurs d’émission actualisés sur 20 ans pour 2025, à partir des émissions de 2006 à 2025, en MgCO2e par Mg de production. » La commande affiche les années qui ont un rendement. La dernière année affiche, par exemple, « 2025 (la plus récente) ».

| Colonne | Ce qu’elle affiche | Unité |
|---|---|---|
| **Ordre** | La séquence dans laquelle l’application a chargé les emplacements, de 1. | Nombre |
| **Nom de l’emplacement** | Le nom de l’emplacement. | Texte |
| **Produit de base** | Le produit de base de l’emplacement. | Texte |
| **Statut** | Le statut du facteur d’émissions de l’emplacement. Consultez la liste ci-dessous. | Texte |
| **Total (somme des gaz)** | La somme des facteurs des trois gaz. L’application ajoute les trois valeurs arrondies. Appuyez sur ⊞ dans l’en-tête pour afficher les colonnes des gaz. Appuyez sur ⊟ pour les masquer. | t CO2e / t |
| **CO2**, **CH4**, **N2O** | Le facteur de chaque gaz. Le CH4 et le N2O sont en équivalents CO2. | t CO2e / t |
| **Surface (ha)** | La superficie de l’emplacement. | ha |
| **Rendement (kg/ha)** | Le rendement de l’emplacement pour l’année sélectionnée. | kg/ha |
| **Quantité produite (t)** | La superficie multipliée par le rendement. | t |
| **Visualisation** | L’état des données cartographiques de l’emplacement, et un bouton pour celui-ci. Consultez [Cartes](04-maps.md). | Texte |

La colonne **Statut** affiche une de ces valeurs :

- **OK** : l’emplacement a un facteur pour l’année sélectionnée.

- **Rendement requis**, avec le bouton **Ajouter un rendement** : l’emplacement n’a pas de rendement pour l’année sélectionnée. Les cellules de facteur sont vides. Consultez « Ajouter un rendement » dans [Listes d’emplacements](02-lists.md).

- **Erreur**, avec une remarque : l’analyse de l’emplacement a eu une erreur. L’emplacement n’a pas de facteur. Consultez [Problèmes et actions correctives](07-troubleshooting.md).

- **En cours…** : l’analyse n’est pas terminée. Consultez « La règle des résultats incomplets » ci-dessus.

Certaines cellules ont une remarque :

- « Aucune perte de couvert arboré comptée en 2006-2025 » : le total est 0, car l’application n’a pas compté de perte de couvert arboré dans les 20 ans. Les années sont celles de l’année de référence.

- La marque ⚠ devant un total : « Hors de la couverture de perte de couvert arboré ; résultat non fiable ». Ne vous fiez pas au facteur. Un emplacement hors des données de perte de couvert arboré pour les émissions affiche **Erreur** avec « 2003 - Aucune donnée de perte de couvert arboré » et aucun facteur ; consultez [Problèmes et actions correctives](07-troubleshooting.md). La marque ne s’affiche que sur les résultats d’une version antérieure de l’application ; elle disparaît lorsque vous cliquez sur **Relancer avec les données actuelles**.

**REMARQUE :** L’onglet n’affiche pas de total pour la liste. Chaque facteur est pour un emplacement. L’application n’ajoute pas les facteurs ni ne trouve une moyenne, car les emplacements qui se chevauchent sont comptés deux fois. L’onglet affiche ce texte sous le tableau.

**ATTENTION :** N’utilisez pas un facteur d’une année de référence différente comme facteur pour cette année. Chaque année a son propre rendement et ses propres 20 ans de perte.

Le tableau a les mêmes commandes de recherche, de filtrage, de tri et de pagination que les autres onglets. Pour ouvrir le panneau **Détails de l’emplacement**, appuyez sur **DÉTAILS**. Pour ouvrir la carte de l’emplacement, appuyez sur **CARTE**. Consultez [Cartes](04-maps.md).

### Comment l’application calcule les facteurs

Appuyez sur le lien **Comment ces facteurs sont calculés** sous le tableau pour lire la méthode dans un panneau. Voici les règles :

- L’application compte uniquement la perte de couvert arboré qui s’applique aux émissions. Elle traite toute cette perte comme de la déforestation. Les facteurs sont pour les cultures, un emplacement à la fois. Ils ne sont pas pour les produits animaux, la pâte à papier et le papier, ni les régions d’approvisionnement.

- Les émissions sont des émissions brutes. L’application ne déduit pas la repousse.

- L’application pondère la perte des 20 années qui se terminent à l’année de référence. Une perte de l’année de référence a un poids de 0,0975. Chaque année précédente a un poids qui est 0,005 moins. Une perte 19 ans plus tôt a un poids de 0,0025. Les poids s’ajoutent à 1.

- La quantité produite est la superficie multipliée par le rendement. Vous fournissez le rendement en kg/ha pour chaque emplacement.

- Le CH4 et le N2O sont en équivalents CO2 (valeurs à 100 ans). L’application peut donc ajouter les trois gaz.

- L’application arrondit chaque facteur à quatre décimales. L’unité est MgCO2e par Mg de production (t CO2e / t).

## La marque de rapprochement de superficie

Pour certains emplacements, l'application connaît la superficie que vous avez demandée. Un exemple est un emplacement ponctuel avec un rayon, ou un anneau autour d'un point. L'application compare la **Taille (ha)** mesurée avec la superficie demandée.

Si la différence dépasse une limite, l'application affiche une marque à côté de la superficie mesurée. Un exemple de la marque est "ⓘ Non réconcilié avec la taille demandée (−12.5%)". Le pourcentage est la différence entre la superficie mesurée et la superficie demandée. Par défaut, la limite est 10%.

La marque s'affiche dans la colonne **Taille (ha)** des deux onglets et à côté de "Superficie totale :" dans le panneau **Détails de l'emplacement**. L'application ne modifie pas la valeur mesurée. La marque vous indique uniquement que la valeur est différente de la taille demandée.

**ATTENTION :** Si un emplacement a cette marque, examinez l'emplacement avant d'utiliser ses résultats. La superficie mesurée est la superficie que l'application a analysée. Toutes les valeurs en pourcentage utilisent cette superficie mesurée.

Un emplacement avec une limite de polygone n'a pas de superficie demandée. Donc, il n'a jamais cette marque.

## Le panneau Détails de l'emplacement

Pour ouvrir le panneau **Détails de l'emplacement**, appuyez sur **DÉTAILS** dans la ligne d'un emplacement. Pour le fermer, appuyez sur **×**.

### L'en-tête du panneau

L'en-tête a **⬇ Télécharger le CSV** et **Télécharger le PDF**. Si la liste a des facteurs d'émissions, **Télécharger le PDF** peut ouvrir un menu de rapports. Consultez [Exports](05-exports.md).

Si l'analyse de l'emplacement n'est pas terminée, vous ne pouvez pas appuyer sur ces boutons. L'en-tête affiche alors une étiquette d'état à côté des boutons, par exemple **En cours…**.

### Les sections du panneau

Le panneau a ces sections, de haut en bas :

1. **La carte.** Elle affiche la limite de l'emplacement. Elle s'affiche quand l'analyse post-2020 de l'emplacement est terminée. Si vous ouvrez le panneau à partir de l'onglet **FACTEUR D'ÉMISSIONS**, la carte affiche la couche **Fenêtre de pixels de rétrospective FE**. Alors la carte s'affiche aussi quand seule l'analyse des émissions de l'emplacement est terminée. Consultez [Cartes](04-maps.md).
2. **L'emplacement.** L'en-tête est le nom de l'emplacement. En dessous, "Superficie totale :" affiche **Taille (ha)** et, si nécessaire, la marque de rapprochement de superficie. Vous pouvez modifier **Nom** et **Remarques** ici. Appuyez sur **Enregistrer** pour garder la modification. Le nom ne doit pas être vide.
3. **Perte forestière post-2020.** Un graphique à barres affiche la perte de chaque année, avec une barre pour **SBTN** et une barre pour **JRC**. Un tableau sous le graphique a les lignes **Perte SBTN en ha** et **Perte JRC en ha**. La colonne **Toutes les années** affiche le total. Chaque année a sa propre colonne. Chaque valeur affiche la superficie en ha et son pourcentage de la superficie totale. S'il n'y a pas de perte, la section affiche "Aucune perte post-2020 enregistrée.".
4. **Alertes récentes de perturbation.** Cette section s'affiche uniquement si la liste a l'analyse des alertes. La ligne "Fenêtre des alertes :" affiche la date de début et la date de fin. Trois barres affichent **Alertes en forêt naturelle (SBTN)**, **Alertes en forêt JRC** et **Toutes les alertes**, en ha et en pourcentage de la superficie totale. S'il n'y a pas d'alertes, la section affiche "Aucun détecté".
5. **Facteurs de perte de couvert arboré 2001–2025.** Appuyez sur ⊞ pour afficher un graphique circulaire des classes de facteurs. La légende divise les classes en deux groupes : "Facteurs de perturbations temporaires" et "Facteurs de déforestation". Chaque classe affiche sa superficie en ha et son pourcentage de la superficie totale. Sous le graphique, "Facteur dominant :" affiche le facteur dominant. S'il n'y a pas de données de facteurs, la section affiche "Aucune attribution de facteur disponible.".

6. **Facteurs d'émissions (changement direct d'affectation des terres).** Cette section s'affiche uniquement si la liste a des facteurs d'émissions. Elle suit la section des facteurs. La ligne d'unité affiche « t CO2e / t ». Un tableau a une ligne pour chaque année de référence. Les colonnes sont **Année de référence**, **Total (somme des gaz)**, **CO2**, **CH4** et **N2O**. La dernière année affiche, par exemple, « 2025 (la plus récente) ». Une année sans rendement affiche « Rendement requis » à la place des nombres. Un emplacement hors des données de perte de couvert arboré pour les émissions affiche **Erreur** avec « 2003 - Aucune donnée de perte de couvert arboré » et aucun facteur. Sous le tableau, une ligne vous indique chaque année qui a la remarque « Hors de la couverture de perte de couvert arboré ; résultat non fiable » ; cette remarque ne s'affiche que sur les résultats d'une version antérieure de l'application et disparaît lorsque vous cliquez sur **Relancer avec les données actuelles**. Tant que l'analyse des émissions n'est pas terminée, la section affiche **En cours…**.

### Quand les sections affichent des résultats

Chaque section qui a des résultats les affiche uniquement quand son analyse est terminée. Avant cela, la section affiche une étiquette d'état à la place, par exemple **En cours…** ou **Échec**.

- L'analyse post-2020 contrôle la carte, la section **Perte forestière post-2020** et la section **Facteurs de perte de couvert arboré 2001–2025**. Dans le panneau ouvert à partir de l'onglet **FACTEUR D'ÉMISSIONS**, l'analyse des émissions peut aussi afficher la carte.
- L'analyse des alertes contrôle la section **Alertes récentes de perturbation**.
- L'analyse des émissions contrôle la section **Facteurs d'émissions (changement direct d'affectation des terres)**.

Donc, une section peut afficher des résultats pendant qu'une autre section affiche une étiquette d'état.

## Sources de données et licences

Le bas de chaque page a le texte **Sources de données et licences**. Appuyez sur ce texte pour ouvrir le panneau. Appuyez à nouveau pour fermer le panneau.

Le panneau vous indique ces faits :

- LUC Analytics est un projet open source indépendant. Ce n'est pas un produit du World Resources Institute (WRI).

- Le WRI est la source des jeux de données. Le panneau a un lien vers la page WRI Data Explorer des jeux de données.

- Toute personne qui accepte le paiement par le demandeur peut lire le bucket du WRI. Chaque requête et chaque octet que l'application transfère entraînent des frais sur votre compte AWS.

- Chaque export CSV et chaque rapport PDF contiennent la citation du panneau. La citation inclut la date à laquelle l'application a lu les données.

Sous l'en-tête **Comment citer les données**, le panneau affiche les lignes de citation. La première ligne est la citation de Global Nature Watch. Ensuite, chaque jeu de données a une ou plusieurs lignes avec son nom, sa licence et sa citation. Le dernier lien est "Conditions d'utilisation spéciales du WRI pour GNW Self-Hosted Monitoring".

Les licences des jeux de données sont :

| Jeu de données | Licence |
|---|---|
| Perte de couvert arboré | CC BY 4.0 |
| Causes dominantes de la perte forestière | CC BY 4.0 |
| Forêts naturelles SBTN | CC BY 4.0 |
| Couvert forestier mondial JRC 2020 | Gratuit, sans restriction d'utilisation (règlement Copernicus de la Commission européenne) |
| Alertes de perturbation intégrées mondiales | CC BY 4.0 |

**REMARQUE :** Si vous partagez des résultats de l'application, vous devez donner la citation des données comme le panneau l'affiche. Vous ne devez pas dire à d'autres personnes que le WRI vous approuve ou approuve votre utilisation des données.

Si l'application ne peut pas obtenir les lignes de citation, le panneau affiche "Impossible de charger les sources de données. Voir DATA-ATTRIBUTION.md dans le dépôt du projet.".

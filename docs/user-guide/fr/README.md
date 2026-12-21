# Guide de l'utilisateur de LUC Analytics

> **Non pris en charge par le WRI.** LUC Analytics est un projet indépendant. Le World Resources Institute (WRI) ne l'approuve pas, ne le soutient pas et ne le maintient pas. Envoyez vos questions et vos bogues à info@orchestratedcommons.org (notez qu'il n'y a aucun engagement d'assistance).

> Ce guide a été traduit automatiquement de l’anglais et peut contenir des erreurs.

Ce guide vous indique comment installer et utiliser LUC Analytics (LUCA).

Autres éditions : [English](../README.md), [Español](../es/README.md), [Bahasa Indonesia](../id/README.md), [Português](../pt/README.md).

Cette édition est la traduction française de la version anglaise. La version anglaise est écrite en ASD-STE100 Simplified Technical English.

## Pages

| Page | Ce que la page vous indique |
|---|---|
| [1. Installer et démarrer l'application](01-install-and-start.md) | Comment installer, démarrer, arrêter, mettre à niveau et supprimer l'application sur un ordinateur portable Windows ou sur un Mac, avec Docker Desktop. |
| [2. Listes d'emplacements](02-lists.md) | Comment créer, modifier et supprimer une liste d'emplacements. |
| [3. Analyse et résultats](03-analysis-and-results.md) | Comment analyser une liste et comment lire les résultats. |
| [4. Cartes](04-maps.md) | Comment utiliser les cartes et les fonds de carte. |
| [5. Exports](05-exports.md) | Comment obtenir des données et des rapports hors de l'application, et quand chaque export n'est pas disponible. |
| [6. Paramètres](06-settings.md) | Chaque section de la page **Paramètres**, et le fichier de configuration. |
| [7. Problèmes et actions correctives](07-troubleshooting.md) | Les causes des problèmes fréquents et les actions qui les corrigent. |

## Avant de commencer

Lisez d'abord la page 1. Ensuite, lisez la page 2 et la page 3, dans cet ordre.

**AVERTISSEMENT :** Lisez le texte sur le coût et la confidentialité dans **Sources de jeux de données**, à la page 6, avant d'analyser une liste. L'analyse lit des données dans un bucket à paiement par le demandeur, et AWS envoie les frais à votre compte.

## Sources

L'application utilise des données du World Resources Institute (WRI). L'application utilise aussi des méthodes issues de scripts open source que WRI publie : `post2020.py`, `ghg.py` et `hash_zarr.py` dans [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring). WRI publie ces scripts sous la licence Apache 2.0. L'application modifie ces méthodes. WRI ne publie pas, ne parraine pas et ne cautionne pas l'application.

Pour les citations complètes des données, consultez la page d'attribution des données. Pour les crédits du code, consultez le fichier NOTICE.

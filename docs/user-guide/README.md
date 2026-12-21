# LUC Analytics user guide

> **Not supported by WRI.** LUC Analytics is an independent project. World Resources Institute (WRI) does not endorse, support or maintain it. Send inquiries and bugs to info@orchestratedcommons.org (note that there is no support commitment).

This guide tells you how to install and use LUC Analytics (LUCA).

The guide is written in ASD-STE100 Simplified Technical English.

## Pages

| Page | What the page tells you |
|---|---|
| [1. Install and start the app](01-install-and-start.md) | How to install, start, stop, upgrade and remove the app on a Windows laptop or a Mac with Docker Desktop. |
| [2. Lists of locations](02-lists.md) | How to make, change and delete a list of locations. |
| [3. Analysis and results](03-analysis-and-results.md) | How to analyze a list and how to read the results. |
| [4. Maps](04-maps.md) | How to use the maps and the basemaps. |
| [5. Exports](05-exports.md) | How to get data and reports out of the app, and when each export is not available. |
| [6. Settings](06-settings.md) | Each section of the **Settings** page, and the configuration file. |
| [7. Problems and corrective actions](07-troubleshooting.md) | The causes of common problems and the actions that correct them. |

## Before you start

Read page 1 first. Then read page 2 and page 3 in sequence.

**WARNING:** Read the cost and privacy text under **Dataset sources** on page 6 before you analyze a list. The analysis reads data from a Requester Pays bucket, and AWS sends the charge to your account.

## Sources

The app uses data from World Resources Institute (WRI). The app also uses methods from open-source scripts that WRI publishes: `post2020.py`, `ghg.py` and `hash_zarr.py` in [GNW Self-Hosted Monitoring](https://github.com/wri/gnw-self-hosted-monitoring). WRI publishes these scripts under the Apache License 2.0. The app changes these methods. WRI does not publish, sponsor or endorse the app.

For the full data citations, refer to the data attribution page. For the code credits, refer to the NOTICE file.

<!-- SPDX-License-Identifier: Apache-2.0 -->

# web/src/lib

Shared, mostly React-free code of the web client. Components live in `../components`, data-fetching and map hooks
in `../hooks`, HTTP calls in `../api`, wire types in `../types`. A file here is imported by more than one component,
or holds logic that is easier to test without rendering.

The folder is flat; the groups below are by file-name family.

| Group | Files | What they hold |
|---|---|---|
| Formatting and words | `format`, `completeness`, `wireState`, `driverDisplay`, `drivers`, `dataUsed`, `s3Reads`, `s3CheckMessage`, `uploadErrors`, `errorDetail`, `exportFilename`, `captureRefusalCopy` | Numbers, dates and states as the user reads them; the code-to-message maps |
| Language and app metadata | `i18n`, `meta.tsx`, `vocabCoverage`, `infoRegistry` | The i18next instance, the server metadata provider, the controlled-vocabulary coverage, the info-chip text keys |
| Lists and analysis options | `listsSort`, `lossConfig`, `lossYears`, `dateRangePresets`, `scopeOverride`, `uploadSession` | Sorting, the loss-year and alert-date choices, the per-location scope, the pending upload kept in local storage |
| Stale-answer guards | `requestSubject`, `scopedCommit` | Tag a request with what it was issued for, and commit its answer only while that is still current |
| New-list geometry | `geomSelection`, `geomSource`, `selectionInputs`, `crsDeclaration`, `manualGeoJson` | The field-map and source-CRS rules of the new-list form |
| Map: basemaps and layers | `basemaps`, `basemapProbe`, `googleMaps`, `layerRegistry`, `templateLayerIds`, `temporalGranularity`, `swipeClip`, `mapStrokeStyles`, `color`, `palette` | Basemap providers, the layer registry, imagery periods, the compare swipe, colors |
| Map: analysis grid | `vizgridWire`, `compositeGrid`, `renderBands`, `renderBandsDefaults`, `renderBandsLattice`, `cellDetailMode`, `subPixelPresence`, `tileEpoch`, `extentReady`, `mapBounds`, `snapshotViewport`, `identifyPolygon`, `blStack` | Decoding the served grid, the zoom bands, the cell-detail choice, tile epochs, extents, the map chip stack tokens |
| Map key templates | `mapKeyTemplate`, `savedMapKeyTemplates`, `applySavedTemplate` | The `.mpky` configuration file and the saved configurations |
| PDF report and capture | `pdfReport`, `pdfReportData`, `pdfReportLabels`, `pdfLegend`, `pdfCapture`, `capture*`, `lossChart` | Report composition (jsPDF), the panel capture (html2canvas), the readiness wait before a capture, the loss pie |
| Settings | `sourceCard`, `seeVersions`, `datasetVersions`, `sharedS3Check` | Dataset source cards, version sections, the shared S3 credential check |
| Preferences | `prefs` | Settings kept in local storage |
| Hooks | `useActiveMapKeyTemplate`, `useCellDetailMode`, `useEdgeScrollCue`, `useMapLiveView`, `useSavedTemplates` | React hooks over the modules above (the larger data hooks are in `../hooks`) |
| `rleaflet/` | `MapContainer`, `Pane`, `layers`, `context`, `index` | A small React binding for Leaflet (map container, panes, tile and vector layers, `useMap`, `useMapEvents`) |

Test files sit next to the module they test (`<module>.test.ts`; `*.browser.test.*` for the browser lane;
`*.guard.test.ts` for the checks that read source files). `*.testSupport.*` and `*.browserTestHelpers.*` are test
helpers, never imported by the app. See `docs/testing.md`.

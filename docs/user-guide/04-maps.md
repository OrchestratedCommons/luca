# Maps

This page tells you how to use the maps of LUC Analytics.

## The two maps

LUC Analytics has two maps:

- The map of all locations. Its title is **Polygons — all locations**. It shows the boundaries of all the locations in a list.
- The map of one location. Its title is **Location Map — <name>**. It shows the boundary of one location and the analysis layers for that location.

The map of all locations does not show analysis layers. It has no time filters, no swipe compare and no **Clear map data** control.

### Open the map of all locations

1. Open a list.
2. Push **View all locations** in the toolbar above the table.

The map shows the boundary of each location. Above the map, the app shows the name and the status of each location.

To find the name of a location, push its boundary on the map. A **Location** box shows the name. If more than one location is at that point, the box shows the position, for example "1 of 3". Push **Show next location at this point** to see the next name. Push **Dismiss location name** to close the box.

The **Location** box has two buttons. Push **Zoom to location** to open the map of that location. Push **Location details** to open the **Location Details** panel of that location.

When you open the map of a location with **Zoom to location**, a row above that map has two buttons. Push **All locations** to go back to the map of all locations. The map shows the same view, and it highlights the location. Push **Location details** to open the **Location Details** panel.

### Open the map of one location

1. Open a list.
2. Find the row of the location in the table.
3. Push **MAP** in that row.

The title shows the name of the location. If the list has an order number for the row, the title also shows it, for example "· Order 4".

You cannot open a map for the row of all locations.

### Close a map

Push **×** at the top right of the map.

## Map controls

The map controls are on the edge of the map. They have these buttons:

- **+** (**Zoom in**)
- **−** (**Zoom out**)
- **⤢** (**Zoom to location(s)**). This button moves the map so that all the boundaries fit in the view.

## Chips and panels

Small buttons on the map open panels. This guide calls these buttons "chips". When you push a chip, its panel opens. If the map is narrow, the chips show only an icon.

| Chip | Corner | Panel contents |
|---|---|---|
| **Layers** | Top left | The layer rows and the legend |
| **Date periods** | Top left | The time filters (map of one location only) |
| **Dataset versions** | Top left | The data versions of the layers (map of one location only) |
| **Clear map data** | Top left | The controls that remove stored map data (map of one location only) |
| **Basemap & comparison** | Top right | The basemaps, the imagery date and **Compare A / B** |
| **Style** | Bottom right | The colors and the lines |
| **Configuration** | Bottom right | The map key templates |

On the map of one location, the bottom left corner has three more chips: **Analysis layers**, **Cell detail** and the zoom chip (**Live zoom <z>**).

On the map of all locations, the **Basemap & comparison** chip shows only if you can select more than one basemap, or if the basemap has dates.

## Analysis layers

The **Analysis layers** chip shows or hides all the analysis layers at the same time.

1. Push **Analysis layers** to hide the analysis layers.
2. Push **Analysis layers** again to show them.

**NOTE:** Make sure that you look at the chip each time you open a map. The analysis layers are on each time that you open a map or go to a different location.

## Layers and the map key

The **Layers** panel is the map key. It has one row for each layer. Each row has a checkbox, a color sample and the layer name.

The map of one location has these layers:

- **JRC pixel window**
- **SBTN pixel window**
- **Alerts pixel window**
- **TCL pixel window**
- **Parcel boundaries**
- **Selection halo**

The map of one location from the **EMISSIONS FACTOR** tab has only **EF look-back pixel window**, **Parcel boundaries** and **Selection halo**. Refer to [The EMISSIONS FACTOR tab and its map](#the-emissions-factor-tab-and-its-map).

The map of all locations has only **Parcel boundaries** and **Selection halo**.

### Map groups

The app keeps the map settings in two groups:

- **Post-2020 & Alerts**: the maps from the **POST-2020 RISK ASSESSMENT** tab and the **RECENT DISTURBANCE ALERTS** tab, and the map of all locations.
- **EF**: the maps from the **EMISSIONS FACTOR** tab.

Each group keeps its own visible layers, its own intensities and its own basemap. A change in one group does not change the other group.

### Show or hide a layer

1. Push **Layers**.
2. Select the checkbox of the layer to show it.
3. Clear the checkbox of the layer to hide it.

If the app cannot show a layer, you cannot select its checkbox. A note replaces the layer name, for example **[No TCL data captured]**.

### Change the intensity of a layer

Each pixel window layer has an intensity control from 0 to 100 %.

1. Push **Layers**.
2. Move the slider in the row of the layer. You can also type a number from 0 to 100 in the box.

### Other controls in the map key

- **Show cell boundaries** shows a line around each cell.
- **Show density** shows a square in each cell when you zoom out. The size of the square shows the part of the pixels that have loss or alerts.

### The legend

The **Legend** in the **Layers** panel tells you what the marks on the map mean:

- **Gray: not fully calculated yet**
- **Dashed line: edge of the mapped area**
- **No color inside it: neutral, all pixels calculated, none positive for this selection.**
- **Square size: share of pixels with loss/alerts (zoomed-out views)**. This row shows only when the cells are larger than the source pixels.

For the alerts layer, the map key shows **Alerts: highest confidence** and **Alerts: high confidence** in the native view. In a view with larger cells, it shows **Alerts (high + highest)**.

## Style

The **Style** panel lets you change the colors and the lines of the layers.

- Select a color for each layer. A palette and **Quick picks** are available. Push **Edit quick picks** to change the quick picks.
- Change the **Width** of the **Boundary line**. Its **Opacity** is always 100 %.
- Change the color, the **Width** and the **Opacity** of the **Selection halo**.

If a color is near the color of a data layer, the panel shows a warning. It can be difficult to see the difference between two layers that have near colors.

The **Alerts hue & confidence key** shows the colors of the two alert confidence levels.

## Saved configurations

A configuration keeps the settings of your maps in a file. The file name ends in ".mpky". A configuration keeps these items:

- The visible layers, their intensity and **Show cell boundaries**.

- The colors, the widths and the opacity of the lines.

- The basemap that the map shows, the imagery date and the zoom.

- The loss years and the alert dates.

Each configuration keeps the settings of the two map groups, **Post-2020 & Alerts** and **EF**. For each group, it keeps the visible layers, their intensity and the basemap. Refer to [Map groups](#map-groups).

### Where the app keeps the configurations

The app keeps each configuration as one file in one folder on the computer that runs the app. The **Saved configurations** list shows the files in that folder. The list is the same for each person who uses the app, from each browser and each device.

The panel shows the folder after "Folder:". Push **Copy** to copy the folder path.

To use a different folder, set `ui.map_configurations_dir` in the configuration file, then start the app again. In a Docker installation, the default folder is in the `/data` volume.

### Save a configuration

1. Push **Configuration**.
2. Push **Save as new…**.
3. Type a name in **Name of the new configuration**, or keep the name that the app gives.
4. Push **Save**.

The app writes the file in the folder immediately. The browser does not download a file. If a configuration with the same name exists, the app asks you. Push **Replace** or **Cancel**.

### Use a configuration

1. Push **Configuration**.
2. In **Saved configurations**, select the configuration.
3. Push **Use**.

The app applies the settings of each group to the maps of that group. The panel then shows the name and the groups, for example "Using mapkey_0001.mpky: Post-2020 & Alerts, EF". The list shows "in use" next to that configuration.

A file from an earlier version can have settings for only one map group. If it has no settings for the group of this map, the panel shows "<name> has no settings for this map. It covers: <groups>".

### Save changes to a configuration

After you use a configuration, the **Configuration** chip shows its name. If you then change the layers, the intensity, the basemap, the colors or the lines, the chip shows "<name> - unsaved changes". The app does not compare the zoom, the imagery date and the time filters.

To keep the changes in the same configuration, push **Configuration**, then push **Save changes to <name>**.

### Rename or delete a configuration

1. Push **Configuration**.
2. In **Saved configurations**, select the configuration.
3. Push **Rename** or **Delete**.
4. For **Rename**, type the new name, then push **Rename**. For **Delete**, read the message "Delete this file? <path>", then push **Delete**.

**Delete** removes the file from the folder. The map keeps its current settings.

### Copy a configuration to or from your computer

- To get a copy of a configuration as a file, select it in the list, then push **Download a copy**. The browser downloads the file.

- To add a configuration file from your computer, push **Add from this computer…** and select the file. The app copies the file into the folder and uses it. If a configuration with the same name and different settings exists, the app asks you before it replaces it.

If the file is not a correct configuration file, the map does not change. The panel shows an error, for example "This is not a Map Key template file."

### Configurations from an earlier version

An earlier version kept the configurations in the browser. If the browser has such configurations, the panel shows "Configurations an earlier version kept in this browser: <n>." Push **Move them to the folder** to write them into the folder.

## Basemaps

The basemap is the map image below the boundaries and the layers. The **Basemap & comparison** panel shows only the basemaps that you can use.

| Basemap | Necessary credential | Dates | Map |
|---|---|---|---|
| **OpenStreetMap** | None | No | Both maps |
| **Satellite** | A key for your tile provider, outside the **Settings** page. Refer to [The Satellite basemap](#the-satellite-basemap). | No | Both maps |
| **Google Maps** | Google Maps | No | Both maps |
| **Google Satellite** | Google Maps | No | Both maps |
| **Planet** | Planet | Month | Map of one location only |
| **Sentinel-2 (Copernicus Data Space)** | Copernicus (CDSE) | Day | Both maps |
| **Light map** | Your own free CARTO key, outside the **Settings** page. Refer to [The Light map basemap](#the-light-map-basemap). | No | Both maps |

Add the Google Maps, Planet and Copernicus (CDSE) credentials in **Settings > Credentials**. Refer to [Settings](06-settings.md).

### The Sentinel-2 basemap

In the Docker image, **Sentinel-2 (Copernicus Data Space)** is on when the container starts for the first time. The container makes `/data/config.yaml` from `config.example.yaml`, and that file turns on the Copernicus provider. You only add the **Instance ID** on the **Copernicus (CDSE)** card in **Settings > Credentials**. Then the basemap shows in the **Basemap & comparison** panel.

**NOTE:** An installation from an earlier image keeps its old `/data/config.yaml`, because the container never changes a configuration file that exists. In that file, the Copernicus provider is off (`cdse_enabled: false`) and the tile template is empty. The basemap does not show until you change the file. Copy the `cdse_` lines below `maps:` from `/app/config.example.yaml` in the container. Refer to [The configuration file](06-settings.md#the-configuration-file).

### The Satellite basemap

No part of the **Settings** page can set the key of the **Satellite** basemap. The app shows this basemap only if you do these steps:

1. Put the key in the environment variable `SATELLITE_TILES_API_KEY`. You can also put it in a Docker secret with the same name, or, when the app runs on a Windows computer (directly or in WSL), outside Docker, in the Windows Credential Manager. In the Docker image, use the environment variable or the Docker secret.
2. In the configuration file, set `maps.satellite_tiles_url_template`. The value must contain `__APIKEY__` where the key goes.
3. In the configuration file, set `maps.satellite_tiles_attribution`.
4. Restart the app.

**NOTE:** The app does not use a key that you write in `maps.satellite_tiles_api_key`.

### The Light map basemap

The **Light map** basemap is a light-gray map (CARTO Positron) that makes colored layers easy to see. The app does not include a key, and it shows this basemap only after you add your own key. Until then, OpenStreetMap stays the default. When the key is set, **Light map** is the default basemap of the **EF** map group. The **Post-2020 & Alerts** map group keeps OpenStreetMap as its default. Refer to [Map groups](#map-groups). To use it:

1. Get a free CARTO basemaps key at <https://carto.com/basemaps/apikey/>.
2. Put the key in the environment variable `LIGHT_TILES_API_KEY`. You can also put it in a Docker secret with the same name, in the Windows Credential Manager (only when the app runs on a Windows computer (directly or in WSL), outside Docker), or in the encrypted secret store (as for **Satellite**). In the Docker image, use the environment variable or the Docker secret. No part of the **Settings** page sets this key.
3. In the configuration file, set `maps.light_tiles_url_template` to `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png?key=__APIKEY__`. Keep `__APIKEY__` where the key goes.
4. In the configuration file, set `maps.light_tiles_attribution` to `© OpenStreetMap contributors, © CARTO`. The map must always show this credit (<https://carto.com/attribution/>).
5. Restart the app.

**Free use.** Terms read on 2026-11-12 at <https://carto.com/legal/basemap-terms> (last updated 2026-09-29): CARTO gives the basemap at no charge to a customer who uses a CARTO-issued key, up to 5,000,000 tile requests each calendar month for non-commercial use and 1,000,000 each calendar month for commercial use. Above these limits, you need a paid CARTO Basemaps plan. Read the current terms before you deploy, because CARTO can change them.

### Select a basemap

1. Push **Basemap & comparison**.
2. Push the name of the basemap.

The app keeps your selection for the next map of the same map group. If you did not select a basemap for a map group, the app uses the default basemap of that group. If your basemap is not available, the map shows **OpenStreetMap**. For the **EF** map group, the default basemap is **OpenStreetMap**.

If the basemap tiles do not load, the map shows one of these messages:

- For a basemap without dates: "Basemap tiles unavailable — check the provider key."

- For a basemap with dates: "Basemap tiles unavailable — check the provider key or selected period."

### Select the imagery date

A basemap with dates shows no image until it has a date.

For **Planet**, the map shows "Select a year and month to load imagery." Do these steps:

1. Push **Choose date** in the message. You can also push **Basemap & comparison**.
2. Move the **Imagery as of** slider. You can also type the month in the box as YYYY.MM, for example 2024.03.

For **Sentinel-2 (Copernicus Data Space)**, the date is today when you open the map. To change it, type a date in **Imagery as of**. The map shows the most recent imagery on or before that date.

## Swipe compare

The swipe compare shows two imagery dates on one map. Time A is on the left. Time B is on the right. You can use the swipe compare only on the map of one location, with a basemap that has dates.

1. Push **Basemap & comparison**.
2. Push **Compare A / B**.
3. Select the date for **Time A**.
4. Select the date for **Time B**.
5. Push **Apply**.

Until you push **Apply**, the map does not change, and the panel shows "Set Time A and Time B, then Apply." When you push **Apply**, a vertical line divides the map. To change the dates, select the new dates and push **Apply** again. A grip on the line shows the two dates, for example "◀ 2024.03 │ 2025.03 ▶". The **Basemap & comparison** chip also shows the two dates.

To move the line, do one of these steps:

- Move the grip with the pointer.

- Push the grip, then push the arrow keys. The line moves 5 % each time that you push an arrow key.

- Push **Home** or **End** to move the line to the left edge or the right edge.

To stop the swipe compare, push **Compare A / B** again.

If the basemap has no dates, **Compare A / B** is not available. The panel shows "Compare is unavailable: this basemap has no dates to pick."

## Time filters on the map

The **Date periods** chip opens the **Time filters**. These filters change only the map. They do not change the table.

When you open the map, it uses the loss years and the alert dates of the tab.

If the area is too large for local analysis, the panel shows "This panel is not yet populated."

### Select the loss years

1. Push **Date periods**.
2. Select the first year in the left box.
3. Select the last year in the right box.

To select all the years, push **Full range**.

To select years that are not in one continuous range, do these steps:

1. Push **Choose specific years…**.
2. Select the checkbox of each year that you want.
3. Push **Done**.

If the years are not continuous, the panel shows "Showing the exact years selected — this is not a continuous range. Edit in the list view." To change the years back to a continuous range, push **Edit as range**.

### Select the alert dates

The alert dates control shows **Alert dates:** and the range, or **Alert dates: any**.

1. Push **Date periods**.
2. Push the alert dates control.
3. Do one of these steps:
   - Push **Post TCL** or **Year to Date**.
   - Type a date in **Start Date:** and in **End Date:**, then push **Apply range**.

**Post TCL** selects all the alert dates that the data has. **Year to Date** selects the dates from 1 January of this year to the last alert date.

### Make the time filters small

Push the arrow next to **Time filters** to make the panel small. A short summary shows the loss years and the alert dates, for example "Loss years 2021–2023" and "Alerts any".

## The alerts tab

The **RECENT DISTURBANCE ALERTS** tab shows the alerts for each location in the list. The toolbar has the alert window control, **⬇ Download CSV** and **View all locations**. For the CSV file, refer to [Exports](05-exports.md).

### Change the alert window

The alert window control shows **Alerts**, the start date and the end date. If you set your own dates, it also shows **(custom)**.

1. Push the alert window control.
2. Do one of these steps:
   - Push **Post TCL** or **Year to Date**.
   - Type a date in **Start Date:** and in **End Date:**, then push **Apply range**.
3. Push **×** to close the control.

You cannot select dates before the first alert date or after the last alert date. The control shows the range in the text "Alerts are counted from <date> through <date>, the latest date in the alerts data. Both dates are included." If the latest date could not be confirmed, the line says so. When you set your own end date, the line names that date instead. If the list does not record where its end date came from, the line does not appear.

To go back to the default range, push **Reset to Auto**.

If there is no data yet for this year, **Year to Date** is not available.

The alert window changes the table and the CSV file. When you open the map of a location from this tab, the map uses the same alert dates.

## The EMISSIONS FACTOR tab and its map

The **EMISSIONS FACTOR** tab shows the emission factors for each location. For the columns, see [03-analysis-and-results.md](03-analysis-and-results.md). The tab has the **View all locations** button. It also has a **MAP** button in the row of each location, but only when the app has the dataset **Tree-cover loss for emissions accounting (2001-2025)**. Refer to [06-settings.md](06-settings.md).

When you push **MAP** in a row of this tab, the map of the location opens with the layer **EF look-back pixel window**. This map does not have the layers **JRC pixel window**, **SBTN pixel window**, **TCL pixel window** and **Alerts pixel window**. To see these layers, open the map from the **POST-2020 RISK ASSESSMENT** tab or the **RECENT DISTURBANCE ALERTS** tab.

The layer shows the pixels of tree cover loss that the emission factor can count. It shows more pixels than the pixels that have emissions more than zero. The information about a cell and the line "Data:" name the layer "TCL for emissions". Refer to "Information about a cell" below.

The panel **Time filters** has the control **Emissions look-back years** for this layer. At first, it shows the 20 years that the factor uses for the **Reporting year** of the tab. The collapsed panel shows, for example, "Emissions look-back 2006–2025". You change the years in the same way as the loss years. Refer to "Select the loss years" above.

**NOTE:** The control **Emissions look-back years** changes only the map. It does not change the emission factors in the table.

The map key has the same **Legend** as the other maps. The layer **EF look-back pixel window** has its own checkbox and its own intensity control in the **Layers** panel.

## Cell detail and map resolution

The map of one location shows the data in cells. A native cell is one source pixel. In the native view, the map shows the message "10 m pixels: darker alerts are highest confidence, lighter are high."

The **Cell detail** chip sets the cell size:

- **Max resolution** asks for the smallest cells that the map can show.

- **Auto resolution** lets the app select the cell size for the zoom.

The chip shows the mode and the ratio of the cell size to the source pixel. For example, **Cell detail · Max resolution, 1x** shows native cells. **Cell detail · Auto resolution, 4x** shows cells that are 4 times the source pixel.

Each time that you open the map of a location, the mode is Max.

### Change the cell detail

Push **Cell detail**. The mode changes from Max to Auto, or from Auto to Max.

### When Max is not possible

Sometimes the map cannot show native cells. Then the chip shows Auto and a warning mark. Push the warning mark or put the pointer on it to read the cause:

- "Native cells are smaller than a screen pixel at this zoom. Zoom in for Max resolution."

- "Native cells cannot be drawn for a view this large. Zoom in for Max resolution."

### Views with larger cells

When the cells are larger than the source pixels, each cell is a summary of many pixels. A cell with color shows that loss or alerts are in that cell. The size of the square in the cell shows the part of the pixels with loss or alerts.

On the map of the **EMISSIONS FACTOR** tab, the square in a cell also shows the years of the loss. The size of the square shows the part of the cell with loss. The square has rings in groups of five years. The oldest loss is on the outside, and the newest loss is at the center. The area of each ring shows its part of the loss.

When you zoom out from the native view, the map shows "Zoomed out: alerts show density by square size. Zoom in to 10 m pixels to see confidence." The message closes after 8 seconds.

If the server makes the cells larger to stay in its limits, the map shows "Coarsened to fit the budget — <n>x source".

If you zoom out too far, the map shows "Zoom in to see map data. At this zoom the cells would be smaller than 2 screen pixels."

### The zoom chip

The zoom chip shows the zoom level, for example **Live zoom 14**. Push it to see the scale:

- The ground distance of one screen pixel, for example "~9 m per screen pixel".

- The ground size of one cell, for example "~10 m cells".

- The ratio of the cell to the source pixel, for example "cells are 1x source".

**NOTE:** These sizes are approximate values at the equator. The east-west ground size changes with latitude.

## Information about a cell

Put the pointer on a cell to see its data. You can also move the focus to the map. The map then gives the data for the cell at the center of the map.

The cell data shows:

- The position of the cell, for example "Cell 12 / 40".

- One line for each layer, for example "TCL: loss" or "Alerts: highest confidence".

- In a view with larger cells, the density: low, medium or high.

- On the map of the **EMISSIONS FACTOR** tab, in a view with larger cells, one line for each group of five years with loss, for example "2016–2020: about 1.16 ha (38 % of cell)". The area is an approximate value.

Other cell states are "Neutral: all pixels calculated, none positive for this selection." and "Not mapped: nothing calculated here."

## Dataset versions

The **Dataset versions** panel shows the data version of each layer, for example "TCL: <date>".

If the list did not record its data versions, the chip shows **Latest data**. The panel tells you that the map shows the latest available data. To record the versions, run the list again.

## Clear the map data

The map of one location keeps its calculated map data on your computer. You can remove this data. The map calculates the data again the next time that you open it.

**NOTE:** The two clear actions do not remove the location, its boundary or the figures in the table.

### Clear the data of one location

1. Push **Clear map data**.
2. Push **Clear**.

This action removes the stored map data of the location. It keeps the cells that other lists also use. The panel tells you the quantity of data that it removed.

### Hard clear the data of one location

**WARNING:** Make sure that you read the list names in the dialog. A hard clear also removes the map data that other lists use, and their maps must calculate again.

1. Push **Clear map data**.
2. Push **Hard clear…**.
3. Read the dialog. If other lists use this data, the dialog gives their names.
4. Push **Hard clear** to continue, or push **Cancel** to stop.

To clear the map data of many lists, use **Settings**. Refer to [Settings](06-settings.md).

# Analysis and results

This page tells you how to analyze a list and how to read the results of the analysis.

## When the app analyzes a list

The app analyzes a list in two cases:

- When you push **Upload & analyze** on the **Create a new list** page.
- When you push **Run again with current data** for a list that you have.

The app analyzes each location in the list one at a time. The results of a location come into view only when the analysis of that location is complete. Refer to [The rule for incomplete results](#the-rule-for-incomplete-results).

## Monitor the analysis of an upload

After you push **Upload & analyze**, the **Analyzing upload…** page comes into view. This page shows a progress bar. If the job waits for the server, the page also shows "Waiting in queue…".

When the app has the number of locations in the file, the page shows a count. An example is "57 / 278 plots analyzed". This count tells you that the app analyzed 57 of the 278 locations.

You can go to a different page while the analysis continues. The **Location Lists** page then shows a message, for example "Upload in progress — 57 / 278 plots analyzed." To go back to the progress page, push **Resume**.

If the list has emission factors, the page shows one progress row for each analysis. The first row is **POST-2020 RISK ASSESSMENT + RECENT DISTURBANCE ALERTS**. The second row is **EMISSIONS FACTOR**. Each row has a count, for example "57 / 278 plots analyzed". When all rows are complete, the page shows "Saving results…".

If you push **Halt & commit** during the emissions pass, the list keeps the Post-2020 and alerts results for each location that the app analyzed. The list marks the emission factors as not complete for the locations that the pass did not reach.

### Stop the analysis of an upload

The **Analyzing upload…** page has two buttons that stop the analysis. You can push them only while the analysis continues.

**WARNING:** Do not push **Cancel** if you want to keep the results. **Cancel** deletes the upload and all of its results.

- Push **Cancel** to stop the analysis and discard the upload. The page then shows "Upload canceled.".
- Push **Halt & commit** to stop the analysis and keep the locations that the app analyzed. The page then shows "Halting upload and committing analyzed locations…".

**CAUTION:** Do not use a list from **Halt & commit** as a complete result. The list does not contain the locations that the app did not analyze.

After **Halt & commit**, the **List created** page shows a note, for example "list load was incomplete at 57 out of 278 locations". The app marks this list as incomplete. Refer to [The rule for incomplete results](#the-rule-for-incomplete-results).

### Review and commit the list

When the analysis of all locations is complete, the **Review analyzed records** page comes into view. The **Location Lists** page then shows "An upload is waiting for your review." and a **Review** button.

The **Review analyzed records** page shows three numbers:

- **Locations**: the number of locations in the file.

- **Analyzed OK**: the number of locations that the app analyzed without an error.

- **Errors**: the number of locations that have an error.

A table below the numbers shows each location. Its columns are **Load order**, **Name**, **Phase**, **Status** and **Explanation**. **Phase** tells you if the error occurred when the app read the file (**Parse**) or during the analysis (**Analysis**). **Status** is **OK** or **Error**. **Explanation** tells you the cause of an error.

To keep the list, do these steps:

1. Read the table and make sure that the results are correct.
2. Push **Commit list**.
3. When the **List created** page comes into view, push **View list**.

If you do not want the list, push **Discard**.

**NOTE:** Do not wait too long before you push **Commit list**. The app keeps an upload that you do not commit for a limited time only. After that time, the app shows "Upload expired".

## Run a list again

Use **Run again with current data** to analyze a list again with the dataset versions that the app uses now. This button is on the results page of the list. It is also in the **Actions** menu of the list on the **Location Lists** page.

If a dataset changed after the last run of a list, the **Last Processed** column of the **Location Lists** page shows **Newer data available**.

For the switch that chooses the data for a run, refer to "Update a list" in [Lists of locations](02-lists.md). Reading WRI's list has a small cost, shown before you press **Run again**.

To run a list again, do these steps:

1. Push **Run again with current data**.
2. Read the dialog. It reads the Global Settings. The status line says which setup the dialog uses. When the switch is off, it shows one of these:

   - "Off. This run reads the Global Settings (no setup in use)."
   - "Off. This run uses the Global Settings: (name), loaded (date)."
   - "Off. This run uses the Global Settings: (name), editions up to (asOf), loaded (date)."
   - "Off. This run uses the Global Settings: (name), loaded (date), changed by hand since."

3. Read the datasets that changed after the last analysis. The dialog shows "Changed since (list name) was run:" and one line for each dataset that changed. If no dataset changed, it shows "No dataset has changed since (list name) was run.".

   **WARNING:** Read the cost estimate before you continue. A run that reads data from WRI online causes a charge to your AWS account.

4. Choose the data for this run. The switch and its status line are described in "Update a list" in [Lists of locations](02-lists.md).
5. If the dialog shows "Read from WRI online, billed to your AWS account:", read the cost estimate below it. Then select **I understand this run is billed to my AWS account.**
6. Below the question "How should the new run be applied?", select **Update this list** or **Create a new copy**:

   - **Update this list**: the new run replaces the results of this list. The name, notes and dates of the list stay.

   - **Create a new copy**: the app makes a new list with the same locations. The old list does not change, thus you can compare the two lists.

7. If you selected **Create a new copy** and the dialog asks "Carry over visualization tags", select or clear **Yes**. Refer to [Maps](04-maps.md) for visualization tags.
8. Push **Run again**.

If you do not want to run the list again, push **Cancel** in the dialog.

### Monitor a run again

If you selected **Update this list**, the results page shows the results of the previous run while the new run continues. The page shows two lines, for example:

- "Showing the previous run, processed 10/1/2026."

- "Updating this list: 57 of 278 locations analyzed."

During this time, the **Run again with current data** button is not on the page. The **Location Lists** page shows **Updating** for this list. If the update fails, the page shows "This update did not finish:" and the cause. The app keeps the previous results.

If you selected **Create a new copy**, the app opens the new list. The page shows a line, for example "Running with current data: 57 / 278 locations analyzed.". The new list is incomplete until the run is complete. If the run fails, the page shows "This run did not finish:" and the cause.

**NOTE:** The app does not have a button that stops a run again.

## The rule for incomplete results

The app does not show a number for a location until the analysis of that location is complete. The app does not show a total for a list until the analysis of all its locations is complete. This rule prevents a result that is only a part of the full result.

The app also prevents exports until the analysis is complete. Refer to [Exports](05-exports.md).

The rule also applies to the emission factors. While one location of the list has no finished emissions analysis, the **EMISSIONS FACTOR** tab shows no factor for any location. The tab shows this text: "Computing emissions factors. No factor is shown until every location has finished." The status of each location is **Processing…**. The button **⬇ Download CSV** of the tab is not available until every location has finished.

The label **Yield needed** is not a state of the analysis. It tells you that the location has no yield for the year that you selected. Refer to "The columns of the EMISSIONS FACTOR tab" below.

### The state labels

If the analysis of a location is not complete, each result cell of that location shows a state label instead of a number. The same labels show in the **Location Details** drawer.

| Label | Meaning |
|---|---|
| **Idle** | The app did not analyze this location. For example, **Halt & commit** stopped the analysis before this location. |
| **Requested** | The work for this location is in the queue. |
| **Processing…** | The app does the work for this location now. |
| **Failed** | The analysis of this location had an error. The location has no results. |
| **Stale** | The alerts results of this location are out of date. This label shows only for the alerts analysis. |
| **Not available** | The app cannot read the state of this location. |

### The incomplete marks for a list

If the analysis of a list is not complete, the app shows these marks:

- On the results page, below the name of the list: a note. An example is "Incomplete — 57 of 278 locations analyzed (20%)". The percent stays at 99% or less until the list is complete.

- If the app cannot count the analyzed locations, the note is "Incomplete — could not confirm how many locations were analyzed".

- On the **Location Lists** page: the mark **Incomplete** next to the name of the list.

- In the **All locations** row of the results table: a count instead of the totals, for example "221 of 278 pending".

When the analysis of the list is complete and some locations have an error, the totals in the **All locations** row do not include those locations. The row then shows an information button (ⓘ) next to each total. Push it to read a note, for example "Totals for 270 of 278 locations: the locations with errors (8) are not included." If all of the locations have an error, the row shows "N of M without data" instead of the totals. An example is "278 of 278 without data". These locations will not change, because their analysis stopped with an error.

The results page shows two more lines only after the analysis of the list is complete:

- The data that the run read from WRI online. The line gives the quantity in MB, the number of requests and the cost at AWS list prices.

- The processing time, for example "Processing time 19 min 47 s (14:21-14:41)". The clock times are in the time zone of your browser.

## The results page

The top of the results page shows this information about the list:

- The name of the list and the **Run again with current data** button.

- The number of locations, for example "278 locations".

- The commodity, after "Commodity:", if the list has one.

- The date of the last run, after "Analysis updated:".

- A line that starts with "Data:". This line shows the dataset profile and the range of dates of the datasets that the run used. Put the pointer on the line to see one line for each dataset. If the run did not record the dataset dates, the line shows "Data vintage: not recorded". The line is one of these:

| Data line | When |
|---|---|
| "Data: Latest (manifest), WRI's list read on (date)" | Your Global Settings were Latest (manifest) and the run read WRI's list. |
| "Data: Latest (manifest) for this run, WRI's list read on (date). Global Settings: (name)" | The switch was on. |
| "Data: WRI's list saved on (date). WRI's list could not be read when the run started, so this run is not Latest." | The run used the saved list. |
| "Data: Latest (manifest) setup, from a saved WRI list (not read when the run started)" | A run made before this change. |
| "Data: (setup name)" | Any other Global Settings. |

The information bubble of the alerts date control names the alerts edition and its date, for example "Alerts edition of (date)".

Refer to [Settings](06-settings.md) for dataset profiles and dataset versions.

### The tabs

The results page has one tab for each analysis of the list:

- **POST-2020 RISK ASSESSMENT**: forest loss after 2020 and the drivers of tree cover loss.
- **RECENT DISTURBANCE ALERTS**: recent disturbance alerts.
- **EMISSIONS FACTOR**: the emission factors for a reporting year.

A tab shows only if the list has that analysis.

### The toolbar

Each tab has a toolbar above the table. The toolbar has these controls:

- **HECTARES** and **% OF LOCATION**: these buttons set the unit of the loss and alert columns. **HECTARES** shows the area in hectares (ha), with two decimals. **% OF LOCATION** shows each value as a whole-number percent of **Size (ha)**.

- **Filter Loss Years:** (**POST-2020 RISK ASSESSMENT** tab only): this control sets the years that the **SBTN** and **JRC** columns include. **All** selects or clears all years. The table changes immediately. You do not have to run the list again. If you clear all years, the loss columns show "—".

- The alerts date range (**RECENT DISTURBANCE ALERTS** tab only): this control sets the dates that the alert columns include. It has the presets **Post TCL** and **Year to Date**. The table changes without a new run. Refer to [Maps](04-maps.md) for more about the date range.

- **Reporting year** (**EMISSIONS FACTOR** tab only): this control sets the year of the emission factors. The tab has no **HECTARES** button and no **% OF LOCATION** button.

- **⬇ Download CSV**: refer to [Exports](05-exports.md).

- A button that opens a map of all locations: refer to [Maps](04-maps.md).

Some column headings have an information button. Push it to read what the column shows.

### Use the table

- The first row is **All locations**. When the analysis of the list is complete, this row shows the total of each column.

- The table shows 50 rows on each page. Push **Previous** or **Next** to go to a different page. The text between the buttons shows the page number, for example "Page 1 of 6".

- To sort the table, push a column heading. Push it again to change the sort direction. Push it a third time to remove the sort.

- At first, the app sorts the table by the **Visualization** column.

- A loss or alert value that is more than zero has a highlight color.

- To open the **Location Details** drawer, push **DETAILS** in the row of a location.

- To open the map of a location, push **MAP** in the row of a location. Refer to [Maps](04-maps.md).

## The columns of the POST-2020 RISK ASSESSMENT tab

"Post-2020" loss is tree cover loss from 1 January 2021. By default, the loss years are 2021 to 2025.

| Column | What it shows | Unit | Datasets |
|---|---|---|---|
| **Order** | The sequence in which the app loaded the locations, from 1. This number is not the Location ID. | Number | None |
| **Location Name** | The name of the location. | Text | None |
| **Size (ha)** | The measured area of the location. The app adds the ground area of each 10 m pixel in the location. | ha | Pixel area |
| **SBTN** | The area of tree cover loss in the selected loss years, on land that the SBTN Natural Lands map shows as forest at the end of 2020. | ha or % | Tree-cover loss year, SBTN natural forests |
| **JRC** | The area of tree cover loss in the selected loss years, on land that the JRC Global Forest Cover 2020 map shows as forest at the end of 2020. | ha or % | Tree-cover loss year, JRC global forest cover 2020 |
| **Dominant Driver** | The driver class with the largest area of tree cover loss in 2001–2025. | Text and % | Tree-cover loss drivers |
| The seven driver classes | The area of tree cover loss for each driver class in 2001–2025. Push ⊞ in the **Dominant Driver** heading to show these columns. Push ⊟ to hide them. | ha | Tree-cover loss drivers |
| **Visualization** | The state of the map data for the location, and a button for it. Refer to [Maps](04-maps.md). | Text | None |

JRC Global Forest Cover 2020 does not distinguish natural from planted forest.

**CAUTION:** Do not add the **SBTN** and **JRC** values together. The two forest maps are independent maps. Compare them, but do not combine them.

**CAUTION:** Do not use the driver values as post-2020 loss. The driver values are for 2001–2025. They come from a map with a resolution of approximately 1 km. The app does not compare them with a forest map. For a small location, use them only as an indication.

### The Dominant Driver values

The **Dominant Driver** cell shows one of these values:

- A driver class and its percent of the loss, for example "Permanent agriculture · 64%".

- "Mixed · top: (class) (percent)%": no single class is more than 50% of the loss. The cell shows the largest class.

- "Mixed (tie)": two or more classes have the same largest area.

- "None detected": the loss area with a driver is less than the minimum area. By default, the minimum area is 0.01 ha.

The seven driver classes are **Permanent agriculture**, **Hard commodities**, **Shifting cultivation**, **Logging**, **Wildfire**, **Settlements and infrastructure** and **Other natural disturbances**. Push the information button of a class to read its definition.

## The columns of the RECENT DISTURBANCE ALERTS tab

This tab has the columns **Order**, **Location Name**, **Size (ha)** and **Visualization**, as the other tab. It also has three alert columns below the heading **Disturbance alerts (high + highest confidence)**.

| Column | What it shows | Unit | Datasets |
|---|---|---|---|
| **Alerts in Natural Forest (SBTN)** | The area of alerts in the date range, on land that the SBTN Natural Lands map shows as forest. | ha or % | Disturbance alerts, SBTN natural forests |
| **Alerts in JRC Forest** | The area of alerts in the date range, on land that the JRC Global Forest Cover 2020 map shows as forest. | ha or % | Disturbance alerts, JRC global forest cover 2020 |
| **All Alerts** | The area of all alerts in the date range, in the full location. | ha or % | Disturbance alerts |

The alert columns include only high-confidence and highest-confidence alerts. By default, the date range starts on the day after the last available tree cover loss year. Open the alerts date control: a line in it tells you the range, for example "Alerts are counted from 2026-01-01 through 2026-10-01, the latest date in the alerts data. Both dates are included.". If that date could not be confirmed, the line says so. If the list does not record where its end date came from, no line appears. When you choose your own dates, both dates are included.

## The columns of the EMISSIONS FACTOR tab

This tab shows the 20-year discounted emission factors of each location, for one reporting year. The tab shows only if you selected **Emissions factors (direct land-use change)** when you made the list, or if you added the emission factors later. Refer to [Lists of locations](02-lists.md).

The tab has a table with one row for each location. Above the table, the tab shows the control **Reporting year** and the line that tells you the method. An example is: "20-year discounted emission factors for 2025, using emissions from 2006 to 2025, in MgCO2e per Mg production." The control shows the years that have a yield. The latest year shows, for example, "2025 (latest)".

| Column | What it shows | Unit |
|---|---|---|
| **Order** | The sequence in which the app loaded the locations, from 1. | Number |
| **Location Name** | The name of the location. | Text |
| **Commodity** | The commodity of the location. | Text |
| **Status** | The status of the emission factor of the location. Refer to the list below. | Text |
| **Total (sum of gases)** | The sum of the factors of the three gases. The app adds the three rounded values. Push ⊞ in the heading to show the columns of the gases. Push ⊟ to hide them. | t CO2e / t |
| **CO2**, **CH4**, **N2O** | The factor of each gas. CH4 and N2O are in CO2 equivalents. | t CO2e / t |
| **Area (ha)** | The area of the location. | ha |
| **Yield (kg/ha)** | The yield of the location for the selected year. | kg/ha |
| **Production (t)** | The area multiplied by the yield. | t |
| **Visualization** | The state of the map data for the location, and a button for it. Refer to [Maps](04-maps.md). | Text |

The column **Status** shows one of these values:

- **OK**: the location has a factor for the selected year.

- **Yield needed**, with the button **Add yield**: the location has no yield for the selected year. The factor cells are empty. Refer to "Add a yield" in [Lists of locations](02-lists.md).

- **Error**, with a note: the analysis of the location had an error. The location has no factor. Refer to [Problems and corrective actions](07-troubleshooting.md).

- **Processing…**: the analysis is not finished. Refer to "The rule for incomplete results" above.

Some cells have a note:

- "No tree cover loss counted in 2006-2025": the total is 0, because the app counted no tree cover loss in the 20 years. The years are those of the reporting year.

- The mark ⚠ in front of a total: "Outside tree cover loss coverage; result not reliable". Do not rely on the factor. A location outside the tree cover loss data for emissions shows **Error** with "2003 - No tree cover loss data" and no factor; refer to [Problems and corrective actions](07-troubleshooting.md). The mark shows only on results from an earlier version of the app; it goes away when you push **Run again with current data**.

**NOTE:** The tab does not show a total for the list. Each factor is for one location. The app does not add the factors or find an average, because overlapping locations are counted two times. The tab shows this text below the table.

**CAUTION:** Do not use a factor from a different reporting year as the factor for this year. Each year has its own yield and its own 20 years of loss.

The table has the same search, filter, sort and page controls as the other tabs. To open the **Location Details** drawer, push **DETAILS**. To open the map of the location, push **MAP**. Refer to [Maps](04-maps.md).

### How the app calculates the factors

Push the link **How these factors are calculated** below the table to read the method in a drawer. These are the rules:

- The app counts only tree cover loss that qualifies for emissions. It treats all of this loss as deforestation. The factors are for crops, one location at a time. They are not for animal products, pulp and paper, or sourcing regions.

- The emissions are gross emissions. The app does not subtract regrowth.

- The app weights the loss of the 20 years that end in the reporting year. A loss in the reporting year has a weight of 0.0975. Each earlier year has a weight that is 0.005 less. A loss 19 years earlier has a weight of 0.0025. The weights add up to 1.

- Production is the area multiplied by the yield. You give the yield in kg/ha for each location.

- CH4 and N2O are in CO2 equivalents (100-year values). Thus the app can add the three gases.

- The app rounds each factor to four decimals. The unit is MgCO2e per Mg production (t CO2e / t).

## The area reconciliation mark

For some locations, the app knows the area that you requested. An example is a point location with a radius, or a ring around a point. The app compares the measured **Size (ha)** with the requested area.

If the difference is more than a limit, the app shows a mark next to the measured area. An example of the mark is "ⓘ Not reconciled with the requested size (−12.5%)". The percent is the difference between the measured area and the requested area. By default, the limit is 10%.

The mark shows in the **Size (ha)** column of the two tabs and next to "Total area:" in the **Location Details** drawer. The app does not change the measured value. The mark only tells you that the value is different from the requested size.

**CAUTION:** If a location has this mark, examine the location before you use its results. The measured area is the area that the app analyzed. All percent values use this measured area.

A location with a polygon boundary has no requested area. Thus, it never has this mark.

## The Location Details drawer

To open the **Location Details** drawer, push **DETAILS** in the row of a location. To close it, push **×**.

### The header of the drawer

The header has **⬇ Download CSV** and **Download PDF**. If the list has emission factors, **Download PDF** can open a menu of reports. Refer to [Exports](05-exports.md).

If the analysis of the location is not complete, you cannot push these buttons. The header then shows a state label next to the buttons, for example **Processing…**.

### The sections of the drawer

The drawer has these sections, from top to bottom:

1. **The map.** This shows the boundary of the location. It shows when the post-2020 analysis of the location is complete. If you open the drawer from the **EMISSIONS FACTOR** tab, the map shows the layer **EF look-back pixel window**. Then the map also shows when only the emissions analysis of the location is complete. Refer to [Maps](04-maps.md).
2. **The location.** The heading is the name of the location. Below it, "Total area:" shows **Size (ha)** and, if necessary, the area reconciliation mark. You can change **Name** and **Notes** here. Push **Save** to keep the change. The name must not be empty.
3. **Post-2020 Forest Loss.** A bar chart shows the loss in each year, with one bar for **SBTN** and one bar for **JRC**. A table below the chart has the rows **SBTN Loss in ha** and **JRC Loss in ha**. The column **All years** shows the total. Each year has its own column. Each value shows the area in ha and its percent of the total area. If there is no loss, the section shows "No post-2020 loss recorded.".
4. **Recent Disturbance Alerts.** This section shows only if the list has the alerts analysis. The line "Alerts window:" shows the start date and the end date. Three bars show **Alerts in Natural Forest (SBTN)**, **Alerts in JRC Forest** and **All Alerts**, in ha and as a percent of the total area. If there are no alerts, the section shows "None detected".
5. **Drivers of Tree Cover Loss 2001–2025.** Push ⊞ to show a pie chart of the driver classes. The legend divides the classes into two groups: "Drivers of temporary disturbances" and "Drivers of deforestation". Each class shows its area in ha and its percent of the total area. Below the chart, "Dominant driver:" shows the dominant driver. If there is no driver data, the section shows "No driver attribution available.".

6. **Emissions factors (direct land-use change).** This section shows only if the list has emission factors. It follows the drivers section. The unit line shows "t CO2e / t". A table has one row for each reporting year. The columns are **Reporting year**, **Total (sum of gases)**, **CO2**, **CH4** and **N2O**. The latest year shows, for example, "2025 (latest)". A year with no yield shows "Yield needed" in place of numbers. A location outside the tree cover loss data for emissions shows **Error** with "2003 - No tree cover loss data" and no factor. Below the table, a line tells you each year that has the note "Outside tree cover loss coverage; result not reliable"; this note shows only on results from an earlier version of the app, and it goes away when you push **Run again with current data**. While the emissions analysis is not finished, the section shows **Processing…**.

### When the sections show results

Each section that has results shows them only when its analysis is complete. Until then, the section shows a state label instead, for example **Processing…** or **Failed**.

- The post-2020 analysis controls the map, the **Post-2020 Forest Loss** section and the **Drivers of Tree Cover Loss 2001–2025** section. In the drawer from the **EMISSIONS FACTOR** tab, the emissions analysis can also show the map.
- The alerts analysis controls the **Recent Disturbance Alerts** section.
- The emissions analysis controls the section **Emissions factors (direct land-use change)**.

Thus, one section can show results while a different section shows a state label.

## Data sources and licenses

The bottom of each page has the text **Data sources and licenses**. Push it to open the panel. Push it again to close the panel.

The panel tells you these facts:

- LUC Analytics is an independent open-source project. It is not a product of World Resources Institute (WRI).

- WRI is the source of the datasets. The panel has a link to the WRI Data Explorer page for the datasets.

- Any person who accepts Requester Pays can read the WRI bucket. Each request and each byte that the app transfers causes a charge to your AWS account.

- Each CSV export and each PDF report contains the citation in the panel. The citation includes the date that the app read the data.

Below the heading **How to cite the data**, the panel shows the citation lines. The first line is the Global Nature Watch citation. Then each dataset is a heading with its name and its license, and its citations are listed beneath it. A dataset made of several components (Global Integrated Disturbance Alerts) lists each component, for example GLAD-L, with its own citation or citations under it. The last link is "WRI's Special Terms of Use for GNW Self-Hosted Monitoring".

The licenses of the datasets are:

| Dataset | License |
|---|---|
| Tree cover loss | CC BY 4.0 |
| Dominant Drivers of Forest Loss | CC BY 4.0 |
| SBTN Natural Forest | CC BY 4.0 |
| JRC Global Forest Cover 2020 | Free of charge, without restriction of use (Copernicus Regulation of the European Commission) |
| Global Integrated Disturbance Alerts | CC BY 4.0 |

**NOTE:** If you share results from the app, you must give the citation of the data as the panel shows. You must not tell other persons that WRI approves you or your use of the data.

If the app cannot get the citation lines, the panel shows "The data sources could not be loaded. See DATA-ATTRIBUTION.md in the project repository.".

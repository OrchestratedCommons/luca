# Settings

This page tells you about each section of the **Settings** page and about the configuration file.

To open the page, push **⚙ Settings** in the top bar. The page has these sections, from top to bottom:

1. **Credentials**
2. **Dataset sources**
3. **Dataset versions and local data** (with **Map visualizations** in it)
4. **Memory**

The language selector is not on the **Settings** page. It is in the top bar. Refer to [Language](#language).

## Credentials

The **Credentials** section has one card for each credential:

| Card title | Credential | Fields on the card |
|---|---|---|
| **AWS (S3 datasets)** | One AWS key pair. All the S3 dataset sources use this one key pair. | **Access key ID**, **Secret access key** |
| **Planet** | The Planet basemap key | **Username**, **API key** |
| **Google Maps** | The Google Maps basemap key | **API key** |
| **Copernicus (CDSE)** | The Copernicus (CDSE) basemap instance ID | **Instance ID** |

Each card has a line **In use from:** that tells you where the credential in use comes from. The possible values are **Environment**, **Docker secret**, **Credential Manager**, **Encrypted store** and **Not set**.

A card with a secret field (**Secret access key** or **API key**) also shows **Saved** or **Not saved**. The secret field is always empty, also after you save. The app never sends a saved secret back to the browser.

The **Access key ID**, **Username** and **Instance ID** fields are not secrets. These fields show the value that the encrypted store holds.

### Where to get each value

- **AWS (S3 datasets)**: Get an access key ID and a secret access key for an AWS account that you control. The AWS account pays for all the dataset reads. If you do not have an account, make one on [How to Create an AWS Account](https://aws.amazon.com/resources/create-account/). For the steps to make an access key, refer to [Managing access keys for IAM users](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html). Make a read-only key: give the IAM user only read access to Amazon S3 (for example the AWS managed policy AmazonS3ReadOnlyAccess). Never make an access key for the root user of your AWS account. Refer to [Dataset sources](#dataset-sources).
- **Planet**: Get the API key and the username from your Planet account.
- **Google Maps**: Get an API key for Google Maps map tiles from your Google account.
- **Copernicus (CDSE)**: Get the instance ID from your Copernicus Data Space dashboard. The instance ID has 8 to 64 characters: letters, digits and hyphens only.

### Add or change an AWS key

1. In the **AWS (S3 datasets)** card, type the key ID in **Access key ID**.
2. Type the secret in **Secret access key**.
3. Push **Check credentials**.
4. Make sure that the result line starts with "Key" and says "is valid".
5. Push **Save**.

**NOTE:** **Check credentials** is free. It asks AWS STS only if the key pair is valid. It does not read a bucket.

**NOTE:** You cannot push **Save** until the key pair passes **Check credentials**. If you change a field after the check, you must do the check again. The app shows "Check the credentials first. A key pair that failed the check is never saved."

To check the AWS key that is in use now, keep **Secret access key** empty and do not change **Access key ID**. Then push **Check credentials**. If you type only one of the two values, the app shows "Enter both the access key ID and the secret access key, or neither."

### Results of Check credentials

| Result | What it tells you | What to do |
|---|---|---|
| "Key ... is valid: ..." | AWS accepted the key pair. The line shows a part of the key, the AWS identity and the last 4 digits of the AWS account. | Push **Save** if you typed a new pair. |
| "AWS rejected this credential ..." | The key ID or the secret is wrong, or the key is not active. | Type the two values again, then push **Check credentials**. |
| "No AWS credential is entered or saved." | No key pair is typed or saved. | Type the key ID and the secret. |
| "A stored credential exists but could not be read ..." | The app cannot decrypt the saved key with the active master key. | Type the key ID and the secret again, then save. |
| "AWS STS could not be reached ..." | A network or endpoint problem. The result does not tell you about the credential. | Do the check again. |
| "AWS STS did not answer in time." | The check stopped after the time limit. The result does not tell you about the credential. | Do the check again. |
| "AWS answered ..." | AWS sent a different error code. The line shows the code. | Examine the code. |

### Add or change a basemap key

1. In the **Planet**, **Google Maps** or **Copernicus (CDSE)** card, type the value. For **Planet**, type the **Username** and the **API key**.
2. Push **Test connection**.
3. Make sure that the result starts with "Connection OK."
4. Push **Save**.

**NOTE:** **Test connection** sends the typed values to the provider, but it does not save them. You cannot push **Save** until a test of the same values is successful. The app shows "Test the connection first. A failed connection is never saved."

To test the key that is in use now, keep the card empty. Then push **Test connection**. The result is one of these:

- The source that the app tested. An example is "Tested the credential in use (Environment); nothing was typed on this card."

- If the card has no stored value: "Nothing to test: this card is empty and nothing is stored for it."

### Results of Test connection for a basemap

A successful test starts with "Connection OK." A failed test starts with "Connection failed:". The reason follows.

| Result | What it tells you |
|---|---|
| ok: "The provider accepted this credential." | The key is correct. |
| unauthorized: "The provider rejected this credential. ..." | The value is wrong, or it does not have permission now. |
| unreachable: "The provider could not be reached ..." | A network or endpoint problem. It does not tell you about the credential. |
| timed out: "The provider did not respond within the allowed time. ..." | The provider was too slow, or the app cannot get to it. It does not tell you about the credential. |
| misconfigured: "The provider is misconfigured on the server, ..." | The server configuration for this provider has a problem. The app did not test the credential. |
| not configured: "No credential is available to test." | No credential was found. |

### Where the app keeps credentials

The app looks for each credential in 4 places, in this sequence. It uses the first one that it finds:

1. **Environment**: environment variables. The names are `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (and an optional `AWS_SESSION_TOKEN`), `PLANET_API_KEY` (as `user:key`), `GOOGLE_MAPS_API_KEY` and `CDSE_INSTANCE_ID`.
2. **Docker secret**: a file with the same name in the Docker secrets folder. The default folder is `/run/secrets`.
3. **Credential Manager**: the Windows Credential Manager. The app can reach it only when it runs on a Windows computer (directly or in WSL), outside Docker. In the Docker image this place always shows **Not available on this computer**; save the credential on the **Settings** page instead. The configuration keys `security.credential_manager_names` and `security.credential_manager_pairs` give the default target names; you can change them in **Details** (see below).
4. **Encrypted store**: the credentials that you save on the **Settings** page.

That sequence is the **Automatic** order. Open **Details** to see every place for every credential, what it holds now, and which one is in use. Each row says one of: **Set - in use**, **Set - not used** (naming the source that comes first), **Not set**, **Not available on this computer**, **Could not check** or **Does not apply**.

A source that **could not be checked** is not the same as one that is **not set**: the app says which one it is, and it never quietly falls past a source it could not read. If the source in use cannot answer, the credential is **blocked** and the app says so; it does not switch to another source by itself.

### Choose which place a credential comes from

1. In the **Credentials** section, open **Details**.
2. Find the credential's group. The line above its table says which source is in use, and whether the order is Automatic, your choice, or fixed by the deployer's configuration.
3. Push **Use this source** on a row that is set and not in use. The app then reads that place only: if it stops holding the credential, the credential is blocked rather than read from somewhere else.
4. Push **Use automatic order** to go back to the first one that is set.

A deployer can fix the source for one credential, or for all of them, with `security.credential_source_lock` in `config.yaml`. When that is set, the page shows the lock and no source buttons.

### Change the name the app looks for in Credential Manager

**NOTE:** In the Docker image, Credential Manager is not available, so a name you set here has no effect. Save the credential on the **Settings** page instead.

The Credential Manager target names ship with defaults. If another app on the same computer uses a common credential, give a different name here:

1. In **Details**, find the **Credential Manager** row of the credential.
2. Change the name in its field and push **Save**.
3. Push **Reset to default** to go back to the shipped name.

The app never writes to Credential Manager: this changes only which entry it reads. Environment variable and Docker secret names come from the deployer's configuration and are shown read-only.

The encrypted store keeps one file for each credential (`<name>.enc.json`) in the folder that `security.secret_store_dir` gives. The default is `./data/secrets.d`, relative to the folder of the configuration file. In the Docker image, this folder is `/data/data/secrets.d`.

A master key encrypts the store. To see where the master key comes from, open **Details** in the **Credentials** section. If the master key is a file in the same folder tree as the saved credentials, the app shows a warning. Anyone who can read that folder can then decrypt the credentials.

**WARNING:** If the master key is a file beside the data, give the key through `LUC_ANALYTICS_SECRET_KEY` (an environment variable or a Docker secret). A person who can read the key file can read your saved credentials.

### Delete a saved copy the app is not using

**NOTE:** This procedure removes the credential only from the encrypted store. It does not remove an environment variable, a Docker secret or a value in the Windows Credential Manager. You must remove those at their source.

1. In the **Credentials** section, open **Details**.
2. Find the **Encrypted store (this app)** row of the credential. Its status says **Set - not used** when another source is in use.
3. Push **Delete stored copy**. The button is disabled while the stored copy is the one in use, and its tooltip says so.
4. Read the message, then push **OK**.
5. Make sure that the app shows "Stored credential deleted."

If you switch the credential to another source and the store still holds a copy, the page offers to delete it. The copy is kept unless you push **Delete stored copy** there.

### Remove a saved credential completely

Use this when the credential should be gone, including when it is the only copy and is in use.

1. In the **Credentials** section, open **Details**.
2. Find the credential's group and push **Remove credential** on the **Encrypted store (this app)** row.
3. Type the credential's name exactly as the page shows it, then push **Remove credential**.
4. Read the result line: it says whether no source holds the credential now, or which source provides it.

**CAUTION:** You cannot undo a delete. To use the credential again, type it and save it again.

## Dataset sources

The **Dataset sources** section tells the app where to read each of the 6 datasets: **Pixel area**, **SBTN natural forests**, **JRC global forest cover 2020**, **Disturbance alerts**, **Tree-cover loss drivers** and **Tree-cover loss year**.

A new installation reads the 6 main datasets from WRI online until you change them.

A machine whose only AWS access is an instance or container role must enter a key in **Settings > Credentials**.

If no AWS key is set, an analysis of a new list shows "AWS key needed": "The analysis datasets are read from WRI online, but no AWS key is set, so a new list cannot be analyzed." To correct this, go to **Settings > Credentials**, card **AWS (S3 datasets)**, type the key, push **Check credentials**, and then push **Save**. Then return to **New list** and add your locations. The key is not stored until you save it. To use no AWS account, map a local folder for each dataset (refer to "Change the source of a dataset" below).

### Datasets for emission factors

The section **Dataset sources** has a second group of cards with the heading **Emissions factor datasets**. These 4 datasets are for the **EMISSIONS FACTOR** tab only:

- **Tree-cover loss for emissions accounting (2001-2025)**: the tree cover loss that the app counts for emissions. The card says "Updated once a year."
- **Gross CO2 emissions from tree-cover loss**: the CO2 emissions per hectare.
- **Gross CH4 emissions from tree-cover loss (CO2e)**: the CH4 emissions per hectare, in CO2 equivalents.
- **Gross N2O emissions from tree-cover loss (CO2e)**: the N2O emissions per hectare, in CO2 equivalents.

An analysis of post-2020 loss or alerts never reads these datasets. The app reads them only for a list that has emission factors. You change their source in the same way as the other datasets. Refer to "Change the source of a dataset" below. The card **Pixel area** shows "Used by: Post-2020 analysis, Emissions factor".

A second WRI manifest, the emissions-factor manifest, gives the location of these 4 datasets. The app reads it in the same check as the main WRI manifest. Thus the cards show the same status as the other cards, for example **Up to date** or **Not checked**, and the app can tell you about a newer version. Until the app reads the emissions-factor manifest for the first time, it uses the locations that the configuration gives. Reads from the WRI bucket are a charge to your AWS account, as for the other datasets.

For an emissions analysis that ran before the app read the emissions-factor manifest, the data-used file shows `date not recorded` for these datasets. To record the dates, run the list again or update it.

The map of an emission factor has a fact that depends on the first dataset. The years of **Emissions look-back years** go up to the last year of the dataset **Tree-cover loss for emissions accounting (2001-2025)**. This last year is a fact of the dataset. It is not a setting. If the dataset has no source, the **EMISSIONS FACTOR** tab has no **MAP** button. Refer to [04-maps.md](04-maps.md).

### Privacy and cost of reading WRI's bucket

The section starts with the notice **Privacy and cost of reading WRI's bucket**. The notice tells you these facts:

- WRI is the source of the datasets. The notice has a link to the WRI Data Explorer page.

- When the app reads a dataset from the WRI S3 bucket, WRI records the request in its storage logs. The logs show the parts of the dataset that the app requested. Thus, the logs can show the areas that you analyze. The app never sends your location shapes.

- The WRI bucket uses Requester Pays. Each request and each byte that the app transfers goes on your AWS account. This includes each download.

**WARNING:** All data reads from the WRI bucket are a charge to your AWS account. The app gives the cost as approximately $0.09 for each GB to a computer outside AWS, plus a small fee for each read. These are AWS list prices and they can change.

To prevent these reads, download a copy of each dataset to this computer. After the download, analyses read nothing from WRI.

### Dataset cards

Each dataset has a card. The card shows a **Using:** line, a status word and a **Change** button. The **Using:** line tells you what the dataset reads now, for example "Using: WRI online, latest — billed per analysis". The status word is **Up to date**, **Newer version available**, **Not checked** or **Downloading…**.

Push **See versions** to go to the versions of that dataset in **Dataset versions and local data**.

### Change the source of a dataset

When you push **Change**, a dialog opens. The first step asks "Where should *dataset* come from?". You can select one of 3 choices:

| Choice | What it does |
|---|---|
| **WRI online, always the latest** | Each analysis reads the dataset from the WRI bucket. Each analysis is a charge to your AWS account. |
| **Download a copy to this computer** | The app downloads one copy. You pay one time for the transfer. Then analyses read the copy at no cost. |
| **A folder I already have (advanced)** | The app reads a zarr folder that is on this computer already. It never writes to that folder. |

The app shows **Recommended** beside the choice that agrees with how frequently the dataset changes. The app does not change the source itself.

If no AWS key passed the check, the dialog adds the step **Add your AWS key**. Type the **Access key ID** and the **Secret access key**, then push **Check this key**. You cannot push **Next** until the key passes the check.

Nothing changes until you push the last button of the dialog. To stop, push **Cancel**, push **×**, or push the Esc key.

### Download a copy to this computer

**WARNING:** A download is a charge to your AWS account for the data transfer. Make sure that you accept the cost before you push **Start download**.

1. On the dataset card, push **Change**.
2. Select **Download a copy to this computer**.
3. Push **Next**.
4. If the dialog asks "Which version of *dataset*?", select **Latest (needs downloading)** or a copy that is on this computer already.
5. Push **Next**.
6. If the dialog asks for an AWS key, type the key and push **Check this key**. Then push **Next**.
7. In **Destination**, type a folder or push **Browse…** to select a folder. Refer to [The folder browser](#the-folder-browser).
8. Make sure that the dialog does not show "Not enough free space for this dataset."
9. Push **Next**.
10. Select the box **I understand my AWS account is billed for this download.**
11. Push **Start download**.

If you select a copy that is on this computer already, the dialog asks "Use the copy from *date*?". Push **Use this copy**. This makes no request and costs nothing.

Until the download is complete, analyses continue to read the dataset from WRI online. When the download is complete, the dataset reads the local copy.

While a download operates, the card shows **Pause**, **Resume** and **Stop**. **Pause** keeps the files that arrived. **Stop** asks you first. If you push **Stop and discard**, the app deletes the partial copy, and the next download starts again with no files. Push **Keep downloading** to continue.

### The folder browser

The **Destination** and **Folder** fields have a text box and a **Browse…** button. You can type a full folder path in the text box.

1. Push **Browse…**. The browser shows the **Approved download roots**.
2. Select a folder to open it.
3. To go up one level, push **Up**.
4. When the browser shows the correct folder, push **Use this folder**.
5. To close the browser without a change, push **Close browser**.

The browser shows only folders. It never shows files or folders outside an approved root.

Downloads go only into the folders in `datasets.download_roots` in the configuration file. In the Docker image, the default download root is `/data/datasets`. If no download root is configured, the browser shows "No download roots are configured on this server (datasets.download_roots), so nothing can be browsed or downloaded."

For **A folder I already have (advanced)**, the browser also shows the folders in `datasets.browse_roots` with the label "(read only)". You can also type a folder outside the roots. The app then reads the folder but never writes to it.

On a server in WSL, the app reads a Windows path such as `D:\data` as `/mnt/d/data`. If that drive is not mounted, the app shows "That drive is not available on this server (it is not mounted)."

### The header of Dataset sources

Global Settings: every new list and every list update reads these dataset sources.

- **Check for updates $** reads each WRI manifest and tells you how many datasets have a newer version. This is one request on the WRI bucket for each manifest. Thus, it is a small charge to your AWS account. If the app cannot read a manifest, it keeps the result of the last good read.

- **Update copies on this computer** downloads the newer version of each dataset that reads a local copy. Before the download starts, you must select the box **I understand my AWS account is billed for these downloads.**

- **Setup in use (Global Settings):** shows the setup that is in use. **Saved setups:** lists the saved setups. Select a setup in **Choose a setup…**, then push **Use this setup…**. Push **Save current choices as…** to save the current choices. Refer to [Saved setups](#saved-setups).

### Saved setups

A setup is a saved set of dataset choices for all 10 datasets: the 6 main datasets and the 4 emissions factor datasets.

The line **Setup in use (Global Settings):** tells you what new lists and list updates read. It shows one of these states:

- "None. Each dataset is set on its own card below." No setup is loaded.
- "(name), loaded (date)." A setup is in use. If the setup is Latest (manifest), the second line shows "Every dataset matches WRI's list of (date)." or tells you how many datasets have a newer edition in WRI's list. It can also name a dataset that reads a copy on this computer.
- "Changed by hand since: (datasets). The next use of (name) undoes this." You changed a dataset card after you loaded the setup.
- "(name): editions published on or before (asOf). Loaded (date)." A dated setup is in use. "New lists and list updates read these earlier editions until you use another setup."

To use a setup, select it in **Choose a setup…**, then push **Use this setup…**. The confirmation **Use (name) as the Global Settings?** always opens. It lists all 10 datasets, with the rows that change first. For each changed row, it shows what the dataset reads now and what it will read. If a row has a $, select the acknowledgement before you push **Use this setup**. **Use this setup** changes the Global Settings for new lists and list updates. It never changes a list that already ran.

Push **Save current choices as…** to save a setup. The dialog has two choices: **The exact editions in use now** or **The editions WRI had published on a date:**. It has no third choice. A setup saved to follow the newest edition still loads. The list shows it as "(name) (newest when used)". "Saving does not change the Global Settings." To use a setup, choose it under **Saved setups:** and push **Use this setup…**.

### What Latest (manifest) means

**Latest (manifest)** means WRI's current edition of each dataset, read from WRI's list online at that moment. The app never uses its saved copy of the list and calls it "Latest".

Choosing **Use this setup… $** with Latest reads WRI's list first. If the read fails, the dialog shows the editions in the saved list with its date. You can still use Latest; every run then reads WRI's list again when it starts.

**Check for updates $** reads WRI's list. Under Latest, datasets read from WRI online move to the current edition. Copies on this computer never move.

The header shows "WRI's list was last read on (date) (age)."; the date turns amber after 7 days.

### Keeping a dataset on this computer under Latest

**Latest (manifest)** keeps a dataset on this computer only when the app can confirm that the copy is WRI's current edition. The app confirms a copy that it downloaded, or a folder added with **A folder I already have (advanced)** when the scan matches WRI's list. The app never confirms a folder set as **A folder I choose… (power user — not managed)**, even when its files are the same. A copy that is not confirmed moves to WRI online ($ per analysis). A downloaded copy that is not WRI's current edition shows "Your copy on this computer is an older edition." under that dataset. Any copy that is not confirmed reads WRI online and shows **WRI online** and $ in the Read from column.

To keep a dataset on this computer under Latest, do these steps:

1. In the confirmation, push **Cancel**.
2. On the card of the dataset, push **Change**.
3. Select **Download a copy to this computer**. Do the steps in "Download a copy to this computer".
4. When the download is complete, select **Latest (manifest)** in **Saved setups:**. Push **Use this setup… $**.
5. Make sure that the row shows **This computer** and the computer symbol.

To use a copy that is on this computer already: push **Change**, select **A folder I already have (advanced)**, then select the folder. When the check finds the current edition of WRI, do steps 4 and 5.

To keep a different edition, use Latest (manifest), then change the dataset back by hand. It shows as "changed by hand" and the next use of Latest (manifest) undoes it.

Symbols: = same edition · ↑ newer edition · (computer) the copy on this computer, no charge · $ WRI online, a charge for each analysis.

Latest uses the copy only while it is WRI's current edition. When WRI publishes a newer edition, runs read that dataset from WRI online (billed) until you download the new edition.

Monthly datasets, such as **Disturbance alerts**, always read WRI online when Latest (manifest) is in use.

When **Latest (manifest)** cannot resolve an emissions factor dataset, it skips that dataset. This occurs when WRI's list does not name it, or when it has no source. The dataset keeps its current source. The confirmation says so: "(dataset): unchanged, (source). WRI's list does not name it." A skipped dataset never blocks the other datasets. This rule applies only to **Latest (manifest)** and to setups saved to follow the newest edition: "(name) (newest when used)". A dated setup or an exact-editions setup that cannot resolve a dataset still refuses the whole use and changes nothing. A setup saved before setups covered 10 datasets leaves the emissions factor datasets as they are.

### Advanced

The **Advanced** drawer at the bottom of the section is for choices that the dialog cannot make. For each dataset, it shows **Source kind**, **Location**, **Requester pays**, **Use manifest path $**, **Test connection** and **Save source**.

**CAUTION:** Use the **Advanced** drawer only if you know the S3 location of the dataset. A wrong location gives wrong results or no results.

**Requester pays** must be on for the WRI bucket. If it is off, the app does not make a charged request.

**Test connection** in the **Advanced** drawer opens the dataset store. This is a charge to your AWS account. A successful result starts with "Connection OK." A failed result starts with "Connection failed:". The reasons are these:

| Result | What it tells you |
|---|---|
| "Connection successful. ..." | The dataset opened and the app can read it. |
| Requester pays is off | The credential is correct, but **Requester pays** is off. Turn on **Requester pays**. |
| AWS rejected the credential | The key was revoked, is wrong, or does not have permission. |
| No AWS credential | No AWS key is available. Add a key, then save and test again. |
| Stored credential cannot be read | The app cannot decrypt the saved key. Type the key again and save. |
| Not reachable | A network or endpoint problem. It is not a credential problem. |
| Not a Zarr store | The location is correct, but it has no readable Zarr store. |
| Timed out | The dataset did not answer in the time limit. |
| Location not found | Nothing is at that location. Push **Use manifest path $**. |
| Region mismatch | The bucket is in a different region. Change `datasets.upstream.region` in `config.yaml`. |
| AccessDenied | The key is valid but cannot read this bucket. Push **Check credentials**. |
| Other AWS error | AWS sent a different error code. The line shows the code. |

## Dataset versions and local data

This section shows each dated version of each dataset, where the app keeps it, and how much disk space it uses.

The app keeps 3 kinds of copy:

- **Saved automatically**: the app makes these copies when you run lists. They count toward the **Space limit**.
- **Full download**: a copy that you downloaded in **Dataset sources**. The app never deletes it.
- **Your own copy**: a copy in a folder that you selected. The app never deletes it.

To change the space limit, type a value from 1 to 10000 in **Limit for the automatic cache (GB)**, then push **Save limit**. The default is 50 GB.

**WARNING:** If the new limit is less than the space in use, the app deletes older saved layers immediately. If a later run needs a deleted layer, the app downloads it again, and that is a charge to your AWS account.

To delete copies, select them in **Versions by dataset**, then push **Delete selected**. Read the list in the dialog, then push **Delete**.

**Map visualizations** shows the disk space that the stored map data uses. Type a value in **Limit (GB)**, then push **Save limit**. The app keeps maps until you clear them. To clear map data, use **Clear for selected Lists…** or **Hard clear all map data…**.

## Memory

The **Memory** section sets how much memory the app can use. It has 4 parts:

1. **1. Environment**: **Host / VM memory limit (GB)**. The app finds this value when it operates in a container. To set a lower value, push **Override**. To go back, push **Use detected**.
2. **2. This app**: **Reserved for the operating system (GB)** and **Memory allocated to the application (GB)**. The default reserve is the larger of 3 GB and 10% of the host limit. The app also shows a recommended minimum. Until the app measures a value, the minimum is 2.0 GB.
3. **3. How the allocation is split**: a table of the shares. You cannot change the shares on this page. They are set in `config.yaml` (`analysis.memory_shares`) and apply after a restart.
4. **4. Render detail**: **Max cells at native**. This is the maximum number of cells that one view at native resolution can return.

To change the memory values:

1. Type the new values.
2. Make sure that the section shows no error.
3. Push **Apply**.

The values apply immediately. You do not have to restart the app.

On an 8 GB computer, you may lower the allocation if Docker Desktop has little memory to spare.

**CAUTION:** If **Memory allocated to the application (GB)** is less than the recommended minimum, an analysis can fail. The app shows a warning, but it lets you apply the value.

## Language

The language selector is in the top bar, to the right of **⚙ Settings**. It has these languages: English (en), Español (es), Français (fr), Bahasa Indonesia (id) and Português (pt).

1. Push the language selector.
2. Select a language.

The app changes the language immediately. The browser keeps your selection for the next visit.

**NOTE:** This user guide is also available in the other languages of the app: [Español](es/README.md), [Français](fr/README.md), [Bahasa Indonesia](id/README.md) and [Português](pt/README.md). Use the guide in the language that you select, so that the labels in the guide are the same as the labels on your screen.

## The configuration file

The configuration file contains the settings that the **Settings** page cannot change. In the Docker image, the file is `/data/config.yaml`. The environment variable `LUC_ANALYTICS_CONFIG` can give a different path.

When the container starts for the first time, it makes `/data/config.yaml` from `config.example.yaml`. It turns on uploads and sets the download root to `/data/datasets`. The file also turns on the Copernicus provider. Refer to [The Sentinel-2 basemap](04-maps.md#the-sentinel-2-basemap). The container never changes a configuration file that exists.

`config.example.yaml` lists each key with its default value. In the Docker image, `/data/config.yaml` is a full copy of that file, and the app reads only `/data/config.yaml`. If you remove a key from it, the app uses the default value in the program code. This value can be different from the value in `config.example.yaml`. For example, the program default of `maps.cdse_enabled` is `false`.

**NOTE:** If you start the app without Docker, with a file that has the name `config.yaml`, the app reads `config.example.yaml` first. The values in `config.yaml` then replace the values in `config.example.yaml`. We recommend that this `config.yaml` contains only the keys that you change.

These keys have a relation to the **Settings** page:

| Key | What it controls |
|---|---|
| `datasets.download_roots` | The folders that downloads can go into. An empty list stops all downloads. |
| `datasets.browse_roots` | More folders that the folder browser shows. The app only reads these folders. |
| `datasets.upstream.region`, `datasets.upstream.regions` | The AWS region of the S3 sources. The WRI bucket is in `us-east-1`. |
| `datasets.upstream.cadence` | How frequently each dataset changes. This sets the **Recommended** choice. |
| `datasets.uris.filtered_tcl_year`, `datasets.uris.emis_co2`, `datasets.uris.emis_ch4`, `datasets.uris.emis_n2o` | The sources of the 4 datasets for emission factors. These keys are optional. |
| `datasets.upstream.published_locations` | The WRI-published locations of the 4 datasets for emission factors. The app uses them only until it reads the emissions-factor manifest for the first time. |
| `datasets.upstream.extra_manifests` | The other WRI manifests that the app reads in each check, and the datasets that each manifest gives. If you do not set it, the app reads the emissions-factor manifest (`s3://gnw-monitoring-data/ghg-manifest.json`) for the 4 datasets for emission factors. `[]` means no other manifest. Each manifest is one more request that costs money. |
| `datasets.cost_model` | The prices that the app uses to calculate the cost of S3 reads. |
| `datasets.zarr_store.max_gb` | The limit for the automatic cache (live; default 50). |
| `viz.grid_store_max_gb` | The limit for map visualizations (live; default 2.0). |
| `analysis.memory_budget_gb` | The memory allocated to the app (live; default 2.0). |
| `analysis.memory_shares` | The shares of the memory allocation. |
| `analysis.zoom_adaptive.max_cells_ceiling` | **Max cells at native** (live; default 200000). |
| `security.*` | The master key, the secret store folder, the Docker secrets folder and the Credential Manager names. |
| `maps.*` | The basemap providers, for example `maps.cdse_enabled`. |
| `ingest.upload_enabled` | Uploads on or off. |

A key with the word "live" in the table can also change on the **Settings** page. The page saves the value in the runtime overlay file (`runtime.overlay_path`, default `./data/runtime-overlay.yaml`). In the Docker image, this file is `/data/data/runtime-overlay.yaml`. A value in the runtime overlay has priority over the same key in `config.yaml`. All other keys apply only after a restart.

### Change the configuration file in Docker

The `/data/config.yaml` file is in the Docker volume, not on your computer. To change it, copy it out of the container, change the copy, and copy it back in. These steps use the container name `luc-analytics` from [Install and start](01-install-and-start.md).

**WARNING:** Do not write credentials in `config.yaml`. The app does not read credentials from the configuration file. Use the **Credentials** section, environment variables, Docker secrets or the Windows Credential Manager (not available in the Docker image).

**CAUTION:** Do not change the runtime overlay file by hand. If it contains a key that is not permitted, the app ignores the full file.

1. Open a terminal in a folder on your computer.
2. Copy the file out of the container:

   ```
   docker cp luc-analytics:/data/config.yaml config.yaml
   ```

3. Make a second copy of `config.yaml` with the name `config.yaml.bak`. Keep it to put back if the change fails.
4. Open `config.yaml` in a text editor.
5. Find the key in `config.example.yaml` and copy its name exactly. To read `config.example.yaml`, type `docker exec luc-analytics cat /app/config.example.yaml`.
6. Change the value. Keep the indent of the YAML structure.
7. Save the file.
8. Copy the file back into the container:

   ```
   docker cp config.yaml luc-analytics:/data/config.yaml
   ```

9. Restart the container:

   ```
   docker restart luc-analytics
   ```

10. Type `docker logs luc-analytics` and read the log. If a key name is wrong, the log shows a warning with the full key name.

**NOTE:** `docker cp` makes the root user the owner of the copied file. The app operates as user 10001, and it only reads `/data/config.yaml`. Thus, you do not have to change the owner of the file.

**CAUTION:** An unknown key under `security` stops the configuration load. If the app does not start after a change, copy `config.yaml.bak` back into the container with `docker cp`, then restart the container.

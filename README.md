![Hearth Studio — Write the report. Show your work. Illustrated coastal chart surrounding the Hearth workspace.](docs/screenshots/hearth-studio-hero.png)

# Hearth Studio

**When someone asks “Where did that number come from?”, you should be able to show them.**

Hearth Studio is a local-first desktop workspace for **writing Markdown, working with Obsidian vaults, analyzing spreadsheets and publishing reports**. Keep a draft, the notes behind it and the data you used in adjacent tabs. Work offline, add an AI provider if you want one, or connect an agent through MCP.

### Why we built it

A spreadsheet changes on Friday. The report you wrote on Thursday still quotes the old total. Somewhere in a folder of meeting notes is the decision that explains why it changed.

We built Hearth so you can check the rows, follow the decision back to the original note and review the corrected paragraph in one place. Your project stays in ordinary files you can open with other tools.

## Downloads

**[Get Hearth Studio releases](https://github.com/FerroxLabs/Hearth-Studio/releases)** · **[Download the example project](https://github.com/FerroxLabs/Hearth-Studio/raw/refs/heads/main/examples/Island-weekend.zip)** · [Download the source](https://github.com/FerroxLabs/Hearth-Studio/archive/refs/heads/main.zip)

**[Hearth Studio 2.0 Beta 1](https://github.com/FerroxLabs/Hearth-Studio/releases/tag/v2.0.0-beta.1)** is available for testing. Back up your work and use copies of your projects. This is the first public beta.

| Platform | Download | Verification |
|---|---|---|
| macOS · Apple silicon | [DMG](https://github.com/FerroxLabs/Hearth-Studio/releases/download/v2.0.0-beta.1/Hearth-Studio-2.0.0-beta.1-mac-arm64.dmg) | Developer ID signed and Apple notarized |
| Windows · x64 | [Installer](https://github.com/FerroxLabs/Hearth-Studio/releases/download/v2.0.0-beta.1/Hearth-Studio-2.0.0-beta.1-win-x64.exe) | Installer and app signed with Microsoft Artifact Signing |
| Linux · x64 | [AppImage](https://github.com/FerroxLabs/Hearth-Studio/releases/download/v2.0.0-beta.1/Hearth-Studio-2.0.0-beta.1-linux-x64.AppImage) | GPG-signed SHA-256 manifest verified |

On macOS, open the DMG and drag Hearth Studio to Applications. On Windows, run the installer and check the publisher is Ferrox Labs, LLC. On Linux, verify the download below, mark it executable and run it on a desktop with FUSE 2 and an unlocked credential store.

<details>
<summary>How to verify the Linux AppImage</summary>

Download the AppImage, `SHA256SUMS-linux-x64.txt` and `SHA256SUMS-linux-x64.txt.asc` from the same release. Save the [Hearth release public key](resources/release-key.asc) as `release-key.asc`. Check the fingerprint against a trusted copy before using it.

```sh
gpg --show-keys --fingerprint release-key.asc
```

Expected fingerprint **C905 76F5 9F4B 171A 42B8 E748 A7B7 C89D 9F8E DDA0**.

In a fresh directory with those four files, run the following commands. Stop if any check fails.

```sh
gpg --dearmor --output hearth-release.gpg release-key.asc &&
gpgv --keyring "$PWD/hearth-release.gpg" SHA256SUMS-linux-x64.txt.asc SHA256SUMS-linux-x64.txt &&
sha256sum --check SHA256SUMS-linux-x64.txt
```

</details>

[Editor](#editor) · [Data Studio](#data-studio) · [Linked reports](#linked-reports) · [Obsidian vaults](#obsidian-vaults) · [Convert and export](#convert-and-export) · [Ask Hearth](#ask-hearth) · [Agents](#connect-an-agent)

## Try the sample

Four people are splitting the cost of an island weekend. The trip plan says **210 per person**. The fuel bill just went up. What needs to change?

Choose **Help → Open Sample Project** to create a working copy. Or [download all seven files](https://github.com/FerroxLabs/Hearth-Studio/raw/refs/heads/main/examples/Island-weekend.zip), extract the folder and open it with **File → Open Vault…**. The examples below use this project. You can do the whole exercise offline.

**[Follow the hands-on guide](docs/QUICKSTART.md)** · [Browse the sample files](resources/Island%20weekend/)

## Editor

### Draft in prose. Drop into Markdown whenever you need to.

![A passage plan open in Hearth’s Markdown editor with the route map, heading outline, crew notes and costs in neighboring tabs](docs/screenshots/passage.png)

Start in **Write** with headings, lists, tables, images and links. Switch to **Source** to edit the exact Markdown, then **Read** to check the finished document. The same file stays open throughout.

- **Keep a reference in sight.** Open a split reference pane beside your draft or compare two open files line by line.
- **Find the detail you remember.** Search across a folder, use regular expressions in Source, jump to a line or bookmark a passage.
- **Leave yourself a way back.** Create a checkpoint before a major rewrite. Inspect Version History, use Undo and save a separate copy when you need a branch of the draft.

### Accept two edits. Keep the sentence you like.

Local writing review can flag wordy phrasing without sending text to a model. Choose individual suggestions, compare the original with the proposed result and apply them together. In this example the writer kept the middle sentence. One Undo reverses the accepted changes.

![Review changes dialog showing two selected rewrites and an untouched middle sentence](docs/screenshots/writing-review.png)

<details>
<summary>Try this writing review</summary>

Paste the following into a new Markdown document. Open **Ask Hearth → Review local suggestions together**, select the first and third changes, then choose **Review selected changes**.

```markdown
# Departure plan

We made the decision to depart at first light.

The crew made the decision to pack extra water.

I made the decision to wait at North Pier.
```

</details>

## Data Studio

### Start with a question. Finish with the rows that answer it.

Open [Trip costs.csv](resources/Island%20weekend/Trip%20costs.csv). Type `Food` in **Filter rows** and click **Analyze**. The answer is **144**. You can see the two records behind it, groceries at 108 and drinking water at 36.

![Hearth filters five purchases to two food rows and shows their local total of 144](docs/screenshots/filter.png)

Clear the filter and switch to **Chart**. Set **Group by** to **Category** and **Sum** to **Amount**. Five purchases turn into four bars.

![Charter 480, Fuel 120, Food 144 and Marina 96 grouped by category](docs/screenshots/chart.png)

For larger projects, use the same tools to work through a full dataset.

| Question | Tool |
|---|---|
| Which rows need attention? | Check missing values, duplicate records, inconsistent types and unusual amounts. |
| What’s typical? | Calculate totals, means, medians and ranges locally. Keep identifiers with leading zeroes as text. |
| What changed this month? | Group amounts by category and period, compare results and open the records contributing to a pivot cell. |
| Can I run this again next week? | Save a method, repeat a filter or follow the same record IDs when rows move. Review renamed columns before running again. |
| What should I send the client? | Export the filtered view or selected records. Preview the included rows and columns first. |

## Linked reports

### Change the fuel bill once. Review the new figure before it goes into print.

Save a Markdown draft as `Budget.md`. With the full costs table open, choose **Ask Hearth → Linked sum**. Select **Amount**, enter **4** as the divisor, choose the draft and click **Keep linked**.

| Working copy | Trip total | Cost per person |
|---|---:|---:|
| Five original purchases | 840 | 210 |
| Diesel changes from 120 to 180 | 900 | 225 |

Choose **Review update** to inspect the proposed replacement. Apply it, then Undo in the report. The report returns to 210 while the corrected fuel bill stays at 180. Hearth tracks the figure inserted with **Keep linked**. It leaves unrelated numbers alone.

You can also insert a table or chart snapshot into a Markdown document. An exported report keeps the approved snapshot, so the recipient can read it without access to your original spreadsheet.

[Walk through the linked budget example](docs/QUICKSTART.md#3-keep-the-per-person-figure-in-sync)

## Obsidian vaults

### Open the vault you already have.

Choose **File → Open Vault…** and select the folder containing your Markdown notes and the hidden `.obsidian` folder. Hearth indexes the notes locally in place. There’s no migration or automatic conversion.

Open `Crew notes.md` in the sample and select **Backlinks**. Leo takes the first watch. Four incoming references show you where the rest of the project mentions the crew.

![Crew notes with incoming references from Home and Passage plan in the Backlinks sidebar](docs/screenshots/backlinks.png)

- Follow `[[wiki links]]`, aliases, heading links and block references. Inspect local images and supported note or section embeds.
- Find notes by filename, alias, body text, tag or YAML property. Try `tag:sailing` or `property:status=draft`.
- Use **Studio → Edit Properties…** for simple YAML values. Preview affected links before moving a note with **Move and update**.
- Open **Connections** to inspect incoming, outgoing and unresolved links. Explore one or two hops in **Note graph** or move between folders in **Whole vault**.
- Compare up to twelve selected sources. Give notes roles, inspect disagreements and jump back to the exact passage before deciding which version to trust.

<details>
<summary>See the sample note graph and compatibility details</summary>

![Connections shows incoming links to Crew notes from Home and Passage plan](docs/screenshots/graph.png)

Hearth reads supported Markdown relationships. It does not run Obsidian plugins, synchronize your vault or reproduce every plugin-specific view. Hidden folders, private and trash directories, symlinks and unsupported files are excluded from the index. Use **Refresh Vault** after changing files elsewhere. Start with a backup before reviewing moves.

</details>

## Convert and export

### Bring in a Word brief. Leave with editable Markdown, a PDF or a new Word file.

Choose **File → Import…** for a document or spreadsheet. Inspect the preview and conversion warnings before creating a draft. Save the draft under a new name. Your original stays available for comparison.

![Hearth previews Trip.docx as a new Trip.md draft, preserving the Schedule heading and leaving the original protected](docs/screenshots/convert.png)

### File formats

| Start with | What you can do |
|---|---|
| Markdown, text and supported source files | Edit in place, compare revisions, duplicate or save a copy. |
| Word DOCX or HTML | Convert supported headings, lists, tables, links and emphasis into Markdown. |
| PDF | Extract the existing text layer. Scanned pages need OCR elsewhere. |
| Excel XLSX or OpenDocument ODS | Choose a worksheet and range, then create a table of values. Macros do not run. |
| CSV or TSV | Edit rows, inspect the delimited source, analyze and chart. |
| JSON or JSONL | Preview records and exclusions before creating a table. |
| SQLite or Parquet | Select columns and a bounded range without editing the database or dataset. |
| PostgreSQL or MySQL | Use **File → Import from database…** with a read-only account and verified TLS. |
| Google Docs or Sheets | Import a reviewed snapshot in a configured build. The public source ships without Google credentials. |

**For documents**, choose **File → Export…** for standalone HTML, PDF or DOCX. Check the preview and decide which local images to include.

**For data**, open **Export data…** and choose the whole table, the current view or selected rows. Save CSV, TSV or a values-only Excel workbook. Export charts as PNG or SVG, or insert a snapshot into a report.

Complex layouts, formulas, tracked changes and unsupported objects can change during conversion. Reopen important exports in a second reader before sharing them.

## Ask Hearth

### Ask a follow-up without losing the source.

Highlight a passage or choose a table scope. Ask for a summary, turn commitments into an editable task list, compare notes or review a proposed rewrite. Follow a quotation back to the source and check whether an older answer still applies after an edit.

Try asking **“Which commitments have a named owner but no deadline?”** or **“Where do these two notes disagree about the launch date?”** Check the cited wording before treating an answer as fact.

For longer work, open **Whole book** to arrange chapters and inspect passages. You can also retain selected answers locally and confirm project terminology or writing preferences for later use.

### Privacy and recovery

Local editing, search, calculation and supported writing checks work offline. For model-assisted requests, configure a provider in **AI Settings**. Review the text, rows and question before sending. Providers can retain submitted information and charge for requests.

Hearth uses operating-system credential protection for retained work and recovery when available. Check recovery warnings before closing a draft, and keep independent backups.

## Connect an agent

Hearth exposes local tools through the Model Context Protocol (MCP). The bundled Studio bridge currently targets Apple silicon Macs with Node installed. Start with **Studio → Local MCP → Connection settings** and copy a configuration for your client. Choose one or more folders, including their subfolders, and confirm the access level.

| Level | What the agent can do |
|---|---|
| Read-only | Read and analyze supported files in approved folders. |
| Supervised | Prepare writes for your review. |
| Full access | Create, overwrite and delete supported files in those folders without repeated approval. |

Select **Remember access** and **Reconnect automatically** if you want future sessions to reuse the grant. Hearth must be running. **Stop agent** ends the connection and forgets its remembered access. A client can retain data it already received.

Try this with a read-only grant to the sample folder.

> Use Hearth to check Trip costs.csv. Calculate the total by category, the median purchase and the cost per person for four travelers. Tell me which records support your answer. Leave the files unchanged.

[Set up Codex or another MCP client, create a chart and troubleshoot pairing](docs/CONNECT-AN-AGENT.md)

## App updates

[Beta releases](https://github.com/FerroxLabs/Hearth-Studio/releases) carry the Pre-release label. The [latest stable release](https://github.com/FerroxLabs/Hearth-Studio/releases/latest) will appear after qualification.

In an update-enabled desktop release, choose **Help → Check for Updates**. Enable **Automatically Download Updates** to check at startup and every six hours while Hearth is open. Background checks are off by default. Checks contact GitHub and do not send your documents. You can postpone restarting. The normal draft-recovery checks run before installation.

Stable builds stay on stable releases. Beta builds can advance to a newer beta or stable release. Older preview builds without an updater need a one-time manual install of the first signed release. See the [release and verification guide](docs/RELEASING.md).

## Build locally

Use Node.js 24 LTS with npm. On macOS install the Xcode command-line tools for the bundled pairing helper. Use a working graphical desktop for Electron.

```sh
git clone https://github.com/FerroxLabs/Hearth-Studio.git
cd Hearth-Studio
npm ci
npm start
```

`npm run build` builds the renderer and desktop bundles. `npm run check` checks Svelte and TypeScript. `npm test` runs the included automated suites. Run tests on disposable data and review any platform-specific exclusions. Development builds are for local testing.

## Keyboard shortcuts

| Action | macOS | Windows and Linux |
|---|---|---|
| Find a file or command | ⌘ K | Ctrl K |
| Open a vault | ⌘ ⌥ O | Ctrl Alt O |
| Switch between Write, Source and Read | ⌘ 1 / 2 / 3 | Ctrl 1 / 2 / 3 |
| Toggle Ask Hearth | ⌘ ⌥ J | Ctrl Alt J |
| Save all | ⌘ ⌥ S | Ctrl Alt S |
| Export | ⌘ ⇧ E | Ctrl Shift E |

## Troubleshooting

| Problem | What to check |
|---|---|
| The total is smaller than expected | Check the row count, clear the filter and deselect rows before calculating again. |
| The map is missing | Extract the entire sample ZIP. Keep the PNG beside the Markdown file. |
| An imported document is unsaved | Import creates a new draft. Use **Save As…** and keep the source file. |
| A destination disappeared | Keep the draft open. Save a copy to a new, writable location and reopen it before closing the draft. |
| An update is unavailable | Check the installed version and channel. Source builds and old previews may not contain an update feed. |
| An agent connects but sees no files | Check the folders assigned to that agent and the selected connection mode. [Connection guide](docs/CONNECT-AN-AGENT.md#diagnose-a-problem) |

## Feedback

[Open an issue](https://github.com/FerroxLabs/Hearth-Studio/issues/new) with your OS, CPU architecture, application version, exact steps, expected behavior and observed behavior. A small fictional example is especially helpful. Remove private paths, document contents, account details, API keys and pairing codes. Use GitHub private vulnerability reporting for security-sensitive findings rather than posting them in a public issue.

## License

Hearth Studio’s own code is provided under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and the [earlier MIT notice](LICENSE-MIT). Third-party components retain their original terms.

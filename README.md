# Hearth Studio

**Write the report. Check the numbers. Keep the files.**

Hearth Studio brings a Markdown editor, a spreadsheet and a folder of linked notes into one desktop workspace. Open ordinary files, follow a claim back to its source and decide which changes to save. Core editing and calculations work offline without an account.

[Try the sample](#try-the-sample) · [Build locally](#build-locally) · [File formats](#file-formats) · [Connect an agent](#connect-an-agent) · [Troubleshooting](#troubleshooting) · [Report a problem](https://github.com/FerroxLabs/Hearth-Studio/issues/new/choose)

> **Source preview · 2.0 beta**
> The source is available now. Signed installers are being prepared. When approved, downloads will appear in [Releases](https://github.com/FerroxLabs/Hearth-Studio/releases). Use copies of your files while testing.

![A passage plan open in Hearth’s Markdown editor with the route map, heading outline, crew notes and costs in neighboring tabs](docs/screenshots/passage.png)

## Try the sample

**[Download Island weekend](https://github.com/FerroxLabs/Hearth-Studio/raw/refs/heads/main/examples/Island-weekend.zip)** · [Browse the seven files](resources/Island%20weekend/) · [Follow the full walkthrough](docs/QUICKSTART.md)

Four people are sharing a boat trip. The passage plan says **210 per person**. Is that still right after a change to the fuel bill?

Once Hearth is running, choose **Help → Open Sample Project** for a fresh working copy. If you downloaded the ZIP, extract it and open the folder with **File → Open Folder…**. No model or API key is needed.

### Check the total

Open [Trip costs.csv](resources/Island%20weekend/Trip%20costs.csv). Type `Food` in **Filter rows**, then click **Analyze**. Hearth shows exactly which records contributed to the answer. Groceries cost 108 and drinking water cost 36, for a subtotal of **144**.

![Two filtered food rows and the local calculation showing 144 from rows four and five](docs/screenshots/filter.png)

### Chart the whole trip

Clear the filter. Choose **Chart**, group by **Category** and sum **Amount**. Five purchases become four bars because the two food expenses belong together.

![The grouped chart shows Charter 480, Fuel 120, Food 144 and Marina 96](docs/screenshots/chart.png)

### Link a figure to the report

Open a new Markdown file, save it as `Budget.md` and keep its tab open. In the costs table, open **Ask Hearth → Linked sum**. Choose **Amount**, enter **4** as the divisor, select the report and click **Keep linked**. Review and apply the proposed value.

| Try this in your working copy | Total | Per person |
|---|---:|---:|
| Start with the five original purchases | 840 | 210 |
| Change Diesel from 120 to 180 | 900 | 225 |

Choose **Review update** to inspect the revised figure before it goes into the report. Undo the report change and check that the fuel bill still says 180. [See the step-by-step exercise](docs/QUICKSTART.md#3-keep-the-per-person-figure-in-sync).

### Follow a reference

Open the extracted folder with **File → Open Vault…**. A vault is a folder of linked notes. Open `Crew notes.md` and select **Backlinks**. You can see who takes the first watch, which notes refer to that assignment and where each reference appears.

![Crew notes show Leo on first watch, with four incoming references in the Backlinks panel](docs/screenshots/backlinks.png)

### Keep the edits you want

Here’s a local writing review. The writer selected two suggestions and left the middle sentence alone. Check the target and the proposed wording before choosing **Apply**. One Undo reverses the accepted group.

![Review changes dialog comparing the original departure plan and two selected edits](docs/screenshots/writing-review.png)

To reproduce it, paste this into a new Markdown document, open **Ask Hearth**, choose **Review local suggestions together**, select the first and third changes and choose **Review selected changes**.

```markdown
# Departure plan

We made the decision to depart at first light.

The crew made the decision to pack extra water.

I made the decision to wait at North Pier.
```

## What you can do

| Workspace | Tasks |
|---|---|
| Write | Switch between formatted Markdown, source and reading views. Work with headings, lists, links, tables, quotes and images. |
| Data Studio | Sort and filter, type columns, group rows, build pivots and charts, inspect contributing records and export a filtered view. |
| Methods and reports | Save an analysis, map changed fields and review new results before updating a report. |
| Vault | Follow links and backlinks, compare selected notes, inspect conflicting passages and return to the underlying text. |
| Ask Hearth | Review the selected scope, ask a question, inspect quoted evidence and accept individual proposed changes. A provider is optional. |
| Recovery | Restore acknowledged drafts after interruption, retry failed saves and save a copy when a destination changes. |

## File formats

| Input | How Hearth handles it |
|---|---|
| Markdown, plain text and supported source files | Edit local text. Check the current tab and its path before saving. |
| CSV and TSV | Work with rows and columns or inspect the source. Keep identifiers with leading zeroes as text. |
| DOCX and HTML | Convert supported structures into a new Markdown draft. Inspect layout and changes before saving. |
| PDF | Extract an available text layer. Scans require OCR elsewhere. |
| XLSX and ODS | Preview a worksheet and range, then bring values into a draft. Macros do not run. |
| JSON and JSONL | Preview records and exclusions before creating a table. |
| SQLite and Parquet | Select columns and a bounded window of records. The source remains separate from the resulting draft. |
| PostgreSQL and MySQL | Use a dedicated read-only account and a verified TLS connection. Preview a table and review the imported rows. |

Export options include Markdown, delimited text, values-only spreadsheets, charts, standalone HTML, PDF and DOCX. Conversion can lose layout, formulas or unsupported objects. Keep originals and check exported files before relying on them.

## Privacy and AI

The editor and core calculations work locally. To use a model, configure a compatible provider in AI Settings. Inspect each request’s scope. A cloud provider can receive the approved text, questions or table data and can charge for processing. Check generated answers against the cited source.

Local recovery and retained work use the operating system’s credential protection when available. Keep independent backups. If the credential store is unavailable, resolve the warning before relying on recovery.

The public build does not include the development team's Google configuration. Google services require separate configuration and consent.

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

## Distribution channels

| Channel | Intended audience | Availability |
|---|---|---|
| [Beta](https://github.com/FerroxLabs/Hearth-Studio/releases) | Testers using disposable projects | Planned prereleases marked **Pre-release** |
| [Stable](https://github.com/FerroxLabs/Hearth-Studio/releases/latest) | General use | Pending qualification |

Planned targets are macOS arm64, Windows x64 and Linux x64. The Mac Studio bridge is platform-specific. A GitHub source archive contains code, not a desktop installer.

## App updates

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

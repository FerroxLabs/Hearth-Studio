# Hearth Studio

**Write a report, check the numbers behind it, and keep both files on your computer.** Hearth Studio is a desktop workspace for Markdown, linked notes and tabular data. You can work offline without an account or an AI provider.

> **Soft launch · source preview.** Signed downloads are being prepared. There is no public installer yet. Use disposable copies for testing. We’ll post verified builds on [GitHub Releases](https://github.com/FerroxLabs/Hearth-Studio/releases).

[Try the sample](#try-the-sample) · [File formats](#file-formats) · [Connect an agent](#connect-an-agent) · [Build locally](#build-locally) · [Report a problem](https://github.com/FerroxLabs/Hearth-Studio/issues)

## Try the sample

1. Choose **Help → Open Sample Project**. Hearth creates a working copy of the fictional Island weekend project.
2. Open the trip costs CSV. Filter the table and check the row count before using a total. Try grouping expenses by category.
3. Open a Markdown document in another tab. Insert a table or chart into the report and inspect the preview.
4. Change a source amount. For a linked value, review the proposed result before applying it. Undo the report edit and check the source file separately.
5. Export the report. Choose which local images to include, then open the result in a second reader.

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

The bundled Studio bridge currently targets Apple silicon Macs with Node available on the machine. Use a separate test folder and a separate client configuration for each agent.

1. Open **Studio → Local MCP** in Hearth, enable the listener and open the connection settings.
2. Copy the Studio configuration into your MCP client and call a tool to connect. Verify the pairing request in Hearth.
3. Select one or more folders. Their subfolders are included. Choose the access level and confirm it.
4. Choose whether Hearth should remember the grant and reconnect automatically. The app must be running to serve the client.
5. Watch Activity in Hearth. **Stop agent** ends access for that bridge identity and removes its remembered grant.

| Access | Behavior |
|---|---|
| Read-only | Read and analyze supported files in the chosen folders. |
| Supervised | Review proposed writes before they are applied. |
| Full access | Allow supported creates, overwrites and deletes within the granted folders without repeated approval. |

A paired client can retain what it has already received. Keep credentials, private folders and original research out of test grants. For a single passage, use the selection-based workflow instead of granting access to the entire folder.

## Distribution channels

| Channel | Intended audience | Availability |
|---|---|---|
| [Beta](https://github.com/FerroxLabs/Hearth-Studio/releases) | Testers using disposable projects | Planned prereleases marked **Pre-release** |
| [Stable](https://github.com/FerroxLabs/Hearth-Studio/releases/latest) | General use | Pending qualification |

Planned targets are macOS arm64, Windows x64 and Linux x64. The Mac Studio bridge is platform-specific. A GitHub source archive contains code, not a desktop installer.

## Build locally

Use Node.js 24 LTS with npm. On macOS install the Xcode command-line tools for the bundled pairing helper. Use a working graphical desktop for Electron.

```sh
git clone https://github.com/FerroxLabs/Hearth-Studio.git
cd Hearth-Studio
npm ci
npm start
```

`npm run build` builds the renderer and desktop bundles. `npm run check` checks Svelte and TypeScript. `npm test` runs the included automated suites. Run tests on disposable data and review any platform-specific exclusions. Development builds are for local testing.

## Feedback

[Open an issue](https://github.com/FerroxLabs/Hearth-Studio/issues/new) with your OS, CPU architecture, application version, exact steps, expected behavior and observed behavior. A small fictional example is especially helpful. Remove private paths, document contents, account details, API keys and pairing codes. Use GitHub private vulnerability reporting for security-sensitive findings rather than posting them in a public issue.

## License

Hearth Studio’s own code is provided under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and the [earlier MIT notice](LICENSE-MIT). Third-party components retain their original terms.

## App updates

In an update-enabled desktop release, choose **Help → Check for Updates**. Enable **Automatically Download Updates** to check at startup and every six hours while Hearth is open. Background checks are off by default. Checks contact GitHub and do not send your documents. You can postpone restarting. The normal draft-recovery checks run before installation.

Stable builds stay on stable releases. Beta builds can advance to a newer beta or stable release. Older preview builds without an updater need a one-time manual install of the first signed release. See the [release and verification guide](docs/RELEASING.md).

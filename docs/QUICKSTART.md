# Island weekend · hands-on guide

You’re splitting a weekend trip among four people. The crew needs a route, a watch list and a budget that reflects a late change to the fuel bill. All seven files in this example are fictional. No login, API key or internet connection is needed once you have the app and files.

[Download the sample ZIP](https://github.com/FerroxLabs/Hearth-Studio/raw/refs/heads/main/examples/Island-weekend.zip) or [browse the original files](../resources/Island%20weekend/). Extract the entire folder to keep the map and links working. **Help → Open Sample Project** also creates a working copy.

## 1. Edit a plan without losing the Markdown

Open **Passage plan.md** and choose **Write**. Shorten the opening sentence to “We’ll leave at first light to clear the channel before the wind picks up.” Choose **Source** to inspect the map reference and the waypoint table. Switch to **Read** to check the result.

The map is a file named `Route.png` next to the document. If you move the document by itself, the map can disappear. Keep the files together.

## 2. Answer “How much did we spend on food?”

Open **Trip costs.csv** and choose **Table**. Enter `Food` in **Filter rows**. Only Groceries and Drinking water should remain. Click **Analyze** and look for an Amount total of **144**.

Clear the filter before switching to **Chart**. Set **Group by** to **Category** and **Sum** to **Amount**. The five source records now produce four bars.

| Category | Source items | Total |
|---|---|---:|
| Charter | Boat hire | 480 |
| Fuel | Diesel | 120 |
| Food | Groceries and drinking water | 144 |
| Marina | Overnight berth | 96 |
| **All expenses** | **Five items** | **840** |

To send just the food rows, return to **Table**, filter again, open **Export data…** and choose **Current view (filters and sort)**. Check the preview for exactly two rows. Save a new spreadsheet, then reopen it in a spreadsheet reader and confirm there are no other trips.

## 3. Keep the per-person figure in sync

1. Create a Markdown document, type `# Cost per person` and save it as `Budget.md`. Keep the tab open.
2. Return to **Trip costs.csv**. Clear the filter and any row selection. Open **Ask Hearth → Linked sum**.
3. Set **Measure** to **Amount**, enter **4** for **Divisor** and choose **Budget.md** as the Markdown report.
4. Choose **Keep linked**. Review the proposed edit and apply it. The report should show **210**. Save it.
5. In your working copy of the CSV, change Diesel from **120** to **180**. The new total is 900. Inspect **Review update** before applying **225** to the report.
6. Undo once in the report. The budget should return to 210 while the CSV still contains 180. Restore Diesel to 120 before repeating the exercise.

A link tracks the value inserted through **Keep linked**. A number you typed into an unrelated paragraph won’t change automatically.

## 4. Find who takes the first watch

Choose **File → Open Vault…** and select the extracted Island weekend folder. Open **Crew notes.md**. Under **On deck**, Leo takes the first watch. Switch to **Backlinks** and follow a reference from **Home.md**. Use **Back** to return.

Try adding a note with `[[Crew notes#On deck]]`. Save and refresh the vault to see the relationship. A vault is a folder of notes. Choosing it for local navigation does not grant a connected agent access to the folder.

## 5. Export a copy

Open the passage plan. Choose **File → Export…** and inspect the preview. Include the route map if the recipient needs it. Save a PDF or Word copy with a different name. Reopen the result and check the heading, map and timetable. If you export a linked value, it reflects the last approved result.

## Optional agent exercise

Use the [connection instructions](../README.md#connect-an-agent). Start with **Read-only** on a disposable copy. Ask the client to do the following.

> Use only Hearth. Find Trip costs.csv, calculate the total by category and the cost per person for four travelers. Identify which two items contribute to Food. Report the filename and the source revision. Don’t change any files.

Check the response against the table above. For a second exercise, choose a separate empty output folder with a suitable write grant. Ask for a new Markdown report and chart, then have the client list and read both outputs back. Confirm the chart is visible when the report opens. Stop the agent when finished.

[Back to the README](../README.md)

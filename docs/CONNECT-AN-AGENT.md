# Connect a local MCP client

Use this guide for the **Studio access** workflow on Apple silicon macOS. Start with a copy of [Island weekend](../examples/Island-weekend.zip). An agent with full access can change files, so a dedicated test folder is a good starting point.

## Pair once

1. Open Hearth Studio and go to **Studio → Local MCP**. Turn on the listener. Enable **Listen when Hearth opens** if you want it to return on launch.
2. Open **Connection settings**. Leave **Studio access** selected. For Codex, choose the Codex TOML format under **Advanced**. For clients that accept JSON, use the JSON format.
3. Select **Copy MCP configuration**. Paste it in the local client's MCP settings. The generated command includes paths to your particular app and profile. Keep the configuration private.
4. Ask the client to run `studio_status`. Keep it running while you confirm the matching pairing request in Hearth. If the client closes short-lived setup requests, use **Pair now in Hearth** with the same configuration.
5. Select one or more folders. **Add another folder** lets you include a second project or a separate output folder. Choose a permission level and confirm.
6. For repeat access, select **Remember access** and **Reconnect automatically**. Start a new client session and ask for status again. A remembered identity can reconnect while Hearth is running. A closed client may leave Hearth showing **Listening** between requests.

Use a separate configuration for each agent. Access follows the bridge identity. Other software using the same local identity can exercise that grant.

## Choose the access level

| Level | Use it when |
|---|---|
| Read-only | You want the agent to inspect files and calculate totals. |
| Supervised | You want the agent to prepare changes for your review. |
| Full access | You trust it to create, change and delete supported files in the selected folders without asking again. |

For a single passage, turn off Studio access and Workspace mode and use the selection-based workflow. Pairing alone does not share content in that mode. Review the selected text and permissions before starting the job.

## Try two requests

First, give read access to your copy of the example. Ask the agent to do the following.

> Use Hearth only. List the granted folders, find Trip costs.csv, calculate the total by category and the median receipt, and tell me which rows contribute to Food. Leave all files unchanged.

The original has five rows totaling 840, a median of 108 and a Food subtotal of 144. If you changed Diesel during the walkthrough, the total will be different.

For a writing test, grant appropriate access to an empty output folder. Use only disposable copies for this exercise.

> Use Hearth to create a new Costs.svg chart by category and a new Budget.md report. Keep the report and chart together. Use the CSV and chart revisions as sources. Include the total and cost per person for four people. Verify both files by reading them back, then open the report in Hearth. Stop if either name is already taken.

A sibling chart can be embedded with `![Costs by category](Costs.svg)`. Verify the image in the opened report. A completed calculation alone does not prove that a file was written.

## Diagnose a problem

| Symptom | Check |
|---|---|
| Paired but no files | Check which folders you granted and whether the confirmation was completed. |
| Waiting for selections | Check whether you copied the selection-based configuration. Switch to Studio access for folder workflows. |
| Connection closed | Check that the same Hearth profile is running. If you moved the app, copy its configuration again. |
| Save refused | Look for unsaved edits, an open target, a newer source revision or a permission mismatch. Re-read before retrying. |
| Uncertain whether a chart exists | Use `studio_list` and `studio_read` to verify the output path and revision. |

**Stop agent** disconnects the identity and forgets its remembered access. It cannot recall information already sent. In **Agent file history**, review a batch before attempting Undo. Subsequent edits can prevent an automatic rollback.

[Return to Hearth Studio](../README.md)

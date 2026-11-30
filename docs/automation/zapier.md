# Zapier starter template

Use **Google Sheets → New Spreadsheet Row** to report a synthetic stock alert to Track.
**Webhooks by Zapier** requires a paid plan. First
[set up a test source](../automation.md#set-up-a-source).

1. Create a blank test sheet with the seven JSON keys below as column headers. Format the
   `sentAt` column as plain text. Add a row with the sample values, replacing `sentAt`
   with the current time.
2. Create a Zap named **Report stock alerts to Track**. Select **Google Sheets** as the
   trigger app and **New Spreadsheet Row** as the event. Connect your Google account,
   select the test spreadsheet and worksheet, and test the trigger using the sample row.
3. Add **Webhooks by Zapier → POST**. Set **URL** to your Track origin followed by
   `/api/events` and **Payload Type** to **Json**. In **Data**, add the seven fields below,
   mapping each to the Google Sheets column with the same name. Set **Wrap Request In
   Array** to **No**. Under **Headers**, set `Authorization` to `Bearer <source-key>`,
   using a dedicated test source key. **Json** sends `Content-Type: application/json`.

   Webhooks by Zapier stores the header in plaintext, visible to anyone with access to the
   Zap. Keep the test Zap private and unpublished. For a shared Zap, consider
   [API by Zapier](https://help.zapier.com/hc/en-us/articles/44391646192397-Ways-to-make-API-requests-in-Zapier),
   which stores a static header in a separate connection.

Use this JSON object as the expected POST body.

```json
{
	"key": "stock-threshold-test",
	"kind": "alert",
	"state": "open",
	"sentAt": "2026-11-29T10:00:00.000Z",
	"title": "Sample item below stock threshold",
	"severity": "high",
	"body": "Synthetic check: sample stock fell below the reorder point."
}
```

Keep the Zap unpublished during setup. Test the POST action twice with the same trigger
record for the open and retry. Then add a second row with the same values except for
`state` set to `cleared` and `sentAt` set to a later current timestamp. Test the trigger
again, select that row, and test the POST action again.
[Check the Track responses](../automation.md#send-and-check-an-alert).

[Zapier webhook documentation](https://help.zapier.com/hc/en-us/articles/8496326446989-Send-webhooks-in-Zap-workflows)

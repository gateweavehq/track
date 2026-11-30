# n8n starter template

Use **Manual Trigger** to send a synthetic missed-backup alert to Track. First
[set up a test source](../automation.md#set-up-a-source).

1. Create a workflow named **Report a missed backup to Track**. Connect **Manual Trigger**
   to **HTTP Request**.
2. In **HTTP Request**, set **Method** to **POST** and **URL** to your Track origin followed
   by `/api/events`. Set **Authentication** to **Generic Credential Type** and choose
   **Header Auth**. Create a private credential with **Name** set to `Authorization` and
   **Value** set to `Bearer <source-key>`, using your actual key.
3. Turn on **Send Body**, set **Body Content Type** to **JSON**, and select **Using JSON**
   under **Specify Body**. This sends `Content-Type: application/json`. Paste the seven fields
   below as a fixed JSON body and replace `sentAt` with the current time.

```json
{
	"key": "backup-nightly-test",
	"kind": "alert",
	"state": "open",
	"sentAt": "2026-11-29T10:00:00.000Z",
	"title": "Nightly backup missed",
	"severity": "high",
	"body": "Synthetic check: the nightly backup did not finish."
}
```

Click **Execute Workflow** to send the open. Run it again with the same JSON to test a
retry. Then change only `state` to `cleared` and `sentAt` to a later current timestamp and
run it again. [Check the Track responses](../automation.md#send-and-check-an-alert).

[n8n HTTP Request documentation](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest)

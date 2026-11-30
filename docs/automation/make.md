# Make starter template

Use an on-demand scenario to send a synthetic report-delivery failure to Track. First
[set up a test source](../automation.md#set-up-a-source).

1. Create a scenario named **Report failed deliveries to Track**. Set scheduling to
   **On demand** and add **HTTP → Make a request** (version 4) as the first module.
2. Set **Method** to **POST** and **URL** to your Track origin followed by `/api/events`.
   Under **Authentication type**, choose **API key** and create a private keychain.
   Configure it to send the key in a header named `Authorization`. Store
   `Bearer <source-key>` as the key value, using your actual key. Under **Allowed service origins**,
   enter only your HTTPS Track origin and leave **Restrict requests to service URLs** on.
3. Set **Body content type** to **application/json** and **Body input method** to
   **Data structure**. Create a structure with one Text field for each of the seven keys
   below. You can generate the structure from the sample JSON. In the module's body
   fields, confirm each generated field uses Text, especially `sentAt`. Enter the sample values
   and replace `sentAt` with the current time.

```json
{
	"key": "report-delivery-test",
	"kind": "alert",
	"state": "open",
	"sentAt": "2026-11-29T10:00:00.000Z",
	"title": "Sample report delivery failed",
	"severity": "high",
	"body": "Synthetic check: the scheduled sample report was not delivered."
}
```

Click **Run once** to send the open and again with the same body to test a retry. Then
change only `state` to `cleared` and `sentAt` to a later current timestamp and click
**Run once** again. [Check the Track responses](../automation.md#send-and-check-an-alert).

[Make HTTP documentation](https://apps.make.com/http)

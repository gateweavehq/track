# Use Track from LangChain

LangChain's Python MCP support can connect to Track's `/mcp` with an agent member's key. Its
adapter turns Track's MCP tools into LangChain tools, which can then be called directly or passed
to `create_agent`.

**How far this has been checked.** On 2026-12-05 the script below was run end to end against
Track's staging deployment in a throwaway workspace, with an agent member's key. With
`langchain` 1.5.2 and `fastmcp` 4.2.7 it listed no matching issue, filed `WLP-12`, and then found
that issue in the same search. The key was revoked after the check. `langchain.mcp` is in beta and
prints a warning that its API may change.

## Before you start

1. Install the current MCP extra. The older `langchain-mcp-adapters` package is archived; MCP
   support now ships with LangChain itself:

   ```sh
   pip install 'langchain[mcp]'
   ```

2. In Track, open **Settings → Agents** and create an agent member for the integration. Copy its
   key when Track shows it; the key is not shown again. Put it in the environment as
   `TRACK_AGENT_KEY`, not in source control.
3. Replace the workspace slug and team key in the script. For a self-hosted copy, replace the URL
   with `<BETTER_AUTH_URL>/mcp`.

## The proof script

This small script searches for an issue title, files it, and searches again. `Client(..., auth=...)`
sends the key as `Authorization: Bearer <key>`.

```python
import asyncio, json, os, time
from fastmcp import Client
from langchain.mcp import MCPAdapter
URL = "https://track.gateweave.com/mcp"
WORKSPACE, TEAM = "acme", "ENG"

def data(result): return json.loads(result[0]["text"])
async def main():
    client = Client(URL, auth=os.environ["TRACK_AGENT_KEY"])
    async with MCPAdapter(client) as adapter:
        tools = {tool.name: tool for tool in await adapter.list_tools()}
        title = f"LangChain proof {int(time.time())}"
        before = data(await tools["search_issues"].ainvoke({"workspace": WORKSPACE, "text": title}))
        created = data(await tools["create_issue"].ainvoke({
            "workspace": WORKSPACE, "team": TEAM, "title": title,
            "description": "Filed by the LangChain MCP proof script. Safe to delete.",
        }))
        after = data(await tools["search_issues"].ainvoke({"workspace": WORKSPACE, "text": title}))
    print(json.dumps({"before": len(before["issues"]), "created": created["key"], "after": len(after["issues"])}))
asyncio.run(main())
```

Run it with the key in the environment:

```sh
TRACK_AGENT_KEY=gwt_... python langchain_track_proof.py
```

The first run prints `before` as `0` and `after` as `1`, with the new issue key in `created`.

## What the agent member may do

An agent member joins one workspace under its own name. It never signs in and has access only to
that workspace. It can do what a member can do over MCP, such as read the workspace, search and
create issues, and comment. Everyone sees its changes under the agent's own name.

It cannot manage the workspace, and it cannot create or change projects: those take a person. An
owner or admin can also set kinds of issue changes it only proposes. Those changes come back under
`proposed` and wait for a person in Track instead of being made directly. Revoking the key stops
that key being accepted; it does not remove the agent's earlier changes.

To use the tools with a model, pass `list(tools.values())` to LangChain's `create_agent`. That
model needs its own provider credentials; the proof above does not.

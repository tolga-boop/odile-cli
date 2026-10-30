# odile

Connect your agent to Odile services and test its API permissions from the terminal. Odile Gate first, Odile Direct alongside. No sign-up, no dependencies, Node 18+.

```bash
npx -y github:tolga-boop/odile-cli#v0.1.1 sandbox
```

```
Odile Gate sandbox: project p…
  gateway  https://gate.odilelabs.com/g/p…   (your agent calls this, not the API)
  app      "demo agent" may only call: GET /customers/:cid/tickets/:id
  keys     saved in ~/.config/odile/cli.json (mode 600), never printed

  GET    /customers/A/tickets/1  ->  200 {"id":1,"customer":"A","title":"Ticket 1",…
  DELETE /customers/A/tickets/1  ->  403 refused: route_not_allowed
```

To keep the `odile` command: `npm install -g github:tolga-boop/odile-cli#v0.1.1`. The `#v0.1.1` tag is the release these instructions were tested on.

## Commands

| Command | What happens |
|---|---|
| `odile sandbox` | Creates a free Odile Gate project in front of a demo ticket API, gives one agent a key that may only read tickets, then makes one allowed and one refused call through the gateway. |
| `odile gate <tool>` | Any Gate tool: `create`, `add_app`, `apps`, `audit`, `metrics`, `check`, `explain`, `create_run`, `sync --config-file odile.yaml`. Your selected project's id and admin key are filled in; `--sandbox` uses the sandbox instead. Running `odile sandbox` never changes a project you selected. |
| `odile lookup +15619166642` | Odile Direct: whether AI agents can reach a business by its phone number, and its agent card. Free. |
| `odile benchmark` | The published AI receptionist benchmark. |
| `odile tools`, `odile call <tool>` | Every tool on both servers, and a direct call to any of them. Tools for your own account (answering lines, balances) need a sign-in, so use those from an MCP client. |
| `odile mcp` | The lines that connect both MCP servers to Claude Code, Cursor and other MCP clients. |

Flags become tool arguments (`--business-name` is `business_name`). `--<name>-file path` reads a value from a file, so an API key never sits in your shell history:

```bash
odile gate create --name "Shop API" --upstream https://api.example.com --header-name Authorization --header-value-file ./api-key
odile gate add_app --name storefront --routes "GET /orders/:id" --routes "POST /orders"
odile gate audit
```

## Keys

Gate shows an admin key and each app key once. The CLI saves them in `~/.config/odile/cli.json` (mode 600; `ODILE_CONFIG` moves it) and prints where they are, never the values. It talks only to `gate.odilelabs.com` and `odilelabs.com`, the same public MCP servers your agent can connect to.

## Prices

Gate is free for 3 apps and 10,000 calls a month. Direct lookups are free, and each agent gets 50 free tasks a month. Everything else: https://odilelabs.com/pricing

MIT © OdileUSA L.L.C. (Odile Labs)

// Odile CLI: Odile Labs' public MCP tools (Gate, Direct, After Hours) as shell commands. Node 18+, no dependencies.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const VERSION = '0.1.5'
const SANDBOX_API = 'https://sandbox.gate.odilelabs.com'
const TICKET_ROUTE = 'GET /customers/:cid/tickets/:id'
const SECRET = /^(admin_key|key|app_key|approver_key|run_token|token|secret|password)$/
const RENAMED = { gate_add_app: 'gate_create_app', gate_create_app: 'gate_add_app' }
const ALIAS = { apps: 'list_apps', explain: 'explain_refusal', check: 'check_setup', actions: 'list_actions', sync: 'sync_declarative', validate: 'validate_config', create: 'create_project' }

const url = srv => srv === 'gate' ? (process.env.ODILE_GATE_MCP || 'https://gate.odilelabs.com/mcp') : (process.env.ODILE_MCP || 'https://odilelabs.com/mcp')
export const configPath = () => process.env.ODILE_CONFIG || join(homedir(), '.config', 'odile', 'cli.json')

export function loadConfig() {
  try { return JSON.parse(readFileSync(configPath(), 'utf8')) } catch { return {} }
}
function saveConfig(cfg) {
  mkdirSync(dirname(configPath()), { recursive: true, mode: 0o700 })
  writeFileSync(configPath(), JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 })
  chmodSync(configPath(), 0o600)
}

let seq = 0
export async function rpc(srv, method, params = {}) {
  const r = await fetch(url(srv), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': `odile-cli/${VERSION}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
    signal: AbortSignal.timeout(60_000),
  })
  const text = await r.text()
  // Streamable HTTP may answer as SSE; the JSON-RPC reply is the last data: line.
  const body = (r.headers.get('content-type') || '').includes('text/event-stream')
    ? text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean).pop() : text
  if (r.status === 401) throw new Error(`${params.name || method} needs a sign-in; connect ${url(srv)} in an MCP client (\`odile mcp\`) and use it there`)
  let msg
  try { msg = JSON.parse(body) } catch { throw new Error(`${url(srv)} answered HTTP ${r.status} without JSON`) }
  if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error))
  return msg.result
}

async function callTool(srv, name, args) {
  const res = await rpc(srv, 'tools/call', { name, arguments: args })
  const text = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  let data = res.structuredContent
  if (data === undefined) { try { data = JSON.parse(text) } catch { data = text } }
  if (res.isError) throw new Error(typeof data === 'string' ? data : JSON.stringify(data))
  return data
}

// --flag value pairs; repeated flags collect; dashes become underscores (--business-name -> business_name).
export function parseArgs(argv) {
  const pos = [], opts = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { pos.push(a); continue }
    const eq = a.indexOf('=')
    const key = (eq > 0 ? a.slice(2, eq) : a.slice(2)).replace(/-/g, '_')
    const val = eq > 0 ? a.slice(eq + 1) : (i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[++i] : 'true')
    opts[key] = key in opts ? [].concat(opts[key], val) : val
  }
  return { pos, opts }
}

// Shell strings become the types the tool's schema declares; a phone number stays a string.
export function coerce(schema = {}, opts = {}) {
  const props = schema.properties || {}, out = {}
  for (const [k, raw] of Object.entries(opts)) {
    const t = props[k]?.type
    const one = v => typeof v !== 'string' ? v
      : t === 'number' || t === 'integer' ? Number(v)
      : t === 'boolean' ? v === 'true'
      : t === 'object' || (t === 'array' && /^\s*\[/.test(v)) ? JSON.parse(v) : v
    out[k] = t === 'array' ? [].concat(raw).flatMap(v => [].concat(one(v))) : one([].concat(raw).at(-1))
  }
  return out
}

// Keys are shown once by the servers: keep them in the 0600 config and print a pointer instead.
function stash(data, label, cfg) {
  const walk = (o, path) => {
    if (Array.isArray(o)) return o.map((v, i) => walk(v, `${path}[${i}]`))
    if (!o || typeof o !== 'object') return o
    return Object.fromEntries(Object.entries(o).map(([k, v]) => {
      const at = path ? `${path}.${k}` : k
      if (!SECRET.test(k) || typeof v !== 'string' || !v) return [k, walk(v, at)]
      ;(cfg.saved ||= {})[`${label} ${at}`] = v
      return [k, `(saved in ${configPath()})`]
    }))
  }
  return walk(data, '')
}

// slot is the saved project a call reads and a create writes: 'gate' (the one you selected) or 'sandbox'.
async function run(name, opts = {}, slot = 'gate', extra = {}) {
  if (!name) throw new Error('name a tool; `odile tools` lists them')
  const srv = name.startsWith('gate_') ? 'gate' : 'direct'
  const listed = (await rpc(srv, 'tools/list')).tools
  // Gate lists gate_create_app and still answers its older name gate_add_app (not listed); use whichever the server lists.
  const tool = listed.find(t => t.name === name) || listed.find(t => t.name === RENAMED[name])
  if (!tool) throw new Error(`no tool "${name}" on ${url(srv)}; \`odile tools ${srv}\` lists them`)
  name = tool.name
  const props = tool.inputSchema?.properties || {}
  opts = { ...opts }
  // --header-value-file ./secret reads a value from a file, so secrets stay out of shell history.
  for (const k of Object.keys(opts)) if (k.endsWith('_file') && props[k.slice(0, -5)]) { opts[k.slice(0, -5)] = readFileSync(opts[k], 'utf8').trim(); delete opts[k] }
  const cfg = loadConfig(), before = JSON.stringify(cfg), args = coerce(tool.inputSchema, opts)
  for (const k of ['project_id', 'admin_key']) if (props[k] && args[k] === undefined && cfg[slot]?.[k]) args[k] = cfg[slot][k]
  const data = await callTool(srv, name, args)
  if (name === 'gate_create_project' && data?.project_id) cfg[slot] = { project_id: data.project_id, admin_key: data.admin_key, gateway: data.gateway, ...extra }
  const shown = stash(data, [name, data?.project_id || args.project_id, args.name].filter(Boolean).join(':'), cfg)
  if (JSON.stringify(cfg) !== before) saveConfig(cfg)
  return { data, shown }
}

async function sandbox(log) {
  // The sandbox gets its own slot; it becomes the selected project only when you have none (or the last one was a sandbox).
  const was = loadConfig(), select = !was.gate || was.gate.project_id === was.sandbox?.project_id
  // Safe resume: if the last run made the project but not its app, finish that project once rather than make another
  // (project creation is limited to 3 a minute per address). Only a project this command marked pending is resumed, with its own saved key.
  const s = was.sandbox, resume = s?.pending === 1 && s.project_id && s.admin_key && s.gateway
  let p
  if (resume) {
    p = s; saveConfig({ ...was, sandbox: { ...s, pending: 2 } })
    log(`Resuming the sandbox project ${p.project_id} from your last run: its app was not created.`)
  } else p = (await run('gate_create_project', { name: 'odile sandbox', upstream: SANDBOX_API }, 'sandbox', { pending: 1 })).data
  const { data: a } = await run('gate_create_app', { name: 'demo agent', routes: TICKET_ROUTE }, 'sandbox')
  { const cfg = loadConfig(); delete cfg.sandbox?.pending; saveConfig(cfg) }
  if (select) { const cfg = loadConfig(); cfg.gate = cfg.sandbox; saveConfig(cfg) }
  const hit = async (method, path) => {
    const r = await fetch(p.gateway + path, { method, headers: { authorization: `Bearer ${a.key}`, 'user-agent': `odile-cli/${VERSION}` }, signal: AbortSignal.timeout(30_000) })
    return { status: r.status, refused: r.headers.get('x-gate-refused'), body: (await r.text()).slice(0, 70) }
  }
  const ok = await hit('GET', '/customers/A/tickets/1'), no = await hit('DELETE', '/customers/A/tickets/1')
  const flag = select ? '' : ' --sandbox'
  const next = [[`odile gate audit${flag}`, 'every call, newest first'], [`odile gate explain ${no.refused || 'route_not_allowed'}`, 'why a call was refused'],
    [`odile gate add_app${flag} --name my-agent --routes "GET /orders/:id"`, 'another app, its own key'],
    ['odile gate create --name "My API" --upstream https://api.example.com --header-name Authorization --header-value-file ./api-key', '']]
  log(`Odile Gate sandbox: project ${p.project_id}
  gateway  ${p.gateway}   (your agent calls this, not the API)
  app      "demo agent" may only call: ${TICKET_ROUTE}
  keys     saved in ${configPath()} (mode 600), never printed${select ? '' : `\n  your selected project ${was.gate.project_id} stays selected; add --sandbox to use this one`}

  GET    /customers/A/tickets/1  ->  ${ok.status} ${ok.body}
  DELETE /customers/A/tickets/1  ->  ${no.status} refused: ${no.refused}

Next:
${next.map(([c, why]) => `  ${why ? c.padEnd(64) + why : c}`).join('\n')}
  dashboard: ${p.dashboard || 'https://gate.odilelabs.com/dashboard'}`)
  return ok.status === 200 && no.status === 403 && no.refused === 'route_not_allowed' ? 0 : 1
}

async function tools(which, log) {
  for (const srv of which ? [which] : ['gate', 'direct']) {
    log(`${srv === 'gate' ? 'Odile Gate' : 'Odile Direct and After Hours'}: ${url(srv)}`)
    for (const t of (await rpc(srv, 'tools/list')).tools) {
      const need = (t.inputSchema?.required || []).filter(r => r !== 'project_id' && r !== 'admin_key').map(r => '--' + r.replace(/_/g, '-'))
      log(`  ${t.name.padEnd(28)} ${need.join(' ')}\n      ${(t.description || '').split(/(?<=\.)\s/)[0].slice(0, 110)}`)
    }
  }
  return 0
}

const HELP = `odile ${VERSION}: Odile Labs from your terminal. The commands below need no sign-up.

  odile sandbox                  Free Odile Gate project in 10 seconds: an agent key that may read
                                 tickets, then one allowed and one refused call through the gateway
  odile gate <tool> [--arg v]    Any Gate tool: create, add_app, apps, audit, metrics, check, explain,
                                 create_run, sync --config-file odile.yaml ... (odile tools gate);
                                 --sandbox points it at your sandbox instead of your selected project
  odile lookup <+E.164>          Odile Direct: can AI agents reach this business by phone number? (free)
  odile benchmark                The published AI receptionist benchmark
  odile tools [gate|direct]      Every tool and the flags it needs
  odile call <tool> [--arg v]    Call any tool on either server (account tools need an MCP sign-in)
  odile mcp                      Connect both MCP servers to Claude Code, Cursor and others

Flags become tool arguments (--business-name -> business_name); --x-file path reads x from a file.
Gate's project_id and admin_key come from your saved project. Keys go to ~/.config/odile/cli.json
(mode 600) and are never printed. Docs: https://odilelabs.com/developers`

const MCP = `Claude Code:
  claude mcp add --transport http odile https://odilelabs.com/mcp
  claude mcp add --transport http odile-gate https://gate.odilelabs.com/mcp
Cursor, Windsurf and other MCP clients:
  {"mcpServers": {"odile": {"url": "https://odilelabs.com/mcp"}, "odile-gate": {"url": "https://gate.odilelabs.com/mcp"}}}`

const show = (r, log) => { log(typeof r.shown === 'string' ? r.shown : JSON.stringify(r.shown, null, 2)); return 0 }

export async function main(argv, log = console.log) {
  const [cmd, ...rest] = argv
  const { pos, opts } = parseArgs(rest)
  try {
    switch (cmd) {
      case undefined: case 'help': case '--help': case '-h': log(HELP); return 0
      case 'version': case '--version': case '-v': log(VERSION); return 0
      case 'sandbox': return await sandbox(log)
      case 'lookup': return show(await run('find_business_agent', { ...opts, number: pos[0] ?? opts.number }), log)
      case 'benchmark': return show(await run('get_receptionist_benchmark', opts), log)
      case 'gate': {
        const sub = pos.shift()
        if (!sub) throw new Error('usage: odile gate <tool> [--arg value]; `odile tools gate` lists them')
        const name = 'gate_' + (ALIAS[sub] || sub).replace(/^gate_/, '').replace(/-/g, '_'), slot = opts.sandbox ? 'sandbox' : 'gate'
        delete opts.sandbox
        if (name === 'gate_explain_refusal' && pos[0]) opts.reason ??= pos[0]
        return show(await run(name, opts, slot), log)
      }
      case 'call': return show(await run(pos[0], opts), log)
      case 'tools': return await tools(pos[0], log)
      case 'mcp': log(MCP); return 0
      default: throw new Error(`unknown command "${cmd}"; run \`odile help\``)
    }
  } catch (e) {
    console.error(`odile: ${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`)
    return 1
  }
}

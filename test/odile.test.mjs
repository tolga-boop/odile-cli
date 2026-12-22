import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coerce, main, parseArgs } from '../lib/odile.mjs'

const tools = [
  { name: 'gate_create_project', inputSchema: { type: 'object', properties: { name: { type: 'string' }, upstream: { type: 'string' }, header_value: { type: 'string' } }, required: ['name', 'upstream'] } },
  { name: 'gate_create_app', inputSchema: { type: 'object', properties: { project_id: { type: 'string' }, admin_key: { type: 'string' }, name: { type: 'string' }, routes: { type: 'array' }, per_minute: { type: 'integer' } } } },
  { name: 'find_business_agent', inputSchema: { type: 'object', properties: { number: { type: 'string' } }, required: ['number'] } },
  { name: 'gate_audit', inputSchema: { type: 'object', properties: { project_id: { type: 'string' }, admin_key: { type: 'string' } } } },
]
const seen = []
let refusal = 'route_not_allowed'
let failApp = 0 // how many gate_create_app calls answer an error before one succeeds
const freshConfig = () => { process.env.ODILE_CONFIG = join(mkdtempSync(join(tmpdir(), 'odile-cli-')), 'cli.json') }
let base, server

before(async () => {
  server = createServer(async (req, res) => {
    if (req.url.startsWith('/g/p1/')) { // the project gateway: only the demo app's GET passes
      const ok = req.method === 'GET' && req.headers.authorization === 'Bearer app_secret_1'
      res.writeHead(ok ? 200 : 403, ok ? {} : { 'x-gate-refused': refusal })
      return res.end(ok ? '{"id":1,"customer":"A"}' : '{"error":"no allowed route"}')
    }
    let body = ''
    for await (const c of req) body += c
    const { id, method, params } = JSON.parse(body)
    seen.push({ path: req.url, method, params })
    const appFails = method === 'tools/call' && /^gate_(add|create)_app$/.test(params?.name) && failApp > 0 && failApp--
    const out = appFails ? { isError: true, content: [{ type: 'text', text: '{"error":"upstream unavailable"}' }] } : method === 'tools/list' ? { tools } : {
      gate_create_project: { content: [{ type: 'text', text: JSON.stringify({ project_id: 'p1', admin_key: 'ga_secret_1', gateway: `${base}/g/p1` }) }] },
      gate_create_app: { content: [{ type: 'text', text: JSON.stringify({ app: { id: 'app_1', key: 'app_secret_1' }, key: 'app_secret_1' }) }] },
      find_business_agent: { content: [{ type: 'text', text: JSON.stringify({ found: true, number: params.arguments.number }) }] },
      gate_add_app: { content: [{ type: 'text', text: JSON.stringify({ app: { id: 'app_1', key: 'app_secret_1' }, key: 'app_secret_1' }) }] },
      gate_audit: { content: [{ type: 'text', text: JSON.stringify({ calls: [], project: params.arguments.project_id }) }] },
    }[params.name] || { isError: true, content: [{ type: 'text', text: 'no such tool' }] }
    const msg = JSON.stringify({ jsonrpc: '2.0', id, result: out })
    if (params?.name === 'find_business_agent') { // the Direct server answers as SSE here
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.end(`event: message\ndata: ${msg}\n\n`)
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(msg)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
  process.env.ODILE_GATE_MCP = `${base}/gate`
  process.env.ODILE_MCP = `${base}/mcp`
  process.env.ODILE_CONFIG = join(mkdtempSync(join(tmpdir(), 'odile-cli-')), 'cli.json')
})
after(() => server.close())

test('flags become tool arguments of the declared type; a phone number stays a string', () => {
  const { pos, opts } = parseArgs(['+15615551234', '--business-name', "Ana's", '--per-minute=30', '--routes', 'GET /a', '--routes', 'POST /b', '--dry-run'])
  assert.deepEqual(pos, ['+15615551234'])
  assert.deepEqual(coerce(tools[1].inputSchema, { ...opts, name: '15615551234' }),
    { business_name: "Ana's", per_minute: 30, routes: ['GET /a', 'POST /b'], dry_run: 'true', name: '15615551234' })
  assert.deepEqual(coerce(tools[1].inputSchema, { routes: '["GET /a","GET /b"]' }), { routes: ['GET /a', 'GET /b'] })
})

test('sandbox: allowed read, refused delete, keys saved 0600 and never printed', async () => {
  const lines = []
  assert.equal(await main(['sandbox'], l => lines.push(l)), 0)
  const out = lines.join('\n')
  assert.match(out, /GET {4}\/customers\/A\/tickets\/1 {2}-> {2}200/)
  assert.match(out, /DELETE \/customers\/A\/tickets\/1 {2}-> {2}403 refused: route_not_allowed/)
  assert.doesNotMatch(out, /secret_1/)
  const cfg = JSON.parse(readFileSync(process.env.ODILE_CONFIG, 'utf8'))
  assert.equal(cfg.gate.admin_key, 'ga_secret_1')
  assert.ok(Object.values(cfg.saved).includes('app_secret_1'))
  assert.equal(statSync(process.env.ODILE_CONFIG).mode & 0o777, 0o600)
  const add = seen.find(s => s.params?.name === 'gate_create_app').params.arguments
  assert.deepEqual(add, { name: 'demo agent', routes: ['GET /customers/:cid/tickets/:id'], project_id: 'p1', admin_key: 'ga_secret_1' })
})

test('a secret header is read from a file, not the command line', async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'odile-key-')), 'api-key')
  writeFileSync(f, 'Bearer sk_upstream\n')
  const lines = []
  assert.equal(await main(['gate', 'create', '--name', 'Shop', '--upstream', 'https://api.example.com', '--header-value-file', f], l => lines.push(l)), 0)
  assert.equal(seen.at(-1).params.arguments.header_value, 'Bearer sk_upstream')
  assert.doesNotMatch(lines.join('\n'), /ga_secret_1/)
})

test('lookup reads an SSE reply from the Direct server', async () => {
  const lines = []
  assert.equal(await main(['lookup', '+15619166642'], l => lines.push(l)), 0)
  assert.deepEqual(JSON.parse(lines[0]), { found: true, number: '+15619166642' })
  assert.equal(seen.at(-1).path, '/mcp')
})

test('an unknown tool fails with exit 1', async () => {
  assert.equal(await main(['call', 'gate_nope'], () => {}), 1)
})

test('sandbox keeps the project you selected; --sandbox reaches the sandbox', async () => {
  freshConfig()
  writeFileSync(process.env.ODILE_CONFIG, JSON.stringify({ gate: { project_id: 'mine', admin_key: 'ga_mine' } }))
  const lines = []
  assert.equal(await main(['sandbox'], l => lines.push(l)), 0)
  assert.match(lines.join('\n'), /your selected project mine stays selected/)
  assert.match(lines.join('\n'), /odile gate audit --sandbox/)
  const cfg = JSON.parse(readFileSync(process.env.ODILE_CONFIG, 'utf8'))
  assert.deepEqual([cfg.gate.project_id, cfg.sandbox.project_id], ['mine', 'p1'])
  assert.equal(await main(['gate', 'audit', '--sandbox'], () => {}), 0)
  assert.deepEqual(seen.at(-1).params.arguments, { project_id: 'p1', admin_key: 'ga_secret_1' })
  assert.equal(await main(['gate', 'audit'], () => {}), 0)
  assert.deepEqual(seen.at(-1).params.arguments, { project_id: 'mine', admin_key: 'ga_mine' })
})

test('sandbox fails unless the delete is refused as route_not_allowed', async () => {
  freshConfig()
  refusal = 'rate_limited'
  try { assert.equal(await main(['sandbox'], () => {}), 1) } finally { refusal = 'route_not_allowed' }
})

test('the documented `odile gate add_app` works when the server lists only gate_create_app (the live tool list)', async () => {
  const lines = []
  assert.equal(await main(['gate', 'add_app', '--name', 'second', '--routes', 'GET /orders/:id'], l => lines.push(l)), 0)
  const call = seen.filter(s => s.method === 'tools/call' && /^gate_(add|create)_app$/.test(s.params.name)).at(-1)
  assert.equal(call.params.name, 'gate_create_app')
  assert.equal(call.params.arguments.name, 'second')
})

test('sandbox still works against a server that lists the older gate_add_app name', async () => {
  const create = tools.find(t => t.name === 'gate_create_app')
  create.name = 'gate_add_app'
  try {
    freshConfig()
    const lines = []
    assert.equal(await main(['sandbox'], l => lines.push(l)), 0)
    assert.equal(seen.filter(s => s.method === 'tools/call' && s.params.name === 'gate_add_app').length >= 1, true)
    assert.match(lines.join('\n'), /DELETE \/customers\/A\/tickets\/1 {2}-> {2}403/)
  } finally { create.name = 'gate_create_app' }
})

// Safe resumability: the sandbox creates a project, then its app. When the app step fails, the project and its admin key are
// already saved. The next run resumes that one project instead of creating another (creation is limited to 3 a minute per IP).
const calls = (name, from) => seen.slice(from).filter(s => s.method === 'tools/call' && (name instanceof RegExp ? name.test(s.params.name) : s.params.name === name))
const readCfg = () => JSON.parse(readFileSync(process.env.ODILE_CONFIG, 'utf8'))

test('resume: a failed app step is finished on the next run, in the same project, with no second project', async () => {
  freshConfig(); failApp = 1
  const from = seen.length, first = [], second = []
  try {
    assert.equal(await main(['sandbox'], l => first.push(l)), 1)
    assert.equal(readCfg().sandbox.project_id, 'p1')
    assert.equal(readCfg().sandbox.pending, 1)
    assert.equal(await main(['sandbox'], l => second.push(l)), 0)
  } finally { failApp = 0 }
  assert.equal(calls('gate_create_project', from).length, 1, 'the second run created no new project')
  const apps = calls(/^gate_(add|create)_app$/, from)
  assert.equal(apps.length, 2)
  assert.deepEqual(apps[1].params.arguments, { name: 'demo agent', routes: ['GET /customers/:cid/tickets/:id'], project_id: 'p1', admin_key: 'ga_secret_1' }, 'only the project\'s own saved key, nothing wider')
  assert.match(second.join('\n'), /Resuming the sandbox project p1/)
  assert.match(second.join('\n'), /DELETE \/customers\/A\/tickets\/1 {2}-> {2}403 refused: route_not_allowed/)
  assert.doesNotMatch(second.join('\n') + first.join('\n'), /secret_1/)
  const cfg = readCfg()
  assert.equal(cfg.sandbox.pending, undefined, 'the marker is cleared once the app exists')
  assert.equal(cfg.gate.project_id, 'p1')
  assert.equal(statSync(process.env.ODILE_CONFIG).mode & 0o777, 0o600)
})

test('resume: a sandbox slot without the marker (older CLI, or any other project) is never reused', async () => {
  freshConfig()
  writeFileSync(process.env.ODILE_CONFIG, JSON.stringify({ sandbox: { project_id: 'older', admin_key: 'ga_older', gateway: `${base}/g/p1` } }))
  const from = seen.length
  assert.equal(await main(['sandbox'], () => {}), 0)
  assert.equal(calls('gate_create_project', from).length, 1)
  assert.ok(!calls(/^gate_(add|create)_app$/, from).some(c => c.params.arguments.project_id === 'older'))
})

test('resume: it is tried once; after a second failure the next run starts a fresh project', async () => {
  freshConfig(); failApp = 2
  const from = seen.length
  try {
    assert.equal(await main(['sandbox'], () => {}), 1)
    assert.equal(await main(['sandbox'], () => {}), 1)
    assert.equal(readCfg().sandbox.pending, 2)
    failApp = 0
    assert.equal(await main(['sandbox'], () => {}), 0)
  } finally { failApp = 0 }
  assert.equal(calls('gate_create_project', from).length, 2, 'one project, one resume, then a fresh project')
})

test('resume: a finished sandbox is not reused; each plain run still makes its own project', async () => {
  freshConfig()
  const from = seen.length
  assert.equal(await main(['sandbox'], () => {}), 0)
  assert.equal(await main(['sandbox'], () => {}), 0)
  assert.equal(calls('gate_create_project', from).length, 2)
})

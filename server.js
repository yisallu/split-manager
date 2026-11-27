const http = require('http');
const fs = require('fs/promises');
const fssync = require('fs');
const path = require('path');
const dns = require('dns').promises;
const net = require('net');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { URL } = require('url');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3060);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const CONFIG_PATH = process.env.SING_BOX_CONFIG || '/etc/s-box/sb.json';
const SING_BOX_BIN = process.env.SING_BOX_BIN || '/etc/s-box/sing-box';
const SERVICE_NAME = process.env.SING_BOX_SERVICE || 'sing-box';
const CLASH_API_URL = (process.env.CLASH_API_URL || 'http://127.0.0.1:19090').replace(/\/+$/, '');
const CLASH_API_SECRET = process.env.CLASH_API_SECRET || '';
const SPEED_TEST_LATENCY_URL = process.env.SPEED_TEST_LATENCY_URL || 'https://www.gstatic.com/generate_204';
const SPEED_TEST_DOWNLOAD_URL = process.env.SPEED_TEST_DOWNLOAD_URL || 'https://speed.cloudflare.com/__down?bytes=1048576';
const SPEED_TEST_TIMEOUT_MS = Number(process.env.SPEED_TEST_TIMEOUT_MS || 20000);
const SPEED_TEST_CACHE_MS = Number(process.env.SPEED_TEST_CACHE_MS || 120000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PROJECT_DOC_PATH = process.env.PROJECT_DOC_PATH || path.join(__dirname, 'PROJECT.md');
const LLM_CONTEXT_PATH = process.env.LLM_CONTEXT_PATH || path.join(__dirname, 'LLM_CONTEXT.md');
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || 'https://fenliu.sysmeng.com').replace(/\/+$/, '');
const API_BASE_URL = (process.env.API_BASE_URL || 'https://fenliu-api.sysmeng.com').replace(/\/+$/, '');
const API_HOSTS = new Set(['fenliu-api.sysmeng.com']);
const AIMILIVPN_ROOT = process.env.AIMILIVPN_ROOT || '/opt/aimilivpn';
const AIMILIVPN_STATE_PATH = process.env.AIMILIVPN_STATE_PATH || path.join(AIMILIVPN_ROOT, 'vpngate_data', 'state.json');
const AIMILIVPN_NODES_PATH = process.env.AIMILIVPN_NODES_PATH || path.join(AIMILIVPN_ROOT, 'vpngate_data', 'nodes.json');
const AIMILIVPN_SERVICE = process.env.AIMILIVPN_SERVICE || 'aimilivpn';
const RESOLVE_TTL_MS = 60 * 60 * 1000;
const RESOLVE_NEGATIVE_TTL_MS = 10 * 60 * 1000;
const resolveCache = new Map();
const forwardCache = new Map();
const speedCache = new Map();

const TEXT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function run(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: options.timeout || 120000, maxBuffer: 1024 * 1024 * 8 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error && typeof error.code === 'number' ? error.code : 0,
        signal: error ? error.signal : null,
        stdout: stdout || '',
        stderr: stderr || '',
        error: error ? error.message : '',
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function json(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function text(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function markdown(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function isAuthorized(req, url) {
  if (!ADMIN_TOKEN) return false;
  const auth = req.headers.authorization || '';
  if (auth === `Bearer ${ADMIN_TOKEN}`) return true;
  if (url.searchParams.get('token') === ADMIN_TOKEN) return true;
  const cookie = req.headers.cookie || '';
  return cookie.split(';').some((part) => part.trim() === `split_manager_token=${ADMIN_TOKEN}`);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 256) throw new Error('request body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function loadConfig(configPath = CONFIG_PATH) {
  const raw = await fs.readFile(configPath, 'utf8');
  return JSON.parse(raw);
}

async function readJsonWithMeta(filePath) {
  try {
    const [raw, stat] = await Promise.all([
      fs.readFile(filePath, 'utf8'),
      fs.stat(filePath),
    ]);
    return {
      ok: true,
      data: JSON.parse(raw),
      path: filePath,
      bytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  } catch (error) {
    return {
      ok: false,
      data: null,
      path: filePath,
      error: error.message || String(error),
    };
  }
}

async function projectDocument() {
  const [content, stat] = await Promise.all([
    fs.readFile(PROJECT_DOC_PATH, 'utf8'),
    fs.stat(PROJECT_DOC_PATH),
  ]);
  return {
    name: 'split-manager',
    title: 'KR VPS 分流管理器',
    path: PROJECT_DOC_PATH,
    updatedAt: stat.mtime.toISOString(),
    bytes: stat.size,
    markdown: content,
  };
}

async function llmContextDocument() {
  const [content, stat] = await Promise.all([
    fs.readFile(LLM_CONTEXT_PATH, 'utf8'),
    fs.stat(LLM_CONTEXT_PATH),
  ]);
  return {
    name: 'split-manager',
    title: 'KR VPS 分流管理器 LLM 上下文',
    purpose: '给另一个 LLM 的只读项目说明入口，说明这个分流管理器是什么、怎么用、有哪些边界。',
    publicUrl: `${PUBLIC_BASE_URL}/`,
    markdownUrl: `${API_BASE_URL}/`,
    jsonUrl: `${API_BASE_URL}/json`,
    vpngateUrl: `${API_BASE_URL}/vpngate`,
    path: LLM_CONTEXT_PATH,
    updatedAt: stat.mtime.toISOString(),
    bytes: stat.size,
    markdown: content,
  };
}

function routeRules(config) {
  if (!config.route) config.route = {};
  if (!Array.isArray(config.route.rules)) config.route.rules = [];
  return config.route.rules;
}

function outboundTags(config) {
  return (config.outbounds || [])
    .filter((item) => item && typeof item.tag === 'string' && item.tag)
    .map((item) => ({ tag: item.tag, type: item.type || '' }));
}

function summarizeRule(rule, index) {
  const match = {};
  for (const key of ['inbound', 'domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'geosite', 'geoip', 'network', 'port', 'protocol']) {
    if (rule[key] !== undefined) match[key] = rule[key];
  }
  return {
    index,
    outbound: rule.outbound || '',
    action: rule.action || '',
    match,
    raw: rule,
    editable: Boolean(rule.outbound),
  };
}

function normalizeValues(input) {
  const values = Array.isArray(input) ? input : String(input || '').split(/[,\n\r\t ]+/);
  return [...new Set(values.map((value) => String(value).trim().toLowerCase()).filter(Boolean))];
}

function normalizeHost(value) {
  let host = String(value || '').trim().toLowerCase();
  host = host.replace(/^https?:\/\//, '');
  host = host.replace(/\/.*$/, '');
  host = host.replace(/^\.+/, '');
  host = host.replace(/:\d+$/, '');
  return host;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function safeFileName(value) {
  return String(value || 'item').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 80) || 'item';
}

function parseDurationMs(value) {
  const text = String(value || '').trim();
  if (!text) return 0;
  const minuteMatch = text.match(/^(\d+(?:\.\d+)?)m(?:(\d+(?:\.\d+)?)s)?$/);
  if (minuteMatch) return Math.round((Number(minuteMatch[1]) * 60 + Number(minuteMatch[2] || 0)) * 1000);
  const secondMatch = text.match(/^(\d+(?:\.\d+)?)s$/);
  if (secondMatch) return Math.round(Number(secondMatch[1]) * 1000);
  const msMatch = text.match(/^(\d+(?:\.\d+)?)ms$/);
  if (msMatch) return Math.round(Number(msMatch[1]));
  return 0;
}

function isIp(value) {
  return net.isIP(String(value || '')) !== 0;
}

function cleanDnsName(value) {
  return String(value || '').replace(/\.$/, '').toLowerCase();
}

function parseIpHints() {
  const hints = new Map();
  const raw = process.env.IP_HINTS || '';
  for (const item of raw.split(',')) {
    const [ip, ...nameParts] = item.split('=');
    const name = nameParts.join('=').trim();
    if (isIp(ip && ip.trim()) && name) hints.set(ip.trim(), cleanDnsName(name));
  }
  return hints;
}

const staticIpHints = parseIpHints();

function cacheRead(cache, key) {
  const item = cache.get(key);
  if (!item || item.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return item.value;
}

function cacheWrite(cache, key, value, ttl = RESOLVE_TTL_MS) {
  cache.set(key, { value, expiresAt: Date.now() + ttl });
  return value;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

async function reverseIp(ip) {
  const cached = cacheRead(resolveCache, ip);
  if (cached !== null) return cached;
  try {
    const names = (await withTimeout(dns.reverse(ip), 1200)).map(cleanDnsName).filter(Boolean);
    return cacheWrite(resolveCache, ip, names);
  } catch {
    return cacheWrite(resolveCache, ip, [], RESOLVE_NEGATIVE_TTL_MS);
  }
}

function uniqueDomainsFromRules(config) {
  const domains = [];
  const seen = new Set();
  const add = (domain, outbound, source) => {
    const value = cleanDnsName(domain).replace(/^\*\./, '').replace(/^\./, '');
    if (!value || value.includes('*') || !value.includes('.') || isIp(value)) return;
    const key = `${value}|${outbound}|${source}`;
    if (seen.has(key)) return;
    seen.add(key);
    domains.push({ domain: value, outbound: outbound || '', source });
  };

  for (const rule of routeRules(config)) {
    if (!rule || !rule.outbound) continue;
    for (const value of Array.isArray(rule.domain) ? rule.domain : rule.domain ? [rule.domain] : []) {
      add(value, rule.outbound, 'domain');
    }
    for (const value of Array.isArray(rule.domain_suffix) ? rule.domain_suffix : rule.domain_suffix ? [rule.domain_suffix] : []) {
      add(value, rule.outbound, 'domain_suffix');
      add(`www.${value}`, rule.outbound, 'domain_suffix');
    }
  }
  return domains.slice(0, 160);
}

async function resolveForward(domain) {
  const cached = cacheRead(forwardCache, domain);
  if (cached !== null) return cached;
  try {
    const records = await withTimeout(dns.lookup(domain, { all: true, verbatim: false }), 1400);
    const addresses = [...new Set(records.map((record) => record.address).filter(isIp))];
    return cacheWrite(forwardCache, domain, addresses);
  } catch {
    return cacheWrite(forwardCache, domain, [], RESOLVE_NEGATIVE_TTL_MS);
  }
}

async function knownIpMap(config) {
  const domains = uniqueDomainsFromRules(config);
  const map = new Map();
  for (let i = 0; i < domains.length; i += 16) {
    const chunk = domains.slice(i, i + 16);
    const resolved = await Promise.all(chunk.map(async (item) => ({ item, addresses: await resolveForward(item.domain) })));
    for (const { item, addresses } of resolved) {
      for (const address of Array.isArray(addresses) ? addresses : []) {
        const list = map.get(address) || [];
        if (!list.some((candidate) => candidate.domain === item.domain)) list.push(item);
        map.set(address, list.slice(0, 6));
      }
    }
  }
  return map;
}

function primaryDomainFromCandidates(candidates) {
  if (!candidates.length) return '';
  const ruleCandidate = candidates.find((item) => item.source === 'domain' || item.source === 'domain_suffix');
  return (ruleCandidate || candidates[0]).domain;
}

async function enrichLogEntries(entries, config) {
  const known = await knownIpMap(config);
  const ips = [...new Set(entries.map((entry) => entry.host).filter(isIp))].slice(0, 120);
  const reverses = new Map();
  for (let i = 0; i < ips.length; i += 24) {
    const chunk = ips.slice(i, i + 24);
    const rows = await Promise.all(chunk.map(async (ip) => [ip, await reverseIp(ip)]));
    for (const [ip, names] of rows) reverses.set(ip, names);
  }

  return entries.map((entry) => {
    const rawHost = entry.host || '';
    const entryIsIp = isIp(rawHost);
    const candidates = [];
    if (entryIsIp && staticIpHints.has(rawHost)) {
      candidates.push({ domain: staticIpHints.get(rawHost), source: 'hint', outbound: entry.outbound || '' });
    }
    if (entryIsIp && known.has(rawHost)) {
      candidates.push(...known.get(rawHost));
    }
    if (entryIsIp) {
      for (const name of reverses.get(rawHost) || []) {
        candidates.push({ domain: name, source: 'ptr', outbound: entry.outbound || '' });
      }
    }

    const deduped = [];
    for (const candidate of candidates) {
      if (!candidate.domain || deduped.some((item) => item.domain === candidate.domain)) continue;
      deduped.push(candidate);
    }

    const displayHost = entryIsIp ? primaryDomainFromCandidates(deduped) : rawHost;
    return {
      ...entry,
      rawHost,
      isIp: entryIsIp,
      displayHost: displayHost || (entryIsIp ? '未知网站' : rawHost),
      routeHost: displayHost || rawHost,
      hostKind: entryIsIp ? (displayHost ? deduped[0].source : 'ip') : 'domain',
      domainCandidates: deduped,
    };
  });
}

function findInsertIndex(rules) {
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i] || {};
    if (rule.outbound && !rule.action) {
      return i;
    }
  }
  return rules.length;
}

function removeValuesFromOtherRules(rules, matchType, values, keepIndex) {
  const valueSet = new Set(values);
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    if (i === keepIndex) continue;
    const rule = rules[i];
    if (!rule || !rule.outbound || rule[matchType] === undefined) continue;
    const current = Array.isArray(rule[matchType]) ? rule[matchType] : [rule[matchType]];
    const next = current.filter((value) => !valueSet.has(String(value).toLowerCase()));
    if (next.length === current.length) continue;
    if (next.length) {
      rule[matchType] = next;
    } else {
      delete rule[matchType];
    }

    const hasAnyMatch = ['inbound', 'domain', 'domain_suffix', 'domain_keyword', 'ip_cidr', 'geosite', 'geoip', 'network', 'port', 'protocol']
      .some((key) => rule[key] !== undefined);
    if (!hasAnyMatch) {
      rules.splice(i, 1);
      if (i < keepIndex) keepIndex -= 1;
    }
  }
  return keepIndex;
}

function mergeIntoExisting(rules, matchType, values, outbound, targetIndex) {
  if (Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex < rules.length && rules[targetIndex].outbound) {
    const rule = rules[targetIndex];
    if (!Array.isArray(rule[matchType])) rule[matchType] = rule[matchType] ? [rule[matchType]] : [];
    rule[matchType] = [...new Set([...rule[matchType], ...values])];
    rule.outbound = outbound;
    const finalIndex = removeValuesFromOtherRules(rules, matchType, values, targetIndex);
    return { mode: 'updated', index: finalIndex };
  }

  const insertIndex = findInsertIndex(rules);
  const newRule = { [matchType]: values, outbound };
  rules.splice(insertIndex, 0, newRule);
  const finalIndex = removeValuesFromOtherRules(rules, matchType, values, insertIndex);
  return { mode: 'created', index: finalIndex };
}

function validateRuleInput(body, config) {
  const outbounds = new Set(outboundTags(config).map((item) => item.tag));
  const matchType = String(body.matchType || 'domain_suffix');
  if (!['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr'].includes(matchType)) {
    throw new Error('不支持的匹配类型');
  }
  const outbound = String(body.outbound || '');
  if (!outbounds.has(outbound)) throw new Error(`不存在的 outbound: ${outbound}`);
  let values = normalizeValues(body.values || body.value || body.domain);
  if (matchType !== 'ip_cidr') {
    values = values.map(normalizeHost).filter(Boolean);
    if (matchType === 'domain_suffix') {
      values = values.map((value) => value.replace(/^\*\./, '').replace(/^\./, ''));
    }
  }
  if (!values.length) throw new Error('域名不能为空');
  if (matchType === 'domain_suffix' || matchType === 'domain') {
    const bad = values.find((value) => isIp(value));
    if (bad) throw new Error(`${bad} 看起来是 IP，请用 ip_cidr 或换成域名规则`);
  }
  return { matchType, values, outbound };
}

function stamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function lastBackups() {
  const dir = path.dirname(CONFIG_PATH);
  const base = path.basename(CONFIG_PATH);
  const files = await fs.readdir(dir).catch(() => []);
  const backups = [];
  for (const file of files) {
    if (!file.startsWith(`${base}.bak-split-manager-`)) continue;
    const fullPath = path.join(dir, file);
    const stat = await fs.stat(fullPath).catch(() => null);
    backups.push({ file: fullPath, mtime: stat ? stat.mtime.toISOString() : '' });
  }
  backups.sort((a, b) => b.file.localeCompare(a.file));
  return backups.slice(0, 5);
}

async function validateAndApply(config, reason) {
  const backupPath = `${CONFIG_PATH}.bak-split-manager-${stamp()}`;
  const tmpPath = `${CONFIG_PATH}.tmp-split-manager-${process.pid}-${Date.now()}`;
  const content = `${JSON.stringify(config, null, 2)}\n`;
  await fs.copyFile(CONFIG_PATH, backupPath);
  await fs.writeFile(tmpPath, content, { mode: 0o600 });

  const check = await run(SING_BOX_BIN, ['check', '-c', tmpPath], { timeout: 120000 });
  if (!check.ok) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    return {
      ok: false,
      backupPath,
      reason,
      check,
      message: 'sing-box check 失败，原配置没有被替换',
    };
  }

  await fs.rename(tmpPath, CONFIG_PATH);
  scheduleServiceRestart(backupPath, reason);
  return { ok: true, backupPath, reason, check, restart: { scheduled: true, delayMs: 1800 } };
}

function scheduleServiceRestart(backupPath, reason) {
  setTimeout(async () => {
    const restart = await run('systemctl', ['restart', SERVICE_NAME], { timeout: 120000 });
    if (restart.ok) return;
    console.error(`restart ${SERVICE_NAME} failed after ${reason}: ${restart.stderr || restart.error || restart.stdout}`);
    await fs.copyFile(backupPath, CONFIG_PATH).catch((error) => {
      console.error(`restore config failed: ${error.message || error}`);
    });
    const rollback = await run('systemctl', ['restart', SERVICE_NAME], { timeout: 120000 });
    if (!rollback.ok) console.error(`rollback restart failed: ${rollback.stderr || rollback.error || rollback.stdout}`);
  }, 1800);
}

function parseJournal(text) {
  const byId = new Map();
  const rawLines = text.split(/\r?\n/).filter(Boolean);
  for (const line of rawLines) {
    const idMatch = line.match(/\s(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s+\[(\d+)(?:\s+([^\]]+))?\]/);
    if (!idMatch) continue;
    const id = idMatch[1];
    const elapsedMs = parseDurationMs(idMatch[2]);
    const time = (line.match(/^(\S+)/) || [])[1] || '';
    const item = byId.get(id) || { id, time, raw: [] };
    item.time = item.time || time;
    item.raw.push(line);
    if (elapsedMs) item.elapsedMs = Math.max(item.elapsedMs || 0, elapsedMs);

    const inbound = line.match(/inbound\/([^\[]+)\[([^\]]+)\]/);
    if (inbound) {
      item.inboundType = inbound[1];
      item.inbound = inbound[2];
    }
    const target = line.match(/inbound (?:packet )?connection to ([^:\s]+|\[[^\]]+\]):(\d+)/);
    if (target) {
      item.host = target[1].replace(/^\[|\]$/g, '');
      item.port = target[2];
    }
    const outbound = line.match(/outbound\/([^\[]+)\[([^\]]+)\]/) || line.match(/using outbound\/([^\[]+)\[([^\]]+)\]/);
    if (outbound) {
      item.outboundType = outbound[1];
      item.outbound = outbound[2];
      if (elapsedMs) item.latencyMs = elapsedMs;
    }
    if (line.includes(' ERROR ')) {
      item.status = 'error';
      item.error = line.replace(/^.* ERROR \[[^\]]+\]\s*/, '');
    } else if (!item.status) {
      item.status = 'ok';
    }
    byId.set(id, item);
  }

  return [...byId.values()]
    .filter((item) => item.host || item.outbound || item.error)
    .sort((a, b) => String(b.time).localeCompare(String(a.time)))
    .slice(0, 250);
}

function connectionMetricKeys(entry = {}) {
  const hostValues = [...new Set([entry.rawHost, entry.host, entry.displayHost, entry.routeHost].map(shortSafe).filter(Boolean))];
  const keys = [];
  for (const host of hostValues) {
    keys.push(`${host}|${entry.port || ''}|${entry.outbound || ''}`);
    keys.push(`${host}|${entry.port || ''}|`);
  }
  return keys;
}

function shortSafe(value) {
  return String(value || '').replace(/^\[|\]$/g, '').toLowerCase();
}

async function connectionLog(limit = 500) {
  const result = await run('journalctl', ['-u', SERVICE_NAME, '-n', String(limit), '--no-pager', '-o', 'short-iso'], { timeout: 120000 });
  return {
    ok: result.ok,
    source: 'journal',
    error: result.stderr || result.error,
    entries: parseJournal(result.stdout || ''),
  };
}

function clashTargetFromMetadata(metadata = {}) {
  const host = cleanDnsName(metadata.host || metadata.domain || metadata.destinationHost || '');
  const destinationIP = String(metadata.destinationIP || metadata.dstIP || metadata.remoteDestination || '').trim();
  const destination = cleanDnsName(metadata.destination || metadata.remoteAddress || '');
  const port = metadata.destinationPort || metadata.dstPort || metadata.port || '';
  const target = host || destination || destinationIP;
  return {
    host: target,
    rawHost: destinationIP || destination || target,
    port: port ? String(port) : '',
    displayHost: target && !isIp(target) ? target : '',
    routeHost: target || destinationIP,
    isIp: isIp(target || destinationIP),
  };
}

function clashOutbound(connection = {}) {
  if (typeof connection.outbound === 'string') return connection.outbound;
  if (Array.isArray(connection.chains) && connection.chains.length) return connection.chains[0];
  if (typeof connection.chain === 'string') return connection.chain;
  return '';
}

async function clashConnections() {
  const headers = {};
  if (CLASH_API_SECRET) headers.authorization = `Bearer ${CLASH_API_SECRET}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const response = await fetch(`${CLASH_API_URL}/connections`, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const connections = Array.isArray(data.connections) ? data.connections : Array.isArray(data) ? data : [];
    return {
      ok: true,
      source: 'clash_api',
      entries: connections.map((connection) => {
        const metadata = connection.metadata || {};
        const target = clashTargetFromMetadata(metadata);
        const outbound = clashOutbound(connection);
        const displayHost = target.displayHost || (target.isIp ? '' : target.host);
        return {
          id: connection.id || `${target.rawHost}:${target.port}:${outbound}`,
          time: connection.start || new Date().toISOString(),
          inbound: connection.inbound || metadata.inbound || metadata.sourceIP || '',
          inboundType: metadata.network || '',
          host: target.host || target.rawHost,
          rawHost: target.rawHost || target.host,
          port: target.port,
          isIp: target.isIp,
          displayHost: displayHost || (target.isIp ? '未知网站' : target.host),
          routeHost: displayHost || target.routeHost,
          hostKind: displayHost ? 'domain' : target.isIp ? 'ip' : 'domain',
          domainCandidates: displayHost ? [{ domain: displayHost, source: 'clash_api', outbound }] : [],
          outbound,
          status: 'ok',
          source: 'clash_api',
          upload: connection.upload || 0,
          download: connection.download || 0,
          latencyMs: Number(connection.latency || connection.delay || connection.rtt || 0) || 0,
          raw: [JSON.stringify({ id: connection.id, metadata, chains: connection.chains, rule: connection.rule, rulePayload: connection.rulePayload })],
        };
      }).filter((entry) => entry.host || entry.rawHost),
      totals: {
        upload: data.uploadTotal || 0,
        download: data.downloadTotal || 0,
      },
    };
  } catch (error) {
    return { ok: false, source: 'clash_api', error: error.message || String(error), entries: [] };
  }
}

function combineConnections(clashLog, journalLog) {
  const entries = [];
  const seen = new Set();
  const journalMetrics = new Map();
  for (const entry of journalLog.entries || []) {
    if (!entry.latencyMs && !entry.elapsedMs) continue;
    for (const key of connectionMetricKeys(entry)) {
      if (!journalMetrics.has(key)) journalMetrics.set(key, entry);
    }
  }

  const add = (entry) => {
    if (entry.source === 'clash_api') {
      for (const key of connectionMetricKeys(entry)) {
        const metric = journalMetrics.get(key);
        if (!metric) continue;
        if (!entry.latencyMs && metric.latencyMs) entry.latencyMs = metric.latencyMs;
        if (!entry.elapsedMs && metric.elapsedMs) entry.elapsedMs = metric.elapsedMs;
        break;
      }
    }
    const key = `${entry.source || ''}|${entry.rawHost || entry.host || ''}|${entry.port || ''}|${entry.outbound || ''}|${entry.id || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };
  for (const entry of clashLog.entries || []) add(entry);
  for (const entry of journalLog.entries || []) add(entry);
  return {
    ok: clashLog.ok || journalLog.ok,
    source: clashLog.ok && clashLog.entries.length ? 'clash_api+journal' : 'journal',
    entries: entries.slice(0, 250),
    clash: {
      ok: clashLog.ok,
      count: (clashLog.entries || []).length,
      error: clashLog.error || '',
      uploadTotal: clashLog.totals?.upload || 0,
      downloadTotal: clashLog.totals?.download || 0,
    },
    journal: {
      ok: journalLog.ok,
      count: (journalLog.entries || []).length,
      error: journalLog.error || '',
    },
  };
}

async function serviceStatus() {
  const [active, check] = await Promise.all([
    run('systemctl', ['is-active', SERVICE_NAME], { timeout: 30000 }),
    run(SING_BOX_BIN, ['check', '-c', CONFIG_PATH], { timeout: 120000 }),
  ]);
  return {
    active: active.stdout.trim() || (active.ok ? 'active' : 'unknown'),
    configOk: check.ok,
    checkOutput: `${check.stdout}${check.stderr}`.trim(),
  };
}

function parseDf(stdout) {
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return null;
  const parts = lines[lines.length - 1].trim().split(/\s+/);
  if (parts.length < 6) return null;
  const size = Number(parts[1]) * 1024;
  const used = Number(parts[2]) * 1024;
  const available = Number(parts[3]) * 1024;
  const usedPercent = Number(String(parts[4]).replace('%', ''));
  return { size, used, available, usedPercent, mount: parts.slice(5).join(' ') };
}

async function vpsStatus() {
  const [services, disk] = await Promise.all([
    run('systemctl', ['is-active', 'sing-box', 'split-manager', 'nginx', 'cloudflared-oracle'], { timeout: 30000 }),
    run('df', ['-Pk', '/'], { timeout: 30000 }),
  ]);
  const names = ['sing-box', 'split-manager', 'nginx', 'cloudflared-oracle'];
  const states = services.stdout.trim().split(/\r?\n/);
  const serviceMap = {};
  names.forEach((name, index) => {
    serviceMap[name] = states[index] || 'unknown';
  });

  const cpus = os.cpus().length || 1;
  const load = os.loadavg();
  const memoryTotal = os.totalmem();
  const memoryFree = os.freemem();
  const memoryUsed = memoryTotal - memoryFree;
  const memoryPercent = memoryTotal ? Math.round((memoryUsed / memoryTotal) * 100) : 0;
  const diskInfo = parseDf(disk.stdout);
  const loadPercent = Math.round((load[0] / cpus) * 100);
  const servicesOk = Object.values(serviceMap).every((value) => value === 'active');
  const diskWarn = diskInfo ? diskInfo.usedPercent >= 85 : false;
  const memWarn = memoryPercent >= 85;
  const loadWarn = loadPercent >= 90;
  const level = !servicesOk || memoryPercent >= 95 || (diskInfo && diskInfo.usedPercent >= 95) ? 'bad' : (diskWarn || memWarn || loadWarn ? 'warn' : 'ok');

  return {
    level,
    now: new Date().toISOString(),
    hostname: os.hostname(),
    uptime: Math.floor(os.uptime()),
    cpu: { cores: cpus, load1: load[0], load5: load[1], load15: load[2], loadPercent },
    memory: { total: memoryTotal, used: memoryUsed, free: memoryFree, usedPercent: memoryPercent },
    disk: diskInfo,
    services: serviceMap,
  };
}

async function freeLocalPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && address.port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port, child, timeoutMs = 3500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) throw new Error('sing-box test process exited early');
    const ok = await new Promise((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.setTimeout(450);
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('timeout', () => {
        socket.destroy();
        resolve(false);
      });
      socket.on('error', () => resolve(false));
    });
    if (ok) return;
    await sleep(120);
  }
  throw new Error('test proxy did not open in time');
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  child.kill('SIGTERM');
  const stopped = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 1600);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!stopped && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
}

function parseCurlMetrics(stdout) {
  const parts = String(stdout || '').trim().split('\t');
  return {
    httpCode: parts[0] || '',
    timeAppconnect: Number(parts[1] || 0),
    timeStarttransfer: Number(parts[2] || 0),
    timeTotal: Number(parts[3] || 0),
    speedDownload: Number(parts[4] || 0),
    sizeDownload: Number(parts[5] || 0),
    remoteIp: parts[6] || '',
  };
}

async function curlThroughTestProxy(port, url, timeoutMs = SPEED_TEST_TIMEOUT_MS) {
  const seconds = Math.max(4, Math.ceil(timeoutMs / 1000));
  const result = await run('curl', [
    '--socks5-hostname', `127.0.0.1:${port}`,
    '-L',
    '-o', '/dev/null',
    '-sS',
    '-w', '%{http_code}\t%{time_appconnect}\t%{time_starttransfer}\t%{time_total}\t%{speed_download}\t%{size_download}\t%{remote_ip}',
    '--connect-timeout', '6',
    '--max-time', String(seconds),
    url,
  ], { timeout: timeoutMs + 4000 });
  const metrics = parseCurlMetrics(result.stdout);
  return {
    ...metrics,
    ok: result.ok && Boolean(metrics.httpCode),
    error: result.ok ? '' : `${result.stderr || result.error || 'curl failed'}`.trim(),
  };
}

async function measureOutbound(outbound, force = false) {
  const tag = outbound.tag;
  const cacheKey = `${tag}|${JSON.stringify(outbound)}`;
  const cached = speedCache.get(cacheKey);
  if (!force && cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cached: true };
  }

  const startedAt = Date.now();
  const port = await freeLocalPort();
  const tmpPath = `/tmp/split-manager-speed-${process.pid}-${Date.now()}-${safeFileName(tag)}.json`;
  const testConfig = {
    log: { level: 'error' },
    inbounds: [{ type: 'mixed', tag: 'speed-test-in', listen: '127.0.0.1', listen_port: port }],
    outbounds: [clone(outbound)],
    route: { final: tag },
  };
  let child = null;
  let processLog = '';

  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(testConfig, null, 2)}\n`, { mode: 0o600 });
    const check = await run(SING_BOX_BIN, ['check', '-c', tmpPath], { timeout: 30000 });
    if (!check.ok) throw new Error(`${check.stdout}${check.stderr}${check.error}`.trim() || 'sing-box check failed');

    child = spawn(SING_BOX_BIN, ['run', '-c', tmpPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    const collect = (chunk) => {
      processLog = `${processLog}${chunk.toString('utf8')}`.slice(-1600);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    await waitForPort(port, child);

    const latency = await curlThroughTestProxy(port, SPEED_TEST_LATENCY_URL, Math.min(SPEED_TEST_TIMEOUT_MS, 12000));
    const download = await curlThroughTestProxy(port, SPEED_TEST_DOWNLOAD_URL, SPEED_TEST_TIMEOUT_MS);
    const latencySeconds = latency.timeAppconnect || latency.timeStarttransfer || latency.timeTotal || 0;
    const result = {
      tag,
      type: outbound.type || '',
      ok: latency.ok && download.ok,
      latencyMs: latencySeconds ? Math.round(latencySeconds * 1000) : 0,
      downloadBps: Math.round(download.speedDownload || 0),
      downloadBytes: Math.round(download.sizeDownload || 0),
      totalMs: Math.round((download.timeTotal || 0) * 1000),
      latencyHttpCode: latency.httpCode,
      downloadHttpCode: download.httpCode,
      remoteIp: download.remoteIp || latency.remoteIp || '',
      testedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      cached: false,
      error: latency.error || download.error || '',
    };
    speedCache.set(cacheKey, { value: result, expiresAt: Date.now() + SPEED_TEST_CACHE_MS });
    return result;
  } catch (error) {
    const result = {
      tag,
      type: outbound.type || '',
      ok: false,
      latencyMs: 0,
      downloadBps: 0,
      downloadBytes: 0,
      totalMs: 0,
      testedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      cached: false,
      error: `${error.message || String(error)} ${processLog}`.trim().slice(0, 300),
    };
    speedCache.set(cacheKey, { value: result, expiresAt: Date.now() + Math.min(SPEED_TEST_CACHE_MS, 30000) });
    return result;
  } finally {
    await stopProcess(child);
    await fs.rm(tmpPath, { force: true }).catch(() => {});
  }
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await mapper(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

async function outboundSpeedTests(force = false) {
  const config = await loadConfig();
  const outbounds = (config.outbounds || []).filter((item) => item && item.tag && item.type);
  const results = await mapLimit(outbounds, 2, (outbound) => measureOutbound(outbound, force));
  return {
    testedAt: new Date().toISOString(),
    latencyUrl: SPEED_TEST_LATENCY_URL,
    downloadUrl: SPEED_TEST_DOWNLOAD_URL,
    cacheMs: SPEED_TEST_CACHE_MS,
    results,
  };
}

async function state() {
  const [config, journalLogs, clashLogs, status, backups] = await Promise.all([
    loadConfig(),
    connectionLog(),
    clashConnections(),
    serviceStatus(),
    lastBackups(),
  ]);
  journalLogs.entries = await enrichLogEntries(journalLogs.entries, config);
  const logs = combineConnections(clashLogs, journalLogs);
  const integrations = {
    aimiliVpngate: await aimiliVpngateIntegration(config, { limit: 8 }),
  };
  return {
    status,
    configPath: CONFIG_PATH,
    outbounds: outboundTags(config),
    rules: routeRules(config).map(summarizeRule),
    logs,
    backups,
    integrations,
  };
}

async function liveConnections() {
  const clashLog = await clashConnections();
  return {
    ok: clashLog.ok,
    source: 'clash_api',
    entries: clashLog.entries || [],
    clash: {
      ok: clashLog.ok,
      count: (clashLog.entries || []).length,
      error: clashLog.error || '',
      uploadTotal: clashLog.totals?.upload || 0,
      downloadTotal: clashLog.totals?.download || 0,
    },
    updatedAt: new Date().toISOString(),
  };
}

function sanitizedAimiliState(state) {
  const allowed = [
    'active_node_latency',
    'active_openvpn_node_id',
    'api_enabled',
    'api_url',
    'blacklisted_nodes',
    'check_interval_seconds',
    'connection_enabled',
    'fav_fail_fallback',
    'fetch_interval_seconds',
    'fixed_node_id',
    'force_country',
    'is_connecting',
    'last_check_at',
    'last_check_message',
    'last_fetch_at',
    'last_fetch_message',
    'last_fetch_status',
    'local_proxy',
    'port',
    'project_auto_update',
    'proxy_error',
    'proxy_ip',
    'proxy_latency_ms',
    'proxy_ok',
    'proxy_port',
    'routing_ip_type',
    'routing_mode',
    'target_valid_nodes',
    'valid_nodes',
  ];
  const result = {};
  for (const key of allowed) {
    if (state && state[key] !== undefined) result[key] = state[key];
  }
  return result;
}

function sanitizeAimiliNode(node, activeId = '') {
  if (!node || typeof node !== 'object') return null;
  return {
    id: String(node.id || ''),
    active: Boolean(node.active) || String(node.id || '') === activeId,
    status: node.probe_status || '',
    country: node.country || '',
    countryShort: node.country_short || '',
    ip: node.ip || '',
    proto: node.proto || '',
    remoteHost: node.remote_host || '',
    remotePort: node.remote_port || null,
    latencyMs: node.latency_ms ?? node.ping ?? null,
    ping: node.ping ?? null,
    speed: node.speed ?? null,
    sessions: node.sessions ?? null,
    ipType: node.ip_type || '',
    quality: node.quality || '',
    location: node.location || '',
    owner: node.owner || '',
    asn: node.asn || '',
  };
}

function countBy(items, keyFn, limit = 12) {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

async function aimiliVpngateIntegration(config, options = {}) {
  const limit = Math.max(0, Math.min(Number(options.limit || 12) || 12, 100));
  const country = String(options.country || '').trim().toUpperCase();
  const status = String(options.status || '').trim().toLowerCase();
  const activeOnly = Boolean(options.activeOnly);
  const [stateMeta, nodesMeta, serviceRun, gitRun] = await Promise.all([
    readJsonWithMeta(AIMILIVPN_STATE_PATH),
    readJsonWithMeta(AIMILIVPN_NODES_PATH),
    run('systemctl', ['is-active', AIMILIVPN_SERVICE], { timeout: 10000 }),
    run('git', ['-C', AIMILIVPN_ROOT, 'rev-parse', '--short', 'HEAD'], { timeout: 10000 }),
  ]);
  const rawState = stateMeta.ok && stateMeta.data && typeof stateMeta.data === 'object' ? stateMeta.data : {};
  const rawNodes = nodesMeta.ok && Array.isArray(nodesMeta.data) ? nodesMeta.data : [];
  const activeId = String(rawState.active_openvpn_node_id || '');
  let filteredNodes = rawNodes;
  if (country) filteredNodes = filteredNodes.filter((node) => String(node.country_short || '').toUpperCase() === country);
  if (status) filteredNodes = filteredNodes.filter((node) => String(node.probe_status || '').toLowerCase() === status);
  if (activeOnly) filteredNodes = filteredNodes.filter((node) => Boolean(node.active) || String(node.id || '') === activeId);
  const topNodes = filteredNodes
    .map((node) => sanitizeAimiliNode(node, activeId))
    .filter(Boolean)
    .slice(0, limit);
  const activeNode = rawNodes.find((node) => String(node.id || '') === activeId || Boolean(node.active));
  const vpngateOutbound = (config.outbounds || []).find((item) => item && item.tag === 'vpngate-native');
  return {
    ok: stateMeta.ok && nodesMeta.ok,
    name: 'aimili-vpngate',
    repo: 'https://github.com/baoweise-bot/aimili-vpngate',
    root: AIMILIVPN_ROOT,
    service: {
      name: AIMILIVPN_SERVICE,
      active: serviceRun.ok && String(serviceRun.stdout || '').trim() === 'active',
      state: String(serviceRun.stdout || serviceRun.stderr || '').trim(),
    },
    gitHead: gitRun.ok ? String(gitRun.stdout || '').trim() : '',
    splitManagerBridge: {
      outboundTag: 'vpngate-native',
      present: Boolean(vpngateOutbound),
      outbound: vpngateOutbound ? {
        type: vpngateOutbound.type || '',
        server: vpngateOutbound.server || '',
        serverPort: vpngateOutbound.server_port || null,
        version: vpngateOutbound.version || '',
      } : null,
      routeMeaning: 'split-manager 规则选择 vpngate-native 时，sing-box 会走 127.0.0.1:7928，再由 aimili-vpngate 当前 OpenVPN 节点出站。',
    },
    proxy: {
      local: rawState.local_proxy || `http://127.0.0.1:${rawState.proxy_port || 7928}`,
      ok: Boolean(rawState.proxy_ok),
      exitIp: rawState.proxy_ip || '',
      latencyMs: rawState.proxy_latency_ms ?? null,
      error: rawState.proxy_error || '',
    },
    activeNode: sanitizeAimiliNode(activeNode, activeId),
    counts: {
      total: rawNodes.length,
      available: rawNodes.filter((node) => node.probe_status === 'available').length,
      unavailable: rawNodes.filter((node) => node.probe_status === 'unavailable').length,
      active: rawNodes.filter((node) => Boolean(node.active) || String(node.id || '') === activeId).length,
      byCountry: countBy(rawNodes, (node) => node.country_short || node.country),
      byQuality: countBy(rawNodes, (node) => node.quality || 'unknown'),
    },
    nodes: topNodes,
    state: sanitizedAimiliState(rawState),
    files: {
      state: { path: AIMILIVPN_STATE_PATH, ok: stateMeta.ok, updatedAt: stateMeta.updatedAt || '', bytes: stateMeta.bytes || 0, error: stateMeta.error || '' },
      nodes: { path: AIMILIVPN_NODES_PATH, ok: nodesMeta.ok, updatedAt: nodesMeta.updatedAt || '', bytes: nodesMeta.bytes || 0, error: nodesMeta.error || '' },
    },
    machineApi: {
      localBaseUrl: `http://127.0.0.1:${rawState.port || 9787}/${rawState.secret_path || 'vpngate'}/api/v1`,
      auth: 'aimili-vpngate 自己的 API token；split-manager 不公开这个 token。',
    },
  };
}

async function aimiliVpngateIntegrationFromQuery(url) {
  const config = await loadConfig();
  return aimiliVpngateIntegration(config, {
    limit: url.searchParams.get('limit'),
    country: url.searchParams.get('country') || url.searchParams.get('region'),
    status: url.searchParams.get('status'),
    activeOnly: ['1', 'true', 'yes', 'on'].includes(String(url.searchParams.get('active') || '').toLowerCase()),
  });
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/login' && req.method === 'POST') {
    const body = await readBody(req);
    if (String(body.token || '') !== ADMIN_TOKEN) return json(res, 401, { ok: false, message: 'token 不对' });
    res.setHeader('set-cookie', `split_manager_token=${ADMIN_TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    return json(res, 200, { ok: true });
  }

  if (url.pathname === '/api/llm-context' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await llmContextDocument() });
  }

  if (url.pathname === '/api/llm-context.md' && req.method === 'GET') {
    const doc = await llmContextDocument();
    return markdown(res, 200, doc.markdown);
  }

  if (!isAuthorized(req, url)) return json(res, 401, { ok: false, message: '需要管理 token' });

  if (url.pathname === '/api/state' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await state() });
  }

  if (url.pathname === '/api/project' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await projectDocument() });
  }

  if (url.pathname === '/api/project.md' && req.method === 'GET') {
    const doc = await projectDocument();
    return markdown(res, 200, doc.markdown);
  }

  if (url.pathname === '/api/connections' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await liveConnections() });
  }

  if (url.pathname === '/api/vps' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await vpsStatus() });
  }

  if (url.pathname === '/api/speed' && req.method === 'GET') {
    const force = ['1', 'true', 'yes'].includes(String(url.searchParams.get('refresh') || '').toLowerCase());
    return json(res, 200, { ok: true, data: await outboundSpeedTests(force) });
  }

  if (url.pathname === '/api/integrations/vpngate' && req.method === 'GET') {
    return json(res, 200, { ok: true, data: await aimiliVpngateIntegrationFromQuery(url) });
  }

  if (url.pathname === '/api/rules' && req.method === 'POST') {
    const body = await readBody(req);
    const config = await loadConfig();
    const rules = routeRules(config);
    const input = validateRuleInput(body, config);
    const targetIndex = body.index === undefined || body.index === null || body.index === '' ? null : Number(body.index);
    const changed = mergeIntoExisting(rules, input.matchType, input.values, input.outbound, Number.isInteger(targetIndex) ? targetIndex : null);
    const applied = await validateAndApply(config, `rule ${changed.mode}`);
    if (!applied.ok) return json(res, 400, { ok: false, ...applied });
    return json(res, 200, { ok: true, changed, applied });
  }

  const deleteMatch = url.pathname.match(/^\/api\/rules\/(\d+)$/);
  if (deleteMatch && req.method === 'DELETE') {
    const index = Number(deleteMatch[1]);
    const config = await loadConfig();
    const rules = routeRules(config);
    if (!Number.isInteger(index) || index < 0 || index >= rules.length) return json(res, 404, { ok: false, message: '规则不存在' });
    if (!rules[index].outbound) return json(res, 400, { ok: false, message: '这条不是 outbound 规则，不建议通过这里删除' });
    const removed = rules.splice(index, 1)[0];
    const applied = await validateAndApply(config, `delete rule ${index}`);
    if (!applied.ok) return json(res, 400, { ok: false, ...applied });
    return json(res, 200, { ok: true, removed, applied });
  }

  if (url.pathname === '/api/check' && req.method === 'POST') {
    const check = await run(SING_BOX_BIN, ['check', '-c', CONFIG_PATH], { timeout: 120000 });
    return json(res, check.ok ? 200 : 400, { ok: check.ok, check });
  }

  if (url.pathname === '/api/restart' && req.method === 'POST') {
    const check = await run(SING_BOX_BIN, ['check', '-c', CONFIG_PATH], { timeout: 120000 });
    if (!check.ok) return json(res, 400, { ok: false, message: '校验失败，未重启', check });
    const restart = await run('systemctl', ['restart', SERVICE_NAME], { timeout: 120000 });
    return json(res, restart.ok ? 200 : 500, { ok: restart.ok, check, restart });
  }

  return json(res, 404, { ok: false, message: 'not found' });
}

async function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const fullPath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!fullPath.startsWith(PUBLIC_DIR)) return text(res, 403, 'forbidden');
  if (!fssync.existsSync(fullPath) || fssync.statSync(fullPath).isDirectory()) return text(res, 404, 'not found');
  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'content-type': TEXT_TYPES[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fssync.createReadStream(fullPath).pipe(res);
}

function requestHost(req) {
  return String(req.headers.host || '').split(':')[0].toLowerCase();
}

function normalizeApiHostUrl(req, url) {
  if (!API_HOSTS.has(requestHost(req))) return url;
  if (url.pathname.startsWith('/api/')) return url;

  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const aliases = {
    '/': '/api/llm-context.md',
    '/context': '/api/llm-context.md',
    '/llm-context': '/api/llm-context.md',
    '/llm-context.md': '/api/llm-context.md',
    '/json': '/api/llm-context',
    '/context.json': '/api/llm-context',
    '/project': '/api/project',
    '/project.md': '/api/project.md',
    '/state': '/api/state',
    '/connections': '/api/connections',
    '/vps': '/api/vps',
    '/speed': '/api/speed',
    '/vpngate': '/api/integrations/vpngate',
    '/check': '/api/check',
    '/restart': '/api/restart',
    '/login': '/api/login',
  };

  if (aliases[pathname]) {
    url.pathname = aliases[pathname];
  } else if (pathname === '/rules' || pathname.startsWith('/rules/')) {
    url.pathname = `/api${pathname}`;
  }
  return url;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    normalizeApiHostUrl(req, url);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (error) {
    return json(res, 500, { ok: false, message: error.message || String(error), stack: process.env.NODE_ENV === 'development' ? error.stack : undefined });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`split-manager listening on http://${HOST}:${PORT}`);
});

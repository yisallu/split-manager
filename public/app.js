const state = {
  token: localStorage.getItem('split-manager-token') || '',
  showIp: localStorage.getItem('split-manager-show-ip') === '1',
  layout: {
    showAssign: localStorage.getItem('split-manager-show-assign') !== '0',
    showOutbounds: localStorage.getItem('split-manager-show-outbounds') !== '0',
    showRules: localStorage.getItem('split-manager-show-rules') !== '0',
    focusLogs: localStorage.getItem('split-manager-focus-logs') === '1',
  },
  data: null,
  vps: null,
  connectionSamples: new Map(),
  logSort: { key: '', direction: 'desc' },
  liveRefreshBusy: false,
};

const $ = (id) => document.getElementById(id);

function authHeaders() {
  return state.token ? { Authorization: `Bearer ${state.token}` } : {};
}

async function api(path, options = {}) {
  const response = await fetch(`./api/${path}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...authHeaders(),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `HTTP ${response.status}`);
    error.data = data;
    error.status = response.status;
    throw error;
  }
  return data;
}

function setChip(el, label, ok) {
  el.textContent = label;
  el.classList.toggle('ok', Boolean(ok));
  el.classList.toggle('bad', ok === false);
}

function fmtTime(value) {
  if (!value) return '';
  const match = String(value).match(/T(\d\d:\d\d:\d\d)/);
  return match ? match[1] : value;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatSpeed(bps) {
  const value = Number(bps || 0);
  if (!value) return '-';
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(2)} MB/s`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB/s`;
  return `${Math.round(value)} B/s`;
}

function formatLatency(ms) {
  const value = Number(ms || 0);
  if (!value) return '-';
  if (value >= 1000) return `${(value / 1000).toFixed(1)} s`;
  return `${Math.round(value)} ms`;
}

function formatTiming(ms) {
  const value = Number(ms || 0);
  if (!value) return '-';
  if (value < 1000) return `${Math.max(1, Math.round(value))} ms`;
  const seconds = value / 1000;
  return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
}

function formatUptime(seconds) {
  const total = Number(seconds || 0);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function shortHost(host) {
  return String(host || '').replace(/^\[|\]$/g, '');
}

function logDisplayHost(entry) {
  return shortHost(entry.displayHost || entry.host || '');
}

function logRawTarget(entry) {
  const rawHost = shortHost(entry.rawHost || entry.host || '');
  if (!rawHost) return '';
  return entry.port ? `${rawHost}:${entry.port}` : rawHost;
}

function logHostTitle(entry) {
  const candidates = (entry.domainCandidates || []).map((item) => `${item.domain} (${item.source})`);
  const parts = [
    `原始目标: ${logRawTarget(entry)}`,
    entry.hostKind ? `来源: ${entry.hostKind}` : '',
    candidates.length ? `候选: ${candidates.join(', ')}` : '',
  ].filter(Boolean);
  return parts.join('\n');
}

function connectionElapsedMs(entry) {
  const started = Date.parse(entry.time || '');
  if (entry.source === 'clash_api' && Number.isFinite(started)) {
    return Math.max(0, Date.now() - started);
  }
  return Number(entry.elapsedMs || entry.latencyMs || 0);
}

function firstByteMs(entry) {
  return Number(entry.latencyMs || entry.elapsedMs || 0);
}

function renderTimingCell(entry) {
  const elapsed = formatTiming(connectionElapsedMs(entry));
  const firstByte = formatTiming(firstByteMs(entry));
  return `
    <div class="timing-pills">
      <span class="timing-pill duration">${escapeHtml(elapsed)}</span>
      <span class="timing-pill first-byte">${escapeHtml(firstByte)}</span>
    </div>
  `;
}

function isUnknownIpEntry(entry) {
  const usefulIpName = ['domain', 'domain_suffix', 'clash_api', 'hint'].includes(entry.hostKind);
  return Boolean((entry.isIp || entry.displayHost === '未知网站') && !usefulIpName);
}

function renderOutbounds() {
  const list = $('outboundList');
  const select = $('outboundSelect');
  list.innerHTML = '';
  select.innerHTML = '';
  for (const outbound of state.data.outbounds) {
    const pill = document.createElement('span');
    pill.className = 'pill';
    pill.textContent = `${outbound.tag} · ${outbound.type}`;
    list.appendChild(pill);

    const option = document.createElement('option');
    option.value = outbound.tag;
    option.textContent = outbound.tag;
    select.appendChild(option);
  }
}

function mergeConnectionEntry(base, live) {
  const preserved = {
    displayHost: base.displayHost,
    routeHost: base.routeHost,
    hostKind: base.hostKind,
    domainCandidates: base.domainCandidates,
    latencyMs: base.latencyMs,
    elapsedMs: base.elapsedMs,
  };
  return {
    ...base,
    ...live,
    displayHost: live.displayHost || preserved.displayHost,
    routeHost: live.routeHost || preserved.routeHost,
    hostKind: live.hostKind || preserved.hostKind,
    domainCandidates: live.domainCandidates?.length ? live.domainCandidates : preserved.domainCandidates,
    latencyMs: live.latencyMs || preserved.latencyMs || 0,
    elapsedMs: live.elapsedMs || preserved.elapsedMs || 0,
  };
}

function mergeLiveConnections(liveEntries) {
  if (!state.data?.logs) return;
  const current = state.data.logs.entries || [];
  const liveMap = new Map();
  for (const entry of liveEntries || []) liveMap.set(logEntryKey(entry), entry);

  const merged = [];
  const seen = new Set();
  for (const entry of current) {
    const key = logEntryKey(entry);
    const live = liveMap.get(key);
    if (live) {
      merged.push(mergeConnectionEntry(entry, live));
      seen.add(key);
    } else if (entry.source !== 'clash_api') {
      merged.push(entry);
    }
  }
  for (const entry of liveEntries || []) {
    const key = logEntryKey(entry);
    if (!seen.has(key)) merged.unshift(entry);
  }
  state.data.logs.entries = merged.slice(0, 250);
  state.data.logs.clash = {
    ...(state.data.logs.clash || {}),
    count: liveEntries.length,
    ok: true,
  };
}

function ruleLabel(rule) {
  const parts = [];
  for (const [key, value] of Object.entries(rule.match || {})) {
    const list = Array.isArray(value) ? value : [value];
    if (!list.length) continue;
    parts.push(`${key}: ${list.slice(0, 8).join(', ')}${list.length > 8 ? ` +${list.length - 8}` : ''}`);
  }
  if (!parts.length && rule.action) parts.push(`action: ${rule.action}`);
  return parts.join(' | ') || JSON.stringify(rule.raw);
}

function renderRuleSelect() {
  const select = $('ruleIndex');
  const current = select.value;
  select.innerHTML = '<option value="">新建优先规则</option>';
  for (const rule of state.data.rules.filter((item) => item.editable)) {
    const option = document.createElement('option');
    option.value = String(rule.index);
    option.textContent = `#${rule.index} ${rule.outbound} · ${ruleLabel(rule).slice(0, 80)}`;
    select.appendChild(option);
  }
  select.value = current;
}

function renderRules() {
  const body = $('rulesBody');
  const filter = $('ruleFilter').value.trim().toLowerCase();
  body.innerHTML = '';
  for (const rule of state.data.rules) {
    const label = ruleLabel(rule);
    const haystack = `${label} ${rule.outbound} ${rule.action}`.toLowerCase();
    if (filter && !haystack.includes(filter)) continue;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${rule.index}</td>
      <td class="match-cell"></td>
      <td>${escapeHtml(rule.outbound || rule.action || '')}</td>
      <td></td>
    `;
    tr.children[1].append(...matchPills(rule));
    if (rule.editable) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.title = '编辑';
      edit.textContent = '✎';
      edit.addEventListener('click', () => selectRule(rule));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'danger';
      del.title = '删除';
      del.textContent = '×';
      del.addEventListener('click', () => deleteRule(rule.index));
      tr.children[3].append(edit, del);
    }
    body.appendChild(tr);
  }
}

function matchPills(rule) {
  const nodes = [];
  const entries = Object.entries(rule.match || {});
  if (!entries.length) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = rule.action ? `action: ${rule.action}` : 'catch-all';
    return [span];
  }
  for (const [key, value] of entries) {
    const list = Array.isArray(value) ? value : [value];
    for (const item of list.slice(0, 16)) {
      const span = document.createElement('span');
      span.className = 'pill';
      span.textContent = `${key}: ${item}`;
      nodes.push(span);
    }
    if (list.length > 16) {
      const span = document.createElement('span');
      span.className = 'pill';
      span.textContent = `+${list.length - 16}`;
      nodes.push(span);
    }
  }
  return nodes;
}

function logEntryKey(entry) {
  return [
    entry.id || '',
    shortHost(entry.rawHost || entry.host || ''),
    entry.port || '',
    entry.outbound || '',
    entry.source || '',
  ].join('|');
}

function prepareConnectionMetrics(entries) {
  const now = Date.now();
  const nextSamples = new Map();
  for (const entry of entries) {
    const key = logEntryKey(entry);
    const download = Number(entry.download || 0);
    const upload = Number(entry.upload || 0);
    const previous = state.connectionSamples.get(key);
    let downloadSpeedBps = 0;
    let uploadSpeedBps = 0;
    let speedKind = '';

    if (previous && now > previous.time && download >= previous.download) {
      const seconds = (now - previous.time) / 1000;
      downloadSpeedBps = (download - previous.download) / seconds;
      uploadSpeedBps = Math.max(0, (upload - previous.upload) / seconds);
      speedKind = 'now';
    } else if (entry.source === 'clash_api' && download > 0 && Date.parse(entry.time)) {
      const seconds = Math.max(1, (now - Date.parse(entry.time)) / 1000);
      downloadSpeedBps = download / seconds;
      uploadSpeedBps = upload / seconds;
      speedKind = 'avg';
    }

    entry.downloadSpeedBps = downloadSpeedBps;
    entry.uploadSpeedBps = uploadSpeedBps;
    entry.speedKind = speedKind;
    nextSamples.set(key, { time: now, download, upload });
  }
  state.connectionSamples = nextSamples;
}

function sortedLogEntries(entries) {
  const list = [...entries];
  if (state.logSort.key !== 'download') return list;
  const direction = state.logSort.direction === 'asc' ? 1 : -1;
  return list.sort((a, b) => {
    const speedDiff = (Number(a.downloadSpeedBps || 0) - Number(b.downloadSpeedBps || 0)) * direction;
    if (speedDiff) return speedDiff;
    return (Number(a.download || 0) - Number(b.download || 0)) * direction;
  });
}

function renderSortState() {
  const btn = $('downloadSortBtn');
  if (!btn) return;
  btn.classList.toggle('active', state.logSort.key === 'download');
  btn.textContent = state.logSort.key === 'download'
    ? `下载 ${state.logSort.direction === 'asc' ? '↑' : '↓'}`
    : '下载';
}

function renderLogs() {
  const body = $('logsBody');
  const filter = $('logFilter').value.trim().toLowerCase();
  body.innerHTML = '';
  const entries = sortedLogEntries(state.data.logs.entries || []);
  renderSortState();
  let shown = 0;
  let hiddenIp = 0;
  for (const entry of entries) {
    if (!state.showIp && isUnknownIpEntry(entry)) {
      hiddenIp += 1;
      continue;
    }
    const haystack = `${entry.displayHost || ''} ${entry.routeHost || ''} ${entry.host || ''} ${entry.rawHost || ''} ${entry.port || ''} ${entry.inbound || ''} ${entry.outbound || ''} ${entry.status || ''}`.toLowerCase();
    if (filter && !haystack.includes(filter)) continue;
    const rawTarget = logRawTarget(entry);
    const displayHost = logDisplayHost(entry);
    const timingTitle = [
      `用时: ${formatTiming(connectionElapsedMs(entry))}`,
      `首字: ${formatTiming(firstByteMs(entry))}`,
    ].join('\n');
    const downloadTitle = [
      entry.download ? `已下载 ${formatBytes(entry.download)}` : '',
      entry.upload ? `已上传 ${formatBytes(entry.upload)}` : '',
      entry.speedKind === 'avg' ? '当前刷新前无增量样本，显示平均速度' : '',
      entry.speedKind === 'now' ? '实时速度：按最近两次刷新之间的字节增量计算' : '',
    ].filter(Boolean).join('\n');
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(fmtTime(entry.time))}</td>
      <td class="host" title="${escapeHtml(logHostTitle(entry))}">
        <div class="host-main">${escapeHtml(displayHost)}</div>
        <div class="host-sub">${escapeHtml(rawTarget)}</div>
      </td>
      <td>${escapeHtml(entry.port || '')}</td>
      <td>${escapeHtml(entry.inbound || '')}</td>
      <td>${escapeHtml(entry.outbound || '')}</td>
      <td class="timing-cell" title="${escapeHtml(timingTitle)}">${renderTimingCell(entry)}</td>
      <td class="metric-cell" title="${escapeHtml(downloadTitle)}">
        <div class="metric-main">${escapeHtml(formatSpeed(entry.downloadSpeedBps))}</div>
        <div class="metric-sub">${entry.download ? escapeHtml(formatBytes(entry.download)) : ''}</div>
      </td>
      <td class="${entry.status === 'error' ? 'error' : 'ok-text'}">${entry.status === 'error' ? '失败' : '正常'}</td>
      <td></td>
    `;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = '分配这个目标';
    btn.textContent = '→';
    btn.disabled = !entry.routeHost && !entry.host;
    btn.addEventListener('click', () => selectHost(entry, entry.outbound));
    tr.children[8].appendChild(btn);
    body.appendChild(tr);
    shown += 1;
  }
  const clash = state.data.logs.clash || {};
  const journal = state.data.logs.journal || {};
  $('logsSubtitle').textContent = `实时 ${clash.count || 0} / 历史 ${journal.count || 0} / 当前显示 ${shown}${hiddenIp ? ` / 已隐藏 IP ${hiddenIp}` : ''}`;
}

function selectHost(entry, outbound) {
  const target = entry.routeHost || entry.displayHost || entry.host || '';
  const clean = shortHost(target);
  $('domainInput').value = clean;
  $('matchType').value = entry.isIp && clean === shortHost(entry.rawHost || entry.host) ? 'ip_cidr' : 'domain_suffix';
  if (outbound && [...$('outboundSelect').options].some((option) => option.value === outbound)) {
    $('outboundSelect').value = outbound;
  }
  $('domainInput').focus();
}

function selectRule(rule) {
  $('ruleIndex').value = String(rule.index);
  $('outboundSelect').value = rule.outbound;
  const preferred = ['domain_suffix', 'domain', 'domain_keyword', 'ip_cidr'].find((key) => rule.match && rule.match[key]);
  if (preferred) {
    $('matchType').value = preferred;
    const value = rule.match[preferred];
    $('domainInput').value = Array.isArray(value) ? value.join(', ') : value;
  }
}

async function saveRule() {
  const status = $('actionStatus');
  status.textContent = '保存中...';
  try {
    const payload = {
      values: $('domainInput').value,
      matchType: $('matchType').value,
      outbound: $('outboundSelect').value,
      index: $('ruleIndex').value || undefined,
    };
    const result = await api('rules', { method: 'POST', body: JSON.stringify(payload) });
    status.textContent = `已保存：${result.changed.mode} #${result.changed.index}，后台重启中...`;
    setTimeout(refresh, 3500);
  } catch (error) {
    status.textContent = `失败：${error.message}`;
  }
}

async function deleteRule(index) {
  if (!confirm(`删除规则 #${index}？`)) return;
  $('actionStatus').textContent = `删除 #${index}...`;
  try {
    await api(`rules/${index}`, { method: 'DELETE' });
    $('actionStatus').textContent = `已删除 #${index}，后台重启中...`;
    setTimeout(refresh, 3500);
  } catch (error) {
    $('actionStatus').textContent = `失败：${error.message}`;
  }
}

async function checkConfig() {
  $('actionStatus').textContent = '校验中...';
  try {
    await api('check', { method: 'POST', body: '{}' });
    $('actionStatus').textContent = '配置校验通过';
    await refresh();
  } catch (error) {
    $('actionStatus').textContent = `校验失败：${error.message}`;
  }
}

async function restartService() {
  if (!confirm('校验通过后重启 sing-box？')) return;
  $('actionStatus').textContent = '重启中...';
  try {
    await api('restart', { method: 'POST', body: '{}' });
    $('actionStatus').textContent = 'sing-box 已重启';
    await refresh();
  } catch (error) {
    $('actionStatus').textContent = `重启失败：${error.message}`;
  }
}

async function refresh() {
  try {
    const result = await api('state');
    state.data = result.data;
    prepareConnectionMetrics(state.data.logs.entries || []);
    $('configPath').textContent = state.data.configPath;
    setChip($('serviceChip'), `sing-box ${state.data.status.active}`, state.data.status.active === 'active');
    setChip($('checkChip'), state.data.status.configOk ? 'config OK' : 'config BAD', state.data.status.configOk);
    renderOutbounds();
    renderRuleSelect();
    renderRules();
    renderLogs();
    return true;
  } catch (error) {
    if (error.status === 401) {
      $('loginDialog').showModal();
      return false;
    }
    $('actionStatus').textContent = `刷新失败：${error.message}`;
    return false;
  }
}

async function refreshLiveConnections() {
  if (!state.data || state.liveRefreshBusy) return;
  state.liveRefreshBusy = true;
  try {
    const result = await api('connections');
    mergeLiveConnections(result.data.entries || []);
    prepareConnectionMetrics(state.data.logs.entries || []);
    renderLogs();
  } catch (error) {
    if (error.status === 401) return;
    const clash = state.data.logs.clash || {};
    state.data.logs.clash = { ...clash, ok: false, error: error.message };
  } finally {
    state.liveRefreshBusy = false;
  }
}

async function refreshVpsStatus() {
  try {
    const result = await api('vps');
    state.vps = result.data;
    renderVpsStatus();
  } catch (error) {
    const panel = $('vpsStatus');
    panel.classList.remove('ok', 'warn');
    panel.classList.add('bad');
    $('vpsLevel').textContent = error.status === 401 ? '未登录' : '读取失败';
  }
}

function renderVpsStatus() {
  const data = state.vps;
  if (!data) return;
  const panel = $('vpsStatus');
  panel.classList.remove('ok', 'warn', 'bad');
  panel.classList.add(data.level || 'ok');
  $('vpsName').textContent = data.hostname || 'kr';
  $('vpsLevel').textContent = data.level === 'bad' ? '异常' : data.level === 'warn' ? '注意' : '运行中';
  $('vpsLoad').textContent = `${Number(data.cpu?.load1 || 0).toFixed(2)} / ${data.cpu?.cores || 1}核`;
  $('vpsMemory').textContent = `${data.memory?.usedPercent || 0}% · ${formatBytes(data.memory?.used)}`;
  $('vpsDisk').textContent = data.disk ? `${data.disk.usedPercent}% · ${formatBytes(data.disk.used)}` : '-';
  $('vpsUptime').textContent = formatUptime(data.uptime);

  const services = $('vpsServices');
  services.innerHTML = '';
  for (const [name, value] of Object.entries(data.services || {})) {
    const pill = document.createElement('span');
    pill.className = `pill ${value === 'active' ? 'ok-text' : 'bad-text'}`;
    pill.textContent = `${name}: ${value}`;
    services.appendChild(pill);
  }
}

function updateLayoutControls() {
  const layout = $('layout');
  layout.classList.toggle('assign-hidden', !state.layout.showAssign);
  layout.classList.toggle('outbounds-hidden', !state.layout.showOutbounds);
  layout.classList.toggle('rules-hidden', !state.layout.showRules || state.layout.focusLogs);
  layout.classList.toggle('side-hidden', state.layout.focusLogs);
  layout.classList.toggle('focus-logs', state.layout.focusLogs);

  const setToggle = (id, isVisible, label) => {
    const button = $(id);
    button.classList.toggle('off', !isVisible);
    button.textContent = isVisible ? label : `${label}关`;
  };
  setToggle('toggleAssignBtn', state.layout.showAssign && !state.layout.focusLogs, '分配');
  setToggle('toggleOutboundsBtn', state.layout.showOutbounds && !state.layout.focusLogs, '线路');
  setToggle('toggleRulesBtn', state.layout.showRules && !state.layout.focusLogs, '规则');
  const focus = $('focusLogsBtn');
  focus.classList.toggle('active', state.layout.focusLogs);
  focus.textContent = state.layout.focusLogs ? '还原' : '全屏';
}

function saveLayoutPreference(key, value) {
  state.layout[key] = value;
  const storageKey = {
    showAssign: 'split-manager-show-assign',
    showOutbounds: 'split-manager-show-outbounds',
    showRules: 'split-manager-show-rules',
    focusLogs: 'split-manager-focus-logs',
  }[key];
  if (storageKey) localStorage.setItem(storageKey, value ? '1' : '0');
  updateLayoutControls();
}

function initResizableLayout() {
  const layout = $('layout');
  const col = $('colResizer');
  const row = $('rowResizer');
  const savedSide = Number(localStorage.getItem('split-manager-side-width'));
  const savedLogs = Number(localStorage.getItem('split-manager-logs-height'));
  if (savedSide) document.documentElement.style.setProperty('--side-width', `${clamp(savedSide, 300, 720)}px`);
  if (savedLogs) document.documentElement.style.setProperty('--logs-height', `${clamp(savedLogs, 220, 900)}px`);

  const startDrag = (kind, event) => {
    if (window.matchMedia('(max-width: 920px)').matches) return;
    event.preventDefault();
    const rect = layout.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startSide = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side-width')) || 430;
    const startLogs = document.querySelector('.logs-panel')?.getBoundingClientRect().height || (rect.height * 0.52);
    document.body.classList.add('resizing');

    const move = (moveEvent) => {
      if (kind === 'col') {
        const next = clamp(startSide - (moveEvent.clientX - startX), 320, Math.min(760, rect.width - 560));
        document.documentElement.style.setProperty('--side-width', `${next}px`);
        localStorage.setItem('split-manager-side-width', String(Math.round(next)));
      } else {
        const next = clamp(startLogs + (moveEvent.clientY - startY), 220, Math.max(260, rect.height - 260));
        document.documentElement.style.setProperty('--logs-height', `${next}px`);
        localStorage.setItem('split-manager-logs-height', String(Math.round(next)));
      }
    };

    const stop = () => {
      document.body.classList.remove('resizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  col.addEventListener('pointerdown', (event) => startDrag('col', event));
  row.addEventListener('pointerdown', (event) => startDrag('row', event));
}

function initTargetColumnResize() {
  const handle = $('targetColResizer');
  if (!handle) return;

  const root = document.documentElement;
  const storageKey = 'split-manager-target-col-width';
  const savedWidth = Number(localStorage.getItem(storageKey));
  const applyWidth = (value) => {
    const next = clamp(value, 220, 1800);
    root.style.setProperty('--target-col-width', `${next}px`);
    localStorage.setItem(storageKey, String(Math.round(next)));
    return next;
  };
  const currentWidth = () => {
    const raw = getComputedStyle(root).getPropertyValue('--target-col-width');
    return Number.parseFloat(raw) || 360;
  };

  if (savedWidth) applyWidth(savedWidth);

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startWidth = currentWidth();
    document.body.classList.add('resizing-target');

    const move = (moveEvent) => {
      applyWidth(startWidth + moveEvent.clientX - startX);
    };

    const stop = () => {
      document.body.classList.remove('resizing-target');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });

  handle.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') {
      applyWidth(360);
      return;
    }
    const step = event.shiftKey ? 100 : 40;
    applyWidth(currentWidth() + (event.key === 'ArrowRight' ? step : -step));
  });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

$('loginBtn').addEventListener('click', async () => {
  const token = $('tokenInput').value.trim();
  $('loginStatus').textContent = '验证中...';
  try {
    await fetch('./api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }).then(async (response) => {
      if (!response.ok) throw new Error((await response.json()).message || 'token 不对');
    });
    state.token = token;
    localStorage.setItem('split-manager-token', token);
    $('loginDialog').close();
    await refresh();
  } catch (error) {
    $('loginStatus').textContent = error.message;
  }
});

$('refreshBtn').addEventListener('click', refresh);
$('checkBtn').addEventListener('click', checkConfig);
$('restartBtn').addEventListener('click', restartService);
$('toggleAssignBtn').addEventListener('click', () => saveLayoutPreference('showAssign', !state.layout.showAssign));
$('toggleOutboundsBtn').addEventListener('click', () => saveLayoutPreference('showOutbounds', !state.layout.showOutbounds));
$('toggleRulesBtn').addEventListener('click', () => saveLayoutPreference('showRules', !state.layout.showRules));
$('focusLogsBtn').addEventListener('click', () => saveLayoutPreference('focusLogs', !state.layout.focusLogs));
$('saveRuleBtn').addEventListener('click', saveRule);
$('downloadSortBtn').addEventListener('click', () => {
  if (state.logSort.key === 'download') {
    state.logSort.direction = state.logSort.direction === 'desc' ? 'asc' : 'desc';
  } else {
    state.logSort = { key: 'download', direction: 'desc' };
  }
  renderLogs();
});
$('logFilter').addEventListener('input', renderLogs);
$('ruleFilter').addEventListener('input', renderRules);
$('showIpToggle').checked = state.showIp;
$('showIpToggle').addEventListener('change', () => {
  state.showIp = $('showIpToggle').checked;
  localStorage.setItem('split-manager-show-ip', state.showIp ? '1' : '0');
  renderLogs();
});
updateLayoutControls();
initResizableLayout();
initTargetColumnResize();
refresh();
refreshVpsStatus();
setInterval(refresh, 15000);
setInterval(refreshLiveConnections, 1000);
setInterval(refreshVpsStatus, 10000);

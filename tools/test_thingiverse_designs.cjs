const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const filesystem = path.join(__dirname, '..', 'src', 'modules', 'fullpageos', 'filesystem');
const extension = path.join(filesystem, 'home', 'pi', 're3d-kiosk-ui');
const worker = fs.readFileSync(path.join(extension, 'thingiverse-background.js'), 'utf8');
const backgroundFile = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8')).background.service_worker;
const background = fs.readFileSync(path.join(extension, backgroundFile), 'utf8');
const scraper = fs.readFileSync(path.join(extension, 'thingiverse-collector.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const design = {title: 'Printed vase', image: 'https://cdn.thingiverse.com/assets/vase.png'};
const emptyCache = {designs: [], updatedAt: null, checkedAt: null, lastError: null};

async function collector(options = {}) {
  const calls = [];
  const errors = [];
  const messages = [];
  const hooks = {};
  const state = {
    now: Date.parse('2026-11-12T22:00:00Z'),
    cached: {...emptyCache},
    policy: {enabled: false, applied: false, local: true, security_mode: 'off'},
    alarm: {name: 're3d-thingiverse-designs', periodInMinutes: 360}, ...options
  };
  const event = name => ({addListener(callback) { hooks[name] = callback; }});
  const context = vm.createContext({
    URL, AbortSignal, Date: {now: () => state.now, parse: Date.parse},
    console: {error(...args) { errors.push(args); }},
    fetch: async (url, opts) => {
      calls.push({url, opts});
      if (state.fetchErrorFor && url.endsWith(state.fetchErrorFor)) throw new TypeError('Failed to fetch');
      if (url.endsWith('/auth/airgap')) return {ok: true, json: async () => state.policy};
      if (state.cacheError || (state.postError && opts.method === 'POST')) {
        return {ok: false, status: 503, json: async () => ({error: 'Cache unavailable'})};
      }
      if (opts.method === 'POST') {
        const payload = JSON.parse(opts.body);
        state.cached.checkedAt = new Date(state.now).toISOString();
        if (payload.designs) {
          state.cached.designs = payload.designs;
          state.cached.updatedAt = state.cached.checkedAt;
          state.cached.lastError = null;
        } else state.cached.lastError = payload.error;
      }
      return {ok: true, json: async () => state.cached};
    },
    chrome: {
      runtime: {onMessage: {addListener(callback) { messages.push(callback); }}},
      alarms: {
        onAlarm: event('alarm'),
        async get() { return state.alarm; },
        async create(name, options) { calls.push({alarm: name, options}); },
        async clear(name) {
          calls.push({clear: name});
          if (state.clearError) throw new Error('Alarm unavailable');
          const existed = !!state.alarm;
          state.alarm = null;
          return existed;
        }
      },
      storage: {session: {async get() { return {}; }, async remove() {}}},
      tabs: {
        async create(options) { calls.push({create: options}); return {id: 20}; },
        async remove(id) { calls.push({remove: id}); },
        onRemoved: event('removed')
      },
      webNavigation: {onErrorOccurred: event('error'), onCreatedNavigationTarget: event('target')}
    }
  });
  context.importScripts = () => vm.runInContext(worker, context);
  vm.runInContext(background, context);
  await flush();
  async function refresh(force = false, local = true) {
    const url = local ? 'http://localhost:8081/#news' : 'http://remote-printer/#news';
    return new Promise(resolve => {
      for (const listener of messages) listener(
        {type: 're3d-refresh-designs', force}, {url, tab: {id: 1, url}}, resolve);
    });
  }
  async function publish(sender = {url: 'https://www.thingiverse.com/re3dprinting/designs', frameId: 0, tab: {id: 30}}) {
    return new Promise(resolve => {
      for (const listener of messages) listener({type: 're3d-publish-designs', designs: [design]}, sender, resolve);
    });
  }
  return {calls, errors, state, refresh, publish, hooks};
}

test('startup clears persisted collection alarms without scheduling or opening a Thingiverse tab', async () => {
  for (const options of [{}, {alarm: null}]) {
    const f = await collector(options);
    assert.equal(f.state.alarm, null);
    assert.deepEqual(f.calls, [{clear: 're3d-thingiverse-designs'}]);
    f.hooks.alarm?.({name: 're3d-thingiverse-designs'});
    await flush();
    assert.equal(f.calls.some(call => call.create || call.alarm || call.url), false);
  }
});

test('stale News refresh requests report the paused feature and never start browsing', async () => {
  const f = await collector();
  for (const force of [false, true]) {
    assert.match((await f.refresh(force)).error, /design checks are paused/);
  }
  assert.match((await f.refresh(true, false)).error, /local touchscreen/);
  assert.equal(f.calls.some(call => call.create || call.url), false);
});

test('alarm cleanup failures are logged and cannot resume background browsing', async () => {
  const f = await collector({clearError: true});
  assert.match(f.errors[0][0], /Could not clear the paused Thingiverse design schedule/);
  assert.match(f.errors[0][1].message, /Alarm unavailable/);
  f.hooks.alarm?.({name: 're3d-thingiverse-designs'});
  await flush();
  assert.equal(f.calls.some(call => call.create || call.alarm || call.url), false);
});

test('passive publication still honors air-gap, applied isolation, Lockdown, and invalid policies', async () => {
  for (const policy of [
    {enabled: true}, {applied: true}, {security_mode: 'lockdown'}, {local: false}, {enabled: undefined}
  ]) {
    const f = await collector();
    Object.assign(f.state.policy, policy);
    const result = await f.publish();
    assert.ok(result.skipped || result.error);
    assert.equal(f.calls.some(call => call.create), false);
    assert.equal(f.calls.some(call => call.opts?.method === 'POST'), false);
  }
});

test('passive publication reports cache failures without opening a browser tab or replacing saved designs', async () => {
  const f = await collector({
    postError: true,
    cached: {...emptyCache, designs: [design], updatedAt: '2026-11-11T22:00:00Z'}
  });
  assert.match((await f.publish()).error, /Cache unavailable/);
  assert.equal(f.state.cached.designs[0].title, design.title);
  assert.equal(f.state.cached.updatedAt, '2026-11-11T22:00:00Z');
  assert.equal(f.calls.some(call => call.create), false);
});

test('a normally opened public profile can populate the cache without background navigation', async () => {
  const f = await collector();
  assert.equal((await f.publish()).ok, true);
  assert.equal(f.state.cached.designs[0].title, design.title);
  assert.equal(f.calls.some(call => call.create), false);
  assert.match((await f.publish({url: 'https://evil.test/re3dprinting/designs', frameId: 0, tab: {id: 30}})).error,
    /Only the public re3D/);
  f.state.policy.enabled = true;
  assert.equal((await f.publish()).skipped, true);
});

test('network failures identify the printer endpoint without starting Thingiverse collection', async () => {
  for (const endpoint of ['/auth/airgap', '/cgi-bin/thingiverse_designs.py']) {
    const f = await collector({fetchErrorFor: endpoint});
    assert.equal((await f.publish()).error,
      'Unable to ' + (endpoint === '/auth/airgap' ? 'GET' : 'POST')
      + ' http://localhost:8081' + endpoint + ': Failed to fetch');
    assert.equal(f.calls.some(call => call.create), false);
  }
});

function card(id, title, owner = 're3dprinting') {
  const href = 'https://www.thingiverse.com/thing:' + id;
  const links = [
    {href, textContent: '123 likes', querySelector: () => ({src: design.image})},
    {href, textContent: title, querySelector: () => null},
    {href: 'https://www.thingiverse.com/' + owner + '/designs', textContent: owner, querySelector: () => null}
  ];
  return {querySelectorAll: () => links};
}

function scrape(cards, title = 'Designs - re3dprinting - Thingiverse') {
  let listener;
  vm.runInNewContext(scraper, {
    URL, location: new URL('https://www.thingiverse.com/re3dprinting/designs'),
    console: {error() {}},
    MutationObserver: class {observe() {} disconnect() {}},
    document: {title, documentElement: {}, body: {innerText: ''}, querySelectorAll: () => cards},
    chrome: {runtime: {onMessage: {addListener(callback) { listener = callback; }}, async sendMessage() { return {ok: true}; }}}
  });
  let result;
  listener({type: 're3d-read-designs'}, {}, data => { result = data; });
  return JSON.parse(JSON.stringify(result));
}

test('DOM extraction takes the first six unique re3D design cards, not counters or other authors', () => {
  const result = scrape([
    card(99, 'Other author', 'someoneelse'), card(1, 'Newest print'), card(1, 'Duplicate'),
    ...Array.from({length: 7}, (_, index) => card(index + 2, 'Print ' + index))
  ]);
  assert.equal(result.designs.length, 6);
  assert.equal(result.designs[0].title, 'Newest print');
  assert.equal(result.designs[5].title, 'Print 4');
  assert.equal(result.designs[0].image, design.image);
  assert.deepEqual(scrape([]).designs, []);
  assert.match(scrape([], 'Just a moment...').error, /verification page/);
});

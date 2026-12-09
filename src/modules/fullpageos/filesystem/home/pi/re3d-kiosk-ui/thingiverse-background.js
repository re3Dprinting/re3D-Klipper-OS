const designCache = 'http://localhost:8081/cgi-bin/thingiverse_designs.py';
const designAlarm = 're3d-thingiverse-designs';

async function designRequest(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(10000), ...options});
  } catch (error) {
    throw new Error(`Unable to ${options.method || 'GET'} ${url}: ${error.message}`, {cause: error});
  }
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `Design request failed (${response.status}).`);
  return data;
}

async function designPolicyAllowsCollection() {
  const policy = await designRequest('http://localhost:8081/auth/airgap');
  if (typeof policy.enabled !== 'boolean' || typeof policy.applied !== 'boolean'
      || policy.local !== true || !['off', 'basic', 'lockdown'].includes(policy.security_mode)) {
    throw new Error('Unable to verify the printer security policy for design collection.');
  }
  if (policy.enabled || policy.applied || policy.security_mode === 'lockdown') {
    return false;
  }
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 're3d-publish-designs') {
    (async () => {
      const url = new URL(sender.url);
      if (!sender.tab || sender.frameId !== 0 || url.protocol !== 'https:'
          || !['www.thingiverse.com', 'thingiverse.com'].includes(url.hostname)
          || !/^\/re3dprinting\/designs\/?$/.test(url.pathname)) {
        throw new Error('Only the public re3D Thingiverse page can publish displayed designs.');
      }
      if (!await designPolicyAllowsCollection()) return {skipped: true};
      await designRequest(designCache, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({designs: message.designs})
      });
      return {ok: true};
    })().then(respond, error => {
      console.error('Could not save displayed Thingiverse designs:', error);
      respond({error: error.message});
    });
    return true;
  }
  if (message?.type !== 're3d-refresh-designs') return;
  if (!sender.tab || !isLocalInterface(sender.url) || !isLocalInterface(sender.tab.url)) {
    respond({error: 'Only the local touchscreen can check Thingiverse designs.'});
    return;
  }
  respond({error: 'Thingiverse design checks are paused. Open Thingiverse using the News shortcut instead.'});
});

// Remove the persisted schedule from images that still collected designs automatically.
chrome.alarms.clear(designAlarm)
  .catch(error => console.error('Could not clear the paused Thingiverse design schedule:', error));

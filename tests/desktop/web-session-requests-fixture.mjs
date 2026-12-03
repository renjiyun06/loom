export function createSessionRequestsFixture({secondRequest = false} = {}) {
  const working = {id: 'work', from: 'main', to: 'cedar', state: 'running', workCallId: 'work-work', workQueueState: 'queued'};
  const followup = {...working, id: 'followup', workCallId: 'followup-work', workQueueState: 'running'};
  const active = secondRequest ? [followup, working] : [working];
  const reads = [];
  function response(path, params) {
    reads.push([path, params.toString()]);
    if (path !== '/api/session-requests/topology') return {status: 404};
    return {contentType: 'application/json', body: JSON.stringify({active, sessions: ['main', 'cedar', 'birch']})};
  }
  return {reads, response};
}

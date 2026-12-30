export const manifest = {
  format: 'niceapi.members/v1',
  source: 'studio',
  quotaPerUsd: 500000,
  members: [
    { id: '12', name: 'studio.lin', quota: '612500', usedQuota: '2000', requests: '25' },
    { id: '39', name: '设计小组', quota: '775000' },
    { id: '120', name: 'tea-team', quota: '0' },
  ],
}
export async function memberSetup(app) {
  const a = app.root
  const channel = await a.ok('channels', {
    name: 'test',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: 'unused-local',
  })
  await a.ok('models/publish', {
    models: [
      { name: 'studio/chat', lanes: [{ channel: channel.id, upstream: 'source' }], rate: { mode: 'free' } },
    ],
  })
  const template = await a.ok('identity/policies/save', {
    name: '基础成员',
    models: ['studio/chat'],
    budget: '20',
    rpm: 30,
    parallel: 3,
  })
  return { template: template.id, manifest }
}

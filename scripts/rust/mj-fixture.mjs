export function mjResponse(c, res) {
  if (!c.path.startsWith('/mj/')) return false
  res.writeHead(200, { 'content-type': 'application/json' })
  const data =
    c.method === 'GET'
      ? {
          id: c.path.split('/')[3],
          status: 'SUCCESS',
          imageUrl: 'https://cdn.example.org/illustration.png',
          secret: 'ignored',
        }
      : { code: 21, result: c.path.endsWith('change') ? 'provider_child' : 'provider_parent' }
  res.end(JSON.stringify(data))
  return true
}

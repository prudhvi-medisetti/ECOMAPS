import { handleRequest } from '../server.js';

export default function vercelHandler(req, res) {
  const requestUrl = new URL(req.url || '/', 'http://localhost');
  if (!requestUrl.pathname.startsWith('/api/')) {
    const captured = req.query?.path,
      route = Array.isArray(captured) ? captured.join('/') : captured || requestUrl.pathname.replace(/^\/+/, '');
    req.url = `/api/${route}${requestUrl.search}`;
  }
  return handleRequest(req, res);
}

'use strict';
// Netlify Function that serves /api/route and /api/ai (see netlify.toml).
// Set TOMTOM_KEY and GEMINI_KEY in Netlify > Site configuration > Environment variables.
const { handle } = require('../../server/api');

exports.handler = async (event) => {
  const name = String(event.path || '').split('/').filter(Boolean).pop();
  let body = null;
  if (event.httpMethod === 'POST') {
    try { body = JSON.parse(event.body || '{}'); } catch (e) { body = {}; }
  }
  const out = await handle({
    name,
    method: event.httpMethod,
    query: event.queryStringParameters || {},
    body,
    headers: event.headers || {},
    ip: (event.headers && (event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'])) || 'x'
  }, process.env);
  return {
    statusCode: out.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(out.body)
  };
};

const API_BASE = import.meta.env.VITE_API_BASE || '/api';

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error || 'HTTP_ERROR',
      data?.message || `Request failed with HTTP ${res.status}`,
      data?.details || {}
    );
  }
  return data;
}

export const interlockApi = {
  getHealth: (signal) => request('/health', { signal }),
  listJunctions: (signal) => request('/junctions', { signal }),
  getJunction: (id, signal) => request(`/junctions/${encodeURIComponent(id)}`, { signal }),
  createJunction: (payload) => request('/junctions', { method: 'POST', body: payload }),
  sendTelemetry: (payload) => request('/telemetry/events', { method: 'POST', body: payload }),
  sendCommand: (id, payload) =>
    request(`/junctions/${encodeURIComponent(id)}/commands`, { method: 'POST', body: payload }),
  setControllerMode: (payload) =>
    request('/controller/mode', { method: 'POST', body: payload }),
  sendControllerAck: (payload) =>
    request('/controller/ack', { method: 'POST', body: payload }),
  getHistory: (id, filters = {}, signal) => {
    const params = new URLSearchParams();
    if (filters.event_type) params.set('event_type', filters.event_type);
    if (filters.direction) params.set('direction', filters.direction);
    if (filters.mode) params.set('mode', filters.mode);
    if (filters.limit) params.set('limit', String(filters.limit));
    if (filters.offset !== undefined) params.set('offset', String(filters.offset));
    const qs = params.toString();
    return request(`/junctions/${encodeURIComponent(id)}/history${qs ? `?${qs}` : ''}`, { signal });
  }
};


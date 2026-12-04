// The store generation (X-Synome-Store) per test server, kept and sent back as the page does (public/util.js).
const tokens = new Map();
export const withToken = (port, headers = {}) => (tokens.has(port) ? { ...headers, 'x-synome-store': tokens.get(port) } : headers);
export const keepToken = (port, res) => { if (res.headers['x-synome-store']) tokens.set(port, res.headers['x-synome-store']); };

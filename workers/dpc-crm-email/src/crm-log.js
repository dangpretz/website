export function crmHeaders(config) {
  const headers = {};
  if (config.writeToken) headers.Authorization = `Bearer ${config.writeToken}`;
  if (config.staffToken) headers['X-Staff-Token'] = config.staffToken;
  return headers;
}

export async function fetchSalesCrm(config) {
  const url = `${config.dpcLogUrl}${config.salesCrmPath}?_t=${Date.now()}`;
  const resp = await fetch(url, { headers: crmHeaders(config) });
  if (!resp.ok) {
    throw new Error(`sales-crm GET failed: HTTP ${resp.status}`);
  }
  return resp.json();
}

export async function appendSalesCrm(config, fields) {
  const params = new URLSearchParams();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    params.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  });
  const resp = await fetch(`${config.dpcLogUrl}${config.salesCrmPath}?${params.toString()}`, {
    method: 'POST',
    headers: crmHeaders(config),
  });
  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`sales-crm POST failed: HTTP ${resp.status} ${detail.slice(0, 200)}`);
  }
  return true;
}

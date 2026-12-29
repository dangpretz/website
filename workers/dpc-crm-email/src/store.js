export function createMemoryStore(seed = {}) {
  const data = {
    cursors: { ...(seed.cursors || {}) },
    seen: new Set(seed.seen || []),
    review: [...(seed.review || [])],
    health: seed.health || null,
  };
  return {
    async getCursor(mailbox) { return data.cursors[mailbox] || null; },
    async setCursor(mailbox, cursor) { data.cursors[mailbox] = cursor; },
    async hasSeen(key) { return data.seen.has(key); },
    async markSeen(keys) { (keys || []).forEach((k) => data.seen.add(k)); },
    async appendReview(entry) { data.review.push(entry); },
    async listReview(limit = 100) { return data.review.slice(-limit); },
    async getHealth() { return data.health; },
    async setHealth(health) { data.health = health; },
    _data: data,
  };
}

export function createKvStore(kv) {
  return {
    async getCursor(mailbox) {
      const raw = await kv.get(`cursor:${mailbox}`);
      return raw ? JSON.parse(raw) : null;
    },
    async setCursor(mailbox, cursor) {
      await kv.put(`cursor:${mailbox}`, JSON.stringify(cursor));
    },
    async hasSeen(key) {
      return (await kv.get(`seen:${key}`)) != null;
    },
    async markSeen(keys) {
      await Promise.all((keys || []).map((k) => kv.put(`seen:${k}`, '1')));
    },
    async appendReview(entry) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await kv.put(`review:${id}`, JSON.stringify(entry));
    },
    async listReview(limit = 100) {
      const listed = await kv.list({ prefix: 'review:', limit });
      const rows = [];
      for (const key of listed.keys) {
        const raw = await kv.get(key.name);
        if (raw) rows.push(JSON.parse(raw));
      }
      return rows;
    },
    async getHealth() {
      const raw = await kv.get('health');
      return raw ? JSON.parse(raw) : null;
    },
    async setHealth(health) {
      await kv.put('health', JSON.stringify(health));
    },
  };
}

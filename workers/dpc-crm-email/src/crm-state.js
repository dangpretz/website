// Replay the sales-crm append log into the slices the matcher needs.

export function replayCrm(logs) {
  const accounts = new Map();
  const contacts = [];
  const comms = [];
  const tasks = new Map();

  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row || !row.action) return;
    if (row.action === 'create_account' && row.id) {
      accounts.set(row.id, { ...row, repId: row.repId || 'admin' });
    } else if (row.action === 'update_account' && row.id) {
      const existing = accounts.get(row.id) || {};
      accounts.set(row.id, {
        ...existing,
        ...row,
        repId: existing.repId || row.repId || 'admin',
      });
    } else if (row.action === 'delete_account' && row.id) {
      accounts.delete(row.id);
    } else if (row.action === 'reassign_account' && row.id) {
      const existing = accounts.get(row.id);
      if (existing) existing.repId = row.repId;
    } else if (row.action === 'create_contact') {
      if (!contacts.find((c) => c.id === row.id)) contacts.push(row);
    } else if (row.action === 'update_contact') {
      const i = contacts.findIndex((c) => c.id === row.id);
      if (i >= 0) contacts[i] = { ...contacts[i], ...row };
    } else if (row.action === 'delete_contact') {
      const i = contacts.findIndex((c) => c.id === row.id);
      if (i >= 0) contacts.splice(i, 1);
    } else if (row.action === 'log_comm') {
      if (!comms.find((c) => c.id === row.id)) comms.push(row);
    } else if (row.action === 'create_task' || row.action === 'update_task') {
      if (row.id) tasks.set(row.id, { ...(tasks.get(row.id) || {}), ...row });
    }
  });

  return {
    accounts, contacts, comms, tasks,
  };
}

export function applyProposed(state, actions) {
  (actions || []).forEach((row) => {
    if (row.action === 'create_account') {
      state.accounts.set(row.id, { ...row });
    } else if (row.action === 'create_contact') {
      state.contacts.push(row);
    } else if (row.action === 'log_comm') {
      state.comms.push(row);
    } else if (row.action === 'create_task' || row.action === 'update_task') {
      state.tasks.set(row.id, { ...(state.tasks.get(row.id) || {}), ...row });
    }
  });
  return state;
}

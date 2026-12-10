// Seeds synthetic demo data through the public API (so every rule, version
// check and audit event applies). Safe to re-run: groups that already exist
// for their owner are skipped. Usage:
//   node scripts/seed-demo.mjs [http://127.0.0.1:8080/api/v1]
//
// Groups:
//   Dublin Flat        README step 1 only (Alice, Ben, Chloe); do steps 2-4 yourself.
//   Broadband Bills    README step 5: internet missing in December (reminder),
//                      rent already paid (no reminder), electricity not due yet,
//                      bins with too little history (insufficient).
//   Office Lunch Club  5 people, 20+ entries with varied splits (pagination).
//   Galway Weekend     A 3-person trip with partial splits and a settlement.
const base = process.argv[2] ?? 'http://127.0.0.1:8080/api/v1';
const PASSWORD = 'shared ledger demo';

async function call(method, path, { token, body, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = res.status === 204 ? null : await res.json();
  if (res.status >= 400 && res.status !== 409) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return { status: res.status, data };
}

const users = {};
async function account(name) {
  const email = `${name.toLowerCase()}@example.test`;
  await call('POST', '/auth/register', { body: { email, password: PASSWORD, displayName: name } });
  const login = await call('POST', '/auth/login', { body: { email, password: PASSWORD } });
  users[name] = { name, email, token: login.data.accessToken, id: login.data.user.userId };
}

/** Creates the group and redeems one invitation per member; null if it already exists. */
async function ensureGroup(ownerName, groupName, memberNames) {
  const owner = users[ownerName];
  const existing = (await call('GET', '/groups', { token: owner.token })).data.items.find((g) => g.name === groupName);
  if (existing) {
    console.log(`  = ${groupName} already exists; skipped`);
    return null;
  }
  const group = (await call('POST', '/groups', { token: owner.token, key: crypto.randomUUID(), body: { name: groupName } })).data;
  for (const m of memberNames) {
    const inv = await call('POST', `/groups/${group.groupId}/invitations`, { token: owner.token });
    await call('POST', '/memberships', { token: users[m].token, body: { inviteToken: inv.data.inviteToken } });
  }
  return group.groupId;
}

const euros = (s) => Math.round(Number(s) * 100); // literal fixtures only, e.g. "84.20"

async function expense(groupId, payerName, { title, category, amount, on, key, among }) {
  const payer = users[payerName];
  const { version } = (await call('GET', `/groups/${groupId}`, { token: payer.token })).data;
  const body = { title, category, amountMinor: euros(amount), occurredOn: on, expectedVersion: version };
  if (key) body.recurringKey = key;
  if (among) body.participantIds = among.map((n) => users[n].id);
  await call('POST', `/groups/${groupId}/expenses`, { token: payer.token, key: crypto.randomUUID(), body });
}

/** Debtor settles their full current debt to the creditor, if any. */
async function settle(groupId, debtorName, creditorName) {
  const debtor = users[debtorName];
  const b = (await call('GET', `/groups/${groupId}/balances`, { token: debtor.token })).data;
  const debt = b.debts.find((d) => d.fromUserId === debtor.id && d.toUserId === users[creditorName].id);
  if (!debt) return;
  await call('POST', `/groups/${groupId}/settlements`, {
    token: debtor.token,
    key: crypto.randomUUID(),
    body: { toUserId: debt.toUserId, expectedVersion: b.version, expectedAmountMinor: debt.amountMinor },
  });
  console.log(`  ${debtorName} settled €${(debt.amountMinor / 100).toFixed(2)} with ${creditorName}`);
}

for (const name of ['Alice', 'Ben', 'Chloe', 'Dan', 'Eve', 'Farah', 'Gus']) await account(name);

console.log('Dublin Flat');
await ensureGroup('Alice', 'Dublin Flat', ['Ben', 'Chloe']);

console.log('Broadband Bills');
{
  const g = await ensureGroup('Alice', 'Broadband Bills', ['Ben', 'Chloe']);
  if (g) {
    for (const m of ['07', '08', '09', '10', '11', '12']) {
      await expense(g, 'Ben', { title: 'Rent', category: 'RENT', amount: '1800', on: `2026-${m}-01`, key: 'rent' });
    }
    for (const on of ['2026-09-05', '2026-10-05', '2026-11-05']) {
      await expense(g, 'Alice', { title: 'Broadband', category: 'UTILITIES', amount: '45', on, key: 'internet' });
    }
    for (const [on, amount] of [['2026-09-19', '84.20'], ['2026-10-21', '91.65'], ['2026-11-20', '102.30']]) {
      await expense(g, 'Chloe', { title: 'Electricity', category: 'UTILITIES', amount, on, key: 'electricity' });
    }
    for (const on of ['2026-10-12', '2026-11-12']) {
      await expense(g, 'Ben', { title: 'Bin collection', category: 'UTILITIES', amount: '18', on, key: 'bins' });
    }
    await expense(g, 'Alice', { title: 'Groceries', category: 'GROCERIES', amount: '62.40', on: '2026-11-15' });
    await expense(g, 'Ben', { title: 'Takeaway night', category: 'DINING', amount: '96', on: '2026-11-22' });
    await expense(g, 'Chloe', { title: 'Groceries', category: 'GROCERIES', amount: '38.75', on: '2026-11-29' });
    await expense(g, 'Ben', { title: 'Groceries', category: 'GROCERIES', amount: '54.10', on: '2026-12-06' });
    await expense(g, 'Chloe', { title: 'Leap card top-up', category: 'TRANSPORT', amount: '20', on: '2026-12-07', among: ['Chloe'] });
    await settle(g, 'Alice', 'Ben');
    console.log('  + created with rent, broadband, electricity, bins and groceries');
  }
}

console.log('Office Lunch Club');
{
  const g = await ensureGroup('Dan', 'Office Lunch Club', ['Alice', 'Eve', 'Farah', 'Gus']);
  if (g) {
    const rows = [
      ['Farah', '2026-09-22', 'Coffee beans', 'GROCERIES', '24', null, 'coffee'],
      ['Dan', '2026-10-06', 'Sandwich run', 'DINING', '34.50'],
      ['Eve', '2026-10-09', 'Muffins', 'DINING', '15.60'],
      ['Eve', '2026-10-13', 'Sushi Friday', 'DINING', '62', ['Eve', 'Farah', 'Gus', 'Alice']],
      ['Farah', '2026-10-20', 'Coffee beans', 'GROCERIES', '24', null, 'coffee'],
      ['Gus', '2026-10-27', 'Burrito Monday', 'DINING', '41.25', ['Gus', 'Dan', 'Alice']],
      ['Dan', '2026-10-30', 'Coffee machine descaler', 'OTHER', '8.99'],
      ['Alice', '2026-11-03', 'Pizza', 'DINING', '58'],
      ['Dan', '2026-11-10', 'Fruit box', 'GROCERIES', '18.50'],
      ['Gus', '2026-11-13', 'Kebab', 'DINING', '38', ['Gus', 'Dan']],
      ['Eve', '2026-11-17', 'Thai takeaway', 'DINING', '73.40'],
      ['Farah', '2026-11-20', 'Coffee beans', 'GROCERIES', '24', null, 'coffee'],
      ['Gus', '2026-11-24', 'Bagels', 'DINING', '22.75', ['Gus', 'Eve', 'Farah']],
      ['Alice', '2026-11-28', 'Leaving cake for Sam', 'OTHER', '35'],
      ['Dan', '2026-12-01', 'Ramen', 'DINING', '66.50', ['Dan', 'Alice', 'Eve', 'Gus']],
      ['Alice', '2026-12-02', 'Soup and bread', 'DINING', '29.50'],
      ['Farah', '2026-12-03', 'Milk and tea', 'GROCERIES', '12.90'],
      ['Eve', '2026-12-04', 'Salad bar', 'DINING', '44.80', ['Eve', 'Farah']],
      ['Gus', '2026-12-05', 'Dumplings', 'DINING', '53'],
      ['Alice', '2026-12-08', 'Christmas lunch deposit', 'DINING', '100'],
      ['Dan', '2026-12-09', 'Taxi to lunch', 'TRANSPORT', '22', ['Dan', 'Alice', 'Gus']],
    ];
    for (const [payer, on, title, category, amount, among, key] of rows) {
      await expense(g, payer, { title, category, amount, on, ...(among ? { among } : {}), ...(key ? { key } : {}) });
    }
    await settle(g, 'Farah', 'Alice');
    await settle(g, 'Gus', 'Alice');
    console.log(`  + created with ${rows.length} expenses`);
  }
}

console.log('Galway Weekend');
{
  const g = await ensureGroup('Ben', 'Galway Weekend', ['Chloe', 'Dan']);
  if (g) {
    await expense(g, 'Ben', { title: 'Train tickets', category: 'TRANSPORT', amount: '87', on: '2026-11-21' });
    await expense(g, 'Chloe', { title: 'Airbnb (2 nights)', category: 'RENT', amount: '240', on: '2026-11-21' });
    await expense(g, 'Dan', { title: 'Seafood dinner', category: 'DINING', amount: '73.50', on: '2026-11-21' });
    await expense(g, 'Ben', { title: 'Pints', category: 'DINING', amount: '31', on: '2026-11-22', among: ['Ben', 'Dan'] });
    await expense(g, 'Chloe', { title: 'Taxi', category: 'TRANSPORT', amount: '18', on: '2026-11-22', among: ['Chloe', 'Ben'] });
    await expense(g, 'Dan', { title: 'Breakfast', category: 'DINING', amount: '36.90', on: '2026-11-23' });
    await settle(g, 'Dan', 'Chloe');
    console.log('  + created with 6 expenses');
  }
}

console.log('\nSign in with any of (password for all: "' + PASSWORD + '"):');
for (const u of Object.values(users)) console.log(`  ${u.email}`);

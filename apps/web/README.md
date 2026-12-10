# apps/web

First version of the Shared Ledger frontend, built with React 19, Vite and TypeScript. In development, Vite proxies `/api` to the API on `127.0.0.1:8080`.

```bash
npm install
npm run dev        # http://127.0.0.1:5173 (start apps/api first)
npm run build      # type-check + production bundle in dist/
```

Demo accounts: run `node scripts/seed-demo.mjs` in `apps/api`. Every account uses the password `shared ledger demo`.

## Screens

- **Sign in / create account.** The session token is kept in memory only, so reloading the page signs you out.
- **Create or join a group.** Shown when you have no groups. The join form warns that members can read the full history.
- **Home.** Group selector (switching is temporary until you click "Make default"), what you owe and are owed, who owes whom with a "Settle €X with Y" button for your own debts, and the 10 latest entries.
- **Add expense.** Defaults to everyone. Untick "Everyone" to pick people, including leaving yourself out. A live preview uses the server's split rule, and there is an optional recurring-bill key. On `STALE_VERSION`, the group is refreshed and you are asked to check the preview again.
- **Invite** (owner only). Creates a single-use code, shown once.
- **Full history.** Cursor pagination with "Load older entries".

Every write sends an `Idempotency-Key`. A retry after a network failure reuses the same key, so it cannot create a duplicate.

## Not yet

- The insights and reminders card is a placeholder until `GET /insights` exists.
- In production, Fastify should serve `dist/` (see the root README). This is not wired up yet.
- No automated UI tests yet.

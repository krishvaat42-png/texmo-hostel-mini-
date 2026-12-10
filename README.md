# Texmo Hostel Mini — 16-Bed Hub (Cloudflare Workers + D1)

A lightweight, mobile-app-ready Hostel Management & Live Monitoring system built for **GitHub + Cloudflare Workers + D1**.

## Features
- **HR & Employee Registration & Login**: HR registration is protected by `HR_MASTER_KEY` (Cloudflare Secret).
- **16-Bed Room Capacity**: 4 rooms (`Room 101` – `Room 104`), 4 beds per room, tracking Department, Shift, `IN` / `OUT` / `VACATED` status.
- **Leave Permissions**: Employees submit leave requests; HR approves or rejects in real time.
- **Shared Communication Hub**: Emergency alerts, feedback, and notices shared across both portals.
- **HR Live Monitor**: Real-time occupancy grid, IN/OUT counts, and activity feed.
- **Excel (.xlsx) Export**: Downloadable Excel reports on every dashboard.

## 5-Minute Deployment (GitHub + Cloudflare)

1. **Install dependencies & login to Cloudflare**:
   ```bash
   npm install
   npx wrangler login
   ```
2. **Create the D1 Database & apply schema**:
   ```bash
   npx wrangler d1 create texmo-hostel-mini-db
   # Copy the database_id into wrangler.toml
   npx wrangler d1 execute texmo-hostel-mini-db --remote --file=./schema.sql
   ```
3. **Set your HR Master Key secret**:
   ```bash
   npx wrangler secret put HR_MASTER_KEY
   ```
4. **Deploy**:
   ```bash
   npm run deploy
   ```
   Or push this folder to **GitHub** and connect the repository in **Cloudflare Dashboard → Workers & Pages → Create → Import a repository** (Build command: none, Deploy command: `npx wrangler deploy`).

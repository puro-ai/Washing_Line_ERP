# Washing Line ERP

| Path | What it contains |
| --- | --- |
| `index.html` | GitHub Pages entry point and application markup |
| `assets/core/` | Shared styles, authentication, session timeout and app startup |
| `assets/modules/` | Production, Production Plan, Inventory, Delivery, Admin and QC |
| `supabase/migrations/` | Database migration history |
| `docs/archive/` | Historical build notes and the original manual Re-sort SQL instructions |
| `manifest.json` | Home Screen app metadata |
| `sw.js` | Retires the old offline worker for existing installs |

GitHub Pages serves the project from the repository root. Keep script order in `index.html` when moving or adding modules.

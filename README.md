# amfi-nav-feed

Daily public snapshots of Indian mutual fund NAVs pulled directly from official AMFI `NAVAll.txt` and served as static JSON via jsDelivr CDN.

## Endpoints (Free, CORS-enabled)

- **Human-readable (metadata + latest + previous trading day):**
  `https://cdn.jsdelivr.net/gh/Harshitbnsl/amfi-nav-feed@main/mf-nav-all.json`
- **Compact (`{ schemeCode: [nav, date, prevNav, prevDate] }`):**
  `https://cdn.jsdelivr.net/gh/Harshitbnsl/amfi-nav-feed@main/mf-nav-compact.json`

## Schedule

Runs automatically twice daily via GitHub Actions:
- `17:30 UTC` (**11:00 PM IST**)
- `03:00 UTC` (**8:30 AM IST**)

Each scheme tracks its own `prevNav` / `prevDate` independently, preserving the true previous trading day across weekends, market holidays, and liquid funds.

## License

[MIT](LICENSE) — © 2026 Harshit Bansal. Data sourced from AMFI India public `NAVAll.txt`.

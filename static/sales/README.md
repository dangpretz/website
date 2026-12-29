# Sales CRM

Every Sales CRM change must update both:

1. The in-app What’s new tour in `scripts/sales-crm-tour.js` (shown once per version per user).
2. The plain-language help page `static/sales/help.html`.

Bump `CRM_VERSION` in `static/sales/index.html` on every release so the tour shows again.

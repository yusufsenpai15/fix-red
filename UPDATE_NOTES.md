# Update notes

- Runtime settings and credentials are configured in `config.js`; `.env` is not required.
- Replace the placeholder Telegram and payment credentials in `config.js` before starting the bot.
- SMTP credentials remain managed through the bot's existing SMTP configuration flow (`database/smtp.json`), which is intentionally excluded from the package for safety.
- Added/retained SMTP health monitoring, server alerts, scheduled backups, and bio/account-type monitoring.
- SMTP rotation designed to bypass provider sending limits or repeatedly submit bulk appeals is not included. Use provider-approved sending limits and one authorized account per legitimate support request.

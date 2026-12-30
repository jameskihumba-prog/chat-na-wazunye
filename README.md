# Teach & Earn

Teach & Earn is a language-learning marketplace connecting learners with independent tutors (called **tuitors** in the product). The platform includes learner and tuitor accounts, a marketplace, lesson scheduling, classroom messaging, packages and payment workflows, support, mentorship, and administration.

## Open-source project

This repository is the public source for Teach & Earn and is licensed under the Apache License 2.0. Contributions are welcome through issues and pull requests. The Teach & Earn name, logo, domain names and other brand identifiers are not granted for use by the software license; unofficial forks must not present themselves as the official Teach & Earn service.

## Install Teach & Earn

- **Android:** The website is being prepared as an installable Progressive Web App (PWA). Open the official website in a supported Android browser and use its browser menu's **Install app** or **Add to Home screen** action when offered.
- **Other devices:** Use the website in a browser; supported browsers can also install the PWA.
- The project does not depend on Google Play or another app store for web-app installation. A separately signed Android APK distribution is a subsequent release step.

## PWA behaviour and privacy

The PWA shell caches only its manifest, app icon and offline information page. API requests and authenticated pages are not cached by the service worker. An internet connection is required for sign-in, lessons, messaging, payments and account functions.

## Development

1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and configure the required environment variables.
4. Run `npm start`.

Run tests with `npm test`.

Never commit `.env`, database URLs, session secrets, payment secrets, signing keys or other credentials. Configure production secrets in the hosting provider's secret manager.

## Security

Please do not report vulnerabilities in public issues. Contact the project maintainers privately with a clear description and reproduction steps. Never include live credentials or real user data in reports.
